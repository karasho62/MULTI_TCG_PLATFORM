import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  PLATFORM_PROTOCOL_VERSION,
  PACK_MANIFEST_SCHEMA,
  applyFormatOverrides,
  canonicalJson,
  validateDeckAgainstFormat,
  type BoardLayoutMode,
  type BoardTopologySpec,
  type CardCatalog,
  type CardMetadata,
  type DeckSubmission,
  type FormatPolicy,
  type LocalizedText,
  type PackManifest,
  type PresetDeckSpec,
  type ZoneKind,
  type ZoneOwnerScope,
  type ZoneSpec,
  type ZoneVisibility,
} from "@tcg/platform-kernel";
import { checkEngineCompat, SDK_API_VERSION } from "@tcg/sdk";
import {
  atomicWriteFileSync,
  isDirWritable,
  isPlainObject,
  isStringArray,
  resolveInsideDirForWrite,
  StudioError,
  packMutex,
  packLockKey,
  resolveInsideDir,
  resolveInsideDirReal,
  withReadOnlyPackGuard,
} from "./command-utils.js";
import type {
  CardRecordWithSource,
  DiscoveredPack,
  DistFreshness,
  PackDetail,
  PackSummary,
  PresetValidationResult,
} from "./studio-types.js";
import type { WorkspaceRegistry } from "./workspace-registry.js";

const VALID_LAYOUT_MODES = new Set<BoardLayoutMode>([
  "1v1",
  "team_2v2",
  "ffa_ring",
  "hex_wargame",
  "custom",
]);
const VALID_ZONE_OWNERS = new Set<ZoneOwnerScope>(["seat", "team", "shared"]);
const VALID_ZONE_VISIBILITIES = new Set<ZoneVisibility>([
  "public",
  "team",
  "owner_only",
  "hidden",
]);
const VALID_ZONE_KINDS = new Set<ZoneKind>([
  "pile",
  "fan",
  "row",
  "grid",
  "slot",
  "stack",
]);

function validateLocalizedText(
  val: unknown,
  field: string,
  allowEmptyEn = false,
): LocalizedText {
  if (!isPlainObject(val) || typeof val.en !== "string") {
    throw new StudioError(
      422,
      "VALIDATION_ERROR",
      `${field} must be an object with a string 'en' property`,
    );
  }
  if (!allowEmptyEn && val.en.trim() === "") {
    throw new StudioError(
      422,
      "VALIDATION_ERROR",
      `${field}.en must be a non-empty string`,
    );
  }
  if (val.ja !== undefined && typeof val.ja !== "string") {
    throw new StudioError(
      422,
      "VALIDATION_ERROR",
      `${field}.ja must be a string when provided`,
    );
  }
  if (val.zh !== undefined && typeof val.zh !== "string") {
    throw new StudioError(
      422,
      "VALIDATION_ERROR",
      `${field}.zh must be a string when provided`,
    );
  }
  const out: LocalizedText = { en: val.en };
  if (val.ja !== undefined) out.ja = val.ja;
  if (val.zh !== undefined) out.zh = val.zh;
  return out;
}

/**
 * Fast Node-native SHA-256 provenance digest of printed card facts.
 * Strips `extra.sourceDigest` so storing the digest inside `extra` is idempotent,
 * and uses canonicalJson to stay byte-for-byte identical to `@tcg/platform-kernel`.
 */
export function computeCardSourceDigest(card: CardMetadata): string {
  const extraRaw = card.extra ?? {};
  const extra: Record<string, unknown> = {};
  for (const k of Object.keys(extraRaw)) {
    if (k === "sourceDigest") continue;
    extra[k] = extraRaw[k];
  }
  const canonical = canonicalJson({
    cardId: card.cardId,
    setId: card.setId,
    name: card.name,
    cardType: card.cardType,
    colors: card.colors,
    cost: card.cost ?? null,
    level: card.level ?? null,
    stats: card.stats,
    traits: card.traits,
    keywords: card.keywords,
    text: card.text ?? null,
    extra,
  });
  return crypto.createHash("sha256").update(canonical, "utf8").digest("hex");
}

export function readPackManifest(pack: DiscoveredPack): PackManifest {
  const manifestPath = resolveInsideDir(pack.packDir, "manifest.json");
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as unknown;
  } catch {
    throw new StudioError(
      422,
      "INVALID_MANIFEST",
      `Invalid JSON in ${pack.manifestPath}`,
    );
  }
  if (!isPlainObject(parsed)) {
    throw new StudioError(
      422,
      "INVALID_MANIFEST",
      `Manifest must be a JSON object in ${pack.manifestPath}`,
    );
  }
  const raw = parsed as PackManifest;
  if (raw.schema !== PACK_MANIFEST_SCHEMA || raw.packId !== pack.packId) {
    throw new StudioError(
      422,
      "INVALID_MANIFEST",
      `Invalid manifest schema or packId in ${pack.manifestPath}`,
    );
  }
  return raw;
}

export function readPackBoard(
  pack: DiscoveredPack,
  manifest: PackManifest,
): BoardTopologySpec {
  const boardPath = resolveInsideDir(pack.packDir, manifest.boardFile);
  if (!fs.existsSync(boardPath)) {
    throw new StudioError(
      404,
      "BOARD_NOT_FOUND",
      `Board file '${manifest.boardFile}' not found`,
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(boardPath, "utf8")) as unknown;
  } catch {
    throw new StudioError(
      422,
      "INVALID_BOARD",
      `Invalid JSON in board file '${manifest.boardFile}'`,
    );
  }
  if (!isPlainObject(parsed)) {
    throw new StudioError(
      422,
      "INVALID_BOARD",
      `Board file '${manifest.boardFile}' must be a JSON object`,
    );
  }
  return parsed as BoardTopologySpec;
}

export async function updatePackBoard(
  pack: DiscoveredPack,
  input: unknown,
  registry: WorkspaceRegistry,
): Promise<PackDetail> {
  return packMutex.withLock(packLockKey(pack.packDir), () => {
    if (!isPlainObject(input)) {
      throw new StudioError(
        422,
        "VALIDATION_ERROR",
        "Board specification must be a JSON object",
      );
    }
    const layoutMode = input.layoutMode;
    if (
      typeof layoutMode !== "string" ||
      !VALID_LAYOUT_MODES.has(layoutMode as BoardLayoutMode)
    ) {
      throw new StudioError(
        422,
        "VALIDATION_ERROR",
        `layoutMode must be one of: ${Array.from(VALID_LAYOUT_MODES).join(", ")}`,
      );
    }
    if (!Array.isArray(input.cardZones) || input.cardZones.length === 0) {
      throw new StudioError(
        422,
        "VALIDATION_ERROR",
        "cardZones must be a non-empty array of zone definitions",
      );
    }

    const seenZoneIds = new Set<string>();
    const validatedZones: ZoneSpec[] = [];

    for (let i = 0; i < input.cardZones.length; i++) {
      const rawZone = input.cardZones[i];
      if (!isPlainObject(rawZone)) {
        throw new StudioError(
          422,
          "VALIDATION_ERROR",
          `cardZones[${i}] must be an object`,
        );
      }
      if (typeof rawZone.zoneId !== "string" || rawZone.zoneId.trim() === "") {
        throw new StudioError(
          422,
          "VALIDATION_ERROR",
          `cardZones[${i}].zoneId must be a non-empty string`,
        );
      }
      const zoneId = rawZone.zoneId.trim();
      if (seenZoneIds.has(zoneId)) {
        throw new StudioError(
          422,
          "DUPLICATE_ZONE_ID",
          `Duplicate zoneId '${zoneId}' in cardZones`,
        );
      }
      seenZoneIds.add(zoneId);

      const label = validateLocalizedText(
        rawZone.label,
        `cardZones[${i}].label`,
      );

      if (
        typeof rawZone.owner !== "string" ||
        !VALID_ZONE_OWNERS.has(rawZone.owner as ZoneOwnerScope)
      ) {
        throw new StudioError(
          422,
          "VALIDATION_ERROR",
          `cardZones[${i}].owner must be one of: seat, team, shared`,
        );
      }
      if (
        typeof rawZone.visibility !== "string" ||
        !VALID_ZONE_VISIBILITIES.has(rawZone.visibility as ZoneVisibility)
      ) {
        throw new StudioError(
          422,
          "VALIDATION_ERROR",
          `cardZones[${i}].visibility must be one of: public, team, owner_only, hidden`,
        );
      }
      if (
        typeof rawZone.kind !== "string" ||
        !VALID_ZONE_KINDS.has(rawZone.kind as ZoneKind)
      ) {
        throw new StudioError(
          422,
          "VALIDATION_ERROR",
          `cardZones[${i}].kind must be one of: pile, fan, row, grid, slot, stack`,
        );
      }
      if (typeof rawZone.anchor !== "string" || rawZone.anchor.trim() === "") {
        throw new StudioError(
          422,
          "VALIDATION_ERROR",
          `cardZones[${i}].anchor must be a non-empty string`,
        );
      }

      const zone: ZoneSpec = {
        zoneId,
        label,
        owner: rawZone.owner as ZoneOwnerScope,
        visibility: rawZone.visibility as ZoneVisibility,
        kind: rawZone.kind as ZoneKind,
        anchor: rawZone.anchor as ZoneSpec["anchor"],
      };
      if (rawZone.maxSlots !== undefined) {
        if (
          typeof rawZone.maxSlots !== "number" ||
          !Number.isInteger(rawZone.maxSlots) ||
          rawZone.maxSlots < 0
        ) {
          throw new StudioError(
            422,
            "VALIDATION_ERROR",
            `cardZones[${i}].maxSlots must be a non-negative integer`,
          );
        }
        zone.maxSlots = rawZone.maxSlots;
      }
      if (rawZone.rowIndex !== undefined) {
        if (
          typeof rawZone.rowIndex !== "number" ||
          !Number.isInteger(rawZone.rowIndex)
        ) {
          throw new StudioError(
            422,
            "VALIDATION_ERROR",
            `cardZones[${i}].rowIndex must be an integer`,
          );
        }
        zone.rowIndex = rawZone.rowIndex;
      }
      if (rawZone.ordered !== undefined) {
        if (typeof rawZone.ordered !== "boolean") {
          throw new StudioError(
            422,
            "VALIDATION_ERROR",
            `cardZones[${i}].ordered must be a boolean`,
          );
        }
        zone.ordered = rawZone.ordered;
      }
      validatedZones.push(zone);
    }

    const nextBoard: BoardTopologySpec = {
      layoutMode: layoutMode as BoardLayoutMode,
      cardZones: validatedZones,
    };
    if (input.hexMap !== undefined) {
      if (!isPlainObject(input.hexMap)) {
        throw new StudioError(
          422,
          "VALIDATION_ERROR",
          "hexMap must be an object when provided",
        );
      }
      nextBoard.hexMap = input.hexMap as NonNullable<
        BoardTopologySpec["hexMap"]
      >;
    }
    if (input.tracks !== undefined) {
      if (!Array.isArray(input.tracks) || !input.tracks.every(isPlainObject)) {
        throw new StudioError(
          422,
          "VALIDATION_ERROR",
          "tracks must be an array of objects when provided",
        );
      }
      nextBoard.tracks = input.tracks as NonNullable<
        BoardTopologySpec["tracks"]
      >;
    }
    if (input.dicePool !== undefined) {
      if (!isPlainObject(input.dicePool)) {
        throw new StudioError(
          422,
          "VALIDATION_ERROR",
          "dicePool must be an object when provided",
        );
      }
      nextBoard.dicePool = input.dicePool as NonNullable<
        BoardTopologySpec["dicePool"]
      >;
    }

    const manifest = readPackManifest(pack);
    const boardPath = resolveInsideDirForWrite(
      pack.packDir,
      manifest.boardFile,
    );
    withReadOnlyPackGuard(pack.packId, () => {
      atomicWriteFileSync(boardPath, JSON.stringify(nextBoard, null, 2) + "\n");
    });
    clearDistFreshnessCache(pack.packDir);
    return getPackDetail(pack, registry);
  });
}

type CardFileEnvelope =
  | { shape: "array"; cards: CardMetadata[] }
  | { shape: "object"; raw: Record<string, unknown>; cards: CardMetadata[] };

type CardFileFacets = {
  setIds: string[];
  cardTypes: string[];
  colors: string[];
};

type CachedCardFile = {
  dev: number;
  ino: number;
  mtimeMs: number;
  ctimeMs: number;
  size: number;
  approxBytes?: number;
  envelope: CardFileEnvelope;
  digests?: Array<string | undefined>;
  searchHaystacks?: Array<string | undefined>;
  byCardId?: Map<string, number>;
  facets?: CardFileFacets;
};

type CatalogLocation = {
  relFile: string;
  fullPath: string;
  fileIndex: number;
  index: number;
  globalIndex: number;
};

export type LazyCardEntry = {
  card: CardMetadata;
  cardFile: string;
  getSourceDigest: () => string;
  getSearchText: () => string;
};

type CatalogSearchIndex = {
  texts: string[];
  masks: Int32Array;
};

type CatalogIndexEntry = {
  resolvedManifestPath: string;
  manifestSig: string;
  resolvedCardFiles: string[];
  fileSigs: string[];
  manifest: PackManifest;
  totalCards: number;
  sets: string[];
  cardTypes: string[];
  colors: string[];
  locationByCardId: Map<string, CatalogLocation>;
  lazyEntries?: LazyCardEntry[];
  searchIndex?: CatalogSearchIndex;
  catalog?: CardCatalog;
  effectiveCatalogByFormat: Map<string, CardCatalog>;
  presetValidations?: PresetValidationResult[];
};

const MAX_CARD_FILE_CACHE = 64;
const MAX_CARD_FILE_CACHE_BYTES = 128 * 1024 * 1024;
let cardFileCacheMaxBytes = MAX_CARD_FILE_CACHE_BYTES;
const cardFileCache = new Map<string, CachedCardFile>();
const MAX_CATALOG_INDEX_CACHE = 16;
const catalogIndexCache = new Map<string, CatalogIndexEntry>();
const DIST_FRESHNESS_TTL_MS = 2_000;
const MAX_DIST_FRESHNESS_CACHE = 32;
const distFreshnessCache = new Map<
  string,
  {
    manifestSig: string;
    checkedAtMs: number;
    result: { hasDist: boolean; distFreshness: DistFreshness };
  }
>();
const DIST_STAGE_FILE_ORDER = [
  "manifest.json",
  "board.json",
  "catalog.json",
  "client-pack.json",
  "rules.es5.js",
] as const;

const distContentSha256Cache = new Map<
  string,
  {
    distSig: string;
    checkedAtMs: number;
    sha256: string | null;
  }
>();

const distStageSha256Cache = new Map<
  string,
  {
    distSig: string;
    checkedAtMs: number;
    sha256: string | null;
  }
>();

function estimateCardFileBytes(entry: CachedCardFile): number {
  return Math.max(512, entry.size * 3);
}

function putCardFileCacheEntry(filePath: string, entry: CachedCardFile): void {
  entry.approxBytes = estimateCardFileBytes(entry);
  cardFileCache.delete(filePath);
  cardFileCache.set(filePath, entry);
  let totalBytes = 0;
  for (const cached of cardFileCache.values()) {
    totalBytes += cached.approxBytes ?? estimateCardFileBytes(cached);
  }
  while (
    cardFileCache.size > MAX_CARD_FILE_CACHE ||
    (cardFileCache.size > 1 && totalBytes > cardFileCacheMaxBytes)
  ) {
    const oldest = cardFileCache.entries().next();
    if (oldest.done) break;
    const [oldKey, oldVal] = oldest.value;
    cardFileCache.delete(oldKey);
    totalBytes -= oldVal.approxBytes ?? estimateCardFileBytes(oldVal);
  }
}

export function setMaxCardFileCacheBytesForTests(
  maxBytes: number | null,
): void {
  cardFileCacheMaxBytes =
    maxBytes !== null && Number.isFinite(maxBytes) && maxBytes > 0
      ? Math.trunc(maxBytes)
      : MAX_CARD_FILE_CACHE_BYTES;
}

export function getPackCacheStats(): {
  cardFiles: number;
  catalogIndexes: number;
  cardFileBytes: number;
  distCaches: {
    distFreshness: number;
    distContentSha256: number;
    distStageSha256: number;
  };
} {
  let cardFileBytes = 0;
  for (const cached of cardFileCache.values()) {
    cardFileBytes += cached.approxBytes ?? estimateCardFileBytes(cached);
  }
  return {
    cardFiles: cardFileCache.size,
    catalogIndexes: catalogIndexCache.size,
    cardFileBytes,
    distCaches: {
      distFreshness: distFreshnessCache.size,
      distContentSha256: distContentSha256Cache.size,
      distStageSha256: distStageSha256Cache.size,
    },
  };
}

const packEvictionListeners = new Set<(packDir?: string) => void>();

export function registerPackEvictionListener(
  listener: (packDir?: string) => void,
): () => void {
  packEvictionListeners.add(listener);
  return () => {
    packEvictionListeners.delete(listener);
  };
}

export function clearDistFreshnessCache(packDir?: string): void {
  if (packDir) {
    const key = packLockKey(packDir);
    const distKey = packLockKey(path.join(packDir, "dist"));
    distFreshnessCache.delete(key);
    distContentSha256Cache.delete(key);
    distContentSha256Cache.delete(distKey);
    distStageSha256Cache.delete(key);
    distStageSha256Cache.delete(distKey);
  } else {
    distFreshnessCache.clear();
    distContentSha256Cache.clear();
    distStageSha256Cache.clear();
  }
}

export function evictPackCaches(packDir?: string): void {
  if (packDir) {
    const key = packLockKey(packDir);
    const prefix = key.endsWith(path.sep) ? key : `${key}${path.sep}`;
    catalogIndexCache.delete(key);
    for (const fileKey of Array.from(cardFileCache.keys())) {
      const normalized = packLockKey(fileKey);
      if (normalized === key || normalized.startsWith(prefix)) {
        cardFileCache.delete(fileKey);
      }
    }
    clearDistFreshnessCache(packDir);
  } else {
    catalogIndexCache.clear();
    cardFileCache.clear();
    clearDistFreshnessCache();
  }
  for (const listener of packEvictionListeners) {
    try {
      listener(packDir);
    } catch {
      // Cache eviction listeners must not fail caller operations
    }
  }
}

function getDirectorySha256WithFormat(
  targetDir: string,
  cache: Map<
    string,
    { distSig: string; checkedAtMs: number; sha256: string | null }
  >,
  fileOrder: readonly string[],
  includeLengthPrefix: boolean,
): string | null {
  const cacheKey = packLockKey(targetDir);
  const filePaths = fileOrder.map((file) => resolveInsideDir(targetDir, file));
  const sig = filePaths.map(statSignature).join("|");
  const nowMs = Date.now();
  const cached = cache.get(cacheKey);
  if (
    cached &&
    cached.distSig === sig &&
    nowMs - cached.checkedAtMs < DIST_FRESHNESS_TTL_MS
  ) {
    cache.delete(cacheKey);
    cache.set(cacheKey, cached);
    return cached.sha256;
  }

  let sha256: string | null = null;
  try {
    const hasher = crypto.createHash("sha256");
    for (let i = 0; i < fileOrder.length; i++) {
      const file = fileOrder[i]!;
      const filePath = filePaths[i]!;
      if (!fs.statSync(filePath).isFile()) {
        throw new Error("missing");
      }
      const buf = fs.readFileSync(filePath);
      if (includeLengthPrefix) {
        hasher.update(`${file}\0${buf.length}\0`);
        hasher.update(buf);
      } else {
        hasher.update(file);
        hasher.update("\0");
        hasher.update(buf);
        hasher.update("\0");
      }
    }
    sha256 = hasher.digest("hex");
  } catch {
    sha256 = null;
  }

  cache.delete(cacheKey);
  cache.set(cacheKey, {
    distSig: sig,
    checkedAtMs: nowMs,
    sha256,
  });
  if (cache.size > MAX_DIST_FRESHNESS_CACHE) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey !== undefined) cache.delete(oldestKey);
  }
  return sha256;
}

export function getDirectoryContentSha256(targetDir: string): string | null {
  return getDirectorySha256WithFormat(
    targetDir,
    distContentSha256Cache,
    DIST_REQUIRED_FILES,
    false,
  );
}

export function getDistContentSha256(packDir: string): string | null {
  return getDirectoryContentSha256(resolveInsideDir(packDir, "dist"));
}

/**
 * Computes the pack directory SHA-256 using `scripts/stage-packs.mjs`'s
 * `computePackContentSha256` file order and length-prefixed framing.
 */
export function getDirectoryStageSha256(targetDir: string): string | null {
  return getDirectorySha256WithFormat(
    targetDir,
    distStageSha256Cache,
    DIST_STAGE_FILE_ORDER,
    true,
  );
}

export function getDistStageSha256(packDir: string): string | null {
  return getDirectoryStageSha256(resolveInsideDir(packDir, "dist"));
}

function statSignature(filePath: string): string {
  try {
    const st = fs.statSync(filePath);
    return `${st.dev}:${st.ino}:${st.mtimeMs}:${st.ctimeMs}:${st.size}`;
  } catch {
    return "missing";
  }
}

function computeCardSearchText(card: CardMetadata): string {
  const traits = Array.isArray(card.traits) ? card.traits : [];
  const keywords = Array.isArray(card.keywords) ? card.keywords : [];
  return [
    card.cardId,
    card.setId,
    card.name?.en ?? "",
    card.name?.ja ?? "",
    card.name?.zh ?? "",
    card.text?.en ?? "",
    card.text?.ja ?? "",
    card.text?.zh ?? "",
    ...traits,
    ...keywords,
  ]
    .join(" ")
    .toLowerCase();
}

function resolveSearchHaystackAt(
  cached: CachedCardFile,
  index: number,
): string {
  if (!cached.searchHaystacks) {
    cached.searchHaystacks = new Array<string | undefined>(
      cached.envelope.cards.length,
    );
  }
  let text = cached.searchHaystacks[index];
  if (text === undefined) {
    text = computeCardSearchText(cached.envelope.cards[index]!);
    cached.searchHaystacks[index] = text;
  }
  return text;
}

function resolveCardIndexMap(cached: CachedCardFile): Map<string, number> {
  if (!cached.byCardId) {
    const map = new Map<string, number>();
    const cards = cached.envelope.cards;
    for (let i = 0; i < cards.length; i++) {
      const id = cards[i]?.cardId;
      if (typeof id === "string" && !map.has(id)) {
        map.set(id, i);
      }
    }
    cached.byCardId = map;
  }
  return cached.byCardId;
}

function resolveCardFileFacets(cached: CachedCardFile): CardFileFacets {
  if (!cached.facets) {
    const setIds = new Set<string>();
    const cardTypes = new Set<string>();
    const colors = new Set<string>();
    for (const card of cached.envelope.cards) {
      if (typeof card.setId === "string") setIds.add(card.setId);
      if (typeof card.cardType === "string") cardTypes.add(card.cardType);
      if (Array.isArray(card.colors)) {
        for (const c of card.colors) colors.add(c);
      }
    }
    cached.facets = {
      setIds: Array.from(setIds),
      cardTypes: Array.from(cardTypes),
      colors: Array.from(colors),
    };
  }
  return cached.facets;
}

function parseCardFileEnvelope(filePath: string): CardFileEnvelope {
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as unknown;
  } catch {
    throw new StudioError(
      422,
      "INVALID_CARD_FILE",
      `Card file ${path.basename(filePath)} contains invalid JSON`,
    );
  }
  if (Array.isArray(parsed)) {
    return { shape: "array", cards: parsed as CardMetadata[] };
  }
  if (
    parsed !== null &&
    typeof parsed === "object" &&
    Array.isArray((parsed as { cards?: unknown }).cards)
  ) {
    const obj = parsed as Record<string, unknown>;
    return {
      shape: "object",
      raw: obj,
      cards: obj.cards as CardMetadata[],
    };
  }
  throw new StudioError(
    422,
    "INVALID_CARD_FILE",
    `Card file ${path.basename(filePath)} must be a CardMetadata[] or { cards: CardMetadata[] }`,
  );
}

function getCachedCardFile(filePath: string): CachedCardFile {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(filePath);
  } catch (err) {
    cardFileCache.delete(filePath);
    throw err;
  }
  const existing = cardFileCache.get(filePath);
  if (
    existing &&
    existing.dev === stat.dev &&
    existing.ino === stat.ino &&
    existing.mtimeMs === stat.mtimeMs &&
    existing.ctimeMs === stat.ctimeMs &&
    existing.size === stat.size
  ) {
    // Refresh LRU order
    cardFileCache.delete(filePath);
    cardFileCache.set(filePath, existing);
    return existing;
  }
  let envelope: CardFileEnvelope;
  try {
    envelope = parseCardFileEnvelope(filePath);
  } catch (err) {
    cardFileCache.delete(filePath);
    throw err;
  }
  const entry: CachedCardFile = {
    dev: stat.dev,
    ino: stat.ino,
    mtimeMs: stat.mtimeMs,
    ctimeMs: stat.ctimeMs,
    size: stat.size,
    envelope,
  };
  putCardFileCacheEntry(filePath, entry);
  return entry;
}

function resolveDigestAt(cached: CachedCardFile, index: number): string {
  if (!cached.digests) {
    cached.digests = new Array<string | undefined>(
      cached.envelope.cards.length,
    );
  }
  let digest = cached.digests[index];
  if (digest === undefined) {
    digest = computeCardSourceDigest(cached.envelope.cards[index]!);
    cached.digests[index] = digest;
  }
  return digest;
}

function fillThreeGramMask(
  text: string,
  out: Int32Array,
  baseOffset: number,
): void {
  let w0 = 0;
  let w1 = 0;
  let w2 = 0;
  let w3 = 0;
  for (let i = 0; i + 2 < text.length; i++) {
    const h =
      (Math.imul(text.charCodeAt(i), 131) +
        Math.imul(text.charCodeAt(i + 1), 31) +
        text.charCodeAt(i + 2)) &
      127;
    const bit = 1 << (h & 31);
    const word = h >>> 5;
    if (word === 0) w0 |= bit;
    else if (word === 1) w1 |= bit;
    else if (word === 2) w2 |= bit;
    else w3 |= bit;
  }
  out[baseOffset] = w0;
  out[baseOffset + 1] = w1;
  out[baseOffset + 2] = w2;
  out[baseOffset + 3] = w3;
}

const queryMaskScratch = new Int32Array(4);

function getOrBuildCatalogIndex(pack: DiscoveredPack): CatalogIndexEntry {
  const key = packLockKey(pack.packDir);
  const existing = catalogIndexCache.get(key);
  if (existing) {
    const manifestSig = statSignature(existing.resolvedManifestPath);
    if (manifestSig === existing.manifestSig) {
      let filesMatch = true;
      const resolvedFiles = existing.resolvedCardFiles;
      for (let i = 0; i < resolvedFiles.length; i++) {
        if (statSignature(resolvedFiles[i]!) !== existing.fileSigs[i]) {
          filesMatch = false;
          break;
        }
      }
      if (filesMatch) {
        catalogIndexCache.delete(key);
        catalogIndexCache.set(key, existing);
        return existing;
      }
    }
  }

  const resolvedManifestPath = resolveInsideDir(pack.packDir, "manifest.json");
  const manifestSig = statSignature(resolvedManifestPath);
  const manifest = readPackManifest(pack);
  const resolvedCardFiles: string[] = [];
  const fileSigs: string[] = [];
  const locationByCardId = new Map<string, CatalogLocation>();
  const setIds = new Set<string>();
  const cardTypes = new Set<string>();
  const colors = new Set<string>();
  let totalCards = 0;

  for (let fileIndex = 0; fileIndex < manifest.cardFiles.length; fileIndex++) {
    const relFile = manifest.cardFiles[fileIndex]!;
    const full = resolveInsideDir(pack.packDir, relFile);
    resolvedCardFiles.push(full);
    const sig = statSignature(full);
    fileSigs.push(sig);
    if (sig === "missing") continue;
    const cached = getCachedCardFile(full);
    const cards = cached.envelope.cards;
    const baseOffset = totalCards;
    totalCards += cards.length;
    for (let i = 0; i < cards.length; i++) {
      const id = cards[i]?.cardId;
      if (typeof id === "string") {
        locationByCardId.set(id, {
          relFile,
          fullPath: full,
          fileIndex,
          index: i,
          globalIndex: baseOffset + i,
        });
      }
    }
    const facets = resolveCardFileFacets(cached);
    for (const s of facets.setIds) setIds.add(s);
    for (const t of facets.cardTypes) cardTypes.add(t);
    for (const c of facets.colors) colors.add(c);
  }

  const entry: CatalogIndexEntry = {
    resolvedManifestPath,
    manifestSig,
    resolvedCardFiles,
    fileSigs,
    manifest,
    totalCards,
    sets: Array.from(setIds).sort(),
    cardTypes: Array.from(cardTypes).sort(),
    colors: Array.from(colors).sort(),
    locationByCardId,
    effectiveCatalogByFormat: new Map(),
  };
  catalogIndexCache.delete(key);
  catalogIndexCache.set(key, entry);
  if (catalogIndexCache.size > MAX_CATALOG_INDEX_CACHE) {
    const oldestKey = catalogIndexCache.keys().next().value;
    if (oldestKey !== undefined) catalogIndexCache.delete(oldestKey);
  }
  return entry;
}

export function getPackCatalogSignature(pack: DiscoveredPack): string {
  const entry = getOrBuildCatalogIndex(pack);
  return crypto
    .createHash("sha256")
    .update(entry.manifestSig)
    .update("\0")
    .update(entry.fileSigs.join("|"))
    .digest("hex")
    .slice(0, 16);
}

function getCachedPackCatalog(
  pack: DiscoveredPack,
  indexEntry: CatalogIndexEntry,
): CardCatalog {
  if (!indexEntry.catalog) {
    const cards: Record<string, CardMetadata> = Object.create(null) as Record<
      string,
      CardMetadata
    >;
    for (const relFile of indexEntry.manifest.cardFiles) {
      const full = resolveInsideDir(pack.packDir, relFile);
      if (!fs.existsSync(full)) continue;
      const { envelope } = getCachedCardFile(full);
      for (const card of envelope.cards) {
        cards[card.cardId] = card;
      }
    }
    indexEntry.catalog = {
      packId: indexEntry.manifest.packId,
      packVersion: indexEntry.manifest.packVersion,
      cards,
    };
  }
  return indexEntry.catalog;
}

function getEffectiveCatalogForFormat(
  pack: DiscoveredPack,
  indexEntry: CatalogIndexEntry,
  format: FormatPolicy,
): CardCatalog {
  let effective = indexEntry.effectiveCatalogByFormat.get(format.formatId);
  if (!effective) {
    const base = getCachedPackCatalog(pack, indexEntry);
    effective = applyFormatOverrides(base, format.overrides);
    indexEntry.effectiveCatalogByFormat.set(format.formatId, effective);
  }
  return effective;
}

export function loadPackCardMetadataEntries(
  pack: DiscoveredPack,
  manifest?: PackManifest,
): Array<{ card: CardMetadata; cardFile: string }> {
  const m = manifest ?? readPackManifest(pack);
  const records: Array<{ card: CardMetadata; cardFile: string }> = [];
  for (const relFile of m.cardFiles) {
    const full = resolveInsideDir(pack.packDir, relFile);
    if (!fs.existsSync(full)) continue;
    const { envelope } = getCachedCardFile(full);
    for (const card of envelope.cards) {
      records.push({
        card,
        cardFile: relFile,
      });
    }
  }
  return records;
}

function manifestsMatchCardFiles(a: PackManifest, b: PackManifest): boolean {
  if (a === b) return true;
  if (a.cardFiles.length !== b.cardFiles.length) return false;
  for (let i = 0; i < a.cardFiles.length; i++) {
    if (a.cardFiles[i] !== b.cardFiles[i]) return false;
  }
  return true;
}

function buildLazyEntriesFromFiles(
  pack: DiscoveredPack,
  cardFiles: string[],
  resolvedFiles?: string[],
): LazyCardEntry[] {
  const records: LazyCardEntry[] = [];
  for (let fileIdx = 0; fileIdx < cardFiles.length; fileIdx++) {
    const relFile = cardFiles[fileIdx]!;
    const full = resolvedFiles
      ? resolvedFiles[fileIdx]!
      : resolveInsideDir(pack.packDir, relFile);
    if (!fs.existsSync(full)) continue;
    const cached = getCachedCardFile(full);
    const { cards } = cached.envelope;
    for (let i = 0; i < cards.length; i++) {
      records.push({
        card: cards[i]!,
        cardFile: relFile,
        getSourceDigest: () => resolveDigestAt(cached, i),
        getSearchText: () => resolveSearchHaystackAt(cached, i),
      });
    }
  }
  return records;
}

function ensureIndexLazyEntries(
  pack: DiscoveredPack,
  indexEntry: CatalogIndexEntry,
): LazyCardEntry[] {
  if (!indexEntry.lazyEntries) {
    indexEntry.lazyEntries = buildLazyEntriesFromFiles(
      pack,
      indexEntry.manifest.cardFiles,
      indexEntry.resolvedCardFiles,
    );
  }
  return indexEntry.lazyEntries;
}

function ensureIndexSearchData(
  pack: DiscoveredPack,
  indexEntry: CatalogIndexEntry,
): CatalogSearchIndex {
  if (!indexEntry.searchIndex) {
    const entries = ensureIndexLazyEntries(pack, indexEntry);
    const texts = new Array<string>(entries.length);
    const masks = new Int32Array(entries.length * 4);
    for (let i = 0; i < entries.length; i++) {
      const text = entries[i]!.getSearchText();
      texts[i] = text;
      fillThreeGramMask(text, masks, i * 4);
    }
    indexEntry.searchIndex = { texts, masks };
  }
  return indexEntry.searchIndex;
}

/**
 * Returns card metadata entries with lazy, cache-backed SHA-256 digest and search haystack lookup
 * so callers can filter/paginate without hashing and still reuse cached digests.
 */
export function loadPackCardLazyEntries(
  pack: DiscoveredPack,
  manifest?: PackManifest,
): LazyCardEntry[] {
  const indexEntry = getOrBuildCatalogIndex(pack);
  if (!manifest || manifestsMatchCardFiles(indexEntry.manifest, manifest)) {
    return ensureIndexLazyEntries(pack, indexEntry).slice();
  }
  return buildLazyEntriesFromFiles(pack, manifest.cardFiles);
}

/**
 * Filters cached card entries using a precomputed 2-gram signature bitmask for fast substring search.
 */
export function filterPackCardLazyEntries(
  pack: DiscoveredPack,
  options?: {
    preloadedManifest?: PackManifest;
    q?: string;
    setId?: string;
    cardType?: string;
    color?: string;
  },
): LazyCardEntry[] {
  const q = (options?.q ?? "").trim().toLowerCase();
  const setId = (options?.setId ?? "").trim();
  const cardType = (options?.cardType ?? "").trim();
  const color = (options?.color ?? "").trim();

  const indexEntry = getOrBuildCatalogIndex(pack);
  const preloaded = options?.preloadedManifest;
  const canUseIndex =
    !preloaded || manifestsMatchCardFiles(indexEntry.manifest, preloaded);

  if (!canUseIndex && preloaded) {
    const entries = buildLazyEntriesFromFiles(pack, preloaded.cardFiles);
    if (!q && !setId && !cardType && !color) return entries;
    return entries.filter((rec) => {
      const { card } = rec;
      if (setId && card.setId !== setId) return false;
      if (cardType && card.cardType !== cardType) return false;
      const colors = Array.isArray(card.colors) ? card.colors : [];
      if (color && !colors.includes(color)) return false;
      if (q && !rec.getSearchText().includes(q)) return false;
      return true;
    });
  }

  const entries = ensureIndexLazyEntries(pack, indexEntry);
  if (!q && !setId && !cardType && !color) {
    return entries.slice();
  }

  const searchData = q ? ensureIndexSearchData(pack, indexEntry) : null;
  const useTriMask = q.length >= 3;
  let q0 = 0;
  let q1 = 0;
  let q2 = 0;
  let q3 = 0;
  if (useTriMask) {
    fillThreeGramMask(q, queryMaskScratch, 0);
    q0 = queryMaskScratch[0]!;
    q1 = queryMaskScratch[1]!;
    q2 = queryMaskScratch[2]!;
    q3 = queryMaskScratch[3]!;
  }
  const out: LazyCardEntry[] = [];
  const masks = searchData?.masks;
  const texts = searchData?.texts;
  const hasFacetFilters = setId !== "" || cardType !== "" || color !== "";

  for (let i = 0; i < entries.length; i++) {
    if (masks && texts) {
      if (useTriMask) {
        const base = i * 4;
        if (
          (masks[base]! & q0) !== q0 ||
          (masks[base + 1]! & q1) !== q1 ||
          (masks[base + 2]! & q2) !== q2 ||
          (masks[base + 3]! & q3) !== q3
        ) {
          continue;
        }
      }
      if (!texts[i]!.includes(q)) continue;
    }
    const rec = entries[i]!;
    if (hasFacetFilters) {
      const { card } = rec;
      if (setId && card.setId !== setId) continue;
      if (cardType && card.cardType !== cardType) continue;
      if (color) {
        const colors = Array.isArray(card.colors) ? card.colors : [];
        if (!colors.includes(color)) continue;
      }
    }
    out.push(rec);
  }
  return out;
}

export function loadPackCardRecords(
  pack: DiscoveredPack,
  manifest?: PackManifest,
): CardRecordWithSource[] {
  const m = manifest ?? readPackManifest(pack);
  const records: CardRecordWithSource[] = [];
  for (const relFile of m.cardFiles) {
    const full = resolveInsideDir(pack.packDir, relFile);
    if (!fs.existsSync(full)) continue;
    const cached = getCachedCardFile(full);
    const { cards } = cached.envelope;
    for (let i = 0; i < cards.length; i++) {
      records.push({
        card: cards[i]!,
        cardFile: relFile,
        sourceDigest: resolveDigestAt(cached, i),
      });
    }
  }
  return records;
}

export function buildCardCatalog(
  manifest: PackManifest,
  records: ReadonlyArray<{ card: CardMetadata }>,
): CardCatalog {
  const cards: Record<string, CardMetadata> = {};
  for (const rec of records) {
    cards[rec.card.cardId] = rec.card;
  }
  return {
    packId: manifest.packId,
    packVersion: manifest.packVersion,
    cards,
  };
}

function getLatestMtimeMs(pathsToCheck: string[]): number {
  let latest = 0;
  for (const p of pathsToCheck) {
    try {
      const stat = fs.statSync(p);
      if (stat.mtimeMs > latest) latest = stat.mtimeMs;
    } catch {
      // ignore missing file
    }
  }
  return latest;
}

const DIST_REQUIRED_FILES = [
  "manifest.json",
  "board.json",
  "catalog.json",
  "rules.es5.js",
  "client-pack.json",
] as const;

export function computeDistFreshness(
  pack: DiscoveredPack,
  manifest: PackManifest,
): { hasDist: boolean; distFreshness: DistFreshness } {
  const cacheKey = packLockKey(pack.packDir);
  const directInputPaths = [
    pack.manifestPath,
    resolveInsideDir(pack.packDir, manifest.boardFile),
    resolveInsideDir(pack.packDir, manifest.rulesEntry),
    ...manifest.cardFiles.map((f) => resolveInsideDir(pack.packDir, f)),
  ];
  const distPaths = DIST_REQUIRED_FILES.map((file) =>
    resolveInsideDir(pack.packDir, "dist", file),
  );
  let srcSig = "missing";
  try {
    srcSig = statSignature(resolveInsideDir(pack.packDir, "src"));
  } catch {
    srcSig = "missing";
  }
  const cacheSig = [
    ...directInputPaths.map(statSignature),
    ...distPaths.map(statSignature),
    srcSig,
  ].join("|");
  const nowMs = Date.now();
  const cached = distFreshnessCache.get(cacheKey);
  if (
    cached &&
    cached.manifestSig === cacheSig &&
    nowMs - cached.checkedAtMs < DIST_FRESHNESS_TTL_MS
  ) {
    distFreshnessCache.delete(cacheKey);
    distFreshnessCache.set(cacheKey, cached);
    return { ...cached.result };
  }

  const distMtimes: Array<number | null> = distPaths.map((p) => {
    try {
      return fs.statSync(p).mtimeMs;
    } catch {
      return null;
    }
  });
  const presentMtimes = distMtimes.filter((m): m is number => m !== null);
  let result: { hasDist: boolean; distFreshness: DistFreshness };
  if (presentMtimes.length === 0) {
    result = { hasDist: false, distFreshness: "missing" };
  } else if (presentMtimes.length < DIST_REQUIRED_FILES.length) {
    result = { hasDist: true, distFreshness: "stale" };
  } else {
    const distTime = Math.min(...presentMtimes);
    if (getLatestMtimeMs(directInputPaths) > distTime) {
      result = { hasDist: true, distFreshness: "stale" };
    } else {
      const visited = new Set<string>();
      function isDirTreeNewerThan(dirPath: string): boolean {
        let stat: fs.Stats | undefined;
        try {
          stat = fs.statSync(dirPath, { throwIfNoEntry: false });
        } catch {
          return false;
        }
        if (stat?.isFile()) return stat.mtimeMs > distTime;
        if (!stat?.isDirectory()) return false;
        const real = fs.realpathSync(dirPath);
        if (visited.has(real)) return false;
        visited.add(real);
        let entries: fs.Dirent[];
        try {
          entries = fs.readdirSync(dirPath, { withFileTypes: true });
        } catch {
          return false;
        }
        for (const entry of entries) {
          if (entry.name === "node_modules" || entry.name === "dist") continue;
          let childPath: string;
          if (entry.isSymbolicLink()) {
            try {
              childPath = resolveInsideDir(
                pack.packDir,
                path.relative(pack.packDir, path.join(dirPath, entry.name)),
              );
            } catch (err) {
              if (err instanceof StudioError && err.code === "PATH_TRAVERSAL") {
                continue;
              }
              throw err;
            }
          } else {
            childPath = path.join(dirPath, entry.name);
          }
          if (entry.isDirectory() || entry.isSymbolicLink()) {
            if (isDirTreeNewerThan(childPath)) return true;
          } else if (entry.isFile()) {
            try {
              if (fs.statSync(childPath).mtimeMs > distTime) return true;
            } catch {
              // ignore missing file
            }
          }
        }
        return false;
      }
      let srcRoot: string | null = null;
      try {
        srcRoot = resolveInsideDir(pack.packDir, "src");
      } catch (err) {
        if (!(err instanceof StudioError && err.code === "PATH_TRAVERSAL")) {
          throw err;
        }
      }
      const stale = srcRoot !== null && isDirTreeNewerThan(srcRoot);
      result = {
        hasDist: true,
        distFreshness: stale ? "stale" : "fresh",
      };
    }
  }

  distFreshnessCache.delete(cacheKey);
  distFreshnessCache.set(cacheKey, {
    manifestSig: cacheSig,
    checkedAtMs: nowMs,
    result,
  });
  if (distFreshnessCache.size > MAX_DIST_FRESHNESS_CACHE) {
    const oldestKey = distFreshnessCache.keys().next().value;
    if (oldestKey !== undefined) distFreshnessCache.delete(oldestKey);
  }
  return { ...result };
}

export function buildPackSummary(
  pack: DiscoveredPack,
  registry: WorkspaceRegistry,
  preloaded?: {
    manifest: PackManifest;
    cardCount: number;
  },
): PackSummary {
  const indexEntry = preloaded ? null : getOrBuildCatalogIndex(pack);
  const manifest = preloaded?.manifest ?? indexEntry!.manifest;
  const cardCount = preloaded?.cardCount ?? indexEntry!.totalCards;
  const compat = checkEngineCompat(manifest.engineCompat);
  const { hasDist, distFreshness } = computeDistFreshness(pack, manifest);
  const assetNamespace =
    pack.studioConfig?.assetNamespace ??
    manifest.assetNamespace ??
    manifest.packId;

  const summary: PackSummary = {
    packId: manifest.packId,
    packVersion: manifest.packVersion,
    name: manifest.name,
    source: pack.source,
    packDir: pack.packDir,
    cardCount,
    formatCount: manifest.formats.length,
    presetCount: manifest.presets.length,
    locales: manifest.locales,
    assetNamespace,
    compat,
    distFreshness,
    hasDist,
    writable: isDirWritable(pack.packDir),
    studioConfig: pack.studioConfig,
    trust: registry.getPackTrustInfo(pack),
    ...(pack.studioConfigError
      ? { studioConfigError: pack.studioConfigError }
      : {}),
  };
  if (manifest.description !== undefined) {
    summary.description = manifest.description;
  }
  return summary;
}

export function listPackSummaries(registry: WorkspaceRegistry): PackSummary[] {
  return registry.listDiscoveredPacks().map((pack): PackSummary => {
    try {
      return buildPackSummary(pack, registry);
    } catch (err) {
      const loadError = err instanceof Error ? err.message : String(err);
      return {
        loadError,
        packId: pack.packId,
        packVersion: "unknown",
        name: { en: pack.packId },
        source: pack.source,
        packDir: pack.packDir,
        cardCount: 0,
        formatCount: 0,
        presetCount: 0,
        locales: [],
        assetNamespace: pack.packId,
        compat: {
          ok: false,
          protocolVersion: PLATFORM_PROTOCOL_VERSION,
          sdkApiVersion: SDK_API_VERSION,
          errors: [loadError],
          warnings: [],
        },
        distFreshness: "missing",
        hasDist: false,
        studioConfig: pack.studioConfig,
        trust: registry.getPackTrustInfo(pack),
        ...(pack.studioConfigError
          ? { studioConfigError: pack.studioConfigError }
          : {}),
      };
    }
  });
}

export function validateAllPresets(
  manifest: PackManifest,
  catalog: CardCatalog,
): PresetValidationResult[] {
  const results: PresetValidationResult[] = [];
  const formatMap = new Map<string, FormatPolicy>();
  const effectiveCatalogByFormat = new Map<string, CardCatalog>();
  for (const fmt of manifest.formats) {
    formatMap.set(fmt.formatId, fmt);
  }

  for (const preset of manifest.presets) {
    const targetFormats =
      preset.formatIds.length > 0
        ? preset.formatIds
        : manifest.formats.map((f) => f.formatId);
    for (const formatId of targetFormats) {
      const format = formatMap.get(formatId);
      if (!format) {
        results.push({
          presetId: preset.id,
          formatId,
          legal: false,
          errors: [
            {
              code: "UNKNOWN_FORMAT",
              message: `Preset '${preset.id}' references missing format '${formatId}'`,
            },
          ],
        });
        continue;
      }
      let effectiveCatalog = effectiveCatalogByFormat.get(formatId);
      if (!effectiveCatalog) {
        effectiveCatalog = applyFormatOverrides(catalog, format.overrides);
        effectiveCatalogByFormat.set(formatId, effectiveCatalog);
      }
      const outcome = validateDeckAgainstFormat(
        preset.deck,
        format,
        effectiveCatalog,
      );
      results.push({
        presetId: preset.id,
        formatId,
        legal: outcome.ok,
        errors: outcome.ok ? [] : outcome.errors,
      });
    }
  }
  return results;
}

export function getPackDetail(
  pack: DiscoveredPack,
  registry: WorkspaceRegistry,
): PackDetail {
  let manifest!: PackManifest;
  let board!: ReturnType<typeof readPackBoard>;
  let indexEntry!: CatalogIndexEntry;
  for (let attempt = 0; attempt < 3; attempt++) {
    const sigBefore = statSignature(pack.manifestPath);
    const preReadManifest = readPackManifest(pack);
    board = readPackBoard(pack, preReadManifest);
    indexEntry = getOrBuildCatalogIndex(pack);
    manifest = indexEntry.manifest;
    const sigAfter = statSignature(pack.manifestPath);
    if (sigBefore === sigAfter && indexEntry.manifestSig === sigBefore) {
      break;
    }
    if (attempt < 2) {
      catalogIndexCache.delete(packLockKey(pack.packDir));
    }
  }
  const summary = buildPackSummary(pack, registry, {
    manifest,
    cardCount: indexEntry.totalCards,
  });
  if (!indexEntry.presetValidations) {
    const catalog = getCachedPackCatalog(pack, indexEntry);
    const results: PresetValidationResult[] = [];
    const formatMap = new Map<string, FormatPolicy>();
    for (const fmt of manifest.formats) {
      formatMap.set(fmt.formatId, fmt);
    }
    for (const preset of manifest.presets) {
      const targetFormats =
        preset.formatIds.length > 0
          ? preset.formatIds
          : manifest.formats.map((f) => f.formatId);
      for (const formatId of targetFormats) {
        const format = formatMap.get(formatId);
        if (!format) {
          results.push({
            presetId: preset.id,
            formatId,
            legal: false,
            errors: [
              {
                code: "UNKNOWN_FORMAT",
                message: `Preset '${preset.id}' references missing format '${formatId}'`,
              },
            ],
          });
          continue;
        }
        const effectiveCatalog = getEffectiveCatalogForFormat(
          pack,
          indexEntry,
          format,
        );
        const outcome = validateDeckAgainstFormat(
          preset.deck,
          format,
          effectiveCatalog,
        );
        results.push({
          presetId: preset.id,
          formatId,
          legal: outcome.ok,
          errors: outcome.ok ? [] : outcome.errors,
        });
      }
    }
    indexEntry.presetValidations = results;
  }

  return {
    summary,
    manifest,
    board,
    presetValidations: indexEntry.presetValidations,
    sets: indexEntry.sets,
    cardTypes: indexEntry.cardTypes,
    colors: indexEntry.colors,
  };
}

function validateFormatPolicy(raw: unknown, index: number): FormatPolicy {
  if (!isPlainObject(raw)) {
    throw new StudioError(
      422,
      "VALIDATION_ERROR",
      `formats[${index}] must be an object`,
    );
  }
  if (typeof raw.formatId !== "string" || !raw.formatId.trim()) {
    throw new StudioError(
      422,
      "VALIDATION_ERROR",
      `formats[${index}].formatId must be a non-empty string`,
    );
  }
  validateLocalizedText(raw.name, `formats[${index}].name`);
  if (raw.description !== undefined) {
    validateLocalizedText(
      raw.description,
      `formats[${index}].description`,
      true,
    );
  }
  if (
    typeof raw.seatCount !== "number" ||
    !Number.isInteger(raw.seatCount) ||
    raw.seatCount < 1
  ) {
    throw new StudioError(
      422,
      "VALIDATION_ERROR",
      `formats[${index}].seatCount must be a positive integer`,
    );
  }
  if (
    raw.minSeats !== undefined &&
    (typeof raw.minSeats !== "number" ||
      !Number.isInteger(raw.minSeats) ||
      raw.minSeats < 1)
  ) {
    throw new StudioError(
      422,
      "VALIDATION_ERROR",
      `formats[${index}].minSeats must be a positive integer`,
    );
  }
  if (
    raw.turnSchedule !== "alternating_seat" &&
    raw.turnSchedule !== "simultaneous_team" &&
    raw.turnSchedule !== "n_pattern_team"
  ) {
    throw new StudioError(
      422,
      "VALIDATION_ERROR",
      `formats[${index}].turnSchedule is invalid`,
    );
  }
  if (raw.roomKind !== "single_table" && raw.roomKind !== "team_series") {
    throw new StudioError(
      422,
      "VALIDATION_ERROR",
      `formats[${index}].roomKind is invalid`,
    );
  }
  if (!isPlainObject(raw.deckRules) || !Array.isArray(raw.deckRules.sections)) {
    throw new StudioError(
      422,
      "VALIDATION_ERROR",
      `formats[${index}].deckRules.sections must be an array`,
    );
  }
  for (let sIdx = 0; sIdx < raw.deckRules.sections.length; sIdx++) {
    const sec = raw.deckRules.sections[sIdx];
    if (!isPlainObject(sec)) {
      throw new StudioError(
        422,
        "VALIDATION_ERROR",
        `formats[${index}].deckRules.sections[${sIdx}] must be an object`,
      );
    }
    if (typeof sec.sectionId !== "string" || !sec.sectionId.trim()) {
      throw new StudioError(
        422,
        "VALIDATION_ERROR",
        `formats[${index}].deckRules.sections[${sIdx}].sectionId must be a non-empty string`,
      );
    }
    if (sec.label !== undefined) {
      validateLocalizedText(
        sec.label,
        `formats[${index}].deckRules.sections[${sIdx}].label`,
      );
    }
    if (
      typeof sec.minCards !== "number" ||
      !Number.isFinite(sec.minCards) ||
      sec.minCards < 0 ||
      typeof sec.maxCards !== "number" ||
      !Number.isFinite(sec.maxCards) ||
      sec.maxCards < sec.minCards ||
      typeof sec.maxCopiesPerCard !== "number" ||
      !Number.isFinite(sec.maxCopiesPerCard) ||
      sec.maxCopiesPerCard < 0 ||
      !isStringArray(sec.allowedCardTypes)
    ) {
      throw new StudioError(
        422,
        "VALIDATION_ERROR",
        `formats[${index}].deckRules.sections[${sIdx}] has invalid bounds or allowedCardTypes`,
      );
    }
  }
  if (!isPlainObject(raw.banlist)) {
    throw new StudioError(
      422,
      "VALIDATION_ERROR",
      `formats[${index}].banlist must be an object`,
    );
  }
  for (const [cardId, limit] of Object.entries(raw.banlist)) {
    if (typeof limit !== "number" || !Number.isFinite(limit) || limit < 0) {
      throw new StudioError(
        422,
        "VALIDATION_ERROR",
        `formats[${index}].banlist['${cardId}'] must be a non-negative number`,
      );
    }
  }
  if (raw.overrides !== undefined) {
    if (!isPlainObject(raw.overrides)) {
      throw new StudioError(
        422,
        "VALIDATION_ERROR",
        `formats[${index}].overrides must be an object`,
      );
    }
    for (const [cardId, patch] of Object.entries(raw.overrides)) {
      if (!isPlainObject(patch)) {
        throw new StudioError(
          422,
          "VALIDATION_ERROR",
          `formats[${index}].overrides['${cardId}'] must be an object`,
        );
      }
    }
  }
  return raw as FormatPolicy;
}

function validatePresetDeckSpec(raw: unknown, index: number): PresetDeckSpec {
  if (!isPlainObject(raw)) {
    throw new StudioError(
      422,
      "VALIDATION_ERROR",
      `presets[${index}] must be an object`,
    );
  }
  if (typeof raw.id !== "string" || !raw.id.trim()) {
    throw new StudioError(
      422,
      "VALIDATION_ERROR",
      `presets[${index}].id must be a non-empty string`,
    );
  }
  validateLocalizedText(raw.name, `presets[${index}].name`);
  if (raw.description !== undefined) {
    validateLocalizedText(
      raw.description,
      `presets[${index}].description`,
      true,
    );
  }
  if (!isStringArray(raw.colors)) {
    throw new StudioError(
      422,
      "VALIDATION_ERROR",
      `presets[${index}].colors must be an array of strings`,
    );
  }
  if (!isStringArray(raw.formatIds)) {
    throw new StudioError(
      422,
      "VALIDATION_ERROR",
      `presets[${index}].formatIds must be an array of strings`,
    );
  }
  if (!isPlainObject(raw.deck) || !isPlainObject(raw.deck.sections)) {
    throw new StudioError(
      422,
      "VALIDATION_ERROR",
      `presets[${index}].deck.sections must be an object`,
    );
  }
  for (const [sectionId, cardIds] of Object.entries(raw.deck.sections)) {
    if (!isStringArray(cardIds)) {
      throw new StudioError(
        422,
        "VALIDATION_ERROR",
        `presets[${index}].deck.sections['${sectionId}'] must be an array of card IDs`,
      );
    }
  }
  return raw as PresetDeckSpec;
}

function validateEngineCompat(
  raw: unknown,
): NonNullable<PackManifest["engineCompat"]> {
  if (!isPlainObject(raw)) {
    throw new StudioError(
      422,
      "VALIDATION_ERROR",
      "engineCompat must be a JSON object",
    );
  }
  if (
    typeof raw.protocolVersion !== "string" ||
    !raw.protocolVersion.trim() ||
    typeof raw.minSdkVersion !== "string" ||
    !raw.minSdkVersion.trim()
  ) {
    throw new StudioError(
      422,
      "VALIDATION_ERROR",
      "engineCompat.protocolVersion and engineCompat.minSdkVersion must be non-empty strings",
    );
  }
  if (
    raw.maxSdkVersion !== undefined &&
    typeof raw.maxSdkVersion !== "string"
  ) {
    throw new StudioError(
      422,
      "VALIDATION_ERROR",
      "engineCompat.maxSdkVersion must be a string when provided",
    );
  }
  return raw as NonNullable<PackManifest["engineCompat"]>;
}

export async function updatePackManifest(
  pack: DiscoveredPack,
  patch: {
    packVersion?: string;
    name?: PackManifest["name"];
    description?: PackManifest["description"];
    engineCompat?: PackManifest["engineCompat"];
    assetNamespace?: string;
    formats?: FormatPolicy[];
    presets?: PresetDeckSpec[];
  },
  registry: WorkspaceRegistry,
): Promise<PackDetail> {
  return packMutex.withLock(packLockKey(pack.packDir), () => {
    const current = readPackManifest(pack);
    const next: PackManifest = {
      ...current,
    };

    if (patch.packVersion !== undefined) {
      if (
        typeof patch.packVersion !== "string" ||
        patch.packVersion.trim() === ""
      ) {
        throw new StudioError(
          422,
          "VALIDATION_ERROR",
          "packVersion must be a non-empty string",
        );
      }
      next.packVersion = patch.packVersion.trim();
    }
    if (patch.name !== undefined) {
      next.name = validateLocalizedText(patch.name, "name");
    }
    if (patch.description !== undefined) {
      next.description = validateLocalizedText(
        patch.description,
        "description",
        true,
      );
    }
    if (patch.engineCompat !== undefined) {
      next.engineCompat = validateEngineCompat(patch.engineCompat);
    }
    if (patch.assetNamespace !== undefined) {
      if (typeof patch.assetNamespace !== "string") {
        throw new StudioError(
          422,
          "VALIDATION_ERROR",
          "assetNamespace must be a string",
        );
      }
      const trimmed = patch.assetNamespace.trim();
      if (trimmed) {
        if (
          path.isAbsolute(trimmed) ||
          trimmed.includes("..") ||
          trimmed.includes("/") ||
          trimmed.includes("\\") ||
          trimmed.includes("\0")
        ) {
          throw new StudioError(
            422,
            "VALIDATION_ERROR",
            "assetNamespace must be a single safe path segment",
          );
        }
        next.assetNamespace = trimmed;
      } else {
        delete next.assetNamespace;
      }
    }
    if (patch.formats !== undefined) {
      if (!Array.isArray(patch.formats)) {
        throw new StudioError(
          422,
          "VALIDATION_ERROR",
          "formats must be an array",
        );
      }
      const seenFormats = new Set<string>();
      const validatedFormats: FormatPolicy[] = [];
      for (let i = 0; i < patch.formats.length; i++) {
        const fmt = validateFormatPolicy(patch.formats[i], i);
        if (seenFormats.has(fmt.formatId)) {
          throw new StudioError(
            422,
            "DUPLICATE_FORMAT",
            `Duplicate formatId '${fmt.formatId}'`,
          );
        }
        seenFormats.add(fmt.formatId);
        validatedFormats.push(fmt);
      }
      next.formats = validatedFormats;
    }
    if (patch.presets !== undefined) {
      if (!Array.isArray(patch.presets)) {
        throw new StudioError(
          422,
          "VALIDATION_ERROR",
          "presets must be an array",
        );
      }
      const seenPresets = new Set<string>();
      const validatedPresets: PresetDeckSpec[] = [];
      for (let i = 0; i < patch.presets.length; i++) {
        const preset = validatePresetDeckSpec(patch.presets[i], i);
        if (seenPresets.has(preset.id)) {
          throw new StudioError(
            422,
            "DUPLICATE_PRESET",
            `Duplicate preset id '${preset.id}'`,
          );
        }
        seenPresets.add(preset.id);
        validatedPresets.push(preset);
      }
      next.presets = validatedPresets;
    }

    // Dry-run catalog + preset validation in memory before mutating manifest.json on disk.
    const records = loadPackCardMetadataEntries(pack, next);
    const catalog = buildCardCatalog(next, records);
    validateAllPresets(next, catalog);

    withReadOnlyPackGuard(pack.packId, () => {
      atomicWriteFileSync(
        resolveInsideDirForWrite(pack.packDir, "manifest.json"),
        JSON.stringify(next, null, 2) + "\n",
      );
    });
    catalogIndexCache.delete(packLockKey(pack.packDir));
    clearDistFreshnessCache(pack.packDir);
    return getPackDetail(pack, registry);
  });
}

export function validateDeckForPack(
  pack: DiscoveredPack,
  formatId: string,
  deck: DeckSubmission,
): { legal: boolean; errors: PresetValidationResult["errors"] } {
  if (!isPlainObject(deck) || !isPlainObject(deck.sections)) {
    throw new StudioError(
      422,
      "VALIDATION_ERROR",
      "deck.sections must be a JSON object",
    );
  }
  for (const [sectionId, cardIds] of Object.entries(deck.sections)) {
    if (!isStringArray(cardIds)) {
      throw new StudioError(
        422,
        "VALIDATION_ERROR",
        `deck.sections['${sectionId}'] must be an array of card IDs`,
      );
    }
  }
  const indexEntry = getOrBuildCatalogIndex(pack);
  const format = indexEntry.manifest.formats.find(
    (f) => f.formatId === formatId,
  );
  if (!format) {
    throw new StudioError(
      404,
      "FORMAT_NOT_FOUND",
      `Format '${formatId}' not found in pack '${pack.packId}'`,
    );
  }
  const effectiveCatalog = getEffectiveCatalogForFormat(
    pack,
    indexEntry,
    format,
  );
  const outcome = validateDeckAgainstFormat(deck, format, effectiveCatalog);
  return {
    legal: outcome.ok,
    errors: outcome.ok ? [] : outcome.errors,
  };
}

function validateCardPatch(
  rawPatch: Record<string, unknown>,
): Partial<Omit<CardMetadata, "cardId">> {
  const validated: Partial<Omit<CardMetadata, "cardId">> = {};

  if (rawPatch.setId !== undefined) {
    if (typeof rawPatch.setId !== "string" || rawPatch.setId.trim() === "") {
      throw new StudioError(
        422,
        "VALIDATION_ERROR",
        "setId must be a non-empty string",
      );
    }
    validated.setId = rawPatch.setId.trim();
  }
  if (rawPatch.name !== undefined) {
    validated.name = validateLocalizedText(rawPatch.name, "name");
  }
  if (rawPatch.cardType !== undefined) {
    if (
      typeof rawPatch.cardType !== "string" ||
      rawPatch.cardType.trim() === ""
    ) {
      throw new StudioError(
        422,
        "VALIDATION_ERROR",
        "cardType must be a non-empty string",
      );
    }
    validated.cardType = rawPatch.cardType.trim();
  }
  if (rawPatch.colors !== undefined) {
    if (!isStringArray(rawPatch.colors)) {
      throw new StudioError(
        422,
        "VALIDATION_ERROR",
        "colors must be an array of strings",
      );
    }
    validated.colors = rawPatch.colors;
  }
  if (rawPatch.cost !== undefined) {
    if (typeof rawPatch.cost !== "number" || !Number.isFinite(rawPatch.cost)) {
      throw new StudioError(
        422,
        "VALIDATION_ERROR",
        "cost must be a finite number",
      );
    }
    validated.cost = rawPatch.cost;
  }
  if (rawPatch.level !== undefined) {
    if (
      typeof rawPatch.level !== "number" ||
      !Number.isFinite(rawPatch.level)
    ) {
      throw new StudioError(
        422,
        "VALIDATION_ERROR",
        "level must be a finite number",
      );
    }
    validated.level = rawPatch.level;
  }
  if (rawPatch.stats !== undefined) {
    if (!isPlainObject(rawPatch.stats)) {
      throw new StudioError(
        422,
        "VALIDATION_ERROR",
        "stats must be a key-value map of numbers or strings",
      );
    }
    const cleanStats: Record<string, number | string> = {};
    for (const [k, v] of Object.entries(rawPatch.stats)) {
      if (typeof v !== "number" && typeof v !== "string") {
        throw new StudioError(
          422,
          "VALIDATION_ERROR",
          `stats.${k} must be a number or string`,
        );
      }
      cleanStats[k] = v;
    }
    validated.stats = cleanStats;
  }
  if (rawPatch.traits !== undefined) {
    if (!isStringArray(rawPatch.traits)) {
      throw new StudioError(
        422,
        "VALIDATION_ERROR",
        "traits must be an array of strings",
      );
    }
    validated.traits = rawPatch.traits;
  }
  if (rawPatch.keywords !== undefined) {
    if (!isStringArray(rawPatch.keywords)) {
      throw new StudioError(
        422,
        "VALIDATION_ERROR",
        "keywords must be an array of strings",
      );
    }
    validated.keywords = rawPatch.keywords;
  }
  if (rawPatch.text !== undefined) {
    validated.text = validateLocalizedText(rawPatch.text, "text", true);
  }
  if (rawPatch.artKey !== undefined) {
    if (typeof rawPatch.artKey !== "string") {
      throw new StudioError(422, "VALIDATION_ERROR", "artKey must be a string");
    }
    validated.artKey = rawPatch.artKey;
  }
  if (rawPatch.altArts !== undefined) {
    if (!isStringArray(rawPatch.altArts)) {
      throw new StudioError(
        422,
        "VALIDATION_ERROR",
        "altArts must be an array of strings",
      );
    }
    validated.altArts = rawPatch.altArts;
  }
  if (rawPatch.extra !== undefined) {
    if (!isPlainObject(rawPatch.extra)) {
      throw new StudioError(
        422,
        "VALIDATION_ERROR",
        "extra must be a plain object",
      );
    }
    validated.extra = rawPatch.extra;
  }

  return validated;
}

export async function updatePackCard(
  pack: DiscoveredPack,
  cardId: string,
  rawPatch: Record<string, unknown>,
): Promise<CardRecordWithSource> {
  return packMutex.withLock(packLockKey(pack.packDir), () => {
    const patch = validateCardPatch(rawPatch);
    const indexEntry = getOrBuildCatalogIndex(pack);
    const located = indexEntry.locationByCardId.get(cardId);
    const candidateFiles = located
      ? [located.relFile]
      : indexEntry.manifest.cardFiles;

    for (const relFile of candidateFiles) {
      const full = resolveInsideDir(pack.packDir, relFile);
      if (!fs.existsSync(full)) continue;
      const cached = getCachedCardFile(full);
      const { envelope } = cached;
      const idx =
        located && located.relFile === relFile
          ? located.index
          : (resolveCardIndexMap(cached).get(cardId) ?? -1);
      if (idx < 0 || idx >= envelope.cards.length) continue;

      const current = envelope.cards[idx]!;
      const updated: CardMetadata = {
        ...current,
        ...(patch.setId !== undefined ? { setId: patch.setId } : {}),
        ...(patch.name !== undefined ? { name: patch.name } : {}),
        ...(patch.cardType !== undefined ? { cardType: patch.cardType } : {}),
        ...(patch.colors !== undefined ? { colors: patch.colors } : {}),
        ...(patch.cost !== undefined ? { cost: patch.cost } : {}),
        ...(patch.level !== undefined ? { level: patch.level } : {}),
        ...(patch.stats !== undefined ? { stats: patch.stats } : {}),
        ...(patch.traits !== undefined ? { traits: patch.traits } : {}),
        ...(patch.keywords !== undefined ? { keywords: patch.keywords } : {}),
        ...(patch.text !== undefined ? { text: patch.text } : {}),
        ...(patch.artKey !== undefined ? { artKey: patch.artKey } : {}),
        ...(patch.altArts !== undefined ? { altArts: patch.altArts } : {}),
        ...(patch.extra !== undefined ? { extra: patch.extra } : {}),
        cardId: current.cardId,
      };

      const nextCards = envelope.cards.slice();
      nextCards[idx] = updated;
      const nextEnvelope: CardFileEnvelope =
        envelope.shape === "array"
          ? { shape: "array", cards: nextCards }
          : { shape: "object", raw: envelope.raw, cards: nextCards };
      const pretty = nextCards.length <= 500;
      const serialized =
        (nextEnvelope.shape === "array"
          ? pretty
            ? JSON.stringify(nextCards, null, 2)
            : JSON.stringify(nextCards)
          : pretty
            ? JSON.stringify({ ...nextEnvelope.raw, cards: nextCards }, null, 2)
            : JSON.stringify({ ...nextEnvelope.raw, cards: nextCards })) + "\n";
      const writePath = resolveInsideDirForWrite(pack.packDir, relFile);
      withReadOnlyPackGuard(pack.packId, () => {
        atomicWriteFileSync(writePath, serialized);
      });

      const nextDigest = computeCardSourceDigest(updated);
      const cacheKey = packLockKey(pack.packDir);
      clearDistFreshnessCache(pack.packDir);
      try {
        const st = fs.statSync(writePath);
        const nextDigests = cached.digests ? cached.digests.slice() : undefined;
        if (nextDigests) nextDigests[idx] = nextDigest;
        const nextHaystacks = cached.searchHaystacks
          ? cached.searchHaystacks.slice()
          : undefined;
        if (nextHaystacks) nextHaystacks[idx] = computeCardSearchText(updated);
        const patchedEntry: CachedCardFile = {
          dev: st.dev,
          ino: st.ino,
          mtimeMs: st.mtimeMs,
          ctimeMs: st.ctimeMs,
          size: st.size,
          envelope: nextEnvelope,
          ...(nextDigests ? { digests: nextDigests } : {}),
          ...(nextHaystacks ? { searchHaystacks: nextHaystacks } : {}),
          ...(cached.byCardId ? { byCardId: cached.byCardId } : {}),
        };
        if (full !== writePath) cardFileCache.delete(full);
        putCardFileCacheEntry(writePath, patchedEntry);

        const nextSig = `${st.dev}:${st.ino}:${st.mtimeMs}:${st.ctimeMs}:${st.size}`;
        const existingIndex = catalogIndexCache.get(cacheKey);
        if (
          existingIndex &&
          located &&
          located.relFile === relFile &&
          existingIndex.resolvedCardFiles[located.fileIndex] === full
        ) {
          existingIndex.fileSigs[located.fileIndex] = nextSig;
          if (existingIndex.catalog) {
            existingIndex.catalog.cards[updated.cardId] = updated;
          }
          if (
            existingIndex.lazyEntries &&
            located.globalIndex < existingIndex.lazyEntries.length
          ) {
            existingIndex.lazyEntries[located.globalIndex] = {
              card: updated,
              cardFile: relFile,
              getSourceDigest: () => resolveDigestAt(patchedEntry, idx),
              getSearchText: () => resolveSearchHaystackAt(patchedEntry, idx),
            };
          }
          if (
            existingIndex.searchIndex &&
            located.globalIndex < existingIndex.searchIndex.texts.length
          ) {
            const text = resolveSearchHaystackAt(patchedEntry, idx);
            existingIndex.searchIndex.texts[located.globalIndex] = text;
            fillThreeGramMask(
              text,
              existingIndex.searchIndex.masks,
              located.globalIndex * 4,
            );
          }
          if (
            patch.setId !== undefined ||
            patch.cardType !== undefined ||
            patch.colors !== undefined
          ) {
            const setIds = new Set<string>();
            const cardTypes = new Set<string>();
            const colors = new Set<string>();
            for (const cardFilePath of existingIndex.resolvedCardFiles) {
              if (!fs.existsSync(cardFilePath)) continue;
              const facets = resolveCardFileFacets(
                getCachedCardFile(cardFilePath),
              );
              for (const s of facets.setIds) setIds.add(s);
              for (const t of facets.cardTypes) cardTypes.add(t);
              for (const c of facets.colors) colors.add(c);
            }
            existingIndex.sets = Array.from(setIds).sort();
            existingIndex.cardTypes = Array.from(cardTypes).sort();
            existingIndex.colors = Array.from(colors).sort();
          }
          if (
            patch.setId !== undefined ||
            patch.cardType !== undefined ||
            patch.colors !== undefined ||
            patch.cost !== undefined ||
            patch.level !== undefined ||
            patch.traits !== undefined ||
            patch.stats !== undefined ||
            patch.keywords !== undefined
          ) {
            existingIndex.effectiveCatalogByFormat.clear();
            delete existingIndex.presetValidations;
          }
        } else {
          catalogIndexCache.delete(cacheKey);
        }
      } catch {
        cardFileCache.delete(full);
        cardFileCache.delete(writePath);
        catalogIndexCache.delete(cacheKey);
      }

      return {
        card: updated,
        cardFile: relFile,
        sourceDigest: nextDigest,
      };
    }
    throw new StudioError(
      404,
      "CARD_NOT_FOUND",
      `Card '${cardId}' not found in pack '${pack.packId}'`,
    );
  });
}

const IMAGE_EXTENSIONS: ReadonlyArray<{ ext: string; mime: string }> = [
  { ext: ".png", mime: "image/png" },
  { ext: ".webp", mime: "image/webp" },
  { ext: ".jpg", mime: "image/jpeg" },
  { ext: ".jpeg", mime: "image/jpeg" },
];

function isRegularFile(filePath: string): boolean {
  try {
    const lst = fs.lstatSync(filePath);
    if (lst.isSymbolicLink()) return false;
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

export function findPackCardMetadata(
  pack: DiscoveredPack,
  manifest: PackManifest,
  cardId: string,
): CardMetadata | undefined {
  const indexEntry = getOrBuildCatalogIndex(pack);
  if (manifestsMatchCardFiles(indexEntry.manifest, manifest)) {
    const located = indexEntry.locationByCardId.get(cardId);
    if (!located) return undefined;
    const existingFile = cardFileCache.get(located.fullPath);
    const cached =
      existingFile &&
      `${existingFile.dev}:${existingFile.ino}:${existingFile.mtimeMs}:${existingFile.ctimeMs}:${existingFile.size}` ===
        indexEntry.fileSigs[located.fileIndex]
        ? existingFile
        : getCachedCardFile(located.fullPath);
    const found = cached.envelope.cards[located.index];
    if (found && found.cardId === cardId) return found;
  }
  for (const relFile of manifest.cardFiles) {
    const full = resolveInsideDir(pack.packDir, relFile);
    if (!fs.existsSync(full)) continue;
    const cached = getCachedCardFile(full);
    const idx = resolveCardIndexMap(cached).get(cardId);
    if (idx !== undefined) return cached.envelope.cards[idx];
  }
  return undefined;
}

/**
 * Resolves a local card artwork image from the configured Godot user asset directory
 * (or optional pack-local assets directory), strictly guarding against path traversal
 * and symlink escape.
 */
export function resolveCardArtFile(
  registry: WorkspaceRegistry,
  pack: DiscoveredPack,
  cardId: string,
): { filePath: string; mimeType: string } | null {
  if (
    !cardId ||
    cardId.includes("..") ||
    cardId.includes("/") ||
    cardId.includes("\\") ||
    cardId.includes("\0")
  ) {
    throw new StudioError(400, "INVALID_CARD_ID", "Invalid cardId parameter");
  }

  const manifest = readPackManifest(pack);
  const card = findPackCardMetadata(pack, manifest, cardId);
  const artKey = card?.artKey?.trim() || cardId;
  const setId = card?.setId?.trim();

  const settings = registry.getSettings();
  const assetNamespace =
    pack.studioConfig?.godotAssetSubdir ??
    pack.studioConfig?.assetNamespace ??
    manifest.assetNamespace ??
    manifest.packId;

  const baseDir = path.resolve(settings.godotAssetDir);
  let namespaceDir: string;
  try {
    namespaceDir = resolveInsideDir(baseDir, assetNamespace);
  } catch {
    return null;
  }

  const candidateBases: { rootDir: string; candidate: string }[] = [];
  const tryPush = (anchorDir: string, dir: string, ...segs: string[]): void => {
    try {
      candidateBases.push({
        rootDir: anchorDir,
        candidate: resolveInsideDir(dir, ...segs),
      });
    } catch {
      // ignore untrusted artKey/setId segments that attempt traversal
    }
  };

  // Explicit relative artKey inside namespaceDir (e.g. "SET01/CARD-001")
  if (artKey.includes("..") || artKey.includes("\\") || artKey.includes("\0")) {
    return null;
  }
  if (artKey.includes("/")) {
    tryPush(baseDir, namespaceDir, artKey);
  }
  if (
    setId &&
    !setId.includes("..") &&
    !setId.includes("/") &&
    !setId.includes("\\") &&
    !setId.includes("\0")
  ) {
    tryPush(baseDir, namespaceDir, setId, artKey);
    if (artKey !== cardId) {
      tryPush(baseDir, namespaceDir, setId, cardId);
    }
  }
  tryPush(baseDir, namespaceDir, artKey);
  if (artKey !== cardId) {
    tryPush(baseDir, namespaceDir, cardId);
  }

  // Optional pack-local assets directory
  let localAssetsDir: string;
  try {
    localAssetsDir = resolveInsideDir(pack.packDir, "assets");
  } catch {
    localAssetsDir = "";
  }
  if (localAssetsDir && fs.existsSync(localAssetsDir)) {
    if (setId) {
      tryPush(pack.packDir, localAssetsDir, setId, artKey);
    }
    tryPush(pack.packDir, localAssetsDir, artKey);
  }

  for (const { rootDir, candidate: base } of candidateBases) {
    const safeFile = (file: string): string | null => {
      try {
        if (!isRegularFile(file)) return null;
        const resolved = resolveInsideDirReal(
          rootDir,
          path.relative(rootDir, file),
        );
        return isRegularFile(resolved) ? file : null;
      } catch {
        return null;
      }
    };
    const lower = base.toLowerCase();
    for (const item of IMAGE_EXTENSIONS) {
      const resolved = lower.endsWith(item.ext) ? safeFile(base) : null;
      if (resolved) {
        return { filePath: resolved, mimeType: item.mime };
      }
    }
    for (const item of IMAGE_EXTENSIONS) {
      const resolved = safeFile(`${base}${item.ext}`);
      if (resolved) {
        return { filePath: resolved, mimeType: item.mime };
      }
    }
  }

  return null;
}
