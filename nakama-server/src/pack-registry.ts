import {
  applyFormatOverrides,
  isPlainObject,
  isSafeNonNegativeInt,
  utf8ByteLength,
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
  contentSha256?: string;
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
export const MAX_CLIENT_PACK_BYTES = 16 * 1024 * 1024;

type CachedPackEntry = LoadedPack & {
  _indexManifestPath?: string;
  _indexRulesPath?: string;
  _indexContentSha256?: string | undefined;
  _clientPackBytes?: number;
};

const packCache: Record<string, CachedPackEntry> = Object.create(null);
const packOrder: string[] = [];
let packCacheEvictions = 0;
let packCacheHits = 0;
let packCacheMisses = 0;
let packHotReloads = 0;
let packReloadFailures = 0;
const packLoadCounts: Record<string, number> = Object.create(null);
const packIndexSha256: Record<string, string | undefined> = Object.create(null);

type PackSummaryList = ReturnType<typeof summarize>[];
type CachedManifestSummary = {
  nk: nkruntime.Nakama;
  rawManifestJson: string;
  packId: string;
  packVersion: string;
  rulesPath: string;
  contentSha256?: string | undefined;
  summary: ReturnType<typeof summarize>;
};
type CachedSummaryEntry = {
  nk: nkruntime.Nakama;
  rawIndexJson: string;
  manifestJsonByPath: Record<string, string | null>;
  summaries: PackSummaryList;
  indexEntryCount: number;
  skippedCount: number;
};
let summaryCache: CachedSummaryEntry | null = null;
const manifestSummaryCache: Record<string, CachedManifestSummary> =
  Object.create(null);
let lastInstalledPackIds: Record<string, boolean> | null = null;

const runtimeSdk = Object.freeze(createRuntimeSdk());

export function clearPackCacheForTests(): void {
  invalidatePackCache();
}

export function getPackCacheStats(): {
  count: number;
  max: number;
  evictions: number;
  hits: number;
  misses: number;
  hotReloads: number;
  reloadFailures: number;
  clientPackBytes: number;
  packs: Record<
    string,
    {
      loaded: boolean;
      loadCount: number;
      contentSha256?: string;
      installed?: boolean;
    }
  >;
} {
  const packs: Record<
    string,
    {
      loaded: boolean;
      loadCount: number;
      contentSha256?: string;
      installed?: boolean;
    }
  > = Object.create(null);
  const seenIds = Object.create(null) as Record<string, boolean>;
  for (const pid of Object.keys(packLoadCounts)) seenIds[pid] = true;
  for (const pid of Object.keys(packCache)) seenIds[pid] = true;
  for (const pid of Object.keys(packIndexSha256)) seenIds[pid] = true;
  let clientPackBytes = 0;
  for (const pid of Object.keys(packCache)) {
    const cached = packCache[pid];
    if (cached) {
      clientPackBytes +=
        typeof cached._clientPackBytes === "number"
          ? cached._clientPackBytes
          : utf8ByteLength(cached.clientPackJson);
    }
  }
  for (const pid of Object.keys(seenIds)) {
    const sha = packCache[pid]?._indexContentSha256 ?? packIndexSha256[pid];
    const isUninstalled =
      lastInstalledPackIds !== null && !lastInstalledPackIds[pid];
    packs[pid] = {
      loaded: Boolean(packCache[pid]),
      loadCount: packLoadCounts[pid] ?? 0,
      ...(sha ? { contentSha256: sha } : {}),
      ...(isUninstalled ? { installed: false } : {}),
    };
  }
  return {
    count: packOrder.length,
    max: MAX_CACHED_PACKS,
    evictions: packCacheEvictions,
    hits: packCacheHits,
    misses: packCacheMisses,
    hotReloads: packHotReloads,
    reloadFailures: packReloadFailures,
    clientPackBytes,
    packs,
  };
}

export function invalidatePackCache(packId?: string): void {
  summaryCache = null;
  if (packId !== undefined) {
    delete packCache[packId];
    delete packIndexSha256[packId];
    if (lastInstalledPackIds) delete lastInstalledPackIds[packId];
    const mKeys = Object.keys(manifestSummaryCache);
    for (let i = 0; i < mKeys.length; i++) {
      const mk = mKeys[i]!;
      if (manifestSummaryCache[mk]?.packId === packId) {
        delete manifestSummaryCache[mk];
      }
    }
    const idx = packOrder.indexOf(packId);
    if (idx >= 0) packOrder.splice(idx, 1);
    return;
  }
  const keys = Object.keys(packCache);
  for (let i = 0; i < keys.length; i++) {
    delete packCache[keys[i]!];
  }
  const mKeys = Object.keys(manifestSummaryCache);
  for (let i = 0; i < mKeys.length; i++) {
    delete manifestSummaryCache[mKeys[i]!];
  }
  const shaKeys = Object.keys(packIndexSha256);
  for (let i = 0; i < shaKeys.length; i++) {
    delete packIndexSha256[shaKeys[i]!];
  }
  packOrder.length = 0;
  packCacheEvictions = 0;
  packCacheHits = 0;
  packCacheMisses = 0;
  packHotReloads = 0;
  packReloadFailures = 0;
  const loadKeys = Object.keys(packLoadCounts);
  for (let i = 0; i < loadKeys.length; i++) {
    delete packLoadCounts[loadKeys[i]!];
  }
  lastInstalledPackIds = null;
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

function validateManifestStructure(
  manifest: PackManifest,
  entry: PackIndexEntry,
): void {
  if (
    !manifest ||
    typeof manifest !== "object" ||
    Array.isArray(manifest) ||
    manifest.packId !== entry.packId ||
    typeof manifest.packVersion !== "string" ||
    !manifest.packVersion ||
    manifest.packVersion !== entry.packVersion ||
    !Array.isArray(manifest.formats) ||
    !Array.isArray(manifest.presets)
  ) {
    throw new Error(`INVALID_PACK_MANIFEST:${entry.packId}`);
  }
  for (let i = 0; i < manifest.formats.length; i++) {
    const fmt = manifest.formats[i];
    if (
      !isPlainObject(fmt) ||
      typeof fmt.formatId !== "string" ||
      !fmt.formatId ||
      !isSafeNonNegativeInt(fmt.seatCount) ||
      fmt.seatCount < 1 ||
      !isPlainObject(fmt.deckRules)
    ) {
      throw new Error(`INVALID_PACK_MANIFEST:${entry.packId}`);
    }
  }
  for (let i = 0; i < manifest.presets.length; i++) {
    const preset = manifest.presets[i];
    if (
      !isPlainObject(preset) ||
      typeof preset.id !== "string" ||
      !preset.id ||
      !isPlainObject(preset.deck)
    ) {
      throw new Error(`INVALID_PACK_MANIFEST:${entry.packId}`);
    }
  }
}

function validateCompiledEntryPaths(entry: PackIndexEntry): void {
  if (!entry || typeof entry !== "object")
    throw new Error("INVALID_PACK_PATH:unknown");
  const { packId } = entry;
  const baseDir = `packs/${packId}`;
  if (
    !isSafePackId(packId) ||
    !isSafePackRelPath(packId, entry.manifestPath) ||
    !isSafePackRelPath(packId, entry.rulesPath) ||
    !isSafePackRelPath(packId, `${baseDir}/board.json`) ||
    !isSafePackRelPath(packId, `${baseDir}/catalog.json`) ||
    !isSafePackRelPath(packId, `${baseDir}/client-pack.json`)
  ) {
    throw new Error(`INVALID_PACK_PATH:${packId}`);
  }
}

function parseValidatedManifest(
  rawManifest: string,
  entry: PackIndexEntry,
  expected?: string,
): PackManifest {
  const manifest = parsePackJson<PackManifest>(
    rawManifest,
    `INVALID_PACK_MANIFEST:${entry.packId}`,
  );
  validateManifestStructure(manifest, entry);
  checkVersion(manifest, expected);
  const compat = runtimeSdk.checkEngineCompat(manifest.engineCompat);
  if (!compat.ok)
    throw new Error(
      `INCOMPATIBLE_PACK:${entry.packId}:${compat.errors.join("; ")}`,
    );
  return manifest;
}

function readManifest(
  nk: nkruntime.Nakama,
  entry: PackIndexEntry,
  expected?: string,
) {
  validateCompiledEntryPaths(entry);
  return parseValidatedManifest(
    nk.fileRead(entry.manifestPath),
    entry,
    expected,
  );
}

function touchPackOrder(packId: string): void {
  const idx = packOrder.indexOf(packId);
  if (idx >= 0 && idx < packOrder.length - 1) {
    packOrder.splice(idx, 1);
    packOrder.push(packId);
  }
}

function compilePackEntry(
  nk: nkruntime.Nakama,
  entry: PackIndexEntry,
  expectedVersion?: string,
  eagerValidateClient = false,
): CachedPackEntry {
  const { packId } = entry;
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
  const clientPackByteLength = utf8ByteLength(trimmedClientPackJson);
  if (
    !trimmedClientPackJson.startsWith("{") ||
    !trimmedClientPackJson.endsWith("}") ||
    clientPackByteLength > MAX_CLIENT_PACK_BYTES
  )
    throw new Error(`INVALID_PACK_CLIENT:${packId}`);
  const validateClientPack = () => {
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
  };
  let clientPackValidated = false;
  if (eagerValidateClient) {
    validateClientPack();
    clientPackValidated = true;
  }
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

  return {
    manifest,
    board,
    catalog,
    module: gameModule,
    get clientPackJson(): string {
      return trimmedClientPackJson;
    },
    get clientPackRpcResponse(): string {
      if (!clientPackValidated) {
        validateClientPack();
        clientPackValidated = true;
      }
      return `{"ok":true,"value":${trimmedClientPackJson}}`;
    },
    effectiveCatalogsByFormat: Object.create(null),
    _indexManifestPath: entry.manifestPath,
    _indexRulesPath: entry.rulesPath,
    _indexContentSha256:
      typeof entry.contentSha256 === "string" ? entry.contentSha256 : undefined,
    _clientPackBytes: clientPackByteLength,
  };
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
    packCacheHits++;
    touchPackOrder(packId);
    return cached;
  }
  packCacheMisses++;
  const entry = readPackIndex(nk).find((e) => e?.packId === packId);
  if (!entry) throw new Error(`PACK_NOT_FOUND:${packId}`);
  const loaded = compilePackEntry(nk, entry, expectedVersion, false);
  packCache[packId] = loaded;
  packLoadCounts[packId] = (packLoadCounts[packId] ?? 0) + 1;
  if (lastInstalledPackIds) lastInstalledPackIds[packId] = true;
  if (loaded._indexContentSha256) {
    packIndexSha256[packId] = loaded._indexContentSha256;
  } else {
    delete packIndexSha256[packId];
  }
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
    summaryCache.rawIndexJson === raw
  ) {
    let brokenUnchanged = true;
    if (summaryCache.skippedCount > 0) {
      const brokenPaths = Object.keys(summaryCache.manifestJsonByPath);
      for (let i = 0; i < brokenPaths.length; i++) {
        const mPath = brokenPaths[i]!;
        let currentRaw: string | null = null;
        try {
          currentRaw = nk.fileRead(mPath);
        } catch {
          currentRaw = null;
        }
        if (currentRaw !== summaryCache.manifestJsonByPath[mPath]) {
          brokenUnchanged = false;
          break;
        }
      }
    }
    if (brokenUnchanged) {
      return {
        packs: summaryCache.summaries.slice(),
        indexEntryCount: summaryCache.indexEntryCount,
        skippedCount: summaryCache.skippedCount,
      };
    }
  }
  const summaries: PackSummaryList = [];
  const seen: Record<string, boolean> = Object.create(null);
  const seenPaths: Record<string, boolean> = Object.create(null);
  const brokenManifestJsonByPath: Record<string, string | null> =
    Object.create(null);
  let skippedCount = 0;
  for (const entry of entries) {
    const hadExistingCached = Boolean(entry?.packId && packCache[entry.packId]);
    let pathValidated = false;
    let readRawManifest: string | null | undefined;
    try {
      validateCompiledEntryPaths(entry);
      pathValidated = true;
      seenPaths[entry.manifestPath] = true;
      if (seen[entry.packId]) {
        skippedCount++;
        logger?.warn("Skipping duplicate pack %s", entry.packId);
        continue;
      }
      const nextContentSha =
        typeof entry.contentSha256 === "string"
          ? entry.contentSha256
          : undefined;
      const existingCached = packCache[entry.packId];
      const changedFromCached = Boolean(
        existingCached &&
        (existingCached.manifest.packVersion !== entry.packVersion ||
          existingCached._indexManifestPath !== entry.manifestPath ||
          existingCached._indexRulesPath !== entry.rulesPath ||
          existingCached._indexContentSha256 !== nextContentSha),
      );
      const rawManifestJson = nk.fileRead(entry.manifestPath);
      readRawManifest = rawManifestJson;
      const cachedManifest = manifestSummaryCache[entry.manifestPath];
      let summaryEntry: ReturnType<typeof summarize>;
      if (
        !changedFromCached &&
        cachedManifest &&
        cachedManifest.nk === nk &&
        cachedManifest.rawManifestJson === rawManifestJson &&
        cachedManifest.packId === entry.packId &&
        cachedManifest.packVersion === entry.packVersion &&
        cachedManifest.rulesPath === entry.rulesPath &&
        cachedManifest.contentSha256 === nextContentSha
      ) {
        summaryEntry = cachedManifest.summary;
      } else {
        const manifest = parseValidatedManifest(rawManifestJson, entry);
        summaryEntry = summarize(manifest);
        if (changedFromCached) {
          const candidate = compilePackEntry(nk, entry, undefined, true);
          packCache[entry.packId] = candidate;
          touchPackOrder(entry.packId);
          packHotReloads++;
          packLoadCounts[entry.packId] =
            (packLoadCounts[entry.packId] ?? 0) + 1;
        }
        manifestSummaryCache[entry.manifestPath] = {
          nk,
          rawManifestJson,
          packId: entry.packId,
          packVersion: entry.packVersion,
          rulesPath: entry.rulesPath,
          contentSha256: nextContentSha,
          summary: summaryEntry,
        };
      }
      if (nextContentSha) {
        packIndexSha256[entry.packId] = nextContentSha;
      } else {
        delete packIndexSha256[entry.packId];
      }
      seen[entry.packId] = true;
      summaries.push(summaryEntry);
    } catch (error) {
      skippedCount++;
      if (pathValidated && entry?.manifestPath) {
        if (readRawManifest !== undefined) {
          brokenManifestJsonByPath[entry.manifestPath] = readRawManifest;
        } else {
          try {
            brokenManifestJsonByPath[entry.manifestPath] = nk.fileRead(
              entry.manifestPath,
            );
          } catch {
            brokenManifestJsonByPath[entry.manifestPath] = null;
          }
        }
        delete manifestSummaryCache[entry.manifestPath];
      }
      if (hadExistingCached && entry?.packId && packCache[entry.packId]) {
        packReloadFailures++;
        logStructured(logger, "warn", "pack_hot_reload_rollback", {
          packId: entry.packId,
          error: String(error),
        });
      } else {
        logStructured(logger, "warn", "pack_summary_skipped", {
          packId: entry?.packId ?? "unknown",
          error: String(error),
        });
      }
    }
  }
  const staleManifestKeys = Object.keys(manifestSummaryCache);
  for (let i = 0; i < staleManifestKeys.length; i++) {
    const mk = staleManifestKeys[i]!;
    const cached = manifestSummaryCache[mk];
    if (!seenPaths[mk] || !cached || !seen[cached.packId]) {
      delete manifestSummaryCache[mk];
    }
  }
  const staleShaKeys = Object.keys(packIndexSha256);
  for (let i = 0; i < staleShaKeys.length; i++) {
    const pid = staleShaKeys[i]!;
    if (!seen[pid]) {
      delete packIndexSha256[pid];
    }
  }
  lastInstalledPackIds = seen;
  summaryCache = {
    nk,
    rawIndexJson: raw,
    manifestJsonByPath: brokenManifestJsonByPath,
    summaries,
    indexEntryCount: entries.length,
    skippedCount,
  };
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
