import {
  buildReplayTimeline,
  type ReplayFrame,
  type ReplayRecord,
  type SeatViewer,
} from "@tcg/platform-kernel";
import { getFormatOrThrow, loadPack } from "./pack-registry.js";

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
    if (!uid || uid.indexOf("bot-") === 0) continue;
    writes.push({
      collection: "tcg_user_replays",
      key: replay.replayId,
      userId: uid,
      value: summary,
      permissionRead: 1,
      permissionWrite: 0,
    });
  }
  nk.storageWrite(writes);
  return summary;
}

export function listUserReplays(
  nk: nkruntime.Nakama,
  userId: string,
): ReplaySummary[] {
  const rows = nk.storageList(userId, "tcg_user_replays", 50);
  const out: ReplaySummary[] = [];
  for (const r of rows.objects ?? []) {
    out.push(r.value as ReplaySummary);
  }
  out.sort((a, b) => b.recordedAtMs - a.recordedAtMs);
  return out;
}

export function getMatchReplay(
  nk: nkruntime.Nakama,
  userId: string,
  replayId: string,
): ReplayRecord | null {
  const rows = nk.storageRead([
    { collection: REPLAY_COLLECTION, key: replayId, userId: SYSTEM_USER_ID },
  ]);
  const stored = rows[0]?.value as
    { summary: ReplaySummary; replay: ReplayRecord } | undefined;
  if (!stored) return null;
  if (
    stored.summary.participants.length > 0 &&
    stored.summary.participants.indexOf(userId) < 0
  ) {
    return null;
  }
  return stored.replay;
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
  const pack = loadPack(nk, replay.packId);
  const { format, effectiveCatalog } = getFormatOrThrow(pack, replay.formatId);
  const timeline = buildReplayTimeline({
    replay,
    module: pack.module,
    format,
    catalog: effectiveCatalog,
    viewer,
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
