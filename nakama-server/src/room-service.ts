import {
  isSafeNonNegativeInt,
  type DeckSubmission,
  type GameOverSummary,
} from "@tcg/platform-kernel";
import { resolveDeckSelection } from "./deck-service.js";
import { isSafeInt, logStructured } from "./log-utils.js";
import { getFormatOrThrow, loadPack } from "./pack-registry.js";

const SYSTEM_USER_ID = "00000000-0000-0000-0000-000000000000";
const ROOM_COLLECTION = "tcg_rooms";
const SERIES_COLLECTION = "tcg_team_series";

export type RoomMode = "multiplayer" | "hotseat" | "bot";

export type RoomSeatSlot = {
  seatIndex: number;
  teamId?: string;
  userId: string | null;
  displayName: string;
  isBot: boolean;
  ready: boolean;
  deck: DeckSubmission | null;
};

export type PrivateRoomRecord = {
  roomCode: string;
  packId: string;
  formatId: string;
  allowSpectators?: boolean;
  launchState?: "idle" | "launching" | "launched";
  launchingAtMs?: number;
  roomMode: RoomMode;
  hostUserId: string;
  seats: RoomSeatSlot[];
  matchId: string | null;
  seriesCode?: string;
  boardIndex?: number;
  createdAtMs: number;
  updatedAtMs?: number;
};

export type TeamSeriesBoard = {
  boardIndex: number;
  teamAUserId: string | null;
  teamBUserId: string | null;
  teamADeck: DeckSubmission | null;
  teamBDeck: DeckSubmission | null;
  matchId: string | null;
  winnerTeam: "A" | "B" | "draw" | null;
  finishedReason?: string;
};

export type TeamSeriesRecord = {
  seriesCode: string;
  packId: string;
  formatId: string;
  hostUserId: string;
  boardCount: number; // 2 for 2on2, 3 for 3on3
  boards: TeamSeriesBoard[];
  allowSpectators?: boolean;
  status: "launching" | "recruiting" | "running" | "finished";
  launchingAtMs?: number;
  scoreA: number;
  scoreB: number;
  winnerTeam: "A" | "B" | "draw" | null;
  createdAtMs: number;
  updatedAtMs?: number;
};

function generateRoomCode(nk: nkruntime.Nakama): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const hex = nk.sha256Hash(nk.uuidv4() + ":" + Date.now());
  let code = "";
  for (let i = 0; i < 6; i++) {
    const byteVal = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    code += alphabet.charAt(byteVal % alphabet.length);
  }
  return code;
}

export const MAX_CAS_RETRIES = 6;
const SERIES_CAS_RETRIES = 8;
export const STALE_LAUNCH_TTL_MS = 15_000;
export const DEFAULT_FINISHED_ROOM_TTL_MS = 24 * 3600_000;
export const DEFAULT_ABANDONED_ROOM_TTL_MS = 6 * 3600_000;
export const MAX_OPS_PRUNE_DELETES = 100;

let casRetryCount = 0;
let casExhaustions = 0;
let staleLaunchRecoveries = 0;
let seriesRestartRecoveries = 0;
let opsRoomsPruned = 0;
let opsSeriesPruned = 0;
let opsRoomPruneCalls = 0;
let opsRoomPruneCasSkips = 0;

export function getRoomServiceMetrics(): {
  casRetries: number;
  casExhaustions: number;
  staleLaunchRecoveries: number;
  seriesRestartRecoveries: number;
  opsRoomsPruned: number;
  opsSeriesPruned: number;
  opsRoomPruneCalls: number;
  opsRoomPruneCasSkips: number;
} {
  return {
    casRetries: casRetryCount,
    casExhaustions,
    staleLaunchRecoveries,
    seriesRestartRecoveries,
    opsRoomsPruned,
    opsSeriesPruned,
    opsRoomPruneCalls,
    opsRoomPruneCasSkips,
  };
}

export function resetRoomServiceMetricsForTests(): void {
  casRetryCount = 0;
  casExhaustions = 0;
  staleLaunchRecoveries = 0;
  seriesRestartRecoveries = 0;
  opsRoomsPruned = 0;
  opsSeriesPruned = 0;
  opsRoomPruneCalls = 0;
  opsRoomPruneCasSkips = 0;
}

function isVersionConflictError(err: unknown) {
  return /version check failed|VERSION_CONFLICT/i.test(String(err));
}

function isLaunchStale(
  record: { launchingAtMs?: number; createdAtMs: number },
  nowMs = Date.now(),
): boolean {
  const startedAt =
    typeof record.launchingAtMs === "number"
      ? record.launchingAtMs
      : record.createdAtMs;
  return nowMs - startedAt >= STALE_LAUNCH_TTL_MS;
}

type MatchProbe = {
  alive: boolean;
  gameOver: GameOverSummary | null;
};

function inspectMatchState(nk: nkruntime.Nakama, matchId: string): MatchProbe {
  if (typeof nk.matchSignal !== "function") {
    return { alive: true, gameOver: null };
  }
  let signal: string;
  try {
    signal = nk.matchSignal(matchId, "");
  } catch {
    return { alive: false, gameOver: null };
  }
  if (!signal) return { alive: true, gameOver: null };
  try {
    const parsed = JSON.parse(signal) as { gameOver?: unknown } | null;
    if (parsed && typeof parsed === "object" && parsed.gameOver !== undefined) {
      if (parsed.gameOver === null) return { alive: true, gameOver: null };
      const go = parsed.gameOver as GameOverSummary;
      if (
        go &&
        typeof go === "object" &&
        Array.isArray(go.winningSeats) &&
        Array.isArray(go.losingSeats)
      ) {
        return { alive: false, gameOver: go };
      }
      return { alive: false, gameOver: null };
    }
  } catch {
    /* Ignore malformed signals. */
  }
  return { alive: true, gameOver: null };
}

function isMatchAlive(nk: nkruntime.Nakama, matchId: string): boolean {
  return inspectMatchState(nk, matchId).alive;
}

// Retry only storage transitions. Match creation must never run inside this callback.
function retryCas<T>(
  attempt: () => T,
  limit = MAX_CAS_RETRIES,
  logger?: nkruntime.Logger,
  opName?: string,
): T {
  let warnedContention = false;
  for (let i = 1; ; i++) {
    try {
      return attempt();
    } catch (error) {
      if (i >= limit) {
        if (isVersionConflictError(error)) {
          casExhaustions++;
          logStructured(logger, "error", "cas_exhausted", {
            op: opName ?? "room_cas",
            attempts: i,
            limit,
          });
        }
        throw error;
      }
      if (!isVersionConflictError(error)) throw error;
      casRetryCount++;
      if (!warnedContention && i >= Math.ceil(limit / 2)) {
        warnedContention = true;
        logStructured(logger, "warn", "cas_contention", {
          op: opName ?? "room_cas",
          attempt: i,
          limit,
        });
      }
    }
  }
}

function readEntry<T>(nk: nkruntime.Nakama, collection: string, code: string) {
  const row = nk.storageRead([
    { collection, key: code.toUpperCase(), userId: SYSTEM_USER_ID },
  ])[0];
  return row ? { value: row.value as T, version: row.version } : null;
}

function readRoomEntry(nk: nkruntime.Nakama, code: string) {
  return readEntry<PrivateRoomRecord>(nk, ROOM_COLLECTION, code);
}

function readSeriesEntry(nk: nkruntime.Nakama, code: string) {
  return readEntry<TeamSeriesRecord>(nk, SERIES_COLLECTION, code);
}

function writeEntry(
  nk: nkruntime.Nakama,
  collection: string,
  key: string,
  value: PrivateRoomRecord | TeamSeriesRecord,
  version: string,
) {
  return nk.storageWrite([
    {
      collection,
      key,
      value,
      version,
      userId: SYSTEM_USER_ID,
      permissionRead: 0,
      permissionWrite: 0,
    },
  ])[0]!.version;
}

function writeRoom(
  nk: nkruntime.Nakama,
  room: PrivateRoomRecord,
  version: string,
) {
  room.updatedAtMs = Date.now();
  return writeEntry(nk, ROOM_COLLECTION, room.roomCode, room, version);
}

function writeSeries(
  nk: nkruntime.Nakama,
  series: TeamSeriesRecord,
  version: string,
) {
  series.updatedAtMs = Date.now();
  return writeEntry(nk, SERIES_COLLECTION, series.seriesCode, series, version);
}

function resolveSeatDeck(
  nk: nkruntime.Nakama,
  userId: string,
  packId: string,
  formatId: string,
  existingDeck: DeckSubmission | null,
  input: { presetId?: string; deckId?: string; deck?: DeckSubmission },
): DeckSubmission {
  const hasSelection =
    input.deck !== undefined ||
    input.deckId !== undefined ||
    input.presetId !== undefined;
  if (existingDeck !== null && !hasSelection) {
    const pack = loadPack(nk, packId);
    const { format, effectiveCatalog } = getFormatOrThrow(pack, formatId);
    const valid = pack.module.validateDeck(
      existingDeck,
      format,
      effectiveCatalog,
    );
    if (!valid.ok) {
      throw new Error(
        `INVALID_DECK:${valid.errors.map((e) => e.code + ":" + e.message).join(";")}`,
      );
    }
    return existingDeck;
  }
  return resolveDeckSelection(nk, userId, packId, formatId, input);
}

function ready(room: PrivateRoomRecord) {
  return room.seats.every(
    (s) => s.userId !== null && s.ready && s.deck !== null,
  );
}

function finishLaunch(
  nk: nkruntime.Nakama,
  room: PrivateRoomRecord,
  version: string,
) {
  let matchId: string;
  try {
    matchId = launchMatchFromRoom(nk, room);
  } catch (error) {
    room.launchState = "idle";
    delete room.launchingAtMs;
    try {
      writeRoom(nk, room, version);
    } catch {
      /* Preserve the original launch failure. */
    }
    throw error;
  }
  try {
    return retryCas(() => {
      const entry = readRoomEntry(nk, room.roomCode);
      if (
        !entry ||
        entry.value.launchState !== "launching" ||
        entry.value.matchId !== room.matchId
      )
        throw new Error("ROOM_LAUNCH_CHANGED");
      entry.value.matchId = matchId;
      entry.value.launchState = "launched";
      delete entry.value.launchingAtMs;
      writeRoom(nk, entry.value, entry.version);
      return entry.value;
    });
  } catch (error) {
    if (typeof nk.matchSignal === "function") {
      try {
        nk.matchSignal(matchId, "abort_unjoined");
      } catch {
        /* Best-effort orphan cleanup; preserve original CAS error. */
      }
    }
    if (!(error instanceof Error && error.message === "ROOM_LAUNCH_CHANGED")) {
      try {
        const entry = readRoomEntry(nk, room.roomCode);
        if (
          entry &&
          entry.value.launchState === "launching" &&
          entry.value.matchId === room.matchId
        ) {
          entry.value.launchState = "idle";
          delete entry.value.launchingAtMs;
          writeRoom(nk, entry.value, entry.version);
        }
      } catch {
        /* Preserve original error. */
      }
    }
    throw error;
  }
}

export function createPrivateRoom(
  nk: nkruntime.Nakama,
  userId: string,
  displayName: string,
  input: {
    allowSpectators?: boolean;
    packId: string;
    formatId: string;
    roomMode?: RoomMode;
    seatCount?: number;
    presetId?: string;
    deckId?: string;
    deck?: DeckSubmission;
    botPresetId?: string;
  },
): PrivateRoomRecord {
  const pack = loadPack(nk, input.packId);
  const { format, effectiveCatalog } = getFormatOrThrow(pack, input.formatId);
  if (format.roomKind === "team_series") throw new Error("INVALID_FORMAT_KIND");
  const mode = input.roomMode === undefined ? "multiplayer" : input.roomMode;
  if (mode !== "multiplayer" && mode !== "hotseat" && mode !== "bot")
    throw new Error("INVALID_ROOM_MODE");
  if (input.seatCount !== undefined && !isSafeInt(input.seatCount))
    throw new Error("INVALID_SEAT_COUNT");
  const requestedSeats = input.seatCount ?? format.seatCount;
  const seatCount = Math.max(
    format.minSeats ?? format.seatCount,
    Math.min(format.seatCount, requestedSeats),
  );

  const hostDeck = resolveDeckSelection(
    nk,
    userId,
    input.packId,
    input.formatId,
    input,
  );
  const presets = pack.manifest.presets.filter(
    (p) => !p.formatIds?.length || p.formatIds.indexOf(input.formatId) >= 0,
  );
  const candidate = (presets[1] ?? presets[0])?.deck;
  const fallbackDeck =
    candidate &&
    pack.module.validateDeck(candidate, format, effectiveCatalog).ok
      ? candidate
      : hostDeck;
  const botDeck =
    mode === "bot"
      ? input.botPresetId
        ? resolveDeckSelection(nk, userId, input.packId, input.formatId, {
            presetId: input.botPresetId,
          })
        : fallbackDeck
      : null;
  const seats: RoomSeatSlot[] = [];
  for (let i = 0; i < seatCount; i++) {
    const team = format.teams?.find((t) => t.seats.indexOf(i) >= 0);
    if (i === 0) {
      seats.push({
        seatIndex: 0,
        ...(team ? { teamId: team.teamId } : {}),
        userId,
        displayName: displayName || "Player 1",
        isBot: false,
        ready: true,
        deck: hostDeck,
      });
    } else if (mode === "hotseat") {
      seats.push({
        seatIndex: i,
        ...(team ? { teamId: team.teamId } : {}),
        userId: `hotseat-seat-${i}`,
        displayName: `Seat ${i + 1} (Hotseat)`,
        isBot: false,
        ready: true,
        deck: i % 2 === 1 ? fallbackDeck : hostDeck,
      });
    } else if (mode === "bot") {
      seats.push({
        seatIndex: i,
        ...(team ? { teamId: team.teamId } : {}),
        userId: `bot-seat-${i}`,
        displayName: `Practice Bot ${i}`,
        isBot: true,
        ready: true,
        deck: botDeck,
      });
    } else {
      seats.push({
        seatIndex: i,
        ...(team ? { teamId: team.teamId } : {}),
        userId: null,
        displayName: `Open Seat ${i + 1}`,
        isBot: false,
        ready: false,
        deck: null,
      });
    }
  }

  const room: PrivateRoomRecord = {
    roomCode: "",
    allowSpectators: input.allowSpectators === true,
    launchState: mode === "multiplayer" ? "idle" : "launching",
    packId: input.packId,
    formatId: input.formatId,
    roomMode: mode,
    hostUserId: userId,
    seats,
    matchId: null,
    createdAtMs: Date.now(),
  };

  const version = retryCas(() => {
    room.roomCode = generateRoomCode(nk);
    return writeRoom(nk, room, "*");
  }, 5);
  return room.launchState === "launching"
    ? finishLaunch(nk, room, version)
    : room;
}

export function joinPrivateRoom(
  nk: nkruntime.Nakama,
  userId: string,
  displayName: string,
  input: {
    roomCode: string;
    seatIndex?: number;
    presetId?: string;
    deckId?: string;
    deck?: DeckSubmission;
  },
): PrivateRoomRecord {
  let cachedJoinDeckKey: string | null = null;
  let cachedJoinDeck: DeckSubmission | null = null;
  const resolveJoinDeckOnce = (
    packId: string,
    formatId: string,
    existingDeck: DeckSubmission | null,
  ): DeckSubmission => {
    const key = `${packId}\0${formatId}\0${existingDeck ? "existing" : "new"}`;
    if (cachedJoinDeck !== null && cachedJoinDeckKey === key) {
      return cachedJoinDeck;
    }
    const resolved = resolveSeatDeck(
      nk,
      userId,
      packId,
      formatId,
      existingDeck,
      input,
    );
    cachedJoinDeckKey = key;
    cachedJoinDeck = resolved;
    return resolved;
  };
  const preEntry = readRoomEntry(nk, input.roomCode);
  if (preEntry) {
    const preRoom = preEntry.value;
    const preStale =
      preRoom.matchId === null &&
      preRoom.launchState === "launching" &&
      isRoomMember(preRoom, userId) &&
      isLaunchStale(preRoom, Date.now());
    const preCanValidate =
      (preRoom.matchId === null && preRoom.launchState !== "launching") ||
      preStale;
    if (
      preCanValidate &&
      (input.seatIndex === undefined || isSafeInt(input.seatIndex))
    ) {
      const preExisting = preRoom.seats.find((s) => s.userId === userId);
      if (preExisting) {
        if (
          input.seatIndex === undefined ||
          preExisting.seatIndex === input.seatIndex
        ) {
          resolveJoinDeckOnce(
            preRoom.packId,
            preRoom.formatId,
            preExisting.deck,
          );
        }
      } else {
        const preSlot =
          input.seatIndex !== undefined
            ? preRoom.seats.find((s) => s.seatIndex === input.seatIndex)
            : preRoom.seats.find((s) => s.userId === null);
        if (preSlot && preSlot.userId === null) {
          resolveJoinDeckOnce(preRoom.packId, preRoom.formatId, null);
        }
      }
    }
  }
  const result = retryCas(
    () => {
      const entry = readRoomEntry(nk, input.roomCode);
      if (!entry) throw new Error("ROOM_NOT_FOUND");
      const room = entry.value;
      const nowMs = Date.now();
      let recoveredStaleLaunch = false;
      if (
        room.matchId === null &&
        room.launchState === "launching" &&
        isRoomMember(room, userId) &&
        isLaunchStale(room, nowMs)
      ) {
        room.launchState = "idle";
        delete room.launchingAtMs;
        recoveredStaleLaunch = true;
      }
      if (room.matchId !== null || room.launchState === "launching") {
        if (!isRoomMember(room, userId))
          throw new Error("ROOM_ALREADY_STARTED");
        return { room, recoveredStaleLaunch };
      }
      if (input.seatIndex !== undefined && !isSafeInt(input.seatIndex))
        throw new Error("SEAT_UNAVAILABLE");
      const existing = room.seats.find((s) => s.userId === userId);
      const deck = resolveJoinDeckOnce(
        room.packId,
        room.formatId,
        existing?.deck ?? null,
      );
      if (existing) {
        if (
          input.seatIndex !== undefined &&
          existing.seatIndex !== input.seatIndex
        )
          throw new Error("ALREADY_SEATED");
        existing.deck = deck;
        existing.ready = true;
        existing.displayName = displayName || existing.displayName;
      } else {
        const slot =
          input.seatIndex !== undefined
            ? room.seats.find((s) => s.seatIndex === input.seatIndex)
            : room.seats.find((s) => s.userId === null);
        if (!slot || slot.userId !== null) throw new Error("SEAT_UNAVAILABLE");
        slot.userId = userId;
        slot.displayName = displayName || `Player ${slot.seatIndex + 1}`;
        slot.deck = deck;
        slot.ready = true;
      }

      if (ready(room)) {
        room.launchState = "launching";
        room.launchingAtMs = nowMs;
      }
      const version = writeRoom(nk, room, entry.version);
      return { room, version, recoveredStaleLaunch };
    },
    MAX_CAS_RETRIES,
    undefined,
    "room_join",
  );
  if (result.recoveredStaleLaunch) staleLaunchRecoveries++;
  return result.version && result.room.launchState === "launching"
    ? finishLaunch(nk, result.room, result.version)
    : result.room;
}

export function getPrivateRoom(
  nk: nkruntime.Nakama,
  roomCode: string,
): PrivateRoomRecord {
  const room = readRoomEntry(nk, roomCode)?.value;
  if (!room) throw new Error("ROOM_NOT_FOUND");
  return room;
}

export function rematchPrivateRoom(
  nk: nkruntime.Nakama,
  userId: string,
  roomCode: string,
): PrivateRoomRecord {
  let previous: string | null | undefined;
  const { room, version, recoveredStaleLaunch } = retryCas(() => {
    const entry = readRoomEntry(nk, roomCode);
    if (!entry) throw new Error("ROOM_NOT_FOUND");
    const room = entry.value;
    if (!isRoomMember(room, userId)) throw new Error("NOT_ROOM_MEMBER");
    if (!ready(room)) throw new Error("ROOM_NOT_READY");
    const nowMs = Date.now();
    const staleLaunch =
      room.launchState === "launching" && isLaunchStale(room, nowMs);
    if (
      (room.launchState === "launching" && !staleLaunch) ||
      (previous !== undefined && previous !== room.matchId)
    )
      throw new Error("REMATCH_IN_PROGRESS");
    previous = room.matchId;
    if (room.matchId && typeof nk.matchSignal === "function") {
      let signal: string | undefined;
      try {
        signal = nk.matchSignal(room.matchId, "");
      } catch {
        /* Gone matches cannot respond. */
      }
      if (signal) {
        let state: { revision?: unknown; gameOver?: unknown } | null = null;
        try {
          state = JSON.parse(signal) as {
            revision?: unknown;
            gameOver?: unknown;
          } | null;
        } catch {
          /* Ignore malformed signal payloads from terminated/non-JSON matches. */
        }
        if (
          state &&
          typeof state === "object" &&
          typeof state.revision === "number" &&
          state.revision >= 0 &&
          state.gameOver === null
        )
          throw new Error("MATCH_STILL_ACTIVE");
      }
    }
    const pack = loadPack(nk, room.packId);
    const { format, effectiveCatalog } = getFormatOrThrow(pack, room.formatId);
    for (const seat of room.seats) {
      if (!pack.module.validateDeck(seat.deck!, format, effectiveCatalog).ok)
        throw new Error("INVALID_DECK");
    }
    room.launchState = "launching";
    room.launchingAtMs = nowMs;
    return {
      room,
      version: writeRoom(nk, room, entry.version),
      recoveredStaleLaunch: staleLaunch,
    };
  });
  if (recoveredStaleLaunch) staleLaunchRecoveries++;
  return finishLaunch(nk, room, version);
}

export function launchMatchFromRoom(
  nk: nkruntime.Nakama,
  room: PrivateRoomRecord,
  authorizedSpectatorUserIds?: string[],
): string {
  const entropy = nk.sha256Hash(
    `${nk.uuidv4()}:${nk.uuidv4()}:${room.roomCode}:${Date.now()}`,
  );
  return nk.matchCreate("tcg_authoritative_match", {
    packId: room.packId,
    formatId: room.formatId,
    roomCode: room.roomCode,
    roomMode: room.roomMode,
    hostUserId: room.hostUserId,
    randomSeed: entropy,
    allowSpectators: room.allowSpectators === true,
    ...(authorizedSpectatorUserIds ? { authorizedSpectatorUserIds } : {}),
    seriesCode: room.seriesCode ?? "",
    boardIndex: room.boardIndex ?? -1,
    seats: room.seats.map((s) => ({
      seatIndex: s.seatIndex,
      teamId: s.teamId ?? "",
      userId: s.userId,
      displayName: s.displayName,
      isBot: s.isBot,
      deck: s.deck,
    })),
  });
}

// --- Multi-Table Parallel Team Series (2on2 / 3on3 parallel 1v1 boards) ---

export function createTeamSeries(
  nk: nkruntime.Nakama,
  userId: string,
  input: {
    allowSpectators?: boolean;
    packId: string;
    formatId: string;
    boardCount?: number;
    presetId?: string;
    deckId?: string;
    deck?: DeckSubmission;
  },
): TeamSeriesRecord {
  const pack = loadPack(nk, input.packId);
  const { format } = getFormatOrThrow(pack, input.formatId);
  if (format.roomKind !== "team_series" || format.seatCount !== 2)
    throw new Error("INVALID_FORMAT_KIND");
  if (input.boardCount !== undefined && !isSafeInt(input.boardCount))
    throw new Error("INVALID_BOARD_COUNT");
  const boardCount = Math.max(
    2,
    Math.min(5, input.boardCount ?? format.parallelBoards ?? 3),
  );
  const hostDeck = resolveDeckSelection(
    nk,
    userId,
    input.packId,
    input.formatId,
    input,
  );
  const boards: TeamSeriesBoard[] = [];
  for (let i = 0; i < boardCount; i++) {
    boards.push({
      boardIndex: i,
      teamAUserId: i === 0 ? userId : null,
      teamBUserId: null,
      teamADeck: i === 0 ? hostDeck : null,
      teamBDeck: null,
      matchId: null,
      winnerTeam: null,
    });
  }

  const series: TeamSeriesRecord = {
    seriesCode: "",
    allowSpectators: input.allowSpectators === true,
    packId: input.packId,
    formatId: input.formatId,
    hostUserId: userId,
    boardCount,
    boards,
    status: "recruiting",
    scoreA: 0,
    scoreB: 0,
    winnerTeam: null,
    createdAtMs: Date.now(),
  };
  retryCas(() => {
    series.seriesCode = generateRoomCode(nk);
    writeSeries(nk, series, "*");
  }, 5);
  return series;
}

export function joinTeamSeries(
  nk: nkruntime.Nakama,
  userId: string,
  input: {
    seriesCode: string;
    team: "A" | "B";
    boardIndex: number;
    presetId?: string;
    deckId?: string;
    deck?: DeckSubmission;
    recover?: boolean;
  },
  logger?: nkruntime.Logger,
): TeamSeriesRecord {
  let cachedSeriesDeckKey: string | null = null;
  let cachedSeriesDeck: DeckSubmission | null = null;
  const resolveSeriesDeckOnce = (
    packId: string,
    formatId: string,
    existingDeck: DeckSubmission | null,
  ): DeckSubmission => {
    const key = `${packId}\0${formatId}\0${existingDeck ? "existing" : "new"}`;
    if (cachedSeriesDeck !== null && cachedSeriesDeckKey === key) {
      return cachedSeriesDeck;
    }
    const resolved = resolveSeatDeck(
      nk,
      userId,
      packId,
      formatId,
      existingDeck,
      input,
    );
    cachedSeriesDeckKey = key;
    cachedSeriesDeck = resolved;
    return resolved;
  };
  if (
    (input.team === "A" || input.team === "B") &&
    isSafeInt(input.boardIndex)
  ) {
    const preEntry = readSeriesEntry(nk, input.seriesCode);
    const preSeries = preEntry?.value;
    const preBoard = preSeries?.boards[input.boardIndex];
    if (
      preSeries &&
      preBoard &&
      preBoard.matchId === null &&
      preSeries.status !== "finished" &&
      preSeries.status !== "running" &&
      (preSeries.status !== "launching" ||
        (isSeriesMember(preSeries, userId) &&
          isLaunchStale(preSeries, Date.now())))
    ) {
      const preOccupant =
        input.team === "A" ? preBoard.teamAUserId : preBoard.teamBUserId;
      const alreadySeatedElsewhere = preSeries.boards.some(
        (b) =>
          (b.teamAUserId === userId &&
            (b !== preBoard || input.team !== "A")) ||
          (b.teamBUserId === userId && (b !== preBoard || input.team !== "B")),
      );
      if (
        !alreadySeatedElsewhere &&
        (preOccupant === null || preOccupant === userId)
      ) {
        const preExistingDeck =
          input.team === "A" ? preBoard.teamADeck : preBoard.teamBDeck;
        resolveSeriesDeckOnce(
          preSeries.packId,
          preSeries.formatId,
          preOccupant === userId ? preExistingDeck : null,
        );
      }
    }
  }
  const result = retryCas(
    () => {
      const entry = readSeriesEntry(nk, input.seriesCode);
      if (!entry) throw new Error("SERIES_NOT_FOUND");
      const series = entry.value;
      const nowMs = Date.now();
      let recoveredStaleLaunch = false;
      let recoveredSeriesRestart = false;
      let finalizedCount = 0;
      let restartedCount = 0;
      if (series.status === "launching") {
        if (!isSeriesMember(series, userId))
          throw new Error("SERIES_ALREADY_STARTED");
        if (!isLaunchStale(series, nowMs)) {
          return {
            series,
            launch: false,
            recoveredStaleLaunch,
            recoveredSeriesRestart,
            finalizedCount,
            restartedCount,
          };
        }
        series.status = "recruiting";
        delete series.launchingAtMs;
        recoveredStaleLaunch = true;
      }
      if (series.status === "running") {
        if (!isSeriesMember(series, userId))
          throw new Error("SERIES_ALREADY_STARTED");
        if (!input.recover) {
          return {
            series,
            launch: false,
            recoveredStaleLaunch,
            recoveredSeriesRestart,
            finalizedCount,
            restartedCount,
          };
        }
        let needsRestartRecovery = false;
        for (const b of series.boards) {
          if (b.winnerTeam !== null) continue;
          if (b.matchId === null) {
            needsRestartRecovery = true;
            restartedCount++;
            continue;
          }
          const probe = inspectMatchState(nk, b.matchId);
          if (probe.gameOver) {
            if (
              applyBoardGameOverToSeries(
                series,
                b.boardIndex,
                probe.gameOver,
                b.matchId,
              )
            ) {
              finalizedCount++;
            }
          } else if (!probe.alive) {
            b.matchId = null;
            needsRestartRecovery = true;
            restartedCount++;
          }
        }
        if ((series.status as string) === "finished") {
          if (finalizedCount > 0) writeSeries(nk, series, entry.version);
          return {
            series,
            launch: false,
            recoveredStaleLaunch,
            recoveredSeriesRestart,
            finalizedCount,
            restartedCount,
          };
        }
        if (!needsRestartRecovery) {
          if (finalizedCount > 0) writeSeries(nk, series, entry.version);
          return {
            series,
            launch: false,
            recoveredStaleLaunch,
            recoveredSeriesRestart,
            finalizedCount,
            restartedCount,
          };
        }
        recoveredSeriesRestart = true;
        series.status = "launching";
        series.launchingAtMs = nowMs;
        writeSeries(nk, series, entry.version);
        return {
          series,
          launch: true,
          recoveredStaleLaunch,
          recoveredSeriesRestart,
          finalizedCount,
          restartedCount,
        };
      }
      if (series.status !== "recruiting") {
        if (!isSeriesMember(series, userId))
          throw new Error("SERIES_ALREADY_STARTED");
        return {
          series,
          launch: false,
          recoveredStaleLaunch,
          recoveredSeriesRestart,
          finalizedCount,
          restartedCount,
        };
      }
      if (input.recover) {
        if (!isSeriesMember(series, userId))
          throw new Error("SERIES_ALREADY_STARTED");
        const allSeatsFilled = series.boards.every(
          (b) => b.teamAUserId && b.teamBUserId && b.teamADeck && b.teamBDeck,
        );
        if (!allSeatsFilled) {
          if (recoveredStaleLaunch) writeSeries(nk, series, entry.version);
          return {
            series,
            launch: false,
            recoveredStaleLaunch,
            recoveredSeriesRestart,
            finalizedCount,
            restartedCount,
          };
        }
        for (const b of series.boards) {
          if (b.winnerTeam !== null || b.matchId === null) {
            if (b.winnerTeam === null && b.matchId === null) restartedCount++;
            continue;
          }
          const probe = inspectMatchState(nk, b.matchId);
          if (probe.gameOver) {
            if (
              applyBoardGameOverToSeries(
                series,
                b.boardIndex,
                probe.gameOver,
                b.matchId,
              )
            ) {
              finalizedCount++;
            }
          } else if (!probe.alive) {
            b.matchId = null;
            restartedCount++;
          }
        }
        if ((series.status as string) === "finished") {
          writeSeries(nk, series, entry.version);
          return {
            series,
            launch: false,
            recoveredStaleLaunch,
            recoveredSeriesRestart,
            finalizedCount,
            restartedCount,
          };
        }
        series.status = "launching";
        series.launchingAtMs = nowMs;
        writeSeries(nk, series, entry.version);
        return {
          series,
          launch: true,
          recoveredStaleLaunch,
          recoveredSeriesRestart,
          finalizedCount,
          restartedCount,
        };
      }
      if (input.team !== "A" && input.team !== "B")
        throw new Error("INVALID_TEAM");
      if (!isSafeInt(input.boardIndex)) throw new Error("INVALID_BOARD_INDEX");
      const board = series.boards[input.boardIndex];
      if (!board) throw new Error("INVALID_BOARD_INDEX");
      const occupant =
        input.team === "A" ? board.teamAUserId : board.teamBUserId;
      if (occupant !== null && occupant !== userId)
        throw new Error("SEAT_UNAVAILABLE");
      if (
        series.boards.some(
          (b) =>
            (b.teamAUserId === userId && (b !== board || input.team !== "A")) ||
            (b.teamBUserId === userId && (b !== board || input.team !== "B")),
        )
      )
        throw new Error("ALREADY_SEATED");
      const hasDeckSelection =
        input.deck !== undefined ||
        input.deckId !== undefined ||
        input.presetId !== undefined;
      if (board.matchId !== null && hasDeckSelection) {
        throw new Error("BOARD_ALREADY_LAUNCHED");
      }
      if (board.matchId === null) {
        const existingDeck =
          input.team === "A" ? board.teamADeck : board.teamBDeck;
        const deck = resolveSeriesDeckOnce(
          series.packId,
          series.formatId,
          occupant === userId ? existingDeck : null,
        );
        if (input.team === "A") {
          board.teamAUserId = userId;
          board.teamADeck = deck;
        } else {
          board.teamBUserId = userId;
          board.teamBDeck = deck;
        }
      }

      const readyToLaunch = series.boards.every(
        (b) => b.teamAUserId && b.teamBUserId && b.teamADeck && b.teamBDeck,
      );
      if (readyToLaunch) {
        series.status = "launching";
        series.launchingAtMs = nowMs;
      }
      writeSeries(nk, series, entry.version);
      return {
        series,
        launch: readyToLaunch,
        recoveredStaleLaunch,
        recoveredSeriesRestart,
        finalizedCount,
        restartedCount,
      };
    },
    MAX_CAS_RETRIES,
    logger,
    "series_join",
  );
  if (result.recoveredStaleLaunch) staleLaunchRecoveries++;
  if (result.recoveredSeriesRestart) seriesRestartRecoveries++;
  const { series } = result;
  if (!result.launch) {
    if (
      input.recover &&
      (result.recoveredStaleLaunch ||
        result.recoveredSeriesRestart ||
        result.finalizedCount > 0)
    ) {
      logStructured(logger, "info", "series_recovered", {
        seriesCode: series.seriesCode,
        staleLaunch: result.recoveredStaleLaunch,
        finalizedBoards: result.finalizedCount,
        restartedBoards: result.restartedCount,
      });
    }
    return series;
  }
  const participants: string[] = [];
  for (const b of series.boards)
    participants.push(b.teamAUserId!, b.teamBUserId!);

  function abortOrphanMatch(nk: nkruntime.Nakama, matchId: string): void {
    if (typeof nk.matchSignal !== "function") return;
    try {
      nk.matchSignal(matchId, "abort_unjoined");
    } catch {
      /* Best-effort orphan cleanup. */
    }
  }

  try {
    for (const b of series.boards) {
      if (b.winnerTeam !== null) continue;
      if (b.matchId) {
        const probe = inspectMatchState(nk, b.matchId);
        if (probe.gameOver) {
          reportTeamSeriesBoardResult(
            nk,
            series.seriesCode,
            b.boardIndex,
            probe.gameOver,
            b.matchId,
            logger,
          );
          continue;
        }
        if (probe.alive) continue;
        logStructured(logger, "warn", "series_board_abandoned", {
          phase: "recover",
          seriesCode: series.seriesCode,
          boardIndex: b.boardIndex,
          matchId: b.matchId,
        });
        updateSeries(nk, series.seriesCode, (current) => {
          current.boards[b.boardIndex]!.matchId = null;
        });
      }
      const subRoom: PrivateRoomRecord = {
        roomCode: `${series.seriesCode}-B${b.boardIndex + 1}`,
        packId: series.packId,
        formatId: series.formatId,
        roomMode: "multiplayer",
        allowSpectators: series.allowSpectators === true,
        hostUserId: series.hostUserId,
        seriesCode: series.seriesCode,
        boardIndex: b.boardIndex,
        seats: [
          {
            seatIndex: 0,
            teamId: "A",
            userId: b.teamAUserId,
            displayName: `Team A - Board ${b.boardIndex + 1}`,
            isBot: false,
            ready: true,
            deck: b.teamADeck,
          },
          {
            seatIndex: 1,
            teamId: "B",
            userId: b.teamBUserId,
            displayName: `Team B - Board ${b.boardIndex + 1}`,
            isBot: false,
            ready: true,
            deck: b.teamBDeck,
          },
        ],
        matchId: null,
        createdAtMs: Date.now(),
      };
      const matchId = launchMatchFromRoom(nk, subRoom, participants);
      try {
        updateSeries(nk, series.seriesCode, (current) => {
          current.boards[b.boardIndex]!.matchId = matchId;
        });
      } catch (err) {
        abortOrphanMatch(nk, matchId);
        throw err;
      }
    }
    const updated = updateSeries(nk, series.seriesCode, (current) => {
      if (current.status === "launching") current.status = "running";
      delete current.launchingAtMs;
    });
    if (
      input.recover &&
      (result.recoveredStaleLaunch ||
        result.recoveredSeriesRestart ||
        result.finalizedCount > 0 ||
        result.restartedCount > 0)
    ) {
      logStructured(logger, "info", "series_recovered", {
        seriesCode: updated.seriesCode,
        staleLaunch: result.recoveredStaleLaunch,
        finalizedBoards: result.finalizedCount,
        restartedBoards: result.restartedCount,
      });
    }
    return updated;
  } catch (error) {
    try {
      updateSeries(nk, series.seriesCode, (current) => {
        if (current.status === "launching") current.status = "recruiting";
        delete current.launchingAtMs;
      });
    } catch {
      /* Preserve the original launch failure. */
    }
    throw error;
  }
}
export function recoverTeamSeries(
  nk: nkruntime.Nakama,
  userId: string,
  seriesCode: string,
  logger?: nkruntime.Logger,
): TeamSeriesRecord {
  return joinTeamSeries(
    nk,
    userId,
    {
      seriesCode,
      team: "A",
      boardIndex: 0,
      recover: true,
    },
    logger,
  );
}

// Board results may arrive while later boards are being created.
function updateSeries(
  nk: nkruntime.Nakama,
  code: string,
  update: (series: TeamSeriesRecord) => void,
) {
  return retryCas(
    () => {
      const entry = readSeriesEntry(nk, code);
      if (!entry) throw new Error("SERIES_NOT_FOUND");
      update(entry.value);
      writeSeries(nk, entry.value, entry.version);
      return entry.value;
    },
    SERIES_CAS_RETRIES,
    undefined,
    "series_update",
  );
}

export function getTeamSeries(
  nk: nkruntime.Nakama,
  seriesCode: string,
): TeamSeriesRecord {
  const series = readSeriesEntry(nk, seriesCode)?.value;
  if (!series) throw new Error("SERIES_NOT_FOUND");
  return series;
}

function applyBoardGameOverToSeries(
  series: TeamSeriesRecord,
  boardIndex: number,
  gameOver: GameOverSummary,
  expectedMatchId?: string,
): boolean {
  const board = series.boards[boardIndex];
  if (!board || board.winnerTeam !== null) return false;
  if (series.status === "recruiting" && !board.matchId) return false;
  if (expectedMatchId !== undefined && board.matchId !== expectedMatchId) {
    return false;
  }
  const aWon = gameOver.winningSeats.indexOf(0) >= 0;
  const bWon = gameOver.winningSeats.indexOf(1) >= 0;
  if (aWon && !bWon) board.winnerTeam = "A";
  else if (bWon && !aWon) board.winnerTeam = "B";
  else board.winnerTeam = "draw";
  const rawReason =
    typeof gameOver.reason === "string" ? gameOver.reason.trim() : "";
  if (rawReason) {
    board.finishedReason = rawReason;
  }

  series.scoreA = series.boards.filter((b) => b.winnerTeam === "A").length;
  series.scoreB = series.boards.filter((b) => b.winnerTeam === "B").length;
  const majority = Math.floor(series.boardCount / 2) + 1;
  const allDone = series.boards.every((b) => b.winnerTeam !== null);

  if (series.scoreA >= majority) {
    series.status = "finished";
    series.winnerTeam = "A";
  } else if (series.scoreB >= majority) {
    series.status = "finished";
    series.winnerTeam = "B";
  } else if (allDone) {
    series.status = "finished";
    series.winnerTeam =
      series.scoreA > series.scoreB
        ? "A"
        : series.scoreB > series.scoreA
          ? "B"
          : "draw";
  }
  return true;
}

export function reportTeamSeriesBoardResult(
  nk: nkruntime.Nakama,
  seriesCode: string,
  boardIndex: number,
  gameOver: GameOverSummary,
  expectedMatchId?: string,
  logger?: nkruntime.Logger,
  options: { suppressFailureLog?: boolean } = {},
): void {
  if (
    !isSafeNonNegativeInt(boardIndex) ||
    !gameOver ||
    !Array.isArray(gameOver.winningSeats)
  )
    return;
  try {
    retryCas(
      () => {
        const entry = readSeriesEntry(nk, seriesCode);
        if (!entry) return;
        const series = entry.value;
        if (
          !applyBoardGameOverToSeries(
            series,
            boardIndex,
            gameOver,
            expectedMatchId,
          )
        ) {
          return;
        }
        writeSeries(nk, series, entry.version);
      },
      SERIES_CAS_RETRIES,
      logger,
      "series_board_report",
    );
  } catch (error) {
    if (!options.suppressFailureLog) {
      logStructured(logger, "error", "series_board_report_failed", {
        seriesCode,
        boardIndex,
        expectedMatchId: expectedMatchId ?? null,
        error: String(error),
      });
    }
    throw error;
  }
}

export type RoomSeatView = Omit<RoomSeatSlot, "deck"> & {
  deckReady: boolean;
  deck?: DeckSubmission | null;
};

export type PrivateRoomView = Omit<PrivateRoomRecord, "seats"> & {
  seats: RoomSeatView[];
};

export type TeamSeriesBoardView = Omit<
  TeamSeriesBoard,
  "teamADeck" | "teamBDeck"
> & {
  teamADeckReady: boolean;
  teamBDeckReady: boolean;
  teamADeck?: DeckSubmission | null;
  teamBDeck?: DeckSubmission | null;
};

export type TeamSeriesView = Omit<TeamSeriesRecord, "boards"> & {
  boards: TeamSeriesBoardView[];
  boardTimeouts?: Record<string, string>;
};

export function isRoomMember(room: PrivateRoomRecord, userId: string) {
  return (
    !!userId &&
    (room.hostUserId === userId || room.seats.some((s) => s.userId === userId))
  );
}

export function isSeriesMember(series: TeamSeriesRecord, userId: string) {
  return (
    !!userId &&
    (series.hostUserId === userId ||
      series.boards.some(
        (b) => b.teamAUserId === userId || b.teamBUserId === userId,
      ))
  );
}

export function redactPrivateRoomForViewer(
  room: PrivateRoomRecord,
  viewerUserId: string,
): PrivateRoomView {
  const hotseat =
    room.roomMode === "hotseat" && room.hostUserId === viewerUserId;
  return {
    ...room,
    seats: room.seats.map(({ deck, ...seat }) => ({
      ...seat,
      deckReady: !!deck,
      ...(hotseat || seat.userId === viewerUserId ? { deck } : {}),
    })),
  };
}

function isTimeoutOrAbandonReason(reason: string): boolean {
  return (
    reason === "waiting_timeout_forfeit" ||
    reason.indexOf("clock_timeout") === 0 ||
    reason === "watchdog_max_lifetime" ||
    reason === "abandoned"
  );
}

export function redactTeamSeriesForViewer(
  series: TeamSeriesRecord,
  viewerUserId: string,
): TeamSeriesView {
  const boardTimeouts: Record<string, string> = Object.create(null);
  let hasBoardTimeouts = false;
  const boards = series.boards.map(({ teamADeck, teamBDeck, ...board }) => {
    if (
      typeof board.finishedReason === "string" &&
      isTimeoutOrAbandonReason(board.finishedReason)
    ) {
      boardTimeouts[String(board.boardIndex)] = board.finishedReason;
      hasBoardTimeouts = true;
    }
    return {
      ...board,
      teamADeckReady: !!teamADeck,
      teamBDeckReady: !!teamBDeck,
      ...(board.teamAUserId === viewerUserId ? { teamADeck } : {}),
      ...(board.teamBUserId === viewerUserId ? { teamBDeck } : {}),
    };
  });
  return {
    ...series,
    boards,
    ...(hasBoardTimeouts ? { boardTimeouts } : {}),
  };
}

export function getPrivateRoomForViewer(
  nk: nkruntime.Nakama,
  userId: string,
  roomCode: string,
) {
  const room = getPrivateRoom(nk, roomCode);
  if (!isRoomMember(room, userId) && room.allowSpectators !== true)
    throw new Error("NOT_ROOM_MEMBER");
  return redactPrivateRoomForViewer(room, userId);
}

export function getTeamSeriesForViewer(
  nk: nkruntime.Nakama,
  userId: string,
  seriesCode: string,
) {
  const series = getTeamSeries(nk, seriesCode);
  if (!isSeriesMember(series, userId) && series.allowSpectators !== true)
    throw new Error("NOT_SERIES_MEMBER");
  return redactTeamSeriesForViewer(series, userId);
}

function deleteCollectedCasSafe(
  nk: nkruntime.Nakama,
  reqs: nkruntime.StorageDeleteRequest[],
): { deleted: number; casSkips: number } {
  if (reqs.length === 0) return { deleted: 0, casSkips: 0 };
  try {
    nk.storageDelete(reqs);
    return { deleted: reqs.length, casSkips: 0 };
  } catch (error) {
    if (!isVersionConflictError(error)) throw error;
    let deleted = 0;
    let casSkips = 0;
    for (let i = 0; i < reqs.length; i++) {
      try {
        nk.storageDelete([reqs[i]!]);
        deleted++;
      } catch (innerErr) {
        if (!isVersionConflictError(innerErr)) throw innerErr;
        casSkips++;
      }
    }
    return { deleted, casSkips };
  }
}

function decodePruneCursor(raw?: string): string | undefined {
  if (!raw) return undefined;
  return raw.indexOf("r:") === 0 ? raw.slice(2) || undefined : raw;
}

function pruneStaleCollection(
  nk: nkruntime.Nakama,
  collection: string,
  maxScanPages: number,
  budget: number,
  rawCursor: string | undefined,
  shouldDelete: (obj: nkruntime.StorageObject) => boolean,
): {
  deleted: number;
  casSkips: number;
  collected: number;
  scanned: number;
  cursor?: string;
} {
  if (budget <= 0) {
    return {
      deleted: 0,
      casSkips: 0,
      collected: 0,
      scanned: 0,
      ...(rawCursor ? { cursor: rawCursor } : {}),
    };
  }
  const deletes: nkruntime.StorageDeleteRequest[] = [];
  let scanned = 0;
  let cursor = decodePruneCursor(rawCursor);
  let stoppedMidPage = false;
  let stoppedAtCursor: string | undefined;
  let stoppedNextCursor: string | undefined;
  for (let page = 0; page < maxScanPages && deletes.length < budget; page++) {
    const prev = cursor;
    const list = nk.storageList(SYSTEM_USER_ID, collection, 100, prev);
    const objs = list.objects ?? [];
    for (let i = 0; i < objs.length; i++) {
      scanned++;
      const obj = objs[i]!;
      if (shouldDelete(obj)) {
        deletes.push({
          collection,
          key: obj.key,
          userId: SYSTEM_USER_ID,
          ...(obj.version ? { version: obj.version } : {}),
        });
        if (deletes.length >= budget) {
          if (i < objs.length - 1) {
            stoppedMidPage = true;
            stoppedAtCursor = prev;
            stoppedNextCursor =
              list.cursor && list.cursor !== prev ? list.cursor : undefined;
          }
          break;
        }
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
  const { deleted, casSkips } = deleteCollectedCasSafe(nk, deletes);
  if (stoppedMidPage && deleted > 0) {
    cursor = `r:${stoppedAtCursor ?? ""}`;
  }
  return {
    deleted,
    casSkips,
    collected: deletes.length,
    scanned,
    ...(cursor ? { cursor } : {}),
  };
}

export function pruneStaleRoomsAndSeries(
  nk: nkruntime.Nakama,
  nowMs = Date.now(),
  options: {
    finishedTtlMs?: number;
    abandonedTtlMs?: number;
    maxDeletes?: number;
    maxScanPages?: number;
    roomCursor?: string;
    seriesCursor?: string;
  } = {},
): {
  deletedRooms: number;
  deletedSeries: number;
  scanned: number;
  roomCursor?: string;
  seriesCursor?: string;
} {
  const finishedTtlMs = options.finishedTtlMs ?? DEFAULT_FINISHED_ROOM_TTL_MS;
  const abandonedTtlMs =
    options.abandonedTtlMs ?? DEFAULT_ABANDONED_ROOM_TTL_MS;
  const maxDeletes = options.maxDeletes ?? MAX_OPS_PRUNE_DELETES;
  const maxScanPages = options.maxScanPages ?? 10;
  if (!isSafeNonNegativeInt(finishedTtlMs))
    throw new Error("INVALID_FINISHED_TTL_MS");
  if (!isSafeNonNegativeInt(abandonedTtlMs))
    throw new Error("INVALID_ABANDONED_TTL_MS");
  if (
    !isSafeNonNegativeInt(maxDeletes) ||
    maxDeletes < 1 ||
    maxDeletes > MAX_OPS_PRUNE_DELETES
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
    options.roomCursor !== undefined &&
    (typeof options.roomCursor !== "string" || options.roomCursor.length > 512)
  ) {
    throw new Error("INVALID_ROOM_CURSOR");
  }
  if (
    options.seriesCursor !== undefined &&
    (typeof options.seriesCursor !== "string" ||
      options.seriesCursor.length > 512)
  ) {
    throw new Error("INVALID_SERIES_CURSOR");
  }

  opsRoomPruneCalls++;
  const roomRes = pruneStaleCollection(
    nk,
    ROOM_COLLECTION,
    maxScanPages,
    maxDeletes,
    options.roomCursor,
    (obj) => {
      const room = obj.value as PrivateRoomRecord | undefined;
      if (!room || typeof room !== "object") return false;
      if (typeof room.createdAtMs !== "number") return false;
      if (room.launchState === "launching" && !isLaunchStale(room, nowMs)) {
        return false;
      }
      if (room.matchId && isMatchAlive(nk, room.matchId)) return false;
      const ttl = room.matchId !== null ? finishedTtlMs : abandonedTtlMs;
      const roomActivityMs =
        typeof room.updatedAtMs === "number"
          ? room.updatedAtMs
          : room.createdAtMs;
      return nowMs - roomActivityMs >= ttl;
    },
  );

  const remainingBudget = maxDeletes - roomRes.collected;
  const seriesRes = pruneStaleCollection(
    nk,
    SERIES_COLLECTION,
    maxScanPages,
    remainingBudget,
    options.seriesCursor,
    (obj) => {
      const series = obj.value as TeamSeriesRecord | undefined;
      if (!series || typeof series !== "object") return false;
      if (typeof series.createdAtMs !== "number") return false;
      if (series.status === "running") return false;
      if (series.status === "launching" && !isLaunchStale(series, nowMs)) {
        return false;
      }
      const ttl = series.status === "finished" ? finishedTtlMs : abandonedTtlMs;
      const seriesActivityMs =
        typeof series.updatedAtMs === "number"
          ? series.updatedAtMs
          : series.createdAtMs;
      return nowMs - seriesActivityMs >= ttl;
    },
  );

  opsRoomsPruned += roomRes.deleted;
  opsSeriesPruned += seriesRes.deleted;
  opsRoomPruneCasSkips += roomRes.casSkips + seriesRes.casSkips;
  return {
    deletedRooms: roomRes.deleted,
    deletedSeries: seriesRes.deleted,
    scanned: roomRes.scanned + seriesRes.scanned,
    ...(roomRes.cursor ? { roomCursor: roomRes.cursor } : {}),
    ...(seriesRes.cursor ? { seriesCursor: seriesRes.cursor } : {}),
  };
}
