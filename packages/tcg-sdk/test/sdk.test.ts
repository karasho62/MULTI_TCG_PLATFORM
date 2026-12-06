import test from "node:test";
import assert from "node:assert/strict";
import type { EntityRef, PromptCandidateMeta } from "@tcg/platform-kernel";
import {
  advanceContinuation,
  buildInterleavedTeamStack,
  checkEngineCompat,
  chooseTriggerOrder,
  compareSemver,
  completeRunningTrigger,
  createContinuationFrame,
  createRuntimeSdk,
  createTriggerQueue,
  enqueueTriggerBatch,
  fx,
  openPriorityWindow,
  pruneModifiersByTurn,
  recordPriorityAction,
  recordPriorityPass,
  resumeContinuation,
  rollDiceDeterministic,
  SDK_API_VERSION,
  settleTriggerQueue,
  shuffleDeterministic,
  suggestResourcePayment,
  sumStatModifiers,
  type StatModifier,
} from "../src/index.js";

test("deterministic RNG shuffle and dice rolls are reproducible across calls", () => {
  const deck = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
  const a = shuffleDeterministic(deck, "seed-xyz", "seat-0");
  const b = shuffleDeterministic(deck, "seed-xyz", "seat-0");
  assert.deepEqual(a, b);
  assert.notDeepEqual(a, deck);

  const d10a = rollDiceDeterministic(10, 5, "seed-xyz", "attack-1");
  const d10b = rollDiceDeterministic(10, 5, "seed-xyz", "attack-1");
  assert.deepEqual(d10a, d10b);
  for (const v of d10a) assert.ok(v >= 1 && v <= 10);
});

test("ContinuationStack pauses on player choice, resumes with bindings, and branches via fx.when", () => {
  type State = { rested: string[]; damaged: string[] };
  const state: State = { rested: [], damaged: [] };
  let pid = 1;

  const frame = createContinuationFrame({
    frameId: "f-1",
    sourceRef: { entityId: "cmd-1", generation: 1 },
    controllerSeat: 0,
    cardId: "C-112",
    abilityId: "main",
    steps: [
      fx.chooseEntities(
        "toRest",
        0,
        { en: "Choose 2 friendly units to rest" },
        [
          { entityId: "u1", generation: 1 },
          { entityId: "u2", generation: 1 },
        ],
        2,
        2,
      ),
      fx.op("rest_units", { binding: "toRest" }, "restedAll"),
      fx.when("restedAll", [
        fx.chooseEntities(
          "victim",
          0,
          { en: "Choose enemy unit to deal 3 damage" },
          [{ entityId: "e1", generation: 1 }],
          1,
          1,
        ),
        fx.op("deal_damage", { binding: "victim", amount: 3 }),
      ]),
    ],
  });

  const ctx = {
    state,
    allocatePromptId: () => `p-${pid++}`,
    executeOp: (
      s: State,
      op: string,
      params: Record<string, unknown>,
      f: typeof frame,
    ) => {
      if (op === "rest_units") {
        const refs = f.bindings[params.binding as string] as {
          entityId: string;
        }[];
        for (const r of refs) s.rested.push(r.entityId);
        return refs.length === 2;
      }
      if (op === "deal_damage") {
        const refs = f.bindings[params.binding as string] as {
          entityId: string;
        }[];
        for (const r of refs) s.damaged.push(`${r.entityId}:${params.amount}`);
        return true;
      }
      return null;
    },
  };

  // Step 1 pauses for friendly rest targets
  const s1 = advanceContinuation(frame, ctx);
  assert.equal(s1.done, false);
  assert.equal(s1.prompt?.kind, "select_entities");
  assert.ok(
    resumeContinuation(frame, s1.prompt!.promptId, [
      { entityId: "u1", generation: 1 },
      { entityId: "u2", generation: 1 },
    ]),
  );

  // Step 2 rests units and pauses for enemy damage target
  const s2 = advanceContinuation(frame, ctx);
  assert.equal(s2.done, false);
  assert.deepEqual(state.rested, ["u1", "u2"]);
  assert.ok(
    resumeContinuation(frame, s2.prompt!.promptId, [
      { entityId: "e1", generation: 1 },
    ]),
  );

  // Step 3 deals 3 damage and completes
  const s3 = advanceContinuation(frame, ctx);
  assert.equal(s3.done, true);
  assert.deepEqual(state.damaged, ["e1:3"]);
});

test("TriggerScheduler prioritizes burst over ordinary and pauses for controller tie-break", () => {
  const seats = [
    { seatIndex: 0, playerId: "p0", eliminated: false },
    { seatIndex: 1, playerId: "p1", eliminated: false },
  ];
  const q = createTriggerQueue(["burst", "ordinary"]);
  enqueueTriggerBatch(q, "b1", [
    {
      dedupKey: "k1",
      tier: "ordinary",
      controllerSeat: 0,
      sourceRef: { entityId: "u1", generation: 1 },
      cardId: "C1",
      abilityId: "a1",
    },
    {
      dedupKey: "k2",
      tier: "ordinary",
      controllerSeat: 0,
      sourceRef: { entityId: "u2", generation: 1 },
      cardId: "C2",
      abilityId: "a2",
    },
    {
      dedupKey: "k3",
      tier: "burst",
      controllerSeat: 1,
      sourceRef: { entityId: "s1", generation: 1 },
      cardId: "C3",
      abilityId: "burst",
    },
  ]);

  // Burst runs first even though seat 0 is active
  const first = settleTriggerQueue(q, seats, 0);
  assert.equal(first?.cardId, "C3");
  completeRunningTrigger(q);

  // Next, seat 0 has 2 ordinary triggers -> pauses for controller tie-break
  const second = settleTriggerQueue(q, seats, 0);
  assert.equal(second, null);
  assert.equal(q.pendingOrder?.seatIndex, 0);
  assert.equal(q.pendingOrder?.triggerIds.length, 2);

  const chosen = chooseTriggerOrder(q, q.pendingOrder!.triggerIds[1]!);
  assert.equal(chosen?.cardId, "C2");
});

test("ResourceShieldKit smart auto-pay prefers normal resources over consumable EX and interleaves team shields", () => {
  const pool = [
    {
      ref: { entityId: "ex-1", generation: 0 },
      active: true,
      consumable: true,
    },
    {
      ref: { entityId: "r-1", generation: 0 },
      active: true,
      consumable: false,
    },
    {
      ref: { entityId: "r-2", generation: 0 },
      active: true,
      consumable: false,
    },
  ];
  const pay2 = suggestResourcePayment(pool, 2);
  assert.deepEqual(
    pay2?.map((r) => r.entityId),
    ["r-1", "r-2"],
  );
  const pay3 = suggestResourcePayment(pool, 3);
  assert.deepEqual(
    pay3?.map((r) => r.entityId),
    ["r-1", "r-2", "ex-1"],
  );

  const shields = buildInterleavedTeamStack(
    [
      ["A1", "A2", "A3", "A4"],
      ["B1", "B2", "B3", "B4"],
    ],
    4,
  );
  assert.deepEqual(shields, ["A1", "B1", "A2", "B2", "A3", "B3", "A4", "B4"]);
});

test("StackKit priority window tracks multi-seat Action pass cycle and ContinuousLayer prunes expired modifiers", () => {
  const seats = [
    { seatIndex: 0, playerId: "p0", eliminated: false },
    { seatIndex: 1, playerId: "p1", eliminated: false },
    { seatIndex: 2, playerId: "p2", eliminated: false },
  ];
  const win = openPriorityWindow({
    windowId: "w1",
    seats,
    startSeat: 0,
    direction: "clockwise",
    includeStart: false,
  });
  assert.equal(recordPriorityPass(win).nextSeat, 2);
  recordPriorityAction(win);
  assert.equal(recordPriorityPass(win).closed, false);
  assert.equal(recordPriorityPass(win).closed, false);
  assert.equal(recordPriorityPass(win).closed, true);

  const mods: StatModifier[] = [
    {
      id: "m1",
      targetRef: { entityId: "u1", generation: 1 },
      stat: "ap",
      delta: 3,
      sourceRef: { entityId: "u2", generation: 1 },
      abilityId: "support",
      expiry: { kind: "turn", turnNumber: 1 },
    },
  ];
  assert.equal(
    sumStatModifiers(mods, { entityId: "u1", generation: 1 }, "ap"),
    3,
  );
  assert.equal(pruneModifiersByTurn(mods, 1).length, 0);
});

test("checkEngineCompat validates protocol and SDK version bounds", () => {
  assert.equal(compareSemver("1.0.0", "1.0.0"), 0);
  assert.equal(compareSemver("1.2.0", "1.1.9"), 1);
  assert.equal(compareSemver("0.9.5", "1.0.0"), -1);

  const okRes = checkEngineCompat({
    protocolVersion: "tcg-platform-v1",
    minSdkVersion: "1.0.0",
  });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.errors.length, 0);

  const warnRes = checkEngineCompat(undefined);
  assert.equal(warnRes.ok, true);
  assert.equal(warnRes.warnings.length, 1);

  const badRes = checkEngineCompat({
    protocolVersion: "tcg-platform-v2",
    minSdkVersion: "2.0.0",
  });
  assert.equal(badRes.ok, false);
  assert.equal(badRes.errors.length, 2);

  const malformedRes = checkEngineCompat({
    protocolVersion: "tcg-platform-v1",
    minSdkVersion: "v2.0.0",
  });
  assert.equal(malformedRes.ok, false);
  assert.match(malformedRes.errors[0]!, /Invalid minSdkVersion/);

  const sdk = createRuntimeSdk();
  assert.equal(sdk.sdkApiVersion, SDK_API_VERSION);
  assert.equal(sdk.SDK_API_VERSION, SDK_API_VERSION);
});

test("advanceContinuation attaches candidateMeta when describeCandidate returns entries and omits when empty", () => {
  type State = { cards: Record<string, PromptCandidateMeta> };
  const state: State = {
    cards: {
      "e-1": {
        cardId: "DM-01",
        zoneId: "deck",
        ownerSeat: 0,
        orientation: "face_down",
        stats: { ap: 2, hp: 3 },
      },
    },
  };

  const frameWithMeta = createContinuationFrame({
    frameId: "f-meta-1",
    sourceRef: { entityId: "src-1", generation: 1 },
    controllerSeat: 0,
    cardId: "DM-02",
    abilityId: "look",
    steps: [
      fx.chooseEntities(
        "picked",
        0,
        { en: "Pick a card" },
        [
          { entityId: "e-1", generation: 1 },
          { entityId: "e-missing", generation: 1 },
        ],
        1,
        1,
      ),
    ],
  });

  const resWithMeta = advanceContinuation(frameWithMeta, {
    state,
    allocatePromptId: () => "p-meta-1",
    executeOp: () => null,
    describeCandidate: (s: State, ref: EntityRef, seatIndex: number) => {
      assert.equal(seatIndex, 0);
      return s.cards[ref.entityId];
    },
  });

  assert.equal(resWithMeta.done, false);
  assert.equal(resWithMeta.prompt?.kind, "select_entities");
  if (resWithMeta.prompt?.kind === "select_entities") {
    assert.deepEqual(resWithMeta.prompt.candidateMeta, {
      "e-1": state.cards["e-1"],
    });
    assert.equal(
      "e-missing" in (resWithMeta.prompt.candidateMeta ?? {}),
      false,
    );
  }

  const frameWithoutMeta = createContinuationFrame({
    frameId: "f-meta-2",
    sourceRef: { entityId: "src-2", generation: 1 },
    controllerSeat: 0,
    cardId: "DM-02",
    abilityId: "look",
    steps: [
      fx.chooseEntities(
        "picked",
        0,
        { en: "Pick a card" },
        [{ entityId: "e-missing", generation: 1 }],
        1,
        1,
      ),
    ],
  });

  const resWithoutMeta = advanceContinuation(frameWithoutMeta, {
    state,
    allocatePromptId: () => "p-meta-2",
    executeOp: () => null,
    describeCandidate: (s: State, ref: EntityRef) => s.cards[ref.entityId],
  });

  assert.equal(resWithoutMeta.done, false);
  assert.equal(resWithoutMeta.prompt?.kind, "select_entities");
  assert.equal("candidateMeta" in resWithoutMeta.prompt!, false);
});
