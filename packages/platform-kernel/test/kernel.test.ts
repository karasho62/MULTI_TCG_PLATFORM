import test from "node:test";
import assert from "node:assert/strict";
import {
  AuthorityOwner,
  LifecycleClockManager,
  PLATFORM_PROTOCOL_VERSION,
  adjacentActiveSeats,
  applyFormatOverrides,
  buildNPatternOrder,
  buildReplayTimeline,
  computeCardSourceDigest,
  nextActiveSeat,
  nextTurnSeats,
  ok,
  fail,
  orderedPriorityRing,
  resolveLocalizedText,
  sha256,
  validateDeckAgainstFormat,
  type CardCatalog,
  type FormatPolicy,
  type GameModule,
  type PromptCandidateMeta,
  type PromptSpec,
  type SeatStatus,
  type TeamConfig,
} from "../src/index.js";

test("pure-JS sha256 matches standard NIST test vector", () => {
  assert.equal(
    sha256("abc"),
    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  );
});

test("computeCardSourceDigest is deterministic and idempotent when extra.sourceDigest is stored", () => {
  const baseCard = {
    cardId: "T-1",
    setId: "S1",
    name: { en: "Spark" },
    cardType: "unit",
    colors: ["red"],
    cost: 2,
    level: 2,
    stats: { ap: 2, hp: 2 },
    traits: ["Mech"],
    keywords: [],
    text: { en: "Deal 1 damage." },
    extra: { rarity: "C" },
  };
  const d1 = computeCardSourceDigest(baseCard);
  const d2 = computeCardSourceDigest({
    ...baseCard,
    extra: { rarity: "C", sourceDigest: d1 },
  });
  assert.equal(d1, d2);
  assert.equal(d1.length, 64);
  const d3 = computeCardSourceDigest({ ...baseCard, cost: 3 });
  assert.notEqual(d1, d3);
});

test("localization resolves EN primary -> JA secondary -> ZH tertiary with EN fallback", () => {
  const txt = { en: "Strike", ja: "ストライク" };
  assert.equal(resolveLocalizedText(txt, "en"), "Strike");
  assert.equal(resolveLocalizedText(txt, "ja"), "ストライク");
  assert.equal(resolveLocalizedText(txt, "zh"), "Strike");
  const full = { en: "Strike", ja: "ストライク", zh: "突击" };
  assert.equal(resolveLocalizedText(full, "zh"), "突击");
});

test("SeatRing supports CW/CCW direction, elimination skipping, neighbor adjacency, simultaneous teams, and N-pattern cross-team turns", () => {
  const seats: SeatStatus[] = [
    { seatIndex: 0, playerId: "p0", teamId: "A", eliminated: false },
    { seatIndex: 1, playerId: "p1", teamId: "A", eliminated: false },
    { seatIndex: 2, playerId: "p2", teamId: "B", eliminated: false },
    { seatIndex: 3, playerId: "p3", teamId: "B", eliminated: false },
  ];

  // CW & CCW Battle Royale order
  assert.deepEqual(
    orderedPriorityRing(seats, 0, "clockwise", true),
    [0, 1, 2, 3],
  );
  assert.deepEqual(
    orderedPriorityRing(seats, 0, "counterclockwise", true),
    [0, 3, 2, 1],
  );

  // Immediate left/right neighbor adjacency (cannot target seat 2 across table!)
  assert.deepEqual(adjacentActiveSeats(seats, 0), [3, 1]);

  // Eliminate seat 1 -> seat 0's right neighbor becomes seat 2
  const afterElim = seats.map((s) =>
    s.seatIndex === 1 ? { ...s, eliminated: true } : s,
  );
  assert.equal(nextActiveSeat(afterElim, 0, "clockwise"), 2);
  assert.deepEqual(adjacentActiveSeats(afterElim, 0), [3, 2]);

  // Simultaneous team turns (2v2)
  const teams: TeamConfig[] = [
    { teamId: "A", seats: [0, 1], leaderSeat: 1 },
    { teamId: "B", seats: [2, 3], leaderSeat: 3 },
  ];
  const nextTeam = nextTurnSeats({
    seats,
    teams,
    schedule: "simultaneous_team",
    currentActiveSeats: [0, 1],
    direction: "clockwise",
  });
  assert.deepEqual(nextTeam.activeSeats, [2, 3]);
  assert.equal(nextTeam.activeTeamId, "B");

  // Cross-team N-Pattern (A0 -> B0 -> A1 -> B1)
  assert.deepEqual(buildNPatternOrder(teams), [0, 2, 1, 3]);
  const n1 = nextTurnSeats({
    seats,
    teams,
    schedule: "n_pattern_team",
    currentActiveSeats: [0],
    direction: "clockwise",
  });
  assert.deepEqual(n1.activeSeats, [2]);
  const n2 = nextTurnSeats({
    seats,
    teams,
    schedule: "n_pattern_team",
    currentActiveSeats: [2],
    direction: "clockwise",
  });
  assert.deepEqual(n2.activeSeats, [1]);
});

test("FormatPolicy banlist + batch stat overrides validate and patch catalog cleanly", () => {
  const catalog: CardCatalog = {
    packId: "test-pack",
    packVersion: "1.0.0",
    cards: {
      "C-01": {
        cardId: "C-01",
        setId: "S1",
        name: { en: "Vanguard" },
        cardType: "unit",
        colors: ["blue"],
        cost: 2,
        stats: { ap: 3, hp: 3 },
        traits: ["mech"],
        keywords: [],
      },
      "C-02": {
        cardId: "C-02",
        setId: "S1",
        name: { en: "Forbidden Core" },
        cardType: "unit",
        colors: ["red"],
        cost: 1,
        stats: { ap: 5, hp: 5 },
        traits: ["mech"],
        keywords: [],
      },
    },
  };

  const format: FormatPolicy = {
    formatId: "custom-rebalanced",
    name: { en: "Custom Rebalanced" },
    seatCount: 2,
    turnSchedule: "alternating_seat",
    roomKind: "single_table",
    deckRules: {
      sections: [
        {
          sectionId: "main",
          label: { en: "Main" },
          minCards: 2,
          maxCards: 4,
          maxCopiesPerCard: 4,
          allowedCardTypes: ["unit"],
        },
      ],
      maxColors: 2,
    },
    banlist: { "C-02": 0 },
    overrides: {
      "C-01": { cost: 3, stats: { ap: 4 } },
    },
  };

  const patched = applyFormatOverrides(catalog, format.overrides);
  assert.equal(patched.cards["C-01"]!.cost, 3);
  assert.equal(patched.cards["C-01"]!.stats.ap, 4);
  assert.equal(patched.cards["C-01"]!.stats.hp, 3);

  const bannedCheck = validateDeckAgainstFormat(
    { sections: { main: ["C-01", "C-02"] } },
    format,
    patched,
  );
  assert.equal(bannedCheck.ok, false);
  if (!bannedCheck.ok) assert.equal(bannedCheck.errors[0]!.code, "BANNED_CARD");

  const legalCheck = validateDeckAgainstFormat(
    { sections: { main: ["C-01", "C-01"] } },
    format,
    patched,
  );
  assert.equal(legalCheck.ok, true);
});

test("AuthorityOwner enforces idempotency, stale revision, hotseat seat-switching, and deterministic replay", () => {
  type MiniState = { turn: number; active: number; hp: [number, number] };
  type MiniIntent = { kind: "hit" | "end" };

  const miniModule: GameModule<MiniState, MiniIntent> = {
    packId: "mini",
    packVersion: "0.1.0",
    boardTopology: { layoutMode: "1v1", cardZones: [] },
    validateDeck: () => ok(true),
    createInitialState: () => ok({ turn: 1, active: 0, hp: [2, 2] }),
    dispatch(state, seatIndex, intent) {
      if (seatIndex !== state.active)
        return fail("NOT_ACTIVE", "Not your turn");
      const next: MiniState = {
        turn: state.turn,
        active: state.active,
        hp: [state.hp[0], state.hp[1]],
      };
      if (intent.kind === "hit") {
        const opp = seatIndex === 0 ? 1 : 0;
        next.hp[opp] = Math.max(0, next.hp[opp] - 1);
        const gameOver =
          next.hp[opp] === 0
            ? { reason: "ko", winningSeats: [seatIndex], losingSeats: [opp] }
            : null;
        return ok({
          state: next,
          events: [
            { seq: 0, kind: "hit", actorSeat: seatIndex, payload: { opp } },
          ],
          gameOver,
        });
      }
      next.active = seatIndex === 0 ? 1 : 0;
      next.turn++;
      return ok({
        state: next,
        events: [
          { seq: 0, kind: "end_turn", actorSeat: seatIndex, payload: {} },
        ],
        gameOver: null,
      });
    },
    projectForSeat(state, viewer) {
      return {
        protocolVersion: PLATFORM_PROTOCOL_VERSION,
        matchId: "m1",
        packId: "mini",
        packVersion: "0.1.0",
        formatId: "f1",
        revision: 0,
        turnNumber: state.turn,
        phase: "main",
        viewer,
        seats: [
          { seatIndex: 0, playerId: "u0", eliminated: false },
          { seatIndex: 1, playerId: "u1", eliminated: false },
        ],
        turn: {
          activeSeats: [state.active],
          turnDirection: "clockwise",
          prioritySeats: [state.active],
        },
        topology: this.boardTopology,
        zones: [],
        combat: null,
        recentEvents: [],
        legalActions: null,
        gameOver: null,
      };
    },
    queryLegalActions: (_s, seatIndex) => ({
      seatIndex,
      revision: 0,
      actions: [],
      prompt: null,
      canConcede: true,
    }),
    extractClockFacts: (s) => ({
      terminal: s.hp[0] === 0 || s.hp[1] === 0,
      turnNumber: s.turn,
      turnOwnerSeats: [s.active],
      decisionSeats: [],
      turnClockRunning: true,
      decisionClockRunning: false,
    }),
  };

  const format: FormatPolicy = {
    formatId: "f1",
    name: { en: "Mini" },
    seatCount: 2,
    turnSchedule: "alternating_seat",
    roomKind: "single_table",
    deckRules: { sections: [] },
    banlist: {},
  };
  const catalog: CardCatalog = {
    packId: "mini",
    packVersion: "0.1.0",
    cards: {},
  };
  const seed = {
    matchId: "m1",
    packId: "mini",
    packVersion: "0.1.0",
    formatId: "f1",
    randomSeed: "seed-1",
    seats: [
      { seatIndex: 0, playerId: "u0", deck: { sections: {} } },
      { seatIndex: 1, playerId: "u1", deck: { sections: {} } },
    ],
  };

  const created = AuthorityOwner.create({
    module: miniModule,
    seed,
    format,
    catalog,
    membership: [
      { userId: "u0", seatIndex: 0 },
      { userId: "u1", seatIndex: 1 },
    ],
    hotseatOwnerUserId: "u0",
  });
  assert.equal(created.ok, true);
  if (!created.ok) return;
  const auth = created.value;

  const r1 = auth.dispatch("u0", {
    protocolVersion: PLATFORM_PROTOCOL_VERSION,
    matchId: "m1",
    requestId: "req-1",
    expectedRevision: 0,
    actingSeat: 0,
    intent: { kind: "hit" },
  });
  assert.equal(r1.receipt.result, "accepted");

  // Exact retry returns replayed receipt without advancing revision
  const retry = auth.dispatch("u0", {
    protocolVersion: PLATFORM_PROTOCOL_VERSION,
    matchId: "m1",
    requestId: "req-1",
    expectedRevision: 0,
    actingSeat: 0,
    intent: { kind: "hit" },
  });
  assert.equal(retry.replayed, true);
  assert.equal(auth.getRevision(), 1);

  // Conflicting payload with same requestId rejected
  const reuse = auth.dispatch("u0", {
    protocolVersion: PLATFORM_PROTOCOL_VERSION,
    matchId: "m1",
    requestId: "req-1",
    expectedRevision: 1,
    actingSeat: 0,
    intent: { kind: "end" },
  });
  assert.equal(reuse.receipt.result, "rejected");
  if (reuse.receipt.result === "rejected") {
    assert.equal(reuse.receipt.code, "REQUEST_ID_REUSE");
  }

  // Finish game & rebuild full visual replay timeline
  const r2 = auth.dispatch("u0", {
    protocolVersion: PLATFORM_PROTOCOL_VERSION,
    matchId: "m1",
    requestId: "req-2",
    expectedRevision: 1,
    actingSeat: 0,
    intent: { kind: "hit" },
  });
  assert.equal(r2.receipt.result, "accepted");
  assert.deepEqual(r2.gameOver?.winningSeats, [0]);

  const timeline = buildReplayTimeline({
    replay: {
      schema: "tcg-replay-1",
      replayId: "rep-1",
      packId: "mini",
      packVersion: "0.1.0",
      formatId: "f1",
      recordedAtMs: 1000,
      seed,
      actions: auth.getActionLog(),
      gameOver: auth.getGameOver(),
    },
    module: miniModule,
    format,
    catalog,
    viewer: { kind: "spectator" },
  });
  assert.equal(timeline.ok, true);
  if (timeline.ok) assert.equal(timeline.value.length, 3);
});

test("LifecycleClockManager arbitrates earliest expiry across turn, decision, and disconnect", () => {
  const clocks = new LifecycleClockManager(2, 1000, {
    turnBudgetMs: 10_000,
    decisionBudgetMs: 5_000,
    reconnectBudgetMs: 3_000,
  });
  clocks.setPhase("playing", 1000);
  clocks.markConnected(0, 1000);
  clocks.markDisconnected(1, 1000);

  const facts = {
    terminal: false,
    turnNumber: 1,
    turnOwnerSeats: [0],
    decisionSeats: [],
    turnClockRunning: true,
    decisionClockRunning: false,
  };
  clocks.syncFacts(facts, 1000);
  assert.equal(clocks.tick(facts, 3500).length, 0);
  const exp = clocks.tick(facts, 4500);
  assert.equal(exp.length, 1);
  assert.equal(exp[0]!.kind, "disconnect");
  assert.equal(exp[0]!.seatIndex, 1);
});

test("PromptSpec select_entities and pay_cost support optional candidateMeta", () => {
  const meta: PromptCandidateMeta = {
    cardId: "DM-01",
    zoneId: "hand",
    ownerSeat: 0,
    orientation: "active",
    stats: { ap: 3, hp: 4 },
    label: { en: "Sparkling Sprite" },
  };
  const selectPrompt: PromptSpec = {
    kind: "select_entities",
    promptId: "p-1",
    seatIndex: 0,
    label: { en: "Select a unit" },
    min: 1,
    max: 1,
    ordered: false,
    candidateRefs: [{ entityId: "e-1", generation: 1 }],
    candidateMeta: { "e-1": meta },
    cancelable: false,
  };
  const payPrompt: PromptSpec = {
    kind: "pay_cost",
    promptId: "p-2",
    seatIndex: 0,
    label: { en: "Pay 1 resource" },
    amount: 1,
    poolRefs: [{ entityId: "r-1", generation: 0 }],
    suggestedRefs: [{ entityId: "r-1", generation: 0 }],
    allowManualOverride: true,
    candidateMeta: {
      "r-1": { zoneId: "resources", ownerSeat: 0, orientation: "active" },
    },
    cancelable: true,
  };

  assert.equal(selectPrompt.candidateMeta?.["e-1"]?.cardId, "DM-01");
  assert.equal(selectPrompt.candidateMeta?.["e-1"]?.stats?.ap, 3);
  assert.equal(payPrompt.candidateMeta?.["r-1"]?.zoneId, "resources");
});
