import {
  buildReplayTimeline,
  clone,
  utf8ByteLength,
  type ReplayFrame,
  type ReplayRecord,
  type SeatViewer,
} from "@tcg/platform-kernel";
import { getFormatOrThrow, loadPack } from "./pack-registry.js";

export const MAX_REPLAY_BYTES = 1024 * 1024;
export const MAX_REPLAY_ACTIONS = 2048;
const REPLAY_COLLECTION = "tcg_replays";
const SYSTEM_USER_ID = "00000000-0000-0000-0000-000000000000";

export type ReplaySummary = {
  replayId: string;
  packId: string;
  packVersion: string;
  formatId: string;
  recordedAtMs: number;
  actionCount: number;
  participants: string[];
  gameOver: ReplayRecord["gameOver"];
};

export function saveMatchReplay(
  nk: nkruntime.Nakama,
  replay: ReplayRecord,
  participantUserIds: string[],
): ReplaySummary {
  const summary: ReplaySummary = {
    replayId: replay.replayId,
    packId: replay.packId,
    packVersion: replay.packVersion,
    formatId: replay.formatId,
    recordedAtMs: replay.recordedAtMs,
    actionCount: replay.actions.length,
    participants: participantUserIds.slice(),
    gameOver: replay.gameOver,
  };

  if (
    summary.actionCount > MAX_REPLAY_ACTIONS ||
    utf8ByteLength(JSON.stringify({ summary, replay })) > MAX_REPLAY_BYTES
  )
    throw new Error("REPLAY_TOO_LARGE");
  const max = 9999999999999;
  const revTs = (
    "0000000000000" +
    (max - Math.min(max, Math.max(0, Math.floor(replay.recordedAtMs))))
  ).slice(-13);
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
  const uniqueUsers = Array.from(new Set(participantUserIds));
  for (const uid of uniqueUsers) {
    if (!uid || uid.indexOf("hotseat-seat-") === 0 || uid.indexOf("bot-") === 0)
      continue;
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
    out.push(r.value as ReplaySummary);
  }
  out.sort((a, b) => b.recordedAtMs - a.recordedAtMs);
  return { replays: out, ...(rows.cursor ? { cursor: rows.cursor } : {}) };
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
  const participants = stored?.summary?.participants;
  if (
    !Array.isArray(participants) ||
    !participants.length ||
    participants.indexOf(userId) < 0
  )
    return null;
  return stored?.replay ?? null;
}

export function redactReplayForClient(replay: ReplayRecord): ReplayRecord {
  const copy = clone(replay);
  copy.seed.randomSeed = "[REDACTED]";
  return copy;
}

export function getRedactedMatchReplay(
  nk: nkruntime.Nakama,
  userId: string,
  replayId: string,
) {
  const replay = getMatchReplay(nk, userId, replayId);
  return replay ? redactReplayForClient(replay) : null;
}

export function buildMatchReplayFrames(
  nk: nkruntime.Nakama,
  userId: string,
  replayId: string,
  viewer: SeatViewer,
): {
  replayId: string;
  packId: string;
  formatId: string;
  seatCount: number;
  frames: ReplayFrame[];
} {
  const replay = getMatchReplay(nk, userId, replayId);
  if (!replay) throw new Error("REPLAY_NOT_FOUND");
  if (
    viewer.kind === "seat" &&
    (!Number.isInteger(viewer.seatIndex) ||
      viewer.seatIndex < 0 ||
      viewer.seatIndex >= replay.seed.seats.length)
  )
    throw new Error("INVALID_VIEWER_SEAT");
  const pack = loadPack(nk, replay.packId, replay.packVersion);
  const { format, effectiveCatalog } = getFormatOrThrow(pack, replay.formatId);
  const timeline = buildReplayTimeline({
    replay,
    module: pack.module,
    format,
    catalog: effectiveCatalog,
    viewer,
    redactForViewer: true,
  });
  if (!timeline.ok) {
    throw new Error(
      `REPLAY_BUILD_FAILED:${timeline.errors.map((e) => e.message).join(";")}`,
    );
  }
  return {
    replayId: replay.replayId,
    packId: replay.packId,
    formatId: replay.formatId,
    seatCount: replay.seed.seats.length,
    frames: timeline.value,
  };
}
