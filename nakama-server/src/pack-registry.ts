import {
  applyFormatOverrides,
  type BoardTopologySpec,
  type CardCatalog,
  type FormatPolicy,
  type GameModule,
  type PackManifest,
} from "@tcg/platform-kernel";
import { createRuntimeSdk } from "@tcg/sdk";
import { logStructured } from "./log-utils.js";

export type PackIndexEntry = {
  packId: string;
  packVersion: string;
  manifestPath: string;
  rulesPath: string;
};

export type LoadedPack = {
  manifest: PackManifest;
  board: BoardTopologySpec;
  catalog: CardCatalog;
  module: GameModule<unknown, unknown>;
  clientPackJson: string;
  readonly clientPackRpcResponse: string;
  effectiveCatalogsByFormat: Record<string, CardCatalog>;
};

export function getClientPackRpcResponse(pack: LoadedPack): string {
  return pack.clientPackRpcResponse;
}

export const MAX_CACHED_PACKS = 8;

const packCache: Record<string, LoadedPack> = Object.create(null);
const packOrder: string[] = [];
let packCacheEvictions = 0;

type PackSummaryList = ReturnType<typeof summarize>[];
type CachedSummaryEntry = {
  nk: nkruntime.Nakama;
  rawIndexJson: string;
  summaries: PackSummaryList;
  indexEntryCount: number;
  skippedCount: number;
};
let summaryCache: CachedSummaryEntry | null = null;

const runtimeSdk = Object.freeze(createRuntimeSdk());

export function clearPackCacheForTests(): void {
  invalidatePackCache();
}

export function getPackCacheStats(): {
  count: number;
  max: number;
  evictions: number;
} {
  return {
    count: packOrder.length,
    max: MAX_CACHED_PACKS,
    evictions: packCacheEvictions,
  };
}

export function invalidatePackCache(packId?: string): void {
  summaryCache = null;
  if (packId !== undefined) {
    delete packCache[packId];
    const idx = packOrder.indexOf(packId);
    if (idx >= 0) packOrder.splice(idx, 1);
    return;
  }
  const keys = Object.keys(packCache);
  for (let i = 0; i < keys.length; i++) {
    delete packCache[keys[i]!];
  }
  packOrder.length = 0;
  packCacheEvictions = 0;
}

function parsePackJson<T>(raw: string, errorCode: string): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    throw new Error(errorCode);
  }
}

function readRawPackIndex(nk: nkruntime.Nakama): {
  raw: string;
  entries: PackIndexEntry[];
} {
  const raw = nk.fileRead("packs/index.json");
  const parsed = parsePackJson<{ packs?: PackIndexEntry[] } | null>(
    raw,
    "INVALID_PACK_INDEX",
  );
  return {
    raw,
    entries:
      parsed && typeof parsed === "object" && Array.isArray(parsed.packs)
        ? parsed.packs
        : [],
  };
}

export function readPackIndex(nk: nkruntime.Nakama): PackIndexEntry[] {
  return readRawPackIndex(nk).entries;
}

function isSafePackId(id: string) {
  return typeof id === "string" && /^[a-z0-9][a-z0-9_-]{0,63}$/.test(id);
}

function isSafePackRelPath(id: string, path: string) {
  return (
    typeof path === "string" &&
    path.indexOf(`packs/${id}/`) === 0 &&
    path.indexOf("..") < 0 &&
    !/[\\\0]/.test(path)
  );
}

function checkVersion(manifest: PackManifest, expected?: string) {
  if (expected !== undefined && manifest.packVersion !== expected)
    throw new Error(
      `PACK_VERSION_MISMATCH:${manifest.packId}:${expected}:${manifest.packVersion}`,
    );
}

function readManifest(
  nk: nkruntime.Nakama,
  entry: PackIndexEntry,
  expected?: string,
) {
  if (!entry || typeof entry !== "object")
    throw new Error("INVALID_PACK_PATH:unknown");
  const { packId } = entry;
  if (
    !isSafePackId(packId) ||
    !isSafePackRelPath(packId, entry.manifestPath) ||
    !isSafePackRelPath(packId, entry.rulesPath)
  )
    throw new Error(`INVALID_PACK_PATH:${packId}`);
  const manifest = parsePackJson<PackManifest>(
    nk.fileRead(entry.manifestPath),
    `INVALID_PACK_MANIFEST:${packId}`,
  );
  if (
    !manifest ||
    typeof manifest !== "object" ||
    Array.isArray(manifest) ||
    manifest.packId !== packId ||
    typeof manifest.packVersion !== "string" ||
    !manifest.packVersion ||
    manifest.packVersion !== entry.packVersion ||
    !Array.isArray(manifest.formats) ||
    !Array.isArray(manifest.presets)
  )
    throw new Error(`INVALID_PACK_MANIFEST:${packId}`);
  checkVersion(manifest, expected);
  const compat = runtimeSdk.checkEngineCompat(manifest.engineCompat);
  if (!compat.ok)
    throw new Error(`INCOMPATIBLE_PACK:${packId}:${compat.errors.join("; ")}`);
  return manifest;
}

export function loadPack(
  nk: nkruntime.Nakama,
  packId: string,
  expectedVersion?: string,
): LoadedPack {
  if (!isSafePackId(packId)) throw new Error(`PACK_NOT_FOUND:${packId}`);
  const cached = packCache[packId];
  if (cached) {
    checkVersion(cached.manifest, expectedVersion);
    const idx = packOrder.indexOf(packId);
    if (idx >= 0 && idx < packOrder.length - 1) {
      packOrder.splice(idx, 1);
      packOrder.push(packId);
    }
    return cached;
  }
  const entry = readPackIndex(nk).find((e) => e?.packId === packId);
  if (!entry) throw new Error(`PACK_NOT_FOUND:${packId}`);
  const manifest = readManifest(nk, entry, expectedVersion);
  const baseDir = `packs/${packId}`;
  const board = parsePackJson<BoardTopologySpec>(
    nk.fileRead(`${baseDir}/board.json`),
    `INVALID_PACK_BOARD:${packId}`,
  );
  if (!board || typeof board !== "object" || Array.isArray(board))
    throw new Error(`INVALID_PACK_BOARD:${packId}`);
  const catalog = parsePackJson<CardCatalog>(
    nk.fileRead(`${baseDir}/catalog.json`),
    `INVALID_PACK_CATALOG:${packId}`,
  );
  if (
    !catalog ||
    typeof catalog !== "object" ||
    Array.isArray(catalog) ||
    (catalog.packId !== undefined && catalog.packId !== packId)
  )
    throw new Error(`INVALID_PACK_CATALOG:${packId}`);
  const trimmedClientPackJson = nk
    .fileRead(`${baseDir}/client-pack.json`)
    .trim();
  if (
    !trimmedClientPackJson.startsWith("{") ||
    !trimmedClientPackJson.endsWith("}")
  )
    throw new Error(`INVALID_PACK_CLIENT:${packId}`);
  const rulesSource = nk.fileRead(entry.rulesPath);

  const mod: { exports: unknown } = { exports: {} };
  try {
    const loader = new Function("exports", "module", "sdk", rulesSource);
    loader(mod.exports, mod, runtimeSdk);
  } catch {
    throw new Error(`INVALID_PACK_MODULE:${packId}`);
  }

  const exported = mod.exports as {
    default?: GameModule<unknown, unknown>;
  } & GameModule<unknown, unknown>;
  const gameModule = exported?.default ?? exported;
  if (
    !gameModule ||
    (typeof gameModule.packId === "string" && gameModule.packId !== packId) ||
    typeof gameModule.createInitialState !== "function" ||
    typeof gameModule.validateDeck !== "function" ||
    typeof gameModule.dispatch !== "function" ||
    typeof gameModule.projectForSeat !== "function" ||
    typeof gameModule.queryLegalActions !== "function" ||
    typeof gameModule.extractClockFacts !== "function"
  ) {
    throw new Error(`INVALID_PACK_MODULE:${packId}`);
  }

  let clientPackValidated = false;
  const loaded: LoadedPack = {
    manifest,
    board,
    catalog,
    module: gameModule,
    get clientPackJson(): string {
      return trimmedClientPackJson;
    },
    get clientPackRpcResponse(): string {
      if (!clientPackValidated) {
        const parsedClientPack = parsePackJson<unknown>(
          trimmedClientPackJson,
          `INVALID_PACK_CLIENT:${packId}`,
        );
        if (
          !parsedClientPack ||
          typeof parsedClientPack !== "object" ||
          Array.isArray(parsedClientPack)
        ) {
          throw new Error(`INVALID_PACK_CLIENT:${packId}`);
        }
        clientPackValidated = true;
      }
      return `{"ok":true,"value":${trimmedClientPackJson}}`;
    },
    effectiveCatalogsByFormat: Object.create(null),
  };
  packCache[packId] = loaded;
  packOrder.push(packId);
  while (packOrder.length > MAX_CACHED_PACKS) {
    const oldest = packOrder.shift()!;
    delete packCache[oldest];
    packCacheEvictions++;
  }
  return loaded;
}

export function getFormatOrThrow(
  pack: LoadedPack,
  formatId: string,
): { format: FormatPolicy; effectiveCatalog: CardCatalog } {
  const format = pack.manifest.formats.find((f) => f.formatId === formatId);
  if (!format) {
    throw new Error(`FORMAT_NOT_FOUND:${pack.manifest.packId}:${formatId}`);
  }
  const cache = (pack.effectiveCatalogsByFormat ??= Object.create(null));
  let effectiveCatalog = cache[formatId];
  if (!effectiveCatalog) {
    effectiveCatalog = applyFormatOverrides(pack.catalog, format.overrides);
    cache[formatId] = effectiveCatalog;
  }
  return {
    format,
    effectiveCatalog,
  };
}

export function listInstalledPacksReport(
  nk: nkruntime.Nakama,
  logger?: nkruntime.Logger,
): {
  packs: PackSummaryList;
  indexEntryCount: number;
  skippedCount: number;
} {
  const { raw, entries } = readRawPackIndex(nk);
  if (
    summaryCache &&
    summaryCache.nk === nk &&
    summaryCache.rawIndexJson === raw &&
    summaryCache.skippedCount === 0
  ) {
    return {
      packs: summaryCache.summaries.slice(),
      indexEntryCount: summaryCache.indexEntryCount,
      skippedCount: 0,
    };
  }
  const summaries: PackSummaryList = [];
  const seen: Record<string, boolean> = Object.create(null);
  let skippedCount = 0;
  for (const entry of entries) {
    try {
      const manifest = readManifest(nk, entry);
      if (seen[manifest.packId]) {
        skippedCount++;
        logger?.warn("Skipping duplicate pack %s", manifest.packId);
        continue;
      }
      seen[manifest.packId] = true;
      summaries.push(summarize(manifest));
    } catch (error) {
      skippedCount++;
      logStructured(logger, "warn", "pack_summary_skipped", {
        packId: entry?.packId ?? "unknown",
        error: String(error),
      });
    }
  }
  if (skippedCount === 0) {
    summaryCache = {
      nk,
      rawIndexJson: raw,
      summaries,
      indexEntryCount: entries.length,
      skippedCount: 0,
    };
  } else {
    summaryCache = null;
  }
  return {
    packs: summaries.slice(),
    indexEntryCount: entries.length,
    skippedCount,
  };
}

export function listInstalledPacksSummary(
  nk: nkruntime.Nakama,
  logger?: nkruntime.Logger,
) {
  return listInstalledPacksReport(nk, logger).packs;
}

function summarize(manifest: PackManifest) {
  return {
    packId: manifest.packId,
    packVersion: manifest.packVersion,
    name: manifest.name,
    description: manifest.description ?? null,
    locales: manifest.locales,
    defaultLocale: manifest.defaultLocale,
    formats: manifest.formats.map((f) => ({
      formatId: f.formatId,
      name: f.name,
      seatCount: f.seatCount,
      minSeats: f.minSeats ?? f.seatCount,
      turnSchedule: f.turnSchedule,
      roomKind: f.roomKind,
      parallelBoards: f.parallelBoards ?? 1,
      teams: f.teams ?? [],
    })),
    presets: manifest.presets.map((p) => ({
      id: p.id,
      name: p.name,
      colors: p.colors,
      formatIds: p.formatIds,
    })),
  };
}
