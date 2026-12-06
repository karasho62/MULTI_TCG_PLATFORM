import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { clearPackCacheForTests, loadPack } from "../src/pack-registry.js";
import {
  createPrivateRoom,
  createTeamSeries,
  getPrivateRoom,
  getTeamSeries,
  joinPrivateRoom,
  joinTeamSeries,
  rematchPrivateRoom,
  reportTeamSeriesBoardResult,
} from "../src/room-service.js";
import { createMockNakama } from "./mock-nakama.js";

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
      hotseat.seats.every((s) => s.userId === "host-hs" && s.ready && !s.isBot),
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
    const repeat = joinPrivateRoom(harness.nk, "u3", "Latecomer", {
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
    const afterRunning = joinTeamSeries(harness.nk, "intruder", {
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
