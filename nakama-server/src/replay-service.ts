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
export const DEFAULT_REPLAY_BUILD_BUDGET_MS = 4500;
const REPLAY_COLLECTION = "tcg_replays";
const USER_REPLAYS_COLLECTION = "tcg_user_replays";
const SYSTEM_USER_ID = "00000000-0000-0000-0000-000000000000";
const MAX_CHECKPOINT_CACHE = 16;

type CachedCheckpointEntry = {
  cacheKey: string;
  checkpoint: ReplayCheckpoint;
};

const checkpointCache: Record<string, CachedCheckpointEntry> =
  Object.create(null);
const checkpointOrder: string[] = [];

export function clearReplayCheckpointCacheForTests(): void {
  for (const k of Object.keys(checkpointCache)) {
    disposeReplayCheckpoint(checkpointCache[k]?.checkpoint);
    delete checkpointCache[k];
  }
  checkpointOrder.length = 0;
}

export function getReplayCheckpointCacheStats(): {
  count: number;
  max: number;
} {
  return { count: checkpointOrder.length, max: MAX_CHECKPOINT_CACHE };
}

function touchCheckpointOrder(cacheKey: string): void {
  const idx = checkpointOrder.indexOf(cacheKey);
  if (idx >= 0 && idx < checkpointOrder.length - 1) {
    checkpointOrder.splice(idx, 1);
    checkpointOrder.push(cacheKey);
  }
}

function replayCacheKey(replay: ReplayRecord): string {
  return `${replay.replayId}:${replay.packId}:${replay.packVersion}:${replay.recordedAtMs}:${replay.actions.length}`;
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
): ReplayCheckpoint | undefined {
  if (startStep <= 0) return undefined;
  const cacheKey = replayCacheKey(replay);
  const entry = checkpointCache[cacheKey];
  if (!entry || entry.checkpoint.completedActions > startStep) {
    return undefined;
  }
  touchCheckpointOrder(cacheKey);
  return entry.checkpoint;
}

function storeCachedCheckpoint(
  replay: ReplayRecord,
  checkpoint: ReplayCheckpoint | undefined,
): void {
  if (!checkpoint) return;
  const cacheKey = replayCacheKey(replay);
  const prev = checkpointCache[cacheKey];
  if (!prev) {
    checkpointOrder.push(cacheKey);
    if (checkpointOrder.length > MAX_CHECKPOINT_CACHE) {
      const oldest = checkpointOrder.shift()!;
      disposeReplayCheckpoint(checkpointCache[oldest]?.checkpoint);
      delete checkpointCache[oldest];
    }
  } else {
    if (prev.checkpoint !== checkpoint) {
      disposeReplayCheckpoint(prev.checkpoint);
    }
    touchCheckpointOrder(cacheKey);
  }
  checkpointCache[cacheKey] = { cacheKey, checkpoint };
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
  if (typeof replay.replayId !== "string" || !replay.replayId.trim())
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
  )
    throw new Error("REPLAY_TOO_LARGE");
  const revTs = ("0000000000000" + (max - safeRecordedAtMs)).slice(-13);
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
      key: `${revTs}__${replay.replayId}`,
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

function detachParticipantFromReplay(
  nk: nkruntime.Nakama,
  userId: string,
  replayId: string,
): void {
  const rows = nk.storageRead([
    { collection: REPLAY_COLLECTION, key: replayId, userId: SYSTEM_USER_ID },
  ]);
  const obj = rows[0];
  const stored = obj?.value as
    { summary?: ReplaySummary; replay?: ReplayRecord } | undefined;
  if (!obj || !isPlainObject(stored) || !isPlainObject(stored.summary)) return;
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
  nk.storageDelete(
    overflow.map((o) => ({
      collection: USER_REPLAYS_COLLECTION,
      key: o.key,
      userId,
    })),
  );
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
  const max = 9999999999999;
  const safeRecordedAtMs = isFiniteNumber(stored.summary.recordedAtMs)
    ? Math.min(max, Math.max(0, Math.floor(stored.summary.recordedAtMs)))
    : 0;
  const revTs = ("0000000000000" + (max - safeRecordedAtMs)).slice(-13);
  const directKey = `${revTs}__${replayId}`;
  const deletes: nkruntime.StorageDeleteRequest[] = [
    { collection: USER_REPLAYS_COLLECTION, key: directKey, userId },
  ];
  let cursor: string | undefined;
  for (let page = 0; page < 10; page++) {
    const prev = cursor;
    const list = nk.storageList(userId, USER_REPLAYS_COLLECTION, 100, cursor);
    for (const r of list.objects ?? []) {
      const sumId = isPlainObject(r?.value)
        ? (r.value as { replayId?: unknown }).replayId
        : undefined;
      if (sumId === replayId && r.key !== directKey) {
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
  nk.storageDelete(deletes);
  detachParticipantFromReplay(nk, userId, replayId);
  disposeReplayCheckpointsById(replayId);
  return { deleted: true };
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
  let truncated = chunk.truncated;
  let nextStartStep = chunk.nextStartStep;
  for (let i = 0; i < chunk.frames.length; i++) {
    const frameBytes = utf8ByteLength(JSON.stringify(chunk.frames[i]));
    if (i > 0 && usedBytes + frameBytes > capBytes) {
      frames = chunk.frames.slice(0, i);
      truncated = true;
      nextStartStep = chunk.startStep + i;
      break;
    }
    usedBytes += frameBytes;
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
  };
}
