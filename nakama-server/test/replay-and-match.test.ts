import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  AuthorityOwner,
  PLATFORM_PROTOCOL_VERSION,
  type ClockSnapshot,
  type DeckSubmission,
  type RecipientProjection,
  type ReplayRecord,
} from "@tcg/platform-kernel";
import {
  matchmakerMatched,
  rpcDeckDelete,
  rpcDeckList,
  rpcDeckSave,
  rpcGetPack,
  rpcHealth,
  rpcListPacks,
  rpcReplayFrames,
  rpcReplayGet,
  rpcReplayList,
  rpcRoomCreate,
  rpcRoomJoin,
  rpcRoomRematch,
  rpcRoomStatus,
  rpcSeriesCreate,
  rpcSeriesJoin,
  rpcSeriesStatus,
} from "../src/index.js";
import {
  OP_CLOCKS,
  OP_INTENT,
  OP_PROJECTION,
  OP_RECEIPT,
  OP_REPLAY_READY,
  OP_SYNC,
  matchInit,
  matchJoin,
  matchJoinAttempt,
  matchLeave,
  matchLoop,
  matchSignal,
  matchTerminate,
} from "../src/match-handler.js";
import {
  clearPackCacheForTests,
  getFormatOrThrow,
  loadPack,
} from "../src/pack-registry.js";
import {
  buildMatchReplayFrames,
  getMatchReplay,
  listUserReplays,
  saveMatchReplay,
} from "../src/replay-service.js";
import {
  createTeamSeries,
  getTeamSeries,
  joinTeamSeries,
  type RoomMode,
} from "../src/room-service.js";
import {
  createMatchMessage,
  createMockContext,
  createMockDispatcher,
  createMockLogger,
  createMockNakama,
  createMockPresence,
  type MockNakamaHarness,
} from "./mock-nakama.js";

function demoDecks(harness: MockNakamaHarness): {
  ember: DeckSubmission;
  tide: DeckSubmission;
} {
  const pack = loadPack(harness.nk, "demo-elements");
  return {
    ember: pack.manifest.presets[0]!.deck,
    tide: pack.manifest.presets[1]!.deck,
  };
}

function buildRealDemoReplay(
  harness: MockNakamaHarness,
  options: { replayId: string; recordedAtMs: number; matchId: string },
): ReplayRecord {
  const pack = loadPack(harness.nk, "demo-elements");
  const { format, effectiveCatalog } = getFormatOrThrow(pack, "demo-1v1");
  const ember = pack.manifest.presets[0]!.deck;
  const tide = pack.manifest.presets[1]!.deck;

  const seed = {
    matchId: options.matchId,
    packId: pack.manifest.packId,
    packVersion: pack.manifest.packVersion,
    formatId: format.formatId,
    randomSeed: "replay-seed-1",
    seats: [
      { seatIndex: 0, playerId: "u0", displayName: "P0", deck: ember },
      { seatIndex: 1, playerId: "u1", displayName: "P1", deck: tide },
    ],
  };

  const created = AuthorityOwner.create({
    module: pack.module,
    seed,
    format,
    catalog: effectiveCatalog,
    membership: [
      { userId: "u0", seatIndex: 0 },
      { userId: "u1", seatIndex: 1 },
    ],
  });
  assert.equal(created.ok, true);
  if (!created.ok) throw new Error("Failed to create authority");
  const auth = created.value;

  const endTurn = auth.dispatch(
    "u0",
    {
      protocolVersion: PLATFORM_PROTOCOL_VERSION,
      matchId: options.matchId,
      requestId: "r-1",
      expectedRevision: 0,
      intent: { kind: "end_turn" },
    },
    options.recordedAtMs - 1000,
  );
  assert.equal(endTurn.receipt.result, "accepted");

  const concede = auth.dispatch(
    "u1",
    {
      protocolVersion: PLATFORM_PROTOCOL_VERSION,
      matchId: options.matchId,
      requestId: "r-2",
      expectedRevision: 1,
      concede: true,
    },
    options.recordedAtMs,
  );
  assert.equal(concede.receipt.result, "accepted");

  return {
    schema: "tcg-replay-1",
    replayId: options.replayId,
    packId: pack.manifest.packId,
    packVersion: pack.manifest.packVersion,
    formatId: format.formatId,
    recordedAtMs: options.recordedAtMs,
    seed,
    actions: auth.getActionLog(),
    gameOver: auth.getGameOver(),
  };
}

function makeMatchInitParams(
  harness: MockNakamaHarness,
  options: {
    roomMode: RoomMode;
    hostUserId?: string;
    seat1UserId?: string;
    seat1IsBot?: boolean;
    seriesCode?: string;
    boardIndex?: number;
  },
): Record<string, unknown> {
  const { ember, tide } = demoDecks(harness);
  const hostUserId = options.hostUserId ?? "u0";
  const seat1UserId =
    options.seat1UserId ??
    (options.roomMode === "hotseat"
      ? hostUserId
      : options.roomMode === "bot"
        ? "bot-seat-1"
        : "u1");
  return {
    packId: "demo-elements",
    formatId: "demo-1v1",
    roomCode: "ABC234",
    roomMode: options.roomMode,
    hostUserId,
    randomSeed: "fixed-match-seed-001",
    seriesCode: options.seriesCode ?? "",
    boardIndex: options.boardIndex ?? -1,
    seats: [
      {
        seatIndex: 0,
        userId: hostUserId,
        displayName: "Player 0",
        isBot: false,
        deck: ember,
      },
      {
        seatIndex: 1,
        userId: seat1UserId,
        displayName: options.seat1IsBot ? "Practice Bot 1" : "Player 1",
        isBot: options.seat1IsBot ?? options.roomMode === "bot",
        deck: tide,
      },
    ],
  };
}

function parseRpc<T = unknown>(
  raw: string | void,
): { ok: true; value: T } | { ok: false; error: string } {
  assert.equal(typeof raw, "string");
  return JSON.parse(raw as string) as
    { ok: true; value: T } | { ok: false; error: string };
}

describe("replay-service", () => {
  afterEach(() => {
    clearPackCacheForTests();
  });

  it("saveMatchReplay skips bot-* users, deduplicates participants, and listUserReplays sorts descending", () => {
    const harness = createMockNakama();
    const repOld = buildRealDemoReplay(harness, {
      replayId: "rep-old",
      recordedAtMs: 1_000,
      matchId: "m-old",
    });
    const repNew = buildRealDemoReplay(harness, {
      replayId: "rep-new",
      recordedAtMs: 3_000,
      matchId: "m-new",
    });
    const repMid = buildRealDemoReplay(harness, {
      replayId: "rep-mid",
      recordedAtMs: 2_000,
      matchId: "m-mid",
    });

    const summary = saveMatchReplay(harness.nk, repOld, [
      "u0",
      "bot-seat-1",
      "u0",
    ]);
    assert.equal(summary.replayId, "rep-old");
    assert.equal(summary.actionCount, 2);

    saveMatchReplay(harness.nk, repNew, ["u0", "u1"]);
    saveMatchReplay(harness.nk, repMid, ["u0", "bot-seat-2"]);

    // Bot accounts must not get user replay index rows
    assert.deepEqual(listUserReplays(harness.nk, "bot-seat-1"), []);
    assert.deepEqual(listUserReplays(harness.nk, "bot-seat-2"), []);

    // Human user gets replays sorted newest first
    const u0List = listUserReplays(harness.nk, "u0");
    assert.deepEqual(
      u0List.map((r) => r.replayId),
      ["rep-new", "rep-mid", "rep-old"],
    );

    const u1List = listUserReplays(harness.nk, "u1");
    assert.deepEqual(
      u1List.map((r) => r.replayId),
      ["rep-new"],
    );
  });

  it("getMatchReplay enforces participant isolation and buildMatchReplayFrames respects seat vs spectator visibility", () => {
    const harness = createMockNakama();
    const replay = buildRealDemoReplay(harness, {
      replayId: "rep-iso",
      recordedAtMs: 5_000,
      matchId: "m-iso",
    });
    saveMatchReplay(harness.nk, replay, ["u0", "u1"]);

    assert.equal(
      getMatchReplay(harness.nk, "u0", "rep-iso")?.replayId,
      "rep-iso",
    );
    assert.equal(
      getMatchReplay(harness.nk, "u1", "rep-iso")?.replayId,
      "rep-iso",
    );
    assert.equal(getMatchReplay(harness.nk, "outsider", "rep-iso"), null);
    assert.equal(getMatchReplay(harness.nk, "u0", "rep-missing"), null);

    assert.throws(
      () =>
        buildMatchReplayFrames(harness.nk, "outsider", "rep-iso", {
          kind: "spectator",
        }),
      /REPLAY_NOT_FOUND/,
    );

    const seatFrames = buildMatchReplayFrames(harness.nk, "u0", "rep-iso", {
      kind: "seat",
      seatIndex: 0,
    });
    assert.equal(seatFrames.replayId, "rep-iso");
    assert.equal(seatFrames.seatCount, 2);
    // Initial frame + 2 recorded actions = 3 frames
    assert.equal(seatFrames.frames.length, 3);

    const initialSeatProj = seatFrames.frames[0]!.projection;
    const seat0Hand = initialSeatProj.zones.find(
      (z) => z.zoneId === "hand" && z.ownerSeat === 0,
    );
    const seat1Hand = initialSeatProj.zones.find(
      (z) => z.zoneId === "hand" && z.ownerSeat === 1,
    );
    assert.ok(seat0Hand && seat0Hand.entities.length > 0);
    assert.ok(seat1Hand && seat1Hand.entities.length > 0);
    assert.equal(
      seat0Hand.entities.every(
        (e) => !e.hidden && typeof e.cardId === "string",
      ),
      true,
    );
    assert.equal(
      seat1Hand.entities.every(
        (e) => e.hidden === true && e.cardId === undefined,
      ),
      true,
    );

    const specFrames = buildMatchReplayFrames(harness.nk, "u0", "rep-iso", {
      kind: "spectator",
    });
    assert.equal(specFrames.frames.length, 3);
    const specHands = specFrames.frames[0]!.projection.zones.filter(
      (z) => z.zoneId === "hand",
    );
    assert.equal(specHands.length, 2);
    for (const h of specHands) {
      assert.equal(
        h.entities.every((e) => e.hidden === true && e.cardId === undefined),
        true,
      );
    }
  });
});

describe("match-handler lifecycle", () => {
  afterEach(() => {
    clearPackCacheForTests();
  });

  it("handles matchInit, matchJoinAttempt authorization/spectators, matchJoin -> playing, OP_INTENT receipts, and matchSignal", () => {
    const harness = createMockNakama();
    const logger = createMockLogger();
    const dispatcher = createMockDispatcher();
    const matchId = "match-mp-1.test-node";
    const ctx = createMockContext({ matchId, executionMode: "match" });

    assert.throws(
      () => matchInit(createMockContext(), logger, harness.nk, {}),
      /MISSING_MATCH_ID/,
    );

    const initRes = matchInit(
      ctx,
      logger,
      harness.nk,
      makeMatchInitParams(harness, { roomMode: "multiplayer" }),
    );
    assert.equal(initRes.tickRate, 10);
    assert.deepEqual(JSON.parse(initRes.label), {
      packId: "demo-elements",
      formatId: "demo-1v1",
      roomCode: "ABC234",
      roomMode: "multiplayer",
      seriesCode: "",
    });

    const p0 = createMockPresence("u0", { sessionId: "s0" });
    const p1 = createMockPresence("u1", { sessionId: "s1" });
    const outsider = createMockPresence("stranger", { sessionId: "s-out" });
    const spectator = createMockPresence("watcher", { sessionId: "s-spec" });

    try {
      // Join attempts: member accepted, outsider rejected, spectator accepted
      const a0 = matchJoinAttempt(
        ctx,
        logger,
        harness.nk,
        dispatcher,
        0,
        initRes.state,
        p0,
        {},
      );
      assert.equal(a0?.accept, true);

      const aOut = matchJoinAttempt(
        ctx,
        logger,
        harness.nk,
        dispatcher,
        0,
        initRes.state,
        outsider,
        {},
      );
      assert.equal(aOut?.accept, false);
      assert.equal(aOut?.rejectMessage, "NOT_MEMBER");

      const aSpec = matchJoinAttempt(
        ctx,
        logger,
        harness.nk,
        dispatcher,
        0,
        initRes.state,
        spectator,
        { spectator: "true" },
      );
      assert.equal(aSpec?.accept, true);

      // First player joins -> still waiting_for_players
      matchJoin(ctx, logger, harness.nk, dispatcher, 1, initRes.state, [
        p0,
        spectator,
      ]);
      const clocksAfterP0 = dispatcher.byOpCode(OP_CLOCKS);
      assert.ok(clocksAfterP0.length >= 1);
      assert.equal(
        dispatcher.parseJson<ClockSnapshot>(clocksAfterP0[0]!).phase,
        "waiting_for_players",
      );

      // Spectator receives masked projection
      const specProjMsg = dispatcher
        .byOpCode(OP_PROJECTION)
        .find((m) => m.targetSessionIds?.includes("s-spec"));
      assert.ok(specProjMsg);
      const specProj = dispatcher.parseJson<RecipientProjection>(specProjMsg);
      assert.deepEqual(specProj.viewer, { kind: "spectator" });

      // Second player joins -> transitions to playing
      dispatcher.clear();
      matchJoin(ctx, logger, harness.nk, dispatcher, 2, initRes.state, [p1]);
      const playingClock = dispatcher.parseJson<ClockSnapshot>(
        dispatcher.byOpCode(OP_CLOCKS)[0]!,
      );
      assert.equal(playingClock.phase, "playing");

      // Spectator OP_INTENT rejected with NOT_MEMBER
      dispatcher.clear();
      matchLoop(ctx, logger, harness.nk, dispatcher, 3, initRes.state, [
        createMatchMessage(spectator, OP_INTENT, {
          protocolVersion: PLATFORM_PROTOCOL_VERSION,
          matchId,
          requestId: "spec-req-1",
          expectedRevision: 0,
          intent: { kind: "end_turn" },
        }),
      ]);
      const specReceipts = dispatcher.byOpCode(OP_RECEIPT);
      assert.equal(specReceipts.length, 1);
      const specReceipt = dispatcher.parseJson<{
        result: string;
        code: string;
      }>(specReceipts[0]!);
      assert.equal(specReceipt.result, "rejected");
      assert.equal(specReceipt.code, "NOT_MEMBER");

      // Spectator OP_SYNC returns masked spectator projection
      dispatcher.clear();
      matchLoop(ctx, logger, harness.nk, dispatcher, 4, initRes.state, [
        createMatchMessage(spectator, OP_SYNC, "not-valid-json"),
      ]);
      const syncSpecProj = dispatcher.parseJson<RecipientProjection>(
        dispatcher.byOpCode(OP_PROJECTION)[0]!,
      );
      assert.deepEqual(syncSpecProj.viewer, { kind: "spectator" });

      // Active seat 0 submits legal OP_INTENT -> accepted receipt + broadcast projections
      dispatcher.clear();
      matchLoop(ctx, logger, harness.nk, dispatcher, 5, initRes.state, [
        createMatchMessage(p0, OP_INTENT, {
          protocolVersion: PLATFORM_PROTOCOL_VERSION,
          matchId,
          requestId: "p0-end-1",
          expectedRevision: 0,
          intent: { kind: "end_turn" },
        }),
      ]);
      const receipts = dispatcher.byOpCode(OP_RECEIPT);
      assert.equal(receipts.length, 1);
      const accepted = dispatcher.parseJson<{
        result: string;
        revision: number;
      }>(receipts[0]!);
      assert.equal(accepted.result, "accepted");
      assert.equal(accepted.revision, 1);
      assert.equal(dispatcher.byOpCode(OP_PROJECTION).length, 3); // p0, p1, spectator

      // matchSignal reports updated revision & null gameOver
      const sig = matchSignal(
        ctx,
        logger,
        harness.nk,
        dispatcher,
        6,
        initRes.state,
        "",
      );
      assert.deepEqual(JSON.parse(sig?.data ?? "{}"), {
        revision: 1,
        gameOver: null,
      });
    } finally {
      matchTerminate(ctx, logger, harness.nk, dispatcher, 99, initRes.state, 0);
    }

    // After terminate, match closure is gone
    const afterGone = matchJoinAttempt(
      ctx,
      logger,
      harness.nk,
      dispatcher,
      100,
      initRes.state,
      p0,
      {},
    );
    assert.equal(afterGone?.accept, false);
    assert.equal(afterGone?.rejectMessage, "MATCH_GONE");
    assert.equal(
      matchLoop(ctx, logger, harness.nk, dispatcher, 101, initRes.state, []),
      null,
    );
  });

  it("supports hotseat owner join and OP_SYNC hotseatViewSeat switching", () => {
    const harness = createMockNakama();
    const logger = createMockLogger();
    const dispatcher = createMockDispatcher();
    const matchId = "match-hs-1.test-node";
    const ctx = createMockContext({ matchId, executionMode: "match" });

    const initRes = matchInit(
      ctx,
      logger,
      harness.nk,
      makeMatchInitParams(harness, {
        roomMode: "hotseat",
        hostUserId: "hs-owner",
      }),
    );
    const owner = createMockPresence("hs-owner", { sessionId: "s-owner" });

    try {
      const attempt = matchJoinAttempt(
        ctx,
        logger,
        harness.nk,
        dispatcher,
        0,
        initRes.state,
        owner,
        {},
      );
      assert.equal(attempt?.accept, true);

      matchJoin(ctx, logger, harness.nk, dispatcher, 1, initRes.state, [owner]);
      const initClock = dispatcher.parseJson<ClockSnapshot>(
        dispatcher.byOpCode(OP_CLOCKS)[0]!,
      );
      assert.equal(initClock.phase, "playing");
      const initProj = dispatcher.parseJson<RecipientProjection>(
        dispatcher.byOpCode(OP_PROJECTION)[0]!,
      );
      assert.deepEqual(initProj.viewer, { kind: "seat", seatIndex: 0 });

      // Switch hotseat view to seat 1 via OP_SYNC
      dispatcher.clear();
      matchLoop(ctx, logger, harness.nk, dispatcher, 2, initRes.state, [
        createMatchMessage(owner, OP_SYNC, { hotseatViewSeat: 1 }),
      ]);
      const switched = dispatcher.parseJson<RecipientProjection>(
        dispatcher.byOpCode(OP_PROJECTION)[0]!,
      );
      assert.deepEqual(switched.viewer, { kind: "seat", seatIndex: 1 });
      const seat1Hand = switched.zones.find(
        (z) => z.zoneId === "hand" && z.ownerSeat === 1,
      );
      const seat0Hand = switched.zones.find(
        (z) => z.zoneId === "hand" && z.ownerSeat === 0,
      );
      assert.equal(
        seat1Hand?.entities.every(
          (e) => !e.hidden && typeof e.cardId === "string",
        ),
        true,
      );
      assert.equal(
        seat0Hand?.entities.every((e) => e.hidden === true),
        true,
      );
    } finally {
      matchTerminate(ctx, logger, harness.nk, dispatcher, 10, initRes.state, 0);
    }
  });

  it("dispatches Practice Bot actions cleanly through AuthorityOwner after cooldown ticks", () => {
    const harness = createMockNakama();
    const logger = createMockLogger();
    const dispatcher = createMockDispatcher();
    const matchId = "match-bot-1.test-node";
    const ctx = createMockContext({ matchId, executionMode: "match" });

    const initRes = matchInit(
      ctx,
      logger,
      harness.nk,
      makeMatchInitParams(harness, { roomMode: "bot", hostUserId: "human-0" }),
    );
    const human = createMockPresence("human-0", { sessionId: "s-human" });

    try {
      // Bot seat 1 is pre-connected, so human join immediately moves match to playing
      matchJoin(ctx, logger, harness.nk, dispatcher, 1, initRes.state, [human]);
      assert.equal(
        dispatcher.parseJson<ClockSnapshot>(dispatcher.byOpCode(OP_CLOCKS)[0]!)
          .phase,
        "playing",
      );

      // Human ends turn 1 -> active seat switches to bot seat 1, botCooldownTicks set to 4
      dispatcher.clear();
      matchLoop(ctx, logger, harness.nk, dispatcher, 2, initRes.state, [
        createMatchMessage(human, OP_INTENT, {
          protocolVersion: PLATFORM_PROTOCOL_VERSION,
          matchId,
          requestId: "human-end-1",
          expectedRevision: 0,
          intent: { kind: "end_turn" },
        }),
      ]);
      const revAfterHuman = JSON.parse(
        matchSignal(ctx, logger, harness.nk, dispatcher, 2, initRes.state, "")
          ?.data ?? "{}",
      ) as { revision: number };
      assert.equal(revAfterHuman.revision, 1);

      // Note: tick 2 itself already decremented botCooldownTicks from 4 -> 3 inside the same matchLoop!
      // Next 3 ticks decrement 3 -> 2 -> 1 -> 0 without dispatching a bot action yet.
      for (let t = 3; t <= 5; t++) {
        dispatcher.clear();
        matchLoop(ctx, logger, harness.nk, dispatcher, t, initRes.state, []);
        const sig = JSON.parse(
          matchSignal(ctx, logger, harness.nk, dispatcher, t, initRes.state, "")
            ?.data ?? "{}",
        ) as { revision: number };
        assert.equal(
          sig.revision,
          1,
          `Bot should still be on cooldown at tick ${t}`,
        );
      }

      // Tick 6 (cooldown === 0): Practice Bot dispatches a legal action and advances revision
      dispatcher.clear();
      matchLoop(ctx, logger, harness.nk, dispatcher, 6, initRes.state, []);
      const sigAfterBot = JSON.parse(
        matchSignal(ctx, logger, harness.nk, dispatcher, 6, initRes.state, "")
          ?.data ?? "{}",
      ) as { revision: number };
      assert.equal(sigAfterBot.revision, 2);
      assert.equal(dispatcher.byOpCode(OP_PROJECTION).length, 1);
    } finally {
      matchTerminate(ctx, logger, harness.nk, dispatcher, 20, initRes.state, 0);
    }
  });

  it("forces terminal on disconnect clock expiry, saves replay, reports team series board, and broadcasts OP_REPLAY_READY", () => {
    const harness = createMockNakama();
    const logger = createMockLogger();
    const dispatcher = createMockDispatcher();

    // Wire a 2-board team series so board 0 result propagates cleanly on timeout
    const series = createTeamSeries(harness.nk, "u0", {
      packId: "demo-elements",
      formatId: "demo-3on3",
      boardCount: 2,
    });
    joinTeamSeries(harness.nk, "a1", {
      seriesCode: series.seriesCode,
      team: "A",
      boardIndex: 1,
    });
    joinTeamSeries(harness.nk, "u1", {
      seriesCode: series.seriesCode,
      team: "B",
      boardIndex: 0,
    });
    joinTeamSeries(harness.nk, "b1", {
      seriesCode: series.seriesCode,
      team: "B",
      boardIndex: 1,
    });

    const matchId = "match-timeout-1.test-node";
    const ctx = createMockContext({ matchId, executionMode: "match" });

    const originalNow = Date.now;
    let fakeNow = 1_000_000;
    Date.now = () => fakeNow;

    let initState: nkruntime.MatchState | null = null;
    try {
      const initRes = matchInit(
        ctx,
        logger,
        harness.nk,
        makeMatchInitParams(harness, {
          roomMode: "multiplayer",
          seriesCode: series.seriesCode,
          boardIndex: 0,
        }),
      );
      initState = initRes.state;

      const p0 = createMockPresence("u0", { sessionId: "s0" });
      const p1 = createMockPresence("u1", { sessionId: "s1" });
      matchJoin(ctx, logger, harness.nk, dispatcher, 1, initRes.state, [
        p0,
        p1,
      ]);

      // Seat 1 disconnects at t = 1_001_000 (default reconnect budget = 120_000ms -> deadline 1_121_000)
      fakeNow = 1_001_000;
      matchLeave(ctx, logger, harness.nk, dispatcher, 2, initRes.state, [p1]);

      // Before deadline (t = 1_050_000): periodic OP_CLOCKS broadcast, no terminal
      dispatcher.clear();
      fakeNow = 1_050_000;
      matchLoop(ctx, logger, harness.nk, dispatcher, 3, initRes.state, []);
      assert.equal(dispatcher.byOpCode(OP_REPLAY_READY).length, 0);
      assert.equal(dispatcher.byOpCode(OP_CLOCKS).length, 1);

      // Past disconnect deadline (t = 1_125_000): forceTerminal + saveMatchReplay + OP_REPLAY_READY
      dispatcher.clear();
      fakeNow = 1_125_000;
      matchLoop(ctx, logger, harness.nk, dispatcher, 4, initRes.state, []);

      const readyMsgs = dispatcher.byOpCode(OP_REPLAY_READY);
      assert.equal(readyMsgs.length, 1);
      const readyPayload = dispatcher.parseJson<{
        replayId: string;
        gameOver: {
          reason: string;
          winningSeats: number[];
          losingSeats: number[];
        };
        seriesCode: string | null;
      }>(readyMsgs[0]!);
      assert.equal(readyPayload.gameOver.reason, "clock_timeout:disconnect");
      assert.deepEqual(readyPayload.gameOver.winningSeats, [0]);
      assert.deepEqual(readyPayload.gameOver.losingSeats, [1]);
      assert.equal(readyPayload.seriesCode, series.seriesCode);

      // Saved replay is retrievable by both participants
      const saved = getMatchReplay(harness.nk, "u0", readyPayload.replayId);
      assert.ok(saved !== null);
      assert.equal(saved.gameOver?.reason, "clock_timeout:disconnect");
      assert.equal(listUserReplays(harness.nk, "u0").length, 1);
      assert.equal(listUserReplays(harness.nk, "u1").length, 1);

      // Team Series board 0 updated with Team A win
      const updatedSeries = getTeamSeries(harness.nk, series.seriesCode);
      assert.equal(updatedSeries.boards[0]?.winnerTeam, "A");
      assert.equal(updatedSeries.scoreA, 1);

      // Once remaining player leaves and closing grace elapses (>300 ticks), matchLoop returns null
      matchLeave(ctx, logger, harness.nk, dispatcher, 5, initRes.state, [p0]);
      let loopResult: { state: nkruntime.MatchState } | null = {
        state: initRes.state,
      };
      for (let t = 6; t <= 307; t++) {
        loopResult = matchLoop(
          ctx,
          logger,
          harness.nk,
          dispatcher,
          t,
          initRes.state,
          [],
        );
        if (loopResult === null) break;
      }
      assert.equal(loopResult, null);
      initState = null;
    } finally {
      Date.now = originalNow;
      if (initState) {
        matchTerminate(ctx, logger, harness.nk, dispatcher, 99, initState, 0);
      }
    }
  });
});

describe("index RPC wrappers and matchmakerMatched", () => {
  afterEach(() => {
    clearPackCacheForTests();
  });

  it("rpcHealth, rpcListPacks, and rpcGetPack return expected envelopes and errors", () => {
    const harness = createMockNakama();
    const logger = createMockLogger();
    const anonCtx = createMockContext();

    const health = parseRpc<{
      service: string;
      protocolVersion: string;
      packCount: number;
      packs: string[];
    }>(rpcHealth(anonCtx, logger, harness.nk, ""));
    assert.equal(health.ok, true);
    if (health.ok) {
      assert.equal(health.value.service, "multi-tcg-platform");
      assert.equal(health.value.protocolVersion, "tcg-platform-v1");
      assert.equal(health.value.packCount, 1);
      assert.deepEqual(health.value.packs, ["demo-elements@1.0.0"]);
    }

    const list = parseRpc<{ packs: Array<{ packId: string }> }>(
      rpcListPacks(anonCtx, logger, harness.nk, ""),
    );
    assert.equal(list.ok, true);
    if (list.ok) {
      assert.equal(list.value.packs[0]?.packId, "demo-elements");
    }

    const got = parseRpc<{ manifest: { packId: string } }>(
      rpcGetPack(
        anonCtx,
        logger,
        harness.nk,
        JSON.stringify({ packId: "demo-elements" }),
      ),
    );
    assert.equal(got.ok, true);
    if (got.ok) {
      assert.equal(got.value.manifest.packId, "demo-elements");
    }

    const missing = parseRpc(
      rpcGetPack(
        anonCtx,
        logger,
        harness.nk,
        JSON.stringify({ packId: "no-such-pack" }),
      ),
    );
    assert.equal(missing.ok, false);
    if (!missing.ok) {
      assert.match(missing.error, /PACK_NOT_FOUND:no-such-pack/);
    }
  });

  it("enforces UNAUTHENTICATED guard across all authenticated RPC wrappers", () => {
    const harness = createMockNakama();
    const logger = createMockLogger();
    const anonCtx = createMockContext(); // userId omitted

    const authRpcs: Array<[string, nkruntime.RpcFunction, string]> = [
      [
        "rpcRoomCreate",
        rpcRoomCreate,
        JSON.stringify({ packId: "demo-elements", formatId: "demo-1v1" }),
      ],
      ["rpcRoomJoin", rpcRoomJoin, JSON.stringify({ roomCode: "ABC234" })],
      [
        "rpcRoomRematch",
        rpcRoomRematch,
        JSON.stringify({ roomCode: "ABC234" }),
      ],
      [
        "rpcSeriesCreate",
        rpcSeriesCreate,
        JSON.stringify({ packId: "demo-elements", formatId: "demo-3on3" }),
      ],
      [
        "rpcSeriesJoin",
        rpcSeriesJoin,
        JSON.stringify({ seriesCode: "ABC234", team: "A", boardIndex: 0 }),
      ],
      [
        "rpcDeckSave",
        rpcDeckSave,
        JSON.stringify({
          packId: "demo-elements",
          formatId: "demo-1v1",
          name: "X",
          deck: { sections: { main: [] } },
        }),
      ],
      ["rpcDeckList", rpcDeckList, "{}"],
      [
        "rpcDeckDelete",
        rpcDeckDelete,
        JSON.stringify({ packId: "demo-elements", deckId: "d1" }),
      ],
      ["rpcReplayList", rpcReplayList, "{}"],
      ["rpcReplayGet", rpcReplayGet, JSON.stringify({ replayId: "rep-1" })],
      [
        "rpcReplayFrames",
        rpcReplayFrames,
        JSON.stringify({ replayId: "rep-1" }),
      ],
    ];

    for (const [name, fn, payload] of authRpcs) {
      const res = parseRpc(fn(anonCtx, logger, harness.nk, payload));
      assert.equal(
        res.ok,
        false,
        `${name} should reject unauthenticated context`,
      );
      if (!res.ok) {
        assert.equal(
          res.error,
          "UNAUTHENTICATED",
          `${name} error code mismatch`,
        );
      }
    }
  });

  it("wires room, series, deck, and replay RPCs end-to-end", () => {
    const harness = createMockNakama();
    const logger = createMockLogger();
    const ctx0 = createMockContext({ userId: "u0", username: "Alice" });
    const ctx1 = createMockContext({ userId: "u1", username: "Bob" });
    const { ember } = demoDecks(harness);

    // Deck RPCs
    const savedDeck = parseRpc<{ deckId: string; legal: boolean }>(
      rpcDeckSave(
        ctx0,
        logger,
        harness.nk,
        JSON.stringify({
          deckId: "rpc-deck-1",
          packId: "demo-elements",
          formatId: "demo-1v1",
          name: "RPC Ember",
          deck: ember,
        }),
      ),
    );
    assert.equal(savedDeck.ok, true);
    if (savedDeck.ok) {
      assert.equal(savedDeck.value.deckId, "rpc-deck-1");
      assert.equal(savedDeck.value.legal, true);
    }

    const listedDecks = parseRpc<{ decks: Array<{ deckId: string }> }>(
      rpcDeckList(
        ctx0,
        logger,
        harness.nk,
        JSON.stringify({ packId: "demo-elements" }),
      ),
    );
    assert.equal(listedDecks.ok, true);
    if (listedDecks.ok) {
      assert.deepEqual(
        listedDecks.value.decks.map((d) => d.deckId),
        ["rpc-deck-1"],
      );
    }

    const deletedDeck = parseRpc<{ deleted: boolean }>(
      rpcDeckDelete(
        ctx0,
        logger,
        harness.nk,
        JSON.stringify({ packId: "demo-elements", deckId: "rpc-deck-1" }),
      ),
    );
    assert.equal(deletedDeck.ok, true);

    // Room RPCs
    const roomCreated = parseRpc<{ roomCode: string; matchId: string | null }>(
      rpcRoomCreate(
        ctx0,
        logger,
        harness.nk,
        JSON.stringify({ packId: "demo-elements", formatId: "demo-1v1" }),
      ),
    );
    assert.equal(roomCreated.ok, true);
    if (!roomCreated.ok) return;
    const roomCode = roomCreated.value.roomCode;

    const roomStatus = parseRpc<{ roomCode: string }>(
      rpcRoomStatus(ctx1, logger, harness.nk, JSON.stringify({ roomCode })),
    );
    assert.equal(roomStatus.ok, true);

    const roomJoined = parseRpc<{ matchId: string | null }>(
      rpcRoomJoin(ctx1, logger, harness.nk, JSON.stringify({ roomCode })),
    );
    assert.equal(roomJoined.ok, true);
    if (roomJoined.ok) {
      assert.ok(roomJoined.value.matchId !== null);
    }

    const rematched = parseRpc<{ matchId: string | null }>(
      rpcRoomRematch(ctx0, logger, harness.nk, JSON.stringify({ roomCode })),
    );
    assert.equal(rematched.ok, true);
    if (rematched.ok && roomJoined.ok) {
      assert.notEqual(rematched.value.matchId, roomJoined.value.matchId);
    }

    // Series RPCs
    const seriesCreated = parseRpc<{ seriesCode: string; status: string }>(
      rpcSeriesCreate(
        ctx0,
        logger,
        harness.nk,
        JSON.stringify({
          packId: "demo-elements",
          formatId: "demo-3on3",
          boardCount: 2,
        }),
      ),
    );
    assert.equal(seriesCreated.ok, true);
    if (!seriesCreated.ok) return;
    const seriesCode = seriesCreated.value.seriesCode;

    const seriesJoined = parseRpc<{
      boards: Array<{ teamBUserId: string | null }>;
    }>(
      rpcSeriesJoin(
        ctx1,
        logger,
        harness.nk,
        JSON.stringify({ seriesCode, team: "B", boardIndex: 0 }),
      ),
    );
    assert.equal(seriesJoined.ok, true);
    if (seriesJoined.ok) {
      assert.equal(seriesJoined.value.boards[0]?.teamBUserId, "u1");
    }

    const seriesStatus = parseRpc<{ seriesCode: string }>(
      rpcSeriesStatus(ctx0, logger, harness.nk, JSON.stringify({ seriesCode })),
    );
    assert.equal(seriesStatus.ok, true);

    // Replay RPCs
    const replay = buildRealDemoReplay(harness, {
      replayId: "rep-rpc-1",
      recordedAtMs: 9_000,
      matchId: "m-rpc-1",
    });
    saveMatchReplay(harness.nk, replay, ["u0", "u1"]);

    const repList = parseRpc<{ replays: Array<{ replayId: string }> }>(
      rpcReplayList(ctx0, logger, harness.nk, ""),
    );
    assert.equal(repList.ok, true);
    if (repList.ok) {
      assert.deepEqual(
        repList.value.replays.map((r) => r.replayId),
        ["rep-rpc-1"],
      );
    }

    const repGet = parseRpc<ReplayRecord>(
      rpcReplayGet(
        ctx0,
        logger,
        harness.nk,
        JSON.stringify({ replayId: "rep-rpc-1" }),
      ),
    );
    assert.equal(repGet.ok, true);

    const repMissing = parseRpc(
      rpcReplayGet(
        ctx0,
        logger,
        harness.nk,
        JSON.stringify({ replayId: "rep-none" }),
      ),
    );
    assert.equal(repMissing.ok, false);
    if (!repMissing.ok) assert.equal(repMissing.error, "REPLAY_NOT_FOUND");

    const repFramesSeat = parseRpc<{
      frames: Array<{ projection: RecipientProjection }>;
    }>(
      rpcReplayFrames(
        ctx0,
        logger,
        harness.nk,
        JSON.stringify({ replayId: "rep-rpc-1", viewerSeat: 0 }),
      ),
    );
    assert.equal(repFramesSeat.ok, true);
    if (repFramesSeat.ok) {
      assert.deepEqual(repFramesSeat.value.frames[0]?.projection.viewer, {
        kind: "seat",
        seatIndex: 0,
      });
    }

    const repFramesSpec = parseRpc<{
      frames: Array<{ projection: RecipientProjection }>;
    }>(
      rpcReplayFrames(
        ctx0,
        logger,
        harness.nk,
        JSON.stringify({ replayId: "rep-rpc-1" }),
      ),
    );
    assert.equal(repFramesSpec.ok, true);
    if (repFramesSpec.ok) {
      assert.deepEqual(repFramesSpec.value.frames[0]?.projection.viewer, {
        kind: "spectator",
      });
    }
  });

  it("matchmakerMatched resolves player deck selections and creates an authoritative match", () => {
    const harness = createMockNakama();
    const logger = createMockLogger();
    const ctx = createMockContext({ executionMode: "matchmaker" });
    const { tide } = demoDecks(harness);

    // Save custom deck for p1 so matchmakerMatched resolves via deckId
    rpcDeckSave(
      createMockContext({ userId: "mm-1", username: "MatchP1" }),
      logger,
      harness.nk,
      JSON.stringify({
        deckId: "mm-stored",
        packId: "demo-elements",
        formatId: "demo-1v1",
        name: "Stored MM Deck",
        deck: tide,
      }),
    );

    const matched: nkruntime.MatchmakerResult[] = [
      {
        presence: createMockPresence("mm-0", { username: "Alpha" }),
        properties: {
          packId: "demo-elements",
          formatId: "demo-1v1",
          presetId: "demo-ember-aegis",
        },
      },
      {
        presence: createMockPresence("mm-1", { username: "Beta" }),
        properties: {
          packId: "demo-elements",
          formatId: "demo-1v1",
          deckId: "mm-stored",
        },
      },
    ];

    const matchId = matchmakerMatched(ctx, logger, harness.nk, matched);
    assert.equal(typeof matchId, "string");
    assert.equal(harness.createdMatches.length, 1);

    const created = harness.createdMatches[0]!;
    assert.equal(created.matchId, matchId);
    assert.equal(created.module, "tcg_authoritative_match");
    assert.equal(created.params.packId, "demo-elements");
    assert.equal(created.params.formatId, "demo-1v1");
    assert.equal(created.params.roomMode, "multiplayer");
    assert.equal(created.params.hostUserId, "mm-0");
    const seats = created.params.seats as Array<{
      seatIndex: number;
      userId: string;
      displayName: string;
      deck: DeckSubmission;
    }>;
    assert.equal(seats.length, 2);
    assert.equal(seats[0]?.userId, "mm-0");
    assert.equal(seats[0]?.displayName, "Alpha");
    assert.equal(seats[1]?.userId, "mm-1");
    assert.deepEqual(seats[1]?.deck, tide);
  });
});
