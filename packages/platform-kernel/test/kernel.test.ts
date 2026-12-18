import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { expandReplayTimelineChunk as expandReplaySubpath } from "@tcg/platform-kernel/replay";
import {
  AuthorityOwner,
  clone,
  canonicalJson,
  expandReplayTimelineChunk,
  isEntityRef,
  isPlainObject,
  validateBoundedJsonValue,
  parseWireIntentEnvelope,
  validateSeatRing,
  validateFormatSeatRing,
  disposeReplayCheckpoint,
  redactReplayRecord,
  validateParsedJsonBounds,
  chooseDefaultBotAction,
  MAX_INPUT_BYTES,
  MAX_REJECTED_LEDGER_RECORDS,
  MAX_REPLAY_ACTIONS,
  PACK_CATALOG_SCHEMA,
  PROJECTION_SCHEMA,
  utf8ByteLength,
  type DiagnosticError,
  type KernelErrorCode,
  type ReplayFrame,
  type ReplayRecord,
  type WireIntentEnvelope,
  type ClockFacts,
  LifecycleClockManager,
  PLATFORM_PROTOCOL_VERSION,
  adjacentActiveSeats,
  applyFormatOverrides,
  buildNPatternOrder,
  buildReplayTimeline,
  buildReplayTimelineChunk,
  computeCardSourceDigest,
  createRejectedReceipt,
  nextActiveSeat,
  nextTurnSeats,
  ok,
  fail,
  orderedPriorityRing,
  resolveLocalizedText,
  sha256,
  sha256FirstUint32,
  validateDeckAgainstFormat,
  type CardCatalog,
  type FormatPolicy,
  type GameModule,
  type PromptCandidateMeta,
  type PromptSpec,
  type ReplayCheckpoint,
  type ReplayTimelineChunk,
  type SeatStatus,
  type TeamConfig,
  type Outcome,
  type RecipientProjection,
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

function deckFixture() {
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

  return { catalog, format };
}
test("FormatPolicy banlist + batch stat overrides validate and patch catalog cleanly", () => {
  const { catalog, format } = deckFixture();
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

function miniFixture() {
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
    projectForSeat(state, viewer, ctx) {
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
        legalActions: this.queryLegalActions(state, 0, ctx),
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

  return { miniModule, seed, format, catalog };
}
test("AuthorityOwner enforces idempotency, stale revision, hotseat seat-switching, and deterministic replay", () => {
  const { miniModule, seed, format, catalog } = miniFixture();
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

test("JSON cloning preserves prototype keys and canonical encoding tracks ancestors", () => {
  const copy = clone(JSON.parse('{"__proto__":{"x":1}}'));
  assert.equal(Object.getPrototypeOf(copy), Object.prototype);
  assert.equal(copy.x, undefined);
  assert.deepEqual(copy.__proto__, { x: 1 });
  const shared = { x: 1 };
  assert.equal(
    canonicalJson([
      undefined,
      () => 1,
      Symbol(),
      { x: undefined },
      shared,
      shared,
    ]),
    '[null,null,null,{},{"x":1},{"x":1}]',
  );
  const cycle: unknown[] = [];
  cycle.push(cycle);
  assert.throws(() => canonicalJson(cycle), TypeError);
  for (const value of [cycle, Infinity, NaN, new Date(), () => 0, Symbol(), 1n])
    assert.deepEqual(validateBoundedJsonValue(value), {
      ok: false,
      code: "INVALID_JSON",
    });
  assert.equal(validateBoundedJsonValue([shared, shared], 2, 5).ok, true);
  assert.deepEqual(validateBoundedJsonValue([shared, shared], 2, 4), {
    ok: false,
    code: "INPUT_LIMIT",
  });
  assert.ok(isEntityRef({ entityId: "TST-01", generation: 0 }));
  assert.ok(!isEntityRef({ entityId: "TST-01", generation: -1 }));
});

function request(
  requestId: string,
  expectedRevision = 0,
  actingSeat = 0,
): WireIntentEnvelope {
  return {
    protocolVersion: PLATFORM_PROTOCOL_VERSION,
    matchId: "m1",
    requestId,
    expectedRevision,
    actingSeat,
    intent: { kind: "hit", optionId: "TST-01", payload: { private: true } },
  };
}

test("undefined is omitted only for object properties", () => {
  assert.deepEqual(clone({ ["__proto__"]: undefined }), {});
  const parsed = parseWireIntentEnvelope({
    ...request("optional"),
    actingSeat: undefined,
    intent: { kind: "hit", opt: undefined },
  });
  assert.ok(parsed.ok);
  for (const value of [undefined, [undefined]]) {
    assert.deepEqual(validateBoundedJsonValue(value), {
      ok: false,
      code: "INVALID_JSON",
    });
  }
});

test("pre-parsed envelopes enforce JSON, depth, value and UTF-8 bounds", () => {
  const hidden = Object.defineProperty(request("hidden"), "intent", {
    enumerable: false,
    value: { payload: Infinity },
  });
  assert.equal(parseWireIntentEnvelope(hidden).ok, false);
  let nested: unknown = 0;
  for (let i = 0; i < 33; i++) nested = [nested];
  for (const [payload, code] of [
    [nested, "INPUT_LIMIT"],
    ["界".repeat(50000), "INPUT_LIMIT"],
    [Array(16384).fill(0), "INPUT_LIMIT"],
    [Infinity, "INVALID_JSON"],
  ] as const) {
    const res = parseWireIntentEnvelope({
      ...request("a"),
      intent: { payload },
    });
    assert.ok(!res.ok);
    assert.equal(res.code, code);
  }
});

test("printed provenance survives overrides and inherited card keys are ignored", () => {
  const { catalog, format } = deckFixture();
  const cards = catalog.cards;
  cards["TST-01"] = {
    ...cards["C-01"]!,
    cardId: "TST-01",
    extra: { sourceDigest: "original" },
  };
  cards["TST-02"] = { ...cards["C-02"]!, cardId: "TST-02" };
  const patched = applyFormatOverrides(catalog, {
    "TST-01": { extra: { sourceDigest: "changed", x: 2 } },
    "TST-02": { extra: { sourceDigest: "inject" } },
    ["constructor"]: { cost: 9 },
  });
  assert.deepEqual(patched.cards["TST-01"]!.extra, {
    sourceDigest: "original",
    x: 2,
  });
  assert.equal(patched.cards["TST-02"]!.extra?.sourceDigest, undefined);
  assert.equal(Object.hasOwn(patched.cards, "constructor"), false);
  const section = format.deckRules.sections[0]!;
  section.sectionId = "pool";
  format.deckRules.minColors = 2;
  const check = (id: string) =>
    validateDeckAgainstFormat(
      { sections: { pool: [id, "TST-02"] } },
      format,
      patched,
    );
  for (const types of [["unit"], []]) {
    section.allowedCardTypes = types;
    for (const key of ["constructor", "toString", "__proto__"]) {
      const res = check(key);
      assert.ok(!res.ok);
      assert.equal(res.errors[0]!.code, "UNKNOWN_CARD");
    }
  }
  assert.ok(check("TST-01").ok);
  assert.ok(!check("TST-02").ok);
});

test("sparse seat positions, reverse team order and invalid rings", () => {
  const seats = [8, 4, 6, 2].map((seatIndex) => ({
    seatIndex,
    eliminated: false,
    playerId: String(seatIndex),
  }));
  const teams = [
    { teamId: "a", seats: [4, 8], leaderSeat: 4 },
    { teamId: "b", seats: [2, 6], leaderSeat: 6 },
  ];
  assert.ok(validateSeatRing(seats, teams).ok);
  for (const ring of [[], [{ seatIndex: -1 }], [...seats, seats[0]!]])
    assert.ok(!validateSeatRing(ring).ok);
  for (const ids of [[], [4, 4], [4, 99], [8], [4, 2]])
    assert.ok(
      !validateSeatRing(seats, [{ ...teams[0]!, seats: ids }, teams[1]!]).ok,
    );
  assert.equal(nextActiveSeat(seats, 4), 6);
  assert.deepEqual(orderedPriorityRing(seats, 6), [6, 2, 8, 4]);
  assert.deepEqual(orderedPriorityRing(seats, 1), []);
  assert.equal(nextActiveSeat([], 0), null);
  const params = {
    seats,
    teams,
    currentActiveSeats: [4],
    direction: "counterclockwise",
    schedule: "n_pattern_team",
  } as const;
  assert.deepEqual(nextTurnSeats(params).activeSeats, [6]);
  assert.deepEqual(
    nextTurnSeats({ ...params, schedule: "simultaneous_team" }).activeSeats,
    [2, 6],
  );
  assert.deepEqual(nextTurnSeats({ ...params, teams: [] }).activeSeats, []);
  seats.forEach((s) => (s.eliminated = true));
  assert.deepEqual(nextTurnSeats(params).activeSeats, []);
  assert.equal(nextActiveSeat(seats, 4), null);
});

function scenario() {
  const { miniModule, seed, format, catalog } = miniFixture();
  seed.seats[1]!.playerId = "u0";
  return {
    module: miniModule,
    seed,
    format,
    catalog,
    hotseatOwnerUserId: "u0",
    membership: [{ userId: "u0", seatIndex: 0 }],
  };
}
function start(
  config: ReturnType<typeof scenario> & {
    maxLedgerRecords?: number;
    maxLedgerBytes?: number;
  },
) {
  const result = AuthorityOwner.create(config);
  assert.ok(result.ok);
  return result.value;
}
const spectator = { kind: "spectator" } as const;
test("ledger capacity failures leave state, outcome, events and replay intact", () => {
  for (const limits of [{ maxLedgerRecords: 1 }, { maxLedgerBytes: 1 }]) {
    const auth = start({ ...scenario(), ...limits });
    if (limits.maxLedgerRecords)
      assert.ok(auth.dispatch("u0", request("a")).changed);
    const snapshot = () => [
      auth.getRevision(),
      auth.project(spectator),
      auth.getActionLog(),
      auth.getAllEvents(),
      auth.getClockFacts(),
      auth.getGameOver(),
    ];
    const before = snapshot();
    const res = auth.dispatch("u0", request("b", auth.getRevision()));
    assert.ok(res.receipt.result === "rejected");
    assert.equal(res.receipt.code, "ADMISSION_CAPACITY_REACHED");
    assert.equal(res.changed, false);
    assert.deepEqual(res.events, []);
    assert.deepEqual(snapshot(), before);
  }
});
test("rejected requests are retryable, FIFO bounded and independent of accepted capacity", () => {
  const auth = start({ ...scenario(), maxLedgerRecords: 1 });
  const stale = request("stale", 2);
  const receipt = auth.dispatch("u0", stale).receipt;
  assert.ok(receipt.result === "rejected");
  assert.equal(receipt.code, "STALE_REVISION");
  receipt.code = "BUSY";
  assert.ok(auth.dispatch("u0", stale).replayed);
  const conflict = auth.dispatch("u0", request("stale")).receipt;
  assert.ok(conflict.result === "rejected");
  assert.equal(conflict.code, "REQUEST_ID_REUSE");
  for (let i = 0; i < MAX_REJECTED_LEDGER_RECORDS; i++)
    auth.dispatch("u0", request(String(i), 0, 1));
  assert.ok(auth.dispatch("u0", request("stale")).changed);
});
test("module exceptions cannot mutate state, leak details or keep authority busy", () => {
  const config = scenario();
  const dispatch = config.module.dispatch;
  config.module.dispatch = (state) => {
    state.turn = 99;
    throw new Error("secret");
  };
  config.module.concede = () => {
    throw new Error("secret");
  };
  const auth = start(config);
  for (const env of [request("a"), { ...request("b"), concede: true }]) {
    const res = auth.dispatch("u0", env);
    assert.ok(res.receipt.result === "rejected");
    assert.equal(res.receipt.code, "RULE_REJECTED");
    assert.ok(!res.receipt.message?.includes("secret"));
    assert.ok(auth.dispatch("u0", env).replayed);
  }
  assert.equal(auth.getRevision(), 0);
  assert.deepEqual(auth.getActionLog(), []);
  assert.equal(auth.project(spectator).turnNumber, 1);
  config.module.dispatch = dispatch;
  assert.ok(auth.dispatch("u0", request("c")).changed);
});

test("receipts, terminal outcomes, events and nested projections are isolated", () => {
  const auth = start(scenario());
  const res = auth.dispatch("u0", request("a"));
  assert.ok(res.receipt.result === "accepted");
  res.receipt.revision = 9;
  res.events[0]!.payload.opp = 9;
  const proj = auth.project({ kind: "seat", seatIndex: 0 });
  assert.equal(proj.legalActions?.revision, 1);
  assert.equal(auth.project(spectator).legalActions, null);
  proj.topology.cardZones.length = 3;
  assert.equal(auth.project(spectator).topology.cardZones.length, 0);
  assert.equal(auth.getAllEvents()[0]!.payload.opp, 1);
  const retry = auth.dispatch("u0", request("a")).receipt;
  assert.ok(retry.result === "accepted");
  assert.equal(retry.revision, 1);
  auth.dispatch("u0", request("b", 1)).gameOver!.winningSeats.pop();
  auth.dispatch("u0", request("c", 2)).gameOver!.winningSeats.pop();
  assert.deepEqual(auth.getGameOver()?.winningSeats, [0]);
});

function replayOf(auth: ReturnType<typeof start>): ReplayRecord {
  return {
    schema: "tcg-replay-1",
    replayId: "test",
    recordedAtMs: 10,
    seed: auth.seed,
    packId: auth.packId,
    packVersion: auth.packVersion,
    formatId: auth.format.formatId,
    actions: auth.getActionLog(),
    gameOver: auth.getGameOver(),
  };
}
test("forced termination is recorded once and overrides projections and clocks", () => {
  const config = scenario(),
    auth = start(config);
  const summary = { reason: "timeout", winningSeats: [1], losingSeats: [0] };
  const ev = auth.forceTerminal(summary, 10);
  summary.winningSeats.pop();
  ev.payload.reason = "changed";
  assert.deepEqual(
    auth.forceTerminal({ ...summary, reason: "other" }, 20),
    auth.getAllEvents()[0],
  );
  assert.equal(auth.getRevision(), 1);
  assert.equal(auth.getActionLog().length, 1);
  assert.equal(auth.getAllEvents().length, 1);
  const proj = auth.project(spectator);
  assert.equal(proj.phase, "terminal");
  assert.equal(proj.legalActions, null);
  assert.deepEqual(proj.gameOver?.winningSeats, [1]);
  const facts = auth.getClockFacts();
  assert.ok(
    facts.terminal && !facts.turnClockRunning && !facts.decisionClockRunning,
  );
  assert.deepEqual(facts.decisionSeats, []);
  const frames = buildReplayTimeline({
    ...config,
    replay: replayOf(auth),
    viewer: spectator,
  });
  assert.ok(frames.ok);
  assert.deepEqual(frames.value[1]!.projection, proj);
});

test("hotseat shared identity, private draws, team visibility and replay divergence", () => {
  const config = scenario();
  const original = config.module.dispatch;
  config.module.dispatch = (...args) => {
    const result = original(...args);
    if (result.ok)
      result.value.events.push(
        {
          seq: 0,
          kind: "card_drawn",
          payload: { cardId: "TST-01" },
          visibility: { kind: "seat", seatIndex: args[1] },
        },
        {
          seq: 0,
          kind: "team_draw",
          payload: {},
          visibility: { kind: "team", teamId: "a" },
        },
      );
    return result;
  };
  const project = config.module.projectForSeat;
  config.module.projectForSeat = function (...args) {
    const proj = project.apply(this, args);
    proj.recentEvents = [
      {
        kind: "card_drawn",
        seq: 1,
        payload: { cardId: "TST-02" },
        visibility: { kind: "seat", seatIndex: 1 },
      },
    ];
    proj.teams = [{ teamId: "a", seats: [1, 2], leaderSeat: 1 }];
    return proj;
  };
  const auth = start(config);
  const bad = auth.dispatch("u0", request("bad", 0, 3)).receipt;
  assert.ok(bad.result === "rejected");
  assert.equal(bad.code, "INVALID_REQUEST");
  assert.ok(
    auth.dispatch("u0", { ...request("a"), intent: { kind: "end" } }).changed,
  );
  assert.ok(auth.dispatch("u0", request("b", 1, 1)).changed);
  const replay = replayOf(auth);
  const params = { ...config, replay, viewer: spectator };
  for (const seatIndex of [-1, 0, 1, 2]) {
    const viewer =
      seatIndex < 0 ? spectator : { kind: "seat" as const, seatIndex };
    const frames = buildReplayTimeline({ ...params, viewer });
    assert.ok(frames.ok);
    assert.equal(
      frames.value[0]!.projection.recentEvents.length,
      seatIndex === 1 ? 1 : 0,
    );
    const act = frames.value[2]!.action!;
    assert.equal(
      act.events.length,
      seatIndex === 1 ? 3 : seatIndex === 2 ? 2 : 1,
    );
    assert.deepEqual(
      act.intent,
      seatIndex > 0 ? request("b").intent : { kind: "hit" },
    );
  }
  const full = buildReplayTimeline({ ...params, redactForViewer: false });
  assert.ok(full.ok);
  assert.deepEqual(full.value[2]!.action, replay.actions[1]);
  for (const field of ["packId", "packVersion", "formatId"]) {
    const res = buildReplayTimeline({
      ...params,
      replay: { ...replay, [field]: "wrong" },
    });
    assert.ok(!res.ok);
    assert.equal(res.errors[0]!.code, "REPLAY_MISMATCH");
  }
  for (const patch of [
    { revision: 9 },
    { events: [] },
    { seatIndex: 99 },
    null,
  ]) {
    const altered = clone(replay);
    if (patch) Object.assign(altered.actions[0]!, patch);
    else
      altered.gameOver = { reason: "wrong", winningSeats: [], losingSeats: [] };
    const res = buildReplayTimeline({ ...params, replay: altered });
    assert.ok(!res.ok);
    assert.equal(res.errors[0]!.code, "REPLAY_DIVERGENCE");
  }
});
test("seat membership uses sparse IDs during hotseat viewing and replay", () => {
  const config = scenario();
  config.seed.seats[0]!.seatIndex = 8;
  config.seed.seats[1]!.seatIndex = 8;
  assert.ok(!AuthorityOwner.create(config).ok);
  config.seed.seats[1]!.seatIndex = 4;
  config.module.createInitialState = () =>
    ok({ turn: 1, active: 8, hp: [2, 2] });
  const auth = start(config);
  assert.deepEqual(auth.projectForUser("u0", 4).viewer, {
    kind: "seat",
    seatIndex: 4,
  });
  const env = request("a");
  delete env.actingSeat;
  assert.ok(auth.dispatch("u0", env).changed);
  assert.ok(
    buildReplayTimeline({
      ...config,
      replay: replayOf(auth),
      viewer: spectator,
    }).ok,
  );
});
test("empty option prompt yields no bot decision", () => {
  const proj = start(scenario()).project({ kind: "seat", seatIndex: 0 });
  const legal = proj.legalActions!;
  legal.prompt = {
    kind: "choose_option",
    options: [],
    promptId: "p",
    seatIndex: 0,
    label: { en: "Choose" },
    cancelable: false,
  };
  assert.equal(chooseDefaultBotAction(proj, legal, "seed"), null);
});

const turnFacts: ClockFacts = {
  turnNumber: 1,
  turnOwnerSeats: [0],
  turnClockRunning: true,
  decisionSeats: [],
  decisionClockRunning: false,
  terminal: false,
};
test("delayed ticks arbitrate actual turn and disconnect times including ties", () => {
  for (const reconnectBudgetMs of [100, 200]) {
    const clock = new LifecycleClockManager(2, 0, {
      turnBudgetMs: 100,
      reconnectBudgetMs,
    });
    clock.markDisconnected(1, 0);
    clock.setPhase("playing", 0);
    clock.syncFacts(turnFacts, 0);
    clock.markConnected(0, 30);
    clock.syncFacts(turnFacts, 60);
    assert.equal(clock.snapshot(turnFacts, 60).seats[0]!.turnRemainingMs, 40);
    assert.deepEqual(clock.tick(turnFacts, 300), [
      ...(reconnectBudgetMs === 100
        ? [{ kind: "disconnect", expiredAtMs: 100, seatIndex: 1 }]
        : []),
      { kind: "turn", expiredAtMs: 100, seatIndex: 0 },
    ]);
  }
});
test("phase changes settle time and distinct decision IDs renew same-seat prompts", () => {
  const clock = new LifecycleClockManager(1, 0, {
    decisionBudgetMs: 100,
    turnBudgetMs: 100,
  });
  clock.setPhase("playing", 0);
  clock.syncFacts(turnFacts, 0);
  clock.setPhase("opening", 25);
  clock.setPhase("playing", 50);
  const facts = {
    ...turnFacts,
    decisionClockRunning: true,
    decisionSeats: [0],
    decisionId: "a",
  };
  clock.syncFacts(facts, 60);
  assert.equal(clock.snapshot(facts, 60).seats[0]!.turnRemainingMs, 65);
  clock.markDisconnected(0, 90);
  assert.equal(clock.snapshot(facts, 90).seats[0]!.decisionRemainingMs, 70);
  facts.decisionId = "b";
  clock.syncFacts(facts, 100);
  assert.deepEqual(clock.tick(facts, 199), []);
  assert.deepEqual(clock.tick(facts, 300), [
    { kind: "decision", expiredAtMs: 200, seatIndex: 0 },
  ]);
});

test("chunked replay matches full replay for 4-seat 150-action match, respects redaction, skipLegalActions, compactTopology, and maxBuildMs", () => {
  type State4 = { turn: number; active: number; scores: number[] };
  type Intent4 = { kind: "score" | "pass"; secret?: string };
  const mod4: GameModule<State4, Intent4> = {
    packId: "four-seat",
    packVersion: "1.0.0",
    boardTopology: { layoutMode: "ffa_ring", cardZones: [] },
    validateDeck: () => ok(true),
    createInitialState: () => ok({ turn: 1, active: 0, scores: [0, 0, 0, 0] }),
    dispatch(state, seatIndex, intent) {
      if (seatIndex !== state.active)
        return fail("NOT_ACTIVE", "Not active seat");
      const next: State4 = {
        turn: state.turn,
        active: (state.active + 1) % 4,
        scores: state.scores.slice(),
      };
      if (intent.kind === "score") {
        next.scores[seatIndex]! += 1;
      }
      if (next.active === 0) next.turn += 1;
      const done = next.turn > 38;
      return ok({
        state: next,
        events: [
          {
            seq: 0,
            kind: "turn_step",
            actorSeat: seatIndex,
            payload: { score: next.scores[seatIndex] },
            visibility: { kind: "public" },
          },
          {
            seq: 0,
            kind: "private_note",
            actorSeat: seatIndex,
            payload: { secret: intent.secret ?? "hidden" },
            visibility: { kind: "seat", seatIndex },
          },
        ],
        gameOver: done
          ? {
              reason: "rounds_complete",
              winningSeats: [0],
              losingSeats: [1, 2, 3],
            }
          : null,
      });
    },
    projectForSeat(state, viewer) {
      const seatIndex = viewer.kind === "seat" ? viewer.seatIndex : -1;
      return {
        protocolVersion: PLATFORM_PROTOCOL_VERSION,
        matchId: "m4",
        packId: "four-seat",
        packVersion: "1.0.0",
        formatId: "ffa4",
        revision: 0,
        turnNumber: state.turn,
        phase: "main",
        viewer,
        seats: [0, 1, 2, 3].map((i) => ({
          seatIndex: i,
          playerId: `u${i}`,
          eliminated: false,
        })),
        turn: {
          activeSeats: [state.active],
          turnDirection: "clockwise",
          prioritySeats: [state.active],
        },
        topology: { layoutMode: "ffa_ring", cardZones: [] },
        zones: [],
        combat: null,
        recentEvents: [],
        legalActions:
          seatIndex >= 0
            ? {
                seatIndex,
                revision: 0,
                actions: [
                  {
                    kind: "pass_or_advance",
                    actionId: "pass",
                    intentKind: "pass",
                    label: { en: "Pass" },
                  },
                ],
                prompt: null,
                canConcede: true,
              }
            : null,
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
      terminal: false,
      turnNumber: s.turn,
      turnOwnerSeats: [s.active],
      decisionSeats: [],
      turnClockRunning: true,
      decisionClockRunning: false,
    }),
  };

  const { catalog, format } = deckFixture();
  const format4: FormatPolicy = { ...format, formatId: "ffa4", seatCount: 4 };
  const overridden = applyFormatOverrides(catalog, format4.overrides);
  const seed = {
    matchId: "m4",
    packId: "four-seat",
    packVersion: "1.0.0",
    formatId: "ffa4",
    randomSeed: "s4",
    seats: [0, 1, 2, 3].map((i) => ({
      seatIndex: i,
      playerId: `u${i}`,
      deck: { sections: { main: ["C-01", "C-01"] } },
    })),
  };
  const membership = [0, 1, 2, 3].map((i) => ({
    userId: `u${i}`,
    seatIndex: i,
  }));
  const authRes = AuthorityOwner.create({
    module: mod4,
    seed,
    format: format4,
    catalog: overridden,
    catalogAlreadyOverridden: true,
    membership,
  });
  assert.ok(authRes.ok);
  const auth = authRes.value;
  assert.equal(
    auth.project({ kind: "seat", seatIndex: 0 }, { skipLegalActions: true })
      .legalActions,
    null,
  );

  for (let i = 0; i < 150; i++) {
    const seat = i % 4;
    const out = auth.dispatch(`u${seat}`, {
      protocolVersion: PLATFORM_PROTOCOL_VERSION,
      matchId: "m4",
      requestId: `req-${i}`,
      expectedRevision: i,
      actingSeat: seat,
      intent: {
        kind: i % 2 === 0 ? "score" : "pass",
        secret: `sec-${seat}-${i}`,
      },
    });
    assert.equal(out.receipt.result, "accepted");
  }
  const replay: ReplayRecord = {
    schema: "tcg-replay-1",
    replayId: "rep-4p-150",
    packId: mod4.packId,
    packVersion: mod4.packVersion,
    formatId: format4.formatId,
    recordedAtMs: 1000,
    seed,
    actions: auth.getActionLog(),
    gameOver: auth.getGameOver(),
  };
  assert.equal(replay.actions.length, 150);

  const viewer = { kind: "seat" as const, seatIndex: 2 };
  const full = buildReplayTimeline({
    replay,
    module: mod4,
    format: format4,
    catalog: overridden,
    catalogAlreadyOverridden: true,
    viewer,
  });
  assert.ok(full.ok);
  if (!full.ok) throw new Error("expected full replay");
  assert.equal(full.value.length, 151);

  const stitched: ReplayFrame[] = [];
  let cursor = 0;
  while (true) {
    const chunkRes = buildReplayTimelineChunk({
      replay,
      module: mod4,
      format: format4,
      catalog: overridden,
      catalogAlreadyOverridden: true,
      viewer,
      startStep: cursor,
      maxFrames: 40,
      includeLegalActions: false,
      omitFrameTopology: true,
    });
    assert.ok(chunkRes.ok);
    if (!chunkRes.ok) throw new Error("expected chunk replay");
    const chunk = chunkRes.value;
    assert.equal(chunk.totalFrames, 151);
    assert.ok(chunk.topology);
    for (const f of chunk.frames) {
      assert.equal("topology" in f.projection, false);
      assert.equal(f.projection.legalActions, null);
      // Reattach topology and check frame parity against full timeline
      const fullFrame: ReplayFrame = full.value[f.stepIndex]!;
      assert.equal(f.stepIndex, fullFrame.stepIndex);
      assert.equal(f.totalSteps, fullFrame.totalSteps);
      assert.deepEqual(f.action, fullFrame.action);
      assert.deepEqual(
        {
          ...f.projection,
          topology: chunk.topology,
          legalActions: fullFrame.projection.legalActions,
        },
        fullFrame.projection,
      );
      if (f.action) {
        if (f.action.seatIndex === 2) {
          assert.equal(f.action.events.length, 2);
          assert.equal(
            (f.action.intent as { secret?: string }).secret,
            `sec-2-${f.stepIndex - 1}`,
          );
        } else {
          assert.equal(f.action.events.length, 1);
          assert.equal("secret" in (f.action.intent ?? {}), false);
        }
      }
      stitched.push(f);
    }
    if (!chunk.truncated) {
      assert.equal(chunk.nextStartStep, 151);
      break;
    }
    cursor = chunk.nextStartStep;
  }
  assert.equal(stitched.length, 151);

  // maxBuildMs: 0 always emits at least 1 frame when startStep < totalFrames
  const timedOut = buildReplayTimelineChunk({
    replay,
    module: mod4,
    format: format4,
    catalog: overridden,
    catalogAlreadyOverridden: true,
    viewer,
    startStep: 50,
    maxFrames: 100,
    maxBuildMs: 0,
  });
  assert.ok(timedOut.ok);
  assert.equal(timedOut.value.frames.length, 1);
  assert.equal(timedOut.value.frames[0]!.stepIndex, 50);
  assert.equal(timedOut.value.truncated, true);
  assert.equal(timedOut.value.nextStartStep, 51);
});

test("practice bot scores passive play_or_act as 2, falls back to poolRefs on pay_cost, and cancels empty/insufficient cancelable prompts", () => {
  const proj = start(scenario()).project({ kind: "seat", seatIndex: 0 });
  const legal = proj.legalActions!;

  // Passive play_or_act intentKinds score 2 (preferred over pass_or_advance=1, below active=50+)
  for (const intentKind of [
    "pass",
    "end_turn",
    "end_phase",
    "decline",
    "skip",
  ]) {
    const decision = chooseDefaultBotAction(
      proj,
      {
        ...legal,
        prompt: null,
        actions: [
          {
            kind: "pass_or_advance",
            actionId: "adv",
            intentKind: "advance",
            label: { en: "Advance" },
          },
          {
            kind: "play_or_act",
            actionId: "passive",
            intentKind,
            label: { en: intentKind },
          },
        ],
      },
      "seed-passive",
    );
    assert.equal(decision?.intent.kind, intentKind);
  }
  const activeDecision = chooseDefaultBotAction(
    proj,
    {
      ...legal,
      prompt: null,
      actions: [
        {
          kind: "play_or_act",
          actionId: "passive",
          intentKind: "pass",
          label: { en: "Pass" },
        },
        {
          kind: "play_or_act",
          actionId: "act",
          intentKind: "custom_effect",
          label: { en: "Act" },
        },
      ],
    },
    "seed-active",
  );
  assert.equal(activeDecision?.intent.kind, "custom_effect");

  const r1 = { entityId: "R-1", generation: 0 };
  const r2 = { entityId: "R-2", generation: 0 };

  // pay_cost falls back to poolRefs.slice(0, amount) when suggestedRefs < amount
  const fallbackPay = chooseDefaultBotAction(
    proj,
    {
      ...legal,
      prompt: {
        kind: "pay_cost",
        promptId: "pay-1",
        seatIndex: 0,
        label: { en: "Pay" },
        amount: 2,
        poolRefs: [r1, r2],
        suggestedRefs: [r1],
        allowManualOverride: true,
        cancelable: false,
      },
    },
    "seed-pay",
  );
  assert.deepEqual(fallbackPay?.intent, {
    kind: "prompt_response",
    promptId: "pay-1",
    paymentRefs: [r1, r2],
  });

  // pay_cost insufficient poolRefs -> cancelled:true when cancelable, null otherwise
  const cancelPay = chooseDefaultBotAction(
    proj,
    {
      ...legal,
      prompt: {
        kind: "pay_cost",
        promptId: "pay-2",
        seatIndex: 0,
        label: { en: "Pay" },
        amount: 2,
        poolRefs: [r1],
        suggestedRefs: [],
        allowManualOverride: true,
        cancelable: true,
      },
    },
    "seed-pay-cancel",
  );
  assert.deepEqual(cancelPay?.intent, {
    kind: "prompt_response",
    promptId: "pay-2",
    cancelled: true,
  });

  // empty cancelable choose_option -> cancelled:true
  const cancelOpt = chooseDefaultBotAction(
    proj,
    {
      ...legal,
      prompt: {
        kind: "choose_option",
        promptId: "opt-1",
        seatIndex: 0,
        label: { en: "Choose" },
        options: [],
        cancelable: true,
      },
    },
    "seed-opt-cancel",
  );
  assert.deepEqual(cancelOpt?.intent, {
    kind: "prompt_response",
    promptId: "opt-1",
    cancelled: true,
  });

  // insufficient cancelable select_entities -> cancelled:true; non-cancelable -> null
  const cancelSel = chooseDefaultBotAction(
    proj,
    {
      ...legal,
      prompt: {
        kind: "select_entities",
        promptId: "sel-1",
        seatIndex: 0,
        label: { en: "Select" },
        min: 2,
        max: 2,
        ordered: false,
        candidateRefs: [r1],
        cancelable: true,
      },
    },
    "seed-sel-cancel",
  );
  assert.deepEqual(cancelSel?.intent, {
    kind: "prompt_response",
    promptId: "sel-1",
    cancelled: true,
  });
  assert.equal(
    chooseDefaultBotAction(
      proj,
      {
        ...legal,
        prompt: {
          kind: "select_entities",
          promptId: "sel-2",
          seatIndex: 0,
          label: { en: "Select" },
          min: 2,
          max: 2,
          ordered: false,
          candidateRefs: [r1],
          cancelable: false,
        },
      },
      "seed-sel-null",
    ),
    null,
  );
});

test("replayMode dispatchReplayStep isolates state mutations on rejection/exception and matches 300-action multi-viewer parity", () => {
  const config = scenario();
  const origDispatch = config.module.dispatch;
  let shouldThrow = true;
  config.module.dispatch = (state, seat, intent, ctx) => {
    if (shouldThrow) {
      state.turn = 999;
      if (intent.kind === "end") throw new Error("boom");
      return fail("BAD", "mutated before fail");
    }
    return origDispatch(state, seat, intent, ctx);
  };
  const res = AuthorityOwner.create({ ...config, replayMode: true });
  assert.ok(res.ok);
  if (!res.ok) return;
  const owner = res.value;
  const r1 = owner.dispatchReplayStep({
    seatIndex: 0,
    intent: { kind: "hit" },
    timestampMs: 1,
  });
  assert.equal(r1.ok, false);
  const r2 = owner.dispatchReplayStep({
    seatIndex: 0,
    intent: { kind: "end" },
    timestampMs: 2,
  });
  assert.equal(r2.ok, false);
  assert.equal(owner.getRevision(), 0);
  assert.equal(owner.project(spectator).turnNumber, 1);

  shouldThrow = false;
  const r3 = owner.dispatchReplayStep({
    seatIndex: 0,
    intent: { kind: "hit" },
    timestampMs: 3,
  });
  assert.ok(r3.ok);
  if (r3.ok) assert.equal(r3.value.revision, 1);

  // 4-seat 300-action replay parity across every seat + spectator viewer
  type State4 = { turn: number; active: number; scores: number[] };
  type Intent4 = { kind: "score" | "pass"; secret?: string };
  const mod4: GameModule<State4, Intent4> = {
    packId: "four-300",
    packVersion: "1.0.0",
    boardTopology: { layoutMode: "ffa_ring", cardZones: [] },
    validateDeck: () => ok(true),
    createInitialState: () => ok({ turn: 1, active: 0, scores: [0, 0, 0, 0] }),
    dispatch(state, seatIndex, intent) {
      if (seatIndex !== state.active) return fail("NOT_ACTIVE", "Wrong seat");
      const next: State4 = {
        turn: state.turn,
        active: (state.active + 1) % 4,
        scores: state.scores.slice(),
      };
      if (intent.kind === "score") next.scores[seatIndex]! += 1;
      if (next.active === 0) next.turn += 1;
      return ok({
        state: next,
        events: [
          {
            seq: 0,
            kind: "step",
            actorSeat: seatIndex,
            payload: { score: next.scores[seatIndex] },
            visibility: { kind: "public" },
          },
          {
            seq: 0,
            kind: "priv",
            actorSeat: seatIndex,
            payload: { secret: intent.secret ?? "x" },
            visibility: { kind: "seat", seatIndex },
          },
        ],
        gameOver:
          next.turn > 75
            ? { reason: "done", winningSeats: [0], losingSeats: [1, 2, 3] }
            : null,
      });
    },
    projectForSeat(state, viewer) {
      return {
        protocolVersion: PLATFORM_PROTOCOL_VERSION,
        matchId: "m4-300",
        packId: "four-300",
        packVersion: "1.0.0",
        formatId: "ffa4",
        revision: 0,
        turnNumber: state.turn,
        phase: "main",
        viewer,
        seats: [0, 1, 2, 3].map((i) => ({
          seatIndex: i,
          playerId: `u${i}`,
          eliminated: false,
        })),
        turn: {
          activeSeats: [state.active],
          turnDirection: "clockwise",
          prioritySeats: [state.active],
        },
        topology: { layoutMode: "ffa_ring", cardZones: [] },
        zones: [],
        combat: null,
        recentEvents: [],
        legalActions:
          viewer.kind === "seat"
            ? {
                seatIndex: viewer.seatIndex,
                revision: 0,
                actions: [],
                prompt: null,
                canConcede: true,
              }
            : null,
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
      terminal: false,
      turnNumber: s.turn,
      turnOwnerSeats: [s.active],
      decisionSeats: [],
      turnClockRunning: true,
      decisionClockRunning: false,
    }),
  };
  const { catalog, format } = deckFixture();
  const format4: FormatPolicy = { ...format, formatId: "ffa4", seatCount: 4 };
  const overridden = applyFormatOverrides(catalog, format4.overrides);
  const seed4 = {
    matchId: "m4-300",
    packId: "four-300",
    packVersion: "1.0.0",
    formatId: "ffa4",
    randomSeed: "s4-300",
    seats: [0, 1, 2, 3].map((i) => ({
      seatIndex: i,
      playerId: `u${i}`,
      deck: { sections: { main: ["C-01", "C-01"] } },
    })),
  };
  const auth4Res = AuthorityOwner.create({
    module: mod4,
    seed: seed4,
    format: format4,
    catalog: overridden,
    catalogAlreadyOverridden: true,
    membership: [0, 1, 2, 3].map((i) => ({ userId: `u${i}`, seatIndex: i })),
  });
  assert.ok(auth4Res.ok);
  if (!auth4Res.ok) return;
  const auth4 = auth4Res.value;
  for (let i = 0; i < 300; i++) {
    const seat = i % 4;
    const step = auth4.dispatch(`u${seat}`, {
      protocolVersion: PLATFORM_PROTOCOL_VERSION,
      matchId: "m4-300",
      requestId: `req-${i}`,
      expectedRevision: i,
      actingSeat: seat,
      intent: {
        kind: i % 2 === 0 ? "score" : "pass",
        secret: `s-${seat}-${i}`,
      },
    });
    assert.equal(step.receipt.result, "accepted");
  }
  const replay300: ReplayRecord = {
    schema: "tcg-replay-1",
    replayId: "rep-300",
    packId: mod4.packId,
    packVersion: mod4.packVersion,
    formatId: format4.formatId,
    recordedAtMs: 5000,
    seed: seed4,
    actions: auth4.getActionLog(),
    gameOver: auth4.getGameOver(),
  };
  assert.equal(replay300.actions.length, 300);

  const viewers = [
    spectator,
    ...[0, 1, 2, 3].map((seatIndex) => ({ kind: "seat" as const, seatIndex })),
  ];
  for (const v of viewers) {
    const full = buildReplayTimeline({
      replay: replay300,
      module: mod4,
      format: format4,
      catalog: overridden,
      catalogAlreadyOverridden: true,
      viewer: v,
    });
    assert.ok(full.ok);
    if (!full.ok) return;
    assert.equal(full.value.length, 301);

    let cursor = 0;
    let count = 0;
    while (true) {
      const chunkRes = buildReplayTimelineChunk({
        replay: replay300,
        module: mod4,
        format: format4,
        catalog: overridden,
        catalogAlreadyOverridden: true,
        viewer: v,
        startStep: cursor,
        maxFrames: 60,
        includeLegalActions: false,
        omitFrameTopology: true,
      });
      assert.ok(chunkRes.ok);
      if (!chunkRes.ok) return;
      const chunk = chunkRes.value;
      assert.equal(chunk.totalFrames, 301);
      for (const f of chunk.frames) {
        const expected: ReplayFrame = full.value[f.stepIndex]!;
        assert.deepEqual(f.action, expected.action);
        assert.deepEqual(
          {
            ...f.projection,
            topology: chunk.topology,
            legalActions: expected.projection.legalActions,
          },
          expected.projection,
        );
        count++;
      }
      if (!chunk.truncated) {
        assert.equal(chunk.nextStartStep, 301);
        break;
      }
      cursor = chunk.nextStartStep;
    }
    assert.equal(count, 301);
  }
});

test("high-action-count (500-action) chunked replay handles tail slices, past-end startStep, concede/terminate, and param validation", () => {
  const config = scenario();
  const auth = start(config);
  for (let i = 0; i < 499; i++) {
    const seat = i % 2;
    const res = auth.dispatch("u0", {
      protocolVersion: PLATFORM_PROTOCOL_VERSION,
      matchId: "m1",
      requestId: `h-${i}`,
      expectedRevision: i,
      actingSeat: seat,
      intent: { kind: "end" },
    });
    assert.equal(res.receipt.result, "accepted");
  }
  // 500th action: forceTerminal
  auth.forceTerminal(
    { reason: "timeout", winningSeats: [0], losingSeats: [1] },
    9999,
  );
  const replay: ReplayRecord = {
    schema: "tcg-replay-1",
    replayId: "rep-500",
    packId: auth.packId,
    packVersion: auth.packVersion,
    formatId: auth.format.formatId,
    recordedAtMs: 9999,
    seed: auth.seed,
    actions: auth.getActionLog(),
    gameOver: auth.getGameOver(),
  };
  assert.equal(replay.actions.length, 500);

  // Tail slice [490..500]
  const tail = buildReplayTimelineChunk({
    ...config,
    replay,
    viewer: spectator,
    startStep: 490,
    maxFrames: 50,
    omitFrameTopology: true,
  });
  assert.ok(tail.ok);
  if (!tail.ok) return;
  assert.equal(tail.value.totalFrames, 501);
  assert.equal(tail.value.frames.length, 11);
  assert.equal(tail.value.frames[0]!.stepIndex, 490);
  assert.equal(tail.value.frames[10]!.stepIndex, 500);
  assert.equal(tail.value.nextStartStep, 501);
  assert.equal(tail.value.truncated, false);
  assert.deepEqual(tail.value.frames[10]!.projection.gameOver, replay.gameOver);

  // Past-end startStep returns empty chunk without truncation
  for (const s of [501, 600]) {
    const pastEnd = buildReplayTimelineChunk({
      ...config,
      replay,
      viewer: spectator,
      startStep: s,
    });
    assert.ok(pastEnd.ok);
    if (!pastEnd.ok) return;
    assert.deepEqual(pastEnd.value.frames, []);
    assert.equal(pastEnd.value.truncated, false);
    assert.equal(pastEnd.value.nextStartStep, s);
  }

  // Invalid chunk params fail with INVALID_REPLAY_PARAMS
  for (const bad of [{ startStep: -1 }, { maxFrames: 0 }, { maxBuildMs: -1 }]) {
    const err = buildReplayTimelineChunk({
      ...config,
      replay,
      viewer: spectator,
      ...bad,
    });
    assert.equal(err.ok, false);
    if (!err.ok) assert.equal(err.errors[0]?.code, "INVALID_REPLAY_PARAMS");
  }

  // Divergent gameOver detected when terminal chunk completes
  const badGameOver: ReplayRecord = {
    ...replay,
    gameOver: { reason: "tampered", winningSeats: [1], losingSeats: [0] },
  };
  const div = buildReplayTimelineChunk({
    ...config,
    replay: badGameOver,
    viewer: spectator,
    startStep: 495,
    maxFrames: 10,
  });
  assert.equal(div.ok, false);
  if (!div.ok) assert.equal(div.errors[0]?.code, "REPLAY_DIVERGENCE");
});

test("LifecycleClockManager supports sparse seat indices across connect, disconnect, sync, and tick", () => {
  const clock = new LifecycleClockManager([2, 8], 0, {
    turnBudgetMs: 100,
    decisionBudgetMs: 50,
    reconnectBudgetMs: 120,
  });
  clock.markConnected(2, 0);
  clock.markConnected(8, 0);
  clock.setPhase("playing", 0);
  const sparseFacts: ClockFacts = {
    terminal: false,
    turnNumber: 1,
    turnOwnerSeats: [8],
    turnClockRunning: true,
    decisionSeats: [2],
    decisionClockRunning: true,
    decisionId: "d-1",
  };
  clock.syncFacts(sparseFacts, 0);
  clock.syncFacts(sparseFacts, 30);
  assert.equal(
    clock.snapshot(sparseFacts, 30).seats[0]!.decisionRemainingMs,
    20,
  );
  clock.markDisconnected(8, 30);
  assert.deepEqual(clock.tick(sparseFacts, 60), [
    { kind: "decision", seatIndex: 2, expiredAtMs: 50 },
  ]);
  const turnOnly: ClockFacts = {
    terminal: false,
    turnNumber: 1,
    turnOwnerSeats: [8],
    turnClockRunning: true,
    decisionSeats: [],
    decisionClockRunning: false,
  };
  clock.syncFacts(turnOnly, 60);
  assert.deepEqual(clock.tick(turnOnly, 200), [
    { kind: "disconnect", seatIndex: 8, expiredAtMs: 150 },
  ]);
});

test("applyFormatOverrides isolates overridden entries with copy-on-write and practice bot handles play_or_act requiresCost fallback and multi-target picks", () => {
  const { catalog } = deckFixture();
  catalog.cards["C-03"] = { ...catalog.cards["C-01"]!, cardId: "C-03" };
  assert.equal(applyFormatOverrides(catalog, {}), catalog);
  assert.equal(
    applyFormatOverrides(catalog, { MISSING: { cost: 9 } }),
    catalog,
  );
  const patched = applyFormatOverrides(catalog, {
    "C-01": { cost: 5, stats: { ap: 9 } },
  });
  assert.notEqual(patched, catalog);
  assert.equal(patched.cards["C-01"]!.cost, 5);
  assert.equal(patched.cards["C-01"]!.stats.ap, 9);
  assert.equal(catalog.cards["C-01"]!.cost, 2);
  assert.equal(patched.cards["C-03"], catalog.cards["C-03"]);

  const {
    miniModule,
    seed,
    format: miniFormat,
    catalog: miniCatalog,
  } = miniFixture();
  const created = AuthorityOwner.create({
    module: miniModule,
    catalog: miniCatalog,
    format: miniFormat,
    seed,
    membership: [
      { userId: "u0", seatIndex: 0 },
      { userId: "u1", seatIndex: 1 },
    ],
  });
  assert.equal(created.ok, true);
  if (!created.ok) return;
  const proj = created.value.project({ kind: "seat", seatIndex: 0 });
  const r1 = { entityId: "R-1", generation: 0 };
  const r2 = { entityId: "R-2", generation: 0 };
  const t1 = { entityId: "T-1", generation: 0 };
  const t2 = { entityId: "T-2", generation: 0 };
  const legal = proj.legalActions!;
  const playAction = chooseDefaultBotAction(
    proj,
    {
      ...legal,
      prompt: null,
      actions: [
        {
          kind: "play_or_act",
          actionId: "cast-1",
          intentKind: "cast_spell",
          label: { en: "Cast" },
          validTargetRefs: [t1, t2],
          requiresCost: {
            amount: 2,
            poolRefs: [r1, r2],
            suggestedRefs: [r1],
            allowManualOverride: true,
          },
        },
      ],
    },
    "seed-play-cost",
  );
  assert.deepEqual(playAction?.intent.paymentRefs, [r1, r2]);
  const seenTargets = new Set<string>();
  for (let i = 0; i < 12; i++) {
    const pick = chooseDefaultBotAction(
      proj,
      {
        ...legal,
        prompt: null,
        actions: [
          {
            kind: "play_or_act",
            actionId: "atk",
            intentKind: "attack",
            label: { en: "Attack" },
            validTargetTeams: ["team-a", "team-b", "team-c"],
          },
        ],
      },
      `seed-mp-${i}`,
    );
    seenTargets.add(String(pick?.intent.targetTeamId));
  }
  assert.ok(seenTargets.size >= 2);
  const clampedSel = chooseDefaultBotAction(
    proj,
    {
      ...legal,
      prompt: {
        kind: "select_entities",
        promptId: "sel-neg",
        seatIndex: 0,
        label: { en: "Opt" },
        min: 0,
        max: -1,
        ordered: false,
        candidateRefs: [t1],
        cancelable: true,
      },
    },
    "seed-neg",
  );
  assert.deepEqual(clampedSel?.intent.selectedRefs, []);
});

test("deterministic replay edge cases (0-action replay, teammate vs opponent redaction, redactForViewer=false) and LifecycleClockManager snapshot isolation", () => {
  const config = scenario();
  const emptyReplay: ReplayRecord = {
    schema: "tcg-replay-1",
    replayId: "r-empty",
    packId: config.module.packId,
    packVersion: config.module.packVersion,
    formatId: config.format.formatId,
    recordedAtMs: 500,
    seed: config.seed,
    actions: [],
    gameOver: null,
  };
  const emptyChunk = buildReplayTimelineChunk({
    module: config.module,
    format: config.format,
    catalog: config.catalog,
    replay: emptyReplay,
    viewer: { kind: "spectator" },
    startStep: 0,
    maxFrames: 1,
    includeLegalActions: false,
    omitFrameTopology: true,
  });
  assert.equal(emptyChunk.ok, true);
  if (!emptyChunk.ok) return;
  assert.equal(emptyChunk.value.totalFrames, 1);
  assert.equal(emptyChunk.value.nextStartStep, 1);
  assert.equal(emptyChunk.value.truncated, false);
  assert.ok(emptyChunk.value.topology);
  assert.equal(emptyChunk.value.frames.length, 1);
  assert.equal("topology" in emptyChunk.value.frames[0]!.projection, false);
  assert.equal(emptyChunk.value.frames[0]!.projection.legalActions, null);

  const pastEnd = buildReplayTimelineChunk({
    module: config.module,
    format: config.format,
    catalog: config.catalog,
    replay: emptyReplay,
    viewer: { kind: "spectator" },
    startStep: 1,
    omitFrameTopology: true,
  });
  assert.equal(pastEnd.ok, true);
  if (pastEnd.ok) {
    assert.equal(pastEnd.value.frames.length, 0);
    assert.equal(pastEnd.value.truncated, false);
    assert.equal(pastEnd.value.topology, undefined);
  }

  const badZeroOutcome = buildReplayTimelineChunk({
    module: config.module,
    format: config.format,
    catalog: config.catalog,
    replay: {
      ...emptyReplay,
      gameOver: { reason: "timeout", winningSeats: [0], losingSeats: [1] },
    },
    viewer: { kind: "spectator" },
  });
  assert.equal(badZeroOutcome.ok, false);
  if (!badZeroOutcome.ok)
    assert.equal(badZeroOutcome.errors[0]?.code, "REPLAY_DIVERGENCE");

  // Team vs opponent vs spectator redaction parity on a 2v2 replay
  const baseCfg = scenario();
  const teamModule: GameModule<
    { n: number },
    { kind: "secret_play"; card?: string }
  > = {
    packId: "team-mini",
    packVersion: "1.0.0",
    boardTopology: { layoutMode: "team_2v2", cardZones: [] },
    validateDeck: () => ok(true),
    createInitialState: () => ok({ n: 0 }),
    dispatch(state, seatIndex, intent) {
      return ok({
        state: { n: state.n + 1 },
        events: [
          {
            seq: 0,
            kind: "team_secret",
            actorSeat: seatIndex,
            payload: { card: intent.card },
            visibility: {
              kind: "team",
              teamId: seatIndex < 2 ? "team-a" : "team-b",
            },
          },
          {
            seq: 0,
            kind: "seat_secret",
            actorSeat: seatIndex,
            payload: { card: intent.card },
            visibility: { kind: "seat", seatIndex },
          },
        ],
        gameOver: null,
      });
    },
    projectForSeat(state, viewer) {
      return {
        protocolVersion: PLATFORM_PROTOCOL_VERSION,
        matchId: "m1",
        packId: "team-mini",
        packVersion: "1.0.0",
        formatId: "f-2v2",
        revision: state.n,
        turnNumber: 1,
        phase: "main",
        viewer,
        seats: [0, 1, 2, 3].map((seatIndex) => ({
          seatIndex,
          playerId: `p${seatIndex}`,
          teamId: seatIndex < 2 ? "team-a" : "team-b",
          eliminated: false,
        })),
        teams: [
          { teamId: "team-a", seats: [0, 1], leaderSeat: 0 },
          { teamId: "team-b", seats: [2, 3], leaderSeat: 2 },
        ],
        turn: {
          activeSeats: [0, 1],
          activeTeamId: "team-a",
          turnDirection: "clockwise",
          prioritySeats: [0],
        },
        topology: { layoutMode: "team_2v2", cardZones: [] },
        zones: [],
        combat: null,
        recentEvents: [],
        legalActions: {
          seatIndex: viewer.kind === "seat" ? viewer.seatIndex : -1,
          revision: state.n,
          actions: [],
          prompt: null,
          canConcede: true,
        },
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
    extractClockFacts: () => ({
      terminal: false,
      turnNumber: 1,
      turnOwnerSeats: [0, 1],
      decisionSeats: [],
      turnClockRunning: true,
      decisionClockRunning: false,
    }),
  };
  const teamFormat: FormatPolicy = {
    ...baseCfg.format,
    formatId: "f-2v2",
    seatCount: 4,
    teams: [
      { teamId: "team-a", seats: [0, 1], leaderSeat: 0 },
      { teamId: "team-b", seats: [2, 3], leaderSeat: 2 },
    ],
  };
  const teamSeed = {
    ...baseCfg.seed,
    packId: "team-mini",
    packVersion: "1.0.0",
    formatId: "f-2v2",
    seats: [0, 1, 2, 3].map((seatIndex) => ({
      seatIndex,
      playerId: `p${seatIndex}`,
      teamId: seatIndex < 2 ? "team-a" : "team-b",
      deck: { sections: {} },
    })),
  };
  const teamConfig = {
    module: teamModule,
    format: teamFormat,
    catalog: { ...baseCfg.catalog, packId: "team-mini", packVersion: "1.0.0" },
    seed: teamSeed,
    membership: [0, 1, 2, 3].map((seatIndex) => ({
      userId: `u${seatIndex}`,
      seatIndex,
    })),
  };
  const createdAuth = AuthorityOwner.create(teamConfig);
  assert.equal(createdAuth.ok, true);
  if (!createdAuth.ok) return;
  const auth = createdAuth.value;
  const res = auth.dispatch("u0", {
    protocolVersion: PLATFORM_PROTOCOL_VERSION,
    matchId: "m1",
    requestId: "team-act-1",
    expectedRevision: 0,
    intent: { kind: "secret_play", card: "hidden-card" },
  });
  assert.equal(res.receipt.result, "accepted");
  const teamReplay: ReplayRecord = {
    schema: "tcg-replay-1",
    replayId: "r-team",
    packId: teamConfig.module.packId,
    packVersion: teamConfig.module.packVersion,
    formatId: teamConfig.format.formatId,
    recordedAtMs: 500,
    seed: teamConfig.seed,
    actions: auth.getActionLog(),
    gameOver: null,
  };
  const teammateView = buildReplayTimelineChunk({
    module: teamConfig.module,
    format: teamConfig.format,
    catalog: teamConfig.catalog,
    replay: teamReplay,
    viewer: { kind: "seat", seatIndex: 1 },
  });
  assert.equal(teammateView.ok, true);
  if (teammateView.ok) {
    assert.deepEqual(teammateView.value.frames[1]!.action?.intent, {
      kind: "secret_play",
      card: "hidden-card",
    });
    assert.equal(
      teammateView.value.frames[1]!.action?.events.some(
        (e) => e.kind === "team_secret",
      ),
      true,
    );
    assert.equal(
      teammateView.value.frames[1]!.action?.events.some(
        (e) => e.kind === "seat_secret",
      ),
      false,
    );
  }
  const opponentView = buildReplayTimelineChunk({
    module: teamConfig.module,
    format: teamConfig.format,
    catalog: teamConfig.catalog,
    replay: teamReplay,
    viewer: { kind: "seat", seatIndex: 2 },
  });
  assert.equal(opponentView.ok, true);
  if (opponentView.ok) {
    assert.deepEqual(opponentView.value.frames[1]!.action?.intent, {
      kind: "secret_play",
    });
    assert.equal(
      opponentView.value.frames[1]!.action?.events.some(
        (e) => e.kind === "team_secret" || e.kind === "seat_secret",
      ),
      false,
    );
  }
  const unredactedSpec = buildReplayTimelineChunk({
    module: teamConfig.module,
    format: teamConfig.format,
    catalog: teamConfig.catalog,
    replay: teamReplay,
    viewer: { kind: "spectator" },
    redactForViewer: false,
  });
  assert.equal(unredactedSpec.ok, true);
  if (unredactedSpec.ok) {
    assert.deepEqual(unredactedSpec.value.frames[1]!.action?.intent, {
      kind: "secret_play",
      card: "hidden-card",
    });
    assert.equal(
      unredactedSpec.value.frames[1]!.action?.events.some(
        (e) => e.kind === "seat_secret",
      ),
      true,
    );
  }

  // LifecycleClockManager.snapshot determinism & terminal freeze
  const clock = new LifecycleClockManager(2, 0, {
    turnBudgetMs: 100,
    decisionBudgetMs: 50,
    reconnectBudgetMs: 80,
  });
  clock.markConnected(0, 0);
  clock.markConnected(1, 0);
  clock.setPhase("playing", 0);
  const activeFacts: ClockFacts = {
    terminal: false,
    turnNumber: 1,
    turnOwnerSeats: [0],
    turnClockRunning: true,
    decisionSeats: [],
    decisionClockRunning: false,
  };
  clock.syncFacts(activeFacts, 0);
  assert.deepEqual(clock.tick(activeFacts, 25), []);
  const snapA = clock.snapshot(activeFacts, 50);
  const snapB = clock.snapshot(activeFacts, 50);
  const snapEarlier = clock.snapshot(activeFacts, 10);
  assert.deepEqual(snapA, snapB);
  assert.equal(snapA.serverNowMs, 50);
  assert.equal(snapEarlier.serverNowMs, 25);
  assert.equal(snapA.seats[0]!.turnRemainingMs, 75);
  assert.equal(snapEarlier.seats[0]!.turnRemainingMs, 75);
  // Repeating snapshot did not mutate underlying lastTickMs or turnRemainingMs
  assert.deepEqual(clock.tick(activeFacts, 90), []);
  const terminalFacts: ClockFacts = { ...activeFacts, terminal: true };
  assert.deepEqual(clock.tick(terminalFacts, 200), []);
  assert.equal(
    clock.snapshot(terminalFacts, 200).seats[0]!.turnRemainingMs,
    10,
  );
});

test("deterministic property sweep: multi-seat projection isolation, omitTopology/skipLegalActions parity, redaction, and chunked replay across seeds", () => {
  type FuzzState = { step: number; lastActor: number; log: string[] };
  type FuzzIntent = { kind: "act"; payloadTag: string; secretNote: string };
  const fuzzModule: GameModule<FuzzState, FuzzIntent> = {
    packId: "fuzz-prop",
    packVersion: "1.0.0",
    boardTopology: { layoutMode: "team_2v2", cardZones: [] },
    validateDeck: () => ok(true),
    createInitialState: () => ok({ step: 0, lastActor: -1, log: [] }),
    dispatch(state, seatIndex, intent) {
      const nextStep = state.step + 1;
      const teamId = seatIndex < 2 ? "team-a" : "team-b";
      return ok({
        state: {
          step: nextStep,
          lastActor: seatIndex,
          log: [...state.log, `${seatIndex}:${intent.payloadTag}`],
        },
        events: [
          {
            seq: 0,
            kind: "pub_ev",
            actorSeat: seatIndex,
            payload: { tag: intent.payloadTag },
            visibility: { kind: "public" },
          },
          {
            seq: 0,
            kind: "team_ev",
            actorSeat: seatIndex,
            payload: { note: intent.secretNote, teamId },
            visibility: { kind: "team", teamId },
          },
          {
            seq: 0,
            kind: "seat_ev",
            actorSeat: seatIndex,
            payload: { note: intent.secretNote, seatIndex },
            visibility: { kind: "seat", seatIndex },
          },
        ],
        gameOver: null,
      });
    },
    projectForSeat(state, viewer, ctx) {
      const viewerSeat = viewer.kind === "seat" ? viewer.seatIndex : -1;
      const teamId =
        viewerSeat >= 0 ? (viewerSeat < 2 ? "team-a" : "team-b") : "";
      return {
        protocolVersion: PLATFORM_PROTOCOL_VERSION,
        matchId: "fuzz-m",
        packId: "fuzz-prop",
        packVersion: "1.0.0",
        formatId: "fuzz-f",
        revision: state.step,
        turnNumber: state.step + 1,
        phase: "main",
        viewer,
        seats: [0, 1, 2, 3].map((seatIndex) => ({
          seatIndex,
          playerId: `p${seatIndex}`,
          teamId: seatIndex < 2 ? "team-a" : "team-b",
          eliminated: false,
        })),
        teams: [
          { teamId: "team-a", seats: [0, 1], leaderSeat: 0 },
          { teamId: "team-b", seats: [2, 3], leaderSeat: 2 },
        ],
        turn: {
          activeSeats: [state.step % 4],
          turnDirection: "clockwise",
          prioritySeats: [state.step % 4],
        },
        topology: this.boardTopology,
        zones: [
          {
            zoneId: "hand",
            ownerScope: "seat",
            ownerSeat: 0,
            visibility:
              viewerSeat === 0 || teamId === "team-a" ? "team" : "hidden",
            count: state.step,
            entities: [],
          },
        ],
        combat: null,
        recentEvents: [],
        legalActions: ctx.skipLegalActions
          ? null
          : {
              seatIndex: viewerSeat,
              revision: state.step,
              actions: [],
              prompt: null,
              canConcede: true,
            },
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
      terminal: false,
      turnNumber: s.step + 1,
      turnOwnerSeats: [s.step % 4],
      decisionSeats: [],
      turnClockRunning: true,
      decisionClockRunning: false,
    }),
  };
  const base = scenario();
  const format: FormatPolicy = {
    ...base.format,
    formatId: "fuzz-f",
    seatCount: 4,
    teams: [
      { teamId: "team-a", seats: [0, 1], leaderSeat: 0 },
      { teamId: "team-b", seats: [2, 3], leaderSeat: 2 },
    ],
  };
  const viewers = [
    { kind: "spectator" as const },
    { kind: "seat" as const, seatIndex: 0 },
    { kind: "seat" as const, seatIndex: 1 },
    { kind: "seat" as const, seatIndex: 2 },
    { kind: "seat" as const, seatIndex: 3 },
  ];

  for (const seedNum of [17, 42, 99]) {
    let rng = seedNum >>> 0;
    const nextRand = () => {
      rng = (Math.imul(1664525, rng) + 1013904223) >>> 0;
      return rng;
    };
    const seed = {
      ...base.seed,
      matchId: `fuzz-m-${seedNum}`,
      packId: "fuzz-prop",
      packVersion: "1.0.0",
      formatId: "fuzz-f",
      randomSeed: `seed-${seedNum}`,
      seats: [0, 1, 2, 3].map((seatIndex) => ({
        seatIndex,
        playerId: `p${seatIndex}`,
        teamId: seatIndex < 2 ? "team-a" : "team-b",
        deck: { sections: {} },
      })),
    };
    const created = AuthorityOwner.create({
      module: fuzzModule,
      seed,
      format,
      catalog: { ...base.catalog, packId: "fuzz-prop", packVersion: "1.0.0" },
      membership: [0, 1, 2, 3].map((seatIndex) => ({
        userId: `u${seatIndex}`,
        seatIndex,
      })),
    });
    assert.equal(created.ok, true);
    if (!created.ok) return;
    const auth = created.value;

    for (let step = 0; step < 36; step++) {
      const actor = nextRand() % 4;
      const secret = `sec-${seedNum}-${step}`;
      const res = auth.dispatch(`u${actor}`, {
        protocolVersion: PLATFORM_PROTOCOL_VERSION,
        matchId: seed.matchId,
        requestId: `req-${seedNum}-${step}`,
        expectedRevision: auth.getRevision(),
        intent: {
          kind: "act",
          payloadTag: `tag-${nextRand() % 100}`,
          secretNote: secret,
        },
      });
      assert.equal(res.receipt.result, "accepted");

      // Projection isolation & omitTopology / skipLegalActions parity on sampled steps
      if (step % 9 === 0) {
        for (const viewer of viewers) {
          const full = auth.project(viewer);
          const compact = auth.project(viewer, {
            skipLegalActions: true,
            omitTopology: true,
          });
          assert.equal("topology" in compact, false);
          assert.equal(compact.legalActions, null);
          assert.deepEqual(
            {
              ...compact,
              topology: full.topology,
              legalActions: full.legalActions,
            },
            full,
          );
          // Mutate returned projection and confirm AuthorityOwner state is untouched
          compact.zones.push({
            zoneId: "tamper",
            ownerScope: "shared",
            visibility: "public",
            count: 99,
            entities: [],
          });
          assert.deepEqual(auth.project(viewer), full);
        }
      }
    }

    const replay: ReplayRecord = {
      schema: "tcg-replay-1",
      replayId: `r-fuzz-${seedNum}`,
      packId: seed.packId,
      packVersion: seed.packVersion,
      formatId: seed.formatId,
      recordedAtMs: 1000,
      seed,
      actions: auth.getActionLog(),
      gameOver: auth.getGameOver(),
    };
    const chunkSize = (seedNum % 7) + 3;
    for (const viewer of viewers) {
      const fullRes = buildReplayTimeline({
        module: fuzzModule,
        format,
        catalog: { ...base.catalog, packId: "fuzz-prop", packVersion: "1.0.0" },
        replay,
        viewer,
      });
      assert.equal(fullRes.ok, true);
      if (!fullRes.ok) return;
      const stitched: ReplayFrame[] = [];
      let cursor = 0;
      while (true) {
        const chunkRes = buildReplayTimelineChunk({
          module: fuzzModule,
          format,
          catalog: {
            ...base.catalog,
            packId: "fuzz-prop",
            packVersion: "1.0.0",
          },
          replay,
          viewer,
          startStep: cursor,
          maxFrames: chunkSize,
          includeLegalActions: false,
          omitFrameTopology: true,
        });
        assert.equal(chunkRes.ok, true);
        if (!chunkRes.ok) return;
        for (const f of chunkRes.value.frames) {
          const expected: ReplayFrame = fullRes.value[f.stepIndex]!;
          assert.deepEqual(f.action, expected.action);
          if (f.action) {
            const actorTeam = f.action.seatIndex < 2 ? "team-a" : "team-b";
            const vSeat = viewer.kind === "seat" ? viewer.seatIndex : -1;
            const vTeam = vSeat >= 0 ? (vSeat < 2 ? "team-a" : "team-b") : "";
            const canSeeTeam = vTeam === actorTeam;
            const canSeeSeat = vSeat === f.action.seatIndex;
            assert.equal(
              f.action.events.some((e) => e.kind === "team_ev"),
              canSeeTeam,
            );
            assert.equal(
              f.action.events.some((e) => e.kind === "seat_ev"),
              canSeeSeat,
            );
            if (!canSeeTeam) {
              assert.deepEqual(f.action.intent, { kind: "act" });
            }
          }
          stitched.push(f);
        }
        if (!chunkRes.value.truncated) break;
        cursor = chunkRes.value.nextStartStep;
      }
      assert.equal(stitched.length, fullRes.value.length);
    }
  }
});

test("validation and authority reject malformed concede intents, negative banlist limits, and actingSeat spoofing", () => {
  const badConcede = parseWireIntentEnvelope({
    ...request("bad-concede"),
    concede: true,
    intent: "not-an-object",
  });
  assert.equal(badConcede.ok, false);
  if (!badConcede.ok) assert.equal(badConcede.code, "INVALID_REQUEST");

  const validConcede = parseWireIntentEnvelope({
    ...request("ok-concede"),
    concede: true,
    intent: undefined,
  });
  assert.equal(validConcede.ok, true);

  const { catalog, format } = deckFixture();
  const negBanFormat: FormatPolicy = {
    ...format,
    banlist: { "C-02": -1 },
  };
  const banCheck = validateDeckAgainstFormat(
    { sections: { main: ["C-01", "C-02"] } },
    negBanFormat,
    catalog,
  );
  assert.equal(banCheck.ok, false);
  if (!banCheck.ok) assert.equal(banCheck.errors[0]?.code, "BANNED_CARD");

  // Non-hotseat user cannot spoof actingSeat for another seat
  const { miniModule, seed, format: mFmt, catalog: mCat } = miniFixture();
  const created = AuthorityOwner.create({
    module: miniModule,
    seed,
    format: mFmt,
    catalog: mCat,
    membership: [
      { userId: "u0", seatIndex: 0 },
      { userId: "u1", seatIndex: 1 },
    ],
  });
  assert.equal(created.ok, true);
  if (!created.ok) return;
  const auth = created.value;
  const spoof = auth.dispatch("u0", {
    ...request("spoof", 0, 1),
  });
  assert.equal(spoof.receipt.result, "rejected");
  if (spoof.receipt.result === "rejected") {
    assert.equal(spoof.receipt.code, "INVALID_REQUEST");
  }
  assert.equal(auth.getRevision(), 0);

  // Replay step without concede or intent must fail INVALID_REQUEST
  const badStep = auth.dispatchReplayStep({ seatIndex: 0 });
  assert.equal(badStep.ok, false);
  if (!badStep.ok) assert.equal(badStep.errors[0]?.code, "INVALID_REQUEST");
});

test("SeatRing handles multi-seat elimination, empty/unknown currentActiveSeats, and partial team validation", () => {
  const seats: SeatStatus[] = [
    { seatIndex: 0, playerId: "p0", teamId: "A", eliminated: false },
    { seatIndex: 1, playerId: "p1", teamId: "A", eliminated: false },
    { seatIndex: 2, playerId: "p2", teamId: "B", eliminated: false },
    { seatIndex: 3, playerId: "p3", teamId: "B", eliminated: false },
  ];
  const teams: TeamConfig[] = [
    { teamId: "A", seats: [0, 1], leaderSeat: 0 },
    { teamId: "B", seats: [2, 3], leaderSeat: 2 },
  ];

  // Unassigned seat when teams are present, and duplicate teamId, fail validateSeatRing
  assert.equal(
    validateSeatRing(seats, [{ teamId: "A", seats: [0, 1], leaderSeat: 0 }]).ok,
    false,
  );
  assert.equal(
    validateSeatRing(seats, [
      { teamId: "A", seats: [0, 1], leaderSeat: 0 },
      { teamId: "A", seats: [2, 3], leaderSeat: 2 },
    ]).ok,
    false,
  );

  // Empty currentActiveSeats starts from the first alive seat/team without skipping index 0
  assert.deepEqual(
    nextTurnSeats({
      seats,
      teams,
      schedule: "simultaneous_team",
      currentActiveSeats: [],
      direction: "clockwise",
    }),
    { activeSeats: [0, 1], activeTeamId: "A" },
  );
  assert.deepEqual(
    nextTurnSeats({
      seats,
      teams,
      schedule: "n_pattern_team",
      currentActiveSeats: [],
      direction: "clockwise",
    }),
    { activeSeats: [0], activeTeamId: "A" },
  );
  assert.deepEqual(
    nextTurnSeats({
      seats,
      schedule: "alternating_seat",
      currentActiveSeats: [],
      direction: "clockwise",
    }),
    { activeSeats: [0] },
  );
  assert.deepEqual(
    nextTurnSeats({
      seats,
      schedule: "alternating_seat",
      currentActiveSeats: [999],
      direction: "clockwise",
    }),
    { activeSeats: [0] },
  );

  // Multi-seat elimination across 3 teams (eliminated middle team skipped in both CW and CCW)
  const seats6: SeatStatus[] = [0, 1, 2, 3, 4, 5].map((i) => ({
    seatIndex: i,
    playerId: `p${i}`,
    teamId: i < 2 ? "A" : i < 4 ? "B" : "C",
    eliminated: i === 2 || i === 3 || i === 1,
  }));
  const teams3: TeamConfig[] = [
    { teamId: "A", seats: [0, 1], leaderSeat: 0 },
    { teamId: "B", seats: [2, 3], leaderSeat: 2 },
    { teamId: "C", seats: [4, 5], leaderSeat: 4 },
  ];
  assert.deepEqual(
    nextTurnSeats({
      seats: seats6,
      teams: teams3,
      schedule: "simultaneous_team",
      currentActiveSeats: [0],
      direction: "clockwise",
    }),
    { activeSeats: [4, 5], activeTeamId: "C" },
  );
  assert.deepEqual(
    nextTurnSeats({
      seats: seats6,
      teams: teams3,
      schedule: "n_pattern_team",
      currentActiveSeats: [0],
      direction: "clockwise",
    }),
    { activeSeats: [4], activeTeamId: "C" },
  );
});

test("PracticeBot rejects mismatched prompt/viewer seats, sanitizes malformed payloads/targets, and falls back deterministically", () => {
  const { miniModule, seed, format, catalog } = miniFixture();
  const authRes = AuthorityOwner.create({
    module: miniModule,
    seed,
    format,
    catalog,
    membership: [
      { userId: "u0", seatIndex: 0 },
      { userId: "u1", seatIndex: 1 },
    ],
  });
  assert.equal(authRes.ok, true);
  if (!authRes.ok) return;
  const proj1 = authRes.value.project({ kind: "seat", seatIndex: 1 });
  const r1 = { entityId: "R-1", generation: 0 };
  const badRef = { entityId: "", generation: -1 };

  // Bot must not act on another seat's prompt (e.g. human's first prompt at seat 0)
  const foreignPromptDecision = chooseDefaultBotAction(
    proj1,
    {
      seatIndex: 1,
      revision: 0,
      actions: [],
      prompt: {
        kind: "choose_option",
        promptId: "human-first",
        seatIndex: 0,
        label: { en: "Choose" },
        options: [{ id: "clockwise", label: { en: "CW" } }],
        cancelable: false,
      },
      canConcede: true,
    },
    "seed-foreign",
  );
  assert.equal(foreignPromptDecision, null);

  // Unpayable play_or_act and malformed-target action are skipped in favor of pass_or_advance
  const fallbackDecision = chooseDefaultBotAction(
    proj1,
    {
      seatIndex: 1,
      revision: 0,
      prompt: null,
      canConcede: true,
      actions: [
        {
          kind: "play_or_act",
          actionId: "unpayable",
          intentKind: "cast_spell",
          label: { en: "Cast" },
          sourceRef: r1,
          requiresCost: {
            amount: 2,
            poolRefs: [r1],
            suggestedRefs: [],
            allowManualOverride: true,
          },
        },
        {
          kind: "play_or_act",
          actionId: "bad-targets",
          intentKind: "attack",
          label: { en: "Attack" },
          sourceRef: r1,
          validTargetRefs: [badRef],
        },
        {
          kind: "pass_or_advance",
          actionId: "pass-1",
          intentKind: "end_turn",
          label: { en: "End Turn" },
          payload: { kind: "hijack", actionId: "hijack", tag: "ok" },
        },
      ],
    },
    "seed-fallback",
  );
  assert.deepEqual(fallbackDecision?.intent, {
    tag: "ok",
    kind: "end_turn",
    actionId: "pass-1",
  });

  // Out-of-bounds prompt amounts / min>max / negative amount cancel or return null cleanly
  const negPay = chooseDefaultBotAction(
    proj1,
    {
      seatIndex: 1,
      revision: 0,
      prompt: {
        kind: "pay_cost",
        promptId: "neg-pay",
        seatIndex: 1,
        label: { en: "Pay" },
        amount: -1,
        poolRefs: [r1],
        suggestedRefs: [r1],
        allowManualOverride: false,
        cancelable: true,
      },
      actions: [],
      canConcede: true,
    },
    "seed-neg-pay",
  );
  assert.deepEqual(negPay?.intent, {
    kind: "prompt_response",
    promptId: "neg-pay",
    cancelled: true,
  });

  const badBoundsSel = chooseDefaultBotAction(
    proj1,
    {
      seatIndex: 1,
      revision: 0,
      prompt: {
        kind: "select_entities",
        promptId: "bad-sel",
        seatIndex: 1,
        label: { en: "Select" },
        min: 2,
        max: 1,
        ordered: false,
        candidateRefs: [r1, { entityId: "R-2", generation: 0 }],
        cancelable: false,
      },
      actions: [],
      canConcede: true,
    },
    "seed-bad-sel",
  );
  assert.equal(badBoundsSel, null);

  // choose_option payload cannot overwrite kind/promptId/optionId
  const optSafe = chooseDefaultBotAction(
    proj1,
    {
      seatIndex: 1,
      revision: 0,
      prompt: {
        kind: "choose_option",
        promptId: "opt-safe",
        seatIndex: 1,
        label: { en: "Choose" },
        options: [
          {
            id: "o1",
            label: { en: "One" },
            payload: { kind: "evil", promptId: "evil", optionId: "evil", x: 7 },
          },
        ],
        cancelable: false,
      },
      actions: [],
      canConcede: true,
    },
    "seed-opt-safe",
  );
  assert.deepEqual(optSafe?.intent, {
    x: 7,
    kind: "prompt_response",
    promptId: "opt-safe",
    optionId: "o1",
  });
});

test("LifecycleClockManager handles NaN timestamps, duplicate seat indices, negative/zero budgets, and tick-driven turn transitions", () => {
  const clock = new LifecycleClockManager([0, 0, 2], 0, {
    turnBudgetMs: -50,
    decisionBudgetMs: 0,
    reconnectBudgetMs: 100,
  });
  assert.equal(clock.snapshot(turnFacts, Number.NaN).seats.length, 2);
  clock.markConnected(0, 0);
  clock.markConnected(2, 0);
  clock.setPhase("playing", 0);
  // Zero/clamped-zero budget expires immediately and latches expiredAtMs
  const expZero = clock.tick(turnFacts, 25);
  assert.deepEqual(expZero, [{ kind: "turn", seatIndex: 0, expiredAtMs: 0 }]);
  assert.deepEqual(clock.tick(turnFacts, 50), [
    { kind: "turn", seatIndex: 0, expiredAtMs: 0 },
  ]);

  // Duplicate seat indices in turnOwnerSeats must not double-deduct delta
  const clock2 = new LifecycleClockManager(2, 0, { turnBudgetMs: 100 });
  clock2.markConnected(0, 0);
  clock2.markConnected(1, 0);
  clock2.setPhase("playing", 0);
  clock2.syncFacts({ ...turnFacts, turnOwnerSeats: [0, 0] }, 0);
  assert.deepEqual(
    clock2.tick({ ...turnFacts, turnOwnerSeats: [0, 0] }, Number.NaN),
    [],
  );
  assert.deepEqual(
    clock2.tick({ ...turnFacts, turnOwnerSeats: [0, 0] }, 30),
    [],
  );
  assert.equal(clock2.snapshot(turnFacts, 30).seats[0]!.turnRemainingMs, 70);

  // Turn transition observed directly in tick() settles prior turn and resets new turn budget
  assert.deepEqual(
    clock2.tick({ ...turnFacts, turnNumber: 2, turnOwnerSeats: [1] }, 60),
    [],
  );
  const snapT2 = clock2.snapshot({ ...turnFacts, turnNumber: 2 }, 60);
  assert.equal(snapT2.seats[0]!.turnRemainingMs, 100);
  assert.equal(snapT2.seats[1]!.turnRemainingMs, 100);
  assert.deepEqual(
    clock2.tick({ ...turnFacts, turnNumber: 2, turnOwnerSeats: [1] }, 80),
    [],
  );
  assert.equal(
    clock2.snapshot({ ...turnFacts, turnNumber: 2 }, 80).seats[1]!
      .turnRemainingMs,
    80,
  );
});

test("buildReplayTimelineChunk handles malformed replays and maxFrames/maxBuildMs boundary slices", () => {
  const config = scenario();
  const auth = start(config);
  for (let i = 0; i < 4; i++) {
    assert.equal(
      auth.dispatch("u0", {
        ...request(`m-${i}`, i, i % 2),
        intent: { kind: "end" },
      }).receipt.result,
      "accepted",
    );
  }
  const replay = replayOf(auth);

  // maxFrames === totalFrames (5) completes with truncated=false
  const exact = buildReplayTimelineChunk({
    ...config,
    replay,
    viewer: spectator,
    startStep: 0,
    maxFrames: 5,
  });
  assert.equal(exact.ok, true);
  if (exact.ok) {
    assert.equal(exact.value.frames.length, 5);
    assert.equal(exact.value.truncated, false);
    assert.equal(exact.value.nextStartStep, 5);
  }

  // maxFrames === 1 from startStep=0 emits frame 0 with truncated=true
  const firstOnly = buildReplayTimelineChunk({
    ...config,
    replay,
    viewer: spectator,
    startStep: 0,
    maxFrames: 1,
  });
  assert.equal(firstOnly.ok, true);
  if (firstOnly.ok) {
    assert.equal(firstOnly.value.frames.length, 1);
    assert.equal(firstOnly.value.frames[0]!.stepIndex, 0);
    assert.equal(firstOnly.value.truncated, true);
    assert.equal(firstOnly.value.nextStartStep, 1);
  }

  // Malformed replay record fails with INVALID_REPLAY_PARAMS rather than throwing
  const malformed = buildReplayTimelineChunk({
    ...config,
    replay: { ...replay, actions: null as unknown as ReplayRecord["actions"] },
    viewer: spectator,
  });
  assert.equal(malformed.ok, false);
  if (!malformed.ok)
    assert.equal(malformed.errors[0]?.code, "INVALID_REPLAY_PARAMS");
});

test("Wave 7: AuthorityOwner validates seed/membership, clears terminal prioritySeats, gates replayMode/concede dispatch, and supports createRejectedReceipt + ClockFacts.eliminatedSeats", () => {
  const base = miniFixture();

  // Mismatched seed.packId / packVersion / formatId rejected
  assert.equal(
    AuthorityOwner.create({
      module: base.miniModule,
      seed: { ...base.seed, packId: "wrong" },
      format: base.format,
      catalog: base.catalog,
      membership: [{ userId: "u0", seatIndex: 0 }],
    }).ok,
    false,
  );
  assert.equal(
    AuthorityOwner.create({
      module: base.miniModule,
      seed: { ...base.seed, formatId: "wrong" },
      format: base.format,
      catalog: base.catalog,
      membership: [{ userId: "u0", seatIndex: 0 }],
    }).ok,
    false,
  );

  // Invalid / duplicate / out-of-ring membership entries rejected
  for (const badMembership of [
    [{ userId: "", seatIndex: 0 }],
    [
      { userId: "u0", seatIndex: 0 },
      { userId: "u0", seatIndex: 1 },
    ],
    [{ userId: "u0", seatIndex: 99 }],
  ]) {
    const res = AuthorityOwner.create({
      module: base.miniModule,
      seed: base.seed,
      format: base.format,
      catalog: base.catalog,
      membership: badMembership,
    });
    assert.equal(res.ok, false);
    if (!res.ok) assert.equal(res.errors[0]?.code, "INVALID_REQUEST");
  }

  // Empty membership allowed for hotseat-only setups
  const hotseatOnly = AuthorityOwner.create({
    module: base.miniModule,
    seed: base.seed,
    format: base.format,
    catalog: base.catalog,
    membership: [],
    hotseatOwnerUserId: "host-1",
  });
  assert.equal(hotseatOnly.ok, true);

  // forceTerminal clears proj.turn.prioritySeats even if module returned non-empty prioritySeats
  const termAuthRes = AuthorityOwner.create({
    module: base.miniModule,
    seed: base.seed,
    format: base.format,
    catalog: base.catalog,
    membership: [
      { userId: "u0", seatIndex: 0 },
      { userId: "u1", seatIndex: 1 },
    ],
  });
  assert.ok(termAuthRes.ok);
  const termAuth = termAuthRes.value;
  termAuth.forceTerminal(
    { reason: "timeout", winningSeats: [1], losingSeats: [0] },
    100,
  );
  const termProj = termAuth.project({ kind: "seat", seatIndex: 0 });
  assert.deepEqual(termProj.turn.prioritySeats, []);
  assert.equal(termProj.phase, "terminal");
  assert.equal(termProj.legalActions, null);

  // project({ skipClone: true }) preserves module objects without mutating module.boardTopology or legalActions
  const modProjRes = AuthorityOwner.create({
    module: base.miniModule,
    seed: base.seed,
    format: base.format,
    catalog: base.catalog,
    membership: [
      { userId: "u0", seatIndex: 0 },
      { userId: "u1", seatIndex: 1 },
    ],
  });
  assert.ok(modProjRes.ok);
  const modProjAuth = modProjRes.value;
  assert.ok(
    modProjAuth.dispatch("u0", request("r1", 0, 0)).receipt.result ===
      "accepted",
  );
  const fastProj = modProjAuth.project(
    { kind: "seat", seatIndex: 0 },
    { skipClone: true, omitTopology: true },
  );
  assert.equal("topology" in fastProj, false);
  assert.equal(fastProj.legalActions?.revision, 1);
  assert.equal(base.miniModule.boardTopology.cardZones.length, 0);

  // dispatch in replayMode does not populate actionLog/allEvents, and concede ignores intent when module.concede exists
  const modWithConcede: GameModule<
    { turn: number; active: number; hp: [number, number] },
    { kind: "hit" | "end" }
  > = {
    ...base.miniModule,
    concede: (state, seatIndex) =>
      ok({
        state,
        events: [
          { seq: 0, kind: "conceded", actorSeat: seatIndex, payload: {} },
        ],
        gameOver: {
          reason: "concede",
          winningSeats: [seatIndex === 0 ? 1 : 0],
          losingSeats: [seatIndex],
        },
      }),
    extractClockFacts: (s) => ({
      ...base.miniModule.extractClockFacts(s),
      eliminatedSeats: [1],
    }),
  };
  const replayAuthRes = AuthorityOwner.create({
    module: modWithConcede,
    seed: base.seed,
    format: base.format,
    catalog: base.catalog,
    membership: [
      { userId: "u0", seatIndex: 0 },
      { userId: "u1", seatIndex: 1 },
    ],
    replayMode: true,
  });
  assert.ok(replayAuthRes.ok);
  assert.equal(
    replayAuthRes.value.dispatch("u0", request("rm-1")).receipt.result,
    "accepted",
  );
  assert.equal(replayAuthRes.value.getActionLog().length, 0);
  assert.equal(replayAuthRes.value.getAllEvents().length, 0);
  assert.deepEqual(replayAuthRes.value.getClockFacts().eliminatedSeats, [1]);

  const concedeAuthRes = AuthorityOwner.create({
    module: modWithConcede,
    seed: base.seed,
    format: base.format,
    catalog: base.catalog,
    membership: [
      { userId: "u0", seatIndex: 0 },
      { userId: "u1", seatIndex: 1 },
    ],
  });
  assert.ok(concedeAuthRes.ok);
  const concedeOut = concedeAuthRes.value.dispatch("u0", {
    ...request("c-1"),
    concede: true,
    intent: { kind: "hit" },
  });
  assert.equal(concedeOut.receipt.result, "accepted");
  const logRec = concedeAuthRes.value.getActionLog()[0]!;
  assert.equal(logRec.concede, true);
  assert.equal("intent" in logRec, false);

  // createRejectedReceipt helper
  const rej = createRejectedReceipt({
    code: "STALE_REVISION",
    matchId: "m1",
    requestId: "r-stale",
    message: "stale",
    serverRevision: 4,
    details: [{ code: "STALE", message: "rev 4", path: "/expectedRevision" }],
  });
  assert.deepEqual(rej, {
    protocolVersion: PLATFORM_PROTOCOL_VERSION,
    result: "rejected",
    code: "STALE_REVISION",
    matchId: "m1",
    requestId: "r-stale",
    message: "stale",
    serverRevision: 4,
    details: [{ code: "STALE", message: "rev 4", path: "/expectedRevision" }],
  });
});

test("Wave 7: buildReplayTimelineChunk ReplayCheckpoint resume matches full replay and canonicalJson handles special keys & cycles", () => {
  const config = scenario();
  const auth = start(config);
  for (let i = 0; i < 20; i++) {
    assert.equal(
      auth.dispatch("u0", {
        ...request(`cp-${i}`, i, i % 2),
        intent: { kind: "end" },
      }).receipt.result,
      "accepted",
    );
  }
  const replay = replayOf(auth);
  const full = buildReplayTimeline({
    ...config,
    replay,
    viewer: { kind: "seat", seatIndex: 1 },
  });
  assert.ok(full.ok);

  // Sequential chunking via ReplayCheckpoint with maxFrames=1 (tests frame 0 checkpoint) then maxFrames=4
  const stitched: ReplayFrame[] = [];
  let cursor = 0;
  let checkpoint: ReplayCheckpoint | undefined;
  let firstChunk = true;
  while (true) {
    const chunkRes: Outcome<ReplayTimelineChunk> = buildReplayTimelineChunk({
      ...config,
      replay,
      viewer: { kind: "seat", seatIndex: 1 },
      startStep: cursor,
      maxFrames: firstChunk ? 1 : 4,
      includeLegalActions: true,
      omitFrameTopology: true,
      trustedPureModule: true,
      ...(checkpoint ? { checkpoint } : {}),
    });
    firstChunk = false;
    assert.ok(chunkRes.ok);
    if (!chunkRes.ok) return;
    for (const f of chunkRes.value.frames) {
      const expected: ReplayFrame = full.value[f.stepIndex]!;
      assert.deepEqual(f.action, expected.action);
      assert.deepEqual(
        { ...f.projection, topology: chunkRes.value.topology },
        expected.projection,
      );
      stitched.push(f);
    }
    if (!chunkRes.value.truncated) {
      assert.equal(chunkRes.value.checkpoint, undefined);
      break;
    }
    assert.ok(chunkRes.value.checkpoint);
    checkpoint = chunkRes.value.checkpoint;
    cursor = chunkRes.value.nextStartStep;
  }
  assert.equal(stitched.length, full.value.length);

  // Stale / mismatched / rewound checkpoints fall back cleanly without failing
  const rewound = buildReplayTimelineChunk({
    ...config,
    replay,
    viewer: spectator,
    startStep: 0,
    maxFrames: 3,
    ...(checkpoint ? { checkpoint } : {}),
  });
  assert.ok(rewound.ok);
  assert.equal(rewound.value.frames[0]?.stepIndex, 0);

  // Checkpoint bound to seed/overrides/catalogAlreadyOverridden/actionsPrefix rejects mismatch & falls back cleanly
  let fallbackCreates = 0;
  const countingMod = {
    ...config.module,
    createInitialState: (
      ...args: Parameters<typeof config.module.createInitialState>
    ) => {
      fallbackCreates++;
      return config.module.createInitialState(...args);
    },
  };
  const validHit = buildReplayTimelineChunk({
    ...config,
    module: countingMod,
    replay,
    viewer: { kind: "seat", seatIndex: 1 },
    startStep: cursor,
    maxFrames: 4,
    ...(checkpoint ? { checkpoint } : {}),
  });
  assert.ok(validHit.ok);
  assert.equal(fallbackCreates, 0);

  const changedSeedChunk = buildReplayTimelineChunk({
    ...config,
    module: countingMod,
    replay: {
      ...replay,
      seed: { ...replay.seed, randomSeed: "different-seed" },
    },
    viewer: { kind: "seat", seatIndex: 1 },
    startStep: cursor,
    maxFrames: 4,
    ...(checkpoint ? { checkpoint } : {}),
  });
  assert.ok(changedSeedChunk.ok);
  assert.equal(fallbackCreates, 1);

  const changedActions = replay.actions.slice();
  changedActions[0] = { ...changedActions[0]!, timestampMs: 999999 };
  const changedActionChunk = buildReplayTimelineChunk({
    ...config,
    module: countingMod,
    replay: { ...replay, actions: changedActions },
    viewer: { kind: "seat", seatIndex: 1 },
    startStep: cursor,
    maxFrames: 4,
    ...(checkpoint ? { checkpoint } : {}),
  });
  assert.ok(changedActionChunk.ok);
  assert.equal(fallbackCreates, 2);

  // Redacted replay seed fails fast with INVALID_REPLAY_PARAMS
  const redactedSeedErr = buildReplayTimelineChunk({
    ...config,
    replay: {
      ...replay,
      seed: { ...replay.seed, randomSeed: "[REDACTED]" },
    },
    viewer: spectator,
  });
  assert.equal(redactedSeedErr.ok, false);
  if (!redactedSeedErr.ok) {
    assert.equal(redactedSeedErr.errors[0]?.code, "INVALID_REPLAY_PARAMS");
  }

  // canonicalJson ASCII fast path + escaped special-char keys + numeric keys + Set cycle check
  assert.equal(
    canonicalJson({ "b\n1": 2, a_1: 1, 'c"d': 3, __canonicalRaw: "raw" }),
    '{"__canonicalRaw":"raw","a_1":1,"b\\n1":2,"c\\"d":3}',
  );
  assert.equal(
    canonicalJson({ "2": "b", "10": "a", nested: { "9": 1, "10": 2 } }),
    '{"10":"a","2":"b","nested":{"10":2,"9":1}}',
  );
  const shared = { k: 1 };
  assert.equal(canonicalJson([shared, shared]), '[{"k":1},{"k":1}]');
  const cyclic: Record<string, unknown> = {};
  cyclic.self = cyclic;
  assert.throws(() => canonicalJson(cyclic), TypeError);
});

test("Wave 8: KernelErrorCode typing, validateFormatSeatRing, areAllSeatsConnected, restoreFromCheckpoint validation, disposeReplayCheckpoint, and deep json bounds", () => {
  // KernelErrorCode covers DeckValidationErrorCode, ReplayErrorCode, SeatRingErrorCode, and AuthorityErrorCode
  const deckErrCode: KernelErrorCode = "UNKNOWN_CARD";
  const replayErrCode: KernelErrorCode = "REPLAY_DIVERGENCE";
  const ringErrCode: KernelErrorCode = "INVALID_SEAT_RING";
  const authErrCode: KernelErrorCode = "STALE_REVISION";
  const diag: DiagnosticError<KernelErrorCode> = {
    code: deckErrCode,
    message: "ok",
  };
  assert.equal(diag.code, "UNKNOWN_CARD");
  assert.ok([replayErrCode, ringErrCode, authErrCode].length === 3);

  const ringSeats = [0, 1, 2, 3].map((seatIndex) => ({ seatIndex }));
  const teams2v2: TeamConfig[] = [
    { teamId: "A", seats: [0, 2], leaderSeat: 0 },
    { teamId: "B", seats: [1, 3], leaderSeat: 1 },
  ];
  assert.equal(
    validateFormatSeatRing(
      {
        roomKind: "team_series",
        seatCount: 4,
        parallelBoards: 2,
        turnSchedule: "simultaneous_team",
        teams: teams2v2,
      },
      ringSeats,
    ).ok,
    true,
  );
  const badSeries = validateFormatSeatRing(
    {
      roomKind: "team_series",
      seatCount: 4,
      parallelBoards: 1,
      turnSchedule: "simultaneous_team",
      teams: teams2v2,
    },
    ringSeats,
  );
  assert.equal(badSeries.ok, false);
  if (!badSeries.ok) {
    const code: KernelErrorCode = badSeries.errors[0]!.code;
    assert.equal(code, "INVALID_SEAT_RING");
  }
  const missingTeams = validateFormatSeatRing(
    {
      roomKind: "single_table",
      seatCount: 4,
      turnSchedule: "n_pattern_team",
    },
    ringSeats,
  );
  assert.equal(missingTeams.ok, false);

  // Sparse LifecycleClockManager & areAllSeatsConnected()
  const clocks = new LifecycleClockManager([10, 42], 1000);
  assert.equal(clocks.areAllSeatsConnected(), false);
  clocks.markConnected(10, 1050);
  assert.equal(clocks.areAllSeatsConnected(), false);
  clocks.markConnected(42, 1100);
  assert.equal(clocks.areAllSeatsConnected(), true);
  clocks.markDisconnected(99, 1150);
  assert.equal(clocks.areAllSeatsConnected(), true);
  const emptyClocks = new LifecycleClockManager(0, 1000);
  assert.equal(emptyClocks.areAllSeatsConnected(), true);

  // restoreFromCheckpoint validation & seatCount bounds
  const cfg = scenario();
  const badCp1 = AuthorityOwner.restoreFromCheckpoint(cfg, {
    revision: -1,
    eventSeq: 0,
    gameOver: null,
    state: {} as never,
  });
  assert.equal(badCp1.ok, false);
  const badCp2 = AuthorityOwner.restoreFromCheckpoint(cfg, {
    revision: 0,
    eventSeq: 0,
    gameOver: { reason: 123 } as never,
    state: {} as never,
  });
  assert.equal(badCp2.ok, false);
  const badSeatBounds = AuthorityOwner.create({
    ...cfg,
    format: { ...cfg.format, seatCount: 4 },
  });
  assert.equal(badSeatBounds.ok, false);

  // disposeReplayCheckpoint clears WeakMap entry cleanly
  const auth = start(cfg);
  for (let i = 0; i < 4; i++) {
    auth.dispatch("u0", {
      ...request(`disp-${i}`, i, i % 2),
      intent: { kind: "end" },
    });
  }
  const rep = replayOf(auth);
  let creates = 0;
  const mod = {
    ...cfg.module,
    createInitialState: (
      ...args: Parameters<typeof cfg.module.createInitialState>
    ) => {
      creates++;
      return cfg.module.createInitialState(...args);
    },
  };
  const c0 = buildReplayTimelineChunk({
    ...cfg,
    module: mod,
    replay: rep,
    viewer: spectator,
    startStep: 0,
    maxFrames: 2,
  });
  assert.ok(c0.ok && c0.value.checkpoint);
  assert.equal(disposeReplayCheckpoint(c0.value.checkpoint), true);
  assert.equal(disposeReplayCheckpoint(c0.value.checkpoint), false);
  const c1 = buildReplayTimelineChunk({
    ...cfg,
    module: mod,
    replay: rep,
    viewer: spectator,
    startStep: 2,
    maxFrames: 3,
    checkpoint: c0.value.checkpoint,
  });
  assert.ok(c1.ok);
  assert.equal(creates, 2);

  // Deep non-cyclic DAG > 8 levels triggers Set promotion safely; cyclic fails
  const leaf = { ok: true };
  let deepDag: Record<string, unknown> = leaf;
  for (let d = 0; d < 12; d++) deepDag = { a: deepDag, b: deepDag };
  assert.equal(validateBoundedJsonValue(deepDag).ok, true);
  const deepCyclic: Record<string, unknown> = { next: null };
  let cur: Record<string, unknown> = deepCyclic;
  for (let d = 0; d < 12; d++) {
    const nxt: Record<string, unknown> = {};
    cur.next = nxt;
    cur = nxt;
  }
  cur.next = deepCyclic;
  assert.deepEqual(validateBoundedJsonValue(deepCyclic), {
    ok: false,
    code: "INVALID_JSON",
  });
  assert.equal(validateParsedJsonBounds({ x: [1, true, "ok"] }), null);
  assert.equal(validateParsedJsonBounds({ bad: Number.NaN }), "INVALID_JSON");
});

test("Wave 9: redactReplayRecord strips opponent decks, private events, seeds, and opponent intents while preserving teammate visibility", () => {
  const deck0 = { sections: { main: ["C-1", "C-2"] } };
  const deck1 = { sections: { main: ["C-3", "C-4"] } };
  const deck2 = { sections: { main: ["C-5", "C-6"] } };
  const deck3 = { sections: { main: ["C-7", "C-8"] } };
  const replay: ReplayRecord = {
    schema: "tcg-replay-1",
    replayId: "rep-wave9-redact",
    packId: "mini-pack",
    packVersion: "1.0.0",
    formatId: "2v2",
    recordedAtMs: 123456,
    seed: {
      matchId: "m-2v2",
      packId: "mini-pack",
      packVersion: "1.0.0",
      formatId: "2v2",
      randomSeed: "top-secret-rng-seed",
      seats: [
        { seatIndex: 0, playerId: "p0", teamId: "team-a", deck: deck0 },
        { seatIndex: 1, playerId: "p1", teamId: "team-b", deck: deck1 },
        { seatIndex: 2, playerId: "p2", teamId: "team-a", deck: deck2 },
        { seatIndex: 3, playerId: "p3", teamId: "team-b", deck: deck3 },
      ],
    },
    actions: [
      {
        revision: 1,
        seatIndex: 0,
        intent: { kind: "play", cardId: "C-1", secretSlot: 2 },
        events: [
          {
            seq: 1,
            kind: "public_ev",
            visibility: { kind: "public" },
            payload: { ok: true },
          },
          {
            seq: 2,
            kind: "seat_ev",
            visibility: { kind: "seat", seatIndex: 0 },
            payload: { card: "C-1" },
          },
          {
            seq: 3,
            kind: "team_ev",
            visibility: { kind: "team", teamId: "team-a" },
            payload: { handCount: 4 },
          },
          {
            seq: 4,
            kind: "opp_team_ev",
            visibility: { kind: "team", teamId: "team-b" },
            payload: { secret: 9 },
          },
        ],
        timestampMs: 100,
      },
      {
        revision: 2,
        seatIndex: 1,
        intent: { kind: "draw", secretCard: "C-3" },
        events: [
          {
            seq: 5,
            kind: "public_draw",
            visibility: { kind: "public" },
            payload: {},
          },
          {
            seq: 6,
            kind: "seat_1_ev",
            visibility: { kind: "seat", seatIndex: 1 },
            payload: { card: "C-3" },
          },
        ],
        timestampMs: 200,
      },
      {
        revision: 3,
        seatIndex: 2,
        concede: true,
        events: [
          {
            seq: 7,
            kind: "concede_ev",
            visibility: { kind: "public" },
            payload: { seat: 2 },
          },
        ],
        timestampMs: 300,
      },
      {
        revision: 4,
        seatIndex: -1,
        terminate: {
          reason: "timeout",
          winningSeats: [1, 3],
          losingSeats: [0, 2],
        },
        events: [
          {
            seq: 8,
            kind: "term_ev",
            visibility: { kind: "public" },
            payload: {},
          },
        ],
        timestampMs: 400,
      },
    ],
    gameOver: { reason: "timeout", winningSeats: [1, 3], losingSeats: [0, 2] },
  };

  const specView = redactReplayRecord(replay);
  assert.equal(specView.seed.randomSeed, "[REDACTED]");
  assert.deepEqual(
    specView.seed.seats.map((s) => s.deck),
    [{ sections: {} }, { sections: {} }, { sections: {} }, { sections: {} }],
  );
  assert.deepEqual(specView.actions[0]!.intent, { kind: "play" });
  assert.deepEqual(specView.actions[1]!.intent, { kind: "draw" });
  assert.equal(specView.actions[2]!.concede, true);
  assert.equal(specView.actions[2]!.intent, undefined);
  assert.equal(specView.actions[3]!.terminate?.reason, "timeout");
  assert.deepEqual(
    specView.actions[0]!.events.map((e) => e.kind),
    ["public_ev"],
  );
  assert.deepEqual(
    specView.actions[1]!.events.map((e) => e.kind),
    ["public_draw"],
  );

  // Teammate seat 2 sees team-a decks, seat 0 teammate intent, and team-a events, but NOT seat-0-private or team-b
  const mateView = redactReplayRecord(replay, { kind: "seat", seatIndex: 2 });
  assert.equal(mateView.seed.randomSeed, "[REDACTED]");
  assert.deepEqual(mateView.seed.seats[0]!.deck, deck0);
  assert.deepEqual(mateView.seed.seats[2]!.deck, deck2);
  assert.deepEqual(mateView.seed.seats[1]!.deck, { sections: {} });
  assert.deepEqual(mateView.seed.seats[3]!.deck, { sections: {} });
  assert.deepEqual(mateView.actions[0]!.intent, {
    kind: "play",
    cardId: "C-1",
    secretSlot: 2,
  });
  assert.deepEqual(mateView.actions[1]!.intent, { kind: "draw" });
  assert.deepEqual(
    mateView.actions[0]!.events.map((e) => e.kind),
    ["public_ev", "team_ev"],
  );

  // Mutating redacted output does not mutate source replay
  mateView.seed.seats[0]!.deck.sections.main!.push("MUTATED");
  mateView.actions[0]!.intent!.cardId = "MUTATED";
  assert.deepEqual(replay.seed.randomSeed, "top-secret-rng-seed");
  assert.deepEqual(replay.seed.seats[0]!.deck.sections.main, ["C-1", "C-2"]);
  assert.equal(replay.actions[0]!.intent!.cardId, "C-1");
});

test("Wave 9: sparse-seat FFA concession, clock tie-break edge cases, validateFormatSeatRing bounds, and ES5 Number globals disabled", () => {
  const ffaSeats: SeatStatus[] = [
    { seatIndex: 2, playerId: "p2", eliminated: false },
    { seatIndex: 5, playerId: "p5", eliminated: true },
    { seatIndex: 7, playerId: "p7", eliminated: false },
    { seatIndex: 9, playerId: "p9", eliminated: true },
  ];
  assert.equal(nextActiveSeat(ffaSeats, 2, "clockwise"), 7);
  assert.equal(nextActiveSeat(ffaSeats, 7, "counterclockwise"), 2);
  assert.deepEqual(orderedPriorityRing(ffaSeats, 2, "clockwise", true), [2, 7]);
  ffaSeats[0]!.eliminated = true;
  assert.equal(nextActiveSeat(ffaSeats, 7, "clockwise"), 7);
  ffaSeats[2]!.eliminated = true;
  assert.equal(nextActiveSeat(ffaSeats, 7, "clockwise"), null);

  // Clock tie-break across simultaneous turn & disconnect expiries + empty decisionSeats fallback
  const mgr = new LifecycleClockManager([2, 5, 7, 9], 0, {
    turnBudgetMs: 1000,
    decisionBudgetMs: 1000,
    reconnectBudgetMs: 1000,
  });
  for (const s of [2, 5, 7, 9]) mgr.markConnected(s, 0);
  mgr.setPhase("playing", 0);
  mgr.markDisconnected(7, 0);
  assert.deepEqual(
    mgr.tick(
      {
        terminal: false,
        turnNumber: 1,
        turnOwnerSeats: [2],
        decisionSeats: [],
        turnClockRunning: true,
        decisionClockRunning: true,
      },
      500,
    ),
    [],
  );
  // Simultaneous expiration at 1000ms for turn (seat 2) and disconnect (seat 7)
  const exp = mgr.tick(
    {
      terminal: false,
      turnNumber: 1,
      turnOwnerSeats: [2],
      decisionSeats: [],
      turnClockRunning: true,
      decisionClockRunning: true,
    },
    1200,
  );
  assert.equal(exp.length, 2);
  assert.deepEqual(
    exp.map((e) => e.seatIndex).sort((a, b) => a - b),
    [2, 7],
  );

  // validateFormatSeatRing bounds
  const cfg = scenario();
  const baseFmt = {
    ...cfg.format,
    formatId: "series",
    roomKind: "team_series" as const,
    seatCount: 4,
    teams: [
      { teamId: "a", seats: [0, 2], leaderSeat: 0 },
      { teamId: "b", seats: [1, 3], leaderSeat: 1 },
    ],
  };
  const fourSeats = [
    { seatIndex: 0 },
    { seatIndex: 1 },
    { seatIndex: 2 },
    { seatIndex: 3 },
  ];
  assert.equal(
    validateFormatSeatRing({ ...baseFmt, parallelBoards: 0 }, fourSeats).ok,
    false,
  );
  assert.equal(
    validateFormatSeatRing(
      {
        roomKind: "team_series",
        seatCount: 3,
        parallelBoards: 2,
        turnSchedule: cfg.format.turnSchedule,
      },
      [{ seatIndex: 0 }, { seatIndex: 1 }, { seatIndex: 2 }],
    ).ok,
    false,
  );
  assert.equal(
    validateFormatSeatRing({ ...baseFmt, parallelBoards: 2 }, fourSeats).ok,
    true,
  );

  // ES5 Goja execution without Number.isInteger / Number.isFinite
  const numObj = Number as { isInteger?: unknown; isFinite?: unknown };
  const origIsInteger = numObj.isInteger;
  const origIsFinite = numObj.isFinite;
  try {
    numObj.isInteger = undefined;
    numObj.isFinite = undefined;
    const authRes = AuthorityOwner.create({ ...cfg, replayMode: true });
    assert.ok(authRes.ok);
    const auth = authRes.value;
    for (let i = 0; i < 4; i++) {
      assert.equal(
        auth.dispatch("u0", {
          ...request(`es5-${i}`, i, i % 2),
          intent: { kind: "end" },
        }).receipt.result,
        "accepted",
      );
    }
    const omitProj = auth.project(spectator, {
      omitTopology: true,
      skipClone: true,
    });
    assert.equal("topology" in omitProj, false);

    const authRec = start(cfg);
    for (let i = 0; i < 4; i++) {
      authRec.dispatch("u0", {
        ...request(`rec-${i}`, i, i % 2),
        intent: { kind: "end" },
      });
    }
    const chunk = buildReplayTimelineChunk({
      ...cfg,
      replay: replayOf(authRec),
      viewer: spectator,
      startStep: 0,
      maxFrames: 2,
      maxBuildMs: 1000,
      omitFrameTopology: true,
    });
    assert.ok(chunk.ok);
    assert.equal("topology" in chunk.value.frames[0]!.projection, false);
    assert.ok(chunk.value.topology !== undefined);
  } finally {
    numObj.isInteger = origIsInteger;
    numObj.isFinite = origIsFinite;
  }
});

test("Wave 9: seeded buildReplayTimelineChunk checkpoint/digest fuzz and nested intent mutation invalidation", () => {
  const cfg = scenario();
  const auth = start(cfg);
  for (let i = 0; i < 25; i++) {
    assert.equal(
      auth.dispatch("u0", {
        ...request(`fz-${i}`, i, i % 2),
        intent: { kind: "end", nonce: i },
      }).receipt.result,
      "accepted",
    );
  }
  const rep = replayOf(auth);
  const full = buildReplayTimeline({ ...cfg, replay: rep, viewer: spectator });
  assert.ok(full.ok);
  if (!full.ok) return;

  let prng = 0x51a7b3c9;
  const nextRand = () => {
    prng = (Math.imul(prng, 1664525) + 1013904223) >>> 0;
    return prng;
  };
  const maxChoices = [1, 2, 7, 200];
  for (let run = 0; run < 8; run++) {
    const startStep = nextRand() % (rep.actions.length + 6);
    const maxFrames = maxChoices[nextRand() % maxChoices.length]!;
    const omitFrameTopology = (nextRand() & 1) === 1;
    let cursor = startStep;
    let cp: ReplayCheckpoint | undefined;
    const collected: ReplayFrame[] = [];
    let guard = 0;
    while (guard++ < 40) {
      const ch = buildReplayTimelineChunk({
        ...cfg,
        replay: rep,
        viewer: spectator,
        startStep: cursor,
        maxFrames,
        includeLegalActions: true,
        omitFrameTopology,
        ...(cp ? { checkpoint: cp } : {}),
      });
      assert.ok(ch.ok);
      if (!ch.ok) return;
      for (const f of ch.value.frames) {
        if (omitFrameTopology) assert.equal("topology" in f.projection, false);
        const restored: RecipientProjection =
          omitFrameTopology && ch.value.topology !== undefined
            ? { ...f.projection, topology: ch.value.topology }
            : f.projection;
        assert.deepEqual(restored, full.value[f.stepIndex]!.projection);
        assert.deepEqual(f.action, full.value[f.stepIndex]!.action);
        collected.push(f);
      }
      if (!ch.value.truncated) break;
      cp = ch.value.checkpoint;
      cursor = ch.value.nextStartStep;
      if (run === 0 && cp && guard === 2) {
        assert.equal(disposeReplayCheckpoint(cp), true);
      }
    }
    const expectedLen = Math.max(0, full.value.length - startStep);
    assert.equal(collected.length, expectedLen);
  }

  // Nested intent field mutation at equal actions.length invalidates actionsPrefixDigest
  let creates = 0;
  const mod = {
    ...cfg.module,
    createInitialState: (
      ...args: Parameters<typeof cfg.module.createInitialState>
    ) => {
      creates++;
      return cfg.module.createInitialState(...args);
    },
  };
  const c0 = buildReplayTimelineChunk({
    ...cfg,
    module: mod,
    replay: rep,
    viewer: spectator,
    startStep: 0,
    maxFrames: 3,
  });
  assert.ok(c0.ok && c0.value.checkpoint);
  const mutatedRep: ReplayRecord = {
    ...rep,
    actions: rep.actions.map((a, idx) =>
      idx === 0
        ? { ...a, intent: { ...a.intent, kind: "end", nested: { mut: true } } }
        : a,
    ),
  };
  const afterIntentMut = buildReplayTimelineChunk({
    ...cfg,
    module: mod,
    replay: mutatedRep,
    viewer: spectator,
    startStep: 3,
    maxFrames: 3,
    checkpoint: c0.value.checkpoint,
  });
  assert.ok(afterIntentMut.ok);
  assert.equal(creates, 2);
});

test("Wave 10: redactReplayRecord teams fallback, getClockFacts terminal field preservation, and PracticeBot score-tie determinism", () => {
  const d0 = { sections: { main: ["A-1"] } };
  const d1 = { sections: { main: ["B-1"] } };
  const d2 = { sections: { main: ["A-2"] } };
  const d3 = { sections: { main: ["B-2"] } };
  const teams: TeamConfig[] = [
    { teamId: "alpha", seats: [0, 2], leaderSeat: 0 },
    { teamId: "beta", seats: [1, 3], leaderSeat: 1 },
  ];
  const replay: ReplayRecord = {
    schema: "tcg-replay-1",
    replayId: "rep-wave10-teams",
    packId: "mini-pack",
    packVersion: "1.0.0",
    formatId: "2v2",
    recordedAtMs: 555,
    seed: {
      matchId: "m-w10",
      packId: "mini-pack",
      packVersion: "1.0.0",
      formatId: "2v2",
      randomSeed: "secret-rng",
      seats: [
        { seatIndex: 0, playerId: "p0", deck: d0 },
        { seatIndex: 1, playerId: "p1", deck: d1 },
        { seatIndex: 2, playerId: "p2", deck: d2 },
        { seatIndex: 3, playerId: "p3", deck: d3 },
      ],
    },
    actions: [
      {
        revision: 1,
        seatIndex: 0,
        intent: { kind: "deploy", cardId: "A-1" },
        events: [
          { seq: 1, kind: "pub", visibility: { kind: "public" }, payload: {} },
          {
            seq: 2,
            kind: "p_seat0",
            visibility: { kind: "seat", seatIndex: 0 },
            payload: {},
          },
          {
            seq: 3,
            kind: "p_alpha",
            visibility: { kind: "team", teamId: "alpha" },
            payload: {},
          },
          {
            seq: 4,
            kind: "p_beta",
            visibility: { kind: "team", teamId: "beta" },
            payload: {},
          },
        ],
        timestampMs: 100,
      },
    ],
    gameOver: null,
  };

  // Without teams arg, omitted SeatSeed.teamId treats seat 2 as non-teammate
  const noTeams = redactReplayRecord(replay, { kind: "seat", seatIndex: 2 });
  assert.deepEqual(noTeams.seed.seats[0]!.deck, { sections: {} });
  assert.deepEqual(noTeams.actions[0]!.intent, { kind: "deploy" });
  assert.deepEqual(
    noTeams.actions[0]!.events.map((e) => e.kind),
    ["pub"],
  );

  // With optional teams fallback, teammate seat 2 sees seat 0 deck, intent, and alpha events without mutating SeatSeed
  const withTeams = redactReplayRecord(
    replay,
    { kind: "seat", seatIndex: 2 },
    teams,
  );
  assert.equal(withTeams.seed.seats[0]!.teamId, undefined);
  assert.deepEqual(withTeams.seed.seats[0]!.deck, d0);
  assert.deepEqual(withTeams.seed.seats[1]!.deck, { sections: {} });
  assert.deepEqual(withTeams.actions[0]!.intent, {
    kind: "deploy",
    cardId: "A-1",
  });
  assert.deepEqual(
    withTeams.actions[0]!.events.map((e) => e.kind),
    ["pub", "p_alpha"],
  );

  // Non-existent seat viewer isolates all private decks/intents/events even when teams provided
  const unknownSeat = redactReplayRecord(
    replay,
    { kind: "seat", seatIndex: 99 },
    teams,
  );
  assert.deepEqual(
    unknownSeat.seed.seats.map((s) => s.deck),
    [{ sections: {} }, { sections: {} }, { sections: {} }, { sections: {} }],
  );
  assert.deepEqual(unknownSeat.actions[0]!.intent, { kind: "deploy" });
  assert.deepEqual(
    unknownSeat.actions[0]!.events.map((e) => e.kind),
    ["pub"],
  );

  // AuthorityOwner.getClockFacts preserves optional decisionId & eliminatedSeats after forceTerminal
  const baseCfg = scenario();
  const clockMod: typeof baseCfg.module = {
    ...baseCfg.module,
    extractClockFacts: () => ({
      terminal: false,
      turnNumber: 3,
      turnOwnerSeats: [0],
      decisionSeats: [0],
      turnClockRunning: false,
      decisionClockRunning: true,
      decisionId: "dec-9",
      eliminatedSeats: [1],
    }),
  };
  const auth = start({ ...baseCfg, module: clockMod });
  const liveProj = auth.project({ kind: "seat", seatIndex: 0 });
  auth.forceTerminal({
    reason: "concede",
    winningSeats: [0],
    losingSeats: [1],
  });
  const terminalFacts = auth.getClockFacts();
  assert.equal(terminalFacts.terminal, true);
  assert.deepEqual(terminalFacts.decisionSeats, []);
  assert.equal(terminalFacts.turnClockRunning, false);
  assert.equal(terminalFacts.decisionClockRunning, false);
  assert.equal(terminalFacts.decisionId, "dec-9");
  assert.deepEqual(terminalFacts.eliminatedSeats, [1]);

  // PracticeBot deterministic tie-breaking across equal-score actions after single-pass rewrite
  const tieLegal = {
    seatIndex: 0,
    revision: 1,
    actions: [
      {
        kind: "pass_or_advance" as const,
        actionId: "pass-1",
        intentKind: "end_turn",
        label: { en: "Pass" },
      },
      {
        kind: "play_or_act" as const,
        actionId: "dep-a",
        intentKind: "deploy",
        label: { en: "Deploy A" },
      },
      {
        kind: "play_or_act" as const,
        actionId: "dep-b",
        intentKind: "deploy",
        label: { en: "Deploy B" },
      },
    ],
    prompt: null,
    canConcede: true,
  };
  const pick1 = chooseDefaultBotAction(liveProj, tieLegal, "tie-seed");
  const pick2 = chooseDefaultBotAction(liveProj, tieLegal, "tie-seed");
  assert.deepEqual(pick1, pick2);
  assert.equal(pick1?.intent.kind, "deploy");
});

test("Wave 11: validation closes NaN banlist/maxCopiesPerCard bypass and bounds cardId identifiers", () => {
  const { catalog, format } = deckFixture();

  // NaN and Infinity banlist limits must fail closed (never bypass BANNED_CARD / COPY_LIMIT_EXCEEDED)
  for (const badLimit of [
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
  ]) {
    const res = validateDeckAgainstFormat(
      { sections: { main: ["C-01", "C-02"] } },
      { ...format, banlist: { "C-02": badLimit } },
      catalog,
    );
    assert.equal(res.ok, false);
    if (!res.ok) assert.equal(res.errors[0]?.code, "INVALID_DECK");
  }

  // Non-integer / NaN spec.maxCopiesPerCard also fails closed
  const badCopiesRes = validateDeckAgainstFormat(
    { sections: { main: ["C-01", "C-02"] } },
    {
      ...format,
      deckRules: {
        ...format.deckRules,
        sections: [
          { ...format.deckRules.sections[0]!, maxCopiesPerCard: Number.NaN },
        ],
      },
    },
    catalog,
  );
  assert.equal(badCopiesRes.ok, false);
  if (!badCopiesRes.ok) {
    assert.equal(badCopiesRes.errors[0]?.code, "INVALID_DECK");
  }

  // Empty or oversized cardId fails as INVALID_CARD_ID before UNKNOWN_CARD diagnostic formatting
  for (const badId of ["", "X".repeat(200)]) {
    const badCardRes = validateDeckAgainstFormat(
      { sections: { main: [badId, "C-01"] } },
      format,
      catalog,
    );
    assert.equal(badCardRes.ok, false);
    if (!badCardRes.ok) {
      assert.equal(badCardRes.errors[0]?.code, "INVALID_CARD_ID");
      assert.equal(badCardRes.errors[0]?.path, "/sections/main/0");
    }
  }

  // Bad non-object envelope returns bounded validation failure without spread corruption
  const badEnv = parseWireIntentEnvelope(12345);
  assert.equal(badEnv.ok, false);
  if (!badEnv.ok) assert.equal(badEnv.code, "INVALID_REQUEST");

  // Cross-realm VM plain objects & EntityRefs are accepted while custom classes / built-ins stay rejected
  const crossRef = vm.runInNewContext("({ entityId: 'e1', generation: 0 })");
  assert.equal(isPlainObject(crossRef), true);
  assert.equal(isEntityRef(crossRef), true);
  class CustomObj {}
  assert.equal(isPlainObject(new CustomObj()), false);
  assert.equal(isPlainObject(vm.runInNewContext("new Date()")), false);
});

test("Wave 12: pre-parsed envelope UTF-8 byte estimator parity at MAX_INPUT_BYTES and computeCardSourceDigest extra handling", () => {
  const sampleTexts = [
    "ascii-payload",
    'quoted-"\\-\n-\t-\u0001-ok',
    "日本語と中文テスト",
    "emoji-\u{1F680}-pair",
  ];
  for (const text of sampleTexts) {
    const obj: Record<string, unknown> = {
      protocolVersion: PLATFORM_PROTOCOL_VERSION,
      matchId: "m-byte",
      requestId: "r-byte",
      expectedRevision: 0,
      intent: {
        kind: "note",
        text,
        dropped: undefined,
        nums: [0, -0, 42, 3.5],
      },
    };
    const exactBytes = utf8ByteLength(JSON.stringify(obj));
    assert.ok(exactBytes < MAX_INPUT_BYTES);
    assert.equal(parseWireIntentEnvelope(obj).ok, true);
    assert.equal(
      validateBoundedJsonValue(obj, undefined, undefined, exactBytes).ok,
      true,
    );
    assert.deepEqual(
      validateBoundedJsonValue(obj, undefined, undefined, exactBytes - 1),
      { ok: false, code: "INPUT_LIMIT" },
    );
  }

  // Exact 131,072 B pass vs 131,073 B INPUT_LIMIT on pre-parsed object
  const baseEnv = {
    protocolVersion: PLATFORM_PROTOCOL_VERSION,
    matchId: "m-cap",
    requestId: "r-cap",
    expectedRevision: 1,
    intent: { kind: "pad", data: "" },
  };
  const overhead = utf8ByteLength(JSON.stringify(baseEnv));
  baseEnv.intent.data = "a".repeat(MAX_INPUT_BYTES - overhead);
  assert.equal(utf8ByteLength(JSON.stringify(baseEnv)), MAX_INPUT_BYTES);
  assert.equal(parseWireIntentEnvelope(baseEnv).ok, true);
  baseEnv.intent.data = "a".repeat(MAX_INPUT_BYTES - overhead + 1);
  const overRes = parseWireIntentEnvelope(baseEnv);
  assert.equal(overRes.ok, false);
  if (!overRes.ok) assert.equal(overRes.code, "INPUT_LIMIT");

  // computeCardSourceDigest without extra vs __proto__/sourceDigest extras
  const minCard = {
    cardId: "M-1",
    setId: "S1",
    name: { en: "Min" },
    cardType: "unit",
    colors: ["red"],
    stats: { ap: 2, hp: 2 },
    traits: [],
    keywords: [],
  };
  const d1 = computeCardSourceDigest(minCard);
  const extraProto: Record<string, unknown> = { sourceDigest: "ignored" };
  Object.defineProperty(extraProto, "__proto__", {
    value: { tag: 1 },
    enumerable: true,
    configurable: true,
    writable: true,
  });
  const d2 = computeCardSourceDigest({
    ...minCard,
    extra: { sourceDigest: "x" },
  });
  const d3 = computeCardSourceDigest({ ...minCard, extra: extraProto });
  assert.equal(d1, d2);
  assert.notEqual(d3, d1);
});

test("Wave 13: AuthorityOwner.project enforces live spectator/recentEvents parity and invalid hotseat fallback", () => {
  const base = scenario();
  const baseMod = base.module;
  const teamFormat: FormatPolicy = {
    ...base.format,
    teams: [
      { teamId: "alpha", seats: [0], leaderSeat: 0 },
      { teamId: "beta", seats: [1], leaderSeat: 1 },
    ],
  };
  const leakyAuth = AuthorityOwner.create({
    ...base,
    format: teamFormat,
    module: {
      ...baseMod,
      projectForSeat(state, viewer, ctx) {
        const proj = baseMod.projectForSeat(state, viewer, ctx);
        return {
          ...proj,
          recentEvents: [
            {
              seq: 1,
              kind: "pub",
              visibility: { kind: "public" },
              payload: {},
            },
            {
              seq: 2,
              kind: "priv0",
              visibility: { kind: "seat", seatIndex: 0 },
              payload: {},
            },
            {
              seq: 3,
              kind: "priv1",
              visibility: { kind: "seat", seatIndex: 1 },
              payload: {},
            },
            {
              seq: 4,
              kind: "teamB",
              visibility: { kind: "team", teamId: "beta" },
              payload: {},
            },
          ],
          // Intentionally return non-null legalActions even when viewer is spectator
          legalActions: proj.legalActions ?? {
            seatIndex: 0,
            revision: 0,
            actions: [
              {
                kind: "pass_or_advance",
                actionId: "pass",
                intentKind: "end",
                label: { en: "End" },
              },
            ],
            prompt: null,
            canConcede: false,
          },
        };
      },
    },
  });
  assert.ok(leakyAuth.ok);
  const auth = leakyAuth.value;

  const specProj = auth.project({ kind: "spectator" });
  assert.equal(specProj.protocolVersion, PLATFORM_PROTOCOL_VERSION);
  assert.equal(specProj.schema, PROJECTION_SCHEMA);
  assert.equal("topologyOmitted" in specProj, false);
  assert.equal(specProj.legalActions, null);
  assert.deepEqual(
    specProj.recentEvents.map((e) => e.kind),
    ["pub"],
  );

  const seat0Proj = auth.project({ kind: "seat", seatIndex: 0 });
  assert.deepEqual(
    seat0Proj.recentEvents.map((e) => e.kind),
    ["pub", "priv0"],
  );
  assert.ok(seat0Proj.legalActions !== null);

  const markedCompact = auth.project(
    { kind: "seat", seatIndex: 0 },
    { omitTopology: true, markTopologyOmitted: true },
  );
  assert.equal("topology" in markedCompact, false);
  assert.equal(markedCompact.topologyOmitted, true);
  assert.equal(markedCompact.schema, PROJECTION_SCHEMA);

  // Hotseat fallback for invalid hotseatViewSeat / unknown user
  assert.deepEqual(auth.projectForUser("u0", 99).viewer, {
    kind: "seat",
    seatIndex: 0,
  });
  assert.deepEqual(auth.projectForUser("u0", -1).viewer, {
    kind: "seat",
    seatIndex: 0,
  });
  const unknownProj = auth.projectForUser("outsider", 0);
  assert.deepEqual(unknownProj.viewer, { kind: "spectator" });
  assert.equal(unknownProj.legalActions, null);

  // LifecycleClockManager.extendTurnBudget caps cleanly and leaves decision/reconnect clocks untouched
  const clocks = new LifecycleClockManager(2, 0, {
    turnBudgetMs: 1000,
    decisionBudgetMs: 500,
    reconnectBudgetMs: 800,
  });
  clocks.markConnected(0, 0);
  clocks.setPhase("playing", 0);
  const f: ClockFacts = {
    terminal: false,
    turnNumber: 1,
    turnOwnerSeats: [0],
    decisionSeats: [0],
    turnClockRunning: true,
    decisionClockRunning: false,
  };
  const fTurn: ClockFacts = { ...f, decisionSeats: [] };
  clocks.tick({ ...f, decisionClockRunning: true }, 200);
  assert.equal(clocks.snapshot(f, 200).seats[0]!.decisionRemainingMs, 300);
  clocks.tick(fTurn, 200);
  clocks.tick(fTurn, 900);
  assert.equal(clocks.snapshot(fTurn, 900).seats[0]!.turnRemainingMs, 300);
  assert.equal(clocks.extendTurnBudget(0, 400, 900), 700);
  assert.equal(clocks.extendTurnBudget(0, 500, 850), 850);
  assert.equal(clocks.extendTurnBudget(0, 500), 1000);
  assert.equal(clocks.extendTurnBudget(0, -100), 1000);
  assert.equal(clocks.extendTurnBudget(99, 200), 0);
  assert.equal(clocks.snapshot(fTurn, 900).seats[0]!.decisionRemainingMs, 300);
  assert.equal(clocks.snapshot(fTurn, 900).seats[1]!.reconnectDeadlineMs, 800);
  clocks.markConnected(1, 900);
  assert.equal(clocks.tick(fTurn, 1900)[0]?.kind, "turn");
  assert.equal(clocks.extendTurnBudget(0, 250), 250);
  assert.deepEqual(clocks.tick(fTurn, 1900), []);
});

test("Wave 13: validateFormatSeatRing single_table minSeats bounds and format/deck validation diagnostics", () => {
  const mkSeats = (n: number) =>
    Array.from({ length: n }, (_, seatIndex) => ({ seatIndex }));

  const fmt = {
    roomKind: "single_table" as const,
    seatCount: 4,
    minSeats: 2,
    turnSchedule: "alternating_seat" as const,
  };
  assert.equal(validateFormatSeatRing(fmt, mkSeats(1)).ok, false);
  assert.equal(validateFormatSeatRing(fmt, mkSeats(2)).ok, true);
  assert.equal(validateFormatSeatRing(fmt, mkSeats(3)).ok, true);
  assert.equal(validateFormatSeatRing(fmt, mkSeats(4)).ok, true);
  assert.equal(validateFormatSeatRing(fmt, mkSeats(5)).ok, false);
  assert.equal(
    validateFormatSeatRing({ ...fmt, minSeats: 5 }, mkSeats(4)).ok,
    false,
  );
  assert.equal(
    validateFormatSeatRing({ ...fmt, minSeats: 0 }, mkSeats(2)).ok,
    false,
  );
  assert.equal(
    validateFormatSeatRing(
      {
        roomKind: "single_table",
        seatCount: 0,
        turnSchedule: "alternating_seat",
      },
      mkSeats(1),
    ).ok,
    false,
  );

  const { catalog, format } = deckFixture();
  const invColors = validateDeckAgainstFormat(
    { sections: { main: ["C-01", "C-01"] } },
    {
      ...format,
      deckRules: { ...format.deckRules, minColors: 3, maxColors: 1 },
    },
    catalog,
  );
  assert.equal(invColors.ok, false);
  if (!invColors.ok)
    assert.equal(invColors.errors[0]!.code, "COLOR_COUNT_INVALID");

  const invSection = validateDeckAgainstFormat(
    { sections: { main: ["C-01", "C-01"] } },
    {
      ...format,
      deckRules: {
        sections: [
          { ...format.deckRules.sections[0]!, minCards: 5, maxCards: 2 },
        ],
      },
    },
    catalog,
  );
  assert.equal(invSection.ok, false);
  if (!invSection.ok) {
    assert.equal(invSection.errors[0]!.code, "SECTION_SIZE_INVALID");
  }
});

test("Wave 13: ReplayRecord strict envelope checks, expandReplayTimelineChunk delta parity, and RecipientProjection additive schema", () => {
  const { catalog, format } = deckFixture();
  const baseFormat: FormatPolicy = { ...format };
  delete baseFormat.overrides;
  const replayTopology = {
    layoutMode: "1v1" as const,
    cardZones: [
      {
        zoneId: "hand",
        label: { en: "Hand 0" },
        owner: "seat" as const,
        visibility: "owner_only" as const,
        kind: "fan" as const,
        anchor: "hand" as const,
      },
      {
        zoneId: "temp",
        label: { en: "Temp" },
        owner: "shared" as const,
        visibility: "public" as const,
        kind: "row" as const,
        anchor: "removal" as const,
      },
    ],
  };
  type DeltaState = { step: number; dropTemp?: boolean };
  const deltaMod = {
    packId: "p-delta",
    packVersion: "1.0.0",
    boardTopology: replayTopology,
    validateDeck: () => ok(true as const),
    createInitialState: () => ok<DeltaState>({ step: 0 }),
    dispatch(state: DeltaState, seatIndex: number, intent: { kind: string }) {
      const next: DeltaState = {
        step: state.step + 1,
        dropTemp: state.step + 1 === 2,
      };
      return ok({
        state: next,
        events: [
          {
            seq: 1,
            kind: intent.kind,
            visibility: { kind: "public" as const },
            payload: { s: next.step, seatIndex },
          },
        ],
        gameOver:
          next.step >= 3
            ? { winningSeats: [0], losingSeats: [1], reason: "win" }
            : null,
      });
    },
    projectForSeat(
      state: DeltaState,
      viewer: { kind: "seat"; seatIndex: number } | { kind: "spectator" },
    ) {
      const zones = [
        {
          zoneId: "hand",
          ownerScope: "seat" as const,
          ownerSeat: 0,
          visibility: "owner_only" as const,
          count: state.step + 1,
          entities: [],
        },
        {
          zoneId: "hand",
          ownerScope: "seat" as const,
          ownerSeat: 1,
          visibility: "owner_only" as const,
          count: 1,
          entities: [],
        },
      ];
      if (!state.dropTemp) {
        zones.push({
          zoneId: "temp",
          ownerScope: "shared" as const,
          visibility: "public" as const,
          count: state.step,
          entities: [],
        } as unknown as (typeof zones)[number]);
      }
      return {
        protocolVersion: PLATFORM_PROTOCOL_VERSION,
        matchId: "m-delta",
        packId: "p-delta",
        packVersion: "1.0.0",
        formatId: format.formatId,
        revision: state.step,
        turnNumber: 1,
        phase: "playing",
        viewer,
        seats: [
          {
            seatIndex: 0,
            playerId: "p0",
            connected: true,
            eliminated: false,
          },
          {
            seatIndex: 1,
            playerId: "p1",
            connected: true,
            eliminated: false,
          },
        ],
        turn: {
          activeSeats: [state.step % 2],
          turnDirection: "clockwise" as const,
          prioritySeats: [state.step % 2],
        },
        topology: replayTopology,
        zones,
        combat: null,
        recentEvents: [],
        legalActions: null,
        gameOver: null,
        customBadge: `b-${state.step}`,
      };
    },
    queryLegalActions: (state: DeltaState, seatIndex: number) => ({
      seatIndex,
      revision: state.step,
      actions: [],
      prompt: null,
      canConcede: true,
    }),
    extractClockFacts: (state: DeltaState) => ({
      terminal: state.step >= 3,
      turnNumber: 1,
      turnOwnerSeats: [0],
      decisionSeats: [],
      turnClockRunning: true,
      decisionClockRunning: false,
    }),
  };

  const seed = {
    matchId: "m-delta",
    packId: "p-delta",
    packVersion: "1.0.0",
    formatId: format.formatId,
    randomSeed: "seed-delta",
    seats: [
      {
        seatIndex: 0,
        playerId: "p0",
        deck: { sections: { main: ["C-01", "C-01"] } },
      },
      {
        seatIndex: 1,
        playerId: "p1",
        deck: { sections: { main: ["C-01", "C-01"] } },
      },
    ],
  };
  const authRes = AuthorityOwner.create({
    module: deltaMod,
    seed,
    format: baseFormat,
    catalog: { ...catalog, schema: PACK_CATALOG_SCHEMA },
    membership: [
      { userId: "p0", seatIndex: 0 },
      { userId: "p1", seatIndex: 1 },
    ],
  });
  assert.ok(authRes.ok);
  const auth = authRes.value;
  for (let s = 0; s < 3; s++) {
    const r = auth.dispatch(`p${s % 2}`, {
      protocolVersion: PLATFORM_PROTOCOL_VERSION,
      matchId: "m-delta",
      requestId: `d-${s}`,
      expectedRevision: s,
      intent: { kind: "step" },
    });
    assert.equal(r.receipt.result, "accepted");
  }
  const legacyReplay: ReplayRecord = {
    replayId: "rep-legacy",
    packId: "p-delta",
    packVersion: "1.0.0",
    formatId: format.formatId,
    recordedAtMs: 100,
    seed,
    actions: auth.getActionLog(),
    gameOver: auth.getGameOver(),
  };

  // Legacy undefined schema passes both buildReplayTimelineChunk and redactReplayRecord
  const full = buildReplayTimeline({
    replay: legacyReplay,
    module: deltaMod,
    format: baseFormat,
    catalog,
    viewer: { kind: "spectator" },
  });
  assert.ok(full.ok);
  const redactedLegacy = redactReplayRecord(legacyReplay);
  assert.equal(redactedLegacy.schema, "tcg-replay-1");

  // Full chunk deltaEncode round-trip + compound zone removal & re-add
  const deltaChunk = buildReplayTimelineChunk({
    replay: { ...legacyReplay, schema: "tcg-replay-1" },
    module: deltaMod,
    format: baseFormat,
    catalog,
    viewer: { kind: "spectator" },
    includeLegalActions: true,
    omitFrameTopology: true,
    deltaEncode: true,
  });
  assert.ok(deltaChunk.ok);
  assert.equal(deltaChunk.value.frames.length, 1);
  assert.equal(deltaChunk.value.deltaFrames?.length, 3);
  assert.equal(
    deltaChunk.value.deltaFrames![1]!.removedZones?.[0]?.zoneId,
    "temp",
  );
  const expanded = expandReplayTimelineChunk(
    JSON.parse(JSON.stringify(deltaChunk.value)),
  );
  assert.deepEqual(expanded, full.value);

  // Paginated deltaEncode truncation aligns maxFrames across frames[0] + deltaFrames
  const page1 = buildReplayTimelineChunk({
    replay: legacyReplay,
    module: deltaMod,
    format: baseFormat,
    catalog,
    viewer: { kind: "spectator" },
    includeLegalActions: true,
    omitFrameTopology: true,
    deltaEncode: true,
    maxFrames: 2,
  });
  assert.ok(page1.ok);
  assert.equal(page1.value.truncated, true);
  assert.equal(page1.value.nextStartStep, 2);
  assert.deepEqual(
    expandReplayTimelineChunk(page1.value),
    full.value.slice(0, 2),
  );

  // Strict ReplayRecord envelope rejections
  const badSchema = buildReplayTimelineChunk({
    replay: {
      ...legacyReplay,
      schema: "tcg-replay-99" as unknown as "tcg-replay-1",
    },
    module: deltaMod,
    format: baseFormat,
    catalog,
    viewer: { kind: "spectator" },
  });
  assert.equal(badSchema.ok, false);
  if (!badSchema.ok)
    assert.equal(badSchema.errors[0]!.code, "INVALID_REPLAY_PARAMS");

  assert.throws(
    () =>
      redactReplayRecord({
        ...legacyReplay,
        actions: new Array(MAX_REPLAY_ACTIONS + 1).fill(
          legacyReplay.actions[0]!,
        ),
      }),
    /MAX_REPLAY_ACTIONS/,
  );
  assert.throws(
    () =>
      redactReplayRecord({
        ...legacyReplay,
        seed: {
          ...seed,
          seats: [{ seatIndex: 0, playerId: "", deck: { sections: {} } }],
        },
      }),
    /Malformed SeatSeed/,
  );
});

test("Wave 13: pooled sha256 scratch buffers and sha256FirstUint32 match NIST vectors and slice-hex outputs", () => {
  assert.equal(
    sha256(""),
    "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  );
  assert.equal(
    sha256("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"),
    "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1",
  );

  // Error recovery leaves pooled scratch buffers uncorrupted
  assert.throws(() => sha256(123 as unknown as string), TypeError);
  assert.throws(() => sha256FirstUint32(null as unknown as string), TypeError);

  const samples = [
    "",
    "abc",
    "a".repeat(55),
    "a".repeat(56),
    "a".repeat(64),
    "a".repeat(128),
    "Unicode-日本語-🛡️-test-\uD800",
  ];
  for (let round = 0; round < 10; round++) {
    for (const s of samples) {
      const hex = sha256(s);
      const u32 = sha256FirstUint32(s);
      assert.equal(u32, parseInt(hex.slice(0, 8), 16));
      assert.ok(u32 >= 0 && u32 <= 0xffffffff);
    }
  }
});

test("Wave 14: @tcg/platform-kernel/replay has zero node:* imports and expandReplayTimelineChunk handles paginated deltas, custom field removal, and malformed chunks", () => {
  // 1) Browser-safety AST/source scan across all files under packages/platform-kernel/src
  assert.equal(expandReplaySubpath, expandReplayTimelineChunk);
  const srcDir = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../src",
  );
  const srcFiles = fs
    .readdirSync(srcDir)
    .filter((f) => f.endsWith(".ts"))
    .sort();
  assert.ok(srcFiles.includes("replay-expand.ts"));
  for (const fileName of srcFiles) {
    const srcText = fs.readFileSync(path.join(srcDir, fileName), "utf8");
    assert.equal(
      /\b(?:from\s+["']node:|import\s*\(\s*["']node:)/.test(srcText),
      false,
      `${fileName} must not import node:* built-ins`,
    );
    assert.equal(
      /(?:^|[^\w$.])(?:process\.|Buffer\.|require\s*\()/m.test(srcText),
      false,
      `${fileName} must not reference Node-only globals`,
    );
  }
  const replayExpandText = fs.readFileSync(
    path.join(srcDir, "replay-expand.ts"),
    "utf8",
  );
  for (const forbiddenDep of [
    "authority.js",
    "seat-ring.js",
    "validation.js",
    "lifecycle.js",
    "practice-bot.js",
    "replay.js",
  ]) {
    assert.equal(
      replayExpandText.includes(forbiddenDep),
      false,
      `replay-expand.ts must not depend on ${forbiddenDep}`,
    );
  }

  // 2) Custom field additions/removals across steps + paginated deltaEncode parity
  type CustomState = { step: number };
  type CustomIntent = { kind: "advance" };
  const base = scenario();
  const baseFormat: FormatPolicy = {
    ...base.format,
    formatId: "fmt-w14-delta",
    seatCount: 2,
    deckRules: {
      sections: [
        {
          sectionId: "main",
          label: { en: "Main" },
          minCards: 2,
          maxCards: 10,
          maxCopiesPerCard: 4,
          allowedCardTypes: ["unit"],
        },
      ],
      minColors: 0,
      maxColors: 2,
    },
  };
  const customMod: GameModule<CustomState, CustomIntent> = {
    packId: "p-w14-delta",
    packVersion: "1.0.0",
    boardTopology: {
      layoutMode: "1v1",
      cardZones: [
        {
          zoneId: "board",
          label: { en: "Board" },
          owner: "shared",
          visibility: "public",
          kind: "row",
          anchor: "front_row",
        },
      ],
    },
    validateDeck: () => ok(true),
    createInitialState: () => ok({ step: 0 }),
    dispatch: (state, _seat, intent) => {
      if (intent.kind !== "advance") {
        return fail("UNKNOWN_INTENT", "Expected advance");
      }
      const nextStep = state.step + 1;
      return ok({
        state: { step: nextStep },
        events: [
          {
            seq: 0,
            kind: "advanced",
            payload: { step: nextStep },
          },
        ],
        gameOver:
          nextStep >= 5
            ? { reason: "goal", winningSeats: [0], losingSeats: [1] }
            : null,
      });
    },
    projectForSeat: (state, viewer, ctx) => {
      const baseProj: RecipientProjection & Record<string, unknown> = {
        protocolVersion: PLATFORM_PROTOCOL_VERSION,
        matchId: "m-w14-delta",
        packId: "p-w14-delta",
        packVersion: "1.0.0",
        formatId: baseFormat.formatId,
        revision: state.step,
        turnNumber: state.step + 1,
        phase: state.step >= 3 ? "combat" : "setup",
        viewer,
        seats: [
          { seatIndex: 0, playerId: "p0", eliminated: false },
          { seatIndex: 1, playerId: "p1", eliminated: false },
        ],
        turn: {
          activeSeats: [state.step % 2],
          turnDirection: "clockwise",
          prioritySeats: [state.step % 2],
        },
        topology: customMod.boardTopology,
        zones: [
          {
            zoneId: "board",
            ownerScope: "shared",
            visibility: "public",
            count: state.step,
            entities: [],
          },
        ],
        combat: null,
        recentEvents: [],
        legalActions:
          viewer.kind === "seat" && !ctx.skipLegalActions
            ? {
                seatIndex: viewer.seatIndex,
                revision: state.step,
                actions: [],
                prompt: null,
                canConcede: true,
              }
            : null,
        gameOver:
          state.step >= 5
            ? { reason: "goal", winningSeats: [0], losingSeats: [1] }
            : null,
      };
      if (state.step <= 1) {
        baseProj.customPhaseBadge = `setup-${state.step}`;
      } else if (state.step >= 3) {
        baseProj.customTurnTag = `combat-${state.step}`;
      }
      return baseProj;
    },
    queryLegalActions: (state, seatIndex) => ({
      seatIndex,
      revision: state.step,
      actions: [],
      prompt: null,
      canConcede: true,
    }),
    extractClockFacts: (state) => ({
      terminal: state.step >= 5,
      turnNumber: state.step + 1,
      turnOwnerSeats: [state.step % 2],
      decisionSeats: [],
      turnClockRunning: state.step < 5,
      decisionClockRunning: false,
    }),
  };

  const catalog: CardCatalog = {
    schema: PACK_CATALOG_SCHEMA,
    packId: "p-w14-delta",
    packVersion: "1.0.0",
    cards: {
      "C-01": {
        cardId: "C-01",
        setId: "S1",
        name: { en: "Spark" },
        cardType: "unit",
        colors: ["red"],
        stats: {},
        traits: [],
        keywords: [],
      },
    },
  };
  const seed = {
    matchId: "m-w14-delta",
    packId: "p-w14-delta",
    packVersion: "1.0.0",
    formatId: baseFormat.formatId,
    randomSeed: "seed-w14-delta",
    seats: [
      {
        seatIndex: 0,
        playerId: "p0",
        deck: { sections: { main: ["C-01", "C-01"] } },
      },
      {
        seatIndex: 1,
        playerId: "p1",
        deck: { sections: { main: ["C-01", "C-01"] } },
      },
    ],
  };
  const authRes = AuthorityOwner.create({
    module: customMod,
    seed,
    format: baseFormat,
    catalog,
    membership: [
      { userId: "p0", seatIndex: 0 },
      { userId: "p1", seatIndex: 1 },
    ],
  });
  assert.ok(authRes.ok);
  const auth = authRes.value;
  for (let i = 0; i < 5; i++) {
    const res = auth.dispatch(`p${i % 2}`, {
      protocolVersion: PLATFORM_PROTOCOL_VERSION,
      matchId: "m-w14-delta",
      requestId: `w14-adv-${i}`,
      expectedRevision: i,
      intent: { kind: "advance" },
    });
    assert.equal(res.receipt.result, "accepted");
  }
  const replay: ReplayRecord = {
    schema: "tcg-replay-1",
    replayId: "rep-w14-delta",
    packId: "p-w14-delta",
    packVersion: "1.0.0",
    formatId: baseFormat.formatId,
    recordedAtMs: 500,
    seed,
    actions: auth.getActionLog(),
    gameOver: auth.getGameOver(),
  };

  // Non-boolean deltaEncode rejected fail-closed with INVALID_REPLAY_PARAMS
  const badDeltaFlag = buildReplayTimelineChunk({
    replay,
    module: customMod,
    format: baseFormat,
    catalog,
    viewer: { kind: "spectator" },
    deltaEncode: "yes" as unknown as boolean,
  });
  assert.equal(badDeltaFlag.ok, false);
  if (!badDeltaFlag.ok) {
    assert.equal(badDeltaFlag.errors[0]!.code, "INVALID_REPLAY_PARAMS");
  }

  for (const viewer of [
    { kind: "seat", seatIndex: 0 } as const,
    { kind: "spectator" } as const,
  ]) {
    const full = buildReplayTimeline({
      replay,
      module: customMod,
      format: baseFormat,
      catalog,
      viewer,
    });
    assert.ok(full.ok);

    // Custom field additions & deletions across turns never leak stale keys
    const fullDelta = buildReplayTimelineChunk({
      replay,
      module: customMod,
      format: baseFormat,
      catalog,
      viewer,
      includeLegalActions: true,
      omitFrameTopology: true,
      deltaEncode: true,
    });
    assert.ok(fullDelta.ok);
    const expandedFull = expandReplaySubpath(
      JSON.parse(JSON.stringify(fullDelta.value)) as ReplayTimelineChunk,
    );
    assert.deepEqual(expandedFull, full.value);
    const step1 = expandedFull[1]!.projection as unknown as Record<
      string,
      unknown
    >;
    const step2 = expandedFull[2]!.projection as unknown as Record<
      string,
      unknown
    >;
    const step3 = expandedFull[3]!.projection as unknown as Record<
      string,
      unknown
    >;
    assert.equal(step1.customPhaseBadge, "setup-1");
    assert.equal("customPhaseBadge" in step2, false);
    assert.equal(step3.customTurnTag, "combat-3");
    assert.equal("customPhaseBadge" in step3, false);

    // Multi-page pagination across maxFrames = 1, 2, 7, 50 yields identical frames with 0 gaps/dupes
    for (const maxFrames of [1, 2, 7, 50]) {
      const hydrated: ReplayFrame[] = [];
      let cursor = 0;
      let cp: ReplayCheckpoint | undefined;
      let guard = 0;
      while (guard++ < 20) {
        const page = buildReplayTimelineChunk({
          replay,
          module: customMod,
          format: baseFormat,
          catalog,
          viewer,
          startStep: cursor,
          maxFrames,
          includeLegalActions: true,
          omitFrameTopology: true,
          deltaEncode: true,
          ...(cp ? { checkpoint: cp } : {}),
        });
        assert.ok(page.ok);
        hydrated.push(...expandReplaySubpath(page.value));
        if (!page.value.truncated) break;
        cp = page.value.checkpoint;
        cursor = page.value.nextStartStep;
      }
      assert.deepEqual(hydrated, full.value);
      assert.deepEqual(
        hydrated.map((f) => f.stepIndex),
        full.value.map((f) => f.stepIndex),
      );
    }
  }

  // 3) Malformed chunks & __proto__ sanitization fail safely
  const sampleDeltaChunk = buildReplayTimelineChunk({
    replay,
    module: customMod,
    format: baseFormat,
    catalog,
    viewer: { kind: "spectator" },
    omitFrameTopology: true,
    deltaEncode: true,
  });
  assert.ok(sampleDeltaChunk.ok);
  const sampleDelta = sampleDeltaChunk.value.deltaFrames![0]!;

  assert.throws(
    () =>
      expandReplaySubpath({
        totalFrames: 2,
        startStep: 0,
        nextStartStep: 2,
        truncated: false,
        frames: [],
        deltaFrames: [sampleDelta],
      }),
    /anchor frame/,
  );
  assert.throws(
    () =>
      expandReplaySubpath({
        totalFrames: 2,
        startStep: 0,
        nextStartStep: 2,
        truncated: false,
        frames: sampleDeltaChunk.value.frames,
        deltaFrames: {} as unknown as NonNullable<
          ReplayTimelineChunk["deltaFrames"]
        >,
      }),
    TypeError,
  );
  assert.throws(
    () =>
      expandReplaySubpath({
        totalFrames: 2,
        startStep: 0,
        nextStartStep: 2,
        truncated: false,
        frames: sampleDeltaChunk.value.frames,
        deltaFrames: [
          {
            ...sampleDelta,
            changedZones: null as unknown as typeof sampleDelta.changedZones,
          },
        ],
      }),
    TypeError,
  );
  assert.throws(
    () =>
      expandReplaySubpath({
        totalFrames: 2,
        startStep: 0,
        nextStartStep: 2,
        truncated: false,
        frames: sampleDeltaChunk.value.frames,
        deltaFrames: [
          {
            ...sampleDelta,
            removedZones: [
              { zoneId: "board", ownerScope: "invalid" as "shared" },
            ],
          },
        ],
      }),
    TypeError,
  );
  assert.throws(
    () =>
      expandReplaySubpath({
        totalFrames: 1,
        startStep: 0,
        nextStartStep: 1,
        truncated: false,
        frames: sampleDeltaChunk.value.frames,
      }),
    TypeError,
  );

  // __proto__ / constructor / prototype in parsed JSON customFields cannot pollute prototype or attach
  const parsedWireChunk = JSON.parse(
    JSON.stringify({
      ...sampleDeltaChunk.value,
      deltaFrames: [
        {
          ...sampleDelta,
          customFields: "__REPLACE__",
        },
      ],
    }).replace(
      '"__REPLACE__"',
      '{"__proto__":{"pollutedW14":true},"constructor":{"bad":1},"prototype":{"bad":2},"safeBadge":"verified"}',
    ),
  ) as ReplayTimelineChunk;
  const sanitized = expandReplaySubpath(parsedWireChunk);
  const hydratedProj = sanitized[1]!.projection as unknown as Record<
    string,
    unknown
  >;
  assert.equal(hydratedProj.safeBadge, "verified");
  assert.equal(
    Object.prototype.hasOwnProperty.call(hydratedProj, "__proto__"),
    false,
  );
  assert.equal(
    Object.prototype.hasOwnProperty.call(hydratedProj, "constructor"),
    false,
  );
  assert.equal(
    Object.prototype.hasOwnProperty.call(hydratedProj, "prototype"),
    false,
  );
  assert.equal(
    (Object.prototype as Record<string, unknown>).pollutedW14,
    undefined,
  );
});

test("Wave 15 validation.ts: rejects non-plain format/catalog/banlist/maxCopiesPerCard and unknown deck sections", () => {
  const catalog: CardCatalog = {
    packId: "w15-pack",
    packVersion: "1.0.0",
    cards: {
      "C-1": {
        cardId: "C-1",
        name: { en: "Spark" },
        cardType: "unit",
        setId: "CORE",
        colors: ["red"],
        cost: 1,
        stats: { ap: 1, hp: 1 },
        traits: [],
        keywords: [],
      },
    },
  };
  const validFormat: FormatPolicy = {
    formatId: "w15-duel",
    name: { en: "Duel" },
    seatCount: 2,
    turnSchedule: "alternating_seat",
    roomKind: "single_table",
    deckRules: {
      sections: [
        {
          sectionId: "main",
          label: { en: "Main" },
          minCards: 1,
          maxCards: 10,
          maxCopiesPerCard: 4,
          allowedCardTypes: ["unit"],
        },
      ],
    },
    banlist: {},
  };

  assert.equal(
    validateDeckAgainstFormat(
      { sections: { main: ["C-1"] } },
      validFormat,
      catalog,
    ).ok,
    true,
  );

  // Undefined banlist remains accepted when format omits banlist.
  const noBanlistFormat: FormatPolicy = {
    ...validFormat,
    banlist: undefined as unknown as Record<string, number>,
  };
  assert.equal(
    validateDeckAgainstFormat(
      { sections: { main: ["C-1"] } },
      noBanlistFormat,
      catalog,
    ).ok,
    true,
  );

  // Non-plain format / deckRules / catalog.cards
  const badFormatRes = validateDeckAgainstFormat(
    { sections: { main: ["C-1"] } },
    [] as unknown as FormatPolicy,
    catalog,
  );
  assert.equal(badFormatRes.ok, false);
  assert.equal(badFormatRes.errors[0]?.code, "INVALID_DECK");

  const badDeckRulesRes = validateDeckAgainstFormat(
    { sections: { main: ["C-1"] } },
    { ...validFormat, deckRules: null as unknown as FormatPolicy["deckRules"] },
    catalog,
  );
  assert.equal(badDeckRulesRes.ok, false);
  assert.equal(badDeckRulesRes.errors[0]?.code, "INVALID_DECK");

  const badCatalogRes = validateDeckAgainstFormat(
    { sections: { main: ["C-1"] } },
    validFormat,
    { ...catalog, cards: [] as unknown as CardCatalog["cards"] },
  );
  assert.equal(badCatalogRes.ok, false);
  assert.equal(badCatalogRes.errors[0]?.code, "INVALID_DECK");

  // Non-integer or negative maxCopiesPerCard
  const negMaxCopies = validateDeckAgainstFormat(
    { sections: { main: ["C-1"] } },
    {
      ...validFormat,
      deckRules: {
        sections: [
          { ...validFormat.deckRules.sections[0]!, maxCopiesPerCard: -1 },
        ],
      },
    },
    catalog,
  );
  assert.equal(negMaxCopies.ok, false);
  assert.equal(negMaxCopies.errors[0]?.code, "INVALID_DECK");

  // Non-plain banlist, fractional ban limit (INVALID_DECK), and negative ban limit (BANNED_CARD)
  const badBanlistType = validateDeckAgainstFormat(
    { sections: { main: ["C-1"] } },
    { ...validFormat, banlist: [] as unknown as Record<string, number> },
    catalog,
  );
  assert.equal(badBanlistType.ok, false);
  assert.equal(badBanlistType.errors[0]?.code, "INVALID_DECK");

  const fracBanLimit = validateDeckAgainstFormat(
    { sections: { main: ["C-1"] } },
    { ...validFormat, banlist: { "C-1": 1.5 } },
    catalog,
  );
  assert.equal(fracBanLimit.ok, false);
  assert.equal(fracBanLimit.errors[0]?.code, "INVALID_DECK");

  const negBanLimit = validateDeckAgainstFormat(
    { sections: { main: ["C-1"] } },
    { ...validFormat, banlist: { "C-1": -1 } },
    catalog,
  );
  assert.equal(negBanLimit.ok, false);
  assert.equal(negBanLimit.errors[0]?.code, "BANNED_CARD");

  // Unknown deck section key must be rejected with path /sections/<extraKey>
  const extraSectionRes = validateDeckAgainstFormat(
    { sections: { main: ["C-1"], extraUnknown: ["C-1"] } },
    validFormat,
    catalog,
  );
  assert.equal(extraSectionRes.ok, false);
  assert.equal(extraSectionRes.errors[0]?.code, "INVALID_DECK");
  assert.equal(extraSectionRes.errors[0]?.path, "/sections/extraUnknown");
});

test("Wave 15 seat-ring.ts: enforces plain structures, dense 0..N-1 seats, team >= 2, and dedupes N-pattern order", () => {
  // buildNPatternOrder skips non-plain/non-array teams and deduplicates duplicate seat indices.
  const order = buildNPatternOrder([
    null as unknown as { teamId: string; seats: number[]; leaderSeat: number },
    { teamId: "alpha", seats: [0, 2, 0], leaderSeat: 0 },
    { teamId: "bad", seats: "nope" as unknown as number[], leaderSeat: 0 },
    { teamId: "beta", seats: [1, 3, 2], leaderSeat: 1 },
  ]);
  assert.deepEqual(order, [0, 1, 2, 3]);

  const goodSeats = [0, 1, 2, 3].map((seatIndex) => ({
    seatIndex,
    playerId: `p${seatIndex}`,
    eliminated: false,
  }));
  const twoTeams = [
    { teamId: "alpha", seats: [0, 2], leaderSeat: 0 },
    { teamId: "beta", seats: [1, 3], leaderSeat: 1 },
  ];

  // validateSeatRing guards
  assert.equal(
    validateSeatRing("bad" as unknown as typeof goodSeats).ok,
    false,
  );
  assert.equal(
    validateSeatRing([null as unknown as (typeof goodSeats)[number]]).ok,
    false,
  );
  assert.equal(
    validateSeatRing(goodSeats, "bad" as unknown as typeof twoTeams).ok,
    false,
  );
  assert.equal(
    validateSeatRing(goodSeats, [
      { teamId: "only", seats: [0, 1], leaderSeat: 0 },
    ]).ok,
    false,
  );
  assert.equal(validateSeatRing(goodSeats, twoTeams).ok, true);

  // validateFormatSeatRing rejects sparse seatIndex, non-plain policy, and single-team team schedule
  assert.equal(
    validateFormatSeatRing(
      "bad" as unknown as Parameters<typeof validateFormatSeatRing>[0],
      goodSeats,
    ).ok,
    false,
  );
  const sparseSeats = [2, 5, 7, 9].map((seatIndex) => ({
    seatIndex,
    playerId: `p${seatIndex}`,
    eliminated: false,
  }));
  assert.equal(
    validateFormatSeatRing(
      {
        seatCount: 4,
        minSeats: 2,
        turnSchedule: "alternating_seat",
        roomKind: "single_table",
      },
      sparseSeats,
    ).ok,
    false,
  );
  assert.equal(
    validateFormatSeatRing(
      {
        seatCount: 2,
        turnSchedule: "simultaneous_team",
        roomKind: "team_series",
        teams: [{ teamId: "only", seats: [0, 1], leaderSeat: 0 }],
      },
      goodSeats.slice(0, 2),
    ).ok,
    false,
  );
});
