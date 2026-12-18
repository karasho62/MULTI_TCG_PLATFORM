import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { clearPackCacheForTests, loadPack } from "../src/pack-registry.js";
import {
  DEFAULT_ABANDONED_ROOM_TTL_MS,
  DEFAULT_FINISHED_ROOM_TTL_MS,
  MAX_OPS_PRUNE_DELETES,
  STALE_LAUNCH_TTL_MS,
  createPrivateRoom,
  createTeamSeries,
  getPrivateRoom,
  getPrivateRoomForViewer,
  getRoomServiceMetrics,
  getTeamSeriesForViewer,
  getTeamSeries,
  joinPrivateRoom,
  joinTeamSeries,
  pruneStaleRoomsAndSeries,
  recoverTeamSeries,
  rematchPrivateRoom,
  reportTeamSeriesBoardResult,
  resetRoomServiceMetricsForTests,
} from "../src/room-service.js";
import { createMockLogger, createMockNakama } from "./mock-nakama.js";

describe("room-service: private rooms", () => {
  afterEach(() => {
    clearPackCacheForTests();
  });

  it("createPrivateRoom initializes multiplayer room without auto-launching and clamps seatCount", () => {
    const harness = createMockNakama();

    const room = createPrivateRoom(harness.nk, "host-1", "Alice", {
      packId: "demo-elements",
      formatId: "demo-1v1",
      roomMode: "multiplayer",
    });

    assert.match(room.roomCode, /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/);
    assert.equal(room.roomMode, "multiplayer");
    assert.equal(room.hostUserId, "host-1");
    assert.equal(room.matchId, null);
    assert.equal(harness.createdMatches.length, 0);
    assert.equal(room.seats.length, 2);
    assert.equal(room.seats[0]?.userId, "host-1");
    assert.equal(room.seats[0]?.displayName, "Alice");
    assert.equal(room.seats[0]?.ready, true);
    assert.ok(room.seats[0]?.deck !== null);
    assert.equal(room.seats[1]?.userId, null);
    assert.equal(room.seats[1]?.ready, false);
    assert.equal(room.seats[1]?.deck, null);

    // Case-insensitive lookup via getPrivateRoom
    const fetched = getPrivateRoom(harness.nk, room.roomCode.toLowerCase());
    assert.equal(fetched.roomCode, room.roomCode);

    // seatCount clamping on demo-ffa (minSeats=3, seatCount=4)
    const clampedLow = createPrivateRoom(harness.nk, "host-1", "Alice", {
      packId: "demo-elements",
      formatId: "demo-ffa",
      seatCount: 1,
    });
    assert.equal(clampedLow.seats.length, 3);

    const clampedHigh = createPrivateRoom(harness.nk, "host-1", "Alice", {
      packId: "demo-elements",
      formatId: "demo-ffa",
      seatCount: 9,
    });
    assert.equal(clampedHigh.seats.length, 4);

    // 2v2 populates teamIds from format teams
    const teamRoom = createPrivateRoom(harness.nk, "host-1", "Alice", {
      packId: "demo-elements",
      formatId: "demo-2v2",
    });
    assert.deepEqual(
      teamRoom.seats.map((s) => s.teamId),
      ["alpha", "alpha", "beta", "beta"],
    );
  });

  it("createPrivateRoom auto-launches hotseat and bot rooms immediately", () => {
    const harness = createMockNakama();
    const pack = loadPack(harness.nk, "demo-elements");
    const emberDeck = pack.manifest.presets.find(
      (p) => p.id === "demo-ember-aegis",
    )!.deck;
    const tideDeck = pack.manifest.presets.find(
      (p) => p.id === "demo-tide-gale",
    )!.deck;

    const hotseat = createPrivateRoom(harness.nk, "host-hs", "HotseatHost", {
      packId: "demo-elements",
      formatId: "demo-1v1",
      roomMode: "hotseat",
      presetId: "demo-ember-aegis",
    });
    assert.ok(hotseat.matchId !== null);
    assert.equal(harness.createdMatches.length, 1);
    assert.equal(harness.createdMatches[0]?.module, "tcg_authoritative_match");
    assert.equal(harness.createdMatches[0]?.params.roomMode, "hotseat");
    assert.equal(
      hotseat.seats.every(
        (s, i) =>
          s.userId === (i === 0 ? "host-hs" : "hotseat-seat-1") &&
          s.ready &&
          !s.isBot,
      ),
      true,
    );
    assert.deepEqual(hotseat.seats[0]?.deck, emberDeck);
    assert.deepEqual(hotseat.seats[1]?.deck, tideDeck);

    const botRoom = createPrivateRoom(harness.nk, "host-bot", "SoloPlayer", {
      packId: "demo-elements",
      formatId: "demo-1v1",
      roomMode: "bot",
      presetId: "demo-ember-aegis",
      botPresetId: "demo-ember-aegis",
    });
    assert.ok(botRoom.matchId !== null);
    assert.equal(harness.createdMatches.length, 2);
    assert.equal(botRoom.seats[0]?.userId, "host-bot");
    assert.equal(botRoom.seats[0]?.isBot, false);
    assert.equal(botRoom.seats[1]?.userId, "bot-seat-1");
    assert.equal(botRoom.seats[1]?.isBot, true);
    assert.deepEqual(botRoom.seats[1]?.deck, emberDeck);
  });

  it("joinPrivateRoom fills seats, updates deck on re-join, rejects occupied seats, and auto-launches when full", () => {
    const harness = createMockNakama();
    const pack = loadPack(harness.nk, "demo-elements");
    const emberDeck = pack.manifest.presets.find(
      (p) => p.id === "demo-ember-aegis",
    )!.deck;
    const tideDeck = pack.manifest.presets.find(
      (p) => p.id === "demo-tide-gale",
    )!.deck;

    const room = createPrivateRoom(harness.nk, "u0", "Player 0", {
      packId: "demo-elements",
      formatId: "demo-ffa",
      seatCount: 3,
      presetId: "demo-ember-aegis",
    });

    // Re-join by host updates deck & displayName without taking a second seat
    const updatedHost = joinPrivateRoom(harness.nk, "u0", "HostRenamed", {
      roomCode: room.roomCode,
      presetId: "demo-tide-gale",
    });
    assert.equal(updatedHost.matchId, null);
    assert.equal(updatedHost.seats[0]?.displayName, "HostRenamed");
    assert.deepEqual(updatedHost.seats[0]?.deck, tideDeck);
    assert.equal(updatedHost.seats[1]?.userId, null);

    // Already-seated host attempting to join a different seatIndex is rejected
    assert.throws(
      () =>
        joinPrivateRoom(harness.nk, "u0", "HostRenamed", {
          roomCode: room.roomCode,
          seatIndex: 1,
        }),
      /ALREADY_SEATED/,
    );

    // Explicitly joining occupied seat 0 or out-of-range seat throws SEAT_UNAVAILABLE
    assert.throws(
      () =>
        joinPrivateRoom(harness.nk, "u1", "Player 1", {
          roomCode: room.roomCode,
          seatIndex: 0,
        }),
      /SEAT_UNAVAILABLE/,
    );
    assert.throws(
      () =>
        joinPrivateRoom(harness.nk, "u1", "Player 1", {
          roomCode: room.roomCode,
          seatIndex: 9,
        }),
      /SEAT_UNAVAILABLE/,
    );

    // Join seat 2 explicitly -> still missing seat 1, not launched yet
    const afterU1 = joinPrivateRoom(harness.nk, "u1", "Player 1", {
      roomCode: room.roomCode,
      seatIndex: 2,
      presetId: "demo-ember-aegis",
    });
    assert.equal(afterU1.matchId, null);
    assert.equal(afterU1.seats[2]?.userId, "u1");
    assert.deepEqual(afterU1.seats[2]?.deck, emberDeck);
    assert.equal(harness.createdMatches.length, 0);

    // Final open seat (seat 1) joins -> auto-launches match
    const launched = joinPrivateRoom(harness.nk, "u2", "Player 2", {
      roomCode: room.roomCode,
      presetId: "demo-tide-gale",
    });
    assert.ok(launched.matchId !== null);
    assert.equal(launched.seats[1]?.userId, "u2");
    assert.equal(harness.createdMatches.length, 1);
    assert.equal(harness.createdMatches[0]?.matchId, launched.matchId);

    // Subsequent join on already-launched room is a no-op returning existing matchId
    assert.throws(
      () =>
        joinPrivateRoom(harness.nk, "u3", "Latecomer", {
          roomCode: room.roomCode,
        }),
      /ROOM_ALREADY_STARTED/,
    );
    const repeat = joinPrivateRoom(harness.nk, "u2", "Member", {
      roomCode: room.roomCode,
    });
    assert.equal(repeat.matchId, launched.matchId);
    assert.equal(harness.createdMatches.length, 1);
  });

  it("rematchPrivateRoom enforces membership guard and creates a new matchId", () => {
    const harness = createMockNakama();

    assert.throws(() => getPrivateRoom(harness.nk, "ZZZZZZ"), /ROOM_NOT_FOUND/);
    assert.throws(
      () => rematchPrivateRoom(harness.nk, "u0", "ZZZZZZ"),
      /ROOM_NOT_FOUND/,
    );

    const room = createPrivateRoom(harness.nk, "u0", "Host", {
      packId: "demo-elements",
      formatId: "demo-1v1",
      roomMode: "multiplayer",
    });
    const started = joinPrivateRoom(harness.nk, "u1", "Guest", {
      roomCode: room.roomCode,
    });
    const firstMatchId = started.matchId;
    assert.ok(firstMatchId !== null);

    // Non-member rejected
    assert.throws(
      () => rematchPrivateRoom(harness.nk, "stranger", room.roomCode),
      /NOT_ROOM_MEMBER/,
    );

    // Seated non-host member can trigger rematch
    const rematched = rematchPrivateRoom(harness.nk, "u1", room.roomCode);
    assert.ok(rematched.matchId !== null);
    assert.notEqual(rematched.matchId, firstMatchId);
    assert.equal(harness.createdMatches.length, 2);
    assert.equal(
      getPrivateRoom(harness.nk, room.roomCode).matchId,
      rematched.matchId,
    );
  });
});

describe("room-service: parallel team series", () => {
  afterEach(() => {
    clearPackCacheForTests();
  });

  it("createTeamSeries clamps boardCount to [2, 5] and seats host on Board 0 Team A", () => {
    const harness = createMockNakama();

    const defaultSeries = createTeamSeries(harness.nk, "captain-a", {
      packId: "demo-elements",
      formatId: "demo-3on3",
    });
    assert.equal(defaultSeries.boardCount, 3);
    assert.equal(defaultSeries.status, "recruiting");
    assert.equal(defaultSeries.boards.length, 3);
    assert.equal(defaultSeries.boards[0]?.teamAUserId, "captain-a");
    assert.ok(defaultSeries.boards[0]?.teamADeck !== null);
    assert.equal(defaultSeries.boards[0]?.teamBUserId, null);
    assert.equal(defaultSeries.boards[1]?.teamAUserId, null);

    const clampedLow = createTeamSeries(harness.nk, "captain-a", {
      packId: "demo-elements",
      formatId: "demo-3on3",
      boardCount: 1,
    });
    assert.equal(clampedLow.boardCount, 2);

    const clampedHigh = createTeamSeries(harness.nk, "captain-a", {
      packId: "demo-elements",
      formatId: "demo-3on3",
      boardCount: 10,
    });
    assert.equal(clampedHigh.boardCount, 5);
  });

  it("joinTeamSeries fills Team A/B boards and launches K parallel 1v1 matches once full", () => {
    const harness = createMockNakama();

    assert.throws(
      () => getTeamSeries(harness.nk, "NOPE99"),
      /SERIES_NOT_FOUND/,
    );
    assert.throws(
      () =>
        joinTeamSeries(harness.nk, "u", {
          seriesCode: "NOPE99",
          team: "A",
          boardIndex: 0,
        }),
      /SERIES_NOT_FOUND/,
    );

    const series = createTeamSeries(harness.nk, "a0", {
      packId: "demo-elements",
      formatId: "demo-3on3",
      boardCount: 3,
    });

    assert.throws(
      () =>
        joinTeamSeries(harness.nk, "a1", {
          seriesCode: series.seriesCode,
          team: "A",
          boardIndex: 5,
        }),
      /INVALID_BOARD_INDEX/,
    );

    joinTeamSeries(harness.nk, "a1", {
      seriesCode: series.seriesCode,
      team: "A",
      boardIndex: 1,
    });
    joinTeamSeries(harness.nk, "a2", {
      seriesCode: series.seriesCode,
      team: "A",
      boardIndex: 2,
    });
    joinTeamSeries(harness.nk, "b0", {
      seriesCode: series.seriesCode,
      team: "B",
      boardIndex: 0,
    });
    const almostReady = joinTeamSeries(harness.nk, "b1", {
      seriesCode: series.seriesCode,
      team: "B",
      boardIndex: 1,
    });
    assert.equal(almostReady.status, "recruiting");
    assert.equal(harness.createdMatches.length, 0);

    // Final slot (Board 2 Team B) triggers K=3 parallel 1v1 match launches
    const running = joinTeamSeries(harness.nk, "b2", {
      seriesCode: series.seriesCode,
      team: "B",
      boardIndex: 2,
    });
    assert.equal(running.status, "running");
    assert.equal(harness.createdMatches.length, 3);

    for (let i = 0; i < 3; i++) {
      const board = running.boards[i]!;
      assert.ok(board.matchId !== null);
      const created = harness.createdMatches[i]!;
      assert.equal(created.matchId, board.matchId);
      assert.equal(created.params.seriesCode, series.seriesCode);
      assert.equal(created.params.boardIndex, i);
      assert.equal(created.params.roomCode, `${series.seriesCode}-B${i + 1}`);
      const seats = created.params.seats as Array<{
        teamId: string;
        userId: string;
      }>;
      assert.equal(seats.length, 2);
      assert.equal(seats[0]?.teamId, "A");
      assert.equal(seats[1]?.teamId, "B");
    }

    // Joining after launch is ignored
    assert.throws(
      () =>
        joinTeamSeries(harness.nk, "intruder", {
          seriesCode: series.seriesCode,
          team: "A",
          boardIndex: 0,
        }),
      /SERIES_ALREADY_STARTED/,
    );
    const afterRunning = joinTeamSeries(harness.nk, "a0", {
      seriesCode: series.seriesCode,
      team: "A",
      boardIndex: 0,
    });
    assert.equal(afterRunning.boards[0]?.teamAUserId, "a0");
    assert.equal(harness.createdMatches.length, 3);
  });

  it("reportTeamSeriesBoardResult clinches on majority and resolves 2-board draws cleanly", () => {
    const harness = createMockNakama();

    // 3-board series: majority is 2
    const s3 = createTeamSeries(harness.nk, "a0", {
      packId: "demo-elements",
      formatId: "demo-3on3",
      boardCount: 3,
    });
    for (const [uid, team, boardIndex] of [
      ["a1", "A", 1],
      ["a2", "A", 2],
      ["b0", "B", 0],
      ["b1", "B", 1],
      ["b2", "B", 2],
    ] as const) {
      joinTeamSeries(harness.nk, uid, {
        seriesCode: s3.seriesCode,
        team,
        boardIndex,
      });
    }

    reportTeamSeriesBoardResult(harness.nk, s3.seriesCode, 0, {
      reason: "shields",
      winningSeats: [0],
      losingSeats: [1],
    });
    let state3 = getTeamSeries(harness.nk, s3.seriesCode);
    assert.equal(state3.status, "running");
    assert.equal(state3.scoreA, 1);
    assert.equal(state3.scoreB, 0);
    assert.equal(state3.winnerTeam, null);

    // Duplicate report on already-decided board 0 is ignored
    reportTeamSeriesBoardResult(harness.nk, s3.seriesCode, 0, {
      reason: "shields",
      winningSeats: [1],
      losingSeats: [0],
    });
    state3 = getTeamSeries(harness.nk, s3.seriesCode);
    assert.equal(state3.scoreA, 1);
    assert.equal(state3.scoreB, 0);

    // Second win for A clinches early before board 2 finishes
    reportTeamSeriesBoardResult(harness.nk, s3.seriesCode, 1, {
      reason: "shields",
      winningSeats: [0],
      losingSeats: [1],
    });
    state3 = getTeamSeries(harness.nk, s3.seriesCode);
    assert.equal(state3.status, "finished");
    assert.equal(state3.scoreA, 2);
    assert.equal(state3.scoreB, 0);
    assert.equal(state3.winnerTeam, "A");
    assert.equal(state3.boards[2]?.winnerTeam, null);

    // 2-board series ending in 1-1 draw
    const s2 = createTeamSeries(harness.nk, "a0", {
      packId: "demo-elements",
      formatId: "demo-3on3",
      boardCount: 2,
    });
    joinTeamSeries(harness.nk, "a1", {
      seriesCode: s2.seriesCode,
      team: "A",
      boardIndex: 1,
    });
    joinTeamSeries(harness.nk, "b0", {
      seriesCode: s2.seriesCode,
      team: "B",
      boardIndex: 0,
    });
    joinTeamSeries(harness.nk, "b1", {
      seriesCode: s2.seriesCode,
      team: "B",
      boardIndex: 1,
    });

    reportTeamSeriesBoardResult(harness.nk, s2.seriesCode, 0, {
      reason: "ko",
      winningSeats: [0],
      losingSeats: [1],
    });
    reportTeamSeriesBoardResult(harness.nk, s2.seriesCode, 1, {
      reason: "ko",
      winningSeats: [1],
      losingSeats: [0],
    });
    const state2 = getTeamSeries(harness.nk, s2.seriesCode);
    assert.equal(state2.status, "finished");
    assert.equal(state2.scoreA, 1);
    assert.equal(state2.scoreB, 1);
    assert.equal(state2.winnerTeam, "draw");

    // 2-board series with board 0 draw + board 1 Team B win -> Team B wins overall
    const s2b = createTeamSeries(harness.nk, "a0", {
      packId: "demo-elements",
      formatId: "demo-3on3",
      boardCount: 2,
    });
    joinTeamSeries(harness.nk, "a1", {
      seriesCode: s2b.seriesCode,
      team: "A",
      boardIndex: 1,
    });
    joinTeamSeries(harness.nk, "b0", {
      seriesCode: s2b.seriesCode,
      team: "B",
      boardIndex: 0,
    });
    joinTeamSeries(harness.nk, "b1", {
      seriesCode: s2b.seriesCode,
      team: "B",
      boardIndex: 1,
    });

    reportTeamSeriesBoardResult(harness.nk, s2b.seriesCode, 0, {
      reason: "simultaneous",
      winningSeats: [],
      losingSeats: [0, 1],
    });
    reportTeamSeriesBoardResult(harness.nk, s2b.seriesCode, 1, {
      reason: "ko",
      winningSeats: [1],
      losingSeats: [0],
    });
    const state2b = getTeamSeries(harness.nk, s2b.seriesCode);
    assert.equal(state2b.status, "finished");
    assert.equal(state2b.scoreA, 0);
    assert.equal(state2b.scoreB, 1);
    assert.equal(state2b.winnerTeam, "B");
  });
});

describe("room and series safeguards", () => {
  const duel = { packId: "demo-elements", formatId: "demo-1v1" };
  const team = { ...duel, formatId: "demo-3on3", boardCount: 2 };
  afterEach(() => clearPackCacheForTests());
  it("validates format kinds, modes and integer counts", () => {
    const { nk } = createMockNakama();
    assert.throws(
      () => createPrivateRoom(nk, "a", "", team),
      /INVALID_FORMAT_KIND/,
    );
    assert.throws(() => createTeamSeries(nk, "a", duel), /INVALID_FORMAT_KIND/);
    assert.throws(
      () =>
        createPrivateRoom(nk, "a", "", {
          ...duel,
          roomMode: "invalid" as never,
        }),
      /INVALID_ROOM_MODE/,
    );
    for (const n of [NaN, Infinity, 1.2, "2" as never]) {
      assert.throws(
        () => createPrivateRoom(nk, "a", "", { ...duel, seatCount: n }),
        /INVALID_SEAT_COUNT/,
      );
      assert.throws(
        () => createTeamSeries(nk, "a", { ...team, boardCount: n }),
        /INVALID_BOARD_COUNT/,
      );
    }
  });
  it("limits views to authorized users and reveals only owned decks", () => {
    const h = createMockNakama();
    const { nk } = h;
    const { roomCode } = createPrivateRoom(nk, "a", "", duel);
    assert.throws(
      () => getPrivateRoomForViewer(nk, "x", roomCode),
      /NOT_ROOM_MEMBER/,
    );
    joinPrivateRoom(nk, "b", "", { roomCode });
    const view = getPrivateRoomForViewer(nk, "b", roomCode);
    assert.equal(view.seats[0]!.deckReady, true);
    assert.ok(!("deck" in view.seats[0]!));
    assert.ok(view.seats[1]!.deck);
    assert.equal(h.createdMatches[0]!.params.allowSpectators, false);
    const hot = createPrivateRoom(nk, "a", "", {
      ...duel,
      roomMode: "hotseat",
      allowSpectators: true,
    });
    assert.ok(
      getPrivateRoomForViewer(nk, "a", hot.roomCode).seats.every((s) => s.deck),
    );
    assert.ok(
      getPrivateRoomForViewer(nk, "x", hot.roomCode).seats.every(
        (s) => !("deck" in s),
      ),
    );
    assert.equal(h.createdMatches[1]!.params.allowSpectators, true);
  });
  it("retries collisions and overlapping joins without losing seats or duplicating launches", () => {
    const h = createMockNakama();
    const { nk } = h;
    const hash = nk.sha256Hash;
    let calls = 0;
    nk.sha256Hash = (value) => (++calls <= 2 ? "0".repeat(64) : hash(value));
    const original = createPrivateRoom(nk, "host", "", duel);
    const { roomCode } = createPrivateRoom(nk, "a", "", {
      ...duel,
      formatId: "demo-ffa",
      seatCount: 3,
    });
    assert.notEqual(roomCode, original.roomCode);
    assert.equal(getPrivateRoom(nk, original.roomCode).hostUserId, "host");
    assert.throws(
      () => joinPrivateRoom(nk, "b", "", { roomCode, seatIndex: NaN }),
      /SEAT_UNAVAILABLE/,
    );
    h.beforeStorageWrite = () => {
      delete h.beforeStorageWrite;
      joinPrivateRoom(nk, "c", "", { roomCode });
    };
    const launched = joinPrivateRoom(nk, "b", "", { roomCode });
    assert.deepEqual(
      launched.seats.map((s) => s.userId),
      ["a", "c", "b"],
    );
    assert.equal(launched.launchState, "launched");
    h.beforeStorageWrite = () => {
      delete h.beforeStorageWrite;
      joinPrivateRoom(nk, "b", "", original);
    };
    assert.ok(joinPrivateRoom(nk, "b", "", original).matchId);
    assert.equal(h.createdMatches.length, 2);
  });
  it("resets failed launches and guards rematch readiness, live matches and deck validity", () => {
    const h = createMockNakama();
    const { nk } = h;
    const { roomCode } = createPrivateRoom(nk, "a", "", duel);
    const rematch = () => rematchPrivateRoom(nk, "a", roomCode);
    assert.throws(rematch, /ROOM_NOT_READY/);
    const create = nk.matchCreate;
    nk.matchCreate = () => {
      assert.throws(rematch, /REMATCH_IN_PROGRESS/);
      throw new Error("launch failure");
    };
    assert.throws(
      () => joinPrivateRoom(nk, "b", "", { roomCode }),
      /launch failure/,
    );
    assert.equal(getPrivateRoom(nk, roomCode).launchState, "idle");
    nk.matchCreate = create;
    const match = joinPrivateRoom(nk, "b", "", { roomCode }).matchId!;
    h.setMatchSignal(match, () =>
      JSON.stringify({ revision: 0, gameOver: null }),
    );
    assert.throws(rematch, /MATCH_STILL_ACTIVE/);
    h.setMatchSignal(match, () =>
      JSON.stringify({ revision: 1, gameOver: {} }),
    );
    assert.notEqual(rematch().matchId, match);
    const entry = Array.from(h.storage.values())[0]!;
    const room = getPrivateRoom(nk, roomCode);
    room.seats[1]!.deck = { sections: {} };
    nk.storageWrite([{ ...entry, value: room }]);
    assert.throws(rematch, /INVALID_DECK/);
    assert.equal(h.createdMatches.length, 2);
  });
  it("falls back to the host deck when the second preset is invalid", () => {
    const { nk } = createMockNakama();
    loadPack(nk, duel.packId).manifest.presets[1]!.deck = { sections: {} };
    const room = createPrivateRoom(nk, "a", "", { ...duel, roomMode: "bot" });
    assert.deepEqual(room.seats[1]!.deck, room.seats[0]!.deck);
  });
  it("rejects team hijacks, duplicate slots and invalid coordinates", () => {
    const { nk } = createMockNakama();
    const { seriesCode } = createTeamSeries(nk, "a", team);
    const join = (id: string, t: "A" | "B", boardIndex: number) =>
      joinTeamSeries(nk, id, { seriesCode, team: t, boardIndex });
    assert.throws(
      () => getTeamSeriesForViewer(nk, "x", seriesCode),
      /NOT_SERIES_MEMBER/,
    );
    assert.throws(() => join("x", "C" as never, 0), /INVALID_TEAM/);
    for (const n of [NaN, -1, 0.5, 2, "0" as never])
      assert.throws(() => join("x", "B", n), /INVALID_BOARD_INDEX/);
    assert.throws(() => join("x", "A", 0), /SEAT_UNAVAILABLE/);
    assert.throws(() => join("a", "B", 0), /ALREADY_SEATED/);
    assert.throws(() => join("a", "A", 1), /ALREADY_SEATED/);
    join("a", "A", 0);
    join("b", "B", 0);
    const board = getTeamSeriesForViewer(nk, "b", seriesCode).boards[0]!;
    assert.ok(board.teamADeckReady && board.teamBDeckReady && board.teamBDeck);
    assert.ok(!("teamADeck" in board));
  });
  it("merges concurrent joins and reports, ignores stale matches and authorizes all board participants", () => {
    const h = createMockNakama();
    const { nk } = h;
    const { seriesCode } = createTeamSeries(nk, "a", {
      ...team,
      allowSpectators: true,
    });
    h.beforeStorageWrite = () => {
      delete h.beforeStorageWrite;
      joinTeamSeries(nk, "b", { seriesCode, team: "B", boardIndex: 0 });
    };
    joinTeamSeries(nk, "c", { seriesCode, team: "A", boardIndex: 1 });
    const win = { reason: "ko", winningSeats: [0], losingSeats: [1] };
    h.beforeStorageWrite = () => {
      if (h.createdMatches.length === 2) {
        delete h.beforeStorageWrite;
        reportTeamSeriesBoardResult(
          nk,
          seriesCode,
          0,
          win,
          h.createdMatches[0]!.matchId,
        );
      }
    };
    const result = joinTeamSeries(nk, "d", {
      seriesCode,
      team: "B",
      boardIndex: 1,
    });
    assert.equal(result.scoreA, 1);
    assert.equal(h.createdMatches.length, 2);
    assert.ok(
      getTeamSeriesForViewer(nk, "x", seriesCode).boards.every(
        (b) => !("teamADeck" in b || "teamBDeck" in b),
      ),
    );
    for (const m of h.createdMatches) {
      assert.equal(m.params.allowSpectators, true);
      assert.deepEqual(m.params.authorizedSpectatorUserIds, [
        "a",
        "b",
        "c",
        "d",
      ]);
    }
    reportTeamSeriesBoardResult(nk, seriesCode, 1, win, "stale");
    assert.equal(getTeamSeries(nk, seriesCode).scoreA, 1);
    reportTeamSeriesBoardResult(
      nk,
      seriesCode,
      1,
      win,
      result.boards[1]!.matchId!,
    );
    assert.equal(getTeamSeries(nk, seriesCode).winnerTeam, "A");
  });
  it("keeps simultaneous board completions", () => {
    const h = createMockNakama();
    const { nk } = h;
    const { seriesCode } = createTeamSeries(nk, "a", team);
    for (const [id, t, i] of [
      ["b", "B", 0],
      ["c", "A", 1],
      ["d", "B", 1],
    ] as const)
      joinTeamSeries(nk, id, { seriesCode, team: t, boardIndex: i });
    const win = { reason: "ko", winningSeats: [0], losingSeats: [1] };
    h.beforeStorageWrite = () => {
      delete h.beforeStorageWrite;
      reportTeamSeriesBoardResult(nk, seriesCode, 1, win);
    };
    reportTeamSeriesBoardResult(nk, seriesCode, 0, win);
    assert.equal(getTeamSeries(nk, seriesCode).scoreA, 2);
  });
  it("bounds reservation and join retries and propagates unrelated failures immediately", () => {
    const h = createMockNakama();
    const { nk } = h;
    const room = createPrivateRoom(nk, "host", "", duel);
    let attempts = 0;
    h.beforeStorageWrite = () => {
      attempts++;
      throw new Error("VERSION_CONFLICT");
    };
    assert.throws(() => createTeamSeries(nk, "a", team), /VERSION_CONFLICT/);
    assert.equal(attempts, 5);
    attempts = 0;
    assert.throws(() => joinPrivateRoom(nk, "b", "", room), /VERSION_CONFLICT/);
    assert.equal(attempts, 6);
    attempts = 0;
    h.beforeStorageWrite = () => {
      attempts++;
      throw new Error("storage offline");
    };
    assert.throws(() => joinPrivateRoom(nk, "b", "", room), /storage offline/);
    assert.equal(attempts, 1);
    assert.equal(h.createdMatches.length, 0);
  });
  it("rolls back status from launching when a board fails, preserves completed launches, and recovers on retry without duplicates", () => {
    const h = createMockNakama();
    const { nk } = h;
    const { seriesCode } = createTeamSeries(nk, "a", team);
    joinTeamSeries(nk, "b", { seriesCode, team: "B", boardIndex: 0 });
    joinTeamSeries(nk, "c", { seriesCode, team: "A", boardIndex: 1 });
    const create = nk.matchCreate;
    nk.matchCreate = (name, params) => {
      if (h.createdMatches.length) throw new Error("board launch failed");
      const id = create(name, params);
      h.setMatchSignal(id, () =>
        JSON.stringify({ revision: 0, gameOver: null }),
      );
      return id;
    };
    const join = () =>
      joinTeamSeries(nk, "d", { seriesCode, team: "B", boardIndex: 1 });
    assert.throws(join, /board launch failed/);
    const afterFail = getTeamSeries(nk, seriesCode);
    assert.equal(afterFail.status, "recruiting");
    assert.equal(afterFail.boards[0]!.matchId, h.createdMatches[0]!.matchId);
    assert.equal(afterFail.boards[1]!.matchId, null);
    assert.equal(h.createdMatches.length, 1);

    // Retrying while board 1 still fails does not duplicate board 0
    assert.throws(join, /board launch failed/);
    assert.equal(getTeamSeries(nk, seriesCode).status, "recruiting");
    assert.equal(h.createdMatches.length, 1);

    // Once matchCreate recovers, retry launches only board 1 and moves to running
    nk.matchCreate = create;
    const recovered = join();
    assert.equal(recovered.status, "running");
    assert.equal(recovered.boards[0]!.matchId, h.createdMatches[0]!.matchId);
    assert.equal(recovered.boards[1]!.matchId, h.createdMatches[1]!.matchId);
    assert.equal(h.createdMatches.length, 2);
  });

  it("handles shared-win [0,1] board ties, 4-board tie-breaks, preserves launched board decks on retry, and rolls back failed rematch", () => {
    const h = createMockNakama();
    const { nk } = h;
    const pack = loadPack(nk, "demo-elements");
    const ember = pack.manifest.presets[0]!.deck;
    const tide = pack.manifest.presets[1]!.deck;

    // 4-board team series: 2 wins A, 1 win B, 1 shared-win [0,1] draw -> Team A wins 2-1
    const s4 = createTeamSeries(nk, "a0", {
      packId: "demo-elements",
      formatId: "demo-3on3",
      boardCount: 4,
      deck: ember,
    });
    for (const [id, t, i] of [
      ["a1", "A", 1],
      ["a2", "A", 2],
      ["a3", "A", 3],
      ["b0", "B", 0],
      ["b1", "B", 1],
      ["b2", "B", 2],
      ["b3", "B", 3],
    ] as const) {
      joinTeamSeries(nk, id, {
        seriesCode: s4.seriesCode,
        team: t,
        boardIndex: i,
      });
    }
    reportTeamSeriesBoardResult(nk, s4.seriesCode, 0, {
      reason: "simultaneous",
      winningSeats: [0, 1],
      losingSeats: [],
    });
    let st4 = getTeamSeries(nk, s4.seriesCode);
    assert.equal(st4.boards[0]?.winnerTeam, "draw");
    assert.equal(st4.scoreA, 0);
    assert.equal(st4.scoreB, 0);
    assert.equal(st4.status, "running");

    reportTeamSeriesBoardResult(nk, s4.seriesCode, 1, {
      reason: "ko",
      winningSeats: [0],
      losingSeats: [1],
    });
    reportTeamSeriesBoardResult(nk, s4.seriesCode, 2, {
      reason: "ko",
      winningSeats: [0],
      losingSeats: [1],
    });
    // Still running because majority for 4 boards is 3
    assert.equal(getTeamSeries(nk, s4.seriesCode).status, "running");
    reportTeamSeriesBoardResult(nk, s4.seriesCode, 3, {
      reason: "ko",
      winningSeats: [1],
      losingSeats: [0],
    });
    st4 = getTeamSeries(nk, s4.seriesCode);
    assert.equal(st4.status, "finished");
    assert.equal(st4.scoreA, 2);
    assert.equal(st4.scoreB, 1);
    assert.equal(st4.winnerTeam, "A");

    // Partial launch failure preserves launched board 0's original deck even if a0 re-submits
    const s2 = createTeamSeries(nk, "a0", {
      packId: "demo-elements",
      formatId: "demo-3on3",
      boardCount: 2,
      deck: ember,
    });
    joinTeamSeries(nk, "b0", {
      seriesCode: s2.seriesCode,
      team: "B",
      boardIndex: 0,
    });
    joinTeamSeries(nk, "a1", {
      seriesCode: s2.seriesCode,
      team: "A",
      boardIndex: 1,
    });
    const origCreate = nk.matchCreate;
    let createCalls = 0;
    nk.matchCreate = (name, params) => {
      if (++createCalls === 2) throw new Error("board-1-down");
      const id = origCreate(name, params);
      h.setMatchSignal(id, () =>
        JSON.stringify({ revision: 0, gameOver: null }),
      );
      return id;
    };
    assert.throws(
      () =>
        joinTeamSeries(nk, "b1", {
          seriesCode: s2.seriesCode,
          team: "B",
          boardIndex: 1,
        }),
      /board-1-down/,
    );
    nk.matchCreate = origCreate;
    assert.throws(
      () =>
        joinTeamSeries(nk, "a0", {
          seriesCode: s2.seriesCode,
          team: "A",
          boardIndex: 0,
          deck: tide,
        }),
      /BOARD_ALREADY_LAUNCHED/,
    );
    const afterRejoin = joinTeamSeries(nk, "a0", {
      seriesCode: s2.seriesCode,
      team: "A",
      boardIndex: 0,
    });
    assert.equal(afterRejoin.status, "running");
    assert.deepEqual(afterRejoin.boards[0]?.teamADeck, ember);

    // Failed rematch rolls back launchState to idle while preserving previous matchId
    const room = createPrivateRoom(nk, "h0", "Host", duel);
    const started = joinPrivateRoom(nk, "g1", "Guest", {
      roomCode: room.roomCode,
    });
    const prevMatchId = started.matchId!;
    nk.matchCreate = () => {
      throw new Error("rematch-down");
    };
    assert.throws(
      () => rematchPrivateRoom(nk, "h0", room.roomCode),
      /rematch-down/,
    );
    const afterRematchFail = getPrivateRoom(nk, room.roomCode);
    assert.equal(afterRematchFail.launchState, "idle");
    assert.equal(afterRematchFail.matchId, prevMatchId);
    nk.matchCreate = origCreate;
    const recoveredRematch = rematchPrivateRoom(nk, "h0", room.roomCode);
    assert.equal(recoveredRematch.launchState, "launched");
    assert.notEqual(recoveredRematch.matchId, prevMatchId);

    // Case-insensitive roomCode + matchSignal malformed vs active rematch checks
    const lowerRoom = createPrivateRoom(nk, "h1", "Host 1", duel);
    const lowerJoined = joinPrivateRoom(nk, "g2", "Guest 2", {
      roomCode: lowerRoom.roomCode.toLowerCase(),
    });
    assert.equal(lowerJoined.launchState, "launched");
    assert.equal(
      getPrivateRoom(nk, lowerRoom.roomCode.toLowerCase()).roomCode,
      lowerRoom.roomCode,
    );

    // Active match signal blocks rematch
    h.setMatchSignal(lowerJoined.matchId!, () =>
      JSON.stringify({ revision: 2, gameOver: null }),
    );
    assert.throws(
      () => rematchPrivateRoom(nk, "h1", lowerRoom.roomCode.toLowerCase()),
      /MATCH_STILL_ACTIVE/,
    );

    // Malformed / non-JSON signal is safely ignored so rematch still succeeds
    h.setMatchSignal(lowerJoined.matchId!, () => "{not-valid-json");
    const rematchedAfterBadSignal = rematchPrivateRoom(
      nk,
      "h1",
      lowerRoom.roomCode.toLowerCase(),
    );
    assert.equal(rematchedAfterBadSignal.launchState, "launched");
    assert.notEqual(rematchedAfterBadSignal.matchId, lowerJoined.matchId);

    // Case-insensitive team series code lookup & join
    const lowerSeries = createTeamSeries(nk, "sa0", team);
    const joinedLowerSeries = joinTeamSeries(nk, "sb0", {
      seriesCode: lowerSeries.seriesCode.toLowerCase(),
      team: "B",
      boardIndex: 0,
    });
    assert.equal(joinedLowerSeries.boards[0]?.teamBUserId, "sb0");
    assert.equal(
      getTeamSeries(nk, lowerSeries.seriesCode.toLowerCase()).seriesCode,
      lowerSeries.seriesCode,
    );
  });

  it("preserves custom decks across partial launch rollbacks without presets and guards invalid board reports", () => {
    const h = createMockNakama({ includeDemoElements: false });
    const { nk } = h;
    const customDeck = { sections: { main: ["NP-1"] } };
    h.registerVirtualPack({
      manifest: {
        schema: "tcg-pack-manifest-1",
        packId: "no-preset-series",
        packVersion: "1.0.0",
        engineCompat: {
          protocolVersion: "tcg-platform-v1",
          minSdkVersion: "1.0.0",
        },
        name: { en: "No Preset Pack" },
        locales: ["en"],
        defaultLocale: "en",
        formats: [
          {
            formatId: "np-1v1",
            name: { en: "NP 1v1" },
            seatCount: 2,
            turnSchedule: "alternating_seat",
            roomKind: "single_table",
            deckRules: {
              sections: [
                {
                  sectionId: "main",
                  label: { en: "Main" },
                  minCards: 1,
                  maxCards: 4,
                  maxCopiesPerCard: 4,
                  allowedCardTypes: ["unit"],
                },
              ],
            },
            banlist: {},
          },
          {
            formatId: "np-series",
            name: { en: "NP Series" },
            seatCount: 2,
            turnSchedule: "alternating_seat",
            roomKind: "team_series",
            parallelBoards: 2,
            deckRules: {
              sections: [
                {
                  sectionId: "main",
                  label: { en: "Main" },
                  minCards: 1,
                  maxCards: 4,
                  maxCopiesPerCard: 4,
                  allowedCardTypes: ["unit"],
                },
              ],
            },
            banlist: {},
          },
        ],
        presets: [],
        cardFiles: ["cards.json"],
        boardFile: "board.json",
        rulesEntry: "rules.ts",
      },
      board: { layoutMode: "1v1", cardZones: [] },
      catalog: {
        packId: "no-preset-series",
        packVersion: "1.0.0",
        cards: {
          "NP-1": {
            cardId: "NP-1",
            setId: "S1",
            name: { en: "Unit" },
            cardType: "unit",
            colors: ["blue"],
            cost: 1,
            stats: { ap: 1, hp: 1 },
            traits: [],
            keywords: [],
          },
        },
      },
      rulesSource: `
        var k = sdk.kernel;
        exports.default = {
          packId: "no-preset-series",
          packVersion: "1.0.0",
          boardTopology: { layoutMode: "1v1", cardZones: [] },
          validateDeck: function(deck, format, cat) {
            return k.validateDeckAgainstFormat(deck, format, cat);
          },
          createInitialState: function() { return k.ok({}); },
          dispatch: function(s) { return k.ok({ state: s, events: [], gameOver: null }); },
          projectForSeat: function() { return {}; },
          queryLegalActions: function() { return null; },
          extractClockFacts: function() { return { terminal: false, turnNumber: 1, turnOwnerSeats: [0], decisionSeats: [], turnClockRunning: true, decisionClockRunning: false }; }
        };
      `,
    });

    // Private room retry preserves custom inline deck when no deck params are re-sent
    const npRoom = createPrivateRoom(nk, "h0", "Host", {
      packId: "no-preset-series",
      formatId: "np-1v1",
      deck: customDeck,
    });
    const origCreate = nk.matchCreate;
    nk.matchCreate = () => {
      throw new Error("room-launch-down");
    };
    assert.throws(
      () =>
        joinPrivateRoom(nk, "g1", "Guest", {
          roomCode: npRoom.roomCode,
          deck: customDeck,
        }),
      /room-launch-down/,
    );
    nk.matchCreate = origCreate;
    const recoveredRoom = joinPrivateRoom(nk, "g1", "Guest", {
      roomCode: npRoom.roomCode,
    });
    assert.equal(recoveredRoom.launchState, "launched");
    assert.deepEqual(recoveredRoom.seats[1]?.deck, customDeck);

    // Team series partial launch failure preserves custom decks on both launched & unlaunched boards when retrying without deck params
    const npSeries = createTeamSeries(nk, "sa0", {
      packId: "no-preset-series",
      formatId: "np-series",
      boardCount: 2,
      deck: customDeck,
    });
    joinTeamSeries(nk, "sb0", {
      seriesCode: npSeries.seriesCode,
      team: "B",
      boardIndex: 0,
      deck: customDeck,
    });
    joinTeamSeries(nk, "sa1", {
      seriesCode: npSeries.seriesCode,
      team: "A",
      boardIndex: 1,
      deck: customDeck,
    });
    let calls = 0;
    nk.matchCreate = (name, params) => {
      if (++calls === 2) throw new Error("board1-down");
      const id = origCreate(name, params);
      h.setMatchSignal(id, () =>
        JSON.stringify({ revision: 0, gameOver: null }),
      );
      return id;
    };
    assert.throws(
      () =>
        joinTeamSeries(nk, "sb1", {
          seriesCode: npSeries.seriesCode,
          team: "B",
          boardIndex: 1,
          deck: customDeck,
        }),
      /board1-down/,
    );

    // Invalid board reports and unlaunched-board reports during recruiting rollback are ignored
    reportTeamSeriesBoardResult(nk, npSeries.seriesCode, -1, {
      reason: "ko",
      winningSeats: [0],
      losingSeats: [1],
    });
    reportTeamSeriesBoardResult(nk, npSeries.seriesCode, 1.5, {
      reason: "ko",
      winningSeats: [0],
      losingSeats: [1],
    });
    reportTeamSeriesBoardResult(nk, npSeries.seriesCode, 1, {
      reason: "ko",
      winningSeats: [0],
      losingSeats: [1],
    });
    reportTeamSeriesBoardResult(nk, npSeries.seriesCode, 0, {
      reason: "ko",
      winningSeats: null as never,
      losingSeats: [1],
    });
    assert.equal(getTeamSeries(nk, npSeries.seriesCode).scoreA, 0);

    // Retrying via already-launched board 0 without deck args succeeds once matchCreate recovers
    nk.matchCreate = origCreate;
    const recoveredSeries = joinTeamSeries(nk, "sa0", {
      seriesCode: npSeries.seriesCode,
      team: "A",
      boardIndex: 0,
    });
    assert.equal(recoveredSeries.status, "running");
    assert.ok(recoveredSeries.boards[1]?.matchId !== null);
  });

  it("cleans up orphan matches when finishLaunch CAS fails, resolves non-sequential seatIndex joins, and enforces strict expectedMatchId", () => {
    const h = createMockNakama();
    const { nk } = h;
    const duel = { packId: "demo-elements", formatId: "demo-1v1" };

    // 1. finishLaunch CAS failure calls abort_unjoined on created match and rolls back launchState
    const room = createPrivateRoom(nk, "h0", "Host", duel);
    const signals: string[] = [];
    const origWrite = nk.storageWrite;
    let writeCount = 0;
    nk.storageWrite = (writes) => {
      writeCount++;
      if (writeCount === 2 && writes[0]?.collection === "tcg_rooms") {
        throw new Error("storage check failed");
      }
      return origWrite(writes);
    };
    const origSignal = nk.matchSignal;
    nk.matchSignal = (id, data) => {
      signals.push(`${id}:${data}`);
      return "";
    };
    assert.throws(
      () => joinPrivateRoom(nk, "g1", "Guest", { roomCode: room.roomCode }),
      /storage check failed/,
    );
    nk.storageWrite = origWrite;
    nk.matchSignal = origSignal;
    assert.equal(signals.length, 1);
    assert.match(signals[0]!, /:abort_unjoined$/);
    assert.equal(getPrivateRoom(nk, room.roomCode).launchState, "idle");

    // 2. joinPrivateRoom matches slot by s.seatIndex for non-sequential seat indices [1, 3]
    const nonSeq = createPrivateRoom(nk, "h1", "Host", duel);
    const key = Array.from(h.storage.keys()).find((k) =>
      k.endsWith(`::tcg_rooms::${nonSeq.roomCode}`),
    )!;
    const stored = h.storage.get(key)!;
    const val = stored.value as {
      seats: Array<{ seatIndex: number; userId: string | null }>;
    };
    val.seats[0]!.seatIndex = 1;
    val.seats[1]!.seatIndex = 3;
    assert.throws(
      () =>
        joinPrivateRoom(nk, "g2", "Guest", {
          roomCode: nonSeq.roomCode,
          seatIndex: 0,
        }),
      /SEAT_UNAVAILABLE/,
    );
    const joinedNonSeq = joinPrivateRoom(nk, "g2", "Guest", {
      roomCode: nonSeq.roomCode,
      seatIndex: 3,
    });
    assert.equal(joinedNonSeq.launchState, "launched");
    assert.equal(joinedNonSeq.seats[1]?.userId, "g2");

    // 3. reportTeamSeriesBoardResult rejects expectedMatchId when board.matchId is null
    const series = createTeamSeries(nk, "a0", {
      packId: "demo-elements",
      formatId: "demo-3on3",
      boardCount: 2,
    });
    const skey = Array.from(h.storage.keys()).find((k) =>
      k.endsWith(`::tcg_team_series::${series.seriesCode}`),
    )!;
    const sObj = h.storage.get(skey)!;
    const sVal = sObj.value as {
      status: string;
      boards: Array<{ matchId: string | null }>;
    };
    sVal.status = "running";
    reportTeamSeriesBoardResult(
      nk,
      series.seriesCode,
      0,
      { reason: "ko", winningSeats: [0], losingSeats: [1] },
      "stale-match",
    );
    assert.equal(getTeamSeries(nk, series.seriesCode).scoreA, 0);
    sVal.boards[0]!.matchId = "real-match-0";
    reportTeamSeriesBoardResult(
      nk,
      series.seriesCode,
      0,
      { reason: "ko", winningSeats: [0], losingSeats: [1] },
      "real-match-0",
    );
    assert.equal(getTeamSeries(nk, series.seriesCode).scoreA, 1);
  });

  it("recovers expired series board matches, aborts orphan launches on CAS failure, and bounds SERIES_CAS_RETRIES to 8", () => {
    const h = createMockNakama();
    const nk = h.nk;

    // 1. Expired/terminal board matchId is replaced on re-launch in joinTeamSeries
    const s1 = createTeamSeries(nk, "a0", {
      packId: "demo-elements",
      formatId: "demo-3on3",
      boardCount: 2,
    });
    joinTeamSeries(nk, "b0", {
      seriesCode: s1.seriesCode,
      team: "B",
      boardIndex: 0,
    });
    joinTeamSeries(nk, "a1", {
      seriesCode: s1.seriesCode,
      team: "A",
      boardIndex: 1,
    });
    // Mark board 0 already pre-populated with a stale/terminal matchId before full launch
    const s1Key = Array.from(h.storage.keys()).find((k) =>
      k.endsWith(`::tcg_team_series::${s1.seriesCode}`),
    )!;
    const s1Obj = h.storage.get(s1Key)!;
    const s1Val = s1Obj.value as {
      boards: Array<{ matchId: string | null }>;
    };
    s1Val.boards[0]!.matchId = "dead-orphan-match";
    const launched = joinTeamSeries(nk, "b1", {
      seriesCode: s1.seriesCode,
      team: "B",
      boardIndex: 1,
    });
    assert.equal(launched.status, "running");
    assert.notEqual(launched.boards[0]?.matchId, "dead-orphan-match");
    assert.ok(launched.boards[0]?.matchId);
    assert.ok(launched.boards[1]?.matchId);

    // 2. Orphan abort when updateSeries storageWrite fails after matchCreate
    const s2 = createTeamSeries(nk, "h0", {
      packId: "demo-elements",
      formatId: "demo-3on3",
      boardCount: 2,
    });
    joinTeamSeries(nk, "g0", {
      seriesCode: s2.seriesCode,
      team: "B",
      boardIndex: 0,
    });
    joinTeamSeries(nk, "h1", {
      seriesCode: s2.seriesCode,
      team: "A",
      boardIndex: 1,
    });
    const abortedSignals: string[] = [];
    const origCreate = nk.matchCreate;
    nk.matchCreate = (name, params) => {
      const id = origCreate(name, params);
      h.setMatchSignal(id, (payload) => {
        abortedSignals.push(`${id}:${payload}`);
        return JSON.stringify({ revision: 0, gameOver: null });
      });
      return id;
    };
    const origWrite = nk.storageWrite;
    nk.storageWrite = (writes) => {
      const val = writes[0]?.value as
        | { status?: string; boards?: Array<{ matchId: string | null }> }
        | undefined;
      if (
        val?.status === "launching" &&
        Array.isArray(val.boards) &&
        val.boards.some((b) => b.matchId !== null)
      ) {
        throw new Error("storage down on board persist");
      }
      return origWrite(writes);
    };
    assert.throws(
      () =>
        joinTeamSeries(nk, "g1", {
          seriesCode: s2.seriesCode,
          team: "B",
          boardIndex: 1,
        }),
      /storage down on board persist/,
    );
    nk.storageWrite = origWrite;
    nk.matchCreate = origCreate;
    assert.ok(abortedSignals.length >= 1);
    assert.equal(
      abortedSignals.some((s) => s.includes("abort_unjoined")),
      true,
    );

    // 3. reportTeamSeriesBoardResult CAS retry ceiling (8 attempts: 7 conflicts pass, 8 conflicts fail)
    const s3 = createTeamSeries(nk, "r-a0", {
      packId: "demo-elements",
      formatId: "demo-3on3",
      boardCount: 2,
    });
    joinTeamSeries(nk, "r-b0", {
      seriesCode: s3.seriesCode,
      team: "B",
      boardIndex: 0,
    });
    joinTeamSeries(nk, "r-a1", {
      seriesCode: s3.seriesCode,
      team: "A",
      boardIndex: 1,
    });
    const s3Running = joinTeamSeries(nk, "r-b1", {
      seriesCode: s3.seriesCode,
      team: "B",
      boardIndex: 1,
    });

    let conflictsLeft = 7;
    nk.storageWrite = (writes) => {
      if (conflictsLeft > 0) {
        conflictsLeft--;
        throw new Error("version check failed");
      }
      return origWrite(writes);
    };
    reportTeamSeriesBoardResult(
      nk,
      s3.seriesCode,
      0,
      { reason: "ko", winningSeats: [0], losingSeats: [1] },
      s3Running.boards[0]!.matchId!,
    );
    assert.equal(getTeamSeries(nk, s3.seriesCode).scoreA, 1);

    conflictsLeft = 8;
    assert.throws(
      () =>
        reportTeamSeriesBoardResult(
          nk,
          seriesCodeForRetry(s3.seriesCode),
          1,
          { reason: "ko", winningSeats: [0], losingSeats: [1] },
          s3Running.boards[1]!.matchId!,
        ),
      /Concurrent update conflict|version check failed/,
    );
    nk.storageWrite = origWrite;
  });

  it("recovers stale launching rooms/series past STALE_LAUNCH_TTL_MS, relaunches vanished series boards, and counts CAS retries", () => {
    resetRoomServiceMetricsForTests();
    const h = createMockNakama();
    const nk = h.nk;

    // 1. Private room stale launching recovery in rematchPrivateRoom & joinPrivateRoom
    const room = createPrivateRoom(nk, "h1", "Host", {
      packId: "demo-elements",
      formatId: "demo-1v1",
    });
    const launched = joinPrivateRoom(nk, "g1", "Guest", {
      roomCode: room.roomCode,
    });
    assert.equal(launched.launchState, "launched");

    const rKey = Array.from(h.storage.keys()).find((k) =>
      k.endsWith(`::tcg_rooms::${room.roomCode}`),
    )!;
    const rVal = h.storage.get(rKey)!.value as {
      launchState?: string;
      launchingAtMs?: number;
      matchId: string | null;
    };
    const origNow = Date.now;
    let fakeNow = 10_000_000;
    Date.now = () => fakeNow;
    try {
      rVal.launchState = "launching";
      rVal.launchingAtMs = fakeNow - 2_000;
      // Active < 15s launch still rejects rematch
      assert.throws(
        () => rematchPrivateRoom(nk, "h1", room.roomCode),
        /REMATCH_IN_PROGRESS/,
      );

      // Aged past STALE_LAUNCH_TTL_MS recovers cleanly
      fakeNow += STALE_LAUNCH_TTL_MS + 500;
      const rematched = rematchPrivateRoom(nk, "h1", room.roomCode);
      assert.equal(rematched.launchState, "launched");
      assert.notEqual(rematched.matchId, launched.matchId);

      // Stale joinPrivateRoom recovery when matchId is null
      rVal.matchId = null;
      rVal.launchState = "launching";
      rVal.launchingAtMs = fakeNow - STALE_LAUNCH_TTL_MS - 100;
      const recoveredJoin = joinPrivateRoom(nk, "g1", "Guest", {
        roomCode: room.roomCode,
      });
      assert.equal(recoveredJoin.launchState, "launched");
      assert.ok(recoveredJoin.matchId);
    } finally {
      Date.now = origNow;
    }

    // 2. Team series stale launching recovery & post-restart recoverTeamSeries
    const s = createTeamSeries(nk, "sa0", {
      packId: "demo-elements",
      formatId: "demo-3on3",
      boardCount: 2,
    });
    joinTeamSeries(nk, "sb0", {
      seriesCode: s.seriesCode,
      team: "B",
      boardIndex: 0,
    });
    joinTeamSeries(nk, "sa1", {
      seriesCode: s.seriesCode,
      team: "A",
      boardIndex: 1,
    });
    const origMatchCreate = nk.matchCreate;
    nk.matchCreate = (name, params) => {
      const id = origMatchCreate(name, params);
      h.setMatchSignal(id, () =>
        JSON.stringify({ revision: 0, gameOver: null }),
      );
      return id;
    };
    const running = joinTeamSeries(nk, "sb1", {
      seriesCode: s.seriesCode,
      team: "B",
      boardIndex: 1,
    });
    assert.equal(running.status, "running");

    // Finish board 0, then simulate container restart wiping board 1's match signal
    reportTeamSeriesBoardResult(
      nk,
      s.seriesCode,
      0,
      { reason: "ko", winningSeats: [0], losingSeats: [1] },
      running.boards[0]!.matchId!,
    );
    h.setMatchSignal(running.boards[1]!.matchId!, () => {
      throw new Error("Match not found");
    });

    const recoveredSeries = recoverTeamSeries(nk, "sa1", s.seriesCode);
    assert.equal(recoveredSeries.status, "running");
    assert.equal(recoveredSeries.scoreA, 1);
    assert.equal(
      recoveredSeries.boards[0]?.matchId,
      running.boards[0]?.matchId,
    );
    assert.notEqual(
      recoveredSeries.boards[1]?.matchId,
      running.boards[1]?.matchId,
    );

    // 3. Verify CAS retry counter tracks contention
    const beforeMetrics = getRoomServiceMetrics().casRetries;
    const origWrite = nk.storageWrite;
    let conflicts = 4;
    nk.storageWrite = (writes) => {
      if (conflicts > 0) {
        conflicts--;
        throw new Error("version check failed");
      }
      return origWrite(writes);
    };
    reportTeamSeriesBoardResult(
      nk,
      s.seriesCode,
      1,
      { reason: "ko", winningSeats: [0], losingSeats: [1] },
      recoveredSeries.boards[1]!.matchId!,
    );
    nk.storageWrite = origWrite;
    assert.equal(getRoomServiceMetrics().casRetries - beforeMetrics, 4);
  });

  it("recovers stale launching and running series via recoverTeamSeries from non-board0-A caller and finalizes completed boards", () => {
    resetRoomServiceMetricsForTests();
    const h = createMockNakama();
    const nk = h.nk;

    const origMatchCreate = nk.matchCreate;
    nk.matchCreate = (name, params) => {
      const id = origMatchCreate(name, params);
      h.setMatchSignal(id, () =>
        JSON.stringify({ revision: 0, gameOver: null }),
      );
      return id;
    };

    const s = createTeamSeries(nk, "sa0", {
      packId: "demo-elements",
      formatId: "demo-3on3",
      boardCount: 2,
    });
    joinTeamSeries(nk, "sb0", {
      seriesCode: s.seriesCode,
      team: "B",
      boardIndex: 0,
    });
    joinTeamSeries(nk, "sa1", {
      seriesCode: s.seriesCode,
      team: "A",
      boardIndex: 1,
    });

    // Put series in stale "launching" with all 4 seats occupied, then recover as sb1 (not Board 0 Team A!)
    const sKey = Array.from(h.storage.keys()).find((k) =>
      k.endsWith(`::tcg_team_series::${s.seriesCode}`),
    )!;
    const origNow = Date.now;
    let fakeNow = 20_000_000;
    Date.now = () => fakeNow;
    let launched: ReturnType<typeof recoverTeamSeries>;
    try {
      const runningInit = joinTeamSeries(nk, "sb1", {
        seriesCode: s.seriesCode,
        team: "B",
        boardIndex: 1,
      });
      assert.equal(runningInit.status, "running");

      const stored = h.storage.get(sKey)!.value as {
        status: string;
        launchingAtMs?: number;
        boards: Array<{ matchId: string | null }>;
      };
      stored.status = "launching";
      stored.launchingAtMs = fakeNow - STALE_LAUNCH_TTL_MS - 250;
      for (const b of stored.boards) b.matchId = null;

      assert.throws(
        () => recoverTeamSeries(nk, "intruder", s.seriesCode),
        /SERIES_ALREADY_STARTED/,
      );

      launched = recoverTeamSeries(nk, "sb1", s.seriesCode);
      assert.equal(launched.status, "running");
      assert.ok(launched.boards[0]?.matchId);
      assert.ok(launched.boards[1]?.matchId);
      assert.equal(getRoomServiceMetrics().staleLaunchRecoveries, 1);
    } finally {
      Date.now = origNow;
    }

    // Board 0 finished terminally via matchSignal while unreported, Board 1 vanished -> recoverTeamSeries finalizes Board 0 & relaunches Board 1 only
    const b0MatchId = launched.boards[0]!.matchId!;
    const b1MatchId = launched.boards[1]!.matchId!;
    h.setMatchSignal(b0MatchId, () =>
      JSON.stringify({
        revision: 4,
        gameOver: { reason: "ko", winningSeats: [0], losingSeats: [1] },
      }),
    );
    h.setMatchSignal(b1MatchId, () => {
      throw new Error("Match not found");
    });

    const afterHalf = recoverTeamSeries(nk, "sb1", s.seriesCode);
    assert.equal(afterHalf.status, "running");
    assert.equal(afterHalf.scoreA, 1);
    assert.equal(afterHalf.boards[0]?.winnerTeam, "A");
    assert.equal(afterHalf.boards[0]?.matchId, b0MatchId);
    assert.notEqual(afterHalf.boards[1]?.matchId, b1MatchId);
    assert.equal(getRoomServiceMetrics().seriesRestartRecoveries, 1);

    // Board 1 finishes terminally via matchSignal -> recoverTeamSeries finalizes series without launching anything
    const relaunchedB1 = afterHalf.boards[1]!.matchId!;
    const countBeforeFinal = h.createdMatches.length;
    h.setMatchSignal(relaunchedB1, () =>
      JSON.stringify({
        revision: 6,
        gameOver: { reason: "ko", winningSeats: [0], losingSeats: [1] },
      }),
    );
    const finalized = recoverTeamSeries(nk, "sb1", s.seriesCode);
    assert.equal(finalized.status, "finished");
    assert.equal(finalized.scoreA, 2);
    assert.equal(finalized.winnerTeam, "A");
    assert.equal(h.createdMatches.length, countBeforeFinal);
  });

  it("emits series_recovered structured log and prunes stale rooms/series safely with cursor pagination and CAS conflict tolerance", () => {
    const h = createMockNakama();
    const nk = h.nk;
    const logger = createMockLogger();

    const origMatchCreate = nk.matchCreate;
    nk.matchCreate = (name, params) => {
      const id = origMatchCreate(name, params);
      h.setMatchSignal(id, () =>
        JSON.stringify({ revision: 1, gameOver: null }),
      );
      return id;
    };

    // 1. Structured series_recovered log
    const s = createTeamSeries(nk, "la0", {
      packId: "demo-elements",
      formatId: "demo-3on3",
      boardCount: 2,
    });
    joinTeamSeries(nk, "lb0", {
      seriesCode: s.seriesCode,
      team: "B",
      boardIndex: 0,
    });
    joinTeamSeries(nk, "la1", {
      seriesCode: s.seriesCode,
      team: "A",
      boardIndex: 1,
    });
    const running = joinTeamSeries(nk, "lb1", {
      seriesCode: s.seriesCode,
      team: "B",
      boardIndex: 1,
    });
    h.setMatchSignal(running.boards[1]!.matchId!, () => {
      throw new Error("Match not found");
    });
    recoverTeamSeries(nk, "lb1", s.seriesCode, logger);
    assert.ok(
      logger.entries.some(
        (e) =>
          e.level === "info" &&
          String(e.args[0]).includes("series_recovered") &&
          String(e.args[1]).includes(s.seriesCode),
      ),
    );

    // 2. pruneStaleRoomsAndSeries across >100 live/expired rooms + CAS conflict preservation
    const nowMs = 100_000_000;
    const sysUid = "00000000-0000-0000-0000-000000000000";
    for (let i = 0; i < 105; i++) {
      const code = `0LIVE${String(i).padStart(3, "0")}`;
      nk.storageWrite([
        {
          collection: "tcg_rooms",
          key: code,
          userId: sysUid,
          value: {
            roomCode: code,
            packId: "demo-elements",
            formatId: "demo-1v1",
            roomMode: "multiplayer",
            hostUserId: "u0",
            seats: [],
            matchId: null,
            createdAtMs: nowMs - 1_000,
          },
          permissionRead: 0,
          permissionWrite: 0,
        },
      ]);
    }
    for (let i = 0; i < 3; i++) {
      const code = `ZOLD${i}`;
      nk.storageWrite([
        {
          collection: "tcg_rooms",
          key: code,
          userId: sysUid,
          value: {
            roomCode: code,
            packId: "demo-elements",
            formatId: "demo-1v1",
            roomMode: "multiplayer",
            hostUserId: "u0",
            seats: [],
            matchId: i === 2 ? "live-room-match" : null,
            createdAtMs: nowMs - DEFAULT_FINISHED_ROOM_TTL_MS - 1_000,
          },
          permissionRead: 0,
          permissionWrite: 0,
        },
      ]);
    }
    h.setMatchSignal("live-room-match", () =>
      JSON.stringify({ revision: 1, gameOver: null }),
    );
    // Expired finished series + active running series
    nk.storageWrite([
      {
        collection: "tcg_team_series",
        key: "ZSERFIN",
        userId: sysUid,
        value: {
          seriesCode: "ZSERFIN",
          packId: "demo-elements",
          formatId: "demo-3on3",
          hostUserId: "u0",
          boardCount: 2,
          boards: [],
          status: "finished",
          scoreA: 2,
          scoreB: 0,
          winnerTeam: "A",
          createdAtMs: nowMs - DEFAULT_FINISHED_ROOM_TTL_MS - 1_000,
        },
        permissionRead: 0,
        permissionWrite: 0,
      },
      {
        collection: "tcg_team_series",
        key: "ZSERRUN",
        userId: sysUid,
        value: {
          seriesCode: "ZSERRUN",
          packId: "demo-elements",
          formatId: "demo-3on3",
          hostUserId: "u0",
          boardCount: 2,
          boards: [],
          status: "running",
          scoreA: 0,
          scoreB: 0,
          winnerTeam: null,
          createdAtMs: nowMs - DEFAULT_ABANDONED_ROOM_TTL_MS - 999_999,
        },
        permissionRead: 0,
        permissionWrite: 0,
      },
    ]);

    // First sweep with maxDeletes=1 prunes ZOLD0, preserves live room & running series, and supports roomCursor resume
    const sweep1 = pruneStaleRoomsAndSeries(nk, nowMs, {
      maxDeletes: 1,
      maxScanPages: 5,
    });
    assert.equal(sweep1.deletedRooms, 1);
    assert.equal(getPrivateRoom(nk, "ZOLD1").roomCode, "ZOLD1");

    // Simulate concurrent modification (version conflict) on ZOLD1 while ZSERFIN still deletes cleanly
    const origDelete = nk.storageDelete;
    nk.storageDelete = (reqs) => {
      if (reqs.some((r) => r.key === "ZOLD1")) {
        throw new Error("Storage delete rejected: version check failed");
      }
      return origDelete(reqs);
    };
    const sweep2 = pruneStaleRoomsAndSeries(nk, nowMs, {
      maxDeletes: MAX_OPS_PRUNE_DELETES,
      maxScanPages: 5,
    });
    nk.storageDelete = origDelete;
    assert.equal(sweep2.deletedRooms, 0);
    assert.equal(sweep2.deletedSeries, 1);
    assert.equal(getPrivateRoom(nk, "ZOLD1").roomCode, "ZOLD1");
    assert.equal(getPrivateRoom(nk, "ZOLD2").roomCode, "ZOLD2");
    assert.equal(getTeamSeries(nk, "ZSERRUN").status, "running");
  });

  it("uses updatedAtMs activity TTL for pruning and tracks casExhaustions + cas_exhausted telemetry", () => {
    resetRoomServiceMetricsForTests();
    const h = createMockNakama();
    const logger = createMockLogger();
    const nowMs = 5_000_000_000;

    // Seed old-created rooms/series with fresh updatedAtMs vs legacy without updatedAtMs
    h.nk.storageWrite([
      {
        collection: "tcg_rooms",
        key: "ZACTV1",
        userId: "00000000-0000-0000-0000-000000000000",
        value: {
          roomCode: "ZACTV1",
          packId: "demo-elements",
          formatId: "demo-1v1",
          roomMode: "multiplayer",
          hostUserId: "h1",
          seats: [],
          matchId: "dead-1",
          createdAtMs: nowMs - DEFAULT_FINISHED_ROOM_TTL_MS - 10_000,
          updatedAtMs: nowMs - 1_000,
        },
      },
      {
        collection: "tcg_team_series",
        key: "ZACTS1",
        userId: "00000000-0000-0000-0000-000000000000",
        value: {
          seriesCode: "ZACTS1",
          packId: "demo-elements",
          formatId: "demo-3on3",
          hostUserId: "h1",
          boardCount: 2,
          boards: [],
          status: "finished",
          scoreA: 2,
          scoreB: 0,
          winnerTeam: "A",
          createdAtMs: nowMs - DEFAULT_FINISHED_ROOM_TTL_MS - 10_000,
          updatedAtMs: nowMs - 1_000,
        },
      },
      {
        collection: "tcg_team_series",
        key: "ZOLDS1",
        userId: "00000000-0000-0000-0000-000000000000",
        value: {
          seriesCode: "ZOLDS1",
          packId: "demo-elements",
          formatId: "demo-3on3",
          hostUserId: "h1",
          boardCount: 2,
          boards: [],
          status: "finished",
          scoreA: 2,
          scoreB: 0,
          winnerTeam: "A",
          createdAtMs: nowMs - DEFAULT_FINISHED_ROOM_TTL_MS - 10_000,
        },
      },
    ]);

    const sweep = pruneStaleRoomsAndSeries(h.nk, nowMs, {
      maxDeletes: MAX_OPS_PRUNE_DELETES,
      maxScanPages: 5,
    });
    assert.equal(sweep.deletedRooms, 0);
    assert.equal(sweep.deletedSeries, 1);
    assert.equal(getPrivateRoom(h.nk, "ZACTV1").roomCode, "ZACTV1");
    assert.equal(getTeamSeries(h.nk, "ZACTS1").seriesCode, "ZACTS1");
    assert.throws(() => getTeamSeries(h.nk, "ZOLDS1"), /SERIES_NOT_FOUND/);

    // Verify joinPrivateRoom hoists resolveSeatDeck outside CAS retries
    const room = createPrivateRoom(h.nk, "h1", "Alice", {
      packId: "demo-elements",
      formatId: "demo-1v1",
      roomMode: "multiplayer",
    });
    const origWrite = h.nk.storageWrite;
    let joinWrites = 0;
    h.nk.storageWrite = (reqs) => {
      if (reqs[0]?.collection === "tcg_rooms" && joinWrites < 2) {
        joinWrites++;
        throw new Error("version check failed");
      }
      return origWrite(reqs);
    };
    const origRead = h.nk.fileRead;
    let packIndexReads = 0;
    clearPackCacheForTests();
    h.nk.fileRead = (p) => {
      if (p === "packs/index.json") packIndexReads++;
      return origRead(p);
    };
    joinPrivateRoom(h.nk, "p2", "Bob", {
      roomCode: room.roomCode,
      presetId: "demo-tide-gale",
    });
    h.nk.storageWrite = origWrite;
    h.nk.fileRead = origRead;
    assert.equal(joinWrites, 2);
    assert.equal(packIndexReads, 1);

    // Exhaust SERIES_CAS_RETRIES on reportTeamSeriesBoardResult -> casExhaustions === 1 + cas_exhausted log
    const series = createTeamSeries(h.nk, "s-host", {
      packId: "demo-elements",
      formatId: "demo-3on3",
      boardCount: 2,
    });
    h.nk.storageWrite([
      {
        collection: "tcg_team_series",
        key: series.seriesCode,
        userId: "00000000-0000-0000-0000-000000000000",
        value: { ...series, status: "running" },
      },
    ]);
    h.nk.storageWrite = (reqs) => {
      if (reqs[0]?.collection === "tcg_team_series") {
        throw new Error("Storage write rejected: version check failed");
      }
      return origWrite(reqs);
    };
    assert.throws(
      () =>
        reportTeamSeriesBoardResult(
          h.nk,
          series.seriesCode,
          0,
          { winningSeats: [0], losingSeats: [1], reason: "normal" },
          undefined,
          logger,
        ),
      /version check failed/,
    );
    h.nk.storageWrite = origWrite;
    assert.equal(getRoomServiceMetrics().casExhaustions, 1);
    assert.equal(
      logger.entries.some(
        (e) => e.level === "error" && e.args[0] === "cas_exhausted",
      ),
      true,
    );
  });
});

function seriesCodeForRetry(code: string): string {
  return code;
}
