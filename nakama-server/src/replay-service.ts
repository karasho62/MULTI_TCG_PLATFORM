import {
  buildReplayTimelineChunk,
  disposeReplayCheckpoint,
  isIdentifier,
  isPlainObject,
  isSafeNonNegativeInt,
  redactReplayRecord,
  utf8ByteLength,
  type BoardTopologySpec,
  type ReplayCheckpoint,
  type ReplayFrame,
  type ReplayFrameDelta,
  type ReplayRecord,
  type SeatViewer,
  type TeamConfig,
} from "@tcg/platform-kernel";
import { isFiniteNumber } from "./log-utils.js";
import { getFormatOrThrow, loadPack } from "./pack-registry.js";

export const MAX_REPLAY_BYTES = 1024 * 1024;
export const MAX_REPLAY_ACTIONS = 2048;
export const MAX_REPLAY_FRAMES_PER_CHUNK = 200;
export const MAX_REPLAY_FRAME_RESPONSE_BYTES = 2 * 1024 * 1024;
export const MAX_USER_REPLAYS_RETAINED = 100;
export const MAX_REPLAY_BATCH_DELETE = 25;
export const MAX_STORAGE_BATCH = 100;
export const MAX_OPS_PRUNE_REPLAY_DELETES = 100;
export const CHECKPOINT_CACHE_TTL_MS = 10 * 60_000;
export const DEFAULT_REPLAY_BUILD_BUDGET_MS = 4500;
const REPLAY_COLLECTION = "tcg_replays";
const USER_REPLAYS_COLLECTION = "tcg_user_replays";
const SYSTEM_USER_ID = "00000000-0000-0000-0000-000000000000";
const MAX_CHECKPOINT_CACHE = 16;
export const CHECKPOINT_BUCKET_STRIDE = 64;

type CachedCheckpointEntry = {
  cacheKey: string;
  checkpoint: ReplayCheckpoint;
  lastAccessedAtMs: number;
};

const checkpointCache: Record<string, CachedCheckpointEntry> =
  Object.create(null);
const checkpointOrder: string[] = [];
let checkpointCacheHits = 0;
let checkpointCacheMisses = 0;
let checkpointCacheEvictions = 0;
let opsReplaysPrunedOrphans = 0;
let opsReplaysPrunedExpired = 0;
let opsReplayPruneCasSkips = 0;
let opsReplayPruneCalls = 0;
let replayTooLargeRejections = 0;

export function clearReplayCheckpointCacheForTests(): void {
  for (const k of Object.keys(checkpointCache)) {
    disposeReplayCheckpoint(checkpointCache[k]?.checkpoint);
    delete checkpointCache[k];
  }
  checkpointOrder.length = 0;
  checkpointCacheHits = 0;
  checkpointCacheMisses = 0;
  checkpointCacheEvictions = 0;
}

function pruneExpiredCheckpoints(nowMs = Date.now()): void {
  let i = 0;
  while (i < checkpointOrder.length) {
    const key = checkpointOrder[i]!;
    const entry = checkpointCache[key];
    if (!entry || nowMs - entry.lastAccessedAtMs >= CHECKPOINT_CACHE_TTL_MS) {
      if (entry) {
        disposeReplayCheckpoint(entry.checkpoint);
        delete checkpointCache[key];
        checkpointCacheEvictions++;
      }
      checkpointOrder.splice(i, 1);
      continue;
    }
    i++;
  }
}

export function getReplayCheckpointCacheStats(nowMs = Date.now()): {
  count: number;
  max: number;
  hits: number;
  misses: number;
  evictions: number;
} {
  pruneExpiredCheckpoints(nowMs);
  return {
    count: checkpointOrder.length,
    max: MAX_CHECKPOINT_CACHE,
    hits: checkpointCacheHits,
    misses: checkpointCacheMisses,
    evictions: checkpointCacheEvictions,
  };
}

export function getReplayServiceMetrics(): {
  opsReplaysPrunedOrphans: number;
  opsReplaysPrunedExpired: number;
  opsReplayPruneCasSkips: number;
  opsReplayPruneCalls: number;
  replayTooLargeRejections: number;
} {
  return {
    opsReplaysPrunedOrphans,
    opsReplaysPrunedExpired,
    opsReplayPruneCasSkips,
    opsReplayPruneCalls,
    replayTooLargeRejections,
  };
}

export function resetReplayServiceMetricsForTests(): void {
  opsReplaysPrunedOrphans = 0;
  opsReplaysPrunedExpired = 0;
  opsReplayPruneCasSkips = 0;
  opsReplayPruneCalls = 0;
  replayTooLargeRejections = 0;
}

function touchCheckpointOrder(cacheKey: string): void {
  const idx = checkpointOrder.indexOf(cacheKey);
  if (idx >= 0 && idx < checkpointOrder.length - 1) {
    checkpointOrder.splice(idx, 1);
    checkpointOrder.push(cacheKey);
  }
}

function replayBaseCacheKey(replay: ReplayRecord): string {
  return `${replay.replayId}:${replay.packId}:${replay.packVersion}:${replay.recordedAtMs}:${replay.actions.length}`;
}

function replayCacheKey(
  replay: ReplayRecord,
  completedActions: number,
): string {
  const bucket = Math.floor(
    Math.max(0, completedActions) / CHECKPOINT_BUCKET_STRIDE,
  );
  return `${replayBaseCacheKey(replay)}:b${bucket}`;
}

function disposeReplayCheckpointsById(replayId: string): number {
  const prefix = `${replayId}:`;
  let removed = 0;
  for (const key of Object.keys(checkpointCache)) {
    if (key.indexOf(prefix) !== 0) continue;
    disposeReplayCheckpoint(checkpointCache[key]?.checkpoint);
    delete checkpointCache[key];
    const idx = checkpointOrder.indexOf(key);
    if (idx >= 0) checkpointOrder.splice(idx, 1);
    removed++;
  }
  return removed;
}

function getCachedCheckpoint(
  replay: ReplayRecord,
  startStep: number,
  nowMs = Date.now(),
): ReplayCheckpoint | undefined {
  if (startStep <= 0) return undefined;
  pruneExpiredCheckpoints(nowMs);
  const prefix = `${replayBaseCacheKey(replay)}:b`;
  let bestEntry: CachedCheckpointEntry | undefined;
  for (let i = 0; i < checkpointOrder.length; i++) {
    const key = checkpointOrder[i]!;
    if (key.indexOf(prefix) !== 0) continue;
    const entry = checkpointCache[key];
    if (!entry || entry.checkpoint.completedActions > startStep) continue;
    if (
      !bestEntry ||
      entry.checkpoint.completedActions > bestEntry.checkpoint.completedActions
    ) {
      bestEntry = entry;
    }
  }
  if (!bestEntry) {
    checkpointCacheMisses++;
    return undefined;
  }
  checkpointCacheHits++;
  bestEntry.lastAccessedAtMs = nowMs;
  touchCheckpointOrder(bestEntry.cacheKey);
  return bestEntry.checkpoint;
}

function storeCachedCheckpoint(
  replay: ReplayRecord,
  checkpoint: ReplayCheckpoint | undefined,
  nowMs = Date.now(),
): void {
  if (!checkpoint) return;
  pruneExpiredCheckpoints(nowMs);
  const cacheKey = replayCacheKey(replay, checkpoint.completedActions);
  const prev = checkpointCache[cacheKey];
  if (!prev) {
    checkpointOrder.push(cacheKey);
    if (checkpointOrder.length > MAX_CHECKPOINT_CACHE) {
      const oldest = checkpointOrder.shift()!;
      disposeReplayCheckpoint(checkpointCache[oldest]?.checkpoint);
      delete checkpointCache[oldest];
      checkpointCacheEvictions++;
    }
  } else {
    if (prev.checkpoint !== checkpoint) {
      disposeReplayCheckpoint(prev.checkpoint);
    }
    touchCheckpointOrder(cacheKey);
  }
  checkpointCache[cacheKey] = {
    cacheKey,
    checkpoint,
    lastAccessedAtMs: nowMs,
  };
}

export type ReplayOutcome = "win" | "loss" | "draw";

export type ReplaySummary = {
  replayId: string;
  packId: string;
  packVersion: string;
  formatId: string;
  seatCount: number;
  recordedAtMs: number;
  actionCount: number;
  participants: string[];
  gameOver: ReplayRecord["gameOver"];
  winningUsers?: string[];
  isDraw?: boolean;
  isHotseat?: boolean;
};

export function saveMatchReplay(
  nk: nkruntime.Nakama,
  replay: ReplayRecord,
  participantUserIds: string[],
  options: { requireTerminal?: boolean } = {},
): ReplaySummary {
  if (
    !isPlainObject(replay) ||
    !isPlainObject(replay.seed) ||
    !Array.isArray(replay.seed.seats) ||
    !Array.isArray(replay.actions)
  )
    throw new Error("INVALID_REPLAY");
  if (options.requireTerminal && !isPlainObject(replay.gameOver))
    throw new Error("REPLAY_INCOMPLETE");
  if (
    typeof replay.replayId !== "string" ||
    !replay.replayId.trim() ||
    /\s|[\u0000-\u001f\u007f]/.test(replay.replayId) ||
    !isIdentifier(replay.replayId, 160)
  )
    throw new Error("INVALID_REPLAY_ID");
  const max = 9999999999999;
  const safeRecordedAtMs = isFiniteNumber(replay.recordedAtMs)
    ? Math.min(max, Math.max(0, Math.floor(replay.recordedAtMs)))
    : 0;
  const hasTerminal =
    isPlainObject(replay.gameOver) &&
    Array.isArray(replay.gameOver.winningSeats);
  let outcomeFields:
    | { winningUsers: string[]; isDraw: boolean; isHotseat?: boolean }
    | undefined;
  if (hasTerminal && replay.gameOver) {
    const winningSeats = replay.gameOver.winningSeats;
    const isDraw = winningSeats.length === 0;
    const isHotseat =
      replay.seed.seats.length > 0 &&
      replay.seed.seats.every((s) => s.playerId.indexOf("hotseat-seat-") === 0);
    const winningUsers: string[] = [];
    for (let i = 0; i < replay.seed.seats.length; i++) {
      const s = replay.seed.seats[i]!;
      if (
        winningSeats.indexOf(s.seatIndex) >= 0 &&
        winningUsers.indexOf(s.playerId) < 0
      ) {
        winningUsers.push(s.playerId);
      }
    }
    outcomeFields = {
      winningUsers,
      isDraw,
      ...(isHotseat ? { isHotseat: true } : {}),
    };
  }
  const summary: ReplaySummary = {
    replayId: replay.replayId,
    packId: replay.packId,
    packVersion: replay.packVersion,
    formatId: replay.formatId,
    seatCount: replay.seed.seats.length,
    recordedAtMs: safeRecordedAtMs,
    actionCount: replay.actions.length,
    participants: participantUserIds.slice(),
    gameOver: replay.gameOver,
    ...(outcomeFields ?? {}),
  };

  if (
    summary.actionCount > MAX_REPLAY_ACTIONS ||
    utf8ByteLength(JSON.stringify({ summary, replay })) > MAX_REPLAY_BYTES
  ) {
    replayTooLargeRejections++;
    throw new Error("REPLAY_TOO_LARGE");
  }
  const revIndexKey = formatReverseTimestampKey(
    safeRecordedAtMs,
    replay.replayId,
  );
  const writes: nkruntime.StorageWriteRequest[] = [
    {
      collection: REPLAY_COLLECTION,
      key: replay.replayId,
      userId: SYSTEM_USER_ID,
      value: { summary, replay },
      permissionRead: 0,
      permissionWrite: 0,
    },
  ];
  const uniqueUsers: string[] = [];
  const seenUsers: Record<string, boolean> = Object.create(null);
  for (let i = 0; i < participantUserIds.length; i++) {
    const uid = participantUserIds[i];
    if (
      !uid ||
      seenUsers[uid] ||
      uid.indexOf("hotseat-seat-") === 0 ||
      uid.indexOf("bot-") === 0
    )
      continue;
    seenUsers[uid] = true;
    uniqueUsers.push(uid);
    writes.push({
      collection: USER_REPLAYS_COLLECTION,
      key: revIndexKey,
      userId: uid,
      value: summary,
      permissionRead: 1,
      permissionWrite: 0,
    });
  }
  nk.storageWrite(writes);
  for (let i = 0; i < uniqueUsers.length; i++) {
    try {
      pruneUserReplays(nk, uniqueUsers[i]!);
    } catch {
      /* Retention pruning is best-effort after durable replay persistence. */
    }
  }
  return summary;
}

const MAX_DETACH_CAS_RETRIES = 4;

function detachParticipantFromReplay(
  nk: nkruntime.Nakama,
  userId: string,
  replayId: string,
): void {
  for (let attempt = 0; attempt < MAX_DETACH_CAS_RETRIES; attempt++) {
    const rows = nk.storageRead([
      { collection: REPLAY_COLLECTION, key: replayId, userId: SYSTEM_USER_ID },
    ]);
    const obj = rows[0];
    const stored = obj?.value as
      { summary?: ReplaySummary; replay?: ReplayRecord } | undefined;
    if (!obj || !isPlainObject(stored) || !isPlainObject(stored.summary))
      return;
    const participants = Array.isArray(stored.summary.participants)
      ? stored.summary.participants
      : [];
    const remaining: string[] = [];
    for (let i = 0; i < participants.length; i++) {
      const p = participants[i]!;
      if (p !== userId) remaining.push(p);
    }
    if (remaining.length === participants.length) return;
    const hasHumanRemaining = remaining.some(
      (p) => p && p.indexOf("hotseat-seat-") !== 0 && p.indexOf("bot-") !== 0,
    );
    try {
      if (!hasHumanRemaining) {
        nk.storageDelete([
          {
            collection: REPLAY_COLLECTION,
            key: replayId,
            userId: SYSTEM_USER_ID,
            version: obj.version,
          },
        ]);
        return;
      }
      stored.summary.participants = remaining;
      nk.storageWrite([
        {
          collection: REPLAY_COLLECTION,
          key: replayId,
          userId: SYSTEM_USER_ID,
          value: stored,
          version: obj.version,
          permissionRead: 0,
          permissionWrite: 0,
        },
      ]);
      return;
    } catch (error) {
      if (
        attempt + 1 >= MAX_DETACH_CAS_RETRIES ||
        !isReplayVersionConflictError(error)
      ) {
        throw error;
      }
    }
  }
}

function pruneUserReplays(nk: nkruntime.Nakama, userId: string): void {
  let seen = 0;
  let cursor: string | undefined;
  const overflow: Array<{ key: string; replayId?: string }> = [];
  for (let page = 0; page < 10; page++) {
    const prev = cursor;
    const list = nk.storageList(userId, USER_REPLAYS_COLLECTION, 100, cursor);
    const objs = list.objects ?? [];
    for (let i = 0; i < objs.length; i++) {
      seen++;
      if (seen > MAX_USER_REPLAYS_RETAINED) {
        const item = objs[i]!;
        const sum = isPlainObject(item.value)
          ? (item.value as { replayId?: unknown }).replayId
          : undefined;
        overflow.push({
          key: item.key,
          ...(typeof sum === "string" ? { replayId: sum } : {}),
        });
      }
    }
    cursor = list.cursor;
    if (!cursor || cursor === prev) break;
  }
  if (!overflow.length) return;
  for (let i = 0; i < overflow.length; i += MAX_STORAGE_BATCH) {
    nk.storageDelete(
      overflow.slice(i, i + MAX_STORAGE_BATCH).map((o) => ({
        collection: USER_REPLAYS_COLLECTION,
        key: o.key,
        userId,
      })),
    );
  }
  for (let i = 0; i < overflow.length; i++) {
    const rid = overflow[i]!.replayId;
    if (!rid) continue;
    disposeReplayCheckpointsById(rid);
    try {
      detachParticipantFromReplay(nk, userId, rid);
    } catch {
      /* Ignore concurrent detach failures on pruned rows. */
    }
  }
}

export function deleteMatchReplay(
  nk: nkruntime.Nakama,
  userId: string,
  replayId: string,
): { deleted: boolean } {
  if (!userId || !isIdentifier(replayId, 160)) {
    throw new Error("INVALID_REPLAY_ID");
  }
  const rows = nk.storageRead([
    { collection: REPLAY_COLLECTION, key: replayId, userId: SYSTEM_USER_ID },
  ]);
  const obj = rows[0];
  const stored = obj?.value as
    { summary?: ReplaySummary; replay?: ReplayRecord } | undefined;
  if (!obj || !isPlainObject(stored) || !isPlainObject(stored.summary)) {
    return { deleted: false };
  }
  const participants = Array.isArray(stored.summary.participants)
    ? stored.summary.participants
    : [];
  if (participants.indexOf(userId) < 0) {
    return { deleted: false };
  }
  const directKey = formatReverseTimestampKey(
    stored.summary.recordedAtMs,
    replayId,
  );
  const directRows = nk.storageRead([
    { collection: USER_REPLAYS_COLLECTION, key: directKey, userId },
  ]);
  const deletes: nkruntime.StorageDeleteRequest[] = [];
  if (directRows.length > 0) {
    deletes.push({
      collection: USER_REPLAYS_COLLECTION,
      key: directKey,
      userId,
    });
  } else {
    let cursor: string | undefined;
    for (let page = 0; page < 10; page++) {
      const prev = cursor;
      const list = nk.storageList(userId, USER_REPLAYS_COLLECTION, 100, cursor);
      for (const r of list.objects ?? []) {
        const sumId = isPlainObject(r?.value)
          ? (r.value as { replayId?: unknown }).replayId
          : undefined;
        if (sumId === replayId) {
          deletes.push({
            collection: USER_REPLAYS_COLLECTION,
            key: r.key,
            userId,
          });
        }
      }
      cursor = list.cursor;
      if (!cursor || cursor === prev) break;
    }
  }
  if (deletes.length > 0) {
    nk.storageDelete(deletes);
  }
  detachParticipantFromReplay(nk, userId, replayId);
  disposeReplayCheckpointsById(replayId);
  return { deleted: true };
}

function isReplayVersionConflictError(err: unknown): boolean {
  return /version check failed|VERSION_CONFLICT/i.test(String(err));
}

function formatReverseTimestampKey(
  recordedAtMs: number,
  replayId: string,
): string {
  const max = 9999999999999;
  const safeMs = isFiniteNumber(recordedAtMs)
    ? Math.min(max, Math.max(0, Math.floor(recordedAtMs)))
    : 0;
  const revTs = ("0000000000000" + (max - safeMs)).slice(-13);
  return `${revTs}__${replayId}`;
}

function extractHumanParticipants(participants: unknown): string[] {
  if (!Array.isArray(participants)) return [];
  const out: string[] = [];
  for (let i = 0; i < participants.length; i++) {
    const p = participants[i];
    if (
      typeof p === "string" &&
      p &&
      p.indexOf("hotseat-seat-") !== 0 &&
      p.indexOf("bot-") !== 0 &&
      out.indexOf(p) < 0
    ) {
      out.push(p);
    }
  }
  return out;
}

export function pruneOrphanAndExpiredReplays(
  nk: nkruntime.Nakama,
  nowMs = Date.now(),
  options: {
    maxAgeMs?: number;
    maxDeletes?: number;
    maxScanPages?: number;
    cursor?: string;
  } = {},
): {
  deletedOrphans: number;
  deletedExpired: number;
  deletedReplays: number;
  scanned: number;
  cursor?: string;
} {
  const maxAgeMs = options.maxAgeMs;
  const maxDeletes = options.maxDeletes ?? MAX_OPS_PRUNE_REPLAY_DELETES;
  const maxScanPages = options.maxScanPages ?? 10;
  if (maxAgeMs !== undefined && !isSafeNonNegativeInt(maxAgeMs)) {
    throw new Error("INVALID_MAX_AGE_MS");
  }
  if (
    !isSafeNonNegativeInt(maxDeletes) ||
    maxDeletes < 1 ||
    maxDeletes > MAX_OPS_PRUNE_REPLAY_DELETES
  ) {
    throw new Error("INVALID_MAX_DELETES");
  }
  if (
    !isSafeNonNegativeInt(maxScanPages) ||
    maxScanPages < 1 ||
    maxScanPages > 20
  ) {
    throw new Error("INVALID_MAX_SCAN_PAGES");
  }
  if (
    options.cursor !== undefined &&
    (typeof options.cursor !== "string" || options.cursor.length > 512)
  ) {
    throw new Error("INVALID_CURSOR");
  }
  opsReplayPruneCalls++;

  type PruneCandidate = {
    req: nkruntime.StorageDeleteRequest;
    kind: "orphan" | "expired";
    replayId: string;
    indexDeletes: nkruntime.StorageDeleteRequest[];
  };

  let scanned = 0;
  const candidates: PruneCandidate[] = [];
  let cursor: string | undefined =
    options.cursor !== undefined && options.cursor.indexOf("r:") === 0
      ? options.cursor.slice(2) || undefined
      : options.cursor;
  let stoppedMidPage = false;
  let stoppedAtCursor: string | undefined;
  let stoppedNextCursor: string | undefined;
  for (
    let page = 0;
    page < maxScanPages && candidates.length < maxDeletes;
    page++
  ) {
    const prev = cursor;
    const list = nk.storageList(SYSTEM_USER_ID, REPLAY_COLLECTION, 100, prev);
    const objs = list.objects ?? [];
    const indexReadReqs: nkruntime.StorageReadRequest[] = [];
    for (let i = 0; i < objs.length; i++) {
      const obj = objs[i]!;
      const stored = obj?.value as
        { summary?: ReplaySummary; replay?: ReplayRecord } | undefined;
      if (!isPlainObject(stored) || !isPlainObject(stored.summary)) continue;
      const humans = extractHumanParticipants(stored.summary.participants);
      if (humans.length === 0) continue;
      const idxKey = formatReverseTimestampKey(
        stored.summary.recordedAtMs,
        obj.key,
      );
      for (let h = 0; h < humans.length; h++) {
        indexReadReqs.push({
          collection: USER_REPLAYS_COLLECTION,
          key: idxKey,
          userId: humans[h]!,
        });
      }
    }
    const liveIndexMap: Record<string, boolean> = Object.create(null);
    for (let i = 0; i < indexReadReqs.length; i += MAX_STORAGE_BATCH) {
      const rows = nk.storageRead(
        indexReadReqs.slice(i, i + MAX_STORAGE_BATCH),
      );
      for (let r = 0; r < rows.length; r++) {
        const row = rows[r]!;
        if (row?.userId && row?.key) {
          liveIndexMap[`${row.userId}:${row.key}`] = true;
        }
      }
    }

    for (let i = 0; i < objs.length; i++) {
      scanned++;
      const obj = objs[i]!;
      const req: nkruntime.StorageDeleteRequest = {
        collection: REPLAY_COLLECTION,
        key: obj.key,
        userId: SYSTEM_USER_ID,
        ...(obj.version ? { version: obj.version } : {}),
      };
      const stored = obj?.value as
        { summary?: ReplaySummary; replay?: ReplayRecord } | undefined;
      if (!isPlainObject(stored) || !isPlainObject(stored.summary)) {
        candidates.push({
          req,
          kind: "orphan",
          replayId: obj.key,
          indexDeletes: [],
        });
      } else {
        const humans = extractHumanParticipants(stored.summary.participants);
        const idxKey = formatReverseTimestampKey(
          stored.summary.recordedAtMs,
          obj.key,
        );
        const liveHumans = humans.filter(
          (uid) => liveIndexMap[`${uid}:${idxKey}`] === true,
        );
        if (humans.length === 0 || liveHumans.length === 0) {
          candidates.push({
            req,
            kind: "orphan",
            replayId: obj.key,
            indexDeletes: [],
          });
        } else if (
          maxAgeMs !== undefined &&
          isFiniteNumber(stored.summary.recordedAtMs) &&
          nowMs - stored.summary.recordedAtMs >= maxAgeMs
        ) {
          candidates.push({
            req,
            kind: "expired",
            replayId: obj.key,
            indexDeletes: liveHumans.map((uid) => ({
              collection: USER_REPLAYS_COLLECTION,
              key: idxKey,
              userId: uid,
            })),
          });
        }
      }
      if (candidates.length >= maxDeletes) {
        if (i < objs.length - 1) {
          stoppedMidPage = true;
          stoppedAtCursor = prev;
          stoppedNextCursor =
            list.cursor && list.cursor !== prev ? list.cursor : undefined;
        }
        break;
      }
    }
    const next = list.cursor;
    if (stoppedMidPage) {
      cursor = stoppedNextCursor;
      break;
    }
    cursor = next && next !== prev ? next : undefined;
    if (!cursor) break;
  }

  let deletedOrphans = 0;
  let deletedExpired = 0;
  const userIndexDeletes: nkruntime.StorageDeleteRequest[] = [];
  if (candidates.length > 0) {
    const succeeded: PruneCandidate[] = [];
    try {
      for (let i = 0; i < candidates.length; i += MAX_STORAGE_BATCH) {
        nk.storageDelete(
          candidates.slice(i, i + MAX_STORAGE_BATCH).map((c) => c.req),
        );
      }
      succeeded.push(...candidates);
    } catch (error) {
      if (!isReplayVersionConflictError(error)) throw error;
      for (let i = 0; i < candidates.length; i++) {
        const cand = candidates[i]!;
        try {
          nk.storageDelete([cand.req]);
          succeeded.push(cand);
        } catch (innerErr) {
          if (!isReplayVersionConflictError(innerErr)) throw innerErr;
          opsReplayPruneCasSkips++;
        }
      }
    }
    for (let i = 0; i < succeeded.length; i++) {
      const cand = succeeded[i]!;
      if (cand.kind === "orphan") deletedOrphans++;
      else deletedExpired++;
      disposeReplayCheckpointsById(cand.replayId);
      for (let j = 0; j < cand.indexDeletes.length; j++) {
        userIndexDeletes.push(cand.indexDeletes[j]!);
      }
    }
    for (let i = 0; i < userIndexDeletes.length; i += MAX_STORAGE_BATCH) {
      try {
        nk.storageDelete(userIndexDeletes.slice(i, i + MAX_STORAGE_BATCH));
      } catch {
        /* User index cleanup is best-effort after replay removal. */
      }
    }
  }
  opsReplaysPrunedOrphans += deletedOrphans;
  opsReplaysPrunedExpired += deletedExpired;
  if (stoppedMidPage && deletedOrphans + deletedExpired > 0) {
    cursor = `r:${stoppedAtCursor ?? ""}`;
  }
  return {
    deletedOrphans,
    deletedExpired,
    deletedReplays: deletedOrphans + deletedExpired,
    scanned,
    ...(cursor ? { cursor } : {}),
  };
}

export function deleteMatchReplaysBatch(
  nk: nkruntime.Nakama,
  userId: string,
  replayIds: readonly string[],
): { deletedIds: string[]; missingIds: string[] } {
  if (
    !userId ||
    !Array.isArray(replayIds) ||
    replayIds.length === 0 ||
    replayIds.length > MAX_REPLAY_BATCH_DELETE
  ) {
    throw new Error("INVALID_REPLAY_IDS");
  }
  for (let i = 0; i < replayIds.length; i++) {
    if (!isIdentifier(replayIds[i], 160)) {
      throw new Error("INVALID_REPLAY_ID");
    }
  }
  const deletedIds: string[] = [];
  const missingIds: string[] = [];
  const seen = Object.create(null) as Record<string, boolean>;
  for (let i = 0; i < replayIds.length; i++) {
    const replayId = replayIds[i]!;
    if (seen[replayId]) continue;
    seen[replayId] = true;
    if (deleteMatchReplay(nk, userId, replayId).deleted) {
      deletedIds.push(replayId);
    } else {
      missingIds.push(replayId);
    }
  }
  return { deletedIds, missingIds };
}

type ReplayOptions = {
  limit?: number;
  cursor?: string;
  packId?: string;
  formatId?: string;
  outcome?: ReplayOutcome;
  sinceMs?: number;
  untilMs?: number;
};

export function classifyReplayOutcome(
  seats: ReadonlyArray<{ seatIndex: number; playerId: string }>,
  gameOver: ReplayRecord["gameOver"],
  userId: string,
): ReplayOutcome | null {
  if (!isPlainObject(gameOver) || !Array.isArray(gameOver.winningSeats)) {
    return null;
  }
  if (gameOver.winningSeats.length === 0) {
    return "draw";
  }
  let userSeated = false;
  let userWon = false;
  for (let i = 0; i < seats.length; i++) {
    const seat = seats[i]!;
    if (seat.playerId !== userId) continue;
    userSeated = true;
    if (gameOver.winningSeats.indexOf(seat.seatIndex) >= 0) {
      userWon = true;
    }
  }
  if (!userSeated) {
    return null;
  }
  return userWon ? "win" : "loss";
}

function classifySummaryOutcome(
  nk: nkruntime.Nakama,
  userId: string,
  sum: ReplaySummary,
): ReplayOutcome | null {
  if (
    !isPlainObject(sum.gameOver) ||
    !Array.isArray(sum.gameOver.winningSeats)
  ) {
    return null;
  }
  if (sum.isDraw === true || sum.gameOver.winningSeats.length === 0) {
    return "draw";
  }
  if (sum.isHotseat === true) {
    return null;
  }
  if (Array.isArray(sum.winningUsers)) {
    return sum.winningUsers.indexOf(userId) >= 0 ? "win" : "loss";
  }
  const full = getMatchReplay(nk, userId, sum.replayId);
  if (!full || !Array.isArray(full.seed?.seats)) {
    return null;
  }
  return classifyReplayOutcome(full.seed.seats, sum.gameOver, userId);
}

export function listUserReplays(
  nk: nkruntime.Nakama,
  userId: string,
  options?: ReplayOptions,
) {
  return listUserReplaysPage(nk, userId, options).replays;
}

export function listUserReplaysPage(
  nk: nkruntime.Nakama,
  userId: string,
  {
    limit = 50,
    cursor,
    packId,
    formatId,
    outcome,
    sinceMs,
    untilMs,
  }: ReplayOptions = {},
): { replays: ReplaySummary[]; cursor?: string } {
  if (
    outcome !== undefined &&
    outcome !== "win" &&
    outcome !== "loss" &&
    outcome !== "draw"
  ) {
    throw new Error("INVALID_OUTCOME");
  }
  if (sinceMs !== undefined && !isSafeNonNegativeInt(sinceMs)) {
    throw new Error("INVALID_SINCE_MS");
  }
  if (untilMs !== undefined && !isSafeNonNegativeInt(untilMs)) {
    throw new Error("INVALID_UNTIL_MS");
  }
  if (sinceMs !== undefined && untilMs !== undefined && sinceMs > untilMs) {
    throw new Error("INVALID_SINCE_MS");
  }
  const safeLimit = Math.max(1, Math.min(100, Math.floor(limit))) || 50;
  const hasFilter =
    packId !== undefined ||
    formatId !== undefined ||
    outcome !== undefined ||
    sinceMs !== undefined ||
    untilMs !== undefined;
  const out: ReplaySummary[] = [];
  let cur = cursor;
  let nextCursor: string | undefined;
  const maxScans = hasFilter ? 20 : 1;
  let reachedSinceCutoff = false;
  for (
    let scan = 0;
    scan < maxScans && out.length < safeLimit && !reachedSinceCutoff;
    scan++
  ) {
    const prevCur = cur;
    const batchSize = Math.min(100, safeLimit - out.length);
    const rows = nk.storageList(
      userId,
      USER_REPLAYS_COLLECTION,
      batchSize,
      cur,
    );
    const objs = rows.objects ?? [];
    for (let i = 0; i < objs.length; i++) {
      const r = objs[i];
      if (
        !isPlainObject(r?.value) ||
        typeof r.value.replayId !== "string" ||
        r.value.replayId.length === 0
      ) {
        continue;
      }
      const sum = r.value as ReplaySummary;
      const recordedAtMs = isFiniteNumber(sum.recordedAtMs)
        ? sum.recordedAtMs
        : 0;
      if (untilMs !== undefined && recordedAtMs > untilMs) continue;
      if (sinceMs !== undefined && recordedAtMs < sinceMs) {
        if (/^\d{13}__/.test(r.key)) {
          reachedSinceCutoff = true;
          break;
        }
        continue;
      }
      if (packId !== undefined && sum.packId !== packId) continue;
      if (formatId !== undefined && sum.formatId !== formatId) continue;
      if (
        outcome !== undefined &&
        classifySummaryOutcome(nk, userId, sum) !== outcome
      ) {
        continue;
      }
      out.push(sum);
    }
    const rawNext =
      !reachedSinceCutoff && rows.cursor && rows.cursor !== prevCur
        ? rows.cursor
        : undefined;
    nextCursor = rawNext;
    if (!rawNext || !hasFilter) break;
    cur = rawNext;
  }
  out.sort((a, b) => (b.recordedAtMs || 0) - (a.recordedAtMs || 0));
  return { replays: out, ...(nextCursor ? { cursor: nextCursor } : {}) };
}

export function getMatchReplay(
  nk: nkruntime.Nakama,
  userId: string,
  replayId: string,
): ReplayRecord | null {
  if (typeof replayId !== "string" || !replayId || !userId) return null;
  const rows = nk.storageRead([
    { collection: REPLAY_COLLECTION, key: replayId, userId: SYSTEM_USER_ID },
  ]);
  const stored = rows[0]?.value as
    { summary: ReplaySummary; replay: ReplayRecord } | undefined;
  if (!isPlainObject(stored) || !isPlainObject(stored.summary)) return null;
  const participants = stored.summary.participants;
  if (
    !Array.isArray(participants) ||
    !participants.length ||
    participants.indexOf(userId) < 0
  )
    return null;
  const replay = stored.replay;
  if (
    !isPlainObject(replay) ||
    !isPlainObject(replay.seed) ||
    !Array.isArray(replay.seed.seats) ||
    !Array.isArray(replay.actions)
  )
    return null;
  return replay;
}

export function redactReplayForClient(
  replay: ReplayRecord,
  viewer: SeatViewer = { kind: "spectator" },
  teams?: readonly TeamConfig[],
): ReplayRecord {
  return redactReplayRecord(replay, viewer, teams);
}

export function getRedactedMatchReplay(
  nk: nkruntime.Nakama,
  userId: string,
  replayId: string,
  requestedViewer?: SeatViewer,
) {
  const replay = getMatchReplay(nk, userId, replayId);
  if (!replay) return null;
  let viewer: SeatViewer;
  if (requestedViewer !== undefined) {
    if (requestedViewer.kind === "spectator") {
      viewer = { kind: "spectator" };
    } else if (
      requestedViewer.kind === "seat" &&
      isSafeNonNegativeInt(requestedViewer.seatIndex) &&
      replay.seed.seats.some(
        (s) =>
          s.seatIndex === requestedViewer.seatIndex && s.playerId === userId,
      )
    ) {
      viewer = { kind: "seat", seatIndex: requestedViewer.seatIndex };
    } else {
      throw new Error("INVALID_VIEWER_SEAT");
    }
  } else {
    const ownedSeats = replay.seed.seats.filter((s) => s.playerId === userId);
    viewer =
      ownedSeats.length === 1
        ? { kind: "seat", seatIndex: ownedSeats[0]!.seatIndex }
        : { kind: "spectator" };
  }
  let teams: readonly TeamConfig[] | undefined;
  try {
    const pack = loadPack(nk, replay.packId);
    teams = getFormatOrThrow(pack, replay.formatId).format.teams;
  } catch {
    /* Archived replays remain readable even if the pack was unmounted. */
  }
  return redactReplayForClient(replay, viewer, teams);
}

export type BuildMatchReplayFramesOptions = {
  startStep?: number;
  maxFrames?: number;
  maxBuildMs?: number;
  maxResponseBytes?: number;
  includeLegalActions?: boolean;
  compactTopology?: boolean;
  deltaEncode?: boolean;
};

export function buildMatchReplayFrames(
  nk: nkruntime.Nakama,
  userId: string,
  replayId: string,
  viewer: SeatViewer,
  options: BuildMatchReplayFramesOptions = {},
): {
  replayId: string;
  packId: string;
  formatId: string;
  seatCount: number;
  totalFrames: number;
  startStep: number;
  nextStartStep: number;
  truncated: boolean;
  topology?: BoardTopologySpec;
  frames: ReplayFrame[];
  deltaFrames?: ReplayFrameDelta[];
} {
  if (
    options.startStep !== undefined &&
    !isSafeNonNegativeInt(options.startStep)
  ) {
    throw new Error("INVALID_START_STEP");
  }
  if (
    options.maxFrames !== undefined &&
    (!isSafeNonNegativeInt(options.maxFrames) ||
      options.maxFrames < 1 ||
      options.maxFrames > MAX_REPLAY_FRAMES_PER_CHUNK)
  ) {
    throw new Error("INVALID_MAX_FRAMES");
  }
  if (
    options.maxBuildMs !== undefined &&
    (!isFiniteNumber(options.maxBuildMs) || options.maxBuildMs < 0)
  ) {
    throw new Error("INVALID_MAX_BUILD_MS");
  }
  if (
    options.maxResponseBytes !== undefined &&
    (!isSafeNonNegativeInt(options.maxResponseBytes) ||
      options.maxResponseBytes < 1024 ||
      options.maxResponseBytes > MAX_REPLAY_FRAME_RESPONSE_BYTES)
  ) {
    throw new Error("INVALID_MAX_RESPONSE_BYTES");
  }
  const replay = getMatchReplay(nk, userId, replayId);
  if (!replay) throw new Error("REPLAY_NOT_FOUND");
  if (
    !viewer ||
    (viewer.kind !== "spectator" &&
      (viewer.kind !== "seat" ||
        !isSafeNonNegativeInt(viewer.seatIndex) ||
        !replay.seed.seats.some((s) => s.seatIndex === viewer.seatIndex)))
  )
    throw new Error("INVALID_VIEWER_SEAT");
  const totalFrames = replay.actions.length + 1;
  const startStep = options.startStep ?? 0;
  if (startStep >= totalFrames) {
    return {
      replayId: replay.replayId,
      packId: replay.packId,
      formatId: replay.formatId,
      seatCount: replay.seed.seats.length,
      totalFrames,
      startStep,
      nextStartStep: startStep,
      truncated: false,
      frames: [],
    };
  }
  const pack = loadPack(nk, replay.packId, replay.packVersion);
  const { format, effectiveCatalog } = getFormatOrThrow(pack, replay.formatId);
  const cachedCheckpoint = getCachedCheckpoint(replay, startStep);
  const timeline = buildReplayTimelineChunk({
    replay,
    module: pack.module,
    format,
    catalog: effectiveCatalog,
    catalogAlreadyOverridden: true,
    viewer,
    redactForViewer: true,
    ...(options.startStep !== undefined
      ? { startStep: options.startStep }
      : {}),
    ...(cachedCheckpoint ? { checkpoint: cachedCheckpoint } : {}),
    maxFrames: options.maxFrames ?? MAX_REPLAY_FRAMES_PER_CHUNK,
    maxBuildMs: options.maxBuildMs ?? DEFAULT_REPLAY_BUILD_BUDGET_MS,
    includeLegalActions: options.includeLegalActions ?? false,
    omitFrameTopology: options.compactTopology ?? false,
    ...(options.deltaEncode !== undefined
      ? { deltaEncode: options.deltaEncode }
      : {}),
  });
  if (!timeline.ok) {
    const code = timeline.errors[0]?.code;
    if (
      code === "REPLAY_MISMATCH" ||
      code === "REPLAY_DIVERGENCE" ||
      code === "INVALID_REPLAY_PARAMS"
    ) {
      throw new Error(code);
    }
    throw new Error("REPLAY_BUILD_FAILED");
  }
  const chunk = timeline.value;
  storeCachedCheckpoint(replay, chunk.checkpoint);
  const capBytes =
    options.maxResponseBytes !== undefined &&
    isSafeNonNegativeInt(options.maxResponseBytes) &&
    options.maxResponseBytes >= 1024
      ? Math.min(options.maxResponseBytes, MAX_REPLAY_FRAME_RESPONSE_BYTES)
      : MAX_REPLAY_FRAME_RESPONSE_BYTES;
  let usedBytes = chunk.topology
    ? utf8ByteLength(JSON.stringify(chunk.topology))
    : 0;
  let frames = chunk.frames;
  let deltaFrames = chunk.deltaFrames;
  let truncated = chunk.truncated;
  let nextStartStep = chunk.nextStartStep;
  let truncatedInFrames = false;
  for (let i = 0; i < chunk.frames.length; i++) {
    const frameBytes = utf8ByteLength(JSON.stringify(chunk.frames[i]));
    if (i > 0 && usedBytes + frameBytes > capBytes) {
      frames = chunk.frames.slice(0, i);
      deltaFrames = undefined;
      truncated = true;
      truncatedInFrames = true;
      nextStartStep = chunk.startStep + i;
      break;
    }
    usedBytes += frameBytes;
  }
  if (!truncatedInFrames && deltaFrames) {
    for (let j = 0; j < deltaFrames.length; j++) {
      const deltaBytes = utf8ByteLength(JSON.stringify(deltaFrames[j]));
      if (usedBytes + deltaBytes > capBytes) {
        deltaFrames = deltaFrames.slice(0, j);
        truncated = true;
        nextStartStep = chunk.startStep + frames.length + j;
        break;
      }
      usedBytes += deltaBytes;
    }
  }
  return {
    replayId: replay.replayId,
    packId: replay.packId,
    formatId: replay.formatId,
    seatCount: replay.seed.seats.length,
    totalFrames: chunk.totalFrames,
    startStep: chunk.startStep,
    nextStartStep,
    truncated,
    ...(chunk.topology ? { topology: chunk.topology } : {}),
    frames,
    ...(deltaFrames ? { deltaFrames } : {}),
  };
}
