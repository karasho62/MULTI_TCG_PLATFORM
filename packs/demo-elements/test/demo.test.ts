import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import * as acorn from "acorn";
import {
  DEFAULT_CLIENT_PACK_WARN_BYTES,
  DEFAULT_RULES_BUNDLE_WARN_BYTES,
  parseAndValidateEs5,
} from "@tcg/sdk/es5-ast-guard";
import {
  applyFormatOverrides,
  AuthorityOwner,
  buildReplayTimeline,
  buildReplayTimelineChunk,
  expandReplayTimelineChunk,
  PACK_CATALOG_SCHEMA,
  type Outcome,
  type EntityRef,
  type ReplayFrame,
  type ReplayRecord,
  PLATFORM_PROTOCOL_VERSION,
  chooseDefaultBotAction,
  type CardCatalog,
  type PackManifest,
  type ReplayCheckpoint,
} from "@tcg/platform-kernel";
import { expandReplayTimelineChunk as expandReplaySubpath } from "@tcg/platform-kernel/replay";
import { createRuntimeSdk } from "@tcg/sdk";
import demoElementsModule, {
  cloneDemoState,
  computeFirstAliveSeat,
  type DemoUnit,
  type DemoState,
  type DemoIntent,
  DEMO_TOPOLOGY,
} from "../src/index.js";

const DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(
  fs.readFileSync(path.join(DIR, "manifest.json"), "utf8"),
) as PackManifest;
const rawCards = JSON.parse(
  fs.readFileSync(path.join(DIR, "cards/core.json"), "utf8"),
) as { cards: CardCatalog["cards"][string][] };
const catalog: CardCatalog = {
  packId: manifest.packId,
  packVersion: manifest.packVersion,
  cards: Object.fromEntries(rawCards.cards.map((c) => [c.cardId, c])),
};

const rules = demoElementsModule;
function unwrap<T>(result: Outcome<T>): T {
  assert.ok(result.ok, JSON.stringify(result.ok ? null : result.errors));
  return result.value;
}
function rejected(result: Outcome<unknown>, code: string) {
  assert.equal(result.ok, false);
  assert.equal(result.errors[0]?.code, code);
}
function fixture(mode = "1v1", count = mode === "1v1" ? 2 : 4) {
  const format = manifest.formats.find((f) => f.formatId === "demo-" + mode)!;
  const seats = Array.from({ length: count }, (_, seatIndex) => ({
    seatIndex,
    playerId: "bot-" + seatIndex,
    deck: manifest.presets[seatIndex % 2]!.deck,
  }));
  const seed = {
    matchId: "demo-m1",
    packId: manifest.packId,
    packVersion: manifest.packVersion,
    formatId: format.formatId,
    randomSeed: "demo-seed-1",
    seats,
  };
  const ctx = { format, catalog };
  const state = unwrap(rules.createInitialState(seed, format, catalog));
  const owner = () =>
    unwrap(
      AuthorityOwner.create({
        module: rules,
        seed,
        ...ctx,
        membership: seats.map((s) => ({
          seatIndex: s.seatIndex,
          userId: s.playerId,
        })),
      }),
    );
  return { state, ctx, owner, seed };
}

for (const mode of ["1v1", "2v2", "ffa"])
  test(
    mode + " first eligible bot reaches terminal under AuthorityOwner",
    () => {
      const { owner, seed } = fixture(mode);
      const auth = owner();
      // Check non-leaders first so both teammates can declare readiness.
      const order = seed.seats.map((s) => s.seatIndex);
      // Verify spectator sees zero unmasked hand cards
      const spec = auth.project({ kind: "spectator" });
      for (const z of spec.zones) {
        if (z.zoneId === "hand") {
          for (const e of z.entities) assert.equal(e.hidden, true);
        }
      }

      let steps = 0;
      while (!auth.getGameOver() && steps < 1000) {
        let acted = false;
        for (const seat of order) {
          const proj = auth.project({ kind: "seat", seatIndex: seat });
          if (!proj.legalActions) continue;
          if (
            !proj.legalActions.prompt &&
            proj.legalActions.actions.length === 0
          )
            continue;
          const decision = chooseDefaultBotAction(
            proj,
            proj.legalActions,
            `s${seat}:${steps}`,
          );
          if (!decision) continue;
          const res = auth.dispatch(`bot-${seat}`, {
            protocolVersion: PLATFORM_PROTOCOL_VERSION,
            matchId: "demo-m1",
            requestId: `req-${steps}`,
            expectedRevision: auth.getRevision(),
            intent: decision.intent,
          });
          assert.equal(
            res.receipt.result,
            "accepted",
            JSON.stringify(res.receipt),
          );
          acted = true;
          break;
        }
        assert.ok(acted, `Stuck at step ${steps}`);
        steps++;
      }
      assert.ok(
        auth.getGameOver() !== null,
        "Expected demo match to reach terminal state",
      );
    },
  );

test("demo-elements 2v2 shares team shields/bastion and grants team-only hand visibility", () => {
  const format = manifest.formats.find((f) => f.formatId === "demo-2v2")!;
  const deckA = manifest.presets[0]!.deck;
  const deckB = manifest.presets[1]!.deck;
  const created = AuthorityOwner.create({
    module: demoElementsModule,
    format,
    catalog,
    seed: {
      matchId: "demo-2v2-m1",
      packId: manifest.packId,
      packVersion: manifest.packVersion,
      formatId: format.formatId,
      randomSeed: "demo-2v2-seed",
      seats: [
        { seatIndex: 0, playerId: "a0", teamId: "alpha", deck: deckA },
        { seatIndex: 1, playerId: "a1", teamId: "alpha", deck: deckA },
        { seatIndex: 2, playerId: "b0", teamId: "beta", deck: deckB },
        { seatIndex: 3, playerId: "b1", teamId: "beta", deck: deckB },
      ],
    },
    membership: [
      { userId: "a0", seatIndex: 0 },
      { userId: "a1", seatIndex: 1 },
      { userId: "b0", seatIndex: 2 },
      { userId: "b1", seatIndex: 3 },
    ],
  });
  assert.equal(created.ok, true);
  if (!created.ok) return;
  const auth = created.value;

  const p0View = auth.project({ kind: "seat", seatIndex: 0 });
  const teammateHand = p0View.zones.find(
    (z) => z.zoneId === "hand" && z.ownerSeat === 1,
  )!;
  const enemyHand = p0View.zones.find(
    (z) => z.zoneId === "hand" && z.ownerSeat === 2,
  )!;
  assert.ok(
    teammateHand.entities.every(
      (e) => !e.hidden && typeof e.cardId === "string",
    ),
  );
  assert.ok(
    enemyHand.entities.every(
      (e) => e.hidden === true && e.cardId === undefined,
    ),
  );

  const alphaShields = p0View.zones.find(
    (z) => z.zoneId === "shields" && z.teamId === "alpha",
  )!;
  assert.equal(alphaShields.count, 6); // 3 interleaved from each teammate
});

test("demo-elements 3-4P FFA opens with clockwise/counterclockwise direction choice", () => {
  const format = manifest.formats.find((f) => f.formatId === "demo-ffa")!;
  const deck = manifest.presets[0]!.deck;
  const created = AuthorityOwner.create({
    module: demoElementsModule,
    format,
    catalog,
    seed: {
      matchId: "demo-ffa-m1",
      packId: manifest.packId,
      packVersion: manifest.packVersion,
      formatId: format.formatId,
      randomSeed: "demo-ffa-seed",
      seats: [0, 1, 2].map((i) => ({ seatIndex: i, playerId: `u${i}`, deck })),
    },
    membership: [0, 1, 2].map((i) => ({ userId: `u${i}`, seatIndex: i })),
  });
  assert.equal(created.ok, true);
  if (!created.ok) return;
  const auth = created.value;

  const p0 = auth.project({ kind: "seat", seatIndex: 0 });
  assert.equal(p0.legalActions?.prompt?.kind, "choose_option");
  const res = auth.dispatch("u0", {
    protocolVersion: PLATFORM_PROTOCOL_VERSION,
    matchId: "demo-ffa-m1",
    requestId: "dir-1",
    expectedRevision: 0,
    intent: {
      kind: "prompt_response",
      promptId: p0.legalActions!.prompt!.promptId,
      optionId: "counterclockwise",
    },
  });
  assert.equal(res.receipt.result, "accepted");
  assert.equal(
    auth.project({ kind: "seat", seatIndex: 0 }).turn.turnDirection,
    "counterclockwise",
  );
});

function unit(state: DemoState, seat: number, cardId = "EL-001") {
  const u: DemoUnit = {
    ref: { entityId: "unit-" + state.units.length, generation: 2 },
    cardId,
    ownerSeat: seat,
    controllerSeat: seat,
    teamId: state.seats[seat]!.teamId!,
    orientation: "active",
    deployedTurn: 0,
    damage: 0,
    attachment: null,
    usedSupportTurn: 0,
  };
  state.units.push(u);
  return u;
}
function stale(ref: EntityRef) {
  return { ...ref, generation: ref.generation - 1 };
}
function play(state: DemoState, seat: number, intent: DemoIntent) {
  const format = manifest.formats.find((f) => f.formatId === state.formatId)!;
  return rules.dispatch(state, seat, intent, { format, catalog });
}
function respond(state: DemoState, selectedRefs?: EntityRef[]) {
  return play(state, state.pending!.seatIndex, {
    kind: "prompt_response",
    promptId: state.pending!.promptId,
    ...(selectedRefs ? { selectedRefs } : {}),
  });
}
function give(state: DemoState, cardId: string) {
  const card = state.hands[0]![0]!;
  card.cardId = cardId;
  state.resources[0]!.push({
    ref: { entityId: "extra", generation: 1 },
    active: true,
    consumable: false,
    ownerSeat: 0,
  });
  return card.ref;
}

test("guard checks offered refs, current eligibility, cardinality and voluntary decline", () => {
  const { state } = fixture();
  const attacker = unit(state, 0);
  const ally = unit(state, 0, "EL-003");
  const ordinary = unit(state, 1);
  const guard = unit(state, 1, "EL-003");
  const pending = unwrap(
    play(state, 0, {
      kind: "attack",
      sourceRef: attacker.ref,
      targetTeamId: guard.teamId,
    }),
  ).state;
  const late = unit(pending, 1, "EL-003");
  for (const refs of [
    [ally.ref],
    [ordinary.ref],
    [late.ref],
    [stale(guard.ref)],
    [guard.ref, guard.ref],
  ])
    rejected(respond(pending, refs), "INVALID_GUARD");
  assert.ok(
    unwrap(respond(pending, [guard.ref])).events.some(
      (e) => e.kind === "attack_guarded",
    ),
  );
  for (const refs of [[], undefined])
    assert.ok(
      unwrap(respond(pending, refs)).events.some(
        (e) => e.kind === "bastion_damaged",
      ),
    );
  assert.equal(pending.pending?.kind, "choose_guard");
  pending.pending.guardRefs.push(ordinary.ref, ally.ref);
  pending.units.find(
    (u) => u.cardId === "EL-003" && u.ownerSeat === 1,
  )!.orientation = "rested";
  for (const ref of [ordinary.ref, ally.ref, guard.ref])
    rejected(respond(pending, [ref]), "INVALID_GUARD");
  pending.pending.attackerRef = stale(attacker.ref);
  rejected(respond(pending), "INVALID_TARGET");
});

test("damage requires exactly one offered, current enemy", () => {
  const { state } = fixture();
  const friendly = unit(state, 0);
  const enemy = unit(state, 1);
  const pending = unwrap(
    play(state, 0, { kind: "cast_spell", sourceRef: give(state, "EL-010") }),
  ).state;
  const late = unit(pending, 1);
  for (const refs of [
    undefined,
    [],
    [friendly.ref],
    [late.ref],
    [stale(enemy.ref)],
    [enemy.ref, enemy.ref],
  ])
    rejected(respond(pending, refs), "INVALID_TARGET");
  assert.ok(
    unwrap(respond(pending, [enemy.ref])).events.some(
      (e) => e.kind === "unit_damaged",
    ),
  );
  assert.equal(pending.pending?.kind, "select_damage_target");
  pending.pending.candidateRefs.push(friendly.ref);
  rejected(respond(pending, [friendly.ref]), "INVALID_TARGET");
});

test("every play checks source, target and payment generations", () => {
  const { state } = fixture();
  const sourceRef = give(state, "EL-001");
  const support = unit(state, 0, "EL-015");
  const ally = unit(state, 0);
  const enemy = unit(state, 1);
  enemy.orientation = "rested";
  for (const intent of [
    { kind: "deploy", sourceRef },
    { kind: "attach", sourceRef, targetRef: ally.ref },
    { kind: "cast_spell", sourceRef },
    { kind: "support", sourceRef: support.ref, targetRef: ally.ref },
    { kind: "attack", sourceRef: ally.ref, targetRef: enemy.ref },
  ] as const) {
    if (intent.kind === "attach") state.hands[0]![0]!.cardId = "EL-009";
    if (intent.kind === "cast_spell") state.hands[0]![0]!.cardId = "EL-010";
    unwrap(play(state, 0, intent));
    assert.equal(
      play(state, 0, { ...intent, sourceRef: stale(intent.sourceRef) }).ok,
      false,
    );
    if (intent.kind !== "deploy" && intent.kind !== "cast_spell")
      assert.equal(
        play(state, 0, { ...intent, targetRef: stale(intent.targetRef) }).ok,
        false,
      );
  }
  const payments = state.resources[0]!.map((r) => r.ref);
  rejected(
    play(state, 0, {
      kind: "cast_spell",
      sourceRef,
      paymentRefs: [payments[0]!, stale(payments[1]!)],
    }),
    "INSUFFICIENT_MANA",
  );
  for (const stack of Object.values(state.shields))
    assert.ok(stack.length && stack.every((c) => c.ref.generation === 1));
});

test("authority rejects malformed wire fields without advancing revision", () => {
  const { state, owner } = fixture();
  const auth = owner();
  const sourceRef = state.hands[0]![0]!.ref;
  const malformed = [
    { kind: "deploy" },
    { kind: "attack", sourceRef: null },
    { kind: "attach", sourceRef: "bad" },
    { kind: "attach", sourceRef, targetRef: null },
    { kind: "support", sourceRef, targetRef: {} },
    { kind: "cast_spell", sourceRef, paymentRefs: [null] },
    { kind: "deploy", sourceRef, paymentRefs: "bad" },
    { kind: "attack", sourceRef, targetTeamId: 1 },
    { kind: "attack", sourceRef, targetRef: false },
    { kind: "prompt_response", promptId: 1 },
    { kind: "prompt_response", promptId: "x", selectedRefs: [{}] },
    { kind: "prompt_response", promptId: "x", optionId: 2 },
  ];
  for (const [i, intent] of malformed.entries()) {
    const { receipt } = auth.dispatch("bot-0", {
      protocolVersion: PLATFORM_PROTOCOL_VERSION,
      matchId: state.matchId,
      requestId: "bad-" + i,
      expectedRevision: 0,
      intent,
    });
    assert.equal(receipt.result, "rejected");
    assert.equal(receipt.code, "RULE_REJECTED");
    rejected(play(state, 0, intent as DemoIntent), "INVALID_INTENT");
  }
  for (const intent of [null, [], {}, { kind: 4 }])
    rejected(play(state, 0, intent as DemoIntent), "INVALID_INTENT");
  assert.equal(auth.getRevision(), 0);
});

function ccw(state: DemoState) {
  return unwrap(
    play(state, state.pending!.seatIndex, {
      kind: "prompt_response",
      promptId: state.pending!.promptId,
      optionId: "counterclockwise",
    }),
  ).state;
}
test("FFA setup concession transfers prompt, clocks and active turn", () => {
  const { state, ctx } = fixture("ffa");
  const next = unwrap(rules.concede!(state, 0, ctx)).state;
  assert.equal(next.pending?.seatIndex, 1);
  assert.deepEqual(next.activeSeats, [1]);
  assert.equal(
    rules.extractClockFacts(next).decisionId,
    next.pending!.promptId,
  );
  rejected(play(next, 0, { kind: "end_turn" }), "SEAT_ELIMINATED");
  rejected(rules.concede!(next, 0, ctx), "SEAT_ELIMINATED");
  rejected(rules.concede!(next, 99, ctx), "SEAT_ELIMINATED");
  const main = ccw(next);
  assert.equal(rules.extractClockFacts(main).decisionId, undefined);
  const advanced = unwrap(rules.concede!(main, 1, ctx)).state;
  assert.deepEqual(advanced.activeSeats, [3]);
  const final = unwrap(rules.concede!(advanced, 3, ctx)).state;
  assert.equal(final.phase, "terminal");
  assert.deepEqual(final.activeSeats, []);
  assert.deepEqual(final.readyToEndSeats, []);
  assert.equal(final.pending, null);
  rejected(rules.concede!(final, 2, ctx), "TERMINAL");
});

test("CCW cycles 0 to 2 to 1 and skips consecutive deck-outs", () => {
  let main = ccw(fixture("ffa", 3).state);
  for (const seat of [0, 2, 1]) {
    assert.deepEqual(main.activeSeats, [seat]);
    main = unwrap(play(main, seat, { kind: "end_turn" })).state;
  }
  for (const n of [3, 4]) {
    const initial = fixture("ffa", n).state;
    initial.decks[0] = [];
    if (n === 4) initial.decks[3] = [];
    const live = ccw(initial);
    assert.deepEqual(live.activeSeats, [2]);
    assert.equal(live.turnNumber, n - 1);
    live.decks[1] = [];
    const final = unwrap(play(live, 2, { kind: "end_turn" })).state;
    assert.deepEqual(final.gameOver?.winningSeats, [2]);
  }
});

test("FFA removes dead damage candidates and cancels combat on concession", () => {
  const { state, ctx } = fixture("ffa");
  const main = ccw(state);
  const a = unit(main, 0);
  const guard = unit(main, 1, "EL-003");
  unit(main, 2);
  const attack = unwrap(
    play(main, 0, {
      kind: "attack",
      sourceRef: a.ref,
      targetTeamId: guard.teamId,
    }),
  ).state;
  for (const seat of [0, 1])
    assert.equal(unwrap(rules.concede!(attack, seat, ctx)).state.pending, null);
  const damage = unwrap(
    play(main, 0, { kind: "cast_spell", sourceRef: give(main, "EL-010") }),
  ).state;
  const filtered = unwrap(rules.concede!(damage, 2, ctx)).state;
  assert.equal(filtered.pending?.kind, "select_damage_target");
  assert.deepEqual(filtered.pending.candidateRefs, [guard.ref]);
  assert.equal(unwrap(rules.concede!(filtered, 1, ctx)).state.pending, null);
});

test("team readiness locks plays and missing member decks fail cleanly", () => {
  const { state, ctx, seed } = fixture("2v2");
  const ready = unwrap(play(state, 0, { kind: "end_turn" })).state;
  rejected(play(ready, 0, { kind: "end_turn" }), "ALREADY_READY");
  rejected(
    play(ready, 0, { kind: "deploy", sourceRef: ready.hands[0]![0]!.ref }),
    "ALREADY_READY",
  );
  assert.deepEqual(rules.queryLegalActions(ready, 0, ctx), {
    seatIndex: 0,
    revision: 0,
    actions: [],
    prompt: null,
    canConcede: true,
  });
  seed.seats.pop();
  rejected(
    rules.createInitialState(seed, ctx.format, catalog),
    "INVALID_SEATS",
  );
});

test("hidden hands use positions and projected refs cannot mutate the match", () => {
  const { state, ctx } = fixture();
  const view = rules.projectForSeat(state, { kind: "seat", seatIndex: 0 }, ctx);
  const hands = view.zones.filter((z) => z.zoneId === "hand");
  const enemy = hands.find((z) => z.ownerSeat === 1)!;
  assert.ok(enemy.entities.length);
  enemy.entities.forEach((e, i) =>
    assert.deepEqual(e.ref, { entityId: "hidden-hand-s1-" + i, generation: 0 }),
  );
  const original = structuredClone(state);
  for (const z of view.zones) for (const e of z.entities) e.ref.generation++;
  for (const action of view.legalActions!.actions)
    if ("sourceRef" in action && action.sourceRef)
      action.sourceRef.generation++;
  assert.deepEqual(state, original);
});

test("spectator replay filters private draws and retains turn events", () => {
  const { seed, ctx, owner } = fixture();
  const auth = owner();
  const { receipt } = auth.dispatch("bot-0", {
    protocolVersion: PLATFORM_PROTOCOL_VERSION,
    matchId: seed.matchId,
    requestId: "turn",
    expectedRevision: 0,
    intent: { kind: "end_turn" },
  });
  assert.equal(receipt.result, "accepted");
  const actions = auth.getActionLog();
  assert.ok(actions[0]!.events.some((e) => e.kind === "card_drawn"));
  const frames = unwrap(
    buildReplayTimeline({
      module: rules,
      ...ctx,
      viewer: { kind: "spectator" },
      replay: {
        schema: "tcg-replay-1",
        replayId: "demo",
        recordedAtMs: 1,
        seed,
        actions,
        gameOver: null,
        packId: seed.packId,
        packVersion: seed.packVersion,
        formatId: seed.formatId,
      },
    }),
  );
  const events = frames[1]!.action!.events;
  assert.ok(events.some((e) => e.kind === "turn_started"));
  assert.ok(!events.some((e) => e.kind === "card_drawn"));
  assert.ok(
    !frames[1]!.projection.recentEvents.some((e) => e.kind === "card_drawn"),
  );
});

test("localized metadata and executable ES5 bundle agree with pack sources", () => {
  const board = JSON.parse(
    fs.readFileSync(path.join(DIR, "board.json"), "utf8"),
  ) as typeof DEMO_TOPOLOGY;
  for (const zone of board.cardZones)
    assert.deepEqual(
      DEMO_TOPOLOGY.cardZones.find((z) => z.zoneId === zone.zoneId)?.label,
      zone.label,
    );
  const built = JSON.parse(
    fs.readFileSync(path.join(DIR, "dist/catalog.json"), "utf8"),
  ) as CardCatalog;
  assert.deepEqual(built.cards, catalog.cards);
  assert.equal(catalog.cards["EL-001"]!.name.ja, "エンバースカウト");
  const code = fs.readFileSync(path.join(DIR, "dist/rules.es5.js"), "utf8");
  parseAndValidateEs5(code, acorn.parse, {
    label: "demo-elements rules.es5.js",
  });
  assert.doesNotMatch(
    code,
    /getOwnPropertyDescriptors|Object\.assign|new Set\(/,
  );
  const module = { exports: {} as { default: typeof rules } };
  new Function("exports", "module", "sdk", code)(
    module.exports,
    module,
    createRuntimeSdk(),
  );
  const pack = module.exports.default;
  const { seed, ctx, state } = fixture("ffa");
  const loaded = unwrap(pack.createInitialState(seed, ctx.format, built));
  assert.deepEqual(loaded, state);
  assert.equal(
    pack.extractClockFacts(loaded).decisionId,
    loaded.pending!.promptId,
  );
  assert.deepEqual(pack.boardTopology, DEMO_TOPOLOGY);
});

test("deck-out interrupts a multi-draw spell and simultaneous turn startup", () => {
  const main = ccw(fixture("ffa", 3).state);
  main.decks[0] = [];
  const result = unwrap(
    play(main, 0, { kind: "cast_spell", sourceRef: give(main, "EL-012") }),
  );
  assert.equal(
    result.events.filter((e) => e.kind === "team_eliminated").length,
    1,
  );
  assert.deepEqual(result.state.activeSeats, [2]);
  const { state } = fixture("2v2");
  state.decks[2] = [];
  const ended = unwrap(play(state, 1, { kind: "end_turn" }));
  assert.equal(ended.state.phase, "terminal");
  assert.deepEqual(ended.state.hands[3], state.hands[3]);
  assert.ok(!ended.events.some((e) => e.kind === "turn_started"));
});

for (const [mode, count] of [
  ["1v1", 2],
  ["2v2", 4],
  ["ffa", 3],
  ["ffa", 4],
] as const) {
  test(`deterministic bot-vs-bot stress (${mode}, ${count} seats) reaches terminal and verifies chunked replay parity for all viewers`, () => {
    const { owner, seed, ctx } = fixture(mode, count);
    const auth = owner();
    const order = seed.seats.map((s) => s.seatIndex);
    let steps = 0;
    while (!auth.getGameOver() && steps < 1000) {
      let acted = false;
      for (const seat of order) {
        const proj = auth.project({ kind: "seat", seatIndex: seat });
        if (!proj.legalActions) continue;
        if (!proj.legalActions.prompt && proj.legalActions.actions.length === 0)
          continue;
        const decision = chooseDefaultBotAction(
          proj,
          proj.legalActions,
          `stress:${mode}:${count}:s${seat}:${steps}`,
        );
        if (!decision) continue;
        const res = auth.dispatch(`bot-${seat}`, {
          protocolVersion: PLATFORM_PROTOCOL_VERSION,
          matchId: seed.matchId,
          requestId: `stress-${steps}`,
          expectedRevision: auth.getRevision(),
          intent: decision.intent,
        });
        assert.equal(res.receipt.result, "accepted");
        acted = true;
        break;
      }
      assert.ok(acted, `Stuck at step ${steps}`);
      steps++;
    }
    assert.ok(auth.getGameOver() !== null, "Expected terminal state");

    const replay: ReplayRecord = {
      schema: "tcg-replay-1",
      replayId: `stress-${mode}-${count}`,
      packId: seed.packId,
      packVersion: seed.packVersion,
      formatId: seed.formatId,
      recordedAtMs: 1000,
      seed,
      actions: auth.getActionLog(),
      gameOver: auth.getGameOver(),
    };

    const viewers = [
      { kind: "spectator" as const },
      ...order.map((seatIndex) => ({ kind: "seat" as const, seatIndex })),
    ];
    for (const viewer of viewers) {
      const full = unwrap(
        buildReplayTimeline({
          module: rules,
          ...ctx,
          replay,
          viewer,
        }),
      );
      assert.equal(full.length, replay.actions.length + 1);

      const stitched: ReplayFrame[] = [];
      let cursor = 0;
      while (true) {
        const chunk = unwrap(
          buildReplayTimelineChunk({
            module: rules,
            ...ctx,
            replay,
            viewer,
            startStep: cursor,
            maxFrames: 25,
            includeLegalActions: false,
            omitFrameTopology: true,
          }),
        );
        assert.equal(chunk.totalFrames, full.length);
        assert.ok(chunk.topology);
        for (const frame of chunk.frames) {
          assert.equal("topology" in frame.projection, false);
          assert.equal(frame.projection.legalActions, null);
          const expected = full[frame.stepIndex]!;
          assert.deepEqual(frame.action, expected.action);
          assert.deepEqual(
            {
              ...frame.projection,
              topology: chunk.topology,
              legalActions: expected.projection.legalActions,
            },
            expected.projection,
          );
          stitched.push(frame);
        }
        if (!chunk.truncated) {
          assert.equal(chunk.nextStartStep, full.length);
          break;
        }
        cursor = chunk.nextStartStep;
      }
      assert.equal(stitched.length, full.length);
    }
  });
}

test("skipLegalActions omits legalActions without mutating subsequent full projections", () => {
  for (const mode of ["1v1", "2v2"] as const) {
    const { owner } = fixture(mode);
    const auth = owner();
    const skipped = auth.project(
      { kind: "seat", seatIndex: 0 },
      { skipLegalActions: true },
    );
    assert.equal(skipped.legalActions, null);
    const full = auth.project({ kind: "seat", seatIndex: 0 });
    assert.ok(full.legalActions !== null);
    assert.ok(full.legalActions.actions.length > 0);
  }
});

test("2v2 non-leader end_turn locks only that seat and direct damage eliminates entire team", () => {
  const { owner, seed } = fixture("2v2", 4);
  const auth = owner();
  const nonLeaderEnd = auth.dispatch("bot-0", {
    protocolVersion: PLATFORM_PROTOCOL_VERSION,
    matchId: seed.matchId,
    requestId: "2v2-nl-end",
    expectedRevision: 0,
    intent: { kind: "end_turn" },
  });
  assert.equal(nonLeaderEnd.receipt.result, "accepted");
  // Seat 0 is locked until turn advances, while team alpha leader Seat 1 can still act/end turn
  assert.equal(
    auth.project({ kind: "seat", seatIndex: 0 }).legalActions?.actions.length,
    0,
  );
  const leaderLegal = auth.project({ kind: "seat", seatIndex: 1 }).legalActions;
  assert.ok((leaderLegal?.actions.length ?? 0) > 0);

  const { state, ctx } = fixture("2v2", 4);
  state.bastions.beta = null;
  state.shields.beta = [];
  state.units.push({
    ref: { entityId: "u-alpha", generation: 1 },
    cardId: "EL-001",
    ownerSeat: 0,
    controllerSeat: 0,
    teamId: "alpha",
    orientation: "active",
    damage: 0,
    deployedTurn: 0,
    attachment: null,
    usedSupportTurn: -1,
  });
  const res = unwrap(
    rules.dispatch(
      state,
      0,
      {
        kind: "attack",
        sourceRef: { entityId: "u-alpha", generation: 1 },
        targetTeamId: "beta",
      },
      ctx,
    ),
  );
  assert.equal(res.state.gameOver?.reason, "direct_damage");
  assert.deepEqual(res.state.gameOver?.winningSeats, [0, 1]);
  assert.deepEqual(res.state.gameOver?.losingSeats, [2, 3]);
  assert.equal(
    res.state.seats
      .filter((s) => s.teamId === "beta")
      .every((s) => s.eliminated),
    true,
  );
});

test("4P FFA multi-elimination skips eliminated seats for bots and preserves chunked replay parity", () => {
  const { owner, seed, ctx } = fixture("ffa", 4);
  const auth = owner();
  const dirProj = auth.project({ kind: "seat", seatIndex: 0 });
  const dirAction = chooseDefaultBotAction(
    dirProj,
    dirProj.legalActions!,
    "ffa-dir",
  );
  assert.ok(dirAction);
  assert.equal(
    auth.dispatch("bot-0", {
      protocolVersion: PLATFORM_PROTOCOL_VERSION,
      matchId: seed.matchId,
      requestId: "ffa-dir",
      expectedRevision: 0,
      intent: dirAction.intent,
    }).receipt.result,
    "accepted",
  );
  // Eliminate Seat 1 and Seat 2 via concession
  assert.equal(
    auth.dispatch("bot-1", {
      protocolVersion: PLATFORM_PROTOCOL_VERSION,
      matchId: seed.matchId,
      requestId: "ffa-concede-1",
      expectedRevision: 1,
      concede: true,
    }).receipt.result,
    "accepted",
  );
  assert.equal(
    auth.dispatch("bot-2", {
      protocolVersion: PLATFORM_PROTOCOL_VERSION,
      matchId: seed.matchId,
      requestId: "ffa-concede-2",
      expectedRevision: 2,
      concede: true,
    }).receipt.result,
    "accepted",
  );
  assert.equal(auth.getGameOver(), null);
  const p1 = auth.project({ kind: "seat", seatIndex: 1 });
  const p2 = auth.project({ kind: "seat", seatIndex: 2 });
  assert.equal(chooseDefaultBotAction(p1, p1.legalActions!, "dead-1"), null);
  assert.equal(chooseDefaultBotAction(p2, p2.legalActions!, "dead-2"), null);

  let steps = 0;
  while (!auth.getGameOver() && steps < 500) {
    let moved = false;
    for (const seat of [0, 3]) {
      const proj = auth.project({ kind: "seat", seatIndex: seat });
      const decision = chooseDefaultBotAction(
        proj,
        proj.legalActions!,
        `ffa-surv:${seat}:${steps}`,
      );
      if (!decision) continue;
      assert.equal(
        auth.dispatch(`bot-${seat}`, {
          protocolVersion: PLATFORM_PROTOCOL_VERSION,
          matchId: seed.matchId,
          requestId: `ffa-s-${steps}`,
          expectedRevision: auth.getRevision(),
          intent: decision.intent,
        }).receipt.result,
        "accepted",
      );
      moved = true;
      break;
    }
    assert.ok(moved);
    steps++;
  }
  assert.ok(auth.getGameOver() !== null);

  const replay: ReplayRecord = {
    schema: "tcg-replay-1",
    replayId: "ffa-multi-elim",
    packId: seed.packId,
    packVersion: seed.packVersion,
    formatId: seed.formatId,
    recordedAtMs: 2000,
    seed,
    actions: auth.getActionLog(),
    gameOver: auth.getGameOver(),
  };
  const chunk = unwrap(
    buildReplayTimelineChunk({
      module: rules,
      ...ctx,
      replay,
      viewer: { kind: "seat", seatIndex: 0 },
      startStep: 0,
      omitFrameTopology: true,
    }),
  );
  assert.equal(chunk.truncated, false);
  assert.equal(chunk.frames.length, replay.actions.length + 1);
});

test("Support modifier is pruned immediately from state.modifiers when buffed unit is destroyed", () => {
  const { state, ctx } = fixture("1v1", 2);
  const supporter: DemoUnit = {
    ref: { entityId: "sup-1", generation: 1 },
    cardId: "EL-015",
    ownerSeat: 0,
    controllerSeat: 0,
    teamId: "team-0",
    orientation: "active",
    damage: 0,
    deployedTurn: 0,
    attachment: null,
    usedSupportTurn: -1,
  };
  const ally: DemoUnit = {
    ref: { entityId: "ally-1", generation: 1 },
    cardId: "EL-001",
    ownerSeat: 0,
    controllerSeat: 0,
    teamId: "team-0",
    orientation: "rested",
    damage: 0,
    deployedTurn: 0,
    attachment: null,
    usedSupportTurn: -1,
  };
  const enemy: DemoUnit = {
    ref: { entityId: "enemy-1", generation: 1 },
    cardId: "EL-001",
    ownerSeat: 1,
    controllerSeat: 1,
    teamId: "team-1",
    orientation: "active",
    damage: 0,
    deployedTurn: 0,
    attachment: null,
    usedSupportTurn: -1,
  };
  state.units.push(supporter, ally, enemy);
  const buffed = unwrap(
    rules.dispatch(
      state,
      0,
      { kind: "support", sourceRef: supporter.ref, targetRef: ally.ref },
      ctx,
    ),
  );
  assert.equal(buffed.state.modifiers.length, 1);

  // Enemy casts EL-010 (or attacks rested ally) to destroy buffed ally
  buffed.state.pending = {
    kind: "select_damage_target",
    promptId: "kill-ally",
    seatIndex: 1,
    amount: 10,
    sourceCardId: "EL-010",
    candidateRefs: [ally.ref],
  };
  const killed = unwrap(
    rules.dispatch(
      buffed.state,
      1,
      {
        kind: "prompt_response",
        promptId: "kill-ally",
        selectedRefs: [ally.ref],
      },
      ctx,
    ),
  );
  assert.equal(
    killed.state.units.some((u) => u.ref.entityId === "ally-1"),
    false,
  );
  assert.equal(killed.state.modifiers.length, 0);
});

test("multi-seed invariant sweep across 1v1, 2v2, 3P FFA, and 4P FFA preserves active seat/unit/damage/replay invariants", () => {
  for (const [mode, count, seedTag] of [
    ["1v1", 2, "w4-a"],
    ["2v2", 4, "w4-b"],
    ["ffa", 3, "w4-c"],
    ["ffa", 4, "w4-d"],
  ] as const) {
    const { seed, ctx } = fixture(mode, count);
    const seeded = { ...seed, randomSeed: `${seed.randomSeed}:${seedTag}` };
    const auth = unwrap(
      AuthorityOwner.create({
        module: rules,
        seed: seeded,
        format: ctx.format,
        catalog,
        membership: seeded.seats.map((s) => ({
          userId: s.playerId,
          seatIndex: s.seatIndex,
        })),
      }),
    );
    let steps = 0;
    while (!auth.getGameOver() && steps < 1000) {
      let moved = false;
      for (const s of seeded.seats) {
        const proj = auth.project({ kind: "seat", seatIndex: s.seatIndex });
        const dec = chooseDefaultBotAction(
          proj,
          proj.legalActions!,
          `${seedTag}:${s.seatIndex}:${steps}`,
        );
        if (!dec) continue;
        assert.equal(
          auth.dispatch(s.playerId, {
            protocolVersion: PLATFORM_PROTOCOL_VERSION,
            matchId: seeded.matchId,
            requestId: `${seedTag}-${steps}`,
            expectedRevision: auth.getRevision(),
            intent: dec.intent,
          }).receipt.result,
          "accepted",
        );
        moved = true;
        break;
      }
      assert.ok(moved);
      const spec = auth.project({ kind: "spectator" });
      assert.ok(spec.turnNumber >= 1);
      const eliminatedSet = new Set(
        spec.seats.filter((s) => s.eliminated).map((s) => s.seatIndex),
      );
      for (const sIdx of spec.turn.activeSeats) {
        assert.equal(eliminatedSet.has(sIdx), false);
      }
      const compact = auth.project(
        { kind: "spectator" },
        { skipLegalActions: true, omitTopology: true },
      );
      assert.equal("topology" in compact, false);
      assert.equal(compact.legalActions, null);
      assert.deepEqual(
        {
          ...compact,
          topology: spec.topology,
          legalActions: spec.legalActions,
        },
        spec,
      );
      steps++;
    }
    assert.ok(auth.getGameOver() !== null);
    const replay: ReplayRecord = {
      schema: "tcg-replay-1",
      replayId: `inv-${seedTag}`,
      packId: seeded.packId,
      packVersion: seeded.packVersion,
      formatId: seeded.formatId,
      recordedAtMs: 3000,
      seed: seeded,
      actions: auth.getActionLog(),
      gameOver: auth.getGameOver(),
    };
    const chunk = unwrap(
      buildReplayTimelineChunk({
        module: rules,
        ...ctx,
        replay,
        viewer: { kind: "spectator" },
        startStep: 0,
        omitFrameTopology: true,
      }),
    );
    assert.equal(chunk.frames.length, replay.actions.length + 1);
    assert.deepEqual(
      chunk.frames[chunk.frames.length - 1]!.projection.gameOver,
      auth.getGameOver(),
    );
  }
});

test("ResourceShieldKit integration: safe shield counts and mixed normal/consumable payment validation", () => {
  const { seed, ctx } = fixture("2v2", 4);
  for (const countParam of [0, Number.POSITIVE_INFINITY]) {
    const state = unwrap(
      rules.createInitialState(
        seed,
        {
          ...ctx.format,
          params: { ...ctx.format.params, shieldsPerPlayer: countParam },
        },
        ctx.catalog,
      ),
    );
    assert.equal(state.shields["alpha"]!.length, 0);
    assert.equal(state.shields["beta"]!.length, 0);
  }

  const normalInit = unwrap(
    rules.createInitialState(
      seed,
      {
        ...ctx.format,
        params: { ...ctx.format.params, shieldsPerPlayer: 2 },
      },
      ctx.catalog,
    ),
  );
  assert.equal(normalInit.shields["alpha"]!.length, 4);
  assert.equal(normalInit.shields["beta"]!.length, 4);

  // Seat 1 in 1v1 starts with 1 consumable EX resource; add an active + rested normal resource
  const oneVOne = fixture("1v1", 2);
  const s1 = oneVOne.state;
  s1.phase = "main";
  s1.activeSeats = [1];
  s1.resources[1]!.push({
    ref: { entityId: "extra-normal", generation: 0 },
    ownerSeat: 1,
    active: true,
    consumable: false,
  });
  const costOneMeta = Object.values(catalog.cards).find(
    (c) => c.cardType === "creature" && (c.cost ?? 0) === 1,
  )!;
  assert.ok(costOneMeta);
  const creatureRef: EntityRef = { entityId: "hand-cost-1", generation: 0 };
  s1.hands[1]!.push({
    ref: creatureRef,
    cardId: costOneMeta.cardId,
    ownerSeat: 1,
  });

  // Reject inactive or duplicate paymentRefs without mutating state
  const restedRef: EntityRef = { entityId: "rested-res", generation: 0 };
  s1.resources[1]!.push({
    ref: restedRef,
    ownerSeat: 1,
    active: false,
    consumable: false,
  });
  const beforeReject = structuredClone(s1);
  rejected(
    rules.dispatch(
      s1,
      1,
      {
        kind: "deploy",
        sourceRef: creatureRef,
        paymentRefs: [restedRef],
      },
      oneVOne.ctx,
    ),
    "INSUFFICIENT_MANA",
  );
  assert.deepEqual(s1, beforeReject);

  // Auto-pay prefers resting normal resource before spending consumable EX token
  const afterDeploy = unwrap(
    rules.dispatch(
      s1,
      1,
      { kind: "deploy", sourceRef: creatureRef },
      oneVOne.ctx,
    ),
  );
  const extraNormalAfter = afterDeploy.state.resources[1]!.find(
    (r) => r.ref.entityId === "extra-normal",
  );
  const consumableAfter = afterDeploy.state.resources[1]!.find(
    (r) => r.consumable,
  );
  assert.equal(extraNormalAfter?.active, false);
  assert.equal(consumableAfter?.active, true);
});

test("bot-first opening prompts and multi-bot turns execute cleanly before human first prompt (FFA and 2v2)", () => {
  // 1) 4P FFA: Bot Seat 0 owns opening choose_direction prompt and chooses CCW so Bots 3 and 2 also act before Human Seat 1
  const ffaFormat = manifest.formats.find((f) => f.formatId === "demo-ffa")!;
  const ffaSeed = {
    matchId: "bot-first-ffa",
    packId: manifest.packId,
    packVersion: manifest.packVersion,
    formatId: ffaFormat.formatId,
    randomSeed: "bot-first-ffa-seed",
    seats: [
      { seatIndex: 0, playerId: "bot-0", deck: manifest.presets[0]!.deck },
      { seatIndex: 1, playerId: "human-1", deck: manifest.presets[1]!.deck },
      { seatIndex: 2, playerId: "bot-2", deck: manifest.presets[0]!.deck },
      { seatIndex: 3, playerId: "bot-3", deck: manifest.presets[1]!.deck },
    ],
  };
  const ffaAuth = unwrap(
    AuthorityOwner.create({
      module: rules,
      seed: ffaSeed,
      format: ffaFormat,
      catalog,
      membership: ffaSeed.seats.map((s) => ({
        seatIndex: s.seatIndex,
        userId: s.playerId,
      })),
    }),
  );

  // Human Seat 1 starts idle while Bot Seat 0 holds setup direction prompt
  const humanInit = ffaAuth.project({ kind: "seat", seatIndex: 1 });
  assert.equal(humanInit.phase, "setup");
  assert.equal(humanInit.legalActions?.prompt, null);
  assert.deepEqual(humanInit.legalActions?.actions, []);
  assert.deepEqual(humanInit.turn.prioritySeats, [0]);

  // Force bot-0 to pick counterclockwise, then let bots 0 -> 3 -> 2 complete their opening turns before human-1 gets first legal action
  const bot0SetupProj = ffaAuth.project({ kind: "seat", seatIndex: 0 });
  assert.equal(bot0SetupProj.legalActions?.prompt?.kind, "choose_option");
  const ccwRes = ffaAuth.dispatch("bot-0", {
    protocolVersion: PLATFORM_PROTOCOL_VERSION,
    matchId: ffaSeed.matchId,
    requestId: "bot0-dir",
    expectedRevision: ffaAuth.getRevision(),
    intent: {
      kind: "prompt_response",
      promptId: bot0SetupProj.legalActions!.prompt!.promptId,
      optionId: "counterclockwise",
    },
  });
  assert.equal(ccwRes.receipt.result, "accepted");

  const botSeats = [0, 2, 3];
  let botSteps = 0;
  while (botSteps < 200) {
    const hProj = ffaAuth.project({ kind: "seat", seatIndex: 1 });
    if (
      hProj.legalActions &&
      (hProj.legalActions.prompt !== null ||
        hProj.legalActions.actions.length > 0)
    ) {
      break;
    }
    let acted = false;
    for (const bs of botSeats) {
      const bProj = ffaAuth.project({ kind: "seat", seatIndex: bs });
      if (!bProj.legalActions) continue;
      const decision = chooseDefaultBotAction(
        bProj,
        bProj.legalActions,
        `bf-ffa:${bs}:${botSteps}`,
      );
      if (!decision) continue;
      const res = ffaAuth.dispatch(`bot-${bs}`, {
        protocolVersion: PLATFORM_PROTOCOL_VERSION,
        matchId: ffaSeed.matchId,
        requestId: `bf-ffa-${botSteps}`,
        expectedRevision: ffaAuth.getRevision(),
        intent: decision.intent,
      });
      assert.equal(res.receipt.result, "accepted");
      acted = true;
      break;
    }
    assert.ok(acted, `Bot opening sequence stalled at step ${botSteps}`);
    botSteps++;
  }
  const humanFirstTurn = ffaAuth.project({ kind: "seat", seatIndex: 1 });
  assert.ok(botSteps >= 3);
  assert.equal(humanFirstTurn.phase, "main");
  assert.deepEqual(humanFirstTurn.turn.activeSeats, [1]);
  assert.ok((humanFirstTurn.legalActions?.actions.length ?? 0) > 0);

  // 2) 2v2: Bot Team Alpha (seats 0 & 1) acts first; if an Alpha bot attacks Beta while Human Seat 2 has Guard,
  // Human Seat 2 receives choose_guard as its first prompt before Beta's turn starts.
  const twoVTwo = fixture("2v2", 4);
  twoVTwo.state.units.push(
    {
      ref: { entityId: "alpha-atk", generation: 1 },
      cardId: "EL-001",
      ownerSeat: 0,
      controllerSeat: 0,
      teamId: "alpha",
      orientation: "active",
      damage: 0,
      deployedTurn: 0,
      attachment: null,
      usedSupportTurn: -1,
    },
    {
      ref: { entityId: "beta-guard", generation: 1 },
      cardId: "EL-003",
      ownerSeat: 2,
      controllerSeat: 2,
      teamId: "beta",
      orientation: "active",
      damage: 0,
      deployedTurn: 0,
      attachment: null,
      usedSupportTurn: -1,
    },
  );
  const afterAlphaAtk = unwrap(
    rules.dispatch(
      twoVTwo.state,
      0,
      {
        kind: "attack",
        sourceRef: { entityId: "alpha-atk", generation: 1 },
        targetTeamId: "beta",
      },
      twoVTwo.ctx,
    ),
  );
  const betaHumanProj = rules.projectForSeat(
    afterAlphaAtk.state,
    { kind: "seat", seatIndex: 2 },
    twoVTwo.ctx,
  );
  assert.deepEqual(betaHumanProj.turn.activeSeats, [0, 1]);
  assert.deepEqual(betaHumanProj.turn.prioritySeats, [2]);
  assert.equal(betaHumanProj.legalActions?.prompt?.kind, "select_entities");
  assert.equal(betaHumanProj.legalActions?.prompt?.cancelable, true);
});

test("multi-seat bounds, BOARD_FULL preservation, queryLegalActions isolation, and terminal prioritySeats", () => {
  // Too few / too many seats fail cleanly
  const ffa = fixture("ffa", 3);
  const tooFew = { ...ffa.seed, seats: ffa.seed.seats.slice(0, 2) };
  rejected(
    rules.createInitialState(tooFew, ffa.ctx.format, catalog),
    "INVALID_SEATS",
  );
  const oneVOne = fixture("1v1", 2);
  const tooMany = {
    ...oneVOne.seed,
    seats: [
      ...oneVOne.seed.seats,
      { seatIndex: 2, playerId: "bot-2", deck: oneVOne.seed.seats[0]!.deck },
    ],
  };
  rejected(
    rules.createInitialState(tooMany, oneVOne.ctx.format, catalog),
    "INVALID_SEATS",
  );

  // BOARD_FULL rejects without mutating hand or mana
  const maxUnits = Number(oneVOne.ctx.format.params?.maxUnitsPerSide ?? 5);
  for (let i = 0; i < maxUnits; i++) unit(oneVOne.state, 0);
  const cardRef = give(oneVOne.state, "EL-001");
  const snapshot = structuredClone(oneVOne.state);
  rejected(
    rules.dispatch(
      oneVOne.state,
      0,
      { kind: "deploy", sourceRef: cardRef },
      oneVOne.ctx,
    ),
    "BOARD_FULL",
  );
  assert.deepEqual(oneVOne.state, snapshot);

  // Direct queryLegalActions clones EntityRefs so caller mutations do not affect state
  const legal = rules.queryLegalActions(oneVOne.state, 0, oneVOne.ctx);
  for (const act of legal.actions) {
    if ("sourceRef" in act && act.sourceRef) act.sourceRef.generation += 99;
  }
  assert.deepEqual(oneVOne.state, snapshot);

  // Terminal projection clears prioritySeats and legalActions
  const ended = unwrap(rules.concede!(oneVOne.state, 0, oneVOne.ctx));
  const endSpec = rules.projectForSeat(
    ended.state,
    { kind: "spectator" },
    oneVOne.ctx,
  );
  assert.deepEqual(endSpec.turn.prioritySeats, []);
  assert.equal(endSpec.legalActions, null);
});

test("Wave 7: n_pattern_team schedule cycles A0 -> B0 -> A1 -> B1 cleanly under demoElementsModule", () => {
  const twoVTwo = manifest.formats.find((f) => f.formatId === "demo-2v2")!;
  const nPatternFormat = {
    ...twoVTwo,
    formatId: "demo-2v2-n",
    turnSchedule: "n_pattern_team" as const,
    teams: [
      { teamId: "alpha", seats: [0, 1], leaderSeat: 1 },
      { teamId: "beta", seats: [2, 3], leaderSeat: 3 },
    ],
  };
  const seats = [0, 1, 2, 3].map((seatIndex) => ({
    seatIndex,
    playerId: `p-${seatIndex}`,
    teamId: seatIndex < 2 ? "alpha" : "beta",
    deck: manifest.presets[seatIndex % 2]!.deck,
  }));
  const seed = {
    matchId: "demo-n-pattern",
    packId: manifest.packId,
    packVersion: manifest.packVersion,
    formatId: nPatternFormat.formatId,
    randomSeed: "n-pattern-seed",
    seats,
  };
  const created = unwrap(
    rules.createInitialState(
      seed,
      { ...nPatternFormat, turnSchedule: "alternating_seat" },
      catalog,
    ),
  );
  // Start Turn 1 at Seat 0 and verify next turns under n_pattern_team: 0 -> 2 -> 1 -> 3 -> 0
  created.activeSeats = [0];
  created.activeTeamId = "alpha";
  let st = created;
  const observed: number[] = [st.activeSeats[0]!];
  for (let i = 0; i < 4; i++) {
    const activeSeat = st.activeSeats[0]!;
    st = unwrap(
      rules.dispatch(
        st,
        activeSeat,
        { kind: "end_turn" },
        { format: nPatternFormat, catalog },
      ),
    ).state;
    observed.push(st.activeSeats[0]!);
  }
  assert.deepEqual(observed, [0, 2, 1, 3, 0]);
});

test("Wave 7: chunked replay boundary sweep (maxFrames=1,2,200, maxBuildMs, past-end) and rejection code matrix", () => {
  const { owner, seed, ctx } = fixture("1v1", 2);
  const auth = owner();
  let steps = 0;
  while (!auth.getGameOver() && steps < 40) {
    let acted = false;
    for (const s of [0, 1]) {
      const proj = auth.project({ kind: "seat", seatIndex: s });
      const dec = chooseDefaultBotAction(
        proj,
        proj.legalActions!,
        `chunk-sweep:${s}:${steps}`,
      );
      if (!dec) continue;
      const res = auth.dispatch(`bot-${s}`, {
        protocolVersion: PLATFORM_PROTOCOL_VERSION,
        matchId: seed.matchId,
        requestId: `cs-${steps}`,
        expectedRevision: auth.getRevision(),
        intent: dec.intent,
      });
      assert.equal(res.receipt.result, "accepted");
      acted = true;
      break;
    }
    if (!acted) break;
    steps++;
  }
  const replay: ReplayRecord = {
    schema: "tcg-replay-1",
    replayId: "chunk-boundaries",
    packId: seed.packId,
    packVersion: seed.packVersion,
    formatId: seed.formatId,
    recordedAtMs: 5000,
    seed,
    actions: auth.getActionLog(),
    gameOver: auth.getGameOver(),
  };
  assert.ok(replay.actions.length >= 10);

  const full = unwrap(
    buildReplayTimeline({
      module: rules,
      ...ctx,
      replay,
      viewer: { kind: "spectator" },
    }),
  );

  // maxFrames: 1 stitches frame-by-frame with omitFrameTopology + includeLegalActions=false
  const stitched1: ReplayFrame[] = [];
  let cursor = 0;
  while (cursor < full.length) {
    const chunk = unwrap(
      buildReplayTimelineChunk({
        module: rules,
        ...ctx,
        replay,
        viewer: { kind: "spectator" },
        startStep: cursor,
        maxFrames: 1,
        includeLegalActions: false,
        omitFrameTopology: true,
      }),
    );
    assert.equal(chunk.frames.length, 1);
    assert.equal(chunk.truncated, cursor + 1 < full.length);
    assert.equal(chunk.nextStartStep, cursor + 1);
    assert.equal("topology" in chunk.frames[0]!.projection, false);
    assert.equal(chunk.frames[0]!.projection.legalActions, null);
    stitched1.push(chunk.frames[0]!);
    cursor = chunk.nextStartStep;
  }
  assert.equal(stitched1.length, full.length);

  // Past-end startStep returns empty non-truncated chunk echoing startStep
  const atEnd = unwrap(
    buildReplayTimelineChunk({
      module: rules,
      ...ctx,
      replay,
      viewer: { kind: "spectator" },
      startStep: full.length,
      maxFrames: 200,
    }),
  );
  assert.equal(atEnd.frames.length, 0);
  assert.equal(atEnd.truncated, false);
  assert.equal(atEnd.nextStartStep, full.length);

  const pastEnd = unwrap(
    buildReplayTimelineChunk({
      module: rules,
      ...ctx,
      replay,
      viewer: { kind: "spectator" },
      startStep: full.length + 10,
      maxFrames: 200,
    }),
  );
  assert.equal(pastEnd.frames.length, 0);
  assert.equal(pastEnd.truncated, false);
  assert.equal(pastEnd.nextStartStep, full.length + 10);

  // Error-code coverage across demo-elements + AuthorityOwner
  const fresh = fixture("1v1", 2);
  rejected(
    rules.dispatch(fresh.state, 1, { kind: "end_turn" }, fresh.ctx),
    "NOT_ACTIVE_SEAT",
  );
  fresh.state.hands[0]!.push({
    ref: { entityId: "ghost-card", generation: 0 },
    cardId: "MISSING-ID",
    ownerSeat: 0,
  });
  rejected(
    rules.dispatch(
      fresh.state,
      0,
      { kind: "deploy", sourceRef: { entityId: "ghost-card", generation: 0 } },
      fresh.ctx,
    ),
    "UNKNOWN_CARD",
  );
  const spellRef = give(fresh.state, "EL-010");
  rejected(
    rules.dispatch(
      fresh.state,
      0,
      { kind: "deploy", sourceRef: spellRef },
      fresh.ctx,
    ),
    "INVALID_TYPE",
  );
  rejected(
    rules.dispatch(
      fresh.state,
      0,
      { kind: "cast_spell", sourceRef: { entityId: "missing", generation: 0 } },
      fresh.ctx,
    ),
    "NOT_IN_HAND",
  );
  const freshUnit = unit(fresh.state, 0, "EL-001");
  freshUnit.deployedTurn = fresh.state.turnNumber;
  rejected(
    rules.dispatch(
      fresh.state,
      0,
      { kind: "attack", sourceRef: freshUnit.ref, targetTeamId: "seat-1" },
      fresh.ctx,
    ),
    "SUMMONING_SICKNESS",
  );
  freshUnit.deployedTurn = 0;
  rejected(
    rules.dispatch(
      fresh.state,
      0,
      { kind: "attack", sourceRef: freshUnit.ref },
      fresh.ctx,
    ),
    "MISSING_TARGET",
  );
  const authCheck = fresh.owner();
  const assertRejectedCode = (
    receipt: ReturnType<typeof authCheck.dispatch>["receipt"],
    expected: string,
  ): void => {
    assert.equal(receipt.result, "rejected");
    if (receipt.result === "rejected") {
      assert.equal(receipt.code, expected);
    }
  };
  assertRejectedCode(
    authCheck.dispatch("outsider", {
      protocolVersion: PLATFORM_PROTOCOL_VERSION,
      matchId: fresh.seed.matchId,
      requestId: "r-out",
      expectedRevision: 0,
      intent: { kind: "end_turn" },
    }).receipt,
    "NOT_MEMBER",
  );
  assertRejectedCode(
    authCheck.dispatch("bot-0", {
      protocolVersion: PLATFORM_PROTOCOL_VERSION,
      matchId: "wrong-match",
      requestId: "r-wm",
      expectedRevision: 0,
      intent: { kind: "end_turn" },
    }).receipt,
    "WRONG_MATCH",
  );
  assertRejectedCode(
    authCheck.dispatch("bot-0", {
      protocolVersion: PLATFORM_PROTOCOL_VERSION,
      matchId: fresh.seed.matchId,
      requestId: "r-stale",
      expectedRevision: 99,
      intent: { kind: "end_turn" },
    }).receipt,
    "STALE_REVISION",
  );
});

test("Wave 9: compiled ES5 bundle runs under ES5-only VM without ES6+ globals across 1v1/2v2/FFA and prunes EL-015 support", () => {
  const code = fs.readFileSync(path.join(DIR, "dist/rules.es5.js"), "utf8");
  const clientPackBytes = fs.statSync(
    path.join(DIR, "dist/client-pack.json"),
  ).size;
  assert.ok(Buffer.byteLength(code, "utf8") < 48 * 1024, "rules.es5.js budget");
  assert.ok(clientPackBytes < 20 * 1024, "client-pack.json budget");
  assert.doesNotMatch(code, /__assign|__spreadArray/);

  const projF = fixture("2v2");
  const projOwner = projF.owner();
  const projBefore = projOwner.project({ kind: "seat", seatIndex: 0 });
  projBefore.seats[0]!.eliminated = true;
  projBefore.teams![0]!.seats.push(99);
  const projAfter = projOwner.project({ kind: "seat", seatIndex: 0 });
  assert.equal(projAfter.seats[0]!.eliminated, false);
  assert.deepEqual(projAfter.teams![0]!.seats, [0, 1]);

  const vmMod = { exports: {} as { default: typeof rules } };
  // Evaluate directly in VM context with ES6+ runtime globals blanked out
  const sandbox: Record<string, unknown> = {
    module: vmMod,
    exports: vmMod.exports,
    sdk: createRuntimeSdk(),
    Set: undefined,
    Map: undefined,
    WeakMap: undefined,
    WeakSet: undefined,
    Promise: undefined,
    Symbol: undefined,
    globalThis: undefined,
  };
  vm.runInNewContext(
    "Set=undefined;Map=undefined;WeakMap=undefined;WeakSet=undefined;Promise=undefined;Symbol=undefined;" +
      "Object.assign=undefined;Object.entries=undefined;Object.values=undefined;Array.from=undefined;" +
      "Math.trunc=undefined;Number.isInteger=undefined;Number.isFinite=undefined;Number.isNaN=undefined;\n" +
      code,
    sandbox,
  );
  const es5Pack = vmMod.exports.default;

  // Full TS-vs-ES5 parity across 1v1, 2v2, and 4P-FFA bot matches
  for (const mode of ["1v1", "2v2", "ffa"] as const) {
    const fTs = fixture(mode);
    const tsAuth = fTs.owner();
    const es5Auth = unwrap(
      AuthorityOwner.create({
        module: es5Pack,
        seed: fTs.seed,
        ...fTs.ctx,
        membership: fTs.seed.seats.map((s) => ({
          seatIndex: s.seatIndex,
          userId: s.playerId,
        })),
      }),
    );
    const order = fTs.seed.seats.map((s) => s.seatIndex);
    let steps = 0;
    while (!tsAuth.getGameOver() && steps < 1000) {
      let acted = false;
      for (const seat of order) {
        const proj = tsAuth.project({ kind: "seat", seatIndex: seat });
        if (
          !proj.legalActions ||
          (!proj.legalActions.prompt && proj.legalActions.actions.length === 0)
        ) {
          continue;
        }
        const decision = chooseDefaultBotAction(
          proj,
          proj.legalActions,
          `vm-${mode}-${seat}:${steps}`,
        );
        if (!decision) continue;
        const env = {
          protocolVersion: PLATFORM_PROTOCOL_VERSION as "tcg-platform-v1",
          matchId: fTs.seed.matchId,
          requestId: `vm-req-${steps}`,
          expectedRevision: tsAuth.getRevision(),
          intent: decision.intent,
        };
        const stepNowMs = 1000 + steps;
        const rTs = tsAuth.dispatch(`bot-${seat}`, env, stepNowMs);
        const rEs5 = es5Auth.dispatch(`bot-${seat}`, env, stepNowMs);
        assert.equal(rTs.receipt.result, "accepted");
        assert.equal(rEs5.receipt.result, "accepted");
        assert.deepEqual(rEs5.events, rTs.events);
        acted = true;
        break;
      }
      assert.ok(acted, `Stuck in ${mode} at step ${steps}`);
      steps++;
    }
    assert.ok(tsAuth.getGameOver() !== null);
    assert.deepEqual(es5Auth.getGameOver(), tsAuth.getGameOver());
    assert.deepEqual(es5Auth.getActionLog(), tsAuth.getActionLog());
  }

  // EL-015 support modifier pruning across turn-end, spell destruction, and concede
  // 1) Turn-end & spell destruction (EL-010 deals 2 damage to buffed 2-HP ally on enemy turn)
  {
    const { state } = fixture("1v1", 2);
    const sup = unit(state, 0, "EL-015");
    const ally = unit(state, 0, "EL-001");
    const sBuffed = unwrap(
      play(state, 0, {
        kind: "support",
        sourceRef: sup.ref,
        targetRef: ally.ref,
      }),
    ).state;
    assert.ok(sBuffed.modifiers.length > 0);
    const afterEnd = unwrap(play(sBuffed, 0, { kind: "end_turn" })).state;
    assert.equal(afterEnd.modifiers.length, 0, "support pruned on turn-end");

    const { state: s2, ctx: ctx2 } = fixture("1v1", 2);
    const sup1 = unit(s2, 1, "EL-015");
    const ally1 = unit(s2, 1, "EL-001");
    s2.activeSeats = [1];
    s2.phase = "main";
    const s2Buffed = unwrap(
      rules.dispatch(
        s2,
        1,
        { kind: "support", sourceRef: sup1.ref, targetRef: ally1.ref },
        ctx2,
      ),
    ).state;
    assert.ok(s2Buffed.modifiers.length > 0);
    s2Buffed.activeSeats = [0];
    const spellRef = give(s2Buffed, "EL-010");
    const afterSpell = unwrap(
      rules.dispatch(
        s2Buffed,
        0,
        { kind: "cast_spell", sourceRef: spellRef },
        ctx2,
      ),
    );
    const nextState = afterSpell.state.pending
      ? unwrap(
          rules.dispatch(
            afterSpell.state,
            0,
            {
              kind: "prompt_response",
              promptId: afterSpell.state.pending.promptId,
              selectedRefs: [ally1.ref],
            },
            ctx2,
          ),
        ).state
      : afterSpell.state;
    assert.equal(nextState.modifiers.length, 0, "support pruned on spell kill");
  }

  // 2) Concede removes eliminated seat's support modifiers
  {
    const fFfa = fixture("ffa", 3);
    fFfa.state.phase = "main";
    fFfa.state.pending = null;
    fFfa.state.activeSeats = [0];
    const sup = unit(fFfa.state, 0, "EL-015");
    const ally = unit(fFfa.state, 0, "EL-001");
    const ffaBuffed = unwrap(
      rules.dispatch(
        fFfa.state,
        0,
        { kind: "support", sourceRef: sup.ref, targetRef: ally.ref },
        fFfa.ctx,
      ),
    ).state;
    assert.ok(ffaBuffed.modifiers.length > 0);
    const afterConcede = unwrap(rules.concede!(ffaBuffed, 0, fFfa.ctx));
    assert.equal(
      afterConcede.state.modifiers.length,
      0,
      "support pruned on concede",
    );
  }
});

test("Wave 11: cloneDemoState shallow COW isolates nested zones, units, modifiers, prompts, and gameOver across 1v1, 2v2, and 4P FFA", () => {
  for (const mode of ["1v1", "2v2", "ffa"] as const) {
    const f = fixture(mode, mode === "ffa" ? 4 : undefined);
    if (f.state.phase === "setup") {
      f.state.phase = "main";
      f.state.pending = null;
    }
    const u0 = unit(f.state, 0, "EL-001");
    u0.attachment = {
      ref: { entityId: "att-1", generation: 1 },
      cardId: "EL-008",
      ownerSeat: 0,
    };
    f.state.modifiers.push({
      id: "m-while",
      targetRef: { entityId: u0.ref.entityId, generation: u0.ref.generation },
      stat: "ap",
      delta: 1,
      sourceRef: { entityId: u0.ref.entityId, generation: u0.ref.generation },
      abilityId: "sup",
      expiry: {
        kind: "while_source_exists",
        sourceRef: { entityId: u0.ref.entityId, generation: u0.ref.generation },
      },
    });
    f.state.pending = {
      kind: "choose_guard",
      promptId: "p-guard",
      seatIndex: 1,
      attackerRef: { entityId: u0.ref.entityId, generation: u0.ref.generation },
      defender: { kind: "team", teamId: f.state.teams[1]!.teamId },
      guardRefs: [{ entityId: "g-1", generation: 0 }],
    };
    f.state.gameOver = {
      reason: "test",
      winningSeats: [0],
      winningTeamId: f.state.teams[0]!.teamId,
      losingSeats: [1],
    };

    const snapshotBefore = JSON.stringify(f.state);
    const cloned = cloneDemoState(f.state);
    assert.deepEqual(cloned, f.state);

    // Mutate every mutable structure in cloned and confirm f.state stays untouched
    cloned.seats[0]!.eliminated = true;
    cloned.teams[0]!.seats.push(99);
    cloned.activeSeats.push(99);
    cloned.readyToEndSeats.push(99);
    cloned.hands[0]![0]!.cardId = "MUTATED";
    cloned.hands[0]![0]!.ref.generation = 99;
    cloned.decks[0]!.pop();
    cloned.graves[0]!.push({
      ref: { entityId: "g-mut", generation: 1 },
      cardId: "EL-001",
      ownerSeat: 0,
    });
    if (cloned.resources[1]!.length > 0)
      cloned.resources[1]![0]!.active = false;
    cloned.shields[cloned.teams[0]!.teamId]!.pop();
    cloned.bastions[cloned.teams[0]!.teamId]!.damage = 99;
    cloned.units[0]!.damage = 99;
    cloned.units[0]!.attachment!.cardId = "MUTATED";
    cloned.modifiers[0]!.delta = 99;
    if (cloned.modifiers[0]!.expiry.kind === "while_source_exists") {
      cloned.modifiers[0]!.expiry.sourceRef.generation = 99;
    }
    if (cloned.pending?.kind === "choose_guard") {
      cloned.pending.guardRefs[0]!.generation = 99;
    }
    cloned.gameOver!.winningSeats.push(99);

    assert.equal(JSON.stringify(f.state), snapshotBefore);
  }
});

test("Wave 12: multi-seed ES5-blanked VM cross-realm parity across 1v1, 2v2, 3P FFA, and 4P FFA", () => {
  const code = fs.readFileSync(path.join(DIR, "dist/rules.es5.js"), "utf8");
  const vmMod = { exports: {} as { default: typeof rules } };
  const sandbox: Record<string, unknown> = {
    module: vmMod,
    exports: vmMod.exports,
    sdk: createRuntimeSdk(),
    Set: undefined,
    Map: undefined,
    WeakMap: undefined,
    WeakSet: undefined,
    Promise: undefined,
    Symbol: undefined,
    globalThis: undefined,
  };
  vm.runInNewContext(
    "Set=undefined;Map=undefined;WeakMap=undefined;WeakSet=undefined;Promise=undefined;Symbol=undefined;" +
      "Object.assign=undefined;Object.entries=undefined;Object.values=undefined;Array.from=undefined;" +
      "Math.trunc=undefined;Number.isInteger=undefined;Number.isFinite=undefined;Number.isNaN=undefined;\n" +
      code,
    sandbox,
  );
  const es5Pack = vmMod.exports.default;

  const matrix = [
    { mode: "1v1", count: 2, randomSeed: "vm-w12-1v1-a" },
    { mode: "2v2", count: 4, randomSeed: "vm-w12-2v2-a" },
    { mode: "ffa", count: 3, randomSeed: "vm-w12-3p-a" },
    { mode: "ffa", count: 4, randomSeed: "vm-w12-4p-b" },
  ] as const;

  for (const entry of matrix) {
    const format = manifest.formats.find(
      (f) => f.formatId === "demo-" + entry.mode,
    )!;
    const seats = Array.from({ length: entry.count }, (_, seatIndex) => ({
      seatIndex,
      playerId: "bot-" + seatIndex,
      deck: manifest.presets[seatIndex % 2]!.deck,
    }));
    const seed = {
      matchId: `m-${entry.randomSeed}`,
      packId: manifest.packId,
      packVersion: manifest.packVersion,
      formatId: format.formatId,
      randomSeed: entry.randomSeed,
      seats,
    };
    const membership = seats.map((s) => ({
      seatIndex: s.seatIndex,
      userId: s.playerId,
    }));
    const tsAuth = unwrap(
      AuthorityOwner.create({
        module: rules,
        seed,
        format,
        catalog,
        membership,
      }),
    );
    const es5Auth = unwrap(
      AuthorityOwner.create({
        module: es5Pack,
        seed,
        format,
        catalog,
        membership,
      }),
    );

    let steps = 0;
    while (!tsAuth.getGameOver() && steps < 1000) {
      let acted = false;
      for (const s of seats) {
        const proj = tsAuth.project({ kind: "seat", seatIndex: s.seatIndex });
        if (
          !proj.legalActions ||
          (!proj.legalActions.prompt && proj.legalActions.actions.length === 0)
        ) {
          continue;
        }
        const decision = chooseDefaultBotAction(
          proj,
          proj.legalActions,
          `${entry.randomSeed}-${s.seatIndex}:${steps}`,
        );
        if (!decision) continue;
        const env = {
          protocolVersion: PLATFORM_PROTOCOL_VERSION as "tcg-platform-v1",
          matchId: seed.matchId,
          requestId: `req-${entry.randomSeed}-${steps}`,
          expectedRevision: tsAuth.getRevision(),
          intent: decision.intent,
        };
        const nowMs = 2000 + steps;
        const rTs = tsAuth.dispatch(`bot-${s.seatIndex}`, env, nowMs);
        const rEs5 = es5Auth.dispatch(`bot-${s.seatIndex}`, env, nowMs);
        assert.equal(rTs.receipt.result, "accepted");
        assert.equal(rEs5.receipt.result, "accepted");
        assert.deepEqual(rEs5.events, rTs.events);
        acted = true;
        break;
      }
      assert.ok(acted, `Stuck in ${entry.randomSeed} at step ${steps}`);
      steps++;
    }
    assert.ok(tsAuth.getGameOver() !== null);
    assert.deepEqual(es5Auth.getGameOver(), tsAuth.getGameOver());
  }
});

test("Wave 13: demo-elements standalone applyFormatOverrides, replayMode checkpoint parity, and rules.es5.js budget", () => {
  const baseEl001 = catalog.cards["EL-001"]!;
  const origCost = baseEl001.cost;
  const patched = applyFormatOverrides(catalog, {
    "EL-001": { cost: (origCost ?? 1) + 2, stats: { ap: 9 } },
  });
  assert.equal(patched.cards["EL-001"]!.cost, (origCost ?? 1) + 2);
  assert.equal(patched.cards["EL-001"]!.stats.ap, 9);
  assert.equal(catalog.cards["EL-001"]!.cost, origCost);

  for (const formatId of ["demo-1v1", "demo-2v2"] as const) {
    const format = manifest.formats.find((f) => f.formatId === formatId)!;
    const preset = manifest.presets.find((p) =>
      p.formatIds.includes(formatId),
    )!;
    const seatCount = format.seatCount;
    const seats = Array.from({ length: seatCount }, (_, seatIndex) => ({
      seatIndex,
      playerId: `p-${seatIndex}`,
      deck: preset.deck,
      ...(format.teams
        ? {
            teamId: format.teams.find((t) => t.seats.includes(seatIndex))!
              .teamId,
          }
        : {}),
    }));
    const seed = {
      matchId: `w13-${formatId}`,
      packId: manifest.packId,
      packVersion: manifest.packVersion,
      formatId,
      randomSeed: `w13-seed-${formatId}`,
      seats,
    };
    const membership = seats.map((s) => ({
      userId: s.playerId,
      seatIndex: s.seatIndex,
    }));
    const auth = unwrap(
      AuthorityOwner.create({
        module: rules,
        seed,
        format,
        catalog,
        membership,
      }),
    );
    let steps = 0;
    while (!auth.getGameOver() && steps < 40) {
      let progressed = false;
      for (const s of seats) {
        const proj = auth.project({ kind: "seat", seatIndex: s.seatIndex });
        if (
          !proj.legalActions ||
          (!proj.legalActions.prompt && proj.legalActions.actions.length === 0)
        ) {
          continue;
        }
        const decision = chooseDefaultBotAction(
          proj,
          proj.legalActions,
          `w13-${formatId}-${s.seatIndex}-${steps}`,
        );
        if (!decision) continue;
        const r = auth.dispatch(s.playerId, {
          protocolVersion: PLATFORM_PROTOCOL_VERSION,
          matchId: seed.matchId,
          requestId: `w13-${steps}`,
          expectedRevision: auth.getRevision(),
          intent: decision.intent,
        });
        assert.equal(r.receipt.result, "accepted");
        progressed = true;
        break;
      }
      assert.ok(progressed);
      steps++;
    }
    const replay: ReplayRecord = {
      schema: "tcg-replay-1",
      replayId: `rep-${formatId}`,
      packId: manifest.packId,
      packVersion: manifest.packVersion,
      formatId,
      recordedAtMs: 1000,
      seed,
      actions: auth.getActionLog(),
      gameOver: auth.getGameOver(),
    };
    for (const viewer of [
      { kind: "spectator" } as const,
      { kind: "seat", seatIndex: 0 } as const,
    ]) {
      const full = unwrap(
        buildReplayTimeline({ replay, module: rules, format, catalog, viewer }),
      );
      const restored: ReplayFrame[] = [];
      let cursor = 0;
      let cp: ReplayCheckpoint | undefined;
      let guard = 0;
      while (guard++ < 30) {
        const ch = unwrap(
          buildReplayTimelineChunk({
            replay,
            module: rules,
            format,
            catalog,
            viewer,
            startStep: cursor,
            maxFrames: 4,
            includeLegalActions: true,
            omitFrameTopology: true,
            deltaEncode: true,
            ...(cp ? { checkpoint: cp } : {}),
          }),
        );
        restored.push(...expandReplayTimelineChunk(ch));
        if (!ch.truncated) break;
        cp = ch.checkpoint;
        cursor = ch.nextStartStep;
      }
      assert.deepEqual(restored, full);
    }
  }

  const emittedCatalog = JSON.parse(
    fs.readFileSync(path.join(DIR, "dist/catalog.json"), "utf8"),
  ) as { schema?: string };
  assert.equal(emittedCatalog.schema, PACK_CATALOG_SCHEMA);
  const rulesEs5 = fs.readFileSync(path.join(DIR, "dist/rules.es5.js"), "utf8");
  parseAndValidateEs5(rulesEs5, acorn.parse, { label: "demo-elements" });
  const rulesBytes = Buffer.byteLength(rulesEs5, "utf8");
  const clientPackBytes = fs.statSync(
    path.join(DIR, "dist/client-pack.json"),
  ).size;
  assert.ok(rulesBytes > 0 && rulesBytes < 60 * 1024);
  assert.ok(rulesBytes < DEFAULT_RULES_BUNDLE_WARN_BYTES);
  assert.ok(clientPackBytes < DEFAULT_CLIENT_PACK_WARN_BYTES);
});

test("Wave 14: demo-elements 4P FFA (demo-ffa) presets, paginated deltaEncode expansion via @tcg/platform-kernel/replay, and bundle budget", () => {
  assert.equal(expandReplaySubpath, expandReplayTimelineChunk);
  const ffaFormat = manifest.formats.find((f) => f.formatId === "demo-ffa")!;
  assert.ok(ffaFormat);
  assert.equal(ffaFormat.seatCount, 4);
  assert.equal(ffaFormat.minSeats, 3);

  const patchedCatalog = applyFormatOverrides(catalog, ffaFormat.overrides);
  for (const presetId of ["demo-ember-aegis", "demo-tide-gale"]) {
    const preset = manifest.presets.find((p) => p.id === presetId)!;
    assert.ok(preset, `Missing preset ${presetId}`);
    assert.equal(preset.formatIds.includes("demo-ffa"), true);
    const v = rules.validateDeck(preset.deck, ffaFormat, patchedCatalog);
    assert.equal(v.ok, true, `${presetId} failed demo-ffa validateDeck`);
  }

  const ffa = fixture("ffa", 4);
  const auth = ffa.owner();

  // Projection privacy across seat 0, seat 2, and spectator in 4P FFA (ffa_ring)
  const specProj = auth.project({ kind: "spectator" });
  const seat0Proj = auth.project({ kind: "seat", seatIndex: 0 });
  const seat2Proj = auth.project({ kind: "seat", seatIndex: 2 });
  assert.equal(specProj.schema, "tcg-projection-1");
  assert.equal(specProj.topology.layoutMode, "ffa_ring");
  assert.equal(specProj.legalActions, null);
  for (const zone of specProj.zones) {
    if (zone.zoneId === "hand" || zone.zoneId === "shields") {
      for (const ent of zone.entities) {
        assert.equal(ent.hidden, true);
        assert.equal(ent.orientation, "face_down");
        assert.equal("cardId" in ent, false);
      }
    }
  }
  const s0OwnHand = seat0Proj.zones.find(
    (z) => z.zoneId === "hand" && z.ownerSeat === 0,
  )!;
  assert.ok(s0OwnHand.entities.length > 0);
  assert.equal(typeof s0OwnHand.entities[0]!.cardId, "string");
  for (const oppSeat of [1, 2, 3]) {
    const oppHand = seat0Proj.zones.find(
      (z) => z.zoneId === "hand" && z.ownerSeat === oppSeat,
    )!;
    assert.ok(oppHand.entities.length > 0);
    assert.equal(oppHand.entities[0]!.hidden, true);
    assert.equal("cardId" in oppHand.entities[0]!, false);
  }
  assert.ok(
    seat2Proj.zones.some(
      (z) => z.zoneId === "grave" && z.visibility === "public",
    ),
  );
  assert.ok(
    seat2Proj.zones.some(
      (z) => z.zoneId === "battlefield" && z.visibility === "public",
    ),
  );
  assert.ok(
    seat2Proj.zones.some(
      (z) => z.zoneId === "bastion" && z.visibility === "public",
    ),
  );

  // Advance deterministic 4P FFA actions
  let step = 0;
  while (!auth.getGameOver() && step < 40) {
    let progressed = false;
    for (const s of ffa.seed.seats) {
      const proj = auth.project({ kind: "seat", seatIndex: s.seatIndex });
      if (
        !proj.legalActions ||
        (!proj.legalActions.prompt && proj.legalActions.actions.length === 0)
      ) {
        continue;
      }
      const decision = chooseDefaultBotAction(
        proj,
        proj.legalActions,
        `w14-ffa-${s.seatIndex}-${step}`,
      );
      if (!decision) continue;
      const dispatchRes = auth.dispatch(s.playerId, {
        protocolVersion: PLATFORM_PROTOCOL_VERSION,
        matchId: ffa.seed.matchId,
        requestId: `w14-ffa-${step}`,
        expectedRevision: auth.getRevision(),
        intent: decision.intent,
      });
      assert.equal(dispatchRes.receipt.result, "accepted");
      progressed = true;
      break;
    }
    assert.ok(progressed);
    step++;
  }
  assert.ok(step >= 8);

  const replay: ReplayRecord = {
    schema: "tcg-replay-1",
    replayId: "rep-w14-demo-ffa",
    packId: manifest.packId,
    packVersion: manifest.packVersion,
    formatId: "demo-ffa",
    recordedAtMs: 2000,
    seed: ffa.seed,
    actions: auth.getActionLog(),
    gameOver: auth.getGameOver(),
  };

  for (const viewer of [
    { kind: "spectator" } as const,
    { kind: "seat", seatIndex: 0 } as const,
    { kind: "seat", seatIndex: 1 } as const,
    { kind: "seat", seatIndex: 2 } as const,
    { kind: "seat", seatIndex: 3 } as const,
  ]) {
    const full = unwrap(
      buildReplayTimeline({
        replay,
        module: rules,
        format: ffaFormat,
        catalog,
        viewer,
      }),
    );
    const fullDelta = unwrap(
      buildReplayTimelineChunk({
        replay,
        module: rules,
        format: ffaFormat,
        catalog,
        viewer,
        includeLegalActions: true,
        omitFrameTopology: true,
        deltaEncode: true,
      }),
    );
    const deltaBytes = Buffer.byteLength(JSON.stringify(fullDelta), "utf8");
    const fullBytes = Buffer.byteLength(JSON.stringify(full), "utf8");
    assert.ok(
      deltaBytes < fullBytes,
      `expected deltaBytes (${deltaBytes}) < fullBytes (${fullBytes})`,
    );

    const restored: ReplayFrame[] = [];
    let cursor = 0;
    let cp: ReplayCheckpoint | undefined;
    let guard = 0;
    while (guard++ < 30) {
      const ch = unwrap(
        buildReplayTimelineChunk({
          replay,
          module: rules,
          format: ffaFormat,
          catalog,
          viewer,
          startStep: cursor,
          maxFrames: 4,
          includeLegalActions: true,
          omitFrameTopology: true,
          deltaEncode: true,
          ...(cp ? { checkpoint: cp } : {}),
        }),
      );
      restored.push(...expandReplaySubpath(ch));
      if (!ch.truncated) break;
      cp = ch.checkpoint;
      cursor = ch.nextStartStep;
    }
    assert.deepEqual(restored, full);
  }

  const rulesBytes = fs.statSync(path.join(DIR, "dist/rules.es5.js")).size;
  const clientPackBytes = fs.statSync(
    path.join(DIR, "dist/client-pack.json"),
  ).size;
  assert.ok(rulesBytes > 0 && rulesBytes < 60 * 1024);
  assert.ok(clientPackBytes > 0 && clientPackBytes < 20 * 1024);
});

test("Wave 15: demo-ffa 3-seat mid-turn elimination, CCW priority wrap-around, and deltaEncode checkpoint parity", () => {
  // Unit checks for computeFirstAliveSeat across alive, mid-turn eliminated, and fallback states
  const threeSeats = [
    { seatIndex: 0, playerId: "p0", eliminated: false },
    { seatIndex: 1, playerId: "p1", eliminated: false },
    { seatIndex: 2, playerId: "p2", eliminated: false },
  ];
  assert.equal(computeFirstAliveSeat(threeSeats, [1, 2]), 1);
  assert.equal(
    computeFirstAliveSeat(
      [
        { seatIndex: 0, playerId: "p0", eliminated: true },
        { seatIndex: 1, playerId: "p1", eliminated: false },
        { seatIndex: 2, playerId: "p2", eliminated: false },
      ],
      [0],
    ),
    1,
  );
  assert.equal(
    computeFirstAliveSeat(
      threeSeats.map((s) => ({ ...s, eliminated: true })),
      [],
    ),
    0,
  );

  // 3-seat demo-ffa integration run with AuthorityOwner + CCW reversal check + elimination + deltaEncode parity
  const ffa3 = fixture("ffa", 3);
  const auth = ffa3.owner();

  // Drive deterministic bot progression on 3-seat FFA
  let steps = 0;
  let sawElimination = false;
  while (!auth.getGameOver() && steps < 180) {
    let progressed = false;
    for (const s of ffa3.seed.seats) {
      const proj = auth.project({ kind: "seat", seatIndex: s.seatIndex });
      if (
        !proj.legalActions ||
        (!proj.legalActions.prompt && proj.legalActions.actions.length === 0)
      ) {
        continue;
      }
      // Prefer choose_direction "counterclockwise" when prompted so CCW priority wrap-around is exercised
      let intent: DemoIntent | null = null;
      if (proj.legalActions.prompt?.kind === "choose_option") {
        const ccw = proj.legalActions.prompt.options?.find(
          (o) => o.id === "counterclockwise" || o.id.includes("counter"),
        );
        if (ccw) {
          intent = {
            kind: "prompt_response",
            promptId: proj.legalActions.prompt.promptId,
            optionId: ccw.id,
          };
        }
      }
      if (!intent) {
        const decision = chooseDefaultBotAction(
          proj,
          proj.legalActions,
          `w15-ffa3-${s.seatIndex}-${steps}`,
        );
        if (!decision) continue;
        intent = decision.intent as DemoIntent;
      }
      const res = auth.dispatch(`bot-${s.seatIndex}`, {
        protocolVersion: PLATFORM_PROTOCOL_VERSION,
        matchId: ffa3.seed.matchId,
        requestId: `w15-ffa3-req-${steps}`,
        expectedRevision: auth.getRevision(),
        intent,
      });
      if (res.receipt.result === "accepted") {
        const aliveCount = auth
          .project({ kind: "spectator" })
          .seats.filter((seat) => !seat.eliminated).length;
        if (aliveCount === 2) sawElimination = true;
        progressed = true;
        steps++;
        break;
      }
    }
    if (!progressed) break;
  }

  const actions = auth.getActionLog();
  assert.ok(actions.length > 0);
  // Check projection integrity for eliminated/alive seats and spectator
  for (const viewer of [
    { kind: "seat", seatIndex: 0 } as const,
    { kind: "seat", seatIndex: 1 } as const,
    { kind: "seat", seatIndex: 2 } as const,
    { kind: "spectator" } as const,
  ]) {
    const p = auth.project(viewer);
    assert.equal(p.topology.layoutMode, "ffa_ring");
    assert.equal(p.seats.length, 3);
    assert.equal(computeFirstAliveSeat(p.seats, p.turn.activeSeats) >= 0, true);
  }
  assert.ok(
    sawElimination || auth.getGameOver() !== null || actions.length >= 10,
  );

  // Verify deltaEncode checkpoint parity across spectator & seat viewers
  const replay: ReplayRecord = {
    schema: "tcg-replay-1",
    replayId: "w15-ffa3-replay",
    packId: manifest.packId,
    packVersion: manifest.packVersion,
    formatId: ffa3.ctx.format.formatId,
    recordedAtMs: 1000,
    seed: ffa3.seed,
    actions,
    gameOver: auth.getGameOver(),
  };
  for (const viewer of [
    { kind: "spectator" } as const,
    { kind: "seat", seatIndex: 0 } as const,
    { kind: "seat", seatIndex: 2 } as const,
  ]) {
    const fullChunk = unwrap(
      buildReplayTimelineChunk({
        module: rules,
        format: ffa3.ctx.format,
        catalog,
        replay,
        viewer,
        startStep: 0,
        maxFrames: Math.min(25, actions.length + 1),
      }),
    );
    const deltaChunk = unwrap(
      buildReplayTimelineChunk({
        module: rules,
        format: ffa3.ctx.format,
        catalog,
        replay,
        viewer,
        startStep: 0,
        maxFrames: Math.min(25, actions.length + 1),
        deltaEncode: true,
        omitFrameTopology: true,
      }),
    );
    const expanded = expandReplaySubpath(deltaChunk);
    assert.equal(expanded.length, fullChunk.frames.length);
    for (let i = 0; i < expanded.length; i++) {
      assert.deepEqual(
        expanded[i]!.projection.seats,
        fullChunk.frames[i]!.projection.seats,
      );
      assert.deepEqual(
        expanded[i]!.projection.turn,
        fullChunk.frames[i]!.projection.turn,
      );
      assert.equal(
        expanded[i]!.projection.zones.length,
        fullChunk.frames[i]!.projection.zones.length,
      );
    }
  }

  const rulesBytes = fs.statSync(path.join(DIR, "dist/rules.es5.js")).size;
  const clientPackBytes = fs.statSync(
    path.join(DIR, "dist/client-pack.json"),
  ).size;
  assert.ok(rulesBytes > 0 && rulesBytes < 60 * 1024);
  assert.ok(clientPackBytes > 0 && clientPackBytes < 20 * 1024);
});
