import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  AuthorityOwner,
  PLATFORM_PROTOCOL_VERSION,
  chooseDefaultBotAction,
  expandReplayTimelineChunk,
  type ClockSnapshot,
  type DeckSubmission,
  type RecipientProjection,
  type ReplayRecord,
} from "@tcg/platform-kernel";
import {
  MAX_RPC_PAYLOAD_BYTES,
  escapePromLabelValue,
  matchmakerMatched,
  resetRpcErrorMetricsForTests,
  rpcDeckDelete,
  rpcDeckList,
  rpcDeckSave,
  rpcGetPack,
  rpcHealth,
  rpcListPacks,
  rpcMetrics,
  rpcOpsPruneReplays,
  rpcOpsPruneRooms,
  rpcReplayDelete,
  rpcReplayFrames,
  rpcReplayGet,
  rpcReplayList,
  rpcRoomCreate,
  rpcRoomJoin,
  rpcRoomRematch,
  rpcRoomStatus,
  rpcSeriesCreate,
  rpcSeriesJoin,
  rpcSeriesRecover,
  rpcSeriesStatus,
  type NakamaErrorCode,
} from "../src/index.js";
import {
  DEFAULT_CLOSING_EMPTY_TICKS,
  DEFAULT_MAX_SPECTATORS,
  MAX_MATCH_MESSAGE_BYTES,
  MAX_PENDING_JOIN_ROLES,
  MAX_SERIES_REPORT_RETRIES,
  MAX_SYNC_PER_SEC,
  OP_CLOCKS,
  OP_INTENT,
  OP_PROJECTION,
  OP_RECEIPT,
  OP_REPLAY_READY,
  OP_SYNC,
  PENDING_JOIN_TTL_MS,
  getMatchRuntimeMetrics,
  matchInit,
  matchJoin,
  matchJoinAttempt,
  matchLeave,
  matchLoop,
  matchSignal,
  matchTerminate,
  resetMatchRuntimeMetricsForTests,
  type NakamaMatchJoinRejectCode,
} from "../src/match-handler.js";
import {
  clearPackCacheForTests,
  getFormatOrThrow,
  loadPack,
} from "../src/pack-registry.js";
import {
  CHECKPOINT_BUCKET_STRIDE,
  MAX_REPLAY_ACTIONS,
  MAX_REPLAY_BYTES,
  MAX_USER_REPLAYS_RETAINED,
  CHECKPOINT_CACHE_TTL_MS,
  buildMatchReplayFrames,
  clearReplayCheckpointCacheForTests,
  deleteMatchReplay,
  deleteMatchReplaysBatch,
  getMatchReplay,
  getRedactedMatchReplay,
  getReplayCheckpointCacheStats,
  getReplayServiceMetrics,
  listUserReplays,
  listUserReplaysPage,
  pruneOrphanAndExpiredReplays,
  resetReplayServiceMetricsForTests,
  saveMatchReplay,
} from "../src/replay-service.js";
import {
  createTeamSeries,
  getTeamSeries,
  getRoomServiceMetrics,
  joinTeamSeries,
  pruneStaleRoomsAndSeries,
  resetRoomServiceMetricsForTests,
  type RoomMode,
  type PrivateRoomView,
  type TeamSeriesView,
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

    const initRes = matchInit(ctx, logger, harness.nk, {
      ...makeMatchInitParams(harness, { roomMode: "multiplayer" }),
      allowSpectators: true,
    });
    assert.equal(initRes.tickRate, 10);
    assert.deepEqual(JSON.parse(initRes.label), {
      packId: "demo-elements",
      formatId: "demo-1v1",
      roomMode: "multiplayer",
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

    const matchId = getTeamSeries(harness.nk, series.seriesCode).boards[0]!
      .matchId!;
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

      // Start seat 1's turn after disconnect so the reconnect deadline wins.
      fakeNow = 1_002_000;
      matchLoop(ctx, logger, harness.nk, dispatcher, 2, initRes.state, [
        createMatchMessage(p0, OP_INTENT, {
          protocolVersion: PLATFORM_PROTOCOL_VERSION,
          matchId,
          requestId: "pass",
          expectedRevision: 0,
          intent: { kind: "end_turn" },
        }),
      ]);
      // Before deadline (t = 1_050_000): periodic OP_CLOCKS broadcast, no terminal
      dispatcher.clear();
      fakeNow = 1_050_000;
      matchLoop(ctx, logger, harness.nk, dispatcher, 3, initRes.state, []);
      assert.equal(dispatcher.byOpCode(OP_REPLAY_READY).length, 0);
      assert.equal(dispatcher.byOpCode(OP_CLOCKS).length, 1);

      // Past disconnect deadline (t = 1_125_000): forceTerminal + saveMatchReplay + OP_REPLAY_READY
      dispatcher.clear();
      fakeNow = 1_125_000;
      let attempts = 0;
      harness.beforeStorageWrite = (writes) => {
        if (writes[0]?.collection === "tcg_replays" && ++attempts === 1)
          throw new Error("transient");
      };
      matchLoop(ctx, logger, harness.nk, dispatcher, 4, initRes.state, []);

      assert.equal(getTeamSeries(harness.nk, series.seriesCode).scoreA, 1);
      assert.equal(dispatcher.byOpCode(OP_PROJECTION).length, 1);
      assert.equal(dispatcher.byOpCode(OP_REPLAY_READY).length, 0);
      fakeNow += 100;
      matchLoop(ctx, logger, harness.nk, dispatcher, 5, initRes.state, []);
      assert.equal(attempts, 2);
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
      ["rpcRoomStatus", rpcRoomStatus, "{}"],
      ["rpcSeriesStatus", rpcSeriesStatus, "{}"],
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
    const roomCreated = parseRpc<PrivateRoomView>(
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
    assert.equal(roomCreated.value.seats[0]?.deckReady, true);
    assert.equal(roomCreated.value.seats[1]?.deck, undefined);

    const roomStatus = parseRpc<{ roomCode: string }>(
      rpcRoomStatus(ctx1, logger, harness.nk, JSON.stringify({ roomCode })),
    );
    assert.deepEqual(roomStatus, { ok: false, error: "NOT_ROOM_MEMBER" });

    const roomJoined = parseRpc<PrivateRoomView>(
      rpcRoomJoin(ctx1, logger, harness.nk, JSON.stringify({ roomCode })),
    );
    assert.equal(roomJoined.ok, true);
    if (roomJoined.ok) {
      assert.ok(roomJoined.value.matchId !== null);
      assert.equal(roomJoined.value.seats[0]?.deckReady, true);
      assert.equal(roomJoined.value.seats[0]?.deck, undefined);
      const status = parseRpc<PrivateRoomView>(
        rpcRoomStatus(ctx0, logger, harness.nk, JSON.stringify({ roomCode })),
      );
      assert.ok(status.ok);
      assert.equal(status.value.seats[1]?.deckReady, true);
      assert.equal(status.value.seats[1]?.deck, undefined);
    }

    const rematched = parseRpc<PrivateRoomView>(
      rpcRoomRematch(ctx0, logger, harness.nk, JSON.stringify({ roomCode })),
    );
    assert.equal(rematched.ok, true);
    if (rematched.ok && roomJoined.ok) {
      assert.equal(rematched.value.seats[1]?.deck, undefined);
      assert.notEqual(rematched.value.matchId, roomJoined.value.matchId);
    }

    // Series RPCs
    const seriesCreated = parseRpc<TeamSeriesView>(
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

    assert.equal(seriesCreated.value.boards[0]?.teamADeckReady, true);
    assert.equal(seriesCreated.value.boards[0]?.teamBDeck, undefined);
    assert.deepEqual(
      parseRpc(
        rpcSeriesStatus(
          ctx1,
          logger,
          harness.nk,
          JSON.stringify({ seriesCode }),
        ),
      ),
      { ok: false, error: "NOT_SERIES_MEMBER" },
    );
    const seriesJoined = parseRpc<TeamSeriesView>(
      rpcSeriesJoin(
        ctx1,
        logger,
        harness.nk,
        JSON.stringify({ seriesCode, team: "B", boardIndex: 0 }),
      ),
    );
    assert.equal(seriesJoined.ok, true);
    if (seriesJoined.ok) {
      assert.equal(seriesJoined.value.boards[0]?.teamADeckReady, true);
      assert.equal(seriesJoined.value.boards[0]?.teamADeck, undefined);
      assert.equal(seriesJoined.value.boards[0]?.teamBUserId, "u1");
    }

    const seriesStatus = parseRpc<TeamSeriesView>(
      rpcSeriesStatus(ctx0, logger, harness.nk, JSON.stringify({ seriesCode })),
    );
    assert.ok(seriesStatus.ok);
    assert.equal(seriesStatus.value.boards[0]?.teamBDeckReady, true);
    assert.equal(seriesStatus.value.boards[0]?.teamBDeck, undefined);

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
    assert.ok(repGet.ok);
    assert.equal(repGet.value.seed.randomSeed, "[REDACTED]");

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

describe("authoritative match boundaries", () => {
  afterEach(() => clearPackCacheForTests());
  function setup(
    t: import("node:test").TestContext,
    roomMode: RoomMode = "multiplayer",
    extras: Record<string, unknown> = {},
  ) {
    let now = 1_000_000;
    t.mock.method(Date, "now", () => now);
    const h = createMockNakama(),
      logger = createMockLogger(),
      d = createMockDispatcher();
    const matchId = "__proto__",
      ctx = createMockContext({ matchId, executionMode: "match" });
    const params = makeMatchInitParams(h, {
      roomMode,
      ...(roomMode === "hotseat" ? { seat1UserId: "hotseat-seat-1" } : {}),
    });
    const { state } = matchInit(ctx, logger, h.nk, { ...params, ...extras });
    const args = [ctx, logger, h.nk, d, 1, state] as const;
    t.after(() => {
      matchTerminate(...args, 0);
    });
    const p0 = createMockPresence("u0"),
      p1 = createMockPresence("u1");
    const intent = (
      sender: nkruntime.Presence,
      expectedRevision = 0,
      fields: Record<string, unknown> = { intent: { kind: "end_turn" } },
    ) =>
      createMatchMessage(sender, OP_INTENT, {
        protocolVersion: PLATFORM_PROTOCOL_VERSION,
        matchId,
        expectedRevision,
        requestId: "req-" + expectedRevision,
        ...fields,
      });
    return {
      h,
      logger,
      d,
      p0,
      p1,
      intent,
      advance: (ms: number) => {
        now += ms;
      },
      attempt: (p: nkruntime.Presence, spectate = true) =>
        matchJoinAttempt(...args, p, spectate ? { spectator: "true" } : {}),
      join: (...players: nkruntime.Presence[]) => matchJoin(...args, players),
      leave: (...players: nkruntime.Presence[]) => matchLeave(...args, players),
      loop: (...msgs: nkruntime.MatchMessage[]) => matchLoop(...args, msgs),
      read: <T>(op: number) => d.byOpCode(op).map((m) => d.parseJson<T>(m)),
      signal: () =>
        JSON.parse(matchSignal(...args, "")!.data!) as {
          revision: number;
          gameOver: ReplayRecord["gameOver"];
        },
    };
  }

  it("checks phase, opcode and size before decoding, recovers from malformed packets", (t) => {
    const { h, d, p0, p1, join, loop, intent, read, signal } = setup(t);
    const decode = t.mock.method(h.nk, "binaryToString");
    join(p0);
    loop(intent(p0));
    assert.equal(
      read<{ code: string }>(OP_RECEIPT)[0]?.code,
      "INVALID_REQUEST",
    );
    join(p1);
    d.clear();
    const packet = (op: number, data: ArrayBuffer | null) => ({
      ...createMatchMessage(p0, op, ""),
      data: data as ArrayBuffer,
    });
    const bad = new Uint8Array([255]).buffer,
      large = new ArrayBuffer(MAX_MATCH_MESSAGE_BYTES + 1);
    loop(packet(99, bad), packet(OP_SYNC, large), packet(OP_INTENT, large));
    assert.equal(decode.mock.callCount(), 0);
    loop(
      packet(OP_SYNC, bad),
      packet(OP_SYNC, null),
      packet(OP_SYNC, new ArrayBuffer(0)),
      packet(OP_INTENT, bad),
      packet(OP_INTENT, null),
      intent(p0),
    );
    assert.deepEqual(
      read<{ code?: string; result: string }>(OP_RECEIPT).map(
        (r) => r.code ?? r.result,
      ),
      ["INPUT_LIMIT", "INVALID_JSON", "INVALID_JSON", "accepted"],
    );
    assert.equal(read(OP_PROJECTION).length, 5);
    assert.equal(signal().revision, 1);
  });

  it("isolates seated spectators and other board members without room-wide fanout", (t) => {
    const { p0, p1, d, attempt, join, leave, loop, intent, read } = setup(
      t,
      "multiplayer",
      { allowSpectators: false, authorizedSpectatorUserIds: ["other-board"] },
    );
    const watch = createMockPresence("u0", { sessionId: "watch" }),
      other = createMockPresence("other-board");
    assert.equal(
      attempt(createMockPresence("__proto__"))?.rejectMessage,
      "SPECTATORS_NOT_ALLOWED",
    );
    assert.equal(attempt(other, false)?.rejectMessage, "NOT_MEMBER");
    assert.ok(attempt(other)?.accept);
    assert.ok(attempt(watch)?.accept);
    join(p1);
    d.clear();
    join(watch, other);
    assert.deepEqual(
      d.byOpCode(OP_PROJECTION).map((m) => m.targetSessionIds),
      [["watch"], [other.sessionId]],
    );
    assert.equal(
      read<ClockSnapshot>(OP_CLOCKS)[0]?.phase,
      "waiting_for_players",
    );
    assert.deepEqual(read<RecipientProjection>(OP_PROJECTION)[0]?.viewer, {
      kind: "spectator",
    });
    d.clear();
    leave(other);
    assert.equal(d.messages.length, 0);
    join(p0);
    d.clear();
    loop(intent(watch));
    assert.equal(read<{ code: string }>(OP_RECEIPT)[0]?.code, "NOT_MEMBER");
    const second = createMockPresence("u0", { sessionId: "second" });
    join(second);
    d.clear();
    leave(p0);
    assert.equal(read<ClockSnapshot>(OP_CLOCKS)[0]?.seats[0]?.connected, true);
    d.clear();
    leave(second);
    assert.equal(read<ClockSnapshot>(OP_CLOCKS)[0]?.seats[0]?.connected, false);
    d.clear();
    leave(watch);
    assert.equal(d.messages.length, 0);
  });

  it("bounds owner view switches and reconstructs both hotseat turns and concession", (t) => {
    const { h, d, p0, join, attempt, loop, intent, read } = setup(t, "hotseat");
    const watch = createMockPresence("u0", { sessionId: "watch" });
    assert.ok(attempt(watch)?.accept);
    join(p0, watch);
    d.clear();
    loop(
      createMatchMessage(watch, OP_SYNC, { hotseatViewSeat: 1 }),
      ...[1.5, -1, 2].map((hotseatViewSeat) =>
        createMatchMessage(p0, OP_SYNC, { hotseatViewSeat }),
      ),
    );
    assert.deepEqual(
      read<RecipientProjection>(OP_PROJECTION).map((p) => p.viewer),
      [{ kind: "spectator" }, ...Array(3).fill({ kind: "seat", seatIndex: 0 })],
    );
    loop(
      intent(p0),
      intent(p0, 1, { actingSeat: 1, intent: { kind: "end_turn" } }),
      intent(p0, 2, { actingSeat: 0, concede: true }),
    );
    const replayId = read<{ replayId: string }>(OP_REPLAY_READY)[0]!.replayId;
    assert.equal(listUserReplays(h.nk, "hotseat-seat-1").length, 0);
    const replay = getMatchReplay(h.nk, "u0", replayId)!;
    assert.deepEqual(
      replay.actions.map((a) => a.seatIndex),
      [0, 1, 0],
    );
    assert.equal(
      buildMatchReplayFrames(h.nk, "u0", replayId, {
        kind: "seat",
        seatIndex: 1,
      }).frames.length,
      4,
    );
  });

  it("kicks a waiting seat and releases its closure", (t) => {
    const { p0, join, advance, loop, d, attempt } = setup(t, "multiplayer", {
      waitingTimeoutMs: 10,
    });
    join(p0);
    advance(10);
    assert.equal(loop(), null);
    assert.deepEqual(d.kicked, [[p0]]);
    assert.equal(attempt(p0)?.rejectMessage, "MATCH_GONE");
  });
  for (const mode of ["bot", "hotseat"] as const)
    it("abandons empty " + mode, (t) => {
      const { p0, join, leave, advance, loop } = setup(t, mode, {
        emptyAbandonTimeoutMs: 10,
      });
      join(p0);
      advance(20);
      assert.ok(loop());
      leave(p0);
      advance(9);
      assert.ok(loop());
      advance(1);
      assert.equal(loop(), null);
    });
  it("bounds replay retries and kicks lingering spectators after closing", (t) => {
    const { h, d, p0, p1, join, attempt, leave, loop, intent, read } = setup(
      t,
      "multiplayer",
      { closingMaxTicks: 4, allowSpectators: true },
    );
    const watch = createMockPresence("watch");
    assert.ok(attempt(watch)?.accept);
    join(p0, p1, watch);
    let attempts = 0;
    h.beforeStorageWrite = () => {
      attempts++;
      throw new Error("offline");
    };
    loop(intent(p0, 0, { concede: true }));
    assert.equal(attempt(p1)?.rejectMessage, "MATCH_CLOSING");
    leave(p0, p1);
    loop();
    loop();
    loop();
    assert.equal(loop(), null);
    assert.equal(attempts, 3);
    assert.deepEqual(
      read<{ replayId: null }>(OP_REPLAY_READY).map((r) => r.replayId),
      [null],
    );
    assert.deepEqual(d.kicked, [[watch]]);
  });
  it("immediately reports a null replay ID on permanent size failure", (t) => {
    const { h, p0, p1, join, loop, intent, read } = setup(t);
    join(p0, p1);
    let attempts = 0;
    h.beforeStorageWrite = () => {
      attempts++;
      throw new Error("REPLAY_TOO_LARGE");
    };
    loop(intent(p0, 0, { concede: true }));
    assert.equal(read<{ replayId: null }>(OP_REPLAY_READY)[0]?.replayId, null);
    loop();
    assert.equal(attempts, 1);
    assert.equal(read(OP_REPLAY_READY).length, 1);
  });

  it("retries series reads independently after replay success", (t) => {
    const { h, join, p0, p1, intent, loop, read } = setup(t, "multiplayer", {
      seriesCode: "series",
      boardIndex: 0,
    });
    join(p0, p1);
    let reads = 0;
    const original = h.nk.storageRead;
    t.mock.method(
      h.nk,
      "storageRead",
      (requests: nkruntime.StorageReadRequest[]) => {
        if (requests[0]?.collection === "tcg_team_series" && ++reads === 1)
          throw new Error("temporary");
        return original(requests);
      },
    );
    let writes = 0;
    h.beforeStorageWrite = () => {
      writes++;
    };
    loop(intent(p0, 0, { concede: true }));
    assert.equal(read(OP_REPLAY_READY).length, 1);
    loop();
    loop();
    assert.equal(reads, 2);
    assert.equal(writes, 1);
    assert.equal(read(OP_REPLAY_READY).length, 1);
  });
  it("contains pack projection, bot, clock and dispatch exceptions", (t) => {
    const { logger, p0, join, d, loop, intent, read, signal } = setup(t, "bot");
    join(p0);
    for (let i = 0; i < 4; i++) loop();
    d.clear();
    const fail = () => {
      throw new Error("pack failure");
    };
    const project = t.mock.method(AuthorityOwner.prototype, "project", fail);
    loop(createMatchMessage(p0, OP_SYNC, {}));
    project.mock.restore();
    const facts = t.mock.method(
      AuthorityOwner.prototype,
      "getClockFacts",
      fail,
    );
    loop(createMatchMessage(p0, OP_SYNC, {}));
    facts.mock.restore();
    const dispatch = t.mock.method(AuthorityOwner.prototype, "dispatch", fail);
    loop(intent(p0));
    dispatch.mock.restore();
    assert.equal(
      read<{ code: string; serverRevision?: number }>(OP_RECEIPT)[0]?.code,
      "MODULE_INTERNAL_ERROR",
    );
    assert.equal(
      read<{ serverRevision?: number }>(OP_RECEIPT)[0]?.serverRevision,
      0,
    );
    assert.ok(logger.entries.filter((e) => e.level === "error").length >= 4);
    loop(intent(p0));
    assert.equal(signal().revision, 1);
  });

  for (const [formatId, count] of [
    ["demo-ffa", 3],
    ["demo-ffa", 4],
    ["demo-2v2", 4],
  ] as const)
    it(
      formatId === "demo-2v2"
        ? "resolves 2v2 timeouts by team"
        : "eliminates one expired FFA seat among " + count,
      (t) => {
        const h = createMockNakama(),
          logger = createMockLogger(),
          ctx = createMockContext();

        const players = Array.from({ length: count }, (_, i) => ({
          presence: createMockPresence("u" + i),
          properties: { packId: "demo-elements", formatId },
        }));
        const match = (entries: nkruntime.MatchmakerResult[]) =>
          matchmakerMatched(ctx, logger, h.nk, entries);
        assert.throws(() => match([]), /INVALID_SEAT_COUNT/);
        assert.throws(() => match(players.slice(0, 2)), /INVALID_SEAT_COUNT/);
        assert.throws(
          () => match([...players, ...players]),
          /INVALID_SEAT_COUNT/,
        );
        for (const mismatch of [
          { formatId: "demo-1v1" },
          { packId: "different" },
        ])
          assert.throws(
            () =>
              match(
                players.map((m, i) =>
                  i === 1
                    ? { ...m, properties: { ...m.properties, ...mismatch } }
                    : m,
                ),
              ),
            /INVALID_/,
          );
        match(players);
        const params = h.createdMatches[0]!.params;
        assert.equal(params.allowSpectators, false);
        if (formatId === "demo-2v2")
          assert.deepEqual(
            (params.seats as { teamId: string }[]).map((s) => s.teamId),
            ["alpha", "alpha", "beta", "beta"],
          );
        const { join, leave, advance, loop, signal, intent, read, d } = setup(
          t,
          "multiplayer",
          params,
        );
        join(...players.map((p) => p.presence));
        advance(120_001);
        loop();
        loop();
        const { gameOver, revision } = signal();
        if (formatId === "demo-2v2") {
          assert.equal(gameOver?.winningTeamId, "beta");
          assert.deepEqual(gameOver?.losingSeats, [0, 1]);
          assert.deepEqual(gameOver?.winningSeats, [2, 3]);
        } else {
          assert.equal(revision, 1);
          assert.equal(gameOver, null);
          d.clear();
          leave(players[0]!.presence);
          assert.equal(
            read<ClockSnapshot>(OP_CLOCKS)[0]?.seats[0]?.reconnectDeadlineMs,
            null,
          );
          const prompt =
            read<RecipientProjection>(OP_PROJECTION)[0]?.legalActions?.prompt;
          assert.ok(prompt);
          loop(
            intent(players[1]!.presence, 1, {
              intent: {
                kind: "prompt_response",
                promptId: prompt.promptId,
                optionId: "clockwise",
              },
            }),
          );
          loop(intent(players[1]!.presence, 2));
          assert.equal(signal().revision, 3);
          if (count === 4) {
            // A pack that cannot concede the next timeout must not award a win to seat 0.
            t.mock.method(AuthorityOwner.prototype, "dispatch", () => {
              throw new Error("unsupported");
            });
            advance(120_001);
            loop();
            assert.deepEqual(signal().gameOver?.winningSeats, [1, 3]);
          }
        }
      },
    );
});

describe("RPC validation and storage contracts", () => {
  afterEach(() => clearPackCacheForTests());
  function setup() {
    const h = createMockNakama(),
      logger = createMockLogger();
    function call<T>(fn: nkruntime.RpcFunction, body: unknown, userId = "u0") {
      return parseRpc<T>(
        fn(createMockContext({ userId }), logger, h.nk, JSON.stringify(body)),
      );
    }
    function value<T>(fn: nkruntime.RpcFunction, body: unknown, userId = "u0") {
      const result = call<T>(fn, body, userId);
      assert.ok(result.ok, JSON.stringify(result));
      return result.value;
    }
    return { call, value, h, logger };
  }
  const format = { packId: "demo-elements", formatId: "demo-1v1" };
  it("rejects invalid envelopes and fields, logging private errors only on the server", () => {
    const { h, call, logger } = setup();
    for (const body of [null, [], true, 1, "text"])
      assert.deepEqual(call(rpcReplayList, body), {
        ok: false,
        error: "INVALID_PAYLOAD",
      });
    assert.deepEqual(
      parseRpc(rpcGetPack(createMockContext(), logger, h.nk, "{")),
      { ok: false, error: "INVALID_JSON" },
    );
    const cases: [nkruntime.RpcFunction, unknown, string][] = [
      [rpcGetPack, { packId: " " }, "INVALID_PACK_ID"],
      [
        rpcRoomCreate,
        { ...format, allowSpectators: "true" },
        "INVALID_ALLOW_SPECTATORS",
      ],
      [rpcRoomJoin, { roomCode: "room", seatIndex: 0.1 }, "INVALID_SEAT_INDEX"],
      [rpcSeriesJoin, { team: "C", boardIndex: 0 }, "INVALID_TEAM"],
      [rpcSeriesJoin, { team: "A" }, "INVALID_BOARD_INDEX"],
      [
        rpcDeckSave,
        { ...format, deck: { sections: { main: [1] } } },
        "INVALID_DECK",
      ],
      [rpcDeckList, { cursor: 1 }, "INVALID_CURSOR"],
      [rpcReplayList, { limit: 0 }, "INVALID_LIMIT"],
    ];
    for (const [fn, body, error] of cases)
      assert.deepEqual(call(fn, body), { ok: false, error });
    h.beforeStorageWrite = () => {
      throw new Error("secret backend detail");
    };
    assert.deepEqual(call(rpcRoomCreate, format), {
      ok: false,
      error: "INTERNAL_ERROR",
    });
    assert.ok(
      logger.entries.some(
        (entry) =>
          entry.level === "error" &&
          entry.args.includes("secret backend detail"),
      ),
    );
  });
  it("shows authenticated spectators only redacted opt-in rooms and series", () => {
    const { value } = setup();
    const { roomCode } = value<PrivateRoomView>(rpcRoomCreate, {
      ...format,
      allowSpectators: true,
    });
    const room = value<PrivateRoomView>(rpcRoomStatus, { roomCode }, "viewer");
    assert.equal(room.seats[0]?.deckReady, true);
    assert.equal(room.seats[0]?.deck, undefined);
    const { seriesCode } = value<TeamSeriesView>(rpcSeriesCreate, {
      ...format,
      formatId: "demo-3on3",
      allowSpectators: true,
    });
    const series = value<TeamSeriesView>(
      rpcSeriesStatus,
      { seriesCode },
      "viewer",
    );
    assert.equal(series.boards[0]?.teamADeckReady, true);
    assert.equal(series.boards[0]?.teamADeck, undefined);
  });
  it("saves unnamed Deck Lab drafts with empty optional metadata", () => {
    const { h, value } = setup();
    const saved = value<{ name: string }>(rpcDeckSave, {
      ...format,
      name: "",
      deck: {
        name: "",
        deckId: "",
        sections: demoDecks(h).ember.sections,
        cosmetics: { sleeveId: "", playmatId: "", resourceSkinId: "" },
      },
    });
    assert.equal(saved.name, "Untitled Deck");
  });

  it("reports a version conflict when a deck changes between read and delete", (t) => {
    const { h, call, value } = setup();
    const input = { ...format, deckId: "draft", deck: demoDecks(h).ember };
    const saved = value<{ version: string }>(rpcDeckSave, input);
    const remove = h.nk.storageDelete;
    t.mock.method(
      h.nk,
      "storageDelete",
      (requests: nkruntime.StorageDeleteRequest[]) => {
        value(rpcDeckSave, { ...input, name: "Updated draft" });
        remove(requests);
      },
    );
    assert.deepEqual(
      call(rpcDeckDelete, { ...input, expectedVersion: saved.version }),
      {
        ok: false,
        error: "VERSION_CONFLICT",
      },
    );
  });

  it("paginates decks and protects saves and deletes from stale versions", () => {
    const { h, call, value } = setup();
    const input = { ...format, deckId: "first", deck: demoDecks(h).ember };
    const saved = value<{ version: string }>(rpcDeckSave, input);
    assert.ok(saved.version);
    value(rpcDeckSave, { ...input, deckId: "second" });
    type Page = { decks: { deckId: string }[]; cursor?: string };
    const first = value<Page>(rpcDeckList, { limit: 1 });
    assert.ok(first.cursor);
    assert.equal(first.decks[0]?.deckId, "first");
    const second = value<Page>(rpcDeckList, { cursor: first.cursor });
    assert.equal(second.decks[0]?.deckId, "second");
    assert.equal(second.cursor, undefined);
    for (const fn of [rpcDeckSave, rpcDeckDelete])
      assert.deepEqual(call(fn, { ...input, expectedVersion: "stale" }), {
        ok: false,
        error: "VERSION_CONFLICT",
      });
    value(rpcDeckDelete, { ...input, expectedVersion: saved.version });
  });
  it("pages newest replays first, validates viewer seats and fails closed on missing participants", () => {
    const { h, call, value } = setup();
    const replay = buildRealDemoReplay(h, {
      matchId: "page",
      replayId: "old",
      recordedAtMs: 100,
    });
    saveMatchReplay(h.nk, replay, ["u0"]);
    saveMatchReplay(h.nk, { ...replay, replayId: "new", recordedAtMs: 200 }, [
      "u0",
    ]);
    type Page = { replays: { replayId: string }[]; cursor?: string };
    const first = value<Page>(rpcReplayList, { limit: 1 });
    assert.ok(first.cursor);
    assert.equal(first.replays[0]?.replayId, "new");
    const second = value<Page>(rpcReplayList, {
      cursor: first.cursor,
      limit: 1,
    });
    assert.equal(second.replays[0]?.replayId, "old");
    assert.equal(second.cursor, undefined);
    for (const viewerSeat of [-2, 0.5, 2, "1", null])
      assert.deepEqual(call(rpcReplayFrames, { replayId: "old", viewerSeat }), {
        ok: false,
        error: "INVALID_VIEWER_SEAT",
      });
    value(rpcReplayFrames, { replayId: "old", viewerSeat: -1 });
    saveMatchReplay(h.nk, replay, []);
    for (const fn of [rpcReplayFrames, rpcReplayGet])
      assert.deepEqual(call(fn, { replayId: "old" }), {
        ok: false,
        error: "REPLAY_NOT_FOUND",
      });
  });

  it("caches effectiveCatalog per formatId, records seatCount on ReplaySummary, and stitches 4-seat 150-action chunked replays with redaction and time budgets", () => {
    const { h, call, value } = setup();
    const demoPack = loadPack(h.nk, "demo-elements");
    const firstLookup = getFormatOrThrow(demoPack, "demo-ffa");
    const secondLookup = getFormatOrThrow(demoPack, "demo-ffa");
    assert.equal(firstLookup.effectiveCatalog, secondLookup.effectiveCatalog);

    const syntheticRules = `
      var kernel = sdk.kernel;
      exports.default = {
        packId: "synthetic-ffa4",
        packVersion: "1.0.0",
        boardTopology: { layoutMode: "ffa_ring", cardZones: [] },
        validateDeck: function() { return kernel.ok(true); },
        createInitialState: function() { return kernel.ok({ turn: 1, active: 0, step: 0 }); },
        dispatch: function(state, seatIndex, intent) {
          if (seatIndex !== state.active) return kernel.fail("NOT_ACTIVE", "Wrong seat");
          var next = { turn: state.turn, active: (state.active + 1) % 4, step: state.step + 1 };
          if (next.active === 0) next.turn += 1;
          var done = next.step >= 150;
          return kernel.ok({
            state: next,
            events: [
              { seq: 0, kind: "step_public", actorSeat: seatIndex, payload: { step: next.step }, visibility: { kind: "public" } },
              { seq: 0, kind: "step_private", actorSeat: seatIndex, payload: { secret: intent.secret || "none" }, visibility: { kind: "seat", seatIndex: seatIndex } }
            ],
            gameOver: done ? { reason: "complete", winningSeats: [0], losingSeats: [1, 2, 3] } : null
          });
        },
        projectForSeat: function(state, viewer) {
          var seats = [0, 1, 2, 3].map(function(i) { return { seatIndex: i, playerId: "u" + i, eliminated: false }; });
          return {
            protocolVersion: kernel.PLATFORM_PROTOCOL_VERSION,
            matchId: "ffa-150",
            packId: "synthetic-ffa4",
            packVersion: "1.0.0",
            formatId: "ffa-4",
            revision: 0,
            turnNumber: state.turn,
            phase: "main",
            viewer: viewer,
            seats: seats,
            turn: { activeSeats: [state.active], turnDirection: "clockwise", prioritySeats: [state.active] },
            topology: { layoutMode: "ffa_ring", cardZones: [] },
            zones: [],
            combat: null,
            recentEvents: [],
            legalActions: viewer.kind === "seat" ? { seatIndex: viewer.seatIndex, revision: 0, actions: [], prompt: null, canConcede: true } : null,
            gameOver: null
          };
        },
        queryLegalActions: function(_s, seatIndex) { return { seatIndex: seatIndex, revision: 0, actions: [], prompt: null, canConcede: true }; },
        extractClockFacts: function(state) {
          return { terminal: state.step >= 150, turnNumber: state.turn, turnOwnerSeats: [state.active], decisionSeats: [], turnClockRunning: true, decisionClockRunning: false };
        }
      };
    `;
    const formatObj = {
      formatId: "ffa-4",
      name: { en: "FFA 4" },
      seatCount: 4,
      turnSchedule: "alternating_seat" as const,
      roomKind: "single_table" as const,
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
    };
    const deck = { sections: { main: ["SYN-1"] } };
    h.registerVirtualPack({
      manifest: {
        schema: "tcg-pack-manifest-1",
        packId: "synthetic-ffa4",
        packVersion: "1.0.0",
        engineCompat: {
          protocolVersion: PLATFORM_PROTOCOL_VERSION,
          minSdkVersion: "1.0.0",
        },
        name: { en: "Synthetic FFA4" },
        locales: ["en"],
        defaultLocale: "en",
        formats: [formatObj],
        presets: [
          {
            id: "p",
            name: { en: "P" },
            colors: ["red"],
            formatIds: ["ffa-4"],
            deck,
          },
        ],
        cardFiles: ["cards.json"],
        boardFile: "board.json",
        rulesEntry: "rules.ts",
      },
      board: { layoutMode: "ffa_ring", cardZones: [] },
      catalog: {
        packId: "synthetic-ffa4",
        packVersion: "1.0.0",
        cards: {
          "SYN-1": {
            cardId: "SYN-1",
            setId: "S1",
            name: { en: "Unit" },
            cardType: "unit",
            colors: ["red"],
            cost: 1,
            stats: { ap: 1, hp: 1 },
            traits: [],
            keywords: [],
          },
        },
      },
      rulesSource: syntheticRules,
    });

    const pack = loadPack(h.nk, "synthetic-ffa4");
    const { format, effectiveCatalog } = getFormatOrThrow(pack, "ffa-4");
    const seed = {
      matchId: "ffa-150",
      packId: pack.manifest.packId,
      packVersion: pack.manifest.packVersion,
      formatId: format.formatId,
      randomSeed: "ffa-seed-150",
      seats: [0, 1, 2, 3].map((i) => ({
        seatIndex: i,
        playerId: `u${i}`,
        displayName: `P${i}`,
        deck,
      })),
    };
    const authRes = AuthorityOwner.create({
      module: pack.module,
      seed,
      format,
      catalog: effectiveCatalog,
      catalogAlreadyOverridden: true,
      membership: [0, 1, 2, 3].map((i) => ({ userId: `u${i}`, seatIndex: i })),
    });
    assert.equal(authRes.ok, true);
    if (!authRes.ok) throw new Error("Failed to create 4-seat authority");
    const auth = authRes.value;

    for (let step = 0; step < 150; step++) {
      const seat = step % 4;
      const res = auth.dispatch(`u${seat}`, {
        protocolVersion: PLATFORM_PROTOCOL_VERSION,
        matchId: "ffa-150",
        requestId: `req-${step}`,
        expectedRevision: step,
        intent: { kind: "step", secret: `sec-${seat}-${step}` },
      });
      assert.equal(res.receipt.result, "accepted");
    }

    const replay: ReplayRecord = {
      schema: "tcg-replay-1",
      replayId: "rep-ffa-150",
      packId: pack.manifest.packId,
      packVersion: pack.manifest.packVersion,
      formatId: format.formatId,
      recordedAtMs: 5000,
      seed,
      actions: auth.getActionLog(),
      gameOver: auth.getGameOver(),
    };
    assert.equal(replay.actions.length, 150);

    const summary = saveMatchReplay(h.nk, replay, ["u0", "u1", "u2", "u3"]);
    assert.equal(summary.seatCount, 4);
    assert.equal(summary.actionCount, 150);

    type FramesResult = ReturnType<typeof buildMatchReplayFrames>;
    const full = value<FramesResult>(rpcReplayFrames, {
      replayId: "rep-ffa-150",
      viewerSeat: 2,
    });
    assert.equal(full.seatCount, 4);
    assert.equal(full.totalFrames, 151);
    assert.equal(full.truncated, false);
    assert.equal(full.frames.length, 151);
    assert.equal(full.frames[0]!.projection.legalActions, null);

    // Stitch in chunks of 45 with compactTopology
    const stitched: FramesResult["frames"] = [];
    let startStep = 0;
    while (true) {
      const chunk = value<FramesResult>(rpcReplayFrames, {
        replayId: "rep-ffa-150",
        viewerSeat: 2,
        startStep,
        maxFrames: 45,
        compactTopology: true,
        includeLegalActions: false,
      });
      assert.equal(chunk.seatCount, 4);
      assert.equal(chunk.totalFrames, 151);
      assert.ok(chunk.topology);
      for (const frame of chunk.frames) {
        assert.equal("topology" in frame.projection, false);
        assert.equal(frame.projection.legalActions, null);
        if (frame.action) {
          if (frame.action.seatIndex === 2) {
            assert.equal(frame.action.events.length, 2);
            assert.equal(
              (frame.action.intent as { secret?: string }).secret,
              `sec-2-${frame.stepIndex - 1}`,
            );
          } else {
            assert.equal(frame.action.events.length, 1);
            assert.equal("secret" in (frame.action.intent ?? {}), false);
          }
        }
        assert.deepEqual(
          { ...frame.projection, topology: chunk.topology },
          full.frames[frame.stepIndex]!.projection,
        );
        assert.deepEqual(frame.action, full.frames[frame.stepIndex]!.action);
        stitched.push(frame);
      }
      if (!chunk.truncated) {
        assert.equal(chunk.nextStartStep, 151);
        break;
      }
      startStep = chunk.nextStartStep;
    }
    assert.equal(stitched.length, 151);

    // Budget-limited call truncates cleanly with >= 1 frame
    const budgeted = buildMatchReplayFrames(
      h.nk,
      "u2",
      "rep-ffa-150",
      { kind: "seat", seatIndex: 2 },
      { startStep: 25, maxFrames: 50, maxBuildMs: 0 },
    );
    assert.equal(budgeted.truncated, true);
    assert.equal(budgeted.frames.length, 1);
    assert.equal(budgeted.frames[0]!.stepIndex, 25);
    assert.equal(budgeted.nextStartStep, 26);

    // Parameter validation
    for (const bad of [
      { startStep: -1 },
      { maxFrames: 0 },
      { maxFrames: 201 },
      { compactTopology: "yes" },
      { includeLegalActions: 1 },
    ]) {
      const res = call(rpcReplayFrames, { replayId: "rep-ffa-150", ...bad });
      assert.equal(res.ok, false);
    }
  });
});

describe("bot-first cooldown, reject backoff, and human disconnect pause", () => {
  afterEach(() => clearPackCacheForTests());

  function botSetup(
    t: import("node:test").TestContext,
    options: { botFirst?: boolean; allowSpectators?: boolean } = {},
  ) {
    let now = 2_000_000;
    t.mock.method(Date, "now", () => now);
    const h = createMockNakama();
    const logger = createMockLogger();
    const d = createMockDispatcher();
    const { ember, tide } = demoDecks(h);
    const matchId = `bot-hardening-${options.botFirst ? "b0" : "h0"}.test`;
    const ctx = createMockContext({ matchId, executionMode: "match" });
    const seats = options.botFirst
      ? [
          {
            seatIndex: 0,
            userId: "bot-seat-0",
            displayName: "Practice Bot 0",
            isBot: true,
            deck: ember,
          },
          {
            seatIndex: 1,
            userId: "human-1",
            displayName: "Human 1",
            isBot: false,
            deck: tide,
          },
        ]
      : [
          {
            seatIndex: 0,
            userId: "human-0",
            displayName: "Human 0",
            isBot: false,
            deck: ember,
          },
          {
            seatIndex: 1,
            userId: "bot-seat-1",
            displayName: "Practice Bot 1",
            isBot: true,
            deck: tide,
          },
        ];
    const { state } = matchInit(ctx, logger, h.nk, {
      packId: "demo-elements",
      formatId: "demo-1v1",
      roomCode: "BOT123",
      roomMode: "bot",
      hostUserId: options.botFirst ? "human-1" : "human-0",
      allowSpectators: options.allowSpectators ?? false,
      randomSeed: "bot-hardening-seed",
      seats,
    });
    const args = [ctx, logger, h.nk, d, 1, state] as const;
    t.after(() => matchTerminate(...args, 0));
    return {
      h,
      logger,
      d,
      ctx,
      state,
      join: (...p: nkruntime.Presence[]) => matchJoin(...args, p),
      leave: (...p: nkruntime.Presence[]) => matchLeave(...args, p),
      attempt: (p: nkruntime.Presence, spectate = true) =>
        matchJoinAttempt(...args, p, spectate ? { spectator: "true" } : {}),
      loop: (...msgs: nkruntime.MatchMessage[]) => matchLoop(...args, msgs),
      signal: () =>
        JSON.parse(matchSignal(...args, "")!.data!) as { revision: number },
      advance: (ms: number) => {
        now += ms;
      },
    };
  }

  it("sets initial cooldown=4 when seat-0 bot faces seat-1 human so human gets initial projection first", (t) => {
    const { d, join, loop, signal } = botSetup(t, { botFirst: true });
    const human1 = createMockPresence("human-1", { sessionId: "s-h1" });
    join(human1);
    const initialProj = d
      .byOpCode(OP_PROJECTION)
      .map((m) => d.parseJson<RecipientProjection>(m));
    assert.equal(initialProj.length, 1);
    assert.deepEqual(initialProj[0]!.viewer, { kind: "seat", seatIndex: 1 });
    assert.equal(signal().revision, 0);

    // 4 ticks decrement cooldown 4 -> 3 -> 2 -> 1 -> 0; bot does not act yet
    for (let tick = 1; tick <= 4; tick++) {
      d.clear();
      loop();
      assert.equal(signal().revision, 0, `cooldown active on tick ${tick}`);
    }
    // 5th tick: seat-0 bot acts
    d.clear();
    loop();
    assert.equal(signal().revision, 1);
  });

  it("backs off on rejected bot actions and pauses bot ticks when no non-spectator human is connected", (t) => {
    const { logger, d, join, leave, attempt, loop, signal } = botSetup(t, {
      botFirst: true,
      allowSpectators: true,
    });
    const human1 = createMockPresence("human-1", { sessionId: "s-h1" });
    const spectator = createMockPresence("spec-1", { sessionId: "s-spec" });
    assert.equal(attempt(spectator, true)?.accept, true);
    join(human1, spectator);

    // Wait out initial 4-tick cooldown (4 ticks)
    for (let i = 0; i < 4; i++) loop();

    // Force bot dispatch rejection via mock; expect backoff 5, then 10
    let failBot = true;
    const origDispatch = AuthorityOwner.prototype.dispatch;
    t.mock.method(
      AuthorityOwner.prototype,
      "dispatch",
      function (
        this: AuthorityOwner,
        userId: string,
        rawEnvelope: Parameters<AuthorityOwner["dispatch"]>[1],
        nowMs?: number,
      ) {
        if (failBot && userId.startsWith("bot-")) {
          return {
            receipt: {
              protocolVersion: PLATFORM_PROTOCOL_VERSION,
              matchId: this.matchId,
              requestId: "mock",
              result: "rejected",
              code: "RULE_REJECTED",
              message: "forced bot reject",
            },
            replayed: false,
            changed: false,
            events: [],
            gameOver: null,
          };
        }
        return origDispatch.call(this, userId, rawEnvelope, nowMs);
      },
    );

    // Tick 5: bot tries, rejected -> botConsecutiveRejects=1, botCooldownTicks=5
    loop();
    assert.equal(signal().revision, 0);
    assert.ok(
      logger.entries.some(
        (e) => e.level === "warn" && e.format.includes("Bot dispatch rejected"),
      ),
    );
    // Next 5 ticks decrement 5 -> 0 without retrying
    for (let i = 0; i < 5; i++) {
      loop();
      assert.equal(signal().revision, 0);
    }
    // Next tick: bot tries again, rejected -> botConsecutiveRejects=2, botCooldownTicks=10
    loop();
    assert.equal(signal().revision, 0);

    // Human disconnects while spectator remains connected -> bot ticks pause completely
    leave(human1);
    failBot = false;
    for (let i = 0; i < 20; i++) {
      d.clear();
      loop();
      assert.equal(signal().revision, 0);
    }

    // Human reconnects -> cooldown resumes and bot dispatches once 10-tick backoff elapses
    join(human1);
    for (let i = 0; i < 10; i++) {
      loop();
      assert.equal(signal().revision, 0);
    }
    loop();
    assert.equal(signal().revision, 1);
  });

  it("caps bot reject backoff at 50 ticks and resets on valid progress", (t) => {
    const { d, join, loop, signal } = botSetup(t, { botFirst: true });
    const human1 = createMockPresence("human-1", { sessionId: "s-h1" });
    join(human1);

    // Wait out initial 4-tick cooldown
    for (let i = 0; i < 4; i++) loop();

    let rejectCount = 0;
    let shouldReject = true;
    const origDispatch = AuthorityOwner.prototype.dispatch;
    t.mock.method(
      AuthorityOwner.prototype,
      "dispatch",
      function (
        this: AuthorityOwner,
        userId: string,
        rawEnvelope: Parameters<AuthorityOwner["dispatch"]>[1],
        nowMs?: number,
      ) {
        if (shouldReject && userId.startsWith("bot-")) {
          rejectCount++;
          return {
            receipt: {
              protocolVersion: PLATFORM_PROTOCOL_VERSION,
              matchId: this.matchId,
              requestId: "mock",
              result: "rejected",
              code: "RULE_REJECTED",
              message: "forced bot reject",
            },
            replayed: false,
            changed: false,
            events: [],
            gameOver: null,
          };
        }
        return origDispatch.call(this, userId, rawEnvelope, nowMs);
      },
    );

    // Trigger 11 consecutive rejects -> backoff reaches cap of 50 ticks (5*10=50, 5*11 capped at 50)
    for (let r = 1; r <= 11; r++) {
      loop();
      assert.equal(rejectCount, r);
      const waitTicks = Math.min(50, 5 * r);
      for (let w = 0; w < waitTicks; w++) {
        loop();
        assert.equal(rejectCount, r);
      }
    }

    // Next reject clears when shouldReject=false and bot executes cleanly on next attempt
    shouldReject = false;
    d.clear();
    loop();
    assert.equal(signal().revision, 1);
    assert.equal(d.byOpCode(OP_PROJECTION).length, 1);
  });

  it("handles reordered seatIndex in bot matches, spectator chunked replay parity, matchmaker guards, and eliminated FFA seat disconnects", (t) => {
    const h = createMockNakama();
    const logger = createMockLogger();
    const d = createMockDispatcher();
    const ctx = createMockContext({
      matchId: "reordered-bot.test",
      executionMode: "match",
    });

    const { ember: demoEmber, tide: demoTide } = demoDecks(h);
    const { state } = matchInit(ctx, logger, h.nk, {
      packId: "demo-elements",
      formatId: "demo-1v1",
      roomCode: "REORD1",
      roomMode: "bot",
      hostUserId: "human-0",
      randomSeed: "reordered-seed",
      // Deliberately place seatIndex 1 before seatIndex 0 so array index != seatIndex
      seats: [
        {
          seatIndex: 1,
          userId: "bot-seat-1",
          displayName: "Bot 1",
          isBot: true,
          deck: demoTide,
        },
        {
          seatIndex: 0,
          userId: "human-0",
          displayName: "Human 0",
          isBot: false,
          deck: demoEmber,
        },
      ],
    });
    const args = [ctx, logger, h.nk, d, 1, state] as const;
    try {
      const human0 = createMockPresence("human-0", { sessionId: "s-h0" });
      matchJoin(...args, [human0]);
      // Phantom leave for unknown session must not broadcast projections
      d.clear();
      matchLeave(...args, [
        createMockPresence("unknown", { sessionId: "never-joined" }),
      ]);
      assert.equal(d.byOpCode(OP_PROJECTION).length, 0);

      // Bot is seatIndex 1 (at seats[0]); wait 4 cooldown ticks, then bot acts on tick 5.
      // Without seatIndex lookup, seats[1] would resolve to human-0 and fail with NOT_ACTIVE.
      for (let i = 0; i < 4; i++) {
        matchLoop(...args, []);
        const sigMid = JSON.parse(matchSignal(...args, "")!.data!) as {
          revision: number;
        };
        assert.equal(sigMid.revision, 0);
      }
      matchLoop(...args, []);
      const sig = JSON.parse(matchSignal(...args, "")!.data!) as {
        revision: number;
      };
      assert.equal(sig.revision, 1);
    } finally {
      matchTerminate(...args, 0);
    }

    // matchmakerMatched guards against team_series and duplicate userId
    assert.throws(
      () =>
        matchmakerMatched(
          createMockContext({ executionMode: "matchmaker" }),
          logger,
          h.nk,
          [
            {
              presence: createMockPresence("u0"),
              properties: { packId: "demo-elements", formatId: "demo-3on3" },
            },
            {
              presence: createMockPresence("u1"),
              properties: { packId: "demo-elements", formatId: "demo-3on3" },
            },
          ],
        ),
      /INVALID_FORMAT_ID/,
    );
    assert.throws(
      () =>
        matchmakerMatched(
          createMockContext({ executionMode: "matchmaker" }),
          logger,
          h.nk,
          [
            {
              presence: createMockPresence("dup-user", { sessionId: "s1" }),
              properties: { packId: "demo-elements", formatId: "demo-1v1" },
            },
            {
              presence: createMockPresence("dup-user", { sessionId: "s2" }),
              properties: { packId: "demo-elements", formatId: "demo-1v1" },
            },
          ],
        ),
      /INVALID_SEAT_USERS/,
    );
    assert.throws(
      () =>
        matchmakerMatched(
          createMockContext({ executionMode: "matchmaker" }),
          logger,
          h.nk,
          [
            {
              presence: createMockPresence("p1"),
              properties: {
                packId: "demo-elements",
                formatId: "demo-1v1",
                presetId: "   ",
              },
            },
            {
              presence: createMockPresence("p2"),
              properties: { packId: "demo-elements", formatId: "demo-1v1" },
            },
          ],
        ),
      /INVALID_PRESET_ID/,
    );
    assert.throws(
      () =>
        matchmakerMatched(
          createMockContext({ executionMode: "matchmaker" }),
          logger,
          h.nk,
          [
            {
              presence: createMockPresence("p1"),
              properties: { packId: "demo-elements", formatId: "demo-1v1" },
            },
            {
              presence: createMockPresence("p2"),
              properties: {
                packId: "demo-elements",
                formatId: "demo-1v1",
                deckId: 42 as unknown as string,
              },
            },
          ],
        ),
      /INVALID_DECK_ID/,
    );

    // Voluntary concede + disconnect in 3P FFA must NOT trigger disconnect timeout for eliminated seat
    let ffaNow = 3_000_000;
    t.mock.method(Date, "now", () => ffaNow);
    const { ember, tide } = demoDecks(h);
    const ffaCtx = createMockContext({
      matchId: "ffa-elim-dc.test",
      executionMode: "match",
    });
    const ffaInit = matchInit(ffaCtx, logger, h.nk, {
      packId: "demo-elements",
      formatId: "demo-ffa",
      roomCode: "FFA301",
      roomMode: "multiplayer",
      hostUserId: "u0",
      randomSeed: "ffa-elim-dc-seed",
      seats: [
        {
          seatIndex: 0,
          userId: "u0",
          displayName: "P0",
          isBot: false,
          deck: ember,
        },
        {
          seatIndex: 1,
          userId: "u1",
          displayName: "P1",
          isBot: false,
          deck: tide,
        },
        {
          seatIndex: 2,
          userId: "u2",
          displayName: "P2",
          isBot: false,
          deck: ember,
        },
      ],
    });
    const ffaArgs = [ffaCtx, logger, h.nk, d, 1, ffaInit.state] as const;
    try {
      const p0 = createMockPresence("u0");
      const p1 = createMockPresence("u1");
      const p2 = createMockPresence("u2");
      matchJoin(...ffaArgs, [p0, p1, p2]);
      d.clear();
      // Seat 0 voluntarily concedes -> eliminated, match continues between seats 1 & 2
      matchLoop(...ffaArgs, [
        createMatchMessage(p0, OP_INTENT, {
          protocolVersion: PLATFORM_PROTOCOL_VERSION,
          matchId: "ffa-elim-dc.test",
          requestId: "ffa-concede-0",
          expectedRevision: 0,
          concede: true,
        }),
      ]);
      // Seat 0 leaves after conceding
      matchLeave(...ffaArgs, [p0]);
      // Advance 60s then have seat 1 resolve prompt & end turn so seat 2's turn starts,
      // then advance 70s (130s total since seat 0 left -> proves seat 0 has no disconnect expiry).
      ffaNow += 60_000;
      const projAfterConcede = d
        .byOpCode(OP_PROJECTION)
        .map((m) => d.parseJson<RecipientProjection>(m))
        .filter((p) => p.viewer.kind === "seat" && p.viewer.seatIndex === 1)
        .pop();
      const dirPrompt = projAfterConcede?.legalActions?.prompt;
      if (dirPrompt) {
        matchLoop(...ffaArgs, [
          createMatchMessage(p1, OP_INTENT, {
            protocolVersion: PLATFORM_PROTOCOL_VERSION,
            matchId: "ffa-elim-dc.test",
            requestId: "ffa-dir",
            expectedRevision: 1,
            intent: {
              kind: "prompt_response",
              promptId: dirPrompt.promptId,
              optionId: "clockwise",
            },
          }),
        ]);
      }
      const revBeforePass = (
        JSON.parse(matchSignal(...ffaArgs, "")!.data!) as { revision: number }
      ).revision;
      matchLoop(...ffaArgs, [
        createMatchMessage(p1, OP_INTENT, {
          protocolVersion: PLATFORM_PROTOCOL_VERSION,
          matchId: "ffa-elim-dc.test",
          requestId: "ffa-pass-1",
          expectedRevision: revBeforePass,
          intent: { kind: "end_turn" },
        }),
      ]);
      const revAfterPass = (
        JSON.parse(matchSignal(...ffaArgs, "")!.data!) as { revision: number }
      ).revision;
      assert.ok(revAfterPass > revBeforePass);
      ffaNow += 70_000; // 130s total since seat 0 left, only 70s on seat 2's turn
      matchLoop(...ffaArgs, []);
      const sigMid = JSON.parse(matchSignal(...ffaArgs, "")!.data!) as {
        gameOver: ReplayRecord["gameOver"];
      };
      assert.equal(sigMid.gameOver, null);

      // Now if seat 2 times out while pack dispatch fails, seat 0 must still be in losingSeats, NOT winningSeats
      const dispMock = t.mock.method(
        AuthorityOwner.prototype,
        "dispatch",
        () => {
          throw new Error("cannot concede");
        },
      );
      ffaNow += 60_000;
      matchLoop(...ffaArgs, []);
      dispMock.mock.restore();
      const sigEnd = JSON.parse(matchSignal(...ffaArgs, "")!.data!) as {
        gameOver: ReplayRecord["gameOver"];
      };
      assert.deepEqual(sigEnd.gameOver?.winningSeats, [1]);
      assert.ok(sigEnd.gameOver?.losingSeats.includes(0));
      assert.ok(sigEnd.gameOver?.losingSeats.includes(2));
    } finally {
      matchTerminate(...ffaArgs, 0);
    }

    // Spectator chunked replay parity + startStep >= totalFrames
    const replay = buildRealDemoReplay(h, {
      replayId: "rep-spec-chunk",
      recordedAtMs: 7_000,
      matchId: "m-spec-chunk",
    });
    saveMatchReplay(h.nk, replay, ["u0", "u1"]);
    // Past-end startStep short-circuits without calling loadPack (even on cold cache)
    clearPackCacheForTests();
    const readsBeforePastEnd = h.fileReadCalls.length;
    const pastEnd = buildMatchReplayFrames(
      h.nk,
      "u0",
      "rep-spec-chunk",
      { kind: "spectator" },
      { startStep: 99 },
    );
    assert.equal(h.fileReadCalls.length, readsBeforePastEnd);
    assert.equal(pastEnd.frames.length, 0);
    assert.equal(pastEnd.truncated, false);
    assert.equal(pastEnd.totalFrames, 3);
    assert.equal(pastEnd.nextStartStep, 99);

    // saveMatchReplay validates replayId and clamps non-finite recordedAtMs
    assert.throws(
      () => saveMatchReplay(h.nk, { ...replay, replayId: "   " }, ["u0", "u1"]),
      /INVALID_REPLAY_ID/,
    );
    const nanSummary = saveMatchReplay(
      h.nk,
      { ...replay, replayId: "rep-nan-ts", recordedAtMs: Number.NaN },
      ["u0"],
    );
    assert.equal(nanSummary.recordedAtMs, 0);
  });

  it("caps omitted maxFrames at 200 and expires bot matches when only spectators remain", (t) => {
    const h = createMockNakama();
    const logger = createMockLogger();
    const d = createMockDispatcher();
    const deck = { sections: { main: ["F-1"] } };
    h.registerVirtualPack({
      manifest: {
        schema: "tcg-pack-manifest-1",
        packId: "cap-ffa4",
        packVersion: "1.0.0",
        engineCompat: {
          protocolVersion: PLATFORM_PROTOCOL_VERSION,
          minSdkVersion: "1.0.0",
        },
        name: { en: "Cap FFA4" },
        locales: ["en"],
        defaultLocale: "en",
        formats: [
          {
            formatId: "ffa-4",
            name: { en: "FFA 4" },
            seatCount: 4,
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
        ],
        presets: [
          {
            id: "p",
            name: { en: "P" },
            colors: ["red"],
            formatIds: ["ffa-4"],
            deck,
          },
        ],
        cardFiles: ["cards.json"],
        boardFile: "board.json",
        rulesEntry: "rules.ts",
      },
      board: { layoutMode: "ffa_ring", cardZones: [] },
      catalog: {
        packId: "cap-ffa4",
        packVersion: "1.0.0",
        cards: {
          "F-1": {
            cardId: "F-1",
            setId: "S1",
            name: { en: "Unit" },
            cardType: "unit",
            colors: ["red"],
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
          packId: "cap-ffa4",
          packVersion: "1.0.0",
          boardTopology: { layoutMode: "ffa_ring", cardZones: [] },
          validateDeck: function() { return k.ok(true); },
          createInitialState: function() { return k.ok({ active: 0, step: 0 }); },
          dispatch: function(state, seat) {
            var next = { active: (seat + 1) % 4, step: state.step + 1 };
            return k.ok({ state: next, events: [], gameOver: null });
          },
          projectForSeat: function(state, viewer) {
            return {
              protocolVersion: k.PLATFORM_PROTOCOL_VERSION,
              matchId: "ffa-250",
              packId: "cap-ffa4",
              packVersion: "1.0.0",
              formatId: "ffa-4",
              revision: 0,
              turnNumber: 1,
              phase: "main",
              viewer: viewer,
              seats: [0, 1, 2, 3].map(function(i) { return { seatIndex: i, playerId: "u" + i, eliminated: false }; }),
              turn: { activeSeats: [state.active], turnDirection: "clockwise", prioritySeats: [state.active] },
              topology: { layoutMode: "ffa_ring", cardZones: [] },
              zones: [],
              combat: null,
              recentEvents: [],
              legalActions: null,
              gameOver: null
            };
          },
          queryLegalActions: function() { return null; },
          extractClockFacts: function(state) {
            return { terminal: false, turnNumber: 1, turnOwnerSeats: [state.active], decisionSeats: [], turnClockRunning: true, decisionClockRunning: false };
          }
        };
      `,
    });

    const bigPack = loadPack(h.nk, "cap-ffa4");
    const bigFormat = getFormatOrThrow(bigPack, "ffa-4");
    const bigSeed = {
      matchId: "ffa-250",
      packId: bigPack.manifest.packId,
      packVersion: bigPack.manifest.packVersion,
      formatId: bigFormat.format.formatId,
      randomSeed: "ffa-seed-250",
      seats: [0, 1, 2, 3].map((i) => ({
        seatIndex: i,
        playerId: `u${i}`,
        displayName: `P${i}`,
        deck,
      })),
    };
    const bigAuthRes = AuthorityOwner.create({
      module: bigPack.module,
      seed: bigSeed,
      format: bigFormat.format,
      catalog: bigFormat.effectiveCatalog,
      catalogAlreadyOverridden: true,
      membership: [0, 1, 2, 3].map((i) => ({ userId: `u${i}`, seatIndex: i })),
    });
    assert.equal(bigAuthRes.ok, true);
    if (!bigAuthRes.ok) throw new Error("init failed");
    const bigAuth = bigAuthRes.value;
    for (let step = 0; step < 250; step++) {
      const seat = step % 4;
      const receiptOut = bigAuth.dispatch(`u${seat}`, {
        protocolVersion: PLATFORM_PROTOCOL_VERSION,
        matchId: "ffa-250",
        requestId: `big-${step}`,
        expectedRevision: step,
        intent: { kind: "step" },
      });
      assert.equal(receiptOut.receipt.result, "accepted");
    }
    saveMatchReplay(
      h.nk,
      {
        schema: "tcg-replay-1",
        replayId: "rep-ffa-250",
        packId: bigPack.manifest.packId,
        packVersion: bigPack.manifest.packVersion,
        formatId: bigFormat.format.formatId,
        recordedAtMs: 8_000,
        seed: bigSeed,
        actions: bigAuth.getActionLog(),
        gameOver: null,
      },
      ["u0", "u1", "u2", "u3"],
    );
    const chunk1 = buildMatchReplayFrames(h.nk, "u0", "rep-ffa-250", {
      kind: "spectator",
    });
    assert.equal(chunk1.totalFrames, 251);
    assert.equal(chunk1.frames.length, 200);
    assert.equal(chunk1.truncated, true);
    assert.equal(chunk1.nextStartStep, 200);
    const chunk2 = buildMatchReplayFrames(
      h.nk,
      "u0",
      "rep-ffa-250",
      { kind: "spectator" },
      { startStep: chunk1.nextStartStep },
    );
    assert.equal(chunk2.frames.length, 51);
    assert.equal(chunk2.truncated, false);
    assert.equal(chunk2.nextStartStep, 251);

    // Bot match abandoned by human while spectator lingers still closes after emptyAbandonTimeoutMs
    let botAbandonNow = 4_000_000;
    t.mock.method(Date, "now", () => botAbandonNow);
    const abCtx = createMockContext({
      matchId: "bot-spec-abandon.test",
      executionMode: "match",
    });
    const abInit = matchInit(abCtx, logger, h.nk, {
      ...makeMatchInitParams(h, { roomMode: "bot", hostUserId: "human-0" }),
      allowSpectators: true,
      emptyAbandonTimeoutMs: 500,
    });
    const abArgs = [abCtx, logger, h.nk, d, 1, abInit.state] as const;
    try {
      const h0 = createMockPresence("human-0", { sessionId: "s-h0-ab" });
      const sp = createMockPresence("spec-ab", { sessionId: "s-sp-ab" });
      matchJoin(...abArgs, [h0]);
      matchJoinAttempt(...abArgs, sp, { spectator: "true" });
      matchJoin(...abArgs, [sp]);
      matchLeave(...abArgs, [h0]);
      const sp2 = createMockPresence("spec-ab2", { sessionId: "s-sp2-ab" });
      matchJoinAttempt(...abArgs, sp2, { spectator: "true" });
      matchJoin(...abArgs, [sp2]);
      botAbandonNow += 499;
      assert.ok(matchLoop(...abArgs, []) !== null);
      botAbandonNow += 1;
      assert.equal(matchLoop(...abArgs, []), null);
    } finally {
      matchTerminate(...abArgs, 0);
    }

    // Closing-phase OP_SYNC, OP_INTENT rejection, MATCH_CLOSING join rejection, and matchLeave cleanup
    const clCtx = createMockContext({
      matchId: "closing-phase.test",
      executionMode: "match",
    });
    const clInit = matchInit(
      clCtx,
      logger,
      h.nk,
      makeMatchInitParams(h, { roomMode: "multiplayer" }),
    );
    const clArgs = [clCtx, logger, h.nk, d, 1, clInit.state] as const;
    try {
      const p0 = createMockPresence("u0", { sessionId: "s-cl-0" });
      const p1 = createMockPresence("u1", { sessionId: "s-cl-1" });
      matchJoin(...clArgs, [p0, p1]);
      matchLoop(...clArgs, [
        createMatchMessage(p0, OP_INTENT, {
          protocolVersion: PLATFORM_PROTOCOL_VERSION,
          matchId: "closing-phase.test",
          requestId: "cl-concede",
          expectedRevision: 0,
          concede: true,
        }),
      ]);
      // Now in closing phase: OP_SYNC delivers terminal projection, OP_INTENT is rejected, reconnect is rejected
      d.clear();
      matchLoop(...clArgs, [
        createMatchMessage(p1, OP_SYNC, {}),
        createMatchMessage(p1, OP_INTENT, {
          protocolVersion: PLATFORM_PROTOCOL_VERSION,
          matchId: "closing-phase.test",
          requestId: "cl-late-intent",
          expectedRevision: 1,
          intent: { kind: "end_turn" },
        }),
      ]);
      const clProj = d.parseJson<RecipientProjection>(
        d.byOpCode(OP_PROJECTION)[0]!,
      );
      assert.equal(clProj.phase, "terminal");
      assert.ok(clProj.gameOver !== null);
      const clReject = d.parseJson<{ result: string; code: string }>(
        d.byOpCode(OP_RECEIPT)[0]!,
      );
      assert.equal(clReject.result, "rejected");
      assert.equal(clReject.code, "INVALID_REQUEST");
      assert.equal(
        matchJoinAttempt(...clArgs, p0, {})?.rejectMessage,
        "MATCH_CLOSING",
      );
      // Player leaving during closing phase updates remaining player without re-starting disconnect clock
      d.clear();
      matchLeave(...clArgs, [p0]);
      assert.equal(d.byOpCode(OP_PROJECTION).length, 1);
      assert.equal(
        d.parseJson<ClockSnapshot>(d.byOpCode(OP_CLOCKS)[0]!).phase,
        "closing",
      );
    } finally {
      matchTerminate(...clArgs, 0);
    }

    // Idle bot scan short-circuits on unchanged revision & broadcastProjections hoists clock snapshot
    const { ember: bEmber, tide: bTide } = demoDecks(h);
    const bCtx = createMockContext({
      matchId: "bot-idle-rev.test",
      executionMode: "match",
    });
    const bInit = matchInit(bCtx, logger, h.nk, {
      packId: "demo-elements",
      formatId: "demo-ffa",
      roomCode: "BOTIDLE",
      roomMode: "bot",
      hostUserId: "human-0",
      allowSpectators: true,
      randomSeed: "bot-idle-seed",
      seats: [
        {
          seatIndex: 0,
          userId: "human-0",
          displayName: "Human 0",
          isBot: false,
          deck: bEmber,
        },
        {
          seatIndex: 1,
          userId: "bot-seat-1",
          displayName: "Bot 1",
          isBot: true,
          deck: bTide,
        },
        {
          seatIndex: 2,
          userId: "bot-seat-2",
          displayName: "Bot 2",
          isBot: true,
          deck: bEmber,
        },
        {
          seatIndex: 3,
          userId: "bot-seat-3",
          displayName: "Bot 3",
          isBot: true,
          deck: bTide,
        },
      ],
    });
    const bArgs = [bCtx, logger, h.nk, d, 1, bInit.state] as const;
    try {
      const h0 = createMockPresence("human-0", { sessionId: "s-h0-idle" });
      const sp = createMockPresence("spec-idle", { sessionId: "s-sp-idle" });
      matchJoinAttempt(...bArgs, sp, { spectator: "true" });
      matchJoin(...bArgs, [sp]);
      const clockSpy = t.mock.method(AuthorityOwner.prototype, "getClockFacts");
      matchJoin(...bArgs, [h0]);
      // syncClocks calls getClockFacts once, broadcastProjections hoists buildClockJson once (not per presence)
      assert.equal(clockSpy.mock.callCount(), 2);
      clockSpy.mock.restore();

      const h0Proj = d
        .byOpCode(OP_PROJECTION)
        .map((m) => d.parseJson<RecipientProjection>(m))
        .filter((p) => p.viewer.kind === "seat" && p.viewer.seatIndex === 0)
        .pop();
      const dirPrompt = h0Proj?.legalActions?.prompt;
      assert.ok(dirPrompt);

      // Drain initial 4-tick cooldown
      for (let i = 0; i < 4; i++) matchLoop(...bArgs, []);

      // First idle scan projects once per bot seat (3 bots) and caches lastBotIdleRevision = 0
      const projSpy = t.mock.method(AuthorityOwner.prototype, "project");
      matchLoop(...bArgs, []);
      assert.equal(projSpy.mock.callCount(), 3);

      // Next 20 idle ticks at revision 0 make ZERO project() calls
      for (let i = 0; i < 20; i++) matchLoop(...bArgs, []);
      assert.equal(projSpy.mock.callCount(), 3);
      projSpy.mock.restore();

      // Once human answers turn_direction prompt and ends turn (rev 0 -> 1 -> 2), bot seat 1 acts on tick 5 (rev 3)
      matchLoop(...bArgs, [
        createMatchMessage(h0, OP_INTENT, {
          protocolVersion: PLATFORM_PROTOCOL_VERSION,
          matchId: "bot-idle-rev.test",
          requestId: "idle-dir-0",
          expectedRevision: 0,
          intent: {
            kind: "prompt_response",
            promptId: dirPrompt.promptId,
            optionId: "clockwise",
          },
        }),
      ]);
      matchLoop(...bArgs, [
        createMatchMessage(h0, OP_INTENT, {
          protocolVersion: PLATFORM_PROTOCOL_VERSION,
          matchId: "bot-idle-rev.test",
          requestId: "idle-end-0",
          expectedRevision: 1,
          intent: { kind: "end_turn" },
        }),
      ]);
      for (let i = 0; i < 3; i++) matchLoop(...bArgs, []);
      matchLoop(...bArgs, []);
      const bSig = JSON.parse(matchSignal(...bArgs, "")!.data!) as {
        revision: number;
      };
      assert.equal(bSig.revision, 3);
    } finally {
      matchTerminate(...bArgs, 0);
    }
  });

  it("handles spectator reconnect, overlapping seat reconnect, matchmaking cancellation, replay pagination, and storage error sanitization", (t) => {
    const h = createMockNakama();
    const logger = createMockLogger();
    const { ember, tide } = demoDecks(h);

    // 1. Overlapping seat reconnect + multi-spectator reconnect & OP_SYNC isolation
    let nowMs = 5_000_000;
    t.mock.method(Date, "now", () => nowMs);
    const d = createMockDispatcher();
    const ctx = createMockContext({ matchId: "spec-reconn.test" });
    const init = matchInit(ctx, logger, h.nk, {
      packId: "demo-elements",
      formatId: "demo-1v1",
      roomMode: "multiplayer",
      allowSpectators: true,
      hostUserId: "p0",
      seats: [
        {
          seatIndex: 0,
          userId: "p0",
          displayName: "P0",
          isBot: false,
          deck: ember,
        },
        {
          seatIndex: 1,
          userId: "p1",
          displayName: "P1",
          isBot: false,
          deck: tide,
        },
      ],
    });
    const args = [ctx, logger, h.nk, d, 1, init.state] as const;
    try {
      const p0a = createMockPresence("p0", { sessionId: "s-p0-1" });
      const p0b = createMockPresence("p0", { sessionId: "s-p0-2" });
      const p1 = createMockPresence("p1", { sessionId: "s-p1-1" });
      const sp1 = createMockPresence("sp1", { sessionId: "s-sp1-1" });
      const sp2 = createMockPresence("sp2", { sessionId: "s-sp2-1" });
      const sp1Re = createMockPresence("sp1", { sessionId: "s-sp1-2" });

      assert.equal(matchJoinAttempt(...args, p0a, {})?.accept, true);
      assert.equal(matchJoinAttempt(...args, p1, {})?.accept, true);
      matchJoin(...args, [p0a, p1]);

      // Batch of 2 spectators joins without disturbing playing clocks
      assert.equal(
        matchJoinAttempt(...args, sp1, { spectator: "true" })?.accept,
        true,
      );
      assert.equal(
        matchJoinAttempt(...args, sp2, { spectator: "true" })?.accept,
        true,
      );
      matchJoin(...args, [sp1, sp2]);
      const specProjs = d
        .byOpCode(OP_PROJECTION)
        .map((m) => d.parseJson<RecipientProjection>(m))
        .filter((p) => p.viewer.kind === "spectator");
      assert.equal(specProjs.length, 2);

      // Spectator disconnects and reconnects cleanly, then syncs via OP_SYNC
      matchLeave(...args, [sp1]);
      nowMs += 10_000;
      matchLoop(...args, []);
      assert.equal(
        matchJoinAttempt(...args, sp1Re, { spectator: "true" })?.accept,
        true,
      );
      matchJoin(...args, [sp1Re]);
      const beforeSync = d.byOpCode(OP_PROJECTION).length;
      matchLoop(...args, [createMatchMessage(sp1Re, OP_SYNC, {})]);
      assert.equal(d.byOpCode(OP_PROJECTION).length, beforeSync + 1);
      const latestSpecProj = d.parseJson<RecipientProjection>(
        d.byOpCode(OP_PROJECTION).at(-1)!,
      );
      assert.equal(latestSpecProj.viewer.kind, "spectator");

      // Overlapping seat reconnect: p0b joins before p0a leaves -> seat 0 stays connected!
      assert.equal(matchJoinAttempt(...args, p0b, {})?.accept, true);
      matchJoin(...args, [p0b]);
      matchLeave(...args, [p0a]);
      const afterOldLeave = d.parseJson<ClockSnapshot>(
        d.byOpCode(OP_CLOCKS).at(-1)!,
      );
      assert.equal(afterOldLeave.seats[0]?.connected, true);

      // Only when p0b also leaves does seat 0 enter disconnected grace (even though sp1Re remains!)
      matchLeave(...args, [p0b]);
      const afterLastLeave = d.parseJson<ClockSnapshot>(
        d.byOpCode(OP_CLOCKS).at(-1)!,
      );
      assert.equal(afterLastLeave.seats[0]?.connected, false);
    } finally {
      matchTerminate(...args, 0);
    }

    // 2. Matchmaking cancellation / waiting-phase timeout abort
    let mmNow = 6_000_000;
    t.mock.method(Date, "now", () => mmNow);
    const mmRawId = matchmakerMatched(
      createMockContext({ executionMode: "matchmaker" }),
      logger,
      h.nk,
      [
        {
          presence: createMockPresence("mm-a"),
          properties: { packId: "demo-elements", formatId: "demo-1v1" },
        },
        {
          presence: createMockPresence("mm-b"),
          properties: { packId: "demo-elements", formatId: "demo-1v1" },
        },
      ],
    );
    assert.equal(typeof mmRawId, "string");
    const mmId = mmRawId as string;
    const mmCreated = h.createdMatches.find((m) => m.matchId === mmId)!;
    const mmCtx = createMockContext({ matchId: mmId });
    const mmDisp = createMockDispatcher();
    const mmInit = matchInit(mmCtx, logger, h.nk, {
      ...mmCreated.params,
      waitingTimeoutMs: 5_000,
    });
    const mmArgs = [mmCtx, logger, h.nk, mmDisp, 1, mmInit.state] as const;
    const mmA = createMockPresence("mm-a", { sessionId: "s-mm-a" });
    matchJoinAttempt(...mmArgs, mmA, {});
    matchJoin(...mmArgs, [mmA]);
    // While waiting_for_players, OP_INTENT is rejected cleanly
    matchLoop(...mmArgs, [
      createMatchMessage(mmA, OP_INTENT, {
        protocolVersion: PLATFORM_PROTOCOL_VERSION,
        matchId: mmId,
        requestId: "mm-early",
        expectedRevision: 0,
        intent: { kind: "concede" },
      }),
    ]);
    assert.equal(
      mmDisp.parseJson<{ code: string }>(mmDisp.byOpCode(OP_RECEIPT).at(-1)!)
        .code,
      "INVALID_REQUEST",
    );
    // Player B cancels / never joins -> waitingTimeoutMs expires -> match closes & kicks mmA with 0 replays
    mmNow += 6_000;
    const endedLoop = matchLoop(...mmArgs, []);
    assert.equal(endedLoop, null);
    assert.deepEqual(
      mmDisp.kicked.flat().map((p) => p.sessionId),
      ["s-mm-a"],
    );
    assert.equal(listUserReplays(h.nk, "mm-a").length, 0);
    assert.equal(JSON.parse(matchSignal(...mmArgs, "")!.data!).revision, -1);

    // 3. Replay cursor pagination across 5 replays + null storage row + storage error sanitization
    for (let i = 0; i < 5; i++) {
      const rec = buildRealDemoReplay(h, {
        replayId: `rep-pg-${i}`,
        recordedAtMs: 1_000 + i * 100,
        matchId: `m-pg-${i}`,
      });
      saveMatchReplay(h.nk, rec, ["u0", "u1"]);
    }
    h.storage.set("u0::tcg_user_replays::bad-corrupt", {
      collection: "tcg_user_replays",
      key: "bad-corrupt",
      userId: "u0",
      value: null as unknown as Record<string, unknown>,
      version: "v-bad",
      permissionRead: 1,
      permissionWrite: 0,
      createTime: 0,
      updateTime: 0,
    });
    const u0Ctx = createMockContext({ userId: "u0" });
    const seenIds: string[] = [];
    let cursor: string | undefined;
    for (let p = 0; p < 5; p++) {
      const res = parseRpc<{
        replays: Array<{ replayId: string }>;
        cursor?: string;
      }>(
        rpcReplayList(
          u0Ctx,
          logger,
          h.nk,
          JSON.stringify({ limit: 2, ...(cursor ? { cursor } : {}) }),
        ),
      );
      assert.equal(res.ok, true);
      if (res.ok) {
        for (const r of res.value.replays) seenIds.push(r.replayId);
        cursor = res.value.cursor;
        if (!cursor) break;
      }
    }
    assert.deepEqual(seenIds, [
      "rep-pg-4",
      "rep-pg-3",
      "rep-pg-2",
      "rep-pg-1",
      "rep-pg-0",
    ]);

    // Storage failures inside RPC wrappers return sanitized INTERNAL_ERROR (never raw DB errors)
    const origList = h.nk.storageList;
    const origRead = h.nk.storageRead;
    h.nk.storageList = () => {
      throw new Error("postgres connection refused: host=10.0.0.5");
    };
    h.nk.storageRead = () => {
      throw new Error("postgres connection refused: host=10.0.0.5");
    };
    for (const raw of [
      rpcDeckList(u0Ctx, logger, h.nk, "{}"),
      rpcReplayList(u0Ctx, logger, h.nk, "{}"),
      rpcRoomStatus(
        u0Ctx,
        logger,
        h.nk,
        JSON.stringify({ roomCode: "ABCDEF" }),
      ),
    ]) {
      const parsed = parseRpc(raw);
      assert.equal(parsed.ok, false);
      if (!parsed.ok) assert.equal(parsed.error, "INTERNAL_ERROR");
    }
    assert.ok(
      logger.entries.some(
        (e) =>
          e.level === "error" &&
          e.args.some((a) => String(a).includes("10.0.0.5")),
      ),
    );
    h.nk.storageList = origList;
    h.nk.storageRead = origRead;
  });

  it("restores state after token-renewal reconnect (multiplayer, bot, non-0-based hotseat) and preserves requestId idempotency", (t) => {
    const h = createMockNakama();
    const logger = createMockLogger();
    const d = createMockDispatcher();
    const { ember, tide } = demoDecks(h);

    // 1. Multiplayer token renewal (new sessionId) restores clocks, projection, legalActions, and idempotency
    let nowMs = 7_000_000;
    t.mock.method(Date, "now", () => nowMs);
    const mpCtx = createMockContext({
      matchId: "mp-token-renew.test",
      executionMode: "match",
    });
    const mpInit = matchInit(
      mpCtx,
      logger,
      h.nk,
      makeMatchInitParams(h, { roomMode: "multiplayer" }),
    );
    const mpArgs = [mpCtx, logger, h.nk, d, 1, mpInit.state] as const;
    try {
      const p0a = createMockPresence("u0", { sessionId: "s-u0-tok1" });
      const p0b = createMockPresence("u0", { sessionId: "s-u0-tok2" });
      const p1 = createMockPresence("u1", { sessionId: "s-u1-tok1" });
      matchJoin(...mpArgs, [p0a, p1]);

      // u0 spends 15s and submits end_turn -> rev 1
      nowMs += 15_000;
      d.clear();
      matchLoop(...mpArgs, [
        createMatchMessage(p0a, OP_INTENT, {
          protocolVersion: PLATFORM_PROTOCOL_VERSION,
          matchId: "mp-token-renew.test",
          requestId: "u0-turn1-end",
          expectedRevision: 0,
          intent: { kind: "end_turn" },
        }),
      ]);
      assert.equal(
        d.parseJson<{ result: string; revision: number }>(
          d.byOpCode(OP_RECEIPT)[0]!,
        ).revision,
        1,
      );

      // u0 disconnects (WS drop / expired JWT), p1 advances turn -> rev 2
      nowMs += 5_000;
      matchLeave(...mpArgs, [p0a]);
      nowMs += 10_000;
      matchLoop(...mpArgs, [
        createMatchMessage(p1, OP_INTENT, {
          protocolVersion: PLATFORM_PROTOCOL_VERSION,
          matchId: "mp-token-renew.test",
          requestId: "u1-turn2-end",
          expectedRevision: 1,
          intent: { kind: "end_turn" },
        }),
      ]);

      // u0 renews JWT and reconnects with new sessionId s-u0-tok2
      nowMs += 10_000;
      d.clear();
      assert.equal(matchJoinAttempt(...mpArgs, p0b, {})?.accept, true);
      matchJoin(...mpArgs, [p0b]);

      const restoredClock = d.parseJson<ClockSnapshot>(
        d.byOpCode(OP_CLOCKS).at(-1)!,
      );
      assert.equal(restoredClock.phase, "playing");
      assert.equal(restoredClock.seats[0]?.connected, true);
      assert.equal(restoredClock.seats[0]?.reconnectDeadlineMs, null);
      assert.ok(restoredClock.seats[0]!.turnRemainingMs < 120_000);

      const p0ProjMsg = d
        .byOpCode(OP_PROJECTION)
        .find((m) => m.targetSessionIds?.includes("s-u0-tok2"));
      assert.ok(p0ProjMsg);
      const p0Proj = d.parseJson<RecipientProjection>(p0ProjMsg);
      assert.equal(p0Proj.revision, 2);
      assert.deepEqual(p0Proj.viewer, { kind: "seat", seatIndex: 0 });
      assert.ok(p0Proj.legalActions !== null);

      // Replaying old requestId from renewed session returns cached accepted receipt without mutating rev 2
      d.clear();
      matchLoop(...mpArgs, [
        createMatchMessage(p0b, OP_INTENT, {
          protocolVersion: PLATFORM_PROTOCOL_VERSION,
          matchId: "mp-token-renew.test",
          requestId: "u0-turn1-end",
          expectedRevision: 0,
          intent: { kind: "end_turn" },
        }),
      ]);
      const idempReceipt = d.parseJson<{ result: string; revision: number }>(
        d.byOpCode(OP_RECEIPT)[0]!,
      );
      assert.equal(idempReceipt.result, "accepted");
      assert.equal(idempReceipt.revision, 1);
      assert.equal(JSON.parse(matchSignal(...mpArgs, "")!.data!).revision, 2);

      // New intent from renewed session succeeds at rev 2 -> rev 3
      d.clear();
      matchLoop(...mpArgs, [
        createMatchMessage(p0b, OP_INTENT, {
          protocolVersion: PLATFORM_PROTOCOL_VERSION,
          matchId: "mp-token-renew.test",
          requestId: "u0-turn3-end",
          expectedRevision: 2,
          intent: { kind: "end_turn" },
        }),
      ]);
      assert.equal(
        d.parseJson<{ result: string; revision: number }>(
          d.byOpCode(OP_RECEIPT)[0]!,
        ).revision,
        3,
      );
    } finally {
      matchTerminate(...mpArgs, 0);
    }

    // 2. Bot match: human reconnect with renewed token clears emptySinceMs so match does not abandon
    let botNow = 8_000_000;
    t.mock.method(Date, "now", () => botNow);
    const botCtx = createMockContext({
      matchId: "bot-token-renew.test",
      executionMode: "match",
    });
    const botInit = matchInit(botCtx, logger, h.nk, {
      ...makeMatchInitParams(h, { roomMode: "bot", hostUserId: "human-0" }),
      emptyAbandonTimeoutMs: 1_000,
    });
    const botArgs = [botCtx, logger, h.nk, d, 1, botInit.state] as const;
    try {
      const h0a = createMockPresence("human-0", { sessionId: "s-bot-tok1" });
      const h0b = createMockPresence("human-0", { sessionId: "s-bot-tok2" });
      matchJoin(...botArgs, [h0a]);
      matchLeave(...botArgs, [h0a]);
      botNow += 700;
      assert.ok(matchLoop(...botArgs, []) !== null);
      // Reconnect before 1000ms deadline resets emptySinceMs -> survives well past t=1000
      assert.equal(matchJoinAttempt(...botArgs, h0b, {})?.accept, true);
      matchJoin(...botArgs, [h0b]);
      botNow += 800;
      assert.ok(matchLoop(...botArgs, []) !== null);
    } finally {
      matchTerminate(...botArgs, 0);
    }

    // 3. Hotseat match with non-0-based seatIndices [1, 3]: marks both seats connected & preserves hotseatViewSeat across reconnect
    const hsCtx = createMockContext({
      matchId: "hs-nonseq-reconn.test",
      executionMode: "match",
    });
    const hsInit = matchInit(hsCtx, logger, h.nk, {
      packId: "demo-elements",
      formatId: "demo-1v1",
      roomCode: "HS13",
      roomMode: "hotseat",
      hostUserId: "hs-owner",
      randomSeed: "hs-nonseq-seed",
      seats: [
        {
          seatIndex: 1,
          userId: "hs-owner",
          displayName: "Seat 1",
          isBot: false,
          deck: ember,
        },
        {
          seatIndex: 3,
          userId: "hotseat-seat-3",
          displayName: "Seat 3",
          isBot: false,
          deck: tide,
        },
      ],
    });
    const hsArgs = [hsCtx, logger, h.nk, d, 1, hsInit.state] as const;
    try {
      const o1 = createMockPresence("hs-owner", { sessionId: "s-hs-1" });
      const o2 = createMockPresence("hs-owner", { sessionId: "s-hs-2" });
      matchJoin(...hsArgs, [o1]);
      const hsClock = d.parseJson<ClockSnapshot>(d.byOpCode(OP_CLOCKS).at(-1)!);
      assert.equal(hsClock.phase, "playing");
      assert.deepEqual(
        hsClock.seats.map((s) => ({ idx: s.seatIndex, ok: s.connected })),
        [
          { idx: 1, ok: true },
          { idx: 3, ok: true },
        ],
      );
      // Switch view to seat 3, disconnect, then reconnect with new sessionId -> view stays at seat 3
      matchLoop(...hsArgs, [
        createMatchMessage(o1, OP_SYNC, { hotseatViewSeat: 3 }),
      ]);
      matchLeave(...hsArgs, [o1]);
      d.clear();
      assert.equal(matchJoinAttempt(...hsArgs, o2, {})?.accept, true);
      matchJoin(...hsArgs, [o2]);
      const reconnProj = d.parseJson<RecipientProjection>(
        d.byOpCode(OP_PROJECTION).at(-1)!,
      );
      assert.deepEqual(reconnProj.viewer, { kind: "seat", seatIndex: 3 });
    } finally {
      matchTerminate(...hsArgs, 0);
    }
  });

  it("completes multi-step bot-first opening before first human prompt, prevents multi-bot starvation/exception loops, and orders terminal broadcasts before OP_REPLAY_READY", (t) => {
    const h = createMockNakama();
    const logger = createMockLogger();
    const d = createMockDispatcher();

    // Synthetic pack where seat 1 (bot) opens with a prompt + turn action before seat 0 (human) receives its first prompt
    const deck = { sections: { main: ["BF-1"] } };
    h.registerVirtualPack({
      manifest: {
        schema: "tcg-pack-manifest-1",
        packId: "bot-first-pack",
        packVersion: "1.0.0",
        engineCompat: {
          protocolVersion: PLATFORM_PROTOCOL_VERSION,
          minSdkVersion: "1.0.0",
        },
        name: { en: "Bot First Pack" },
        locales: ["en"],
        defaultLocale: "en",
        formats: [
          {
            formatId: "bf-1v1",
            name: { en: "Bot First 1v1" },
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
            formatId: "bf-ffa3",
            name: { en: "Bot First FFA3" },
            seatCount: 3,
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
        ],
        presets: [
          {
            id: "bf-p",
            name: { en: "BF" },
            colors: ["blue"],
            formatIds: ["bf-1v1", "bf-ffa3"],
            deck,
          },
        ],
        cardFiles: ["cards.json"],
        boardFile: "board.json",
        rulesEntry: "rules.ts",
      },
      board: { layoutMode: "1v1", cardZones: [] },
      catalog: {
        packId: "bot-first-pack",
        packVersion: "1.0.0",
        cards: {
          "BF-1": {
            cardId: "BF-1",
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
          packId: "bot-first-pack",
          packVersion: "1.0.0",
          boardTopology: { layoutMode: "1v1", cardZones: [] },
          validateDeck: function() { return k.ok(true); },
          createInitialState: function(_seed, format) {
            return k.ok({ step: 0, seatCount: format.seatCount });
          },
          dispatch: function(state, seatIndex, intent) {
            if (state.seatCount === 3) {
              if (seatIndex === 1) return k.fail("REJECT_SEAT_1", "Seat 1 blocked");
              return k.ok({ state: { step: state.step + 1, seatCount: 3 }, events: [], gameOver: null });
            }
            if (state.step === 0 && seatIndex === 1 && intent.kind === "prompt_response") {
              return k.ok({ state: { step: 1, seatCount: 2 }, events: [], gameOver: null });
            }
            if (state.step === 1 && seatIndex === 1 && intent.kind === "end_turn") {
              return k.ok({ state: { step: 2, seatCount: 2 }, events: [], gameOver: null });
            }
            if (state.step === 2 && seatIndex === 0) {
              return k.ok({
                state: { step: 3, seatCount: 2 },
                events: [],
                gameOver: { reason: "opening_done", winningSeats: [0], losingSeats: [1] }
              });
            }
            return k.fail("BAD_STEP", "Unexpected intent");
          },
          queryLegalActions: function(state, seatIndex) {
            if (state.seatCount === 3) {
              return {
                seatIndex: seatIndex,
                revision: state.step,
                actions: [{ kind: "pass_or_advance", actionId: "act", intentKind: "end_turn", label: "End" }],
                prompt: null,
                canConcede: false
              };
            }
            if (state.step === 0 && seatIndex === 1) {
              return {
                seatIndex: 1,
                revision: 0,
                actions: [],
                prompt: {
                  promptId: "bot-open-1",
                  seatIndex: 1,
                  kind: "choose_option",
                  title: { en: "Choose opening" },
                  cancelable: false,
                  options: [{ id: "opt-a", label: { en: "Option A" } }]
                },
                canConcede: false
              };
            }
            if (state.step === 1 && seatIndex === 1) {
              return {
                seatIndex: 1,
                revision: 1,
                actions: [{ kind: "pass_or_advance", actionId: "bot-end", intentKind: "end_turn", label: "End" }],
                prompt: null,
                canConcede: false
              };
            }
            if (state.step === 2 && seatIndex === 0) {
              return {
                seatIndex: 0,
                revision: 2,
                actions: [],
                prompt: {
                  promptId: "human-first-1",
                  seatIndex: 0,
                  kind: "choose_option",
                  title: { en: "First Human Prompt" },
                  cancelable: false,
                  options: [{ id: "ready", label: { en: "Ready" } }]
                },
                canConcede: false
              };
            }
            return null;
          },
          projectForSeat: function(state, viewer, ctx) {
            var legal = !ctx.skipLegalActions && viewer.kind === "seat"
              ? this.queryLegalActions(state, viewer.seatIndex)
              : null;
            return {
              protocolVersion: k.PLATFORM_PROTOCOL_VERSION,
              matchId: "bf.test",
              packId: "bot-first-pack",
              packVersion: "1.0.0",
              formatId: state.seatCount === 3 ? "bf-ffa3" : "bf-1v1",
              revision: state.step,
              turnNumber: 1,
              phase: state.step >= 3 ? "terminal" : "opening",
              viewer: viewer,
              seats: Array.from({ length: state.seatCount }, function(_, i) {
                return { seatIndex: i, playerId: i === 0 ? "human-0" : "bot-seat-" + i, eliminated: false };
              }),
              turn: { activeSeats: [state.step < 2 ? 1 : 0], turnDirection: "clockwise", prioritySeats: [state.step < 2 ? 1 : 0] },
              topology: { layoutMode: "1v1", cardZones: [] },
              zones: [],
              combat: null,
              recentEvents: [],
              legalActions: legal,
              gameOver: state.step >= 3 ? { reason: "opening_done", winningSeats: [0], losingSeats: [1] } : null
            };
          },
          extractClockFacts: function(state) {
            return {
              terminal: state.step >= 3,
              turnNumber: 1,
              turnOwnerSeats: [state.step < 2 ? 1 : 0],
              decisionSeats: state.step === 0 ? [1] : state.step === 2 ? [0] : [],
              turnClockRunning: state.step < 3,
              decisionClockRunning: state.step === 0 || state.step === 2
            };
          }
        };
      `,
    });

    // Part A: Seat-1 bot performs 2 opening steps before human gets first prompt + terminal broadcast ordering
    const bfCtx = createMockContext({ matchId: "bf-open.test" });
    const bfInit = matchInit(bfCtx, logger, h.nk, {
      packId: "bot-first-pack",
      formatId: "bf-1v1",
      roomCode: "BF01",
      roomMode: "bot",
      hostUserId: "human-0",
      randomSeed: "bf-seed",
      seats: [
        {
          seatIndex: 0,
          userId: "human-0",
          displayName: "Human",
          isBot: false,
          deck,
        },
        {
          seatIndex: 1,
          userId: "bot-seat-1",
          displayName: "Bot 1",
          isBot: true,
          deck,
        },
      ],
    });
    const bfArgs = [bfCtx, logger, h.nk, d, 1, bfInit.state] as const;
    try {
      const human = createMockPresence("human-0", { sessionId: "s-bf-h0" });
      matchJoin(...bfArgs, [human]);
      // 4 cooldown ticks, then bot resolves opening prompt (rev 0 -> 1)
      for (let i = 0; i < 4; i++) matchLoop(...bfArgs, []);
      d.clear();
      matchLoop(...bfArgs, []);
      const afterStep1 = d.parseJson<RecipientProjection>(
        d.byOpCode(OP_PROJECTION)[0]!,
      );
      assert.equal(afterStep1.revision, 1);
      assert.equal(afterStep1.legalActions, null);

      // 4 cooldown ticks, then bot ends turn (rev 1 -> 2), delivering human's first prompt
      for (let i = 0; i < 4; i++) matchLoop(...bfArgs, []);
      d.clear();
      matchLoop(...bfArgs, []);
      const firstHumanPromptProj = d.parseJson<RecipientProjection>(
        d.byOpCode(OP_PROJECTION)[0]!,
      );
      assert.equal(firstHumanPromptProj.revision, 2);
      assert.equal(
        firstHumanPromptProj.legalActions?.prompt?.promptId,
        "human-first-1",
      );

      // Human answers first prompt -> terminal: OP_PROJECTION + OP_CLOCKS (closing) MUST precede OP_REPLAY_READY
      d.clear();
      matchLoop(...bfArgs, [
        createMatchMessage(human, OP_INTENT, {
          protocolVersion: PLATFORM_PROTOCOL_VERSION,
          matchId: "bf-open.test",
          requestId: "human-answer-1",
          expectedRevision: 2,
          intent: {
            kind: "prompt_response",
            promptId: "human-first-1",
            optionId: "ready",
          },
        }),
      ]);
      const opSeq = d.messages.map((m) => m.opCode);
      const projIdx = opSeq.indexOf(OP_PROJECTION);
      const clockIdx = opSeq.indexOf(OP_CLOCKS);
      const replayIdx = opSeq.indexOf(OP_REPLAY_READY);
      assert.ok(projIdx >= 0 && clockIdx >= 0 && replayIdx >= 0);
      assert.ok(projIdx < replayIdx);
      assert.ok(clockIdx < replayIdx);
      assert.equal(
        d.parseJson<ClockSnapshot>(d.messages[clockIdx]!).phase,
        "closing",
      );
    } finally {
      matchTerminate(...bfArgs, 0);
    }

    // Part B: Multi-bot match (bot 1 rejected, bot 2 still acts) + bot exception backoff
    const mbCtx = createMockContext({ matchId: "bf-multibot.test" });
    const mbInit = matchInit(mbCtx, logger, h.nk, {
      packId: "bot-first-pack",
      formatId: "bf-ffa3",
      roomCode: "BF02",
      roomMode: "bot",
      hostUserId: "human-0",
      randomSeed: "bf-mb-seed",
      seats: [
        {
          seatIndex: 0,
          userId: "human-0",
          displayName: "Human",
          isBot: false,
          deck,
        },
        {
          seatIndex: 1,
          userId: "bot-seat-1",
          displayName: "Bot 1",
          isBot: true,
          deck,
        },
        {
          seatIndex: 2,
          userId: "bot-seat-2",
          displayName: "Bot 2",
          isBot: true,
          deck,
        },
      ],
    });
    const mbArgs = [mbCtx, logger, h.nk, d, 1, mbInit.state] as const;
    try {
      const human = createMockPresence("human-0", { sessionId: "s-mb-h0" });
      matchJoin(...mbArgs, [human]);
      for (let i = 0; i < 4; i++) matchLoop(...mbArgs, []);
      // Bot 1 is rejected by pack rules, yet Bot 2 is NOT starved and advances revision 0 -> 1
      matchLoop(...mbArgs, []);
      assert.equal(JSON.parse(matchSignal(...mbArgs, "")!.data!).revision, 1);

      // Bot exception triggers 5-tick backoff instead of spinning every tick
      for (let i = 0; i < 4; i++) matchLoop(...mbArgs, []);
      let throwCalls = 0;
      const origDispatch = AuthorityOwner.prototype.dispatch;
      const dispMock = t.mock.method(
        AuthorityOwner.prototype,
        "dispatch",
        function (
          this: AuthorityOwner,
          userId: string,
          env: Parameters<AuthorityOwner["dispatch"]>[1],
          now?: number,
        ) {
          if (userId.startsWith("bot-")) {
            throwCalls++;
            throw new Error("boom-bot");
          }
          return origDispatch.call(this, userId, env, now);
        },
      );
      matchLoop(...mbArgs, []);
      assert.equal(throwCalls, 1);
      for (let i = 0; i < 5; i++) matchLoop(...mbArgs, []);
      assert.equal(throwCalls, 1);
      matchLoop(...mbArgs, []);
      assert.equal(throwCalls, 2);
      dispMock.mock.restore();
    } finally {
      matchTerminate(...mbArgs, 0);
    }
  });

  it("handles replay chunking error paths, corrupted replay rows, and stuck pagination cursors safely", () => {
    const h = createMockNakama();
    const logger = createMockLogger();
    const u0Ctx = createMockContext({ userId: "u0" });

    assert.throws(
      () => saveMatchReplay(h.nk, null as never, ["u0"]),
      /INVALID_REPLAY/,
    );

    const replay = buildRealDemoReplay(h, {
      replayId: "rep-bounds",
      recordedAtMs: 9_000,
      matchId: "m-bounds",
    });
    saveMatchReplay(h.nk, replay, ["u0", "u1"]);

    // Invalid viewer object & invalid maxBuildMs fail cleanly
    assert.throws(
      () =>
        buildMatchReplayFrames(h.nk, "u0", "rep-bounds", {
          kind: "invalid" as never,
        }),
      /INVALID_VIEWER_SEAT/,
    );
    assert.throws(
      () =>
        buildMatchReplayFrames(
          h.nk,
          "u0",
          "rep-bounds",
          { kind: "spectator" },
          { maxBuildMs: -1 },
        ),
      /INVALID_MAX_BUILD_MS/,
    );
    assert.throws(
      () =>
        buildMatchReplayFrames(
          h.nk,
          "u0",
          "rep-bounds",
          { kind: "spectator" },
          { maxBuildMs: Number.NaN },
        ),
      /INVALID_MAX_BUILD_MS/,
    );

    // Corrupted replay row (missing seed/actions) fails closed as REPLAY_NOT_FOUND
    h.storage.set(
      "00000000-0000-0000-0000-000000000000::tcg_replays::rep-corrupt",
      {
        collection: "tcg_replays",
        key: "rep-corrupt",
        userId: "00000000-0000-0000-0000-000000000000",
        value: {
          summary: { participants: ["u0"] },
          replay: { replayId: "rep-corrupt" },
        } as unknown as Record<string, unknown>,
        version: "v-corrupt",
        permissionRead: 0,
        permissionWrite: 0,
        createTime: 0,
        updateTime: 0,
      },
    );
    assert.equal(getMatchReplay(h.nk, "u0", "rep-corrupt"), null);
    assert.deepEqual(
      parseRpc(
        rpcReplayGet(
          u0Ctx,
          logger,
          h.nk,
          JSON.stringify({ replayId: "rep-corrupt" }),
        ),
      ),
      { ok: false, error: "REPLAY_NOT_FOUND" },
    );
    assert.deepEqual(
      parseRpc(
        rpcReplayFrames(
          u0Ctx,
          logger,
          h.nk,
          JSON.stringify({ replayId: "rep-corrupt" }),
        ),
      ),
      { ok: false, error: "REPLAY_NOT_FOUND" },
    );

    // listUserReplaysPage ignores malformed summaries and drops stuck identical cursors
    const origList = h.nk.storageList;
    h.nk.storageList = () => ({
      objects: [
        {
          collection: "tcg_user_replays",
          key: "bad",
          userId: "u0",
          value: { notReplayId: 123 },
          version: "v1",
          permissionRead: 1,
          permissionWrite: 0,
          createTime: 0,
          updateTime: 0,
        },
      ],
      cursor: "same-cur",
    });
    const page = listUserReplaysPage(h.nk, "u0", { cursor: "same-cur" });
    assert.deepEqual(page, { replays: [] });
    h.nk.storageList = origList;
  });

  it("uses ClockFacts.eliminatedSeats fast path, supports OP_SYNC sinceRevision/omitTopology, abort_unjoined matchSignal, and ReplayCheckpoint caching", (t) => {
    const h = createMockNakama();
    const logger = createMockLogger();
    const d = createMockDispatcher();
    const deck = { sections: { main: ["EF-1"] } };

    h.registerVirtualPack({
      manifest: {
        schema: "tcg-pack-manifest-1",
        packId: "elim-fast",
        packVersion: "1.0.0",
        engineCompat: {
          protocolVersion: PLATFORM_PROTOCOL_VERSION,
          minSdkVersion: "1.0.0",
        },
        name: { en: "Elim Fast" },
        locales: ["en"],
        defaultLocale: "en",
        formats: [
          {
            formatId: "ef-3",
            name: { en: "EF 3" },
            seatCount: 3,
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
        ],
        presets: [
          {
            id: "ef-p",
            name: { en: "P" },
            colors: ["red"],
            formatIds: ["ef-3"],
            deck,
          },
        ],
        cardFiles: ["cards.json"],
        boardFile: "board.json",
        rulesEntry: "rules.ts",
      },
      board: { layoutMode: "ffa_ring", cardZones: [] },
      catalog: {
        packId: "elim-fast",
        packVersion: "1.0.0",
        cards: {
          "EF-1": {
            cardId: "EF-1",
            setId: "S1",
            name: { en: "Unit" },
            cardType: "unit",
            colors: ["red"],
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
          packId: "elim-fast",
          packVersion: "1.0.0",
          boardTopology: { layoutMode: "ffa_ring", cardZones: [] },
          validateDeck: function() { return k.ok(true); },
          createInitialState: function() { return k.ok({ elim: [], step: 0 }); },
          dispatch: function(state, seat) {
            var elim = state.elim.slice();
            if (seat === 2 && elim.indexOf(2) < 0) elim.push(2);
            return k.ok({ state: { elim: elim, step: state.step + 1 }, events: [], gameOver: null });
          },
          projectForSeat: function(state, viewer) {
            return {
              protocolVersion: k.PLATFORM_PROTOCOL_VERSION,
              matchId: "ef.test",
              packId: "elim-fast",
              packVersion: "1.0.0",
              formatId: "ef-3",
              revision: state.step,
              turnNumber: 1,
              phase: "main",
              viewer: viewer,
              seats: [0, 1, 2].map(function(i) { return { seatIndex: i, playerId: "u" + i, eliminated: state.elim.indexOf(i) >= 0 }; }),
              turn: { activeSeats: [0], turnDirection: "clockwise", prioritySeats: [0] },
              topology: { layoutMode: "ffa_ring", cardZones: [] },
              zones: [],
              combat: null,
              recentEvents: [],
              legalActions: null,
              gameOver: null
            };
          },
          queryLegalActions: function() { return null; },
          extractClockFacts: function(state) {
            return {
              terminal: false,
              turnNumber: 1,
              turnOwnerSeats: [0],
              decisionSeats: [],
              turnClockRunning: true,
              decisionClockRunning: false,
              eliminatedSeats: state.elim
            };
          }
        };
      `,
    });

    // 1. matchSignal("abort_unjoined") closes unjoined waiting match, and is ignored once joined
    const abortCtx = createMockContext({ matchId: "abort-wait.test" });
    const abortInit = matchInit(abortCtx, logger, h.nk, {
      packId: "elim-fast",
      formatId: "ef-3",
      roomCode: "AB1",
      roomMode: "multiplayer",
      hostUserId: "u0",
      seats: [
        { seatIndex: 0, userId: "u0", displayName: "P0", isBot: false, deck },
        { seatIndex: 1, userId: "u1", displayName: "P1", isBot: false, deck },
        { seatIndex: 2, userId: "u2", displayName: "P2", isBot: false, deck },
      ],
    });
    assert.equal(
      matchSignal(
        abortCtx,
        logger,
        h.nk,
        d,
        0,
        abortInit.state,
        "abort_unjoined",
      ),
      null,
    );
    assert.equal(
      JSON.parse(
        matchSignal(abortCtx, logger, h.nk, d, 0, abortInit.state, "")?.data ??
          "{}",
      ).revision,
      -1,
    );

    // 2. ClockFacts.eliminatedSeats fast path avoids spectator project(), and OP_SYNC supports sinceRevision & omitTopology
    const efCtx = createMockContext({ matchId: "ef.test" });
    const efInit = matchInit(efCtx, logger, h.nk, {
      packId: "elim-fast",
      formatId: "ef-3",
      roomCode: "EF1",
      roomMode: "multiplayer",
      hostUserId: "u0",
      seats: [
        { seatIndex: 0, userId: "u0", displayName: "P0", isBot: false, deck },
        { seatIndex: 1, userId: "u1", displayName: "P1", isBot: false, deck },
        { seatIndex: 2, userId: "u2", displayName: "P2", isBot: false, deck },
      ],
    });
    const efArgs = [efCtx, logger, h.nk, d, 1, efInit.state] as const;
    try {
      const p0 = createMockPresence("u0", { sessionId: "s-ef-0" });
      const p1 = createMockPresence("u1", { sessionId: "s-ef-1" });
      const p2 = createMockPresence("u2", { sessionId: "s-ef-2" });
      matchJoin(...efArgs, [p0, p1, p2]);
      // Once joined, abort_unjoined does NOT close the match
      assert.ok(matchSignal(...efArgs, "abort_unjoined") !== null);

      const projSpy = t.mock.method(AuthorityOwner.prototype, "project");
      d.clear();
      matchLoop(...efArgs, [
        createMatchMessage(p2, OP_INTENT, {
          protocolVersion: PLATFORM_PROTOCOL_VERSION,
          matchId: "ef.test",
          requestId: "elim-2",
          expectedRevision: 0,
          intent: { kind: "elim" },
        }),
      ]);
      // Only 3 broadcast projections (p0, p1, p2); zero spectator project() calls from refreshEliminatedSeats!
      assert.equal(projSpy.mock.callCount(), 3);
      projSpy.mock.restore();

      // Seat 2 leaves after being eliminated -> stays connected in clocks (no disconnect timer)
      d.clear();
      matchLeave(...efArgs, [p2]);
      assert.equal(
        d.parseJson<ClockSnapshot>(d.byOpCode(OP_CLOCKS).at(-1)!).seats[2]
          ?.connected,
        true,
      );

      // OP_SYNC with matching sinceRevision skips OP_PROJECTION and sends OP_CLOCKS only
      d.clear();
      matchLoop(...efArgs, [
        createMatchMessage(p0, OP_SYNC, { sinceRevision: 1 }),
      ]);
      assert.equal(d.byOpCode(OP_PROJECTION).length, 0);
      assert.equal(d.byOpCode(OP_CLOCKS).length, 1);

      // OP_SYNC with stale sinceRevision + omitTopology sends projection without topology
      d.clear();
      matchLoop(...efArgs, [
        createMatchMessage(p0, OP_SYNC, {
          sinceRevision: 0,
          omitTopology: true,
        }),
      ]);
      assert.equal(d.byOpCode(OP_PROJECTION).length, 1);
      assert.equal(
        "topology" in
          d.parseJson<Record<string, unknown>>(d.byOpCode(OP_PROJECTION)[0]!),
        false,
      );
    } finally {
      matchTerminate(...efArgs, 0);
    }

    // 3. ReplayCheckpoint cache + typed ReplayErrorCode mapping
    clearReplayCheckpointCacheForTests();
    const rep = buildRealDemoReplay(h, {
      replayId: "rep-chk",
      recordedAtMs: 10_000,
      matchId: "m-chk",
    });
    saveMatchReplay(h.nk, rep, ["u0"]);
    const c1 = buildMatchReplayFrames(
      h.nk,
      "u0",
      "rep-chk",
      { kind: "spectator" },
      { startStep: 0, maxFrames: 2, compactTopology: true },
    );
    assert.equal(c1.nextStartStep, 2);
    const c2 = buildMatchReplayFrames(
      h.nk,
      "u0",
      "rep-chk",
      { kind: "spectator" },
      { startStep: 2, maxFrames: 2, compactTopology: true },
    );
    assert.equal(c2.frames.length, 1);
    assert.equal(c2.truncated, false);

    // Mismatched packVersion inside stored replay maps cleanly to REPLAY_MISMATCH
    const badReplay = buildRealDemoReplay(h, {
      replayId: "rep-mismatch",
      recordedAtMs: 11_000,
      matchId: "m-mismatch",
    });
    badReplay.actions[0]!.revision = 999;
    saveMatchReplay(h.nk, badReplay, ["u0"]);
    assert.deepEqual(
      parseRpc(
        rpcReplayFrames(
          createMockContext({ userId: "u0" }),
          logger,
          h.nk,
          JSON.stringify({ replayId: "rep-mismatch" }),
        ),
      ),
      { ok: false, error: "REPLAY_DIVERGENCE" },
    );
  });

  it("caches per-session topology for mixed cached/uncached seats and late-joining cached spectators", () => {
    const h = createMockNakama();
    const logger = createMockLogger();
    const d = createMockDispatcher();
    const ctx = createMockContext({
      matchId: "cache-mixed.test",
      executionMode: "match",
    });
    const initRes = matchInit(ctx, logger, h.nk, {
      ...makeMatchInitParams(h, { roomMode: "multiplayer" }),
      allowSpectators: true,
    });
    const args = [ctx, logger, h.nk, d, 1, initRes.state] as const;

    const p0 = createMockPresence("u0", { sessionId: "s-cache-0" });
    const p1 = createMockPresence("u1", { sessionId: "s-plain-1" });
    const spec = createMockPresence("u2", { sessionId: "s-cache-spec" });

    try {
      assert.equal(
        matchJoinAttempt(...args, p0, { cacheTopology: "true" })?.accept,
        true,
      );
      assert.equal(matchJoinAttempt(...args, p1, {})?.accept, true);
      matchJoin(...args, [p0, p1]);

      const initP0 = d
        .byOpCode(OP_PROJECTION)
        .find((m) => m.targetSessionIds?.includes("s-cache-0"));
      const initP1 = d
        .byOpCode(OP_PROJECTION)
        .find((m) => m.targetSessionIds?.includes("s-plain-1"));
      assert.ok(initP0 && initP1);
      assert.equal(
        "topology" in d.parseJson<Record<string, unknown>>(initP0),
        true,
      );
      assert.equal(
        "topology" in d.parseJson<Record<string, unknown>>(initP1),
        true,
      );

      // State broadcast: cached seat omits topology, uncached seat keeps topology.
      d.clear();
      matchLoop(...args, [
        createMatchMessage(p0, OP_INTENT, {
          protocolVersion: PLATFORM_PROTOCOL_VERSION,
          matchId: "cache-mixed.test",
          requestId: "r-cache-1",
          expectedRevision: 0,
          intent: { kind: "end_turn" },
        }),
      ]);
      const nextP0 = d
        .byOpCode(OP_PROJECTION)
        .find((m) => m.targetSessionIds?.includes("s-cache-0"));
      const nextP1 = d
        .byOpCode(OP_PROJECTION)
        .find((m) => m.targetSessionIds?.includes("s-plain-1"));
      assert.ok(nextP0 && nextP1);
      assert.equal(
        "topology" in d.parseJson<Record<string, unknown>>(nextP0),
        false,
      );
      assert.equal(
        "topology" in d.parseJson<Record<string, unknown>>(nextP1),
        true,
      );

      // Late-joining cached spectator receives full topology once on join, then omits on subsequent sync.
      d.clear();
      assert.equal(
        matchJoinAttempt(...args, spec, {
          spectator: "true",
          cacheTopology: "true",
        })?.accept,
        true,
      );
      matchJoin(...args, [spec]);
      const specJoinProj = d
        .byOpCode(OP_PROJECTION)
        .find((m) => m.targetSessionIds?.includes("s-cache-spec"));
      assert.ok(specJoinProj);
      assert.equal(
        "topology" in d.parseJson<Record<string, unknown>>(specJoinProj),
        true,
      );

      d.clear();
      matchLoop(...args, [createMatchMessage(spec, OP_SYNC, {})]);
      const specSyncProj = d
        .byOpCode(OP_PROJECTION)
        .find((m) => m.targetSessionIds?.includes("s-cache-spec"));
      assert.ok(specSyncProj);
      assert.equal(
        "topology" in d.parseJson<Record<string, unknown>>(specSyncProj),
        false,
      );
    } finally {
      matchTerminate(...args, 0);
    }
  });

  it("does not mark topology delivered when broadcastMessage throws or explicit omitTopology=true runs pre-delivery", (t) => {
    const h = createMockNakama();
    const logger = createMockLogger();
    const d = createMockDispatcher();
    const ctx = createMockContext({
      matchId: "cache-guard.test",
      executionMode: "match",
    });
    const initRes = matchInit(
      ctx,
      logger,
      h.nk,
      makeMatchInitParams(h, { roomMode: "multiplayer" }),
    );
    const args = [ctx, logger, h.nk, d, 1, initRes.state] as const;

    const p0 = createMockPresence("u0", { sessionId: "s-fail-0" });
    const p1 = createMockPresence("u1", { sessionId: "s-preomit-1" });

    try {
      assert.equal(
        matchJoinAttempt(...args, p0, { cacheTopology: "true" })?.accept,
        true,
      );
      assert.equal(
        matchJoinAttempt(...args, p1, { cacheTopology: "true" })?.accept,
        true,
      );

      const origBroadcast = d.broadcastMessage.bind(d);
      const spy = t.mock.method(
        d,
        "broadcastMessage",
        (
          opcode: number,
          data?: ArrayBuffer | string | null,
          presences?: nkruntime.Presence[] | null,
          sender?: nkruntime.Presence | null,
          reliable?: boolean,
        ) => {
          if (opcode === OP_PROJECTION) {
            throw new Error("TRANSIENT_DISPATCH_FAIL");
          }
          origBroadcast(opcode, data, presences, sender, reliable);
        },
      );
      matchJoin(...args, [p0, p1]);
      spy.mock.restore();

      // Explicit pre-delivery omitTopology: true omits topology without marking topologyDeliveredSessions true.
      d.clear();
      matchLoop(...args, [
        createMatchMessage(p1, OP_SYNC, { omitTopology: true }),
      ]);
      const p1OmitProj = d
        .byOpCode(OP_PROJECTION)
        .find((m) => m.targetSessionIds?.includes("s-preomit-1"));
      assert.ok(p1OmitProj);
      assert.equal(
        "topology" in d.parseJson<Record<string, unknown>>(p1OmitProj),
        false,
      );

      // Both p0 (after join broadcast throw) and p1 (after pre-delivery omitTopology=true) still receive full topology!
      d.clear();
      matchLoop(...args, [
        createMatchMessage(p0, OP_SYNC, {}),
        createMatchMessage(p1, OP_SYNC, {}),
      ]);
      const p0Proj = d
        .byOpCode(OP_PROJECTION)
        .find((m) => m.targetSessionIds?.includes("s-fail-0"));
      const p1Proj = d
        .byOpCode(OP_PROJECTION)
        .find((m) => m.targetSessionIds?.includes("s-preomit-1"));
      assert.ok(p0Proj && p1Proj);
      assert.equal(
        "topology" in d.parseJson<Record<string, unknown>>(p0Proj),
        true,
      );
      assert.equal(
        "topology" in d.parseJson<Record<string, unknown>>(p1Proj),
        true,
      );
    } finally {
      matchTerminate(...args, 0);
    }
  });

  it("clears topology cache state in matchLeave and delivers fresh topology on reconnect with a new sessionId", () => {
    const h = createMockNakama();
    const logger = createMockLogger();
    const d = createMockDispatcher();
    const ctx = createMockContext({
      matchId: "cache-reconnect.test",
      executionMode: "match",
    });
    const initRes = matchInit(
      ctx,
      logger,
      h.nk,
      makeMatchInitParams(h, { roomMode: "multiplayer" }),
    );
    const args = [ctx, logger, h.nk, d, 1, initRes.state] as const;

    const p0Old = createMockPresence("u0", { sessionId: "s-old-0" });
    const p1 = createMockPresence("u1", { sessionId: "s-peer-1" });
    const p0New = createMockPresence("u0", { sessionId: "s-new-0" });

    try {
      assert.equal(
        matchJoinAttempt(...args, p0Old, { cacheTopology: "true" })?.accept,
        true,
      );
      assert.equal(
        matchJoinAttempt(...args, p1, { cacheTopology: "true" })?.accept,
        true,
      );
      matchJoin(...args, [p0Old, p1]);

      d.clear();
      matchLoop(...args, [createMatchMessage(p0Old, OP_SYNC, {})]);
      assert.equal(
        "topology" in
          d.parseJson<Record<string, unknown>>(d.byOpCode(OP_PROJECTION)[0]!),
        false,
      );

      matchLeave(...args, [p0Old]);

      // Reconnecting session gets full topology once, while connected cached peer keeps omitting.
      d.clear();
      assert.equal(
        matchJoinAttempt(...args, p0New, { cacheTopology: "true" })?.accept,
        true,
      );
      matchJoin(...args, [p0New]);
      const reconnectedProj = d
        .byOpCode(OP_PROJECTION)
        .find((m) => m.targetSessionIds?.includes("s-new-0"));
      const peerProj = d
        .byOpCode(OP_PROJECTION)
        .find((m) => m.targetSessionIds?.includes("s-peer-1"));
      assert.ok(reconnectedProj && peerProj);
      assert.equal(
        "topology" in d.parseJson<Record<string, unknown>>(reconnectedProj),
        true,
      );
      assert.equal(
        "topology" in d.parseJson<Record<string, unknown>>(peerProj),
        false,
      );

      // Next sync on reconnected session omits topology again.
      d.clear();
      matchLoop(...args, [createMatchMessage(p0New, OP_SYNC, {})]);
      assert.equal(
        "topology" in
          d.parseJson<Record<string, unknown>>(d.byOpCode(OP_PROJECTION)[0]!),
        false,
      );
    } finally {
      matchTerminate(...args, 0);
    }
  });

  it("supports tri-state OP_SYNC omitTopology with hotseatViewSeat switching", () => {
    const h = createMockNakama();
    const logger = createMockLogger();
    const d = createMockDispatcher();
    const ctx = createMockContext({
      matchId: "cache-hotseat.test",
      executionMode: "match",
    });
    const initRes = matchInit(
      ctx,
      logger,
      h.nk,
      makeMatchInitParams(h, { roomMode: "hotseat", hostUserId: "u0" }),
    );
    const args = [ctx, logger, h.nk, d, 1, initRes.state] as const;
    const owner = createMockPresence("u0", { sessionId: "s-hotseat" });

    try {
      assert.equal(
        matchJoinAttempt(...args, owner, { cacheTopology: "true" })?.accept,
        true,
      );
      matchJoin(...args, [owner]);
      assert.equal(
        "topology" in
          d.parseJson<Record<string, unknown>>(d.byOpCode(OP_PROJECTION)[0]!),
        true,
      );

      // Switching hotseatViewSeat without omitTopology respects cached delivery and omits topology.
      d.clear();
      matchLoop(...args, [
        createMatchMessage(owner, OP_SYNC, { hotseatViewSeat: 1 }),
      ]);
      const switchedProj = d.parseJson<RecipientProjection>(
        d.byOpCode(OP_PROJECTION)[0]!,
      );
      assert.deepEqual(switchedProj.viewer, { kind: "seat", seatIndex: 1 });
      assert.equal("topology" in switchedProj, false);

      // Explicit omitTopology: false overrides session cache and forces a full cold topology resync.
      d.clear();
      matchLoop(...args, [
        createMatchMessage(owner, OP_SYNC, { omitTopology: false }),
      ]);
      const resyncedProj = d.parseJson<RecipientProjection>(
        d.byOpCode(OP_PROJECTION)[0]!,
      );
      assert.deepEqual(resyncedProj.viewer, { kind: "seat", seatIndex: 1 });
      assert.equal("topology" in resyncedProj, true);

      // Explicit omitTopology: true with hotseatViewSeat switch suppresses topology.
      d.clear();
      matchLoop(...args, [
        createMatchMessage(owner, OP_SYNC, {
          hotseatViewSeat: 0,
          omitTopology: true,
        }),
      ]);
      const explicitOmit = d.parseJson<RecipientProjection>(
        d.byOpCode(OP_PROJECTION)[0]!,
      );
      assert.deepEqual(explicitOmit.viewer, { kind: "seat", seatIndex: 0 });
      assert.equal("topology" in explicitOmit, false);
    } finally {
      matchTerminate(...args, 0);
    }
  });

  it("validates viewerKind on rpcReplayFrames while keeping omitted-viewerKind backward compatibility", () => {
    const h = createMockNakama();
    const logger = createMockLogger();
    const u0Ctx = createMockContext({ userId: "u0" });
    const rep = buildRealDemoReplay(h, {
      replayId: "rep-viewerkind",
      recordedAtMs: 12_000,
      matchId: "m-viewerkind",
    });
    saveMatchReplay(h.nk, rep, ["u0", "u1"]);

    const asSpectator = parseRpc<{
      frames: Array<{ projection: RecipientProjection }>;
    }>(
      rpcReplayFrames(
        u0Ctx,
        logger,
        h.nk,
        JSON.stringify({
          replayId: "rep-viewerkind",
          viewerKind: "spectator",
          viewerSeat: 0,
          maxFrames: 1,
        }),
      ),
    );
    assert.equal(asSpectator.ok, true);
    if (asSpectator.ok) {
      assert.deepEqual(asSpectator.value.frames[0]?.projection.viewer, {
        kind: "spectator",
      });
    }

    const asSeat = parseRpc<{
      frames: Array<{ projection: RecipientProjection }>;
    }>(
      rpcReplayFrames(
        u0Ctx,
        logger,
        h.nk,
        JSON.stringify({
          replayId: "rep-viewerkind",
          viewerKind: "seat",
          viewerSeat: 0,
          maxFrames: 1,
        }),
      ),
    );
    assert.equal(asSeat.ok, true);
    if (asSeat.ok) {
      assert.deepEqual(asSeat.value.frames[0]?.projection.viewer, {
        kind: "seat",
        seatIndex: 0,
      });
    }

    assert.deepEqual(
      parseRpc(
        rpcReplayFrames(
          u0Ctx,
          logger,
          h.nk,
          JSON.stringify({ replayId: "rep-viewerkind", viewerKind: "seat" }),
        ),
      ),
      { ok: false, error: "INVALID_VIEWER_SEAT" },
    );
    assert.deepEqual(
      parseRpc(
        rpcReplayFrames(
          u0Ctx,
          logger,
          h.nk,
          JSON.stringify({
            replayId: "rep-viewerkind",
            viewerKind: "seat",
            viewerSeat: -1,
          }),
        ),
      ),
      { ok: false, error: "INVALID_VIEWER_SEAT" },
    );
    assert.deepEqual(
      parseRpc(
        rpcReplayFrames(
          u0Ctx,
          logger,
          h.nk,
          JSON.stringify({
            replayId: "rep-viewerkind",
            viewerKind: "observer",
          }),
        ),
      ),
      { ok: false, error: "INVALID_VIEWER_KIND" },
    );

    const legacySeat = parseRpc<{
      frames: Array<{ projection: RecipientProjection }>;
    }>(
      rpcReplayFrames(
        u0Ctx,
        logger,
        h.nk,
        JSON.stringify({
          replayId: "rep-viewerkind",
          viewerSeat: 1,
          maxFrames: 1,
        }),
      ),
    );
    assert.equal(legacySeat.ok, true);
    if (legacySeat.ok) {
      assert.deepEqual(legacySeat.value.frames[0]?.projection.viewer, {
        kind: "seat",
        seatIndex: 1,
      });
    }

    const legacySpectator = parseRpc<{
      frames: Array<{ projection: RecipientProjection }>;
    }>(
      rpcReplayFrames(
        u0Ctx,
        logger,
        h.nk,
        JSON.stringify({ replayId: "rep-viewerkind", maxFrames: 1 }),
      ),
    );
    assert.equal(legacySpectator.ok, true);
    if (legacySpectator.ok) {
      assert.deepEqual(legacySpectator.value.frames[0]?.projection.viewer, {
        kind: "spectator",
      });
    }

    // Additional viewerKind edge cases and NakamaErrorCode typing parity.
    const errCodes: NakamaErrorCode[] = [
      "INVALID_VIEWER_KIND",
      "INVALID_VIEWER_SEAT",
      "REPLAY_DIVERGENCE",
      "NOT_MEMBER",
      "MATCH_GONE",
      "VERSION_CONFLICT",
      "INTERNAL_ERROR",
    ];
    const rejectCode: NakamaMatchJoinRejectCode = "SPECTATORS_NOT_ALLOWED";
    assert.equal(errCodes.length, 7);
    assert.equal(rejectCode, "SPECTATORS_NOT_ALLOWED");

    assert.deepEqual(
      parseRpc(
        rpcReplayFrames(
          u0Ctx,
          logger,
          h.nk,
          JSON.stringify({ replayId: "rep-viewerkind", viewerKind: "" }),
        ),
      ),
      { ok: false, error: "INVALID_VIEWER_KIND" },
    );
    assert.deepEqual(
      parseRpc(
        rpcReplayFrames(
          u0Ctx,
          logger,
          h.nk,
          JSON.stringify({
            replayId: "rep-viewerkind",
            viewerKind: "seat",
            viewerSeat: 99,
          }),
        ),
      ),
      { ok: false, error: "INVALID_VIEWER_SEAT" },
    );
    const specNegSeat = parseRpc<{
      frames: Array<{ projection: RecipientProjection }>;
    }>(
      rpcReplayFrames(
        u0Ctx,
        logger,
        h.nk,
        JSON.stringify({
          replayId: "rep-viewerkind",
          viewerKind: "spectator",
          viewerSeat: -1,
          maxFrames: 1,
        }),
      ),
    );
    assert.equal(specNegSeat.ok, true);
    if (specNegSeat.ok) {
      assert.deepEqual(specNegSeat.value.frames[0]?.projection.viewer, {
        kind: "spectator",
      });
    }
  });

  it("forces cold topology resync on sinceRevision+omitTopology:false, prunes expired pendingJoinRoles, and concedes FFA timeout seats cleanly", (t) => {
    const h = createMockNakama();
    const logger = createMockLogger();
    const d = createMockDispatcher();
    let nowMs = 5_000_000;
    t.mock.method(Date, "now", () => nowMs);

    // 1. OP_SYNC with matching sinceRevision AND omitTopology: false must send full topology,
    //    and expired pendingJoinRoles entries must be pruned on later matchJoinAttempt.
    const syncCtx = createMockContext({
      matchId: "sync-resync-ttl.test",
      executionMode: "match",
    });
    const syncInit = matchInit(
      syncCtx,
      logger,
      h.nk,
      makeMatchInitParams(h, { roomMode: "multiplayer" }),
    );
    const syncArgs = [syncCtx, logger, h.nk, d, 1, syncInit.state] as const;
    const p0 = createMockPresence("u0", { sessionId: "s-resync-0" });
    const p1 = createMockPresence("u1", { sessionId: "s-resync-1" });
    const staleSpec = createMockPresence("u0", {
      sessionId: "s-stale-pending",
    });

    try {
      assert.equal(
        matchJoinAttempt(...syncArgs, staleSpec, {
          spectator: "true",
          cacheTopology: "true",
        })?.accept,
        true,
      );
      nowMs += PENDING_JOIN_TTL_MS + 1;
      // Later joinAttempt sweeps stale pendingJoinRoles entry for s-stale-pending.
      assert.equal(
        matchJoinAttempt(...syncArgs, p0, { cacheTopology: "true" })?.accept,
        true,
      );
      assert.equal(
        matchJoinAttempt(...syncArgs, p1, { cacheTopology: "true" })?.accept,
        true,
      );
      // Direct matchJoin on s-stale-pending no longer sees expired spectator/cacheTopology role.
      matchJoin(...syncArgs, [p0, p1, staleSpec]);
      d.clear();
      matchLoop(...syncArgs, [createMatchMessage(staleSpec, OP_SYNC, {})]);
      const staleSyncProj = d.parseJson<RecipientProjection>(
        d.byOpCode(OP_PROJECTION)[0]!,
      );
      assert.deepEqual(staleSyncProj.viewer, { kind: "seat", seatIndex: 0 });
      assert.equal("topology" in staleSyncProj, true);

      // Cached p0 at revision 0: sinceRevision: 0 without omitTopology sends only clocks.
      d.clear();
      matchLoop(...syncArgs, [
        createMatchMessage(p0, OP_SYNC, { sinceRevision: 0 }),
      ]);
      assert.equal(d.byOpCode(OP_PROJECTION).length, 0);
      assert.equal(d.byOpCode(OP_CLOCKS).length, 1);

      // Cached p0 at revision 0 with sinceRevision: 0 AND omitTopology: false forces full topology projection!
      d.clear();
      matchLoop(...syncArgs, [
        createMatchMessage(p0, OP_SYNC, {
          sinceRevision: 0,
          omitTopology: false,
        }),
      ]);
      assert.equal(d.byOpCode(OP_PROJECTION).length, 1);
      const forcedProj = d.parseJson<Record<string, unknown>>(
        d.byOpCode(OP_PROJECTION)[0]!,
      );
      assert.equal("topology" in forcedProj, true);
    } finally {
      matchTerminate(...syncArgs, 0);
    }

    // 2. FFA advanceClocks concedes a single timed-out seat via seatByIndex without ending the 3P match.
    const { ember, tide } = demoDecks(h);
    const ffaCtx = createMockContext({
      matchId: "ffa-advance-concede.test",
      executionMode: "match",
    });
    const ffaInit = matchInit(ffaCtx, logger, h.nk, {
      packId: "demo-elements",
      formatId: "demo-ffa",
      roomCode: "FFAADV",
      roomMode: "multiplayer",
      hostUserId: "u0",
      randomSeed: "ffa-advance-seed",
      seats: [
        {
          seatIndex: 0,
          userId: "u0",
          displayName: "P0",
          isBot: false,
          deck: ember,
        },
        {
          seatIndex: 1,
          userId: "u1",
          displayName: "P1",
          isBot: false,
          deck: tide,
        },
        {
          seatIndex: 2,
          userId: "u2",
          displayName: "P2",
          isBot: false,
          deck: ember,
        },
      ],
    });
    const ffaArgs = [ffaCtx, logger, h.nk, d, 1, ffaInit.state] as const;
    try {
      const f0 = createMockPresence("u0", { sessionId: "ffa-s0" });
      const f1 = createMockPresence("u1", { sessionId: "ffa-s1" });
      const f2 = createMockPresence("u2", { sessionId: "ffa-s2" });
      matchJoin(...ffaArgs, [f0, f1, f2]);
      // Seat 0 answers turn_direction prompt and ends turn so Seat 1 is active (Seat 0 turn clock pauses).
      const initProj0 = d
        .byOpCode(OP_PROJECTION)
        .map((m) => d.parseJson<RecipientProjection>(m))
        .filter((p) => p.viewer.kind === "seat" && p.viewer.seatIndex === 0)
        .pop();
      const dirPrompt = initProj0?.legalActions?.prompt;
      if (dirPrompt) {
        matchLoop(...ffaArgs, [
          createMatchMessage(f0, OP_INTENT, {
            protocolVersion: PLATFORM_PROTOCOL_VERSION,
            matchId: "ffa-advance-concede.test",
            requestId: "ffa-adv-dir",
            expectedRevision: 0,
            intent: {
              kind: "prompt_response",
              promptId: dirPrompt.promptId,
              optionId: "clockwise",
            },
          }),
        ]);
      }
      const revBeforeEnd = (
        JSON.parse(matchSignal(...ffaArgs, "")!.data!) as { revision: number }
      ).revision;
      matchLoop(...ffaArgs, [
        createMatchMessage(f0, OP_INTENT, {
          protocolVersion: PLATFORM_PROTOCOL_VERSION,
          matchId: "ffa-advance-concede.test",
          requestId: "ffa-adv-end",
          expectedRevision: revBeforeEnd,
          intent: { kind: "end_turn" },
        }),
      ]);

      matchLeave(...ffaArgs, [f1]);

      d.clear();
      nowMs += 125_000;
      matchLoop(...ffaArgs, []);

      const sig = JSON.parse(matchSignal(...ffaArgs, "")!.data!) as {
        revision: number;
        gameOver: ReplayRecord["gameOver"];
      };
      assert.equal(sig.gameOver, null);
      assert.ok(sig.revision >= 1);
      const proj0 = d
        .byOpCode(OP_PROJECTION)
        .map((m) => d.parseJson<RecipientProjection>(m))
        .find((p) => p.viewer.kind === "seat" && p.viewer.seatIndex === 0);
      assert.ok(proj0);
      assert.equal(
        proj0.seats.find((s) => s.seatIndex === 1)?.eliminated,
        true,
      );
      assert.equal(
        proj0.seats.find((s) => s.seatIndex === 0)?.eliminated,
        false,
      );
      assert.equal(
        proj0.seats.find((s) => s.seatIndex === 2)?.eliminated,
        false,
      );
    } finally {
      matchTerminate(...ffaArgs, 0);
    }
  });

  it("memoizes shared spectator projections, enforces DEFAULT_MAX_SPECTATORS & MAX_PENDING_JOIN_ROLES, and damps duplicate-session churn", () => {
    const h = createMockNakama();
    const logger = createMockLogger();
    const d = createMockDispatcher();
    const pack = loadPack(h.nk, "demo-elements");
    const ember = pack.manifest.presets[0]!.deck;
    const tide = pack.manifest.presets[1]!.deck;

    // Spy on module.projectForSeat to verify 5 spectators share 1 spectator projection per broadcast
    let spectatorProjectCalls = 0;
    const origProject = pack.module.projectForSeat.bind(pack.module);
    pack.module.projectForSeat = (state, viewer, catalog) => {
      if (viewer.kind === "spectator") {
        spectatorProjectCalls++;
      }
      return origProject(state, viewer, catalog);
    };

    const matchId = "spec-memo-cap.test";
    const ctx = createMockContext({ matchId });
    const init = matchInit(ctx, logger, h.nk, {
      packId: "demo-elements",
      formatId: "demo-1v1",
      roomCode: "MEMO01",
      roomMode: "multiplayer",
      allowSpectators: true,
      hostUserId: "p0",
      randomSeed: "memo-seed",
      seats: [
        {
          seatIndex: 0,
          userId: "p0",
          displayName: "P0",
          isBot: false,
          deck: ember,
        },
        {
          seatIndex: 1,
          userId: "p1",
          displayName: "P1",
          isBot: false,
          deck: tide,
        },
      ],
    });
    const args = [ctx, logger, h.nk, d] as const;

    try {
      const p0a = createMockPresence("p0", { sessionId: "s-p0a" });
      const p1 = createMockPresence("p1", { sessionId: "s-p1" });
      const specs = Array.from({ length: 5 }, (_, i) =>
        createMockPresence(`spec-${i}`, { sessionId: `s-spec-${i}` }),
      );
      for (const s of specs) {
        const att = matchJoinAttempt(...args, 1, init.state, s, {
          spectator: "true",
        });
        assert.ok(att);
        assert.equal(att.accept, true);
      }

      spectatorProjectCalls = 0;
      d.clear();
      matchJoin(...args, 1, init.state, [p0a, p1, ...specs]);

      const projMsgs = d
        .byOpCode(OP_PROJECTION)
        .map((m) => d.parseJson<RecipientProjection>(m));
      const specProjs = projMsgs.filter((p) => p.viewer.kind === "spectator");
      assert.equal(specProjs.length, 5);
      // 1 shared spectator projection computed (not 5)
      assert.equal(spectatorProjectCalls, 1);

      // Fill remaining spectator slots up to DEFAULT_MAX_SPECTATORS, then reject #33
      const extraSpecs: ReturnType<typeof createMockPresence>[] = [];
      for (let i = 5; i < DEFAULT_MAX_SPECTATORS; i++) {
        const sp = createMockPresence(`spec-${i}`, {
          sessionId: `s-spec-${i}`,
        });
        const att = matchJoinAttempt(...args, 2, init.state, sp, {
          spectator: "true",
        });
        assert.ok(att);
        assert.equal(att.accept, true);
        extraSpecs.push(sp);
      }
      matchJoin(...args, 2, init.state, extraSpecs);

      const overSpec = createMockPresence("spec-over", {
        sessionId: "s-spec-over",
      });
      const rejectedOver = matchJoinAttempt(...args, 2, init.state, overSpec, {
        spectator: "true",
      });
      assert.ok(rejectedOver);
      assert.equal(rejectedOver.accept, false);
      assert.match(
        rejectedOver.rejectMessage ?? "",
        /SPECTATOR_CAPACITY_REACHED/,
      );

      // Duplicate-session matchJoin & matchLeave damping:
      // Seat 0 reconnects with s-p0b while s-p0a is still connected
      d.clear();
      const p0b = createMockPresence("p0", { sessionId: "s-p0b" });
      matchJoin(...args, 3, init.state, [p0b]);
      const reconnectProjs = d.byOpCode(OP_PROJECTION);
      assert.equal(reconnectProjs.length, 1);
      assert.deepEqual(reconnectProjs[0]?.targetSessionIds, ["s-p0b"]);

      // Old duplicate session p0a leaves while p0b remains -> OP_CLOCKS only, zero OP_PROJECTION
      d.clear();
      matchLeave(...args, 3, init.state, [p0a]);
      assert.equal(d.byOpCode(OP_PROJECTION).length, 0);
      assert.ok(d.byOpCode(OP_CLOCKS).length >= 1);

      // PendingJoinRoles capacity guard (MAX_PENDING_JOIN_ROLES = 64)
      const capArgs = [
        createMockContext({ matchId: "pending-cap.test" }),
        logger,
        h.nk,
        d,
      ] as const;
      const capInit = matchInit(capArgs[0], logger, h.nk, {
        packId: "demo-elements",
        formatId: "demo-1v1",
        roomCode: "PEND64",
        roomMode: "multiplayer",
        allowSpectators: true,
        hostUserId: "p0",
        randomSeed: "pend-seed",
        maxSpectators: 128,
        seats: [
          {
            seatIndex: 0,
            userId: "p0",
            displayName: "P0",
            isBot: false,
            deck: ember,
          },
          {
            seatIndex: 1,
            userId: "p1",
            displayName: "P1",
            isBot: false,
            deck: tide,
          },
        ],
      });
      const pendFirst = createMockPresence("p0", { sessionId: "sp-0" });
      for (let i = 0; i < MAX_PENDING_JOIN_ROLES; i++) {
        const pr =
          i === 0
            ? pendFirst
            : createMockPresence(`u-pend-${i}`, { sessionId: `sp-${i}` });
        const res = matchJoinAttempt(...capArgs, 1, capInit.state, pr, {
          spectator: "true",
        });
        assert.ok(res);
        assert.equal(res.accept, true);
      }
      const pendOverflow = createMockPresence("u-pend-over", {
        sessionId: "sp-over",
      });
      const overflowRes = matchJoinAttempt(
        ...capArgs,
        1,
        capInit.state,
        pendOverflow,
        { spectator: "true" },
      );
      assert.ok(overflowRes);
      assert.equal(overflowRes.accept, true);
      // Oldest pending spectator token sp-0 was evicted when pendOverflow entered -> p0 falls back to seat 0, sp-over joins as spectator
      d.clear();
      matchJoin(...capArgs, 1, capInit.state, [pendFirst, pendOverflow]);
      const capProjs = d.byOpCode(OP_PROJECTION);
      const sp0Proj = capProjs.find((m) =>
        m.targetSessionIds?.includes("sp-0"),
      );
      const spOverProj = capProjs.find((m) =>
        m.targetSessionIds?.includes("sp-over"),
      );
      assert.ok(sp0Proj);
      assert.equal(
        d.parseJson<RecipientProjection>(sp0Proj).viewer.kind,
        "seat",
      );
      assert.ok(spOverProj);
      assert.equal(
        d.parseJson<RecipientProjection>(spOverProj).viewer.kind,
        "spectator",
      );
      matchTerminate(...capArgs, 1, capInit.state, 0);
    } finally {
      pack.module.projectForSeat = origProject;
      matchTerminate(...args, 10, init.state, 0);
    }
  });

  it("rate-limits OP_SYNC per session, bounds series report retries with cooldown, flushes on terminate, and enforces requireTerminal", () => {
    const h = createMockNakama();
    const logger = createMockLogger();
    const d = createMockDispatcher();
    const pack = loadPack(h.nk, "demo-elements");
    const ember = pack.manifest.presets[0]!.deck;
    const tide = pack.manifest.presets[1]!.deck;

    // 1. OP_SYNC rate limiting (MAX_SYNC_PER_SEC = 5)
    let fakeNow = 2_000_000;
    const origNow = Date.now;
    Date.now = () => fakeNow;

    const matchId = "sync-rate-limit.test";
    const ctx = createMockContext({ matchId });
    const init = matchInit(ctx, logger, h.nk, {
      packId: "demo-elements",
      formatId: "demo-1v1",
      roomCode: "SYNC01",
      roomMode: "multiplayer",
      hostUserId: "p0",
      randomSeed: "sync-seed",
      seats: [
        {
          seatIndex: 0,
          userId: "p0",
          displayName: "P0",
          isBot: false,
          deck: ember,
        },
        {
          seatIndex: 1,
          userId: "p1",
          displayName: "P1",
          isBot: false,
          deck: tide,
        },
      ],
    });
    const args = [ctx, logger, h.nk, d] as const;
    try {
      const p0 = createMockPresence("p0", { sessionId: "s-sync-0" });
      const p1 = createMockPresence("p1", { sessionId: "s-sync-1" });
      matchJoin(...args, 1, init.state, [p0, p1]);

      d.clear();
      const syncBurst = Array.from({ length: MAX_SYNC_PER_SEC + 3 }, () =>
        createMatchMessage(p0, OP_SYNC, {
          protocolVersion: PLATFORM_PROTOCOL_VERSION,
          matchId,
        }),
      );
      matchLoop(...args, 2, init.state, syncBurst);
      assert.equal(d.byOpCode(OP_PROJECTION).length, MAX_SYNC_PER_SEC);

      // Advance clock > 1000ms resets the session's OP_SYNC bucket
      fakeNow += 1_100;
      d.clear();
      matchLoop(...args, 3, init.state, [
        createMatchMessage(p0, OP_SYNC, {
          protocolVersion: PLATFORM_PROTOCOL_VERSION,
          matchId,
        }),
      ]);
      assert.equal(d.byOpCode(OP_PROJECTION).length, 1);
    } finally {
      Date.now = origNow;
      matchTerminate(...args, 4, init.state, 0);
    }

    // 2. Series report retry cap (MAX_SERIES_REPORT_RETRIES = 10) + flushPendingSeriesReport in matchTerminate
    const s = createTeamSeries(h.nk, "a0", {
      packId: "demo-elements",
      formatId: "demo-3on3",
      boardCount: 2,
    });
    joinTeamSeries(h.nk, "b0", {
      seriesCode: s.seriesCode,
      team: "B",
      boardIndex: 0,
    });
    joinTeamSeries(h.nk, "a1", {
      seriesCode: s.seriesCode,
      team: "A",
      boardIndex: 1,
    });
    const running = joinTeamSeries(h.nk, "b1", {
      seriesCode: s.seriesCode,
      team: "B",
      boardIndex: 1,
    });
    const b0MatchId = running.boards[0]!.matchId!;
    const sCtx = createMockContext({ matchId: b0MatchId });
    const sInit = matchInit(sCtx, logger, h.nk, {
      packId: "demo-elements",
      formatId: "demo-3on3",
      roomCode: "SERCAP",
      roomMode: "multiplayer",
      hostUserId: "a0",
      randomSeed: "ser-cap-seed",
      seriesCode: s.seriesCode,
      boardIndex: 0,
      seats: [
        {
          seatIndex: 0,
          userId: "a0",
          displayName: "A0",
          isBot: false,
          deck: ember,
        },
        {
          seatIndex: 1,
          userId: "b0",
          displayName: "B0",
          isBot: false,
          deck: tide,
        },
      ],
    });
    const sa0 = createMockPresence("a0", { sessionId: "sa0" });
    const sb0 = createMockPresence("b0", { sessionId: "sb0" });
    matchJoin(sCtx, logger, h.nk, d, 1, sInit.state, [sa0, sb0]);

    const origRead = h.nk.storageRead;
    let seriesReads = 0;
    let failSeries = true;
    h.nk.storageRead = (keys) => {
      if (keys.some((k) => k.collection === "tcg_team_series")) {
        seriesReads++;
        if (failSeries) throw new Error("transient series outage");
      }
      return origRead(keys);
    };

    // Concede on seat 1 to trigger terminal + 1st series report attempt (fails, cooldown=0)
    matchLoop(sCtx, logger, h.nk, d, 2, sInit.state, [
      createMatchMessage(sb0, OP_INTENT, {
        protocolVersion: PLATFORM_PROTOCOL_VERSION,
        matchId: b0MatchId,
        requestId: "ser-concede",
        expectedRevision: 0,
        concede: true,
      }),
    ]);
    assert.equal(seriesReads, 1);

    // Run 120 ticks while failing -> capped at MAX_SERIES_REPORT_RETRIES (10)
    for (let t = 3; t < 123; t++) {
      matchLoop(sCtx, logger, h.nk, d, t, sInit.state, []);
    }
    assert.equal(seriesReads, MAX_SERIES_REPORT_RETRIES);

    // Now test flushPendingSeriesReport in matchTerminate on another board (board 1)
    const b1MatchId = running.boards[1]!.matchId!;
    const sCtx1 = createMockContext({ matchId: b1MatchId });
    const sInit1 = matchInit(sCtx1, logger, h.nk, {
      packId: "demo-elements",
      formatId: "demo-3on3",
      roomCode: "SERFLS",
      roomMode: "multiplayer",
      hostUserId: "a1",
      randomSeed: "ser-fls-seed",
      seriesCode: s.seriesCode,
      boardIndex: 1,
      seats: [
        {
          seatIndex: 0,
          userId: "a1",
          displayName: "A1",
          isBot: false,
          deck: ember,
        },
        {
          seatIndex: 1,
          userId: "b1",
          displayName: "B1",
          isBot: false,
          deck: tide,
        },
      ],
    });
    const sa1 = createMockPresence("a1", { sessionId: "sa1" });
    const sb1 = createMockPresence("b1", { sessionId: "sb1" });
    matchJoin(sCtx1, logger, h.nk, d, 1, sInit1.state, [sa1, sb1]);
    failSeries = true;
    matchLoop(sCtx1, logger, h.nk, d, 2, sInit1.state, [
      createMatchMessage(sb1, OP_INTENT, {
        protocolVersion: PLATFORM_PROTOCOL_VERSION,
        matchId: b1MatchId,
        requestId: "ser-concede-1",
        expectedRevision: 0,
        concede: true,
      }),
    ]);
    // Recover storage before matchTerminate -> flushPendingSeriesReport records scoreA
    failSeries = false;
    matchTerminate(sCtx1, logger, h.nk, d, 3, sInit1.state, 0);
    h.nk.storageRead = origRead;
    const afterSeries = getTeamSeries(h.nk, s.seriesCode);
    assert.equal(afterSeries.scoreA, 1);

    // 3. saveMatchReplay requireTerminal: true throws REPLAY_INCOMPLETE on non-terminal replay
    const fmt = getFormatOrThrow(pack, "demo-1v1");
    const nonTermReplay: ReplayRecord = {
      schema: "tcg-replay-1",
      replayId: "non-term-rep",
      packId: pack.manifest.packId,
      packVersion: pack.manifest.packVersion,
      formatId: fmt.format.formatId,
      recordedAtMs: 1000,
      seed: {
        matchId: "non-term-m",
        packId: pack.manifest.packId,
        packVersion: pack.manifest.packVersion,
        formatId: fmt.format.formatId,
        randomSeed: "non-term",
        seats: [
          { seatIndex: 0, playerId: "p0", displayName: "P0", deck: ember },
          { seatIndex: 1, playerId: "p1", displayName: "P1", deck: tide },
        ],
      },
      actions: [],
      gameOver: null,
    };
    assert.throws(
      () =>
        saveMatchReplay(h.nk, nonTermReplay, ["p0", "p1"], {
          requireTerminal: true,
        }),
      /REPLAY_INCOMPLETE/,
    );
  });

  it("redacts replay secrets across 2v2/1v1 viewers, bounds checkpointCache LRU, guards deck payload size, and exposes Wave 9 rpcHealth & matchmakerMatched logs", () => {
    const h = createMockNakama();
    const logger = createMockLogger();
    const pack = loadPack(h.nk, "demo-elements");
    const ember = pack.manifest.presets[0]!.deck;
    const tide = pack.manifest.presets[1]!.deck;

    // 1. Replay redaction via getRedactedMatchReplay & rpcReplayGet
    const fmt = getFormatOrThrow(pack, "demo-1v1");
    const replayId = "redacted-rep-1";
    const seed = {
      matchId: "redacted-m-1",
      packId: pack.manifest.packId,
      packVersion: pack.manifest.packVersion,
      formatId: fmt.format.formatId,
      randomSeed: "redact-seed",
      seats: [
        { seatIndex: 0, playerId: "p0", displayName: "P0", deck: ember },
        { seatIndex: 1, playerId: "p1", displayName: "P1", deck: tide },
      ],
    };
    const replayRecord: ReplayRecord = {
      schema: "tcg-replay-1",
      replayId,
      packId: pack.manifest.packId,
      packVersion: pack.manifest.packVersion,
      formatId: fmt.format.formatId,
      recordedAtMs: 5000,
      seed,
      actions: [
        {
          revision: 1,
          seatIndex: 1,
          timestampMs: 5100,
          concede: true,
          events: [
            {
              seq: 1,
              kind: "secret_draw",
              visibility: { kind: "seat", seatIndex: 0 },
              payload: { cardId: "p0-secret" },
            },
            {
              seq: 2,
              kind: "opponent_secret",
              visibility: { kind: "seat", seatIndex: 1 },
              payload: { cardId: "p1-secret" },
            },
            {
              seq: 3,
              kind: "public_ev",
              visibility: { kind: "public" },
              payload: { ok: true },
            },
          ],
        },
      ],
      gameOver: {
        reason: "concede",
        winningSeats: [0],
        losingSeats: [1],
      },
    };
    saveMatchReplay(h.nk, replayRecord, ["p0", "p1"], {
      requireTerminal: true,
    });

    // Caller p0 sees own seat deck + seat 0 event, NOT p1's deck or seat 1 secret event
    const p0View = getRedactedMatchReplay(h.nk, "p0", replayId);
    assert.ok(p0View);
    assert.deepEqual(p0View.seed.seats[0]?.deck, ember);
    assert.deepEqual(p0View.seed.seats[1]?.deck, { sections: {} });
    const p0EvKinds = p0View.actions[0]?.events.map((e) => e.kind);
    assert.deepEqual(p0EvKinds, ["secret_draw", "public_ev"]);

    // Spectator viewer sees neither deck nor either seat-private event
    const specEnv = JSON.parse(
      rpcReplayGet(
        createMockContext({ userId: "p0" }),
        logger,
        h.nk,
        JSON.stringify({ replayId, viewerKind: "spectator" }),
      ) as string,
    ) as { ok: boolean; value?: ReplayRecord };
    assert.equal(specEnv.ok, true);
    assert.deepEqual(specEnv.value?.seed.seats[0]?.deck, { sections: {} });
    assert.deepEqual(specEnv.value?.seed.seats[1]?.deck, { sections: {} });
    assert.deepEqual(
      specEnv.value?.actions[0]?.events.map((e) => e.kind),
      ["public_ev"],
    );

    // 2. Checkpoint cache LRU bound
    clearReplayCheckpointCacheForTests();
    const { max: maxCp } = getReplayCheckpointCacheStats();
    const cpAuth = AuthorityOwner.create({
      module: pack.module,
      seed,
      format: fmt.format,
      catalog: fmt.effectiveCatalog,
      catalogAlreadyOverridden: true,
      membership: [
        { userId: "p0", seatIndex: 0 },
        { userId: "p1", seatIndex: 1 },
      ],
    });
    assert.equal(cpAuth.ok, true);
    if (!cpAuth.ok) return;
    // Dispatch 12 actions so checkpointInterval=5 creates 2 checkpoints per replay
    for (let i = 0; i < 6; i++) {
      cpAuth.value.dispatch("p0", {
        protocolVersion: PLATFORM_PROTOCOL_VERSION,
        matchId: "redacted-m-1",
        requestId: `cp-${i}`,
        expectedRevision: i * 2,
        intent: { kind: "end_turn" },
      });
      cpAuth.value.dispatch("p1", {
        protocolVersion: PLATFORM_PROTOCOL_VERSION,
        matchId: "redacted-m-1",
        requestId: `cp-b-${i}`,
        expectedRevision: i * 2 + 1,
        intent: { kind: "end_turn" },
      });
    }
    const actions12 = cpAuth.value.getActionLog();
    for (let r = 0; r < maxCp + 10; r++) {
      const rid = `cp-lru-${r}`;
      saveMatchReplay(
        h.nk,
        {
          ...replayRecord,
          replayId: rid,
          actions: actions12,
        },
        ["p0", "p1"],
      );
      buildMatchReplayFrames(
        h.nk,
        "p0",
        rid,
        { kind: "seat", seatIndex: 0 },
        { startStep: 0, maxFrames: 12 },
      );
    }
    const cpStats = getReplayCheckpointCacheStats();
    assert.ok(cpStats.count <= cpStats.max);

    // 3. optionalDeck payload caps in rpcDeckSave
    const hugeDeckEnv = JSON.parse(
      rpcDeckSave(
        createMockContext({ userId: "p0" }),
        logger,
        h.nk,
        JSON.stringify({
          packId: "demo-elements",
          formatId: "demo-1v1",
          deck: {
            sections: {
              main: Array.from({ length: 600 }, () => "E-001"),
            },
          },
        }),
      ) as string,
    ) as { ok: boolean; error?: string };
    assert.equal(hugeDeckEnv.ok, false);
    assert.equal(hugeDeckEnv.error, "INVALID_DECK");

    // 4. rpcHealth additive Wave 9 diagnostics
    const healthEnv = JSON.parse(
      rpcHealth(createMockContext(), logger, h.nk, "") as string,
    ) as {
      ok: boolean;
      value?: {
        sdkApiVersion?: string;
        skippedPackCount?: number;
        caches?: {
          packCacheCount?: number;
          packCacheMax?: number;
          checkpointCacheCount?: number;
          checkpointCacheMax?: number;
        };
      };
    };
    assert.equal(healthEnv.ok, true);
    assert.ok(typeof healthEnv.value?.sdkApiVersion === "string");
    assert.equal(healthEnv.value?.skippedPackCount, 0);
    assert.ok(typeof healthEnv.value?.caches?.packCacheCount === "number");
    assert.ok(typeof healthEnv.value?.caches?.packCacheMax === "number");
    assert.ok(
      typeof healthEnv.value?.caches?.checkpointCacheCount === "number",
    );
    assert.ok(typeof healthEnv.value?.caches?.checkpointCacheMax === "number");

    // 5. matchmakerMatched catches errors and writes structured error log
    const mmLogger = createMockLogger();
    assert.throws(() =>
      matchmakerMatched(createMockContext(), mmLogger, h.nk, [
        { presence: createMockPresence("only-1"), properties: {} },
      ]),
    );
    assert.equal(
      mmLogger.entries.some(
        (e) => e.level === "error" && e.args[0] === "matchmaker_matched_failed",
      ),
      true,
    );
  });

  it("throttles cold-resync OP_SYNC floods, extends closing for series retries, deduplicates duplicate-seat clocks/projections, prunes & filters replays, and wires 2v2 teams redaction", () => {
    resetMatchRuntimeMetricsForTests();
    const h = createMockNakama();
    const logger = createMockLogger();
    const d = createMockDispatcher();
    const pack = loadPack(h.nk, "demo-elements");
    const ember = pack.manifest.presets[0]!.deck;
    const tide = pack.manifest.presets[1]!.deck;

    // 1. Cold-resync OP_SYNC rate limit on uncached session + syncRateLimited metric + duplicate-seat memoization & clock dedup
    let fakeNow = 9_000_000;
    const origNow = Date.now;
    Date.now = () => fakeNow;
    let seat0ProjectCalls = 0;
    const origProj = pack.module.projectForSeat.bind(pack.module);
    pack.module.projectForSeat = (state, viewer, catalog) => {
      if (viewer.kind === "seat" && viewer.seatIndex === 0) {
        seat0ProjectCalls++;
      }
      return origProj(state, viewer, catalog);
    };

    const mCtx = createMockContext({ matchId: "w10-sync-dup.test" });
    const mInit = matchInit(mCtx, logger, h.nk, {
      packId: "demo-elements",
      formatId: "demo-1v1",
      roomCode: "W10SYN",
      roomMode: "multiplayer",
      hostUserId: "p0",
      randomSeed: "w10-sync-seed",
      seats: [
        {
          seatIndex: 0,
          userId: "p0",
          displayName: "P0",
          isBot: false,
          deck: ember,
        },
        {
          seatIndex: 1,
          userId: "p1",
          displayName: "P1",
          isBot: false,
          deck: tide,
        },
      ],
    });
    const args = [mCtx, logger, h.nk, d] as const;
    try {
      const p0a = createMockPresence("p0", { sessionId: "w10-s0a" });
      const p0b = createMockPresence("p0", { sessionId: "w10-s0b" });
      const p1 = createMockPresence("p1", { sessionId: "w10-s1" });
      matchJoin(...args, 1, mInit.state, [p0a, p1]);

      // Duplicate session p0b joins without cacheTopology -> gets 1 OP_CLOCKS (not 2)
      d.clear();
      matchJoin(...args, 2, mInit.state, [p0b]);
      const p0bClocks = d
        .byOpCode(OP_CLOCKS)
        .filter(
          (m) =>
            m.targetSessionIds === null ||
            m.targetSessionIds.includes("w10-s0b"),
        );
      assert.equal(p0bClocks.length, 1);

      // broadcastProjections via OP_INTENT memoizes seat-0 projection across p0a & p0b (1 call, 2 broadcasts)
      seat0ProjectCalls = 0;
      d.clear();
      matchLoop(...args, 3, mInit.state, [
        createMatchMessage(p0a, OP_INTENT, {
          protocolVersion: PLATFORM_PROTOCOL_VERSION,
          matchId: "w10-sync-dup.test",
          requestId: "w10-end-turn",
          expectedRevision: 0,
          intent: { kind: "end_turn" },
        }),
      ]);
      assert.equal(seat0ProjectCalls, 1);
      const seat0Projs = d
        .byOpCode(OP_PROJECTION)
        .filter(
          (m) =>
            m.targetSessionIds?.includes("w10-s0a") ||
            m.targetSessionIds?.includes("w10-s0b"),
        );
      assert.equal(seat0Projs.length, 2);

      // Non-cached p0b flooding OP_SYNC { omitTopology: false } is capped at MAX_SYNC_PER_SEC
      d.clear();
      logger.entries.length = 0;
      const flood = Array.from({ length: MAX_SYNC_PER_SEC + 8 }, () =>
        createMatchMessage(p0b, OP_SYNC, {
          protocolVersion: PLATFORM_PROTOCOL_VERSION,
          matchId: "w10-sync-dup.test",
          omitTopology: false,
        }),
      );
      matchLoop(...args, 4, mInit.state, flood);
      assert.equal(d.byOpCode(OP_PROJECTION).length, MAX_SYNC_PER_SEC);
      assert.equal(
        logger.entries.filter(
          (e) => e.level === "warn" && e.args[0] === "sync_rate_limited",
        ).length,
        1,
      );
      assert.equal(getMatchRuntimeMetrics().syncRateLimited, 8);
    } finally {
      pack.module.projectForSeat = origProj;
      Date.now = origNow;
      matchTerminate(...args, 5, mInit.state, 0);
    }

    // 2. Empty closing series match holds past DEFAULT_CLOSING_EMPTY_TICKS until 10th retry succeeds
    const ser = createTeamSeries(h.nk, "sa0", {
      packId: "demo-elements",
      formatId: "demo-3on3",
      boardCount: 2,
    });
    joinTeamSeries(h.nk, "sb0", {
      seriesCode: ser.seriesCode,
      team: "B",
      boardIndex: 0,
    });
    joinTeamSeries(h.nk, "sa1", {
      seriesCode: ser.seriesCode,
      team: "A",
      boardIndex: 1,
    });
    const serRun = joinTeamSeries(h.nk, "sb1", {
      seriesCode: ser.seriesCode,
      team: "B",
      boardIndex: 1,
    });
    const serMatchId = serRun.boards[0]!.matchId!;
    const sCtx = createMockContext({ matchId: serMatchId });
    const sInit = matchInit(sCtx, logger, h.nk, {
      packId: "demo-elements",
      formatId: "demo-3on3",
      roomCode: "W10SER",
      roomMode: "multiplayer",
      hostUserId: "sa0",
      randomSeed: "w10-ser-seed",
      seriesCode: ser.seriesCode,
      boardIndex: 0,
      seats: [
        {
          seatIndex: 0,
          userId: "sa0",
          displayName: "SA0",
          isBot: false,
          deck: ember,
        },
        {
          seatIndex: 1,
          userId: "sb0",
          displayName: "SB0",
          isBot: false,
          deck: tide,
        },
      ],
    });
    const sa0 = createMockPresence("sa0", { sessionId: "w10-sa0" });
    const sb0 = createMockPresence("sb0", { sessionId: "w10-sb0" });
    matchJoin(sCtx, logger, h.nk, d, 1, sInit.state, [sa0, sb0]);

    const origRead = h.nk.storageRead;
    let seriesFailuresLeft = MAX_SERIES_REPORT_RETRIES - 1; // 9 failures, 10th succeeds
    h.nk.storageRead = (keys) => {
      if (
        keys.some((k) => k.collection === "tcg_team_series") &&
        seriesFailuresLeft > 0
      ) {
        seriesFailuresLeft--;
        throw new Error("series db busy");
      }
      return origRead(keys);
    };
    matchLoop(sCtx, logger, h.nk, d, 2, sInit.state, [
      createMatchMessage(sb0, OP_INTENT, {
        protocolVersion: PLATFORM_PROTOCOL_VERSION,
        matchId: serMatchId,
        requestId: "w10-ser-concede",
        expectedRevision: 0,
        concede: true,
      }),
    ]);
    matchLeave(sCtx, logger, h.nk, d, 3, sInit.state, [sa0, sb0]);
    // Run DEFAULT_CLOSING_EMPTY_TICKS + 150 ticks -> holds open while retries continue & succeeds on 10th attempt
    let loopRes: ReturnType<typeof matchLoop> = { state: sInit.state };
    for (let t = 4; t <= DEFAULT_CLOSING_EMPTY_TICKS + 150; t++) {
      loopRes = matchLoop(sCtx, logger, h.nk, d, t, sInit.state, []);
      if (loopRes === null) break;
    }
    h.nk.storageRead = origRead;
    assert.equal(getTeamSeries(h.nk, ser.seriesCode).scoreA, 1);
    if (loopRes !== null) {
      matchTerminate(sCtx, logger, h.nk, d, 999, sInit.state, 0);
    }

    // 3. Per-user replay pruning (MAX_USER_REPLAYS_RETAINED), rpcReplayDelete, filtered listUserReplaysPage, byte cap & 2v2 teams redaction
    const fmt1 = getFormatOrThrow(pack, "demo-1v1");
    for (let i = 0; i < MAX_USER_REPLAYS_RETAINED + 3; i++) {
      saveMatchReplay(
        h.nk,
        {
          schema: "tcg-replay-1",
          replayId: `prune-${String(i).padStart(3, "0")}`,
          packId: i % 2 === 0 ? "demo-elements" : "other-pack",
          packVersion: "1.0.0",
          formatId: fmt1.format.formatId,
          recordedAtMs: 100_000 + i,
          seed: {
            matchId: `m-${i}`,
            packId: i % 2 === 0 ? "demo-elements" : "other-pack",
            packVersion: "1.0.0",
            formatId: fmt1.format.formatId,
            randomSeed: "s",
            seats: [
              {
                seatIndex: 0,
                playerId: "u-prune",
                displayName: "U",
                deck: ember,
              },
              { seatIndex: 1, playerId: "p-opp", displayName: "O", deck: tide },
            ],
          },
          actions: [],
          gameOver: { reason: "ko", winningSeats: [0], losingSeats: [1] },
        },
        ["u-prune", "p-opp"],
        { requireTerminal: true },
      );
    }
    const allPruned = listUserReplays(h.nk, "u-prune", { limit: 100 });
    assert.equal(allPruned.length, MAX_USER_REPLAYS_RETAINED);
    assert.equal(getMatchReplay(h.nk, "u-prune", "prune-000"), null);

    // Filtered rpcReplayList (packId)
    const filteredList = JSON.parse(
      rpcReplayList(
        createMockContext({ userId: "u-prune" }),
        logger,
        h.nk,
        JSON.stringify({ packId: "demo-elements", limit: 20 }),
      ) as string,
    ) as { ok: boolean; value?: { replays: Array<{ packId: string }> } };
    assert.equal(filteredList.ok, true);
    assert.equal(filteredList.value?.replays.length, 20);
    assert.equal(
      filteredList.value?.replays.every((r) => r.packId === "demo-elements"),
      true,
    );

    // rpcReplayDelete removes replay for caller
    const delNonMember = JSON.parse(
      rpcReplayDelete(
        createMockContext({ userId: "intruder" }),
        logger,
        h.nk,
        JSON.stringify({ replayId: "prune-102" }),
      ) as string,
    ) as { ok: boolean; value?: { deleted: boolean } };
    assert.equal(delNonMember.value?.deleted, false);
    const delOk = JSON.parse(
      rpcReplayDelete(
        createMockContext({ userId: "u-prune" }),
        logger,
        h.nk,
        JSON.stringify({ replayId: "prune-102" }),
      ) as string,
    ) as { ok: boolean; value?: { deleted: boolean } };
    assert.equal(delOk.value?.deleted, true);
    assert.equal(getMatchReplay(h.nk, "u-prune", "prune-102"), null);
    assert.equal(
      deleteMatchReplay(h.nk, "u-prune", "prune-102").deleted,
      false,
    );

    // Byte-capped buildMatchReplayFrames & 2v2 format.teams fallback
    const fmt2v2 = getFormatOrThrow(pack, "demo-2v2");
    const seed2v2 = {
      matchId: "rep-2v2-teams",
      packId: pack.manifest.packId,
      packVersion: pack.manifest.packVersion,
      formatId: fmt2v2.format.formatId,
      randomSeed: "teams-seed",
      // Omit teamId on SeatSeed intentionally to exercise format.teams fallback
      seats: [
        { seatIndex: 0, playerId: "t0", displayName: "T0", deck: ember },
        { seatIndex: 1, playerId: "t1", displayName: "T1", deck: tide },
        { seatIndex: 2, playerId: "t2", displayName: "T2", deck: ember },
        { seatIndex: 3, playerId: "t3", displayName: "T3", deck: tide },
      ],
    };
    const auth2v2 = AuthorityOwner.create({
      module: pack.module,
      seed: seed2v2,
      format: fmt2v2.format,
      catalog: fmt2v2.effectiveCatalog,
      catalogAlreadyOverridden: true,
      membership: [0, 1, 2, 3].map((i) => ({ userId: `t${i}`, seatIndex: i })),
    });
    assert.equal(auth2v2.ok, true);
    if (auth2v2.ok) {
      const cOut = auth2v2.value.dispatch("t0", {
        protocolVersion: PLATFORM_PROTOCOL_VERSION,
        matchId: "rep-2v2-teams",
        requestId: "t2v2-concede",
        expectedRevision: 0,
        concede: true,
      });
      assert.equal(cOut.receipt.result, "accepted");
      const go2v2 = auth2v2.value.getGameOver();
      assert.ok(go2v2);
      saveMatchReplay(
        h.nk,
        {
          schema: "tcg-replay-1",
          replayId: "rep-2v2-teams",
          packId: pack.manifest.packId,
          packVersion: pack.manifest.packVersion,
          formatId: fmt2v2.format.formatId,
          recordedAtMs: 200_000,
          seed: seed2v2,
          actions: auth2v2.value.getActionLog(),
          gameOver: go2v2,
        },
        ["t0", "t1", "t2", "t3"],
        { requireTerminal: true },
      );

      // Seat 0 sees teammate seat 1's deck via format.teams ("alpha": [0, 1]), while opponent seats 2 & 3 remain redacted
      const t0View = getRedactedMatchReplay(h.nk, "t0", "rep-2v2-teams");
      assert.ok(t0View);
      assert.deepEqual(t0View.seed.seats[0]?.deck, ember);
      assert.deepEqual(t0View.seed.seats[1]?.deck, tide);
      assert.deepEqual(t0View.seed.seats[2]?.deck, { sections: {} });
      assert.deepEqual(t0View.seed.seats[3]?.deck, { sections: {} });

      // Byte ceiling truncates cleanly at frame 1 with nextStartStep = 1
      const cappedFrames = buildMatchReplayFrames(
        h.nk,
        "t0",
        "rep-2v2-teams",
        { kind: "seat", seatIndex: 0 },
        { startStep: 0, maxFrames: 50, maxResponseBytes: 1024 },
      );
      assert.equal(cappedFrames.truncated, true);
      assert.equal(cappedFrames.frames.length, 1);
      assert.equal(cappedFrames.nextStartStep, 1);
    }

    // 4. rpcListPacks error log includes rpcName; rpcHealth exposes packCacheEvictions & metrics
    const errLogger = createMockLogger();
    const origIdxRead = h.nk.fileRead;
    h.nk.fileRead = () => {
      throw new Error("boom disk read");
    };
    const badListRes = JSON.parse(
      rpcListPacks(createMockContext(), errLogger, h.nk, "") as string,
    ) as { ok: boolean; error?: string };
    h.nk.fileRead = origIdxRead;
    assert.equal(badListRes.ok, false);
    assert.equal(
      errLogger.entries.some(
        (e) =>
          e.level === "error" &&
          String(e.args[0]).includes('"rpcName":"tcg_list_packs"'),
      ),
      true,
    );

    const hRes = JSON.parse(
      rpcHealth(createMockContext(), logger, h.nk, "") as string,
    ) as {
      ok: boolean;
      value?: {
        caches?: { packCacheEvictions?: number };
        metrics?: {
          activeMatches?: number;
          syncRateLimited?: number;
          casRetries?: number;
        };
      };
    };
    assert.equal(hRes.ok, true);
    assert.equal(typeof hRes.value?.caches?.packCacheEvictions, "number");
    assert.equal(typeof hRes.value?.metrics?.syncRateLimited, "number");
    assert.equal(typeof hRes.value?.metrics?.casRetries, "number");
  });

  it("sweeps checkpointCache on replay delete/prune, handles batch delete, recovers series via rpcSeriesRecover, and applies waiting_timeout_forfeit guards", () => {
    clearPackCacheForTests();
    clearReplayCheckpointCacheForTests();
    resetMatchRuntimeMetricsForTests();
    const h = createMockNakama();
    const logger = createMockLogger();

    // 1. checkpointCache sweep on single & batch rpcReplayDelete + pruneUserReplays + >25 guard
    for (let i = 0; i < 3; i++) {
      const rec = buildRealDemoReplay(h, {
        replayId: `r-del-${i}`,
        recordedAtMs: 500_000 + i,
        matchId: `m-del-${i}`,
      });
      saveMatchReplay(h.nk, rec, ["u-del"]);
    }
    buildMatchReplayFrames(
      h.nk,
      "u-del",
      "r-del-0",
      { kind: "seat", seatIndex: 0 },
      { startStep: 1, maxFrames: 1 },
    );
    buildMatchReplayFrames(
      h.nk,
      "u-del",
      "r-del-1",
      { kind: "seat", seatIndex: 0 },
      { startStep: 1, maxFrames: 1 },
    );
    assert.equal(getReplayCheckpointCacheStats().count, 2);

    const singleDel = JSON.parse(
      rpcReplayDelete(
        createMockContext({ userId: "u-del" }),
        logger,
        h.nk,
        JSON.stringify({ replayId: "r-del-0" }),
      ) as string,
    ) as { ok: boolean; value?: { deleted?: boolean } };
    assert.equal(singleDel.ok, true);
    assert.equal(singleDel.value?.deleted, true);
    assert.equal(getReplayCheckpointCacheStats().count, 1);

    const batchDel = JSON.parse(
      rpcReplayDelete(
        createMockContext({ userId: "u-del" }),
        logger,
        h.nk,
        JSON.stringify({ replayIds: ["r-del-1", "r-del-2", "missing-id"] }),
      ) as string,
    ) as {
      ok: boolean;
      value?: { deletedIds?: string[]; missingIds?: string[] };
    };
    assert.equal(batchDel.ok, true);
    assert.deepEqual(batchDel.value?.deletedIds, ["r-del-1", "r-del-2"]);
    assert.deepEqual(batchDel.value?.missingIds, ["missing-id"]);
    assert.equal(getReplayCheckpointCacheStats().count, 0);

    const overBatch = JSON.parse(
      rpcReplayDelete(
        createMockContext({ userId: "u-del" }),
        logger,
        h.nk,
        JSON.stringify({
          replayIds: Array.from({ length: 26 }, (_, i) => `over-${i}`),
        }),
      ) as string,
    ) as { ok: boolean; error?: string };
    assert.equal(overBatch.ok, false);
    assert.equal(overBatch.error, "INVALID_REPLAY_IDS");

    // Retention pruning sweeps checkpointCache for pruned replay
    const oldestRec = buildRealDemoReplay(h, {
      replayId: "prune-oldest",
      recordedAtMs: 1_000,
      matchId: "m-prune-old",
    });
    saveMatchReplay(h.nk, oldestRec, ["u-prune-cp"]);
    buildMatchReplayFrames(
      h.nk,
      "u-prune-cp",
      "prune-oldest",
      { kind: "seat", seatIndex: 0 },
      { startStep: 1, maxFrames: 1 },
    );
    assert.equal(getReplayCheckpointCacheStats().count, 1);
    for (let i = 0; i < MAX_USER_REPLAYS_RETAINED; i++) {
      saveMatchReplay(
        h.nk,
        {
          ...oldestRec,
          replayId: `prune-new-${i}`,
          recordedAtMs: 2_000 + i,
          actions: [],
        },
        ["u-prune-cp"],
      );
    }
    assert.equal(getReplayCheckpointCacheStats().count, 0);

    // 2. Team series waiting_timeout_forfeit + rpcSeriesRecover
    const origNow = Date.now;
    let fakeNow = 30_000_000;
    Date.now = () => fakeNow;
    try {
      const sCreate = JSON.parse(
        rpcSeriesCreate(
          createMockContext({ userId: "ts-a0" }),
          logger,
          h.nk,
          JSON.stringify({
            packId: "demo-elements",
            formatId: "demo-3on3",
            boardCount: 2,
          }),
        ) as string,
      ) as { ok: boolean; value: { seriesCode: string } };
      const sc = sCreate.value.seriesCode;
      for (const [uid, team, boardIndex] of [
        ["ts-b0", "B", 0],
        ["ts-a1", "A", 1],
        ["ts-b1", "B", 1],
      ] as const) {
        rpcSeriesJoin(
          createMockContext({ userId: uid }),
          logger,
          h.nk,
          JSON.stringify({ seriesCode: sc, team, boardIndex }),
        );
      }

      const launchedBoards = h.createdMatches.slice(-2);
      const b0 = launchedBoards[0]!;
      const b1 = launchedBoards[1]!;

      const b0Ctx = createMockContext({ matchId: b0.matchId });
      const b0Disp = createMockDispatcher();
      const b0Init = matchInit(b0Ctx, logger, h.nk, {
        ...b0.params,
        waitingTimeoutMs: 5_000,
      });
      const b0Args = [b0Ctx, logger, h.nk, b0Disp, 1, b0Init.state] as const;
      const pA0 = createMockPresence("ts-a0", { sessionId: "s-ts-a0" });
      matchJoinAttempt(...b0Args, pA0, {});
      matchJoin(...b0Args, [pA0]);

      const b1Ctx = createMockContext({ matchId: b1.matchId });
      const b1Disp = createMockDispatcher();
      const b1Init = matchInit(b1Ctx, logger, h.nk, {
        ...b1.params,
        waitingTimeoutMs: 5_000,
      });
      const b1Args = [b1Ctx, logger, h.nk, b1Disp, 1, b1Init.state] as const;

      fakeNow += 6_000;
      matchLoop(...b0Args, []);
      matchLoop(...b1Args, []);

      const stAfter = JSON.parse(
        rpcSeriesStatus(
          createMockContext({ userId: "ts-b1" }),
          logger,
          h.nk,
          JSON.stringify({ seriesCode: sc }),
        ) as string,
      ) as {
        ok: boolean;
        value: {
          status: string;
          scoreA: number;
          scoreB: number;
          winnerTeam: string | null;
          boards: Array<{ winnerTeam: string | null }>;
        };
      };
      assert.equal(stAfter.ok, true);
      assert.equal(stAfter.value.boards[0]?.winnerTeam, "A");
      assert.equal(stAfter.value.boards[1]?.winnerTeam, "draw");
      assert.equal(stAfter.value.scoreA, 1);
      assert.equal(stAfter.value.status, "finished");
      assert.equal(stAfter.value.winnerTeam, "A");

      matchTerminate(...b0Args, 0);
      matchTerminate(...b1Args, 0);

      // rpcSeriesRecover relaunches vanished board cleanly
      const s2 = JSON.parse(
        rpcSeriesCreate(
          createMockContext({ userId: "r2-a0" }),
          logger,
          h.nk,
          JSON.stringify({
            packId: "demo-elements",
            formatId: "demo-3on3",
            boardCount: 2,
          }),
        ) as string,
      ) as { ok: boolean; value: { seriesCode: string } };
      const sc2 = s2.value.seriesCode;
      for (const [uid, team, boardIndex] of [
        ["r2-b0", "B", 0],
        ["r2-a1", "A", 1],
        ["r2-b1", "B", 1],
      ] as const) {
        rpcSeriesJoin(
          createMockContext({ userId: uid }),
          logger,
          h.nk,
          JSON.stringify({ seriesCode: sc2, team, boardIndex }),
        );
      }
      const s2Boards = h.createdMatches.slice(-2);
      h.setMatchSignal(s2Boards[0]!.matchId, () =>
        JSON.stringify({ revision: 1, gameOver: null }),
      );
      h.setMatchSignal(s2Boards[1]!.matchId, () => {
        throw new Error("Match not found");
      });
      const recRes = JSON.parse(
        rpcSeriesRecover(
          createMockContext({ userId: "r2-b1" }),
          logger,
          h.nk,
          JSON.stringify({ seriesCode: sc2 }),
        ) as string,
      ) as {
        ok: boolean;
        value: { boards: Array<{ matchId: string | null }> };
      };
      assert.equal(recRes.ok, true);
      assert.equal(recRes.value.boards[0]?.matchId, s2Boards[0]!.matchId);
      assert.notEqual(recRes.value.boards[1]?.matchId, s2Boards[1]!.matchId);

      // 3. roomMode: "bot" with 0 humans closes cleanly without bot forfeit win
      const pack = loadPack(h.nk, "demo-elements");
      const ember = pack.manifest.presets[0]!.deck;
      const tide = pack.manifest.presets[1]!.deck;
      const forfeitsBeforeBot = getMatchRuntimeMetrics().waitingTimeoutForfeits;
      const botId = "bot-unjoined.test";
      const botCtx = createMockContext({ matchId: botId });
      const botDisp = createMockDispatcher();
      const botInit = matchInit(botCtx, logger, h.nk, {
        packId: "demo-elements",
        formatId: "demo-1v1",
        roomCode: "BOT0",
        roomMode: "bot",
        hostUserId: "bot-human",
        randomSeed: "bot-unjoined-seed",
        waitingTimeoutMs: 5_000,
        seats: [
          {
            seatIndex: 0,
            userId: "bot-human",
            displayName: "Human",
            isBot: false,
            deck: ember,
          },
          {
            seatIndex: 1,
            userId: "bot-seat-1",
            displayName: "Bot",
            isBot: true,
            deck: tide,
          },
        ],
      });
      fakeNow += 6_000;
      const botEnded = matchLoop(
        botCtx,
        logger,
        h.nk,
        botDisp,
        2,
        botInit.state,
        [],
      );
      assert.equal(botEnded, null);
      assert.equal(
        getMatchRuntimeMetrics().waitingTimeoutForfeits,
        forfeitsBeforeBot,
      );
      assert.equal(listUserReplays(h.nk, "bot-human").length, 0);

      // 4. 2v2 partial teams: Seat 0 + Seat 2 -> draw forfeit; Seat 0 + Seat 1 -> Team A ("alpha") win
      const m2v2DrawId = "m-2v2-draw.test";
      const m2v2DrawCtx = createMockContext({ matchId: m2v2DrawId });
      const m2v2DrawDisp = createMockDispatcher();
      const m2v2DrawInit = matchInit(m2v2DrawCtx, logger, h.nk, {
        packId: "demo-elements",
        formatId: "demo-2v2",
        roomCode: "T2D",
        roomMode: "multiplayer",
        hostUserId: "u2v2-0",
        randomSeed: "2v2-draw-seed",
        waitingTimeoutMs: 5_000,
        seats: [0, 1, 2, 3].map((i) => ({
          seatIndex: i,
          userId: `u2v2-${i}`,
          displayName: `P${i}`,
          isBot: false,
          deck: i % 2 === 0 ? ember : tide,
        })),
      });
      const u2p0 = createMockPresence("u2v2-0", { sessionId: "s-2d-0" });
      const u2p2 = createMockPresence("u2v2-2", { sessionId: "s-2d-2" });
      matchJoin(
        m2v2DrawCtx,
        logger,
        h.nk,
        m2v2DrawDisp,
        1,
        m2v2DrawInit.state,
        [u2p0, u2p2],
      );
      fakeNow += 6_000;
      matchLoop(
        m2v2DrawCtx,
        logger,
        h.nk,
        m2v2DrawDisp,
        2,
        m2v2DrawInit.state,
        [],
      );
      const drawSig = JSON.parse(
        matchSignal(
          m2v2DrawCtx,
          logger,
          h.nk,
          m2v2DrawDisp,
          3,
          m2v2DrawInit.state,
          "",
        )!.data!,
      ) as {
        gameOver: { reason: string; winningSeats: number[] } | null;
      };
      assert.equal(drawSig.gameOver?.reason, "waiting_timeout_forfeit");
      assert.deepEqual(drawSig.gameOver?.winningSeats, []);
      matchTerminate(
        m2v2DrawCtx,
        logger,
        h.nk,
        m2v2DrawDisp,
        4,
        m2v2DrawInit.state,
        0,
      );

      const m2v2WinId = "m-2v2-win.test";
      const m2v2WinCtx = createMockContext({ matchId: m2v2WinId });
      const m2v2WinDisp = createMockDispatcher();
      const m2v2WinInit = matchInit(m2v2WinCtx, logger, h.nk, {
        packId: "demo-elements",
        formatId: "demo-2v2",
        roomCode: "T2W",
        roomMode: "multiplayer",
        hostUserId: "u2w-0",
        randomSeed: "2v2-win-seed",
        waitingTimeoutMs: 5_000,
        seats: [0, 1, 2, 3].map((i) => ({
          seatIndex: i,
          userId: `u2w-${i}`,
          displayName: `P${i}`,
          isBot: false,
          deck: i % 2 === 0 ? ember : tide,
        })),
      });
      const w2p0 = createMockPresence("u2w-0", { sessionId: "s-2w-0" });
      const w2p1 = createMockPresence("u2w-1", { sessionId: "s-2w-1" });
      matchJoin(m2v2WinCtx, logger, h.nk, m2v2WinDisp, 1, m2v2WinInit.state, [
        w2p0,
        w2p1,
      ]);
      fakeNow += 6_000;
      matchLoop(
        m2v2WinCtx,
        logger,
        h.nk,
        m2v2WinDisp,
        2,
        m2v2WinInit.state,
        [],
      );
      const winSig = JSON.parse(
        matchSignal(
          m2v2WinCtx,
          logger,
          h.nk,
          m2v2WinDisp,
          3,
          m2v2WinInit.state,
          "",
        )!.data!,
      ) as {
        gameOver: {
          reason: string;
          winningSeats: number[];
          winningTeamId?: string;
        } | null;
      };
      assert.equal(winSig.gameOver?.reason, "waiting_timeout_forfeit");
      assert.deepEqual(winSig.gameOver?.winningSeats, [0, 1]);
      assert.equal(winSig.gameOver?.winningTeamId, "alpha");
      matchTerminate(
        m2v2WinCtx,
        logger,
        h.nk,
        m2v2WinDisp,
        4,
        m2v2WinInit.state,
        0,
      );

      // 5. 4P FFA with 1 connected human awards winningSeats: [0]
      const ffaId = "m-ffa-forfeit.test";
      const ffaCtx = createMockContext({ matchId: ffaId });
      const ffaDisp = createMockDispatcher();
      const ffaInit = matchInit(ffaCtx, logger, h.nk, {
        packId: "demo-elements",
        formatId: "demo-ffa",
        roomCode: "FFAW",
        roomMode: "multiplayer",
        hostUserId: "ffa-0",
        randomSeed: "ffa-forfeit-seed",
        waitingTimeoutMs: 5_000,
        seats: [0, 1, 2, 3].map((i) => ({
          seatIndex: i,
          userId: `ffa-${i}`,
          displayName: `F${i}`,
          isBot: false,
          deck: i % 2 === 0 ? ember : tide,
        })),
      });
      const fp0 = createMockPresence("ffa-0", { sessionId: "s-ffa-0" });
      matchJoin(ffaCtx, logger, h.nk, ffaDisp, 1, ffaInit.state, [fp0]);
      fakeNow += 6_000;
      matchLoop(ffaCtx, logger, h.nk, ffaDisp, 2, ffaInit.state, []);
      const ffaSig = JSON.parse(
        matchSignal(ffaCtx, logger, h.nk, ffaDisp, 3, ffaInit.state, "")!.data!,
      ) as {
        gameOver: {
          reason: string;
          winningSeats: number[];
          losingSeats: number[];
        } | null;
      };
      assert.equal(ffaSig.gameOver?.reason, "waiting_timeout_forfeit");
      assert.deepEqual(ffaSig.gameOver?.winningSeats, [0]);
      assert.deepEqual(ffaSig.gameOver?.losingSeats, [1, 2, 3]);
      matchTerminate(ffaCtx, logger, h.nk, ffaDisp, 4, ffaInit.state, 0);

      // 6. Expanded rpcHealth.metrics verification
      const healthRes = JSON.parse(
        rpcHealth(createMockContext(), logger, h.nk, "") as string,
      ) as {
        ok: boolean;
        value?: {
          metrics?: {
            matchesInitialized?: number;
            matchesCompleted?: number;
            matchLoopMaxMs?: number;
            waitingTimeoutForfeits?: number;
            replaySaveFailures?: number;
            seriesReportFailures?: number;
            staleLaunchRecoveries?: number;
            seriesRestartRecoveries?: number;
            packCacheHits?: number;
            packCacheMisses?: number;
            packs?: Record<string, { loaded: boolean; loadCount: number }>;
          };
        };
      };
      assert.equal(healthRes.ok, true);
      assert.ok((healthRes.value?.metrics?.matchesInitialized ?? 0) >= 6);
      assert.ok((healthRes.value?.metrics?.matchesCompleted ?? 0) >= 5);
      assert.ok((healthRes.value?.metrics?.waitingTimeoutForfeits ?? 0) >= 5);
      assert.equal(typeof healthRes.value?.metrics?.matchLoopMaxMs, "number");
      assert.equal(
        typeof healthRes.value?.metrics?.replaySaveFailures,
        "number",
      );
      assert.equal(
        typeof healthRes.value?.metrics?.seriesReportFailures,
        "number",
      );
      assert.ok((healthRes.value?.metrics?.seriesRestartRecoveries ?? 0) >= 1);
      assert.ok((healthRes.value?.metrics?.packCacheMisses ?? 0) >= 1);
      assert.equal(
        healthRes.value?.metrics?.packs?.["demo-elements"]?.loaded,
        true,
      );
    } finally {
      Date.now = origNow;
    }
  });

  it("filters replays by outcome/date with legacy & hotseat guards, exports Prometheus tcg_metrics, prunes stale rooms, and enforces RPC authz/cursor guards", () => {
    clearPackCacheForTests();
    clearReplayCheckpointCacheForTests();
    const h = createMockNakama();
    const logger = createMockLogger();

    const callRpc = <T>(
      fn: nkruntime.RpcFunction,
      userId: string,
      payload: unknown,
    ) =>
      JSON.parse(
        fn(
          createMockContext({ userId }),
          logger,
          h.nk,
          JSON.stringify(payload),
        ) as string,
      ) as { ok: boolean; value?: T; error?: string };

    // 1. Replay outcome + sinceMs/untilMs filtering across 1v1, simultaneous win, bot loss, draw, hotseat, non-terminal, and legacy summaries
    const rawBase = buildRealDemoReplay(h, {
      replayId: "rep-out-win",
      recordedAtMs: 10_000,
      matchId: "m-out-win",
    });
    const base = {
      ...rawBase,
      seed: {
        ...rawBase.seed,
        seats: [
          { ...rawBase.seed.seats[0]!, seatIndex: 0, playerId: "u-out" },
          { ...rawBase.seed.seats[1]!, seatIndex: 1, playerId: "u-opp" },
        ],
      },
    };
    saveMatchReplay(
      h.nk,
      {
        ...base,
        replayId: "rep-out-win",
        recordedAtMs: 10_000,
        gameOver: { reason: "ko", winningSeats: [0], losingSeats: [1] },
      },
      ["u-out", "u-opp"],
    );
    saveMatchReplay(
      h.nk,
      {
        ...base,
        replayId: "rep-out-botloss",
        recordedAtMs: 20_000,
        seed: {
          ...base.seed,
          seats: [
            { ...base.seed.seats[0]!, seatIndex: 0, playerId: "u-out" },
            { ...base.seed.seats[1]!, seatIndex: 1, playerId: "bot-seat-1" },
          ],
        },
        gameOver: { reason: "ko", winningSeats: [1], losingSeats: [0] },
      },
      ["u-out", "bot-seat-1"],
    );
    saveMatchReplay(
      h.nk,
      {
        ...base,
        replayId: "rep-out-draw",
        recordedAtMs: 30_000,
        gameOver: { reason: "draw", winningSeats: [], losingSeats: [0, 1] },
      },
      ["u-out", "u-opp"],
    );
    saveMatchReplay(
      h.nk,
      {
        ...base,
        replayId: "rep-out-both",
        recordedAtMs: 40_000,
        gameOver: { reason: "tie", winningSeats: [0, 1], losingSeats: [] },
      },
      ["u-out", "u-opp"],
    );
    saveMatchReplay(
      h.nk,
      {
        ...base,
        replayId: "rep-out-hotseat",
        recordedAtMs: 50_000,
        seed: {
          ...base.seed,
          seats: [
            {
              ...base.seed.seats[0]!,
              seatIndex: 0,
              playerId: "hotseat-seat-0",
            },
            {
              ...base.seed.seats[1]!,
              seatIndex: 1,
              playerId: "hotseat-seat-1",
            },
          ],
        },
        gameOver: { reason: "ko", winningSeats: [0], losingSeats: [1] },
      },
      ["u-out"],
    );
    saveMatchReplay(
      h.nk,
      {
        ...base,
        replayId: "rep-out-nonterm",
        recordedAtMs: 60_000,
        gameOver: null,
      },
      ["u-out", "u-opp"],
    );
    // Legacy summary missing winningUsers & isDraw -> falls back to REPLAY_COLLECTION when outcome filter requested
    saveMatchReplay(
      h.nk,
      {
        ...base,
        replayId: "rep-out-legacy",
        recordedAtMs: 70_000,
        gameOver: { reason: "ko", winningSeats: [0], losingSeats: [1] },
      },
      ["u-out", "u-opp"],
    );
    for (const [k, row] of h.storage.entries()) {
      if (k.includes("rep-out-legacy") && k.includes("::tcg_user_replays::")) {
        const val = row.value as Record<string, unknown>;
        delete val.winningUsers;
        delete val.isDraw;
      }
    }

    const wins = callRpc<{ replays: Array<{ replayId: string }> }>(
      rpcReplayList,
      "u-out",
      { outcome: "win" },
    );
    assert.deepEqual(
      wins.value?.replays.map((r) => r.replayId),
      ["rep-out-legacy", "rep-out-both", "rep-out-win"],
    );
    const losses = callRpc<{ replays: Array<{ replayId: string }> }>(
      rpcReplayList,
      "u-out",
      { outcome: "loss" },
    );
    assert.deepEqual(
      losses.value?.replays.map((r) => r.replayId),
      ["rep-out-botloss"],
    );
    const draws = callRpc<{ replays: Array<{ replayId: string }> }>(
      rpcReplayList,
      "u-out",
      { outcome: "draw" },
    );
    assert.deepEqual(
      draws.value?.replays.map((r) => r.replayId),
      ["rep-out-draw"],
    );
    const ranged = callRpc<{
      replays: Array<{ replayId: string }>;
      cursor?: string;
    }>(rpcReplayList, "u-out", { sinceMs: 20_000, untilMs: 40_000 });
    assert.deepEqual(
      ranged.value?.replays.map((r) => r.replayId),
      ["rep-out-both", "rep-out-draw", "rep-out-botloss"],
    );
    assert.equal(ranged.value?.cursor, undefined);

    assert.equal(
      callRpc(rpcReplayList, "u-out", { outcome: "invalid" }).error,
      "INVALID_OUTCOME",
    );
    assert.equal(
      callRpc(rpcReplayList, "u-out", { sinceMs: -1 }).error,
      "INVALID_SINCE_MS",
    );
    assert.equal(
      callRpc(rpcReplayList, "u-out", { untilMs: -5 }).error,
      "INVALID_UNTIL_MS",
    );
    assert.equal(
      callRpc(rpcReplayList, "u-out", { sinceMs: 50, untilMs: 10 }).error,
      "INVALID_SINCE_MS",
    );
    assert.equal(
      callRpc(rpcReplayList, "u-out", { cursor: "   " }).error,
      "INVALID_CURSOR",
    );

    // 2. escapePromLabelValue vectors + tcg_metrics Prometheus 0.0.4 output
    assert.equal(escapePromLabelValue("demo-elements"), "demo-elements");
    assert.equal(escapePromLabelValue('a\\b"c\nd'), 'a\\\\b\\"c\\nd');
    assert.equal(escapePromLabelValue("line1\r\nline2"), "line1\\nline2");
    assert.equal(escapePromLabelValue('pack"\\'), 'pack\\"\\\\');

    loadPack(h.nk, "demo-elements");
    const promText = rpcMetrics(
      createMockContext(),
      logger,
      h.nk,
      "",
    ) as string;
    assert.match(promText, /^# TYPE tcg_active_matches gauge/m);
    assert.match(promText, /^# TYPE tcg_matches_initialized_total counter/m);
    assert.match(promText, /^tcg_pack_loaded\{pack_id="demo-elements"\} 1/m);
    assert.equal(promText.endsWith("\n"), true);

    // 3. tcg_ops_prune_rooms RPC validation & execution
    assert.equal(
      callRpc(rpcOpsPruneRooms, "ops", { maxDeletes: 101 }).error,
      "INVALID_MAX_DELETES",
    );
    assert.equal(
      callRpc(rpcOpsPruneRooms, "ops", { roomCursor: "   " }).error,
      "INVALID_ROOM_CURSOR",
    );
    const pruneOk = callRpc<{
      deletedRooms: number;
      deletedSeries: number;
      scanned: number;
    }>(rpcOpsPruneRooms, "ops", { maxDeletes: 10 });
    assert.equal(pruneOk.ok, true);
    assert.equal(pruneOk.value?.deletedRooms, 0);

    // 4. RPC authz & cross-user isolation guards
    const botRoom = callRpc<{ roomCode: string }>(rpcRoomCreate, "auth-host", {
      packId: "demo-elements",
      formatId: "demo-1v1",
      roomMode: "bot",
    });
    assert.equal(
      callRpc(rpcRoomRematch, "outsider", { roomCode: botRoom.value!.roomCode })
        .error,
      "NOT_ROOM_MEMBER",
    );
    assert.equal(
      callRpc(rpcRoomJoin, "outsider", { roomCode: botRoom.value!.roomCode })
        .error,
      "ROOM_ALREADY_STARTED",
    );
    assert.equal(
      callRpc(rpcRoomJoin, "outsider", { roomCode: "R".repeat(257) }).error,
      "INVALID_ROOM_CODE",
    );

    const sCreated = callRpc<{ seriesCode: string }>(rpcSeriesCreate, "s-own", {
      packId: "demo-elements",
      formatId: "demo-3on3",
      boardCount: 2,
    });
    assert.equal(
      callRpc(rpcSeriesRecover, "outsider", {
        seriesCode: sCreated.value!.seriesCode,
      }).error,
      "SERIES_ALREADY_STARTED",
    );
    assert.equal(
      callRpc(rpcSeriesRecover, "s-own", { seriesCode: "NOPE99" }).error,
      "SERIES_NOT_FOUND",
    );
    assert.equal(
      callRpc(rpcSeriesRecover, "s-own", { seriesCode: "   " }).error,
      "INVALID_SERIES_CODE",
    );

    // Cross-user replay delete & read isolation
    const batchCross = callRpc<{ deletedIds: string[]; missingIds: string[] }>(
      rpcReplayDelete,
      "u-opp",
      { replayIds: ["rep-out-win", "rep-out-hotseat"] },
    );
    assert.deepEqual(batchCross.value?.deletedIds, ["rep-out-win"]);
    assert.deepEqual(batchCross.value?.missingIds, ["rep-out-hotseat"]);
    assert.equal(
      callRpc<{ deleted?: boolean }>(rpcReplayDelete, "u-opp", {
        replayId: "rep-out-hotseat",
      }).value?.deleted,
      false,
    );
    assert.equal(
      callRpc(rpcReplayGet, "u-opp", { replayId: "rep-out-hotseat" }).error,
      "REPLAY_NOT_FOUND",
    );
    assert.equal(
      callRpc(rpcReplayFrames, "u-opp", {
        replayId: "rep-out-hotseat",
        viewerKind: "spectator",
      }).error,
      "REPLAY_NOT_FOUND",
    );
  });

  it("enforces Wave 13 disconnect/abandon/watchdog/terminate flush and clock budget clamping", () => {
    const h = createMockNakama();
    const logger = createMockLogger();
    const { ember, tide } = demoDecks(h);
    resetMatchRuntimeMetricsForTests();
    const origNow = Date.now;
    let fakeNow = 50_000_000;
    Date.now = () => fakeNow;

    try {
      // Case 1: Spectator join must NOT clear emptySinceMs in multiplayer
      const d1 = createMockDispatcher();
      const ctx1 = createMockContext({ matchId: "w13-spec-empty.test" });
      const init1 = matchInit(ctx1, logger, h.nk, {
        packId: "demo-elements",
        formatId: "demo-1v1",
        roomCode: "W13A",
        roomMode: "multiplayer",
        allowSpectators: true,
        authorizedSpectatorUserIds: ["spec-only"],
        hostUserId: "u0",
        randomSeed: "w13-s1",
        waitingTimeoutMs: 60_000,
        emptyAbandonTimeoutMs: 5_000,
        turnBudgetMs: 1_000, // clamps up to 10_000
        decisionBudgetMs: 999_999, // clamps down to 600_000
        reconnectBudgetMs: 5_000, // clamps up to 10_000
        seats: [
          {
            seatIndex: 0,
            userId: "u0",
            displayName: "P0",
            isBot: false,
            deck: ember,
          },
          {
            seatIndex: 1,
            userId: "u1",
            displayName: "P1",
            isBot: false,
            deck: tide,
          },
        ],
      });
      const spec = createMockPresence("spec-only", { sessionId: "s-spec" });
      assert.equal(
        matchJoinAttempt(ctx1, logger, h.nk, d1, 1, init1.state, spec, {
          spectator: "true",
        })?.accept,
        true,
      );
      matchJoin(ctx1, logger, h.nk, d1, 1, init1.state, [spec]);
      const clockSnap = d1.messages.find((m) => m.opCode === OP_CLOCKS)
        ? (JSON.parse(
            d1.messages.find((m) => m.opCode === OP_CLOCKS)!.rawData!,
          ) as ClockSnapshot)
        : null;
      assert.equal(clockSnap?.seats[0]?.turnRemainingMs, 10_000);
      assert.equal(clockSnap?.seats[0]?.decisionRemainingMs, 600_000);

      fakeNow += 5_001;
      const abandonedRes = matchLoop(
        ctx1,
        logger,
        h.nk,
        d1,
        2,
        init1.state,
        [],
      );
      assert.equal(abandonedRes, null);
      assert.equal(getMatchRuntimeMetrics().emptyAbandonedCloses, 1);

      // Case 2: All human seats leaving multiplayer closes after emptyAbandonTimeoutMs even with spectator connected
      const d2 = createMockDispatcher();
      const ctx2 = createMockContext({ matchId: "w13-all-left.test" });
      const init2 = matchInit(ctx2, logger, h.nk, {
        packId: "demo-elements",
        formatId: "demo-1v1",
        roomCode: "W13B",
        roomMode: "multiplayer",
        allowSpectators: true,
        authorizedSpectatorUserIds: ["spec-only"],
        hostUserId: "u0",
        randomSeed: "w13-s2",
        emptyAbandonTimeoutMs: 4_000,
        seats: [
          {
            seatIndex: 0,
            userId: "u0",
            displayName: "P0",
            isBot: false,
            deck: ember,
          },
          {
            seatIndex: 1,
            userId: "u1",
            displayName: "P1",
            isBot: false,
            deck: tide,
          },
        ],
      });
      const p0 = createMockPresence("u0", { sessionId: "s-0" });
      const p1 = createMockPresence("u1", { sessionId: "s-1" });
      const pSpec = createMockPresence("spec-only", { sessionId: "s-sp" });
      matchJoinAttempt(ctx2, logger, h.nk, d2, 1, init2.state, p0, {});
      matchJoinAttempt(ctx2, logger, h.nk, d2, 1, init2.state, p1, {});
      matchJoinAttempt(ctx2, logger, h.nk, d2, 1, init2.state, pSpec, {
        spectator: "true",
      });
      matchJoin(ctx2, logger, h.nk, d2, 1, init2.state, [p0, p1, pSpec]);
      matchLeave(ctx2, logger, h.nk, d2, 2, init2.state, [p0, p1]);
      fakeNow += 4_500;
      const afterLeaveRes = matchLoop(
        ctx2,
        logger,
        h.nk,
        d2,
        3,
        init2.state,
        [],
      );
      assert.equal(afterLeaveRes, null);
      assert.equal(getMatchRuntimeMetrics().emptyAbandonedCloses, 2);

      // Case 3: maxMatchLifetimeMs hard watchdog terminates active match cleanly
      const d3 = createMockDispatcher();
      const ctx3 = createMockContext({ matchId: "w13-watchdog.test" });
      const init3 = matchInit(ctx3, logger, h.nk, {
        packId: "demo-elements",
        formatId: "demo-1v1",
        roomCode: "W13C",
        roomMode: "multiplayer",
        hostUserId: "u0",
        randomSeed: "w13-s3",
        maxMatchLifetimeMs: 2_000,
        seats: [
          {
            seatIndex: 0,
            userId: "u0",
            displayName: "P0",
            isBot: false,
            deck: ember,
          },
          {
            seatIndex: 1,
            userId: "u1",
            displayName: "P1",
            isBot: false,
            deck: tide,
          },
        ],
      });
      matchJoin(ctx3, logger, h.nk, d3, 1, init3.state, [
        createMockPresence("u0", { sessionId: "w-0" }),
        createMockPresence("u1", { sessionId: "w-1" }),
      ]);
      fakeNow += 2_001;
      const watchdogRes = matchLoop(ctx3, logger, h.nk, d3, 2, init3.state, []);
      assert.equal(watchdogRes, null);
      assert.equal(getMatchRuntimeMetrics().watchdogTerminations, 1);
      assert.equal(listUserReplays(h.nk, "u0").length, 1);

      // Case 4: matchTerminate flushes terminal replay + series report even if loop hadn't finalized
      const series = createTeamSeries(h.nk, "s-host", {
        packId: "demo-elements",
        formatId: "demo-3on3",
        boardCount: 2,
      });
      joinTeamSeries(h.nk, "s-a2", {
        seriesCode: series.seriesCode,
        team: "A",
        boardIndex: 1,
        deck: ember,
      });
      joinTeamSeries(h.nk, "s-b1", {
        seriesCode: series.seriesCode,
        team: "B",
        boardIndex: 0,
        deck: tide,
      });
      const launchedSeries = joinTeamSeries(h.nk, "s-b2", {
        seriesCode: series.seriesCode,
        team: "B",
        boardIndex: 1,
        deck: tide,
      });
      const board0MatchId = launchedSeries.boards[0]!.matchId!;
      const d4 = createMockDispatcher();
      const ctx4 = createMockContext({ matchId: board0MatchId });
      const init4 = matchInit(ctx4, logger, h.nk, {
        packId: "demo-elements",
        formatId: "demo-1v1",
        roomCode: "",
        roomMode: "multiplayer",
        seriesCode: series.seriesCode,
        boardIndex: 0,
        hostUserId: "s-host",
        randomSeed: "w13-s4",
        seats: [
          {
            seatIndex: 0,
            userId: "s-host",
            displayName: "A0",
            isBot: false,
            deck: ember,
          },
          {
            seatIndex: 1,
            userId: "s-b1",
            displayName: "B0",
            isBot: false,
            deck: tide,
          },
        ],
      });
      const p4a = createMockPresence("s-host", { sessionId: "t-0" });
      const p4b = createMockPresence("s-b1", { sessionId: "t-1" });
      matchJoin(ctx4, logger, h.nk, d4, 1, init4.state, [p4a, p4b]);
      matchLoop(ctx4, logger, h.nk, d4, 2, init4.state, [
        createMatchMessage(p4a, OP_INTENT, {
          protocolVersion: PLATFORM_PROTOCOL_VERSION,
          matchId: board0MatchId,
          requestId: "concede-before-terminate",
          expectedRevision: 0,
          concede: true,
        }),
      ]);
      // Before next loop finishes series/replay cleanup, ensure matchTerminate leaves both persisted cleanly
      matchTerminate(ctx4, logger, h.nk, d4, 3, init4.state, 15);
      assert.equal(listUserReplays(h.nk, "s-host").length >= 1, true);
      const updatedSeries = getTeamSeries(h.nk, series.seriesCode);
      assert.equal(updatedSeries.boards[0]?.winnerTeam, "B");

      // Case 5: turnActionBonusMs extends active seat turn clock cleanly without exceeding turnBudgetMs
      const d5 = createMockDispatcher();
      const ctx5 = createMockContext({ matchId: "w13-bonus.test" });
      const init5 = matchInit(ctx5, logger, h.nk, {
        packId: "demo-elements",
        formatId: "demo-1v1",
        roomCode: "W13E",
        roomMode: "multiplayer",
        hostUserId: "u0",
        randomSeed: "w13-s5",
        turnBudgetMs: 20_000,
        turnActionBonusMs: 5_000,
        seats: [
          {
            seatIndex: 0,
            userId: "u0",
            displayName: "P0",
            isBot: false,
            deck: ember,
          },
          {
            seatIndex: 1,
            userId: "u1",
            displayName: "P1",
            isBot: false,
            deck: tide,
          },
        ],
      });
      const b0 = createMockPresence("u0", { sessionId: "b-0" });
      const b1 = createMockPresence("u1", { sessionId: "b-1" });
      matchJoin(ctx5, logger, h.nk, d5, 1, init5.state, [b0, b1]);
      let rev5 = 0;
      let turnActor = b0;
      let otherActor = b1;
      let nonEndPick = null;
      for (let step = 0; step < 6; step++) {
        const projMsg = d5.messages
          .filter(
            (m) =>
              m.opCode === OP_PROJECTION &&
              m.targetSessionIds?.includes(turnActor.sessionId),
          )
          .pop();
        const proj = JSON.parse(projMsg!.rawData!) as RecipientProjection;
        const nonEnd = (proj.legalActions?.actions ?? []).filter(
          (a) => a.intentKind !== "end_turn",
        );
        if (nonEnd.length > 0 || proj.legalActions?.prompt) {
          nonEndPick = chooseDefaultBotAction(
            proj,
            { ...proj.legalActions!, actions: nonEnd },
            `w13-b-${step}`,
          );
          if (nonEndPick) break;
        }
        d5.clear();
        matchLoop(ctx5, logger, h.nk, d5, step + 2, init5.state, [
          createMatchMessage(turnActor, OP_INTENT, {
            protocolVersion: PLATFORM_PROTOCOL_VERSION,
            matchId: "w13-bonus.test",
            requestId: `b-pass-${step}`,
            expectedRevision: rev5++,
            intent: { kind: "end_turn" },
          }),
        ]);
        const tmp = turnActor;
        turnActor = otherActor;
        otherActor = tmp;
      }
      assert.ok(nonEndPick);
      const actorSeatIdx = turnActor === b0 ? 0 : 1;
      const preClockMsg = d5.messages
        .filter((m) => m.opCode === OP_CLOCKS)
        .pop();
      const preSnap = JSON.parse(preClockMsg!.rawData!) as ClockSnapshot;
      const preRemaining = preSnap.seats[actorSeatIdx]!.turnRemainingMs;

      fakeNow += 8_000;
      d5.clear();
      matchLoop(ctx5, logger, h.nk, d5, 10, init5.state, [
        createMatchMessage(turnActor, OP_INTENT, {
          protocolVersion: PLATFORM_PROTOCOL_VERSION,
          matchId: "w13-bonus.test",
          requestId: "b-action",
          expectedRevision: rev5,
          intent: nonEndPick!.intent,
        }),
      ]);
      const bonusClockMsg = d5.messages
        .filter((m) => m.opCode === OP_CLOCKS)
        .pop();
      assert.ok(bonusClockMsg?.rawData);
      const bonusSnap = JSON.parse(bonusClockMsg!.rawData!) as ClockSnapshot;
      assert.equal(
        bonusSnap.seats[actorSeatIdx]?.turnRemainingMs,
        Math.min(20_000, preRemaining - 8_000 + 5_000),
      );
    } finally {
      Date.now = origNow;
    }
  });

  it("tracks checkpoint TTL/hits/misses/evictions, enforces tcgs_ops_prune_replays & bounds, and caps Prometheus pack cardinality at 64", () => {
    const h = createMockNakama();
    const logger = createMockLogger();
    clearPackCacheForTests();
    clearReplayCheckpointCacheForTests();
    resetMatchRuntimeMetricsForTests();

    const origNow = Date.now;
    let fakeNow = 70_000_000;
    Date.now = () => fakeNow;

    try {
      // 1. Checkpoint hits / misses / idle TTL eviction + invalid maxResponseBytes
      const realRep = buildRealDemoReplay(h, {
        replayId: "rep-w13-cp",
        recordedAtMs: 1000,
        matchId: "m-cp",
      });
      saveMatchReplay(h.nk, realRep, ["u0", "u1"]);
      buildMatchReplayFrames(
        h.nk,
        "u0",
        "rep-w13-cp",
        { kind: "seat", seatIndex: 0 },
        { startStep: 0, maxFrames: 2 },
      );
      buildMatchReplayFrames(
        h.nk,
        "u0",
        "rep-w13-cp",
        { kind: "seat", seatIndex: 0 },
        { startStep: 1, maxFrames: 2 },
      );
      let cpStats = getReplayCheckpointCacheStats(fakeNow);
      assert.equal(cpStats.count, 1);
      assert.equal(cpStats.hits, 1);
      assert.equal(cpStats.misses, 0);

      fakeNow += CHECKPOINT_CACHE_TTL_MS + 1;
      cpStats = getReplayCheckpointCacheStats(fakeNow);
      assert.equal(cpStats.count, 0);
      assert.equal(cpStats.evictions, 1);

      const frameBadBytes = JSON.parse(
        rpcReplayFrames(
          createMockContext({ userId: "u0" }),
          logger,
          h.nk,
          JSON.stringify({
            replayId: "rep-w13-cp",
            viewerKind: "seat",
            viewerSeat: 0,
            maxResponseBytes: 512,
          }),
        ) as string,
      ) as { ok: boolean; error?: string };
      assert.equal(frameBadBytes.ok, false);
      assert.equal(frameBadBytes.error, "INVALID_MAX_RESPONSE_BYTES");

      // Delta-encoded tcg_replay_frames round-trips through expandReplayTimelineChunk and enforces byte budget
      const fullFramesChunk = buildMatchReplayFrames(
        h.nk,
        "u0",
        "rep-w13-cp",
        { kind: "seat", seatIndex: 0 },
        { startStep: 0, maxFrames: 5 },
      );
      const deltaChunk = JSON.parse(
        rpcReplayFrames(
          createMockContext({ userId: "u0" }),
          logger,
          h.nk,
          JSON.stringify({
            replayId: "rep-w13-cp",
            viewerKind: "seat",
            viewerSeat: 0,
            startStep: 0,
            maxFrames: 5,
            deltaEncode: true,
          }),
        ) as string,
      ) as {
        ok: boolean;
        value?: {
          totalFrames: number;
          startStep: number;
          nextStartStep: number;
          truncated: boolean;
          frames: unknown[];
          deltaFrames?: unknown[];
        };
      };
      assert.equal(deltaChunk.ok, true);
      assert.equal(deltaChunk.value?.frames.length, 1);
      assert.equal(
        Array.isArray(deltaChunk.value?.deltaFrames) &&
          deltaChunk.value!.deltaFrames.length ===
            fullFramesChunk.frames.length - 1,
        true,
      );
      const expanded = expandReplayTimelineChunk(
        deltaChunk.value as Parameters<typeof expandReplayTimelineChunk>[0],
      );
      assert.equal(expanded.length, fullFramesChunk.frames.length);

      const deltaTruncated = buildMatchReplayFrames(
        h.nk,
        "u0",
        "rep-w13-cp",
        { kind: "seat", seatIndex: 0 },
        {
          startStep: 0,
          maxFrames: 5,
          deltaEncode: true,
          maxResponseBytes: 1024,
        },
      );
      if (deltaTruncated.truncated) {
        assert.equal(
          deltaTruncated.nextStartStep > deltaTruncated.startStep,
          true,
        );
      }

      // 2. tcg_ops_prune_replays: orphan reclamation, expiry cleanup, cursor rewind, CAS conflict skip, dual S2S/Studio auth
      // Insert: 1 malformed orphan, 1 hotseat-only orphan, 1 dangling-index orphan, 1 old valid replay, 1 fresh valid replay
      h.nk.storageWrite([
        {
          collection: "tcg_replays",
          key: "rep-01-malformed",
          userId: "00000000-0000-0000-0000-000000000000",
          value: { broken: true },
        },
      ]);
      saveMatchReplay(
        h.nk,
        { ...realRep, replayId: "rep-02-hotseat", recordedAtMs: 500 },
        ["hotseat-seat-0", "hotseat-seat-1"],
      );
      h.nk.storageWrite([
        {
          collection: "tcg_replays",
          key: "rep-03-dangling",
          userId: "00000000-0000-0000-0000-000000000000",
          value: {
            summary: {
              replayId: "rep-03-dangling",
              packId: "demo-elements",
              packVersion: "1.0.0",
              formatId: "demo-1v1",
              seatCount: 2,
              recordedAtMs: 1000,
              actionCount: 0,
              participants: ["u-gone-a", "u-gone-b"],
              gameOver: realRep.gameOver,
            },
            replay: { ...realRep, replayId: "rep-03-dangling" },
          },
        },
      ]);
      saveMatchReplay(
        h.nk,
        { ...realRep, replayId: "rep-04-old-live", recordedAtMs: 10_000 },
        ["u0", "u1"],
      );
      saveMatchReplay(
        h.nk,
        {
          ...realRep,
          replayId: "rep-05-fresh-live",
          recordedAtMs: fakeNow - 500,
        },
        ["u0", "u1"],
      );

      // Without maxAgeMs, only orphans are pruned
      const orphanPass = JSON.parse(
        rpcOpsPruneReplays(
          createMockContext({ userId: "" }),
          logger,
          h.nk,
          JSON.stringify({ maxDeletes: 2 }),
        ) as string,
      ) as {
        ok: boolean;
        value?: {
          deletedOrphans: number;
          deletedExpired: number;
          deletedReplays: number;
          cursor?: string;
        };
      };
      assert.equal(orphanPass.ok, true);
      assert.equal(orphanPass.value?.deletedOrphans, 2);
      assert.equal(orphanPass.value?.deletedExpired, 0);
      assert.equal(orphanPass.value?.deletedReplays, 2);
      assert.ok(orphanPass.value?.cursor);

      // Studio device JWT invocation completes remaining orphan with cursor
      const orphanPass2 = JSON.parse(
        rpcOpsPruneReplays(
          createMockContext({ userId: "studio-device-user" }),
          logger,
          h.nk,
          JSON.stringify({
            maxDeletes: 10,
            cursor: orphanPass.value!.cursor,
          }),
        ) as string,
      ) as {
        ok: boolean;
        value?: { deletedOrphans: number; deletedExpired: number };
      };
      assert.equal(orphanPass2.ok, true);
      assert.equal(orphanPass2.value?.deletedOrphans, 1);
      assert.equal(orphanPass2.value?.deletedExpired, 0);

      // With maxAgeMs, expired replays & their user indexes are reclaimed, fresh survives
      const expirePass = pruneOrphanAndExpiredReplays(h.nk, fakeNow, {
        maxAgeMs: 100_000,
        maxDeletes: 50,
      });
      assert.equal(expirePass.deletedExpired, 2); // rep-w13-cp + rep-04-old-live
      assert.equal(getMatchReplay(h.nk, "u0", "rep-04-old-live"), null);
      assert.ok(getMatchReplay(h.nk, "u0", "rep-05-fresh-live"));
      assert.equal(
        listUserReplays(h.nk, "u0")
          .map((r) => r.replayId)
          .includes("rep-05-fresh-live"),
        true,
      );
      assert.equal(
        listUserReplays(h.nk, "u0")
          .map((r) => r.replayId)
          .includes("rep-04-old-live"),
        false,
      );

      // Bounds validation
      assert.equal(
        (
          JSON.parse(
            rpcOpsPruneReplays(
              createMockContext({ userId: "" }),
              logger,
              h.nk,
              JSON.stringify({ maxAgeMs: -1 }),
            ) as string,
          ) as { error?: string }
        ).error,
        "INVALID_MAX_AGE_MS",
      );
      assert.equal(
        (
          JSON.parse(
            rpcOpsPruneReplays(
              createMockContext({ userId: "" }),
              logger,
              h.nk,
              JSON.stringify({ maxDeletes: 101 }),
            ) as string,
          ) as { error?: string }
        ).error,
        "INVALID_MAX_DELETES",
      );

      // CAS conflict safety skips only conflicting row without aborting batch
      saveMatchReplay(
        h.nk,
        { ...realRep, replayId: "rep-cas-keep", recordedAtMs: 100 },
        ["hotseat-seat-0"],
      );
      saveMatchReplay(
        h.nk,
        { ...realRep, replayId: "rep-cas-drop", recordedAtMs: 100 },
        ["hotseat-seat-0"],
      );
      const origDelete = h.nk.storageDelete.bind(h.nk);
      let injectedConflict = false;
      h.nk.storageDelete = (reqs) => {
        if (!injectedConflict && reqs.length > 1) {
          injectedConflict = true;
          throw new Error("Storage delete rejected: version check failed");
        }
        if (reqs.length === 1 && reqs[0]!.key === "rep-cas-keep") {
          throw new Error("Storage delete rejected: version check failed");
        }
        return origDelete(reqs);
      };
      try {
        const casRes = pruneOrphanAndExpiredReplays(h.nk, fakeNow, {
          maxDeletes: 50,
        });
        assert.equal(casRes.deletedOrphans, 1);
      } finally {
        h.nk.storageDelete = origDelete;
      }

      // 3. Health snapshot & Prometheus metrics cardinality cap at 64 + histogram + 10 new families
      const packEntries: Array<Record<string, unknown>> = [];
      for (let i = 0; i < 70; i++) {
        const pid = `card-pack-${String(i).padStart(2, "0")}`;
        h.setFile(
          `packs/${pid}/manifest.json`,
          JSON.stringify({
            schema: "tcg-pack-manifest-1",
            packId: pid,
            packVersion: "1.0.0",
            engineCompat: {
              protocolVersion: PLATFORM_PROTOCOL_VERSION,
              minSdkVersion: "1.0.0",
            },
            name: { en: pid },
            locales: ["en"],
            defaultLocale: "en",
            formats: [
              {
                formatId: "f1",
                name: { en: "1v1" },
                seatCount: 2,
                turnSchedule: "alternating",
                roomKind: "single_table",
                deckRules: {
                  sections: [{ id: "main", minCards: 0, maxCards: 60 }],
                },
              },
            ],
            presets: [
              {
                id: "p0",
                name: { en: "P0" },
                colors: [],
                formatIds: ["f1"],
                deck: { name: "D", sections: { main: [] } },
              },
            ],
          }),
        );
        packEntries.push({
          packId: pid,
          packVersion: "1.0.0",
          manifestPath: `packs/${pid}/manifest.json`,
          rulesPath: `packs/${pid}/rules.es5.js`,
          contentSha256: `sha-${i}`,
        });
      }
      h.setFile("packs/index.json", JSON.stringify({ packs: packEntries }));

      const healthRes = JSON.parse(
        rpcHealth(
          createMockContext({ userId: "" }),
          logger,
          h.nk,
          "",
        ) as string,
      ) as {
        ok: boolean;
        value?: {
          caches: {
            checkpointCacheHits: number;
            checkpointCacheMisses: number;
            checkpointCacheEvictions: number;
          };
          metrics: {
            matchLoopCount: number;
            matchLoopTotalMs: number;
            matchLoopDurationBuckets: { boundsSec: number[] };
            emptyAbandonedCloses: number;
            watchdogTerminations: number;
            opsRoomsPruned: number;
            opsSeriesPruned: number;
            packHotReloads: number;
            packReloadFailures: number;
            packs: Record<string, { contentSha256?: string }>;
          };
        };
      };
      assert.equal(healthRes.ok, true);
      assert.equal(
        healthRes.value?.metrics.packs["card-pack-00"]?.contentSha256,
        "sha-0",
      );
      assert.deepEqual(
        healthRes.value?.metrics.matchLoopDurationBuckets.boundsSec,
        [0.001, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 1],
      );

      const prom = rpcMetrics(
        createMockContext({ userId: "" }),
        logger,
        h.nk,
        "",
      ) as string;
      for (const metricName of [
        "tcg_checkpoint_cache_hits_total",
        "tcg_checkpoint_cache_misses_total",
        "tcg_checkpoint_cache_evictions_total",
        "tcg_empty_abandoned_closes_total",
        "tcg_watchdog_terminations_total",
        "tcg_ops_rooms_pruned_total",
        "tcg_ops_series_pruned_total",
        "tcg_pack_hot_reloads_total",
        "tcg_pack_reload_failures_total",
        "tcg_match_loop_duration_seconds_bucket",
        "tcg_match_loop_duration_seconds_sum",
        "tcg_match_loop_duration_seconds_count",
      ]) {
        assert.match(prom, new RegExp(`^${metricName}`, "m"));
      }
      const loadedLines = prom
        .split("\n")
        .filter((l) => l.startsWith("tcg_pack_loaded{"));
      assert.equal(loadedLines.length, 65);
      assert.equal(
        loadedLines.some((l) => l.includes('pack_id="__other__"')),
        true,
      );
    } finally {
      Date.now = origNow;
    }
  });

  it("enforces Wave 14 series forfeit priority, series_board_abandoned/series_report_exhausted, finishedReason/boardTimeouts, direct-key delete, and detach CAS retry", () => {
    const h = createMockNakama();
    const logger = createMockLogger();
    const { ember, tide } = demoDecks(h);
    resetMatchRuntimeMetricsForTests();
    resetRoomServiceMetricsForTests();
    resetReplayServiceMetricsForTests();
    const origNow = Date.now;
    let fakeNow = 80_000_000;
    Date.now = () => fakeNow;

    try {
      // 1. Series board must forfeit via waitingTimeoutMs even when emptyAbandonTimeoutMs is smaller
      const series = createTeamSeries(h.nk, "w14-a1", {
        packId: "demo-elements",
        formatId: "demo-3on3",
        boardCount: 2,
      });
      joinTeamSeries(h.nk, "w14-a2", {
        seriesCode: series.seriesCode,
        team: "A",
        boardIndex: 1,
        deck: ember,
      });
      joinTeamSeries(h.nk, "w14-b1", {
        seriesCode: series.seriesCode,
        team: "B",
        boardIndex: 0,
        deck: tide,
      });
      const launched = joinTeamSeries(h.nk, "w14-b2", {
        seriesCode: series.seriesCode,
        team: "B",
        boardIndex: 1,
        deck: tide,
      });
      const b0MatchId = launched.boards[0]!.matchId!;
      const d0 = createMockDispatcher();
      const ctx0 = createMockContext({ matchId: b0MatchId });
      const init0 = matchInit(ctx0, logger, h.nk, {
        packId: "demo-elements",
        formatId: "demo-1v1",
        roomCode: "",
        roomMode: "multiplayer",
        seriesCode: series.seriesCode,
        boardIndex: 0,
        hostUserId: "w14-a1",
        randomSeed: "w14-b0",
        waitingTimeoutMs: 5_000,
        emptyAbandonTimeoutMs: 500,
        seats: [
          {
            seatIndex: 0,
            userId: "w14-a1",
            displayName: "A0",
            isBot: false,
            deck: ember,
          },
          {
            seatIndex: 1,
            userId: "w14-b1",
            displayName: "B0",
            isBot: false,
            deck: tide,
          },
        ],
      });
      const pA0 = createMockPresence("w14-a1", { sessionId: "w14-s-a0" });
      matchJoin(ctx0, logger, h.nk, d0, 1, init0.state, [pA0]);
      fakeNow += 600;
      const mid0 = matchLoop(ctx0, logger, h.nk, d0, 2, init0.state, []);
      assert.notEqual(mid0, null);
      assert.equal(getMatchRuntimeMetrics().emptyAbandonedCloses, 0);

      fakeNow += 4_500;
      matchLoop(ctx0, logger, h.nk, d0, 3, init0.state, []);
      matchTerminate(ctx0, logger, h.nk, d0, 4, init0.state, 0);
      const status0 = JSON.parse(
        rpcSeriesStatus(
          createMockContext({ userId: "w14-a1" }),
          logger,
          h.nk,
          JSON.stringify({ seriesCode: series.seriesCode }),
        ) as string,
      ) as { ok: boolean; value?: TeamSeriesView };
      assert.equal(status0.ok, true);
      assert.equal(status0.value?.boards[0]?.winnerTeam, "A");
      assert.equal(
        status0.value?.boards[0]?.finishedReason,
        "waiting_timeout_forfeit",
      );
      assert.equal(
        status0.value?.boardTimeouts?.["0"],
        "waiting_timeout_forfeit",
      );

      // 2. Unjoined series board closing with gameOver === null emits series_board_abandoned once
      const b1MatchId = launched.boards[1]!.matchId!;
      const d1 = createMockDispatcher();
      const ctx1 = createMockContext({ matchId: b1MatchId });
      const init1 = matchInit(ctx1, logger, h.nk, {
        packId: "demo-elements",
        formatId: "demo-1v1",
        roomCode: "",
        roomMode: "multiplayer",
        seriesCode: series.seriesCode,
        boardIndex: 1,
        hostUserId: "w14-a1",
        randomSeed: "w14-b1-abandon",
        waitingTimeoutMs: 1_000,
        emptyAbandonTimeoutMs: 500,
        seats: [
          {
            seatIndex: 0,
            userId: "w14-a2",
            displayName: "A1",
            isBot: false,
            deck: ember,
          },
          {
            seatIndex: 1,
            userId: "w14-b2",
            displayName: "B1",
            isBot: false,
            deck: tide,
          },
        ],
      });
      const pA1 = createMockPresence("w14-a2", { sessionId: "w14-s-a1" });
      const pB1 = createMockPresence("w14-b2", { sessionId: "w14-s-b1" });
      matchJoin(ctx1, logger, h.nk, d1, 1, init1.state, [pA1, pB1]);
      matchLeave(ctx1, logger, h.nk, d1, 2, init1.state, [pA1, pB1]);
      fakeNow += 1_001;
      const abandoned1 = matchLoop(ctx1, logger, h.nk, d1, 3, init1.state, []);
      assert.equal(abandoned1, null);
      matchTerminate(ctx1, logger, h.nk, d1, 4, init1.state, 0);
      assert.equal(
        logger.entries.filter((e) => e.args[0] === "series_board_abandoned")
          .length,
        1,
      );

      // 3. Persistent series report CAS conflict hits series_report_exhausted once, skips duplicate series_board_report_failed, and recovers finishedReason="clock_timeout:turn"
      const series2 = createTeamSeries(h.nk, "w14-c1", {
        packId: "demo-elements",
        formatId: "demo-3on3",
        boardCount: 2,
      });
      joinTeamSeries(h.nk, "w14-c2", {
        seriesCode: series2.seriesCode,
        team: "A",
        boardIndex: 1,
        deck: ember,
      });
      joinTeamSeries(h.nk, "w14-d1", {
        seriesCode: series2.seriesCode,
        team: "B",
        boardIndex: 0,
        deck: tide,
      });
      const launched2 = joinTeamSeries(h.nk, "w14-d2", {
        seriesCode: series2.seriesCode,
        team: "B",
        boardIndex: 1,
        deck: tide,
      });
      const m2Id = launched2.boards[0]!.matchId!;
      const d2 = createMockDispatcher();
      const ctx2 = createMockContext({ matchId: m2Id });
      const init2 = matchInit(ctx2, logger, h.nk, {
        packId: "demo-elements",
        formatId: "demo-1v1",
        roomCode: "",
        roomMode: "multiplayer",
        seriesCode: series2.seriesCode,
        boardIndex: 0,
        hostUserId: "w14-c1",
        randomSeed: "w14-s2",
        turnBudgetMs: 10_000,
        closingMaxTicks: 500,
        seats: [
          {
            seatIndex: 0,
            userId: "w14-c1",
            displayName: "C0",
            isBot: false,
            deck: ember,
          },
          {
            seatIndex: 1,
            userId: "w14-d1",
            displayName: "D0",
            isBot: false,
            deck: tide,
          },
        ],
      });
      matchJoin(ctx2, logger, h.nk, d2, 1, init2.state, [
        createMockPresence("w14-c1", { sessionId: "c-0" }),
        createMockPresence("w14-d1", { sessionId: "d-0" }),
      ]);
      const origWrite = h.nk.storageWrite.bind(h.nk);
      let blockSeriesWrite = true;
      h.nk.storageWrite = (reqs) => {
        if (
          blockSeriesWrite &&
          reqs.some((r) => r.collection === "tcg_team_series")
        ) {
          throw new Error("Storage write rejected: version check failed");
        }
        return origWrite(reqs);
      };
      try {
        fakeNow += 10_500;
        for (let tick = 0; tick < 120; tick++) {
          matchLoop(ctx2, logger, h.nk, d2, tick + 2, init2.state, []);
          if (getMatchRuntimeMetrics().seriesReportExhausted === 1) break;
        }
        // Extra ticks must not increment or double-log series_report_exhausted
        matchLoop(ctx2, logger, h.nk, d2, 200, init2.state, []);
        assert.equal(getMatchRuntimeMetrics().seriesReportExhausted, 1);
        assert.equal(
          logger.entries.filter((e) => e.args[0] === "series_report_exhausted")
            .length,
          1,
        );
        assert.equal(
          logger.entries.some(
            (e) => e.args[0] === "series_board_report_failed",
          ),
          false,
        );
        const healthSnap = JSON.parse(
          rpcHealth(createMockContext(), logger, h.nk, "") as string,
        ) as {
          ok: boolean;
          value?: { metrics?: { seriesReportExhausted?: number } };
        };
        assert.equal(healthSnap.value?.metrics?.seriesReportExhausted, 1);
        const promText = rpcMetrics(
          createMockContext(),
          logger,
          h.nk,
          "",
        ) as string;
        assert.match(promText, /^tcg_series_report_exhausted_total 1$/m);

        // Recover once writes resume using live matchSignal
        blockSeriesWrite = false;
        h.setMatchSignal(
          m2Id,
          () =>
            matchSignal(ctx2, logger, h.nk, d2, 201, init2.state, "")!.data!,
        );
        const rec = JSON.parse(
          rpcSeriesRecover(
            createMockContext({ userId: "w14-c1" }),
            logger,
            h.nk,
            JSON.stringify({ seriesCode: series2.seriesCode }),
          ) as string,
        ) as { ok: boolean; value?: TeamSeriesView };
        assert.equal(rec.ok, true);
        assert.equal(
          rec.value?.boards[0]?.finishedReason,
          "clock_timeout:turn",
        );
        assert.equal(rec.value?.boardTimeouts?.["0"], "clock_timeout:turn");
      } finally {
        h.nk.storageWrite = origWrite;
        matchTerminate(ctx2, logger, h.nk, d2, 202, init2.state, 0);
      }

      // 4. deleteMatchReplay uses direct-key storageRead (0 storageList calls) and detachParticipantFromReplay retries CAS <= 4
      const repDirect = buildRealDemoReplay(h, {
        replayId: "rep-w14-direct",
        recordedAtMs: 25_000,
        matchId: "m-w14-direct",
      });
      saveMatchReplay(h.nk, repDirect, ["u-del-a", "u-del-b"]);
      const origList = h.nk.storageList.bind(h.nk);
      let listCalls = 0;
      h.nk.storageList = (...args) => {
        listCalls++;
        return origList(...args);
      };
      try {
        assert.equal(
          deleteMatchReplay(h.nk, "u-del-a", "rep-w14-direct").deleted,
          true,
        );
        assert.equal(listCalls, 0);
      } finally {
        h.nk.storageList = origList;
      }

      let detachConflicts = 0;
      const origDelete = h.nk.storageDelete.bind(h.nk);
      h.nk.storageDelete = (reqs) => {
        if (
          detachConflicts < 2 &&
          reqs.some((r) => r.collection === "tcg_replays")
        ) {
          detachConflicts++;
          throw new Error("Storage delete rejected: version check failed");
        }
        return origDelete(reqs);
      };
      try {
        assert.equal(
          deleteMatchReplay(h.nk, "u-del-b", "rep-w14-direct").deleted,
          true,
        );
        assert.equal(detachConflicts, 2);
        assert.equal(getMatchReplay(h.nk, "u-del-b", "rep-w14-direct"), null);
      } finally {
        h.nk.storageDelete = origDelete;
      }
    } finally {
      Date.now = origNow;
    }
  });

  it("validates Wave 14 multi-page r: rewind/anti-loop across rooms and replays, maxAgeMs: 0, ops Prometheus counters, and monotonic loop histogram", () => {
    const hEmpty = createMockNakama({ includeDemoElements: false });
    resetRoomServiceMetricsForTests();
    resetReplayServiceMetricsForTests();
    resetMatchRuntimeMetricsForTests();
    const fakeNow = 90_000_000;

    // 1. Empty collection & maxAgeMs: 0 edge cases
    const empty0 = pruneOrphanAndExpiredReplays(hEmpty.nk, fakeNow, {});
    assert.deepEqual(empty0, {
      deletedOrphans: 0,
      deletedExpired: 0,
      deletedReplays: 0,
      scanned: 0,
    });
    const emptyZeroAge = pruneOrphanAndExpiredReplays(hEmpty.nk, fakeNow, {
      maxAgeMs: 0,
    });
    assert.equal(
      emptyZeroAge.deletedReplays,
      emptyZeroAge.deletedOrphans + emptyZeroAge.deletedExpired,
    );

    // 2. >100 orphan replays -> multi-page r: rewind and all-VERSION_CONFLICT anti-loop advance
    const h = createMockNakama();
    const logger = createMockLogger();
    for (let i = 0; i < 105; i++) {
      h.nk.storageWrite([
        {
          collection: "tcg_replays",
          key: `rep-w14-orphan-${String(i).padStart(3, "0")}`,
          userId: "00000000-0000-0000-0000-000000000000",
          value: { broken: true },
        },
      ]);
    }
    const p1 = JSON.parse(
      rpcOpsPruneReplays(
        createMockContext({ userId: "" }),
        logger,
        h.nk,
        JSON.stringify({ maxDeletes: 2 }),
      ) as string,
    ) as {
      ok: boolean;
      value?: {
        deletedOrphans: number;
        deletedExpired: number;
        deletedReplays: number;
        cursor?: string;
      };
    };
    assert.equal(p1.ok, true);
    assert.equal(p1.value?.deletedOrphans, 2);
    assert.equal(p1.value?.deletedReplays, 2);
    assert.equal(p1.value?.cursor?.startsWith("r:"), true);

    const p2 = JSON.parse(
      rpcOpsPruneReplays(
        createMockContext({ userId: "" }),
        logger,
        h.nk,
        JSON.stringify({ maxDeletes: 2, cursor: p1.value!.cursor }),
      ) as string,
    ) as {
      ok: boolean;
      value?: { deletedOrphans: number; cursor?: string };
    };
    assert.equal(p2.ok, true);
    assert.equal(p2.value?.deletedOrphans, 2);

    // All-conflict on page 0 must advance cursor (not emit r:) and count CAS skips
    const origDelete = h.nk.storageDelete.bind(h.nk);
    h.nk.storageDelete = (reqs) => {
      if (reqs.some((r) => r.collection === "tcg_replays")) {
        throw new Error("Storage delete rejected: version check failed");
      }
      return origDelete(reqs);
    };
    try {
      const antiLoop = pruneOrphanAndExpiredReplays(h.nk, fakeNow, {
        maxDeletes: 2,
      });
      assert.equal(antiLoop.deletedReplays, 0);
      assert.equal(antiLoop.cursor?.startsWith("r:"), false);
      assert.equal(getReplayServiceMetrics().opsReplayPruneCasSkips >= 2, true);
    } finally {
      h.nk.storageDelete = origDelete;
    }

    // 3. pruneStaleRoomsAndSeries r: mid-page rewind & all-conflict anti-loop
    for (let i = 0; i < 4; i++) {
      h.nk.storageWrite([
        {
          collection: "tcg_rooms",
          key: `ROOM${i}`,
          userId: "00000000-0000-0000-0000-000000000000",
          value: {
            roomCode: `ROOM${i}`,
            packId: "demo-elements",
            formatId: "demo-1v1",
            roomMode: "multiplayer",
            hostUserId: "u0",
            seats: [],
            matchId: null,
            createdAtMs: 1_000,
          },
        },
      ]);
    }
    for (let i = 0; i < 3; i++) {
      h.nk.storageWrite([
        {
          collection: "tcg_team_series",
          key: `SER${i}`,
          userId: "00000000-0000-0000-0000-000000000000",
          value: {
            seriesCode: `SER${i}`,
            packId: "demo-elements",
            formatId: "demo-3on3",
            hostUserId: "u0",
            boardCount: 2,
            boards: [],
            status: "recruiting",
            scoreA: 0,
            scoreB: 0,
            winnerTeam: null,
            createdAtMs: 1_000,
          },
        },
      ]);
    }
    const rm1 = JSON.parse(
      rpcOpsPruneRooms(
        createMockContext({ userId: "" }),
        logger,
        h.nk,
        JSON.stringify({
          maxDeletes: 2,
          finishedTtlMs: 0,
          abandonedTtlMs: 0,
        }),
      ) as string,
    ) as {
      ok: boolean;
      value?: {
        deletedRooms: number;
        deletedSeries: number;
        roomCursor?: string;
        seriesCursor?: string;
      };
    };
    assert.equal(rm1.ok, true);
    assert.equal(rm1.value?.deletedRooms, 2);
    assert.equal(rm1.value?.roomCursor?.startsWith("r:"), true);

    const rm2 = JSON.parse(
      rpcOpsPruneRooms(
        createMockContext({ userId: "" }),
        logger,
        h.nk,
        JSON.stringify({
          maxDeletes: 4,
          finishedTtlMs: 0,
          abandonedTtlMs: 0,
          roomCursor: rm1.value!.roomCursor,
        }),
      ) as string,
    ) as {
      ok: boolean;
      value?: {
        deletedRooms: number;
        deletedSeries: number;
        seriesCursor?: string;
      };
    };
    assert.equal(rm2.ok, true);
    assert.equal(rm2.value?.deletedRooms, 2);
    assert.equal(rm2.value?.deletedSeries, 2);
    assert.equal(rm2.value?.seriesCursor?.startsWith("r:"), true);

    // 4. Health & Prometheus audit: additive tcg_ops_* metrics + monotonic histogram
    const health = JSON.parse(
      rpcHealth(createMockContext(), logger, h.nk, "") as string,
    ) as {
      ok: boolean;
      value?: {
        metrics?: {
          opsReplaysPrunedOrphans?: number;
          opsReplaysPrunedExpired?: number;
          opsReplayPruneCasSkips?: number;
          seriesReportExhausted?: number;
          matchLoopTotalMs: number;
          matchLoopDurationBuckets: { sumSec: number };
        };
      };
    };
    assert.equal(health.ok, true);
    assert.equal(health.value?.metrics?.opsReplaysPrunedOrphans, 4);
    assert.equal(
      (health.value?.metrics?.opsReplayPruneCasSkips ?? 0) >= 2,
      true,
    );
    assert.equal(
      health.value?.metrics?.matchLoopDurationBuckets.sumSec,
      Number(
        ((health.value?.metrics?.matchLoopTotalMs ?? 0) / 1000).toFixed(3),
      ),
    );

    const prom = rpcMetrics(createMockContext(), logger, h.nk, "") as string;
    assert.equal(!/\r/.test(prom), true);
    assert.equal(prom.endsWith("\n"), true);
    const typeHeaders = prom
      .split("\n")
      .filter((l) => l.startsWith("# TYPE "))
      .map((l) => l.split(" ")[2]);
    assert.equal(new Set(typeHeaders).size, typeHeaders.length);
    for (const expectedMetric of [
      'tcg_ops_replays_pruned_total{kind="orphan"} 4',
      'tcg_ops_replays_pruned_total{kind="expired"} 0',
      'tcg_ops_prune_calls_total{op="rooms"} 2',
      'tcg_ops_prune_calls_total{op="replays"} 5',
      "tcg_ops_prune_cas_conflicts_total ",
      "tcg_series_report_exhausted_total ",
    ]) {
      assert.equal(prom.includes(expectedMetric), true, expectedMetric);
    }
    const expectedLe = [
      "0.001",
      "0.005",
      "0.01",
      "0.025",
      "0.05",
      "0.1",
      "0.25",
      "1",
      "+Inf",
    ];
    const buckets: Array<{ le: string; val: number }> = [];
    for (const line of prom.split("\n")) {
      const m = line.match(
        /^tcg_match_loop_duration_seconds_bucket\{le="([^"]+)"\} (\d+)$/,
      );
      if (m) buckets.push({ le: m[1]!, val: Number(m[2]) });
    }
    assert.deepEqual(
      buckets.map((b) => b.le),
      expectedLe,
    );
    for (let i = 1; i < buckets.length; i++) {
      assert.equal(buckets[i]!.val >= buckets[i - 1]!.val, true);
    }
    const countLine = prom.match(
      /^tcg_match_loop_duration_seconds_count (\d+)$/m,
    );
    assert.equal(buckets[buckets.length - 1]!.val, Number(countLine?.[1]));

    void deleteMatchReplaysBatch;
    void pruneStaleRoomsAndSeries;
  });

  it("enforces Wave 15 stride checkpoint scrubbing, saveMatchReplay 160-char/size rejections, RPC payload cap, trimmed IDs, and bounded error counters", () => {
    resetRpcErrorMetricsForTests();
    resetRoomServiceMetricsForTests();
    resetReplayServiceMetricsForTests();
    clearReplayCheckpointCacheForTests();
    clearPackCacheForTests();
    const h = createMockNakama();
    const logger = createMockLogger();

    // 1. Pre-parse > 256 KB RPC payload cap + trimmed identifier validation + tcg_rpc_errors_total{kind}
    const bigPayload = `{"packId":"${"a".repeat(MAX_RPC_PAYLOAD_BYTES + 1)}"}`;
    const tooBigOut = JSON.parse(
      rpcGetPack(createMockContext(), logger, h.nk, bigPayload) as string,
    ) as { ok: boolean; error: string };
    assert.equal(tooBigOut.ok, false);
    assert.equal(tooBigOut.error, "INVALID_PAYLOAD");

    const untrimmedOut = JSON.parse(
      rpcRoomStatus(
        createMockContext({ userId: "u0" }),
        logger,
        h.nk,
        JSON.stringify({ roomCode: " ABC123 " }),
      ) as string,
    ) as { ok: boolean; error: string };
    assert.equal(untrimmedOut.ok, false);
    assert.equal(untrimmedOut.error, "INVALID_ROOM_CODE");

    // 2. Stride-bucket checkpoint cache (CHECKPOINT_BUCKET_STRIDE = 64): 110 -> 40 -> 130 preserves forward bucket + startStep 0 -> 2 hits b0
    const fastDeck = { name: "Fast", sections: { main: ["F1"] } };
    h.registerVirtualPack({
      manifest: {
        schema: "tcg-pack-manifest-1",
        packId: "stride-pack",
        packVersion: "1.0.0",
        engineCompat: {
          protocolVersion: PLATFORM_PROTOCOL_VERSION,
          minSdkVersion: "1.0.0",
        },
        name: { en: "Stride" },
        locales: ["en"],
        defaultLocale: "en",
        formats: [
          {
            formatId: "fmt-1v1",
            name: { en: "1v1" },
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
        ],
        presets: [
          {
            id: "p0",
            name: { en: "P0" },
            colors: ["red"],
            formatIds: ["fmt-1v1"],
            deck: fastDeck,
          },
        ],
        cardFiles: ["cards.json"],
        boardFile: "board.json",
        rulesEntry: "rules.ts",
      },
      board: { layoutMode: "ffa_ring", cardZones: [] },
      catalog: {
        packId: "stride-pack",
        packVersion: "1.0.0",
        cards: {
          F1: {
            cardId: "F1",
            setId: "S",
            name: { en: "F1" },
            cardType: "unit",
            colors: ["red"],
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
          packId: "stride-pack",
          packVersion: "1.0.0",
          boardTopology: { layoutMode: "ffa_ring", cardZones: [] },
          validateDeck: function() { return k.ok(true); },
          createInitialState: function() { return k.ok({ step: 0, active: 0 }); },
          dispatch: function(state) {
            var next = { step: state.step + 1, active: (state.active + 1) % 2 };
            return k.ok({ state: next, events: [], gameOver: null });
          },
          projectForSeat: function(state, viewer) {
            return {
              protocolVersion: k.PLATFORM_PROTOCOL_VERSION,
              matchId: "m-stride",
              packId: "stride-pack",
              revision: state.step, phase: "main", viewer: viewer,
              seats: [0, 1].map(function(i) { return { seatIndex: i, playerId: "u" + i, eliminated: false }; }),
              turn: { activeSeats: [state.active], turnDirection: "clockwise", prioritySeats: [state.active] },
              topology: { layoutMode: "ffa_ring", cardZones: [] }, zones: [], combat: null,
              recentEvents: [], legalActions: null, gameOver: null
            };
          },
          queryLegalActions: function() { return null; },
          extractClockFacts: function(state) {
            return { terminal: false, turnNumber: state.step + 1, turnOwnerSeats: [state.active], decisionSeats: [], turnClockRunning: true, decisionClockRunning: false };
          }
        };
      `,
    });
    const spPack = loadPack(h.nk, "stride-pack");
    const spFmt = getFormatOrThrow(spPack, "fmt-1v1");
    const spSeed = {
      matchId: "m-stride",
      packId: "stride-pack",
      packVersion: "1.0.0",
      formatId: "fmt-1v1",
      randomSeed: "s-stride",
      seats: [
        { seatIndex: 0, playerId: "u0", displayName: "P0", deck: fastDeck },
        { seatIndex: 1, playerId: "u1", displayName: "P1", deck: fastDeck },
      ],
    };
    const spAuthRes = AuthorityOwner.create({
      module: spPack.module,
      seed: spSeed,
      format: spFmt.format,
      catalog: spFmt.effectiveCatalog,
      catalogAlreadyOverridden: true,
      membership: [
        { userId: "u0", seatIndex: 0 },
        { userId: "u1", seatIndex: 1 },
      ],
    });
    assert.equal(spAuthRes.ok, true);
    if (!spAuthRes.ok) throw new Error("stride init failed");
    for (let s = 0; s < 160; s++) {
      spAuthRes.value.dispatch(`u${s % 2}`, {
        protocolVersion: PLATFORM_PROTOCOL_VERSION,
        matchId: "m-stride",
        requestId: `sr-${s}`,
        expectedRevision: s,
        intent: { kind: "step" },
      });
    }
    const strideReplay: ReplayRecord = {
      schema: "tcg-replay-1",
      replayId: "rep-stride-160",
      packId: "stride-pack",
      packVersion: "1.0.0",
      formatId: "fmt-1v1",
      recordedAtMs: 50_000,
      seed: spSeed,
      actions: spAuthRes.value.getActionLog(),
      gameOver: { reason: "ko", winningSeats: [0], losingSeats: [1] },
    };
    saveMatchReplay(h.nk, strideReplay, ["u0", "u1"]);
    assert.equal(CHECKPOINT_BUCKET_STRIDE, 64);

    // Populate forward bucket b1 (completedActions ~ 120) -> scrub back to 40 (populates b0) -> jump to 130 (hits b1!)
    buildMatchReplayFrames(
      h.nk,
      "u0",
      "rep-stride-160",
      { kind: "seat", seatIndex: 0 },
      { startStep: 110, maxFrames: 10 },
    );
    const hitsBeforeBack = getReplayCheckpointCacheStats().hits;
    buildMatchReplayFrames(
      h.nk,
      "u0",
      "rep-stride-160",
      { kind: "seat", seatIndex: 0 },
      { startStep: 40, maxFrames: 10 },
    );
    buildMatchReplayFrames(
      h.nk,
      "u0",
      "rep-stride-160",
      { kind: "seat", seatIndex: 0 },
      { startStep: 130, maxFrames: 10 },
    );
    assert.ok(getReplayCheckpointCacheStats().hits > hitsBeforeBack);

    // Page 1 (startStep = 0) -> Page 2 (startStep = 2) hits b0
    const hitsBeforePage0 = getReplayCheckpointCacheStats().hits;
    const p1 = buildMatchReplayFrames(
      h.nk,
      "u0",
      "rep-stride-160",
      { kind: "seat", seatIndex: 0 },
      { startStep: 0, maxFrames: 2 },
    );
    const p2 = buildMatchReplayFrames(
      h.nk,
      "u0",
      "rep-stride-160",
      { kind: "seat", seatIndex: 0 },
      { startStep: 2, maxFrames: 2 },
    );
    assert.equal(p1.frames.length, 2);
    assert.equal(p2.frames.length, 2);
    assert.ok(getReplayCheckpointCacheStats().hits > hitsBeforePage0);

    // 3. saveMatchReplay enforces isIdentifier(160) & replayTooLargeRejections counter
    for (const badRepId of ["bad id!", "r".repeat(161)]) {
      assert.throws(
        () =>
          saveMatchReplay(
            h.nk,
            { ...strideReplay, replayId: badRepId, actions: [] },
            ["u0", "u1"],
          ),
        /INVALID_REPLAY_ID/,
      );
    }
    const bigActions = Array.from(
      { length: MAX_REPLAY_ACTIONS + 1 },
      () => strideReplay.actions[0]!,
    );
    assert.throws(
      () =>
        saveMatchReplay(
          h.nk,
          {
            ...strideReplay,
            replayId: "rep-too-many-actions",
            actions: bigActions,
          },
          ["u0", "u1"],
        ),
      /REPLAY_TOO_LARGE/,
    );
    assert.ok(MAX_REPLAY_BYTES === 1024 * 1024);
    assert.equal(getReplayServiceMetrics().replayTooLargeRejections, 1);

    // 4. Health & Prometheus metrics forward packClientBytes, casExhaustions, replayTooLargeRejections, and tcg_rpc_errors_total
    const origRead = h.nk.storageRead;
    h.nk.storageRead = () => {
      throw new Error("boom");
    };
    const internalOut = JSON.parse(
      rpcDeckList(
        createMockContext({ userId: "u0" }),
        logger,
        h.nk,
        "{}",
      ) as string,
    ) as { ok: boolean; error: string };
    h.nk.storageRead = origRead;
    assert.equal(internalOut.error, "INTERNAL_ERROR");

    const health = JSON.parse(
      rpcHealth(createMockContext(), logger, h.nk, "") as string,
    ) as {
      ok: boolean;
      value: {
        caches: { packClientBytes: number };
        metrics: { casExhaustions: number; replayTooLargeRejections: number };
      };
    };
    assert.ok(health.value.caches.packClientBytes > 0);
    assert.equal(health.value.metrics.casExhaustions, 0);
    assert.equal(health.value.metrics.replayTooLargeRejections, 1);

    const prom = rpcMetrics(createMockContext(), logger, h.nk, "") as string;
    for (const expected of [
      "tcg_pack_client_bytes ",
      "tcg_cas_exhaustions_total 0",
      "tcg_replay_too_large_rejections_total 1",
      'tcg_rpc_errors_total{kind="client"} 2',
      'tcg_rpc_errors_total{kind="internal"} 1',
    ]) {
      assert.equal(prom.includes(expected), true, expected);
    }
  });
});
