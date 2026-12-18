import {
  buildReplayTimelineChunk,
  disposeReplayCheckpoint,
  isPlainObject,
  isSafeNonNegativeInt,
  redactReplayRecord,
  utf8ByteLength,
  type BoardTopologySpec,
  type ReplayCheckpoint,
  type ReplayFrame,
  type ReplayRecord,
  type SeatViewer,
} from "@tcg/platform-kernel";
import { isFiniteNumber } from "./log-utils.js";
import { getFormatOrThrow, loadPack } from "./pack-registry.js";

export const MAX_REPLAY_BYTES = 1024 * 1024;
export const MAX_REPLAY_ACTIONS = 2048;
export const MAX_REPLAY_FRAMES_PER_CHUNK = 200;
export const DEFAULT_REPLAY_BUILD_BUDGET_MS = 4500;
const REPLAY_COLLECTION = "tcg_replays";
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
    writes.push({
      collection: "tcg_user_replays",
      key: `${revTs}__${replay.replayId}`,
      userId: uid,
      value: summary,
      permissionRead: 1,
      permissionWrite: 0,
    });
  }
  nk.storageWrite(writes);
  return summary;
}

type ReplayOptions = { limit?: number; cursor?: string };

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
  { limit = 50, cursor }: ReplayOptions = {},
): { replays: ReplaySummary[]; cursor?: string } {
  const rows = nk.storageList(
    userId,
    "tcg_user_replays",
    Math.max(1, Math.min(100, Math.floor(limit))) || 50,
    cursor,
  );
  const out: ReplaySummary[] = [];
  for (const r of rows.objects ?? []) {
    if (
      isPlainObject(r?.value) &&
      typeof r.value.replayId === "string" &&
      r.value.replayId.length > 0
    ) {
      out.push(r.value as ReplaySummary);
    }
  }
  out.sort((a, b) => (b.recordedAtMs || 0) - (a.recordedAtMs || 0));
  const nextCursor =
    rows.cursor && rows.cursor !== cursor ? rows.cursor : undefined;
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
): ReplayRecord {
  return redactReplayRecord(replay, viewer);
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
  return redactReplayForClient(replay, viewer);
}

export type BuildMatchReplayFramesOptions = {
  startStep?: number;
  maxFrames?: number;
  maxBuildMs?: number;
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
  return {
    replayId: replay.replayId,
    packId: replay.packId,
    formatId: replay.formatId,
    seatCount: replay.seed.seats.length,
    totalFrames: chunk.totalFrames,
    startStep: chunk.startStep,
    nextStartStep: chunk.nextStartStep,
    truncated: chunk.truncated,
    ...(chunk.topology ? { topology: chunk.topology } : {}),
    frames: chunk.frames,
  };
}
