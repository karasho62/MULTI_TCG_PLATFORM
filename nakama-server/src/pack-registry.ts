import {
  applyFormatOverrides,
  type BoardTopologySpec,
  type CardCatalog,
  type FormatPolicy,
  type GameModule,
  type PackManifest,
} from "@tcg/platform-kernel";
import { createRuntimeSdk } from "@tcg/sdk";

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

const packCache: Record<string, LoadedPack> = Object.create(null);
const runtimeSdk = Object.freeze(createRuntimeSdk());

export function clearPackCacheForTests(): void {
  invalidatePackCache();
}

export function invalidatePackCache(packId?: string): void {
  if (packId !== undefined) {
    delete packCache[packId];
    return;
  }
  const keys = Object.keys(packCache);
  for (let i = 0; i < keys.length; i++) {
    delete packCache[keys[i]!];
  }
}

export function readPackIndex(nk: nkruntime.Nakama): PackIndexEntry[] {
  const raw = nk.fileRead("packs/index.json");
  const parsed = JSON.parse(raw) as { packs?: PackIndexEntry[] } | null;
  return parsed && typeof parsed === "object" && Array.isArray(parsed.packs)
    ? parsed.packs
    : [];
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
  const manifest = JSON.parse(nk.fileRead(entry.manifestPath)) as PackManifest;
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
    return cached;
  }
  const entry = readPackIndex(nk).find((e) => e?.packId === packId);
  if (!entry) throw new Error(`PACK_NOT_FOUND:${packId}`);
  const manifest = readManifest(nk, entry, expectedVersion);
  const baseDir = `packs/${packId}`;
  const board = JSON.parse(
    nk.fileRead(`${baseDir}/board.json`),
  ) as BoardTopologySpec;
  if (!board || typeof board !== "object" || Array.isArray(board))
    throw new Error(`INVALID_PACK_BOARD:${packId}`);
  const catalog = JSON.parse(
    nk.fileRead(`${baseDir}/catalog.json`),
  ) as CardCatalog;
  if (
    !catalog ||
    typeof catalog !== "object" ||
    Array.isArray(catalog) ||
    (catalog.packId !== undefined && catalog.packId !== packId)
  )
    throw new Error(`INVALID_PACK_CATALOG:${packId}`);
  const clientPackJson = nk.fileRead(`${baseDir}/client-pack.json`);
  const trimmedClientPackJson = clientPackJson.trim();
  if (
    !trimmedClientPackJson.startsWith("{") ||
    !trimmedClientPackJson.endsWith("}")
  )
    throw new Error(`INVALID_PACK_CLIENT:${packId}`);
  const rulesSource = nk.fileRead(entry.rulesPath);

  const mod: { exports: unknown } = { exports: {} };
  const loader = new Function("exports", "module", "sdk", rulesSource);
  loader(mod.exports, mod, runtimeSdk);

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

  let cachedRpcResponse: string | null = null;
  const loaded: LoadedPack = {
    manifest,
    board,
    catalog,
    module: gameModule,
    clientPackJson,
    get clientPackRpcResponse(): string {
      if (cachedRpcResponse === null) {
        const parsedClientPack = JSON.parse(trimmedClientPackJson) as unknown;
        if (
          !parsedClientPack ||
          typeof parsedClientPack !== "object" ||
          Array.isArray(parsedClientPack)
        ) {
          throw new Error(`INVALID_PACK_CLIENT:${packId}`);
        }
        cachedRpcResponse = `{"ok":true,"value":${trimmedClientPackJson}}`;
      }
      return cachedRpcResponse;
    },
    effectiveCatalogsByFormat: Object.create(null),
  };
  packCache[packId] = loaded;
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

export function listInstalledPacksSummary(
  nk: nkruntime.Nakama,
  logger?: nkruntime.Logger,
) {
  const summaries = [];
  const seen: Record<string, boolean> = Object.create(null);
  for (const entry of readPackIndex(nk)) {
    try {
      const manifest = readManifest(nk, entry);
      if (seen[manifest.packId]) {
        logger?.warn("Skipping duplicate pack %s", manifest.packId);
        continue;
      }
      seen[manifest.packId] = true;
      summaries.push(summarize(manifest));
    } catch (error) {
      logger?.warn(
        "Skipping invalid pack %s: %s",
        entry?.packId,
        String(error),
      );
    }
  }
  return summaries;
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
