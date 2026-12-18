import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { CardMetadata, PackManifest } from "@tcg/platform-kernel";
import {
  JobManager,
  packMutex,
  packLockKey,
  atomicWriteFileSync,
  buildIsolatedHookEnv,
  isDirWritable,
  isPlainObject,
  isStringArray,
  resolveInsideDirForWrite,
  StudioError,
  appendCommandArgs,
  parseCommandString,
  resolveInsideDir,
  runSubprocess,
  sanitizeErrorText,
  sanitizeFilename,
  stripProtoKeys,
  withReadOnlyPackGuard,
} from "./command-utils.js";
import { generateCardRulesWithLlm } from "./llm-client.js";
import {
  buildCardCatalog,
  clearDistFreshnessCache,
  computeCardSourceDigest,
  filterPackCardLazyEntries,
  findPackCardMetadata,
  getPackCatalogSignature,
  loadPackCardLazyEntries,
  readPackBoard,
  readPackManifest,
  registerPackEvictionListener,
  validateAllPresets,
} from "./pack-service.js";
import type {
  AgentBatchBundle,
  AgentBatchCardItem,
  AgentBatchExportResult,
  AgentBatchImportEntry,
  AgentBatchImportResult,
  AgentBatchSummary,
  AuthoringCardDraft,
  AuthoringProposal,
  AuthoringStore,
  CardTestResult,
  CompileOutcomeItem,
  CompileResult,
  DiscoveredPack,
  DraftCardView,
  EmitPackCodeResult,
  InboxFileEntry,
  InboxScanResult,
  JobRecord,
  LlmCardGenerationOutcome,
  LlmGenerateResult,
  LlmTokenUsage,
  PackAuditReport,
  ReviewStatus,
  StudioErrorCode,
} from "./studio-types.js";
import type { WorkspaceRegistry } from "./workspace-registry.js";

const AUTHORING_STORE_SCHEMA = "tcg-authoring-drafts-1" as const;

export const VALID_REVIEW_STATUSES = new Set<ReviewStatus>([
  "unparsed",
  "draft",
  "needs_review",
  "verified",
  "blocked",
]);
const VALID_ENGINE_MODES = new Set<"declarative" | "script" | "hybrid">([
  "declarative",
  "script",
  "hybrid",
]);

const MAX_SCRIPT_SNIPPET_CHARS = 65_536;
const MAX_REVIEW_NOTES_CHARS = 8_192;
const MAX_UNPARSED_CLAUSES = 128;
const MAX_UNPARSED_CLAUSE_CHARS = 1_024;
const MAX_LOCKED_FIELDS = 16;
const MAX_PENDING_PROPOSALS_PER_CARD = 10;
const VALID_LOCKED_FIELDS = new Set([
  "declarativeSpec",
  "scriptSnippet",
  "engineMode",
  "status",
]);

function validateUpsertDraftInput(input: UpsertDraftInput): void {
  if (!isPlainObject(input)) {
    throw new StudioError(
      422,
      "VALIDATION_ERROR",
      "Draft payload must be a JSON object",
    );
  }
  if (
    input.expectedRevision !== undefined &&
    (typeof input.expectedRevision !== "number" ||
      !Number.isInteger(input.expectedRevision) ||
      input.expectedRevision < 0)
  ) {
    throw new StudioError(
      422,
      "VALIDATION_ERROR",
      "expectedRevision must be a non-negative integer",
    );
  }
  if (
    input.acknowledgeSourceChange !== undefined &&
    typeof input.acknowledgeSourceChange !== "boolean"
  ) {
    throw new StudioError(
      422,
      "VALIDATION_ERROR",
      "acknowledgeSourceChange must be a boolean",
    );
  }
  if (
    input.autoLockEdited !== undefined &&
    typeof input.autoLockEdited !== "boolean"
  ) {
    throw new StudioError(
      422,
      "VALIDATION_ERROR",
      "autoLockEdited must be a boolean",
    );
  }
  if (
    input.status !== undefined &&
    (typeof input.status !== "string" ||
      !VALID_REVIEW_STATUSES.has(input.status))
  ) {
    throw new StudioError(
      422,
      "VALIDATION_ERROR",
      "status must be one of: unparsed, draft, needs_review, verified, blocked",
    );
  }
  if (
    input.engineMode !== undefined &&
    (typeof input.engineMode !== "string" ||
      !VALID_ENGINE_MODES.has(input.engineMode))
  ) {
    throw new StudioError(
      422,
      "VALIDATION_ERROR",
      "engineMode must be one of: declarative, script, hybrid",
    );
  }
  if (
    input.declarativeSpec !== undefined &&
    input.declarativeSpec !== null &&
    !isPlainObject(input.declarativeSpec)
  ) {
    throw new StudioError(
      422,
      "VALIDATION_ERROR",
      "declarativeSpec must be a JSON object or null",
    );
  }
  if (
    input.scriptSnippet !== undefined &&
    typeof input.scriptSnippet !== "string"
  ) {
    throw new StudioError(
      422,
      "VALIDATION_ERROR",
      "scriptSnippet must be a string",
    );
  }
  if (
    typeof input.scriptSnippet === "string" &&
    input.scriptSnippet.length > MAX_SCRIPT_SNIPPET_CHARS
  ) {
    throw new StudioError(
      422,
      "VALIDATION_ERROR",
      `scriptSnippet cannot exceed ${MAX_SCRIPT_SNIPPET_CHARS} characters`,
    );
  }
  if (
    input.unparsedClauses !== undefined &&
    !isStringArray(input.unparsedClauses)
  ) {
    throw new StudioError(
      422,
      "VALIDATION_ERROR",
      "unparsedClauses must be an array of strings",
    );
  }
  if (Array.isArray(input.unparsedClauses)) {
    if (input.unparsedClauses.length > MAX_UNPARSED_CLAUSES) {
      throw new StudioError(
        422,
        "VALIDATION_ERROR",
        `unparsedClauses cannot exceed ${MAX_UNPARSED_CLAUSES} entries`,
      );
    }
    for (let i = 0; i < input.unparsedClauses.length; i++) {
      if (input.unparsedClauses[i]!.length > MAX_UNPARSED_CLAUSE_CHARS) {
        throw new StudioError(
          422,
          "VALIDATION_ERROR",
          `unparsedClauses[${i}] cannot exceed ${MAX_UNPARSED_CLAUSE_CHARS} characters`,
        );
      }
    }
  }
  if (
    input.reviewNotes !== undefined &&
    typeof input.reviewNotes !== "string"
  ) {
    throw new StudioError(
      422,
      "VALIDATION_ERROR",
      "reviewNotes must be a string",
    );
  }
  if (
    typeof input.reviewNotes === "string" &&
    input.reviewNotes.length > MAX_REVIEW_NOTES_CHARS
  ) {
    throw new StudioError(
      422,
      "VALIDATION_ERROR",
      `reviewNotes cannot exceed ${MAX_REVIEW_NOTES_CHARS} characters`,
    );
  }
  if (input.lockedFields !== undefined && !isStringArray(input.lockedFields)) {
    throw new StudioError(
      422,
      "VALIDATION_ERROR",
      "lockedFields must be an array of strings",
    );
  }
  if (Array.isArray(input.lockedFields)) {
    if (input.lockedFields.length > MAX_LOCKED_FIELDS) {
      throw new StudioError(
        422,
        "VALIDATION_ERROR",
        `lockedFields cannot exceed ${MAX_LOCKED_FIELDS} entries`,
      );
    }
    for (const field of input.lockedFields) {
      if (!VALID_LOCKED_FIELDS.has(field)) {
        throw new StudioError(
          422,
          "VALIDATION_ERROR",
          `Unsupported lockedFields entry '${field}'`,
        );
      }
    }
  }
  if (
    input.acceptProposalIndex !== undefined &&
    (typeof input.acceptProposalIndex !== "number" ||
      !Number.isInteger(input.acceptProposalIndex) ||
      input.acceptProposalIndex < 0)
  ) {
    throw new StudioError(
      422,
      "VALIDATION_ERROR",
      "acceptProposalIndex must be a non-negative integer",
    );
  }
  if (
    input.dismissProposalIndex !== undefined &&
    (typeof input.dismissProposalIndex !== "number" ||
      !Number.isInteger(input.dismissProposalIndex) ||
      input.dismissProposalIndex < 0)
  ) {
    throw new StudioError(
      422,
      "VALIDATION_ERROR",
      "dismissProposalIndex must be a non-negative integer",
    );
  }
  if (
    input.acceptProposalIndex !== undefined &&
    input.dismissProposalIndex !== undefined
  ) {
    throw new StudioError(
      422,
      "VALIDATION_ERROR",
      "Provide either acceptProposalIndex or dismissProposalIndex, not both",
    );
  }
}

function getInboxDir(pack: DiscoveredPack): string {
  const rel = pack.studioConfig?.inboxDir?.trim() || "inbox";
  return resolveInsideDir(pack.packDir, rel);
}

const cachedAuthoringDirs = new Map<
  string,
  { rel: string; authoringDir: string; draftsPath: string }
>();

function getAuthoringDir(pack: DiscoveredPack): string {
  const rel = pack.studioConfig?.authoringDir?.trim() || "authoring";
  const cached = cachedAuthoringDirs.get(pack.packDir);
  if (cached && cached.rel === rel) {
    return cached.authoringDir;
  }
  const authoringDir = resolveInsideDir(pack.packDir, rel);
  const draftsPath = resolveInsideDir(authoringDir, "drafts.json");
  cachedAuthoringDirs.set(pack.packDir, { rel, authoringDir, draftsPath });
  return authoringDir;
}

function getDraftsFilePath(pack: DiscoveredPack): string {
  const rel = pack.studioConfig?.authoringDir?.trim() || "authoring";
  const cached = cachedAuthoringDirs.get(pack.packDir);
  if (cached && cached.rel === rel) {
    return cached.draftsPath;
  }
  const authoringDir = resolveInsideDir(pack.packDir, rel);
  const draftsPath = resolveInsideDir(authoringDir, "drafts.json");
  cachedAuthoringDirs.set(pack.packDir, { rel, authoringDir, draftsPath });
  return draftsPath;
}

function getAgentBatchesDir(pack: DiscoveredPack): string {
  return resolveInsideDir(getAuthoringDir(pack), "agent-batches");
}

function revisionOf(value: unknown) {
  return typeof value === "number" && Number.isInteger(value) && value >= 0
    ? value
    : 0;
}

const DRAFT_BUCKET_COUNT = 32;

function draftBucketIndex(cardId: string): number {
  let h = 2166136261;
  for (let i = 0; i < cardId.length; i++) {
    h ^= cardId.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h & (DRAFT_BUCKET_COUNT - 1);
}

type DraftBucketCache = {
  draftById: Map<string, AuthoringCardDraft>;
  json: string;
};

type CachedAuthoringStore = {
  dev: number;
  ino: number;
  mtimeMs: number;
  ctimeMs: number;
  size: number;
  approxBytes?: number;
  store: AuthoringStore;
  draftCount?: number;
  buckets?: DraftBucketCache[];
  staleCatalogSig?: string;
  staleCardIds?: Set<string>;
};

const MAX_AUTHORING_STORE_CACHE = 32;
const MAX_AUTHORING_STORE_BYTES = 128 * 1024 * 1024;
const authoringStoreCache = new Map<string, CachedAuthoringStore>();

function estimateAuthoringCacheBytes(
  fileSize: number,
  buckets?: DraftBucketCache[],
): number {
  let total = Math.max(256, fileSize * 2);
  if (buckets) {
    for (const bucket of buckets) {
      total += bucket.json.length * 2;
    }
  }
  return total;
}

function putAuthoringStoreCacheEntry(
  filePath: string,
  entry: CachedAuthoringStore,
): void {
  entry.approxBytes = estimateAuthoringCacheBytes(entry.size, entry.buckets);
  authoringStoreCache.delete(filePath);
  authoringStoreCache.set(filePath, entry);
  let totalBytes = 0;
  for (const cached of authoringStoreCache.values()) {
    totalBytes +=
      cached.approxBytes ??
      estimateAuthoringCacheBytes(cached.size, cached.buckets);
  }
  while (
    authoringStoreCache.size > MAX_AUTHORING_STORE_CACHE ||
    (authoringStoreCache.size > 1 && totalBytes > MAX_AUTHORING_STORE_BYTES)
  ) {
    const oldest = authoringStoreCache.entries().next();
    if (oldest.done) break;
    const [oldKey, oldVal] = oldest.value;
    authoringStoreCache.delete(oldKey);
    totalBytes -=
      oldVal.approxBytes ??
      estimateAuthoringCacheBytes(oldVal.size, oldVal.buckets);
  }
}

registerPackEvictionListener((packDir) => {
  if (!packDir) {
    authoringStoreCache.clear();
    return;
  }
  const key = packLockKey(packDir);
  const prefix = key.endsWith(path.sep) ? key : `${key}${path.sep}`;
  for (const fileKey of Array.from(authoringStoreCache.keys())) {
    const normalized = packLockKey(fileKey);
    if (normalized === key || normalized.startsWith(prefix)) {
      authoringStoreCache.delete(fileKey);
    }
  }
});

function buildHookSecretEnvKeys(registry?: WorkspaceRegistry): string[] {
  const apiKeyEnv = registry?.getSettings().llm.apiKeyEnv?.trim();
  return apiKeyEnv ? [apiKeyEnv] : [];
}

export function getAuthoringCacheStats(): { authoringStores: number } {
  return { authoringStores: authoringStoreCache.size };
}

function cloneAuthoringDraft(draft: AuthoringCardDraft): AuthoringCardDraft {
  return {
    ...draft,
    ...(draft.declarativeSpec !== undefined
      ? {
          declarativeSpec:
            draft.declarativeSpec === null
              ? null
              : ({ ...draft.declarativeSpec } as Record<string, unknown>),
        }
      : {}),
    ...(draft.unparsedClauses
      ? { unparsedClauses: draft.unparsedClauses.slice() }
      : {}),
    manualOverrides: {
      ...(draft.manualOverrides ?? {}),
      lockedFields: Array.isArray(draft.manualOverrides?.lockedFields)
        ? draft.manualOverrides.lockedFields.slice()
        : [],
    },
    ...(draft.pendingProposals
      ? { pendingProposals: draft.pendingProposals.map((p) => ({ ...p })) }
      : {}),
  };
}

export function loadAuthoringStore(pack: DiscoveredPack): AuthoringStore {
  return loadAuthoringStoreInternal(pack, false);
}

export function loadAuthoringStoreReadOnly(
  pack: DiscoveredPack,
): AuthoringStore {
  return loadAuthoringStoreInternal(pack, true);
}

function authoringStatMatches(
  cached: CachedAuthoringStore | undefined,
  stat: fs.Stats,
): cached is CachedAuthoringStore {
  return Boolean(
    cached &&
    cached.dev === stat.dev &&
    cached.ino === stat.ino &&
    cached.mtimeMs === stat.mtimeMs &&
    cached.ctimeMs === stat.ctimeMs &&
    cached.size === stat.size,
  );
}

function emptyAuthoringStore(pack: DiscoveredPack): AuthoringStore {
  return {
    schema: AUTHORING_STORE_SCHEMA,
    packId: pack.packId,
    updatedAt: new Date().toISOString(),
    drafts: {},
    revision: 0,
  };
}

function loadAuthoringStoreInternal(
  pack: DiscoveredPack,
  readOnly: boolean,
): AuthoringStore {
  const filePath = getDraftsFilePath(pack);
  let stat: fs.Stats | undefined;
  try {
    stat = fs.statSync(filePath, { throwIfNoEntry: false });
  } catch (err) {
    authoringStoreCache.delete(filePath);
    throw err;
  }
  if (!stat) {
    authoringStoreCache.delete(filePath);
    return emptyAuthoringStore(pack);
  }
  const cached = authoringStoreCache.get(filePath);
  if (authoringStatMatches(cached, stat)) {
    authoringStoreCache.delete(filePath);
    authoringStoreCache.set(filePath, cached);
    return readOnly
      ? cached.store
      : {
          ...cached.store,
          drafts: { ...cached.store.drafts },
        };
  }

  let raw: Partial<AuthoringStore>;
  try {
    raw = JSON.parse(fs.readFileSync(filePath, "utf8"));
    if (!raw || typeof raw !== "object" || Array.isArray(raw))
      throw new Error();
  } catch {
    authoringStoreCache.delete(filePath);
    throw new StudioError(
      422,
      "INVALID_AUTHORING_STORE",
      "Expected a JSON object in drafts.json",
    );
  }
  if (raw.schema !== AUTHORING_STORE_SCHEMA) {
    authoringStoreCache.delete(filePath);
    throw new StudioError(
      422,
      "UNSUPPORTED_AUTHORING_SCHEMA",
      `Unsupported authoring store schema '${String(raw.schema)}'`,
    );
  }
  if (
    raw.drafts !== undefined &&
    (!raw.drafts || typeof raw.drafts !== "object" || Array.isArray(raw.drafts))
  ) {
    authoringStoreCache.delete(filePath);
    throw new StudioError(
      422,
      "INVALID_AUTHORING_STORE",
      "drafts must be a plain object",
    );
  }
  const loaded: AuthoringStore = {
    schema: AUTHORING_STORE_SCHEMA,
    revision: revisionOf(raw.revision),
    packId: typeof raw.packId === "string" ? raw.packId : pack.packId,
    updatedAt:
      typeof raw.updatedAt === "string"
        ? raw.updatedAt
        : new Date().toISOString(),
    drafts: raw.drafts ?? {},
  };
  putAuthoringStoreCacheEntry(filePath, {
    dev: stat.dev,
    ino: stat.ino,
    mtimeMs: stat.mtimeMs,
    ctimeMs: stat.ctimeMs,
    size: stat.size,
    store: loaded,
  });
  return readOnly
    ? loaded
    : {
        ...loaded,
        drafts: { ...loaded.drafts },
      };
}

function buildAuthoringDraftBuckets(
  drafts: Record<string, AuthoringCardDraft>,
  prevBuckets: DraftBucketCache[] | undefined,
): { buckets: DraftBucketCache[]; serializedDrafts: string } {
  const dirty = new Uint8Array(DRAFT_BUCKET_COUNT);
  const bucketIds: Array<string[] | undefined> = new Array(DRAFT_BUCKET_COUNT);
  const counts = new Int32Array(DRAFT_BUCKET_COUNT);

  if (prevBuckets && prevBuckets.length === DRAFT_BUCKET_COUNT) {
    for (const id in drafts) {
      if (!Object.prototype.hasOwnProperty.call(drafts, id)) continue;
      const b = draftBucketIndex(id);
      counts[b]!++;
      if (prevBuckets[b]!.draftById.get(id) !== drafts[id]) {
        dirty[b] = 1;
      }
    }
    for (let b = 0; b < DRAFT_BUCKET_COUNT; b++) {
      if (counts[b] !== prevBuckets[b]!.draftById.size) {
        dirty[b] = 1;
      }
    }
  } else {
    dirty.fill(1);
  }

  let anyDirty = false;
  for (let b = 0; b < DRAFT_BUCKET_COUNT; b++) {
    if (dirty[b]) {
      bucketIds[b] = [];
      anyDirty = true;
    }
  }
  if (anyDirty) {
    for (const id in drafts) {
      if (!Object.prototype.hasOwnProperty.call(drafts, id)) continue;
      const b = draftBucketIndex(id);
      if (dirty[b]) {
        bucketIds[b]!.push(id);
      }
    }
  }

  const nextBuckets = new Array<DraftBucketCache>(DRAFT_BUCKET_COUNT);
  const nonEmpty: string[] = [];
  for (let b = 0; b < DRAFT_BUCKET_COUNT; b++) {
    if (!dirty[b] && prevBuckets) {
      const reused = prevBuckets[b]!;
      nextBuckets[b] = reused;
      if (reused.json) nonEmpty.push(reused.json);
      continue;
    }
    const ids = bucketIds[b]!;
    const map = new Map<string, AuthoringCardDraft>();
    const parts = new Array<string>(ids.length);
    for (let i = 0; i < ids.length; i++) {
      const id = ids[i]!;
      const draft = drafts[id]!;
      map.set(id, draft);
      parts[i] = `${JSON.stringify(id)}:${JSON.stringify(draft)}`;
    }
    const json = parts.join(",");
    nextBuckets[b] = { draftById: map, json };
    if (json) nonEmpty.push(json);
  }
  return { buckets: nextBuckets, serializedDrafts: nonEmpty.join(",") };
}

function persistAuthoringStore(
  pack: DiscoveredPack,
  store: AuthoringStore,
  cloneForCache: boolean,
): AuthoringStore {
  const filePath = resolveInsideDirForWrite(
    getAuthoringDir(pack),
    "drafts.json",
  );
  const next: AuthoringStore = {
    ...store,
    revision: revisionOf(store.revision) + 1,
    schema: AUTHORING_STORE_SCHEMA,
    packId: pack.packId,
    updatedAt: new Date().toISOString(),
  };
  const draftCount = Object.keys(next.drafts).length;
  let serialized: string;
  let nextBuckets: DraftBucketCache[] | undefined;
  if (draftCount > 500) {
    const prevBuckets = authoringStoreCache.get(filePath)?.buckets;
    const built = buildAuthoringDraftBuckets(next.drafts, prevBuckets);
    nextBuckets = built.buckets;
    serialized = `{"schema":${JSON.stringify(next.schema)},"revision":${next.revision},"packId":${JSON.stringify(next.packId)},"updatedAt":${JSON.stringify(next.updatedAt)},"drafts":{${built.serializedDrafts}}}\n`;
  } else {
    serialized = JSON.stringify(next, null, 2) + "\n";
  }
  withReadOnlyPackGuard(pack.packId, () => {
    atomicWriteFileSync(filePath, serialized, {
      fsync: draftCount <= 500,
    });
  });
  try {
    const st = fs.statSync(filePath);
    putAuthoringStoreCacheEntry(filePath, {
      dev: st.dev,
      ino: st.ino,
      mtimeMs: st.mtimeMs,
      ctimeMs: st.ctimeMs,
      size: st.size,
      store: cloneForCache
        ? {
            ...next,
            drafts: { ...next.drafts },
          }
        : next,
      draftCount,
      ...(nextBuckets ? { buckets: nextBuckets } : {}),
    });
  } catch {
    authoringStoreCache.delete(filePath);
  }
  return next;
}

type DraftUpdateEntry = {
  cardId: string;
  draft: AuthoringCardDraft;
  currentCardDigest?: string;
};

function persistBatchDraftUpdates(
  pack: DiscoveredPack,
  store: AuthoringStore,
  updates: ReadonlyArray<DraftUpdateEntry>,
): AuthoringStore {
  if (updates.length === 0) return store;
  const filePath = resolveInsideDirForWrite(
    getAuthoringDir(pack),
    "drafts.json",
  );
  const cached = authoringStoreCache.get(filePath);
  if (
    cached &&
    cached.store === store &&
    cached.buckets &&
    cached.buckets.length === DRAFT_BUCKET_COUNT &&
    (cached.draftCount ?? 0) > 500
  ) {
    const nextRevision = revisionOf(store.revision) + 1;
    const updatedAt = new Date().toISOString();
    const touchedBuckets = new Map<number, Map<string, AuthoringCardDraft>>();
    let nextCount = cached.draftCount!;
    for (const u of updates) {
      const b = draftBucketIndex(u.cardId);
      let nextMap = touchedBuckets.get(b);
      if (!nextMap) {
        nextMap = new Map(cached.buckets[b]!.draftById);
        touchedBuckets.set(b, nextMap);
      }
      if (!nextMap.has(u.cardId)) nextCount++;
      nextMap.set(u.cardId, u.draft);
    }
    const serializedBuckets = new Map<number, string>();
    for (const [b, nextMap] of touchedBuckets) {
      const parts = new Array<string>(nextMap.size);
      let idx = 0;
      for (const [id, item] of nextMap) {
        parts[idx++] = `${JSON.stringify(id)}:${JSON.stringify(item)}`;
      }
      serializedBuckets.set(b, parts.join(","));
    }
    const nonEmpty: string[] = [];
    for (let i = 0; i < DRAFT_BUCKET_COUNT; i++) {
      const j = serializedBuckets.get(i) ?? cached.buckets[i]!.json;
      if (j) nonEmpty.push(j);
    }
    const serialized = `{"schema":${JSON.stringify(AUTHORING_STORE_SCHEMA)},"revision":${nextRevision},"packId":${JSON.stringify(pack.packId)},"updatedAt":${JSON.stringify(updatedAt)},"drafts":{${nonEmpty.join(",")}}}\n`;
    withReadOnlyPackGuard(pack.packId, () => {
      atomicWriteFileSync(filePath, serialized, { fsync: false });
    });
    for (const u of updates) {
      store.drafts[u.cardId] = u.draft;
    }
    store.revision = nextRevision;
    store.updatedAt = updatedAt;
    for (const [b, nextMap] of touchedBuckets) {
      cached.buckets[b] = {
        draftById: nextMap,
        json: serializedBuckets.get(b)!,
      };
    }
    cached.draftCount = nextCount;
    if (cached.staleCardIds) {
      for (const u of updates) {
        if (u.currentCardDigest !== undefined) {
          if (u.draft.sourceDigest !== u.currentCardDigest) {
            cached.staleCardIds.add(u.cardId);
          } else {
            cached.staleCardIds.delete(u.cardId);
          }
        } else {
          delete cached.staleCatalogSig;
          delete cached.staleCardIds;
          break;
        }
      }
    }
    try {
      const st = fs.statSync(filePath);
      cached.dev = st.dev;
      cached.ino = st.ino;
      cached.mtimeMs = st.mtimeMs;
      cached.ctimeMs = st.ctimeMs;
      cached.size = st.size;
      putAuthoringStoreCacheEntry(filePath, cached);
    } catch {
      authoringStoreCache.delete(filePath);
    }
    return store;
  }

  const nextDrafts = { ...store.drafts };
  for (const u of updates) {
    nextDrafts[u.cardId] = u.draft;
  }
  return persistAuthoringStore(
    pack,
    {
      ...store,
      drafts: nextDrafts,
    },
    false,
  );
}

function persistSingleCardDraft(
  pack: DiscoveredPack,
  store: AuthoringStore,
  cardId: string,
  draft: AuthoringCardDraft,
  currentCardDigest?: string,
): AuthoringStore {
  return persistBatchDraftUpdates(pack, store, [
    {
      cardId,
      draft,
      ...(currentCardDigest !== undefined ? { currentCardDigest } : {}),
    },
  ]);
}

export function saveAuthoringStore(
  pack: DiscoveredPack,
  store: AuthoringStore,
): AuthoringStore {
  return persistAuthoringStore(pack, store, true);
}

export type DraftCardFlagFilter =
  | "stale"
  | "staleDigest"
  | "pending"
  | "pendingProposals"
  | "unparsed"
  | "unparsedClauses"
  | "locked";

function resolveStaleCardIdSet(
  pack: DiscoveredPack,
  store: AuthoringStore,
  lazyEntries?: ReturnType<typeof loadPackCardLazyEntries>,
): Set<string> {
  if (Object.keys(store.drafts).length === 0) {
    return new Set();
  }
  const draftsPath = getDraftsFilePath(pack);
  const catalogSig = getPackCatalogSignature(pack);
  const cached = authoringStoreCache.get(draftsPath);
  if (
    cached &&
    cached.store === store &&
    cached.staleCardIds &&
    cached.staleCatalogSig === catalogSig
  ) {
    return cached.staleCardIds;
  }
  const entries = lazyEntries ?? loadPackCardLazyEntries(pack);
  const staleIds = new Set<string>();
  for (const entry of entries) {
    const draft = store.drafts[entry.card.cardId];
    if (draft && draft.sourceDigest !== entry.getSourceDigest()) {
      staleIds.add(entry.card.cardId);
    }
  }
  if (cached && cached.store === store) {
    cached.staleCatalogSig = catalogSig;
    cached.staleCardIds = staleIds;
  }
  return staleIds;
}

export function getDraftCardViewsPaged(
  pack: DiscoveredPack,
  options?: {
    preloadedManifest?: PackManifest;
    q?: string;
    setId?: string;
    cardType?: string;
    color?: string;
    status?: ReviewStatus;
    flag?: DraftCardFlagFilter;
    offset?: number;
    limit?: number;
  },
): {
  store: AuthoringStore;
  cards: DraftCardView[];
  total: number;
  filteredTotal: number;
  offset?: number;
  limit?: number;
} {
  const draftsPath = getDraftsFilePath(pack);
  let manifest!: PackManifest;
  let store!: AuthoringStore;
  let lazyEntries!: ReturnType<typeof loadPackCardLazyEntries>;
  const q = (options?.q ?? "").trim().toLowerCase();
  const setId = (options?.setId ?? "").trim();
  const cardType = (options?.cardType ?? "").trim();
  const color = (options?.color ?? "").trim();
  const statusFilter = options?.status;
  const flag = options?.flag;
  const hasCardFilters =
    q !== "" || setId !== "" || cardType !== "" || color !== "";

  for (let attempt = 0; attempt < 3; attempt++) {
    const mStatBefore = fs.statSync(pack.manifestPath, {
      throwIfNoEntry: false,
    });
    const dStatBefore = fs.statSync(draftsPath, { throwIfNoEntry: false });
    manifest = options?.preloadedManifest ?? readPackManifest(pack);
    store = loadAuthoringStoreReadOnly(pack);
    lazyEntries = hasCardFilters
      ? filterPackCardLazyEntries(pack, {
          preloadedManifest: manifest,
          ...(q ? { q } : {}),
          ...(setId ? { setId } : {}),
          ...(cardType ? { cardType } : {}),
          ...(color ? { color } : {}),
        })
      : loadPackCardLazyEntries(pack, manifest);
    const mStatAfter = fs.statSync(pack.manifestPath, {
      throwIfNoEntry: false,
    });
    const dStatAfter = fs.statSync(draftsPath, { throwIfNoEntry: false });
    const sameM =
      mStatBefore?.mtimeMs === mStatAfter?.mtimeMs &&
      mStatBefore?.size === mStatAfter?.size;
    const sameD =
      dStatBefore?.mtimeMs === dStatAfter?.mtimeMs &&
      dStatBefore?.size === dStatAfter?.size;
    if (sameM && sameD) break;
  }

  const totalCards = hasCardFilters
    ? loadPackCardLazyEntries(pack, manifest).length
    : lazyEntries.length;

  const hasDraftFilters = statusFilter !== undefined || flag !== undefined;
  const staleIds =
    flag === "stale" || flag === "staleDigest"
      ? resolveStaleCardIdSet(
          pack,
          store,
          hasCardFilters ? undefined : lazyEntries,
        )
      : null;
  const matched = hasDraftFilters
    ? lazyEntries.filter((entry) => {
        const draft = store.drafts[entry.card.cardId] ?? null;
        if (statusFilter !== undefined) {
          const effStatus: ReviewStatus = draft?.status ?? "unparsed";
          if (effStatus !== statusFilter) return false;
        }
        if (staleIds !== null) {
          if (!staleIds.has(entry.card.cardId)) {
            return false;
          }
        } else if (flag === "pending" || flag === "pendingProposals") {
          if (!draft?.pendingProposals?.length) return false;
        } else if (flag === "unparsed" || flag === "unparsedClauses") {
          if (!draft?.unparsedClauses?.length) return false;
        } else if (flag === "locked") {
          if (!draft?.manualOverrides?.lockedFields?.length) return false;
        }
        return true;
      })
    : lazyEntries;

  const isPaged = options?.offset !== undefined || options?.limit !== undefined;
  const offset = options?.offset ?? 0;
  const limit =
    options?.limit !== undefined
      ? Math.min(500, Math.max(0, options.limit))
      : matched.length;
  const slice = isPaged ? matched.slice(offset, offset + limit) : matched;

  const cards: DraftCardView[] = slice.map((rec) => {
    const draft = store.drafts[rec.card.cardId] ?? null;
    const currentDigest = rec.getSourceDigest();
    const staleDigest = draft !== null && draft.sourceDigest !== currentDigest;
    return {
      card: rec.card,
      cardFile: rec.cardFile,
      currentDigest,
      staleDigest,
      draft,
    };
  });

  return {
    store,
    cards,
    total: totalCards,
    filteredTotal: matched.length,
    ...(isPaged ? { offset, limit: cards.length } : {}),
  };
}

export function getDraftCardViews(
  pack: DiscoveredPack,
  preloadedManifest?: PackManifest,
): {
  store: AuthoringStore;
  cards: DraftCardView[];
} {
  const { store, cards } = getDraftCardViewsPaged(
    pack,
    preloadedManifest ? { preloadedManifest } : undefined,
  );
  return { store, cards };
}

export type UpsertDraftInput = {
  expectedRevision?: number;
  acknowledgeSourceChange?: boolean;
  status?: ReviewStatus;
  engineMode?: "declarative" | "script" | "hybrid";
  declarativeSpec?: Record<string, unknown> | null;
  scriptSnippet?: string;
  unparsedClauses?: string[];
  reviewNotes?: string;
  lockedFields?: string[];
  autoLockEdited?: boolean;
  acceptProposalIndex?: number;
  dismissProposalIndex?: number;
};

export async function upsertCardDraft(
  pack: DiscoveredPack,
  cardId: string,
  input: UpsertDraftInput,
): Promise<AuthoringCardDraft> {
  validateUpsertDraftInput(input);
  return packMutex.withLock(packLockKey(pack.packDir), async () => {
    const manifest = readPackManifest(pack);
    const card = findPackCardMetadata(pack, manifest, cardId);
    if (!card) {
      throw new StudioError(
        404,
        "CARD_NOT_FOUND",
        `Card '${cardId}' not found in pack '${pack.packId}'`,
      );
    }
    const cardDigest = computeCardSourceDigest(card);

    const store = loadAuthoringStoreReadOnly(pack);
    if (
      input.expectedRevision !== undefined &&
      input.expectedRevision !== (store.revision ?? 0)
    )
      throw new StudioError(
        409,
        "REVISION_CONFLICT",
        `Draft store revision mismatch (expected ${input.expectedRevision}, current ${store.revision ?? 0})`,
      );
    const now = new Date().toISOString();
    const existing = store.drafts[cardId];

    const locked = new Set<string>(
      existing?.manualOverrides?.lockedFields ?? [],
    );
    const draft: AuthoringCardDraft = existing
      ? {
          ...existing,
          manualOverrides: {
            ...(existing.manualOverrides ?? {}),
            lockedFields: Array.from(locked),
          },
          ...(existing.pendingProposals
            ? { pendingProposals: existing.pendingProposals.slice() }
            : {}),
        }
      : {
          cardId: card.cardId,
          setId: card.setId,
          sourceDigest: cardDigest,
          status: "draft",
          engineMode: "declarative",
          manualOverrides: {
            lockedFields: [],
          },
        };

    // Accept or dismiss a pending proposal first
    if (typeof input.acceptProposalIndex === "number") {
      const proposals = draft.pendingProposals ?? [];
      const target = proposals[input.acceptProposalIndex];
      if (!target) {
        throw new StudioError(
          404,
          "PROPOSAL_NOT_FOUND",
          `Pending proposal index ${input.acceptProposalIndex} not found`,
        );
      }
      if (target.declarativeSpec !== undefined) {
        draft.declarativeSpec = target.declarativeSpec;
      }
      if (target.scriptSnippet !== undefined) {
        draft.scriptSnippet = target.scriptSnippet;
      }
      if (target.engineMode !== undefined) draft.engineMode = target.engineMode;
      if (target.status !== undefined) draft.status = target.status;
      if (target.unparsedClauses !== undefined)
        draft.unparsedClauses = target.unparsedClauses;
      if (!draft.reviewNotes && target.notes) {
        draft.reviewNotes = target.notes;
      }
      if (target.sourceDigest === cardDigest) draft.sourceDigest = cardDigest;
      draft.lastGeneratedBy = target.source;
      draft.lastGeneratedAt = target.createdAt;
      proposals.splice(input.acceptProposalIndex, 1);
      draft.pendingProposals = proposals;
    } else if (typeof input.dismissProposalIndex === "number") {
      const proposals = draft.pendingProposals ?? [];
      if (
        input.dismissProposalIndex < 0 ||
        input.dismissProposalIndex >= proposals.length
      ) {
        throw new StudioError(
          404,
          "PROPOSAL_NOT_FOUND",
          `Pending proposal index ${input.dismissProposalIndex} not found`,
        );
      }
      proposals.splice(input.dismissProposalIndex, 1);
      draft.pendingProposals = proposals;
    }

    const autoLock = input.autoLockEdited !== false;

    if (input.status !== undefined) {
      draft.status = input.status;
      if (autoLock) locked.add("status");
    }
    if (input.engineMode !== undefined) {
      draft.engineMode = input.engineMode;
      if (autoLock) locked.add("engineMode");
    }
    if (input.declarativeSpec !== undefined) {
      draft.declarativeSpec =
        input.declarativeSpec === null
          ? null
          : stripProtoKeys(input.declarativeSpec);
      if (autoLock) locked.add("declarativeSpec");
    }
    if (input.scriptSnippet !== undefined) {
      draft.scriptSnippet = input.scriptSnippet;
      if (autoLock) locked.add("scriptSnippet");
    }
    if (input.unparsedClauses !== undefined) {
      draft.unparsedClauses = input.unparsedClauses;
    }
    if (input.reviewNotes !== undefined) {
      draft.reviewNotes = input.reviewNotes;
    }

    // Explicit lockedFields array overrides auto-locking only when intentionally provided
    if (Array.isArray(input.lockedFields)) {
      draft.manualOverrides = {
        lockedFields: Array.from(
          new Set(
            input.lockedFields.filter(
              (f): f is string => typeof f === "string",
            ),
          ),
        ),
        updatedAt: now,
        updatedBy: "human",
      };
    } else {
      draft.manualOverrides = {
        lockedFields: Array.from(locked),
        updatedAt: now,
        updatedBy: "human",
      };
    }

    if (input.acknowledgeSourceChange === true) draft.sourceDigest = cardDigest;
    draft.setId = card.setId;
    if (
      input.acceptProposalIndex === undefined &&
      input.dismissProposalIndex === undefined
    ) {
      draft.lastGeneratedBy = "manual";
      draft.lastGeneratedAt = now;
    }

    const saved = persistSingleCardDraft(
      pack,
      store,
      cardId,
      draft,
      cardDigest,
    );
    return {
      ...draft,
      revision: saved.revision ?? 0,
      currentDigest: cardDigest,
      staleDigest: draft.sourceDigest !== cardDigest,
    } as AuthoringCardDraft;
  });
}

/**
 * Applies a generated rule proposal while strictly enforcing `manualOverrides.lockedFields`.
 * Locked fields (`declarativeSpec`, `scriptSnippet`, `status`, `engineMode`) are NEVER
 * overwritten — conflicting writes are queued in `pendingProposals` and non-conflicting
 * locked fields (such as a locked `status` of any value or locked `engineMode`) are strictly preserved.
 */
export function applyGeneratedProposalToStore(
  store: AuthoringStore,
  card: CardMetadata,
  incoming: Omit<AuthoringProposal, "createdAt">,
  precomputedCardDigest?: string,
  sharedNow?: string,
): {
  action: "updated" | "proposed";
  draft: AuthoringCardDraft;
  reason?: string;
} {
  const digest = precomputedCardDigest ?? computeCardSourceDigest(card);
  const now = sharedNow ?? new Date().toISOString();
  const digestMismatch =
    incoming.sourceDigest !== undefined && incoming.sourceDigest !== digest;
  const sanitizedIncoming =
    incoming.declarativeSpec !== undefined && incoming.declarativeSpec !== null
      ? {
          ...incoming,
          declarativeSpec: stripProtoKeys(incoming.declarativeSpec),
        }
      : incoming;
  const proposal: AuthoringProposal = {
    ...sanitizedIncoming,
    createdAt: now,
    sourceDigest: sanitizedIncoming.sourceDigest ?? digest,
  };
  const existing = store.drafts[card.cardId];
  const stale =
    digestMismatch ||
    (existing &&
      existing.sourceDigest !== digest &&
      incoming.sourceDigest === undefined);
  const rawLocked = existing?.manualOverrides?.lockedFields;
  const lockedSet =
    Array.isArray(rawLocked) && rawLocked.length > 0
      ? new Set<string>(rawLocked)
      : null;

  if (existing && (lockedSet || stale)) {
    const touchesLockedSpec =
      lockedSet !== null &&
      incoming.declarativeSpec !== undefined &&
      lockedSet.has("declarativeSpec");
    const touchesLockedScript =
      lockedSet !== null &&
      incoming.scriptSnippet !== undefined &&
      lockedSet.has("scriptSnippet");
    const touchesLockedEngineMode =
      lockedSet !== null &&
      incoming.engineMode !== undefined &&
      lockedSet.has("engineMode") &&
      incoming.engineMode !== existing.engineMode;
    const touchesLockedStatus =
      lockedSet !== null &&
      lockedSet.has("status") &&
      (existing.status === "verified" ||
        (incoming.status !== undefined && incoming.status !== existing.status));

    if (
      touchesLockedSpec ||
      touchesLockedScript ||
      touchesLockedEngineMode ||
      touchesLockedStatus ||
      stale
    ) {
      const combinedProposals = [
        ...(existing.pendingProposals ?? []),
        proposal,
      ];
      const nextProposals =
        combinedProposals.length > MAX_PENDING_PROPOSALS_PER_CARD
          ? combinedProposals.slice(
              combinedProposals.length - MAX_PENDING_PROPOSALS_PER_CARD,
            )
          : combinedProposals;
      const updated: AuthoringCardDraft = {
        ...existing,
        pendingProposals: nextProposals,
      };
      store.drafts[card.cardId] = updated;
      return {
        action: "proposed",
        draft: updated,
        reason: stale
          ? "Source digest mismatch"
          : `Locked fields preserved (${lockedSet ? Array.from(lockedSet).join(", ") : ""})`,
      };
    }
  }

  const nextUnparsed =
    incoming.unparsedClauses ?? existing?.unparsedClauses ?? [];
  const defaultStatus: ReviewStatus =
    nextUnparsed.length > 0 ? "needs_review" : "draft";

  // Strictly preserve locked status (of ANY value: blocked/needs_review/draft/verified)
  // and locked engineMode even when unlocked fields are updated.
  const nextStatus: ReviewStatus =
    existing && lockedSet?.has("status")
      ? existing.status
      : (incoming.status ?? defaultStatus);

  const nextEngineMode: "declarative" | "script" | "hybrid" =
    existing && lockedSet?.has("engineMode")
      ? existing.engineMode
      : (incoming.engineMode ??
        existing?.engineMode ??
        (incoming.scriptSnippet ? "hybrid" : "declarative"));

  const nextDraft: AuthoringCardDraft = {
    cardId: card.cardId,
    setId: card.setId,
    sourceDigest: incoming.sourceDigest ?? digest,
    status: digestMismatch ? "needs_review" : nextStatus,
    engineMode: nextEngineMode,
    manualOverrides: existing?.manualOverrides ?? { lockedFields: [] },
    lastGeneratedBy: incoming.source,
    lastGeneratedAt: now,
    ...(incoming.declarativeSpec !== undefined
      ? { declarativeSpec: incoming.declarativeSpec }
      : existing?.declarativeSpec !== undefined
        ? { declarativeSpec: existing.declarativeSpec }
        : {}),
    ...(incoming.scriptSnippet !== undefined
      ? { scriptSnippet: incoming.scriptSnippet }
      : existing?.scriptSnippet !== undefined
        ? { scriptSnippet: existing.scriptSnippet }
        : {}),
    ...(nextUnparsed.length > 0 ? { unparsedClauses: nextUnparsed } : {}),
    ...(!existing?.reviewNotes && incoming.notes !== undefined
      ? { reviewNotes: incoming.notes }
      : existing?.reviewNotes !== undefined
        ? { reviewNotes: existing.reviewNotes }
        : {}),
    ...(existing?.pendingProposals && existing.pendingProposals.length > 0
      ? { pendingProposals: existing.pendingProposals }
      : {}),
  };

  store.drafts[card.cardId] = nextDraft;
  return { action: "updated", draft: nextDraft };
}

// --- Inbox Operations ---

export function scanInbox(pack: DiscoveredPack): InboxScanResult {
  const inboxDir = getInboxDir(pack);
  const files: InboxFileEntry[] = [];
  if (fs.existsSync(inboxDir)) {
    const entries = fs.readdirSync(inboxDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile() || entry.name.startsWith(".")) continue;
      const full = resolveInsideDir(inboxDir, entry.name);
      const stat = fs.statSync(full);
      const ext = path.extname(entry.name).toLowerCase();
      const item: InboxFileEntry = {
        name: entry.name,
        relativePath: path.relative(pack.packDir, full),
        sizeBytes: stat.size,
        modifiedAt: stat.mtime.toISOString(),
        ext,
      };
      if (ext === ".json" && stat.size < 10_000_000) {
        try {
          const parsed = JSON.parse(fs.readFileSync(full, "utf8")) as unknown;
          const list = Array.isArray(parsed)
            ? parsed
            : parsed &&
                typeof parsed === "object" &&
                Array.isArray((parsed as { cards?: unknown }).cards)
              ? (parsed as { cards: unknown[] }).cards
              : null;
          if (list) {
            item.detectedCardCount = list.length;
            const sets = new Set<string>();
            for (const row of list) {
              if (row && typeof row === "object") {
                const s =
                  (row as { setId?: unknown; set?: unknown }).setId ??
                  (row as { set?: unknown }).set;
                if (typeof s === "string" && s.trim()) sets.add(s.trim());
              }
            }
            if (sets.size > 0) item.detectedSets = Array.from(sets).sort();
          }
        } catch {
          // Non-card JSON file
        }
      }
      files.push(item);
    }
  }
  files.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));
  return {
    packId: pack.packId,
    inboxDir,
    files,
  };
}

export async function uploadInboxFile(
  pack: DiscoveredPack,
  input: {
    filename: string;
    contentText?: string;
    contentBase64?: string;
  },
): Promise<{ file: InboxFileEntry; scan: InboxScanResult }> {
  return packMutex.withLock(packLockKey(pack.packDir), async () => {
    const safeName = sanitizeFilename(input.filename);
    const inboxDir = getInboxDir(pack);
    const targetPath = resolveInsideDirForWrite(inboxDir, safeName);

    if (typeof input.contentBase64 === "string") {
      const buffer = Buffer.from(input.contentBase64, "base64");
      withReadOnlyPackGuard(pack.packId, () => {
        fs.mkdirSync(inboxDir, { recursive: true });
        atomicWriteFileSync(targetPath, buffer);
      });
    } else if (typeof input.contentText === "string") {
      withReadOnlyPackGuard(pack.packId, () => {
        fs.mkdirSync(inboxDir, { recursive: true });
        atomicWriteFileSync(targetPath, input.contentText!);
      });
    } else {
      throw new StudioError(
        400,
        "MISSING_CONTENT",
        "Provide either contentText or contentBase64 when uploading to inbox",
      );
    }

    const scan = scanInbox(pack);
    const file = scan.files.find((f) => f.name === safeName);
    if (!file) {
      throw new StudioError(
        500,
        "UPLOAD_FAILED",
        "Uploaded file could not be verified",
      );
    }
    return { file, scan };
  });
}

// --- Plugin Hooks (Fetch & Art Extract) ---

function validId(value: unknown) {
  return (
    typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(value)
  );
}

export function runFetchHook(
  pack: DiscoveredPack,
  registry: WorkspaceRegistry,
  jobManager: JobManager,
  input: {
    sets?: string[];
    withArt?: boolean;
    checkUpdates?: boolean;
    fromFile?: string;
  },
): JobRecord {
  registry.assertPackTrusted(pack, "fetch");
  if (!isDirWritable(pack.packDir)) {
    throw new StudioError(
      403,
      "READ_ONLY_PACK",
      `Pack '${pack.packId}' is mounted read-only and cannot be modified`,
    );
  }
  const fetchHook = pack.studioConfig?.hooks?.fetch;
  if (!fetchHook || !fetchHook.command) {
    throw new StudioError(
      400,
      "HOOK_UNCONFIGURED",
      `Pack '${pack.packId}' does not define hooks.fetch in studio.config.json`,
    );
  }

  const extraArgs: string[] = [];
  if (input.sets !== undefined) {
    if (!Array.isArray(input.sets) || !input.sets.every(validId))
      throw new StudioError(400, "INVALID_SET_ID", "Invalid set ID");
    const supported = fetchHook.supportedSets;
    if (supported?.length && input.sets.some((id) => !supported.includes(id)))
      throw new StudioError(400, "UNSUPPORTED_SET", "Unsupported set");
    if (input.sets.length) extraArgs.push("--sets", input.sets.join(","));
  }
  if (
    (input.withArt && fetchHook.supportsWithArt === false) ||
    (input.checkUpdates && fetchHook.supportsCheckUpdates === false)
  )
    throw new StudioError(
      400,
      "HOOK_OPTION_UNSUPPORTED",
      "Unsupported fetch option",
    );
  if (input.withArt) {
    extraArgs.push("--with-art");
  }
  if (input.checkUpdates) {
    extraArgs.push("--check-updates");
  }
  if (typeof input.fromFile === "string" && input.fromFile.trim() !== "") {
    const inboxDir = getInboxDir(pack);
    const resolved = resolveInsideDir(
      inboxDir,
      sanitizeFilename(input.fromFile),
    );
    if (!fs.existsSync(resolved)) {
      throw new StudioError(
        404,
        "INBOX_FILE_NOT_FOUND",
        `Inbox file '${input.fromFile}' not found`,
      );
    }
    extraArgs.push("--from-file", resolved);
  }

  const parsed = appendCommandArgs(
    parseCommandString(fetchHook.command),
    extraArgs,
  );
  return jobManager.startJob({
    task: "hook:fetch",
    label: `${pack.packId} — Fetch Cards`,
    executable: parsed.executable,
    args: parsed.args,
    cwd: pack.packDir,
    env: buildIsolatedHookEnv(undefined, buildHookSecretEnvKeys(registry)),
  });
}

export function runArtExtractHook(
  pack: DiscoveredPack,
  registry: WorkspaceRegistry,
  jobManager: JobManager,
  input: { fromFile?: string },
): JobRecord {
  registry.assertPackTrusted(pack, "artExtract");
  if (!isDirWritable(pack.packDir)) {
    throw new StudioError(
      403,
      "READ_ONLY_PACK",
      `Pack '${pack.packId}' is mounted read-only and cannot be modified`,
    );
  }
  const artHook = pack.studioConfig?.hooks?.artExtract;
  if (!artHook || !artHook.command) {
    throw new StudioError(
      400,
      "HOOK_UNCONFIGURED",
      `Pack '${pack.packId}' does not define hooks.artExtract in studio.config.json`,
    );
  }

  const extraArgs: string[] = [];
  if (typeof input.fromFile === "string" && input.fromFile.trim() !== "") {
    const inboxDir = getInboxDir(pack);
    const resolved = resolveInsideDir(
      inboxDir,
      sanitizeFilename(input.fromFile),
    );
    if (!fs.existsSync(resolved)) {
      throw new StudioError(
        404,
        "INBOX_FILE_NOT_FOUND",
        `Inbox file '${input.fromFile}' not found`,
      );
    }
    extraArgs.push("--from-file", resolved);
  }

  const parsed = appendCommandArgs(
    parseCommandString(artHook.command),
    extraArgs,
  );
  return jobManager.startJob({
    task: "hook:art-extract",
    label: `${pack.packId} — Extract Card Art`,
    executable: parsed.executable,
    args: parsed.args,
    cwd: pack.packDir,
    env: buildIsolatedHookEnv(undefined, buildHookSecretEnvKeys(registry)),
  });
}

// --- Dual-Entry Generation: 1) Deterministic Compiler / Fallback ---

function buildFallbackDeclarativeSpec(card: CardMetadata): {
  declarativeSpec: Record<string, unknown>;
  unparsedClauses: string[];
} {
  const text = card.text?.en?.trim() ?? "";
  const triggers: Array<{ timing: string; rawText: string }> = [];
  const unparsedClauses: string[] = [];

  // Trigger extraction is descriptive only. Every clause still needs executable rules.
  for (const part of text.split(/(?=\[[^\]\n]+\])|\n/)) {
    const clause = part.trim();
    if (!clause) continue;
    unparsedClauses.push(clause);
    const match = clause.match(/^\[([^\]]+)\](.*)$/);
    if (match)
      triggers.push({ timing: match[1]!.trim(), rawText: match[2]!.trim() });
  }
  return {
    declarativeSpec: {
      cardId: card.cardId,
      cardType: card.cardType,
      keywords: card.keywords,
      traits: card.traits,
      stats: card.stats,
      triggers,
    },
    unparsedClauses,
  };
}

export async function compilePackCards(
  pack: DiscoveredPack,
  registry: WorkspaceRegistry,
  input: { cardIds?: string[]; setId?: string },
): Promise<CompileResult> {
  if (
    input.cardIds !== undefined &&
    (!Array.isArray(input.cardIds) || !input.cardIds.every(validId))
  )
    throw new StudioError(400, "INVALID_CARD_ID", "Invalid card ID");
  if (input.setId !== undefined && input.setId !== "" && !validId(input.setId))
    throw new StudioError(400, "INVALID_SET_ID", "Invalid set ID");
  const compileHook = pack.studioConfig?.hooks?.compile;
  if (compileHook?.command) registry.assertPackTrusted(pack, "compile");
  if (!isDirWritable(pack.packDir)) {
    throw new StudioError(
      403,
      "READ_ONLY_PACK",
      `Pack '${pack.packId}' is mounted read-only and cannot be modified`,
    );
  }
  return packMutex.withLock(packLockKey(pack.packDir), async () => {
    const manifest = readPackManifest(pack);
    const records = loadPackCardLazyEntries(pack, manifest);
    const requestedSet =
      input.cardIds && input.cardIds.length > 0 ? new Set(input.cardIds) : null;
    const filterSetId = input.setId?.trim() || "";
    const selected = records.filter((r) => {
      if (requestedSet) {
        return requestedSet.has(r.card.cardId);
      }
      if (filterSetId !== "") {
        return r.card.setId === filterSetId;
      }
      return true;
    });

    const beforeStore = loadAuthoringStore(pack);

    if (compileHook && compileHook.command) {
      // Snapshot ALL locked drafts across the entire store (not just selected) before running hook
      const lockedSnapshots = new Map<string, AuthoringCardDraft>();
      for (const [id, draft] of Object.entries(beforeStore.drafts)) {
        if ((draft.manualOverrides?.lockedFields?.length ?? 0) > 0) {
          lockedSnapshots.set(id, cloneAuthoringDraft(draft));
        }
      }

      const extraArgs: string[] = [];
      if (input.cardIds && input.cardIds.length > 0) {
        extraArgs.push("--cards", input.cardIds.join(","));
      } else if (input.setId) {
        extraArgs.push("--set", input.setId);
      }

      const parsed = appendCommandArgs(
        parseCommandString(compileHook.command),
        extraArgs,
      );
      const draftsPath = resolveInsideDirForWrite(
        getAuthoringDir(pack),
        "drafts.json",
      );
      const beforeRaw = fs.existsSync(draftsPath)
        ? fs.readFileSync(draftsPath)
        : null;
      function restoreBefore() {
        authoringStoreCache.delete(draftsPath);
        withReadOnlyPackGuard(pack.packId, () => {
          if (beforeRaw === null) fs.rmSync(draftsPath, { force: true });
          else atomicWriteFileSync(draftsPath, beforeRaw);
        });
      }
      try {
        const proc = await runSubprocess(parsed.executable, parsed.args, {
          cwd: pack.packDir,
          timeoutMs: 120_000,
          stripStudioSecrets: true,
          extraSecretEnvKeys: buildHookSecretEnvKeys(registry),
        });

        const command = [parsed.executable, ...parsed.args].join(" ");
        if (proc.exitCode !== 0 || proc.timedOut) {
          restoreBefore();
          return {
            packId: pack.packId,
            mode: "hook" as const,
            command,
            exitCode: proc.exitCode,
            stdout: proc.stdout,
            stderr: proc.stderr,
            results: [],
            updatedCount: 0,
            proposedCount: 0,
          };
        }
        // Reconcile drafts.json across ALL locked drafts so hooks can never delete drafts,
        // strip manualOverrides.lockedFields, or overwrite locked spec/script/status/engineMode.
        const afterFileExists = fs.existsSync(draftsPath);
        const afterRaw = afterFileExists ? fs.readFileSync(draftsPath) : null;
        if (beforeRaw !== null && !afterFileExists) {
          // A compiler hook must never delete an existing drafts.json store.
          restoreBefore();
          return {
            packId: pack.packId,
            mode: "hook" as const,
            command,
            exitCode: proc.exitCode,
            stdout: proc.stdout,
            stderr: proc.stderr,
            results: selected.map((r) => ({
              cardId: r.card.cardId,
              action: "unchanged" as const,
              reason: "Restored drafts.json removed by compiler hook",
            })),
            updatedCount: 0,
            proposedCount: 0,
          };
        }
        authoringStoreCache.delete(draftsPath);
        const afterStore = loadAuthoringStore(pack);
        afterStore.revision = beforeStore.revision ?? 0;
        const selectedIds = new Set(selected.map((r) => r.card.cardId));
        const resultsMap = new Map<string, CompileOutcomeItem>();
        let updatedCount = 0;
        let proposedCount = 0;
        let lockReconciled = false;

        for (const [id, lockedPrev] of lockedSnapshots.entries()) {
          const afterDraft = afterStore.drafts[id];
          const lockedFields = lockedPrev.manualOverrides.lockedFields;

          // 1. Hook deleted a locked draft -> restore it completely
          if (!afterDraft) {
            afterStore.drafts[id] = cloneAuthoringDraft(lockedPrev);
            lockReconciled = true;

            if (selectedIds.has(id)) {
              resultsMap.set(id, {
                cardId: id,
                action: "unchanged",
                reason: "Restored locked draft removed by compiler hook",
              });
            }
            continue;
          }

          // 2. Check every locked field for unauthorized hook modification
          const specChanged =
            lockedFields.includes("declarativeSpec") &&
            !isDeepStrictEqual(
              afterDraft.declarativeSpec ?? null,
              lockedPrev.declarativeSpec ?? null,
            );
          const scriptChanged =
            lockedFields.includes("scriptSnippet") &&
            (afterDraft.scriptSnippet ?? "") !==
              (lockedPrev.scriptSnippet ?? "");
          const statusChanged =
            lockedFields.includes("status") &&
            afterDraft.status !== lockedPrev.status;
          const engineModeChanged =
            lockedFields.includes("engineMode") &&
            afterDraft.engineMode !== lockedPrev.engineMode;

          const afterLocks = new Set(
            afterDraft.manualOverrides?.lockedFields ?? [],
          );
          if (
            specChanged ||
            scriptChanged ||
            statusChanged ||
            engineModeChanged
          ) {
            const proposal: AuthoringProposal = {
              source: "compiler",
              createdAt: new Date().toISOString(),
              status: afterDraft.status,
              engineMode: afterDraft.engineMode,
              sourceDigest: afterDraft.sourceDigest ?? lockedPrev.sourceDigest,
              ...(afterDraft.unparsedClauses !== undefined
                ? { unparsedClauses: afterDraft.unparsedClauses }
                : {}),
              ...(afterDraft.declarativeSpec !== undefined
                ? { declarativeSpec: afterDraft.declarativeSpec }
                : {}),
              ...(afterDraft.scriptSnippet !== undefined
                ? { scriptSnippet: afterDraft.scriptSnippet }
                : {}),
              notes:
                afterDraft.reviewNotes ||
                "Compiler attempted to change locked fields",
            };
            afterStore.drafts[id] = {
              ...lockedPrev,
              pendingProposals: [
                ...(lockedPrev.pendingProposals ?? []),
                proposal,
              ],
            };
            lockReconciled = true;

            proposedCount++;
            resultsMap.set(id, {
              cardId: id,
              action: "proposed",
              reason: "Manual override lock preserved",
            });
          } else if (
            lockedFields.some((f) => !afterLocks.has(f)) ||
            (lockedPrev.pendingProposals && !afterDraft.pendingProposals) ||
            (lockedPrev.reviewNotes && !afterDraft.reviewNotes)
          ) {
            // Hook stripped lockedFields without changing values -> restore lock metadata
            lockReconciled = true;
            afterStore.drafts[id] = {
              ...afterDraft,
              ...(lockedPrev.pendingProposals
                ? { pendingProposals: lockedPrev.pendingProposals }
                : {}),
              ...(lockedPrev.reviewNotes
                ? { reviewNotes: lockedPrev.reviewNotes }
                : {}),
              manualOverrides: {
                ...lockedPrev.manualOverrides,
                lockedFields: Array.from(
                  new Set([...lockedFields, ...Array.from(afterLocks)]),
                ),
              },
            };
          }
        }

        for (const rec of selected) {
          const id = rec.card.cardId;
          if (resultsMap.has(id)) continue;
          const afterDraft = afterStore.drafts[id];
          if (
            afterDraft &&
            !isDeepStrictEqual(afterDraft, beforeStore.drafts[id] ?? null)
          ) {
            updatedCount++;
            resultsMap.set(id, { cardId: id, action: "updated" });
          } else {
            resultsMap.set(id, { cardId: id, action: "unchanged" });
          }
        }

        const hookTouchedDraftsFile =
          afterRaw !== null &&
          (beforeRaw === null || !beforeRaw.equals(afterRaw));
        if (
          lockReconciled ||
          updatedCount > 0 ||
          proposedCount > 0 ||
          hookTouchedDraftsFile
        ) {
          saveAuthoringStore(pack, afterStore);
        }

        return {
          packId: pack.packId,
          mode: "hook" as const,
          command,
          exitCode: proc.exitCode,
          stdout: proc.stdout,
          stderr: proc.stderr,
          results: Array.from(resultsMap.values()),
          updatedCount,
          proposedCount,
        };
      } catch (error) {
        restoreBefore();
        const msg = error instanceof Error ? error.message : String(error);
        throw new StudioError(
          502,
          "INVALID_COMPILER_OUTPUT",
          `Invalid compiler output: ${sanitizeErrorText(msg)}`,
        );
      }
    }

    // Built-in deterministic IP-free fallback compiler scaffold
    const results: CompileOutcomeItem[] = [];
    let updatedCount = 0;
    let proposedCount = 0;

    const batchNow = new Date().toISOString();
    for (let idx = 0; idx < selected.length; idx++) {
      if (idx > 0 && idx % 1000 === 0) {
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
      const rec = selected[idx]!;
      const { declarativeSpec, unparsedClauses } = buildFallbackDeclarativeSpec(
        rec.card,
      );
      const applied = applyGeneratedProposalToStore(
        beforeStore,
        rec.card,
        {
          source: "compiler",
          engineMode: "declarative",
          declarativeSpec,
          unparsedClauses,
          notes: "Generated by built-in deterministic studio scaffold",
        },
        rec.getSourceDigest(),
        batchNow,
      );
      if (applied.action === "proposed") {
        proposedCount++;
        results.push({
          cardId: rec.card.cardId,
          action: "proposed",
          ...(applied.reason ? { reason: applied.reason } : {}),
        });
      } else {
        updatedCount++;
        results.push({ cardId: rec.card.cardId, action: "updated" });
      }
    }

    saveAuthoringStore(pack, beforeStore);

    return {
      packId: pack.packId,
      mode: "fallback" as const,
      exitCode: 0,
      stdout: `Compiled ${selected.length} card(s) with deterministic fallback (${updatedCount} updated, ${proposedCount} proposed).`,
      stderr: "",
      results,
      updatedCount,
      proposedCount,
    };
  });
}

// --- Dual-Entry Generation: 2) LLM API Generation ---

const LLM_BATCH_CONCURRENCY = 3;

function buildTargetedCardDigestMap(
  pack: DiscoveredPack,
  manifest: PackManifest,
  cardIds: ReadonlyArray<string>,
): Map<string, { card: CardMetadata; sourceDigest: string }> {
  const uniqueIds = Array.from(new Set(cardIds));
  const map = new Map<string, { card: CardMetadata; sourceDigest: string }>();
  if (uniqueIds.length === 0) return map;
  if (uniqueIds.length <= 200) {
    for (const id of uniqueIds) {
      const card = findPackCardMetadata(pack, manifest, id);
      if (card) {
        map.set(id, { card, sourceDigest: computeCardSourceDigest(card) });
      }
    }
    return map;
  }
  const wanted = new Set(uniqueIds);
  for (const entry of loadPackCardLazyEntries(pack, manifest)) {
    if (wanted.has(entry.card.cardId)) {
      map.set(entry.card.cardId, {
        card: entry.card,
        sourceDigest: entry.getSourceDigest(),
      });
    }
  }
  return map;
}

async function runBoundedPool<T, R>(
  items: ReadonlyArray<T>,
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
  signal?: AbortSignal,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  let hasError = false;
  let firstError: unknown;
  const workerCount = Math.min(Math.max(1, concurrency), items.length);
  const runners = Array.from({ length: workerCount }, async () => {
    while (!hasError) {
      if (signal?.aborted) {
        hasError = true;
        firstError = new StudioError(
          408,
          "LLM_ABORTED",
          "LLM API request aborted",
        );
        return;
      }
      const idx = nextIndex++;
      if (idx >= items.length) return;
      try {
        results[idx] = await worker(items[idx]!, idx);
      } catch (err) {
        if (!hasError) {
          hasError = true;
          firstError = err;
        }
        return;
      }
    }
  });
  await Promise.all(runners);
  if (hasError) throw firstError;
  return results;
}

export async function generatePackCardsWithLlm(
  registry: WorkspaceRegistry,
  pack: DiscoveredPack,
  input: {
    cardIds: string[];
    dryRun?: boolean;
    instructions?: string;
    signal?: AbortSignal;
  },
): Promise<LlmGenerateResult> {
  if (!Array.isArray(input.cardIds) || input.cardIds.length === 0) {
    throw new StudioError(
      400,
      "CARD_IDS_REQUIRED",
      "Provide at least one cardId for LLM generation",
    );
  }

  const uniqueCardIds = Array.from(new Set(input.cardIds));
  const settings = registry.getSettings();
  const manifest = readPackManifest(pack);
  const board = readPackBoard(pack, manifest);
  const recordMap = buildTargetedCardDigestMap(pack, manifest, uniqueCardIds);
  const dryRun = input.dryRun === true;
  if (!dryRun && !isDirWritable(pack.packDir)) {
    throw new StudioError(
      403,
      "READ_ONLY_PACK",
      `Pack '${pack.packId}' is mounted read-only and cannot be modified`,
    );
  }

  let totalAttempts = 0;
  let totalRetriedRequests = 0;
  let totalRetryDelayMs = 0;
  let inputTokensSum = 0;
  let outputTokensSum = 0;
  let totalTokensSum = 0;
  let cachedInputTokensSum = 0;
  let cacheWriteTokensSum = 0;
  let hasInputTokens = false;
  let hasOutputTokens = false;
  let hasTotalTokens = false;
  let hasCachedInputTokens = false;
  let hasCacheWriteTokens = false;
  const resolvedModelSet = new Set<string>();
  const allowPartialFailure = uniqueCardIds.length > 1;
  let firstCircuitOpenError: StudioError | undefined;

  const outcomes = await runBoundedPool(
    uniqueCardIds,
    LLM_BATCH_CONCURRENCY,
    async (cardId): Promise<LlmCardGenerationOutcome> => {
      if (firstCircuitOpenError) {
        return {
          cardId,
          action: "error",
          errorCode: "LLM_CIRCUIT_OPEN",
          error: firstCircuitOpenError.message,
        };
      }
      const rec = recordMap.get(cardId);
      if (!rec) {
        return {
          cardId,
          action: "error",
          error: `Card '${cardId}' not found`,
        };
      }

      let generated: Awaited<ReturnType<typeof generateCardRulesWithLlm>>;
      try {
        generated = await generateCardRulesWithLlm({
          config: settings.llm,
          manifest,
          board,
          card: rec.card,
          ...(input.instructions !== undefined
            ? { instructions: input.instructions }
            : {}),
          ...(input.signal !== undefined ? { signal: input.signal } : {}),
        });
      } catch (err) {
        if (!allowPartialFailure || input.signal?.aborted) {
          throw err;
        }
        if (err instanceof StudioError) {
          if (err.code === "LLM_ABORTED" || err.code === "LLM_NOT_CONFIGURED") {
            throw err;
          }
          if (err.code === "LLM_CIRCUIT_OPEN" && !firstCircuitOpenError) {
            firstCircuitOpenError = err;
          }
        }
        const errorCode: StudioErrorCode =
          err instanceof StudioError ? err.code : "INTERNAL_ERROR";
        const rawMsg = err instanceof Error ? err.message : String(err);
        return {
          cardId,
          action: "error",
          errorCode,
          error: sanitizeErrorText(
            rawMsg,
            settings.llm.apiKey ? [settings.llm.apiKey] : [],
          ),
        };
      }
      if (generated.retryStats) {
        totalAttempts += generated.retryStats.attempts;
        totalRetriedRequests += generated.retryStats.retriedRequests;
        totalRetryDelayMs += generated.retryStats.totalRetryDelayMs;
      }
      if (generated.tokenUsage) {
        if (generated.tokenUsage.inputTokens !== undefined) {
          inputTokensSum += generated.tokenUsage.inputTokens;
          hasInputTokens = true;
        }
        if (generated.tokenUsage.outputTokens !== undefined) {
          outputTokensSum += generated.tokenUsage.outputTokens;
          hasOutputTokens = true;
        }
        if (generated.tokenUsage.totalTokens !== undefined) {
          totalTokensSum += generated.tokenUsage.totalTokens;
          hasTotalTokens = true;
        }
        if (generated.tokenUsage.cachedInputTokens !== undefined) {
          cachedInputTokensSum += generated.tokenUsage.cachedInputTokens;
          hasCachedInputTokens = true;
        }
        if (generated.tokenUsage.cacheWriteTokens !== undefined) {
          cacheWriteTokensSum += generated.tokenUsage.cacheWriteTokens;
          hasCacheWriteTokens = true;
        }
      }
      if (generated.resolvedModel) {
        resolvedModelSet.add(generated.resolvedModel);
      }

      const proposal: AuthoringProposal = {
        source: "llm",
        sourceDigest: rec.sourceDigest,
        engineMode: generated.engineMode,
        unparsedClauses: generated.unparsedClauses,
        createdAt: new Date().toISOString(),
        declarativeSpec: generated.declarativeSpec,
        ...(generated.scriptSnippet !== undefined
          ? { scriptSnippet: generated.scriptSnippet }
          : {}),
        ...(generated.notes !== undefined ? { notes: generated.notes } : {}),
      };

      return {
        cardId,
        action: "preview",
        proposal,
        engineMode: generated.engineMode,
        unparsedClauses: generated.unparsedClauses,
      };
    },
    input.signal,
  );

  if (
    firstCircuitOpenError &&
    outcomes.length > 0 &&
    outcomes.every(
      (o) => o.action === "error" && o.errorCode === "LLM_CIRCUIT_OPEN",
    )
  ) {
    throw firstCircuitOpenError;
  }

  if (!dryRun)
    await packMutex.withLock(packLockKey(pack.packDir), () => {
      const store = loadAuthoringStoreReadOnly(pack);
      const liveManifest = readPackManifest(pack);
      const live = buildTargetedCardDigestMap(
        pack,
        liveManifest,
        uniqueCardIds,
      );
      const stagedDrafts: Record<string, AuthoringCardDraft> = {};
      const stagedStore: AuthoringStore = { ...store, drafts: stagedDrafts };
      const updatesById = new Map<string, DraftUpdateEntry>();
      for (const outcome of outcomes) {
        if (!outcome.proposal) continue;
        const liveEntry = live.get(outcome.cardId);
        if (!liveEntry) {
          outcome.action = "error";
          outcome.error = "Card removed during generation";
          continue;
        }
        const existing = store.drafts[outcome.cardId];
        if (
          existing &&
          !Object.prototype.hasOwnProperty.call(stagedDrafts, outcome.cardId)
        ) {
          stagedDrafts[outcome.cardId] = cloneAuthoringDraft(existing);
        }
        const res = applyGeneratedProposalToStore(
          stagedStore,
          liveEntry.card,
          outcome.proposal,
          liveEntry.sourceDigest,
        );
        outcome.action = res.action;
        updatesById.set(outcome.cardId, {
          cardId: outcome.cardId,
          draft: res.draft,
          currentCardDigest: liveEntry.sourceDigest,
        });
      }
      if (updatesById.size > 0) {
        persistBatchDraftUpdates(pack, store, Array.from(updatesById.values()));
      }
    });

  const tokenUsage: LlmTokenUsage | undefined =
    hasInputTokens ||
    hasOutputTokens ||
    hasTotalTokens ||
    hasCachedInputTokens ||
    hasCacheWriteTokens
      ? {
          ...(hasInputTokens ? { inputTokens: inputTokensSum } : {}),
          ...(hasOutputTokens ? { outputTokens: outputTokensSum } : {}),
          ...(hasTotalTokens ? { totalTokens: totalTokensSum } : {}),
          ...(hasCachedInputTokens
            ? { cachedInputTokens: cachedInputTokensSum }
            : {}),
          ...(hasCacheWriteTokens
            ? { cacheWriteTokens: cacheWriteTokensSum }
            : {}),
        }
      : undefined;

  let succeededCount = 0;
  let failedCount = 0;
  for (const outcome of outcomes) {
    if (outcome.action === "error") failedCount++;
    else succeededCount++;
  }

  return {
    packId: pack.packId,
    provider: settings.llm.provider,
    model: settings.llm.model,
    dryRun,
    outcomes,
    retryStats: {
      attempts: totalAttempts,
      retriedRequests: totalRetriedRequests,
      totalRetryDelayMs,
    },
    ...(tokenUsage ? { tokenUsage } : {}),
    ...(resolvedModelSet.size > 0
      ? { resolvedModels: Array.from(resolvedModelSet) }
      : {}),
    summary: {
      requested: uniqueCardIds.length,
      succeeded: succeededCount,
      failed: failedCount,
      stoppedByCircuit: Boolean(firstCircuitOpenError),
    },
  };
}

// --- Dual-Entry Generation: 3) Agent Collaboration Batch Export & Import ---

function renderAgentBatchMarkdown(bundle: AgentBatchBundle): string {
  const lines: string[] = [
    `# Agent Authoring Batch: ${bundle.batchId}`,
    "",
    `- **Pack**: \`${bundle.packId}@${bundle.packVersion}\``,
    `- **Created**: ${bundle.createdAt}`,
    `- **Cards**: ${bundle.items.length}`,
    "",
    "## Instructions",
    bundle.instructions,
    "",
    "## Return Payload Format",
    "Import JSON with an `items` array containing entries of shape:",
    "```json",
    JSON.stringify(
      {
        batchId: bundle.batchId,
        items: [
          {
            cardId: "CARD-001",
            sourceDigest: "Copy sourceDigest from the exported item",
            engineMode: "declarative",
            status: "needs_review",
            declarativeSpec: {},
            scriptSnippet: "",
            unparsedClauses: [],
            notes: "Implementation summary",
          },
        ],
      },
      null,
      2,
    ),
    "```",
    "",
    "## Cards",
  ];

  for (const item of bundle.items) {
    lines.push(
      `### ${item.cardId} — ${item.card.name.en} (${item.card.setId} / ${item.card.cardType})`,
    );
    if (item.card.name.ja) {
      lines.push(`- **Name (JA)**: ${item.card.name.ja}`);
    }
    if (item.card.name.zh) {
      lines.push(`- **Name (ZH)**: ${item.card.name.zh}`);
    }
    lines.push(`- **Digest**: \`${item.sourceDigest.slice(0, 12)}\``);
    lines.push(`- **Colors**: ${item.card.colors.join(", ") || "none"}`);
    lines.push(
      `- **Cost / Level**: ${item.card.cost ?? "-"} / ${item.card.level ?? "-"}`,
    );
    lines.push(`- **Stats**: \`${JSON.stringify(item.card.stats)}\``);
    lines.push(`- **Keywords**: ${item.card.keywords.join(", ") || "none"}`);
    if (item.card.text?.en) {
      lines.push(`- **Text (EN)**: ${item.card.text.en}`);
    }
    if (item.card.text?.ja) {
      lines.push(`- **Text (JA)**: ${item.card.text.ja}`);
    }
    if (item.card.text?.zh) {
      lines.push(`- **Text (ZH)**: ${item.card.text.zh}`);
    }
    if (item.lockedFields.length > 0) {
      lines.push(
        `- **Manual Override Locks**: \`${item.lockedFields.join(", ")}\` (changes will be queued as pendingProposals)`,
      );
    }
    lines.push("");
  }

  return lines.join("\n") + "\n";
}

export function exportAgentBatch(
  pack: DiscoveredPack,
  input: {
    cardIds?: string[];
    setId?: string;
    statusFilter?: ReviewStatus;
    instructions?: string;
  },
): AgentBatchExportResult {
  const manifest = readPackManifest(pack);
  const { cards } = getDraftCardViews(pack);

  const requestedSet =
    input.cardIds && input.cardIds.length > 0 ? new Set(input.cardIds) : null;
  const selected = cards.filter((view) => {
    if (requestedSet) {
      return requestedSet.has(view.card.cardId);
    }
    if (input.setId && view.card.setId !== input.setId) {
      return false;
    }
    if (input.statusFilter) {
      const currentStatus: ReviewStatus = view.draft?.status ?? "unparsed";
      if (currentStatus !== input.statusFilter) return false;
    }
    return true;
  });

  if (selected.length === 0) {
    throw new StudioError(
      400,
      "EMPTY_BATCH",
      "No cards matched the export criteria",
    );
  }

  const batchId = `batch_${Date.now().toString(36)}_${crypto.randomBytes(3).toString("hex")}`;
  const items: AgentBatchCardItem[] = selected.map((view) => ({
    cardId: view.card.cardId,
    setId: view.card.setId,
    sourceDigest: view.currentDigest,
    card: view.card,
    existingDraft: view.draft,
    lockedFields: view.draft?.manualOverrides.lockedFields ?? [],
  }));

  const bundle: AgentBatchBundle = {
    schema: "tcg-agent-batch-1",
    batchId,
    packId: manifest.packId,
    packVersion: manifest.packVersion,
    createdAt: new Date().toISOString(),
    instructions:
      input.instructions?.trim() ||
      "Author declarativeSpec and/or scriptSnippet for each card. Respect locked fields; conflicts will be imported as pendingProposals for human review.",
    items,
  };

  const batchesDir = getAgentBatchesDir(pack);
  const jsonPath = resolveInsideDirForWrite(batchesDir, `${batchId}.json`);
  const markdownPath = resolveInsideDirForWrite(batchesDir, `${batchId}.md`);

  const batchJson =
    items.length > 500
      ? JSON.stringify(bundle) + "\n"
      : JSON.stringify(bundle, null, 2) + "\n";

  withReadOnlyPackGuard(pack.packId, () => {
    fs.mkdirSync(batchesDir, { recursive: true });
    atomicWriteFileSync(jsonPath, batchJson);
    atomicWriteFileSync(markdownPath, renderAgentBatchMarkdown(bundle));
  });

  return {
    batchId,
    jsonPath,
    markdownPath,
    cardCount: items.length,
    bundle,
  };
}

export function listAgentBatches(pack: DiscoveredPack): AgentBatchSummary[] {
  const batchesDir = getAgentBatchesDir(pack);
  if (!fs.existsSync(batchesDir)) return [];
  const entries = fs.readdirSync(batchesDir, { withFileTypes: true });
  const list: AgentBatchSummary[] = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
    let jsonPath: string;
    try {
      jsonPath = resolveInsideDir(batchesDir, entry.name);
    } catch {
      continue;
    }
    try {
      const parsed = JSON.parse(
        fs.readFileSync(jsonPath, "utf8"),
      ) as Partial<AgentBatchBundle>;
      const rawBatchId =
        typeof parsed.batchId === "string"
          ? parsed.batchId
          : entry.name.replace(/\.json$/, "");
      const safeBatchId = sanitizeFilename(rawBatchId);
      const mdCandidate = resolveInsideDir(batchesDir, `${safeBatchId}.md`);
      list.push({
        batchId: safeBatchId,
        jsonPath,
        ...(fs.existsSync(mdCandidate) ? { markdownPath: mdCandidate } : {}),
        createdAt:
          typeof parsed.createdAt === "string"
            ? parsed.createdAt
            : fs.statSync(jsonPath).mtime.toISOString(),
        cardCount: Array.isArray(parsed.items) ? parsed.items.length : 0,
      });
    } catch {
      // skip invalid JSON
    }
  }
  list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return list;
}

export async function importAgentBatch(
  pack: DiscoveredPack,
  input: {
    batchId?: string;
    items?: AgentBatchImportEntry[];
  },
): Promise<AgentBatchImportResult> {
  return packMutex.withLock(packLockKey(pack.packDir), async () => {
    let entries: AgentBatchImportEntry[] | undefined = input.items;
    const digests = new Map<string, string>();
    if (input.batchId) {
      const safeId = sanitizeFilename(input.batchId).replace(/\.json$/, "");
      const batchesDir = getAgentBatchesDir(pack);
      const filePath = resolveInsideDir(batchesDir, `${safeId}.json`);
      if (!fs.existsSync(filePath)) {
        throw new StudioError(
          404,
          "BATCH_NOT_FOUND",
          `Agent batch '${safeId}' not found`,
        );
      }
      let raw: { items?: AgentBatchImportEntry[] };
      try {
        const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as unknown;
        if (
          !isPlainObject(parsed) ||
          (parsed.items !== undefined && !Array.isArray(parsed.items))
        ) {
          throw new Error(
            "Expected a JSON object with an optional items array",
          );
        }
        raw = parsed as { items?: AgentBatchImportEntry[] };
      } catch {
        throw new StudioError(
          422,
          "INVALID_BATCH_PAYLOAD",
          `Stored agent batch '${safeId}' is unreadable or malformed`,
        );
      }
      for (const item of raw.items ?? []) {
        if (
          isPlainObject(item) &&
          typeof item.cardId === "string" &&
          typeof item.sourceDigest === "string"
        ) {
          digests.set(item.cardId, item.sourceDigest);
        }
      }
      entries ??= raw.items;
    }

    if (!Array.isArray(entries) || entries.length === 0) {
      throw new StudioError(
        400,
        "INVALID_BATCH_PAYLOAD",
        "Provide a non-empty items array or valid batchId to import",
      );
    }

    const manifest = readPackManifest(pack);
    const targetedIds: string[] = [];
    for (const item of entries) {
      if (isPlainObject(item) && typeof item.cardId === "string") {
        targetedIds.push(item.cardId);
      }
    }
    const cardMap = buildTargetedCardDigestMap(pack, manifest, targetedIds);
    const store = loadAuthoringStoreReadOnly(pack);
    const stagedDrafts: Record<string, AuthoringCardDraft> = {};
    const stagedStore: AuthoringStore = { ...store, drafts: stagedDrafts };
    const updatesById = new Map<string, DraftUpdateEntry>();

    const applied: string[] = [];
    const proposed: string[] = [];
    const skipped: Array<{ cardId: string; reason: string }> = [];

    for (let idx = 0; idx < entries.length; idx++) {
      if (idx > 0 && idx % 1000 === 0) {
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
      const item = entries[idx];
      if (!isPlainObject(item) || typeof item.cardId !== "string") {
        skipped.push({ cardId: "(unknown)", reason: "Missing cardId" });
        continue;
      }
      if (
        item.status !== undefined &&
        (typeof item.status !== "string" ||
          !VALID_REVIEW_STATUSES.has(item.status as ReviewStatus))
      ) {
        throw new StudioError(
          422,
          "VALIDATION_ERROR",
          `items[${idx}].status is invalid`,
        );
      }
      if (
        item.engineMode !== undefined &&
        (typeof item.engineMode !== "string" ||
          !VALID_ENGINE_MODES.has(
            item.engineMode as "declarative" | "script" | "hybrid",
          ))
      ) {
        throw new StudioError(
          422,
          "VALIDATION_ERROR",
          `items[${idx}].engineMode is invalid`,
        );
      }
      if (
        item.declarativeSpec !== undefined &&
        item.declarativeSpec !== null &&
        !isPlainObject(item.declarativeSpec)
      ) {
        throw new StudioError(
          422,
          "VALIDATION_ERROR",
          `items[${idx}].declarativeSpec must be a JSON object or null`,
        );
      }
      if (
        item.scriptSnippet !== undefined &&
        typeof item.scriptSnippet !== "string"
      ) {
        throw new StudioError(
          422,
          "VALIDATION_ERROR",
          `items[${idx}].scriptSnippet must be a string`,
        );
      }
      if (
        item.unparsedClauses !== undefined &&
        !isStringArray(item.unparsedClauses)
      ) {
        throw new StudioError(
          422,
          "VALIDATION_ERROR",
          `items[${idx}].unparsedClauses must be an array of strings`,
        );
      }
      if (item.notes !== undefined && typeof item.notes !== "string") {
        throw new StudioError(
          422,
          "VALIDATION_ERROR",
          `items[${idx}].notes must be a string`,
        );
      }
      if (
        item.sourceDigest !== undefined &&
        typeof item.sourceDigest !== "string"
      ) {
        throw new StudioError(
          422,
          "VALIDATION_ERROR",
          `items[${idx}].sourceDigest must be a string`,
        );
      }
      const rec = cardMap.get(item.cardId);
      if (!rec) {
        skipped.push({
          cardId: item.cardId,
          reason: "Card not found in pack catalog",
        });
        continue;
      }

      const sourceDigest = item.sourceDigest ?? digests.get(item.cardId);
      const hasAuthoringFields =
        item.declarativeSpec !== undefined ||
        item.scriptSnippet !== undefined ||
        item.status !== undefined ||
        item.engineMode !== undefined ||
        item.unparsedClauses !== undefined ||
        item.notes !== undefined;
      const existingDraft =
        stagedDrafts[item.cardId] ?? store.drafts[item.cardId];
      const hasDigestDrift =
        existingDraft !== undefined &&
        sourceDigest !== undefined &&
        sourceDigest !== rec.sourceDigest;
      if (!hasAuthoringFields && !hasDigestDrift) {
        skipped.push({
          cardId: item.cardId,
          reason:
            "No rule fields provided (declarativeSpec, scriptSnippet, status, engineMode, unparsedClauses, or notes)",
        });
        continue;
      }

      if (
        existingDraft &&
        !Object.prototype.hasOwnProperty.call(stagedDrafts, item.cardId)
      ) {
        stagedDrafts[item.cardId] = cloneAuthoringDraft(existingDraft);
      }

      const res = applyGeneratedProposalToStore(
        stagedStore,
        rec.card,
        {
          ...(sourceDigest !== undefined ? { sourceDigest } : {}),
          source: "agent",
          ...(item.engineMode !== undefined
            ? { engineMode: item.engineMode }
            : {}),
          ...(item.status !== undefined ? { status: item.status } : {}),
          ...(item.declarativeSpec !== undefined
            ? { declarativeSpec: item.declarativeSpec }
            : {}),
          ...(item.scriptSnippet !== undefined
            ? { scriptSnippet: item.scriptSnippet }
            : {}),
          ...(item.unparsedClauses !== undefined
            ? { unparsedClauses: item.unparsedClauses }
            : {}),
          ...(item.notes !== undefined ? { notes: item.notes } : {}),
        },
        rec.sourceDigest,
      );
      updatesById.set(item.cardId, {
        cardId: item.cardId,
        draft: res.draft,
        currentCardDigest: rec.sourceDigest,
      });
      if (res.action === "proposed") {
        proposed.push(item.cardId);
      } else {
        applied.push(item.cardId);
      }
    }

    if (updatesById.size > 0) {
      persistBatchDraftUpdates(pack, store, Array.from(updatesById.values()));
    }
    return {
      packId: pack.packId,
      applied,
      proposed,
      skipped,
    };
  });
}

export async function batchVerifyDrafts(
  pack: DiscoveredPack,
  input: { cardIds: string[]; acknowledgeSourceChange?: boolean },
) {
  if (
    !Array.isArray(input.cardIds) ||
    !input.cardIds.length ||
    !input.cardIds.every(validId)
  )
    throw new StudioError(400, "INVALID_CARD_ID", "Provide valid card IDs");
  return packMutex.withLock(packLockKey(pack.packDir), async () => {
    const { cards, store } = getDraftCardViews(pack);
    const views = new Map(cards.map((v) => [v.card.cardId, v]));
    const verified: string[] = [];
    const rejected: Array<{ cardId: string; reason: string }> = [];
    for (const cardId of new Set(input.cardIds)) {
      const view = views.get(cardId);
      const draft = view?.draft;
      if (!view || !draft) {
        rejected.push({
          cardId,
          reason: view ? "Missing draft" : "Unknown card",
        });
        continue;
      }
      const spec = draft.declarativeSpec;
      const hasSpec =
        spec &&
        typeof spec === "object" &&
        !Array.isArray(spec) &&
        Object.keys(spec).length > 0;
      const hasScript =
        typeof draft.scriptSnippet === "string" &&
        draft.scriptSnippet.trim() !== "";
      if (draft.status === "blocked")
        rejected.push({ cardId, reason: "Blocked" });
      else if (!hasSpec && !hasScript)
        rejected.push({ cardId, reason: "Missing rules" });
      else if (draft.unparsedClauses?.length)
        rejected.push({ cardId, reason: "Unparsed clauses" });
      else if (view.staleDigest && input.acknowledgeSourceChange !== true)
        rejected.push({ cardId, reason: "Stale source digest" });
      else {
        const locks = Array.isArray(draft.manualOverrides?.lockedFields)
          ? draft.manualOverrides.lockedFields.slice()
          : [];
        if (!locks.includes("status")) locks.push("status");
        store.drafts[cardId] = {
          ...draft,
          status: "verified",
          ...(input.acknowledgeSourceChange === true
            ? { sourceDigest: view.currentDigest }
            : {}),
          manualOverrides: {
            ...(draft.manualOverrides ?? {}),
            lockedFields: locks,
            updatedAt: new Date().toISOString(),
            updatedBy: "human",
          },
        };
        verified.push(cardId);
      }
    }
    const revision =
      (verified.length ? saveAuthoringStore(pack, store) : store).revision ?? 0;
    return { packId: pack.packId, verified, rejected, revision };
  });
}

// --- Emit Pack Code (Writes strictly into <authoringDir>/generated-cards.ts) ---

export async function emitPackCode(
  pack: DiscoveredPack,
  input?: {
    cardIds?: string[];
    includeDrafts?: boolean;
    force?: boolean;
  },
): Promise<EmitPackCodeResult> {
  return packMutex.withLock(packLockKey(pack.packDir), async () => {
    const manifest = readPackManifest(pack);
    const { cards } = getDraftCardViews(pack);
    const requestedIds =
      Array.isArray(input?.cardIds) && input.cardIds.length > 0
        ? new Set(input.cardIds)
        : null;
    const includeDrafts = input?.includeDrafts === true;

    const emitted: Array<{
      cardId: string;
      setId: string;
      sourceDigest: string;
      status: ReviewStatus;
      engineMode: "declarative" | "script" | "hybrid";
      lastGeneratedBy: string;
      declarativeSpec: Record<string, unknown> | null;
      scriptSnippet?: string;
    }> = [];
    const skippedCardIds: string[] = [];
    let skippedMissingDraft = 0;
    let skippedStale = 0;
    let skippedUnparsed = 0;
    let skippedUnverified = 0;

    for (const view of cards) {
      const id = view.card.cardId;
      if (requestedIds && !requestedIds.has(id)) continue;
      const draft = view.draft;
      if (!draft) {
        skippedCardIds.push(id);
        skippedMissingDraft++;
        continue;
      }
      const eligible =
        input?.force === true ||
        (!view.staleDigest &&
          !draft.unparsedClauses?.length &&
          (draft.status === "verified" ||
            (includeDrafts &&
              (draft.status === "draft" || draft.status === "needs_review"))));
      if (!eligible) {
        skippedCardIds.push(id);
        if (view.staleDigest) skippedStale++;
        else if (draft.unparsedClauses?.length) skippedUnparsed++;
        else skippedUnverified++;
        continue;
      }
      emitted.push({
        cardId: draft.cardId,
        setId: draft.setId,
        sourceDigest: draft.sourceDigest,
        status: draft.status,
        engineMode: draft.engineMode,
        lastGeneratedBy: draft.lastGeneratedBy ?? "manual",
        declarativeSpec: draft.declarativeSpec ?? null,
        ...(draft.scriptSnippet && draft.scriptSnippet.trim() !== ""
          ? { scriptSnippet: draft.scriptSnippet }
          : {}),
      });
    }

    emitted.sort((a, b) => a.cardId.localeCompare(b.cardId));

    if (emitted.length === 0) {
      const reasons: string[] = [];
      if (skippedUnparsed > 0)
        reasons.push(`${skippedUnparsed} with unparsedClauses`);
      if (skippedStale > 0)
        reasons.push(`${skippedStale} with stale sourceDigest`);
      if (skippedUnverified > 0)
        reasons.push(`${skippedUnverified} not verified`);
      if (skippedMissingDraft > 0)
        reasons.push(`${skippedMissingDraft} missing drafts`);
      const suffix =
        reasons.length > 0
          ? ` Skipped: ${reasons.join(", ")}. Resolve blockers or pass force: true.`
          : " Select cards with drafts or mark drafts as verified first.";
      throw new StudioError(
        400,
        "NO_EMITTABLE_DRAFTS",
        `No eligible drafts found to emit.${suffix}`,
      );
    }

    const specsRecord: Record<
      string,
      {
        cardId: string;
        setId: string;
        sourceDigest: string;
        status: ReviewStatus;
        engineMode: "declarative" | "script" | "hybrid";
        lastGeneratedBy: string;
        declarativeSpec: Record<string, unknown> | null;
      }
    > = {};
    const snippetsRecord: Record<string, string> = {};

    for (const item of emitted) {
      specsRecord[item.cardId] = {
        cardId: item.cardId,
        setId: item.setId,
        sourceDigest: item.sourceDigest,
        status: item.status,
        engineMode: item.engineMode,
        lastGeneratedBy: item.lastGeneratedBy,
        declarativeSpec: item.declarativeSpec,
      };
      if (item.scriptSnippet !== undefined) {
        snippetsRecord[item.cardId] = item.scriptSnippet;
      }
    }

    const comment = (value: string) =>
      value.replace(/\*\//g, "* /").replace(/[\r\n]+/g, " ");
    const generatedAt = new Date().toISOString();
    const lines: string[] = [
      "/**",
      ` * Auto-generated by Multi-TCG Pack Studio for pack '${comment(manifest.packId)}@${comment(manifest.packVersion)}'.`,
      ` * Generated at: ${generatedAt}`,
      ` * Cards emitted: ${emitted.length}`,
      " * Source of truth: authoring/drafts.json (do not hand-edit this generated artifact).",
      " */",
      "",
      "export type GeneratedCardSpecEntry = {",
      "  readonly cardId: string;",
      "  readonly setId: string;",
      "  readonly sourceDigest: string;",
      '  readonly status: "unparsed" | "draft" | "needs_review" | "verified" | "blocked";',
      '  readonly engineMode: "declarative" | "script" | "hybrid";',
      "  readonly lastGeneratedBy: string;",
      "  readonly declarativeSpec: Record<string, unknown> | null;",
      "};",
      "",
      `export const GENERATED_PACK_ID = ${JSON.stringify(manifest.packId)} as const;`,
      `export const GENERATED_PACK_VERSION = ${JSON.stringify(manifest.packVersion)} as const;`,
      "",
      `export const GENERATED_CARD_SPECS: Readonly<Record<string, GeneratedCardSpecEntry>> = ${JSON.stringify(specsRecord, null, 2)};`,
      "",
      `export const GENERATED_CARD_SCRIPT_SNIPPETS: Readonly<Record<string, string>> = ${JSON.stringify(snippetsRecord, null, 2)};`,
      "",
    ];
    const content = lines.join("\n");

    const authoringDir = getAuthoringDir(pack);
    const outputPath = resolveInsideDirForWrite(
      authoringDir,
      "generated-cards.ts",
    );
    withReadOnlyPackGuard(pack.packId, () => {
      fs.mkdirSync(authoringDir, { recursive: true });
      atomicWriteFileSync(outputPath, content);
    });
    clearDistFreshnessCache(pack.packDir);

    return {
      packId: manifest.packId,
      outputPath,
      cardCount: emitted.length,
      emittedCardIds: emitted.map((e) => e.cardId),
      skippedCardIds,
      preview: content.slice(0, 8000),
    };
  });
}

// --- Targeted Card Test Runner ---

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function discoverPackTestFiles(packDir: string): string[] {
  const testDir = resolveInsideDir(packDir, "test");
  if (!fs.existsSync(testDir)) return [];
  try {
    return fs
      .readdirSync(testDir, { withFileTypes: true })
      .filter((e) => e.isFile() && e.name.endsWith(".test.ts"))
      .map((e) => path.join("test", e.name))
      .sort();
  } catch {
    return [];
  }
}

export async function runTargetedCardTest(
  pack: DiscoveredPack,
  registry: WorkspaceRegistry,
  cardId: string,
  options?: { signal?: AbortSignal },
): Promise<CardTestResult> {
  if (!validId(cardId) || cardId.includes("..")) {
    throw new StudioError(400, "INVALID_CARD_ID", "Invalid cardId format");
  }

  registry.assertPackTrusted(pack, "test");
  const pattern = escapeRegExp(cardId);
  const testFiles = discoverPackTestFiles(pack.packDir);

  let executable: string;
  let args: string[];

  const configuredTestCmd = pack.studioConfig?.commands?.test?.trim();
  if (configuredTestCmd) {
    const parsed = appendCommandArgs(parseCommandString(configuredTestCmd), [
      "--test-name-pattern",
      pattern,
    ]);
    executable = parsed.executable;
    args = parsed.args;
  } else if (testFiles.length > 0) {
    executable = "npx";
    args = ["tsx", "--test", "--test-name-pattern", pattern, ...testFiles];
  } else {
    const parsed = appendCommandArgs(parseCommandString("npm test"), [
      "--test-name-pattern",
      pattern,
    ]);
    executable = parsed.executable;
    args = parsed.args;
  }

  const proc = await runSubprocess(executable, args, {
    cwd: pack.packDir,
    timeoutMs: 60_000,
    stripStudioSecrets: true,
    extraSecretEnvKeys: buildHookSecretEnvKeys(registry),
    ...(options?.signal ? { signal: options.signal } : {}),
  });

  const stderr =
    proc.exitCode === 127 &&
    !fs.existsSync(path.join(pack.packDir, "node_modules"))
      ? `${proc.stderr}${proc.stderr ? "\n" : ""}[container/workspace note] '${executable}' or pack test dependencies are unavailable in this runtime.`
      : proc.stderr;

  return {
    packId: pack.packId,
    cardId,
    command: [executable, ...args].join(" "),
    exitCode: proc.exitCode,
    passed: proc.exitCode === 0,
    durationMs: proc.durationMs,
    stdout: proc.stdout,
    stderr,
  };
}

// --- Pack Audit ---

export function prepareAuditCommand(auditCommand: string) {
  const parsed = parseCommandString(auditCommand);
  const { executable, args } = parsed;
  const exeName = path.basename(executable.replace(/\\/g, "/")).toLowerCase();
  const isNpm = exeName === "npm" || exeName === "npm.cmd";
  if (!isNpm || (args[0] !== "run" && args[0] !== "run-script")) {
    return args.includes("--json")
      ? parsed
      : appendCommandArgs(parsed, ["--json"]);
  }

  const separator = args.indexOf("--");
  const npmArgs = separator < 0 ? args : args.slice(0, separator);
  const scriptArgs = separator < 0 ? [] : args.slice(separator + 1);
  if (
    !npmArgs.some((arg) =>
      ["--silent", "-s", "--loglevel=silent"].includes(arg),
    )
  ) {
    npmArgs.splice(1, 0, "--silent");
  }
  if (!scriptArgs.includes("--json")) scriptArgs.push("--json");
  return { executable, args: [...npmArgs, "--", ...scriptArgs] };
}

function parseAuditJsonOutput(
  stdout: string,
): { ok: true; value: unknown } | { ok: false } {
  const text = stdout.trim();
  if (!text) return { ok: false };
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    // Skip banner lines only if the entire remaining output is an object or array.
    for (const match of text.matchAll(/\n[ \t]*(?=[{\[])/g)) {
      try {
        return { ok: true, value: JSON.parse(text.slice(match.index + 1)) };
      } catch {
        // A banner itself may start with a bracket.
      }
    }
    return { ok: false };
  }
}

export async function runPackAudit(
  pack: DiscoveredPack,
  options: {
    executeCustomCommand?: boolean;
    registry?: WorkspaceRegistry;
    signal?: AbortSignal;
  } = {},
): Promise<PackAuditReport> {
  const manifest = readPackManifest(pack);
  const { cards } = getDraftCardViews(pack, manifest);
  const catalog = buildCardCatalog(
    manifest,
    cards.map((c) => ({
      card: c.card,
      cardFile: c.cardFile,
      sourceDigest: c.currentDigest,
    })),
  );

  const cardsBySet: Record<string, number> = {};
  const cardsByType: Record<string, number> = {};
  const draftCounts: Record<ReviewStatus, number> = {
    unparsed: 0,
    draft: 0,
    needs_review: 0,
    verified: 0,
    blocked: 0,
  };
  const staleDigestCards: string[] = [];
  const pendingProposalCards: string[] = [];
  let missingJa = 0;
  let missingZh = 0;

  for (const view of cards) {
    cardsBySet[view.card.setId] = (cardsBySet[view.card.setId] ?? 0) + 1;
    cardsByType[view.card.cardType] =
      (cardsByType[view.card.cardType] ?? 0) + 1;
    const st: ReviewStatus = view.draft?.status ?? "unparsed";
    draftCounts[st] = (draftCounts[st] ?? 0) + 1;
    if (view.staleDigest) staleDigestCards.push(view.card.cardId);
    if (
      view.draft?.pendingProposals &&
      view.draft.pendingProposals.length > 0
    ) {
      pendingProposalCards.push(view.card.cardId);
    }
    if (!view.card.name.ja || (view.card.text?.en && !view.card.text?.ja)) {
      missingJa++;
    }
    if (!view.card.name.zh || (view.card.text?.en && !view.card.text?.zh)) {
      missingZh++;
    }
  }

  const presetValidations = validateAllPresets(manifest, catalog);
  const illegalPresets = presetValidations.filter((p) => !p.legal);

  const auditCommand = pack.studioConfig?.commands?.audit;
  let rawOutput: unknown;
  let source: "custom_command" | "builtin" = "builtin";

  let customAudit: PackAuditReport["customAudit"];
  if (auditCommand && options.executeCustomCommand === true) {
    if (!options.registry)
      throw new StudioError(403, "PACK_NOT_TRUSTED", "Audit requires approval");
    options.registry.assertPackTrusted(pack, "audit");
    const parsed = prepareAuditCommand(auditCommand);
    const proc = await runSubprocess(parsed.executable, parsed.args, {
      cwd: pack.packDir,
      timeoutMs: 60_000,
      stripStudioSecrets: true,
      extraSecretEnvKeys: buildHookSecretEnvKeys(options.registry),
      ...(options.signal ? { signal: options.signal } : {}),
    });
    source = "custom_command";
    customAudit = {
      command: auditCommand,
      ok: proc.exitCode === 0 && !proc.timedOut,
      exitCode: proc.exitCode,
      timedOut: proc.timedOut,
      stderr: proc.stderr,
    };
    const output = parseAuditJsonOutput(proc.stdout);
    if (output.ok) {
      customAudit.parsed = rawOutput = output.value;
    } else {
      rawOutput = {
        exitCode: proc.exitCode,
        stdout: proc.stdout,
        stderr: proc.stderr,
      };
    }
  }

  return {
    packId: manifest.packId,
    packVersion: manifest.packVersion,
    source,
    generatedAt: new Date().toISOString(),
    totalCards: cards.length,
    cardsBySet,
    cardsByType,
    draftCounts,
    staleDigestCards,
    pendingProposalCards,
    missingLocalization: {
      ja: missingJa,
      zh: missingZh,
    },
    illegalPresets,
    hasCustomAuditCommand: Boolean(auditCommand),
    ...(customAudit ? { customAudit } : {}),
    ...(rawOutput !== undefined ? { rawOutput } : {}),
  };
}
