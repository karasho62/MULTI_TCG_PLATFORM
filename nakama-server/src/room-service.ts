import type { DeckSubmission, GameOverSummary } from "@tcg/platform-kernel";
import { resolveDeckSelection } from "./deck-service.js";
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
  roomMode: RoomMode;
  hostUserId: string;
  seats: RoomSeatSlot[];
  matchId: string | null;
  seriesCode?: string;
  boardIndex?: number;
  createdAtMs: number;
};

export type TeamSeriesBoard = {
  boardIndex: number;
  teamAUserId: string | null;
  teamBUserId: string | null;
  teamADeck: DeckSubmission | null;
  teamBDeck: DeckSubmission | null;
  matchId: string | null;
  winnerTeam: "A" | "B" | "draw" | null;
};

export type TeamSeriesRecord = {
  seriesCode: string;
  packId: string;
  formatId: string;
  hostUserId: string;
  boardCount: number; // 2 for 2on2, 3 for 3on3
  boards: TeamSeriesBoard[];
  status: "recruiting" | "running" | "finished";
  scoreA: number;
  scoreB: number;
  winnerTeam: "A" | "B" | "draw" | null;
  createdAtMs: number;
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

function readRoom(
  nk: nkruntime.Nakama,
  roomCode: string,
): PrivateRoomRecord | null {
  const rows = nk.storageRead([
    {
      collection: ROOM_COLLECTION,
      key: roomCode.toUpperCase(),
      userId: SYSTEM_USER_ID,
    },
  ]);
  return (rows[0]?.value as PrivateRoomRecord | undefined) ?? null;
}

function writeRoom(nk: nkruntime.Nakama, room: PrivateRoomRecord): void {
  nk.storageWrite([
    {
      collection: ROOM_COLLECTION,
      key: room.roomCode,
      userId: SYSTEM_USER_ID,
      value: room,
      permissionRead: 0,
      permissionWrite: 0,
    },
  ]);
}

export function createPrivateRoom(
  nk: nkruntime.Nakama,
  userId: string,
  displayName: string,
  input: {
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
  const { format } = getFormatOrThrow(pack, input.formatId);
  const mode: RoomMode = input.roomMode ?? "multiplayer";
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
    {
      ...(input.presetId ? { presetId: input.presetId } : {}),
      ...(input.deckId ? { deckId: input.deckId } : {}),
      ...(input.deck ? { deck: input.deck } : {}),
    },
  );
  const secondPreset = pack.manifest.presets[1] ?? pack.manifest.presets[0];
  const fallbackDeck = secondPreset ? secondPreset.deck : hostDeck;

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
        userId,
        displayName: `Seat ${i + 1} (Hotseat)`,
        isBot: false,
        ready: true,
        deck: i % 2 === 1 ? fallbackDeck : hostDeck,
      });
    } else if (mode === "bot") {
      const botDeck = input.botPresetId
        ? resolveDeckSelection(nk, userId, input.packId, input.formatId, {
            presetId: input.botPresetId,
          })
        : fallbackDeck;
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
    roomCode: generateRoomCode(nk),
    packId: input.packId,
    formatId: input.formatId,
    roomMode: mode,
    hostUserId: userId,
    seats,
    matchId: null,
    createdAtMs: Date.now(),
  };

  // Auto-launch hotseat & bot rooms immediately
  if (mode === "hotseat" || mode === "bot") {
    room.matchId = launchMatchFromRoom(nk, room);
  }
  writeRoom(nk, room);
  return room;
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
  const room = readRoom(nk, input.roomCode);
  if (!room) throw new Error("ROOM_NOT_FOUND");
  if (room.matchId) return room;

  const deck = resolveDeckSelection(nk, userId, room.packId, room.formatId, {
    ...(input.presetId ? { presetId: input.presetId } : {}),
    ...(input.deckId ? { deckId: input.deckId } : {}),
    ...(input.deck ? { deck: input.deck } : {}),
  });

  const existing = room.seats.find((s) => s.userId === userId);
  if (existing) {
    existing.deck = deck;
    existing.ready = true;
    existing.displayName = displayName || existing.displayName;
  } else {
    const slot =
      input.seatIndex !== undefined
        ? room.seats[input.seatIndex]
        : room.seats.find((s) => s.userId === null);
    if (!slot || slot.userId !== null) throw new Error("SEAT_UNAVAILABLE");
    slot.userId = userId;
    slot.displayName = displayName || `Player ${slot.seatIndex + 1}`;
    slot.deck = deck;
    slot.ready = true;
  }

  if (
    room.seats.every((s) => s.userId !== null && s.ready && s.deck !== null)
  ) {
    room.matchId = launchMatchFromRoom(nk, room);
  }
  writeRoom(nk, room);
  return room;
}

export function getPrivateRoom(
  nk: nkruntime.Nakama,
  roomCode: string,
): PrivateRoomRecord {
  const room = readRoom(nk, roomCode);
  if (!room) throw new Error("ROOM_NOT_FOUND");
  return room;
}

export function rematchPrivateRoom(
  nk: nkruntime.Nakama,
  userId: string,
  roomCode: string,
): PrivateRoomRecord {
  const room = readRoom(nk, roomCode);
  if (!room) throw new Error("ROOM_NOT_FOUND");
  if (
    room.hostUserId !== userId &&
    !room.seats.some((s) => s.userId === userId)
  ) {
    throw new Error("NOT_ROOM_MEMBER");
  }
  room.matchId = launchMatchFromRoom(nk, room);
  writeRoom(nk, room);
  return room;
}

export function launchMatchFromRoom(
  nk: nkruntime.Nakama,
  room: PrivateRoomRecord,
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

function readSeries(
  nk: nkruntime.Nakama,
  seriesCode: string,
): TeamSeriesRecord | null {
  const rows = nk.storageRead([
    {
      collection: SERIES_COLLECTION,
      key: seriesCode.toUpperCase(),
      userId: SYSTEM_USER_ID,
    },
  ]);
  return (rows[0]?.value as TeamSeriesRecord | undefined) ?? null;
}

function writeSeries(nk: nkruntime.Nakama, series: TeamSeriesRecord): void {
  nk.storageWrite([
    {
      collection: SERIES_COLLECTION,
      key: series.seriesCode,
      userId: SYSTEM_USER_ID,
      value: series,
      permissionRead: 0,
      permissionWrite: 0,
    },
  ]);
}

export function createTeamSeries(
  nk: nkruntime.Nakama,
  userId: string,
  input: {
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
  const boardCount = Math.max(
    2,
    Math.min(5, input.boardCount ?? format.parallelBoards ?? 3),
  );
  const hostDeck = resolveDeckSelection(
    nk,
    userId,
    input.packId,
    input.formatId,
    {
      ...(input.presetId ? { presetId: input.presetId } : {}),
      ...(input.deckId ? { deckId: input.deckId } : {}),
      ...(input.deck ? { deck: input.deck } : {}),
    },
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
    seriesCode: generateRoomCode(nk),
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
  writeSeries(nk, series);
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
  },
): TeamSeriesRecord {
  const series = readSeries(nk, input.seriesCode);
  if (!series) throw new Error("SERIES_NOT_FOUND");
  if (series.status !== "recruiting") return series;

  const board = series.boards[input.boardIndex];
  if (!board) throw new Error("INVALID_BOARD_INDEX");
  const deck = resolveDeckSelection(
    nk,
    userId,
    series.packId,
    series.formatId,
    {
      ...(input.presetId ? { presetId: input.presetId } : {}),
      ...(input.deckId ? { deckId: input.deckId } : {}),
      ...(input.deck ? { deck: input.deck } : {}),
    },
  );

  if (input.team === "A") {
    board.teamAUserId = userId;
    board.teamADeck = deck;
  } else {
    board.teamBUserId = userId;
    board.teamBDeck = deck;
  }

  const readyToLaunch = series.boards.every(
    (b) => b.teamAUserId && b.teamBUserId && b.teamADeck && b.teamBDeck,
  );
  if (readyToLaunch) {
    series.status = "running";
    for (const b of series.boards) {
      const subRoom: PrivateRoomRecord = {
        roomCode: `${series.seriesCode}-B${b.boardIndex + 1}`,
        packId: series.packId,
        formatId: series.formatId,
        roomMode: "multiplayer",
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
      b.matchId = launchMatchFromRoom(nk, subRoom);
    }
  }

  writeSeries(nk, series);
  return series;
}

export function getTeamSeries(
  nk: nkruntime.Nakama,
  seriesCode: string,
): TeamSeriesRecord {
  const series = readSeries(nk, seriesCode);
  if (!series) throw new Error("SERIES_NOT_FOUND");
  return series;
}

export function reportTeamSeriesBoardResult(
  nk: nkruntime.Nakama,
  seriesCode: string,
  boardIndex: number,
  gameOver: GameOverSummary,
): void {
  const series = readSeries(nk, seriesCode);
  if (!series) return;
  const board = series.boards[boardIndex];
  if (!board || board.winnerTeam !== null) return;

  if (gameOver.winningSeats.indexOf(0) >= 0) board.winnerTeam = "A";
  else if (gameOver.winningSeats.indexOf(1) >= 0) board.winnerTeam = "B";
  else board.winnerTeam = "draw";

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
  writeSeries(nk, series);
}
