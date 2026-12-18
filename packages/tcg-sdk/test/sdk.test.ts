import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { spawnSync } from "node:child_process";
import * as acorn from "acorn";
import {
  buildGamePack,
  DEFAULT_CLIENT_PACK_WARN_BYTES,
  DEFAULT_RULES_BUNDLE_WARN_BYTES,
  diagnoseEs5RuntimeStdlib,
  extractAstSnippet,
  normalizePackManifest,
  PACK_CATALOG_SCHEMA,
  validateEs5RuntimeStdlib,
} from "../src/pack-builder.js";
import {
  DEFAULT_CLIENT_PACK_WARN_BYTES as GUARD_CLIENT_WARN,
  DEFAULT_RULES_BUNDLE_WARN_BYTES as GUARD_RULES_WARN,
  diagnoseEs5RuntimeStdlib as diagnoseEs5FromGuard,
  ES5_PARSE_OPTIONS,
  extractAstSnippet as extractAstSnippetFromGuard,
  parseAndValidateEs5,
  validateEs5RuntimeStdlib as validateEs5FromGuard,
} from "@tcg/sdk/es5-ast-guard";
import { generateSyntheticStressPack } from "./stress-pack.js";
import test from "node:test";
import assert from "node:assert/strict";
import type { EntityRef, PromptCandidateMeta } from "@tcg/platform-kernel";
import {
  advanceContinuation,
  advanceContinuationStack,
  buildContinuousIndex,
  cancelContinuation,
  cancelTrigger,
  collectGrantedKeywords,
  createContinuationStack,
  currentPrioritySeat,
  getIndexedGrantedKeywords,
  getIndexedStatModifier,
  isContinuationError,
  validateResourcePayment,
  nextBoundedUint,
  isValidSemver,
  mergeContinuousContributions,
  nextRngUint,
  pushContinuationFrame,
  remainingPriorityPasses,
  type EffectStep,
  type ContinuationFrame,
  buildInterleavedTeamStack,
  checkEngineCompat,
  chooseTriggerOrder,
  compareSemver,
  completeRunningTrigger,
  consumeResourcePayment,
  createContinuationFrame,
  createRngState,
  createRuntimeSdk,
  createTriggerQueue,
  DEFAULT_MAX_CONTINUATION_FRAMES,
  enqueueTriggerBatch,
  fx,
  openPriorityWindow,
  pruneModifiersBatch,
  pruneModifiersByTurn,
  recordPriorityAction,
  recordPriorityPass,
  removeModifierById,
  removeModifiersBySource,
  removePrioritySeat,
  resumeContinuation,
  resumeContinuationStack,
  rollDiceDeterministic,
  rollDiceWithRng,
  SDK_API_VERSION,
  settleTriggerQueue,
  shuffleDeterministic,
  shuffleWithRng,
  sortContinuousLayers,
  suggestResourcePayment,
  sumStatModifiers,
  timeoutContinuation,
  upsertModifier,
  upsertModifiersBatch,
  partitionActiveResources,
  peekContinuationFrame,
  type ContinuousLayerEntry,
  type KeywordGrant,
  type StatModifier,
} from "../src/index.js";

function parseAndValidateEs5Snippet(code: string): void {
  parseAndValidateEs5(code, acorn.parse);
}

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

  const deckA = ["A1", "A2", "A3", "A4", "A5"];
  const deckB = ["B1", "B2", "B3"];
  const shields = buildInterleavedTeamStack([deckA, deckB], 4);
  assert.deepEqual(shields, ["A1", "B1", "A2", "B2", "A3", "B3", "A4"]);
  assert.deepEqual(deckA, ["A5"]);
  assert.deepEqual(deckB, []);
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

  assert.equal(checkEngineCompat(undefined).ok, false);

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
    assert.deepEqual(
      resWithMeta.prompt.candidateMeta,
      Object.assign(Object.create(null), { "e-1": state.cards["e-1"] }),
    );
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

  const protoFrame = createContinuationFrame({
    frameId: "f-proto",
    sourceRef: { entityId: "src-proto", generation: 0 },
    controllerSeat: 0,
    cardId: "DM-02",
    abilityId: "look",
    steps: [
      fx.chooseEntities(
        "picked",
        0,
        { en: "Pick" },
        [{ entityId: "__proto__", generation: 0 }],
        1,
        1,
      ),
    ],
  });
  const protoRes = advanceContinuation(protoFrame, {
    state: {},
    allocatePromptId: () => "p-proto",
    executeOp: () => null,
    describeCandidate: (_s, ref) => ({ cardId: ref.entityId }),
  });
  assert.equal(protoRes.prompt?.kind, "select_entities");
  if (protoRes.prompt?.kind === "select_entities") {
    assert.equal(Object.getPrototypeOf(protoRes.prompt.candidateMeta), null);
    assert.deepEqual(protoRes.prompt.candidateMeta?.["__proto__"], {
      cardId: "__proto__",
    });
  }
});

test("RNG validates bounds even on fast paths and stops on counter exhaustion", () => {
  const max = 2 ** 32,
    last = Number.MAX_SAFE_INTEGER - 1;
  for (const n of [0, -1, 1.5, NaN, Infinity, max + 1]) {
    assert.throws(() => nextBoundedUint("s", "d", n), RangeError);
    assert.throws(() => rollDiceDeterministic(n, 0, "s", "d"), RangeError);
  }
  for (const n of [-1, 1.5, NaN, Infinity, last + 1, last + 2])
    assert.throws(() => nextBoundedUint("s", "d", 1, n), RangeError);
  for (const n of [-1, 1.5, NaN, Infinity, 100001])
    assert.throws(() => rollDiceDeterministic(1, n, "s", "d"), RangeError);
  assert.equal(nextBoundedUint("s", "d", max, last).nextCounter, last + 1);
  assert.equal(nextBoundedUint("s", "d", 1, last).nextCounter, last);
  assert.throws(
    () => nextBoundedUint("seed", "0", 2 ** 31 + 1, last),
    /counter exhausted/,
  );
  assert.deepEqual(rollDiceDeterministic(max, 0, "s", "d"), []);
});

const a = { entityId: "TST-01", generation: 1 },
  b = { entityId: "TST-02", generation: 1 },
  c = { entityId: "TST-03", generation: 1 };
const stale = { ...a, generation: 0 };
const label = { en: "Choose" };
const selection = {
  step: "choose_entities" as const,
  bind: "pick",
  seatIndex: 0,
  label,
  candidateRefs: [a, b, c],
  min: 2,
  max: 2,
};
const ctx = { state: {}, executeOp: () => null, allocatePromptId: () => "p" };
function makeFrame(...steps: EffectStep[]) {
  const frame = createContinuationFrame({
    frameId: "f",
    sourceRef: a,
    controllerSeat: 0,
    cardId: a.entityId,
    abilityId: "test",
    steps,
  });
  advanceContinuation(frame, ctx);
  return frame;
}
function rejectAnswers(frame: ContinuationFrame, answers: unknown[]) {
  const before = structuredClone(frame);
  for (const answer of answers) {
    assert.equal(resumeContinuation(frame, "p", answer), false);
    assert.deepEqual(frame, before);
  }
}
test("Continuation skips impossible prompts and clamps available choices", () => {
  const frame = makeFrame(
    fx.chooseEntities("empty", 0, label, [], 0),
    fx.chooseEntities("required", 0, label, []),
    fx.chooseEntities("zero", 0, label, [a], 0, 0),
    { ...selection, strictMin: true, candidateRefs: [a], bind: "strict" },
    fx.chooseOption("none", 0, label, []),
    { ...selection, candidateRefs: [a] },
  );
  assert.deepEqual(frame.bindings, {
    empty: [],
    required: [],
    zero: [],
    strict: [],
    none: null,
  });
  assert.ok(frame.waitingPrompt?.kind === "select_entities");
  assert.equal(frame.waitingPrompt.min, 1);
  assert.equal(frame.waitingPrompt.max, 1);
  assert.ok(resumeContinuation(frame, "p", [a]));
});
test("Continuation validates selections and payments atomically and copies accepted refs", () => {
  for (const payment of [false, true]) {
    const frame = makeFrame(selection);
    if (payment)
      frame.waitingPrompt = {
        kind: "pay_cost",
        seatIndex: 0,
        label,
        promptId: "p",
        amount: 2,
        poolRefs: [a, b, c],
        suggestedRefs: [a, b],
        allowManualOverride: true,
        cancelable: false,
      };
    const before = structuredClone(frame);
    assert.equal(resumeContinuation(frame, "old", [a, b]), false);
    assert.deepEqual(frame, before);
    rejectAnswers(frame, [
      null,
      undefined,
      [],
      a,
      [a],
      [a, b, c],
      [a, null],
      [a, {}],
      [a, { ...b, entityId: "outside" }],
      [stale, b],
      [a, { ...a }],
    ]);
    const answer = [{ ...b, extra: 1 }, a];
    assert.ok(resumeContinuation(frame, "p", answer));
    answer[0]!.generation++;
    assert.deepEqual(frame.bindings.pick, [b, a]);
    assert.equal(frame.waitingPrompt, null);
    assert.equal(frame.waitingBind, null);
    for (const cancel of [null, undefined, []]) {
      const optional = structuredClone(before);
      optional.waitingPrompt!.cancelable = true;
      assert.ok(resumeContinuation(optional, "p", cancel));
      assert.deepEqual(optional.bindings.pick, []);
    }
  }
  const frame = makeFrame({ ...selection, min: 0 });
  rejectAnswers(frame, [null]);
  assert.ok(resumeContinuation(frame, "p", []));
  const zeroCost = makeFrame(selection);
  zeroCost.waitingPrompt = {
    kind: "pay_cost",
    seatIndex: 0,
    label,
    promptId: "p0",
    amount: 0,
    poolRefs: [a],
    suggestedRefs: [],
    allowManualOverride: true,
    cancelable: false,
  };
  rejectAnswers(zeroCost, [null, undefined, [a]]);
  assert.ok(resumeContinuation(zeroCost, "p0", []));
  assert.deepEqual(zeroCost.bindings.pick, []);
});
test("Continuation requires an offered option or explicit cancellation", () => {
  const step = {
    step: "choose_option" as const,
    label,
    bind: "pick",
    seatIndex: 0,
    options: [{ id: "yes", label }],
  };
  const frame = makeFrame(step);
  rejectAnswers(frame, [null, undefined, [], "no", 1]);
  assert.ok(resumeContinuation(frame, "p", "yes"));
  assert.equal(frame.bindings.pick, "yes");
  const optional = makeFrame({ ...step, cancelable: true });
  assert.ok(resumeContinuation(optional, "p", null));
  assert.equal(optional.bindings.pick, null);
});

const seats = [
  { seatIndex: 0, playerId: "p0", eliminated: false },
  { seatIndex: 1, playerId: "p1", eliminated: true },
];
const observation = {
  controllerSeat: 0,
  tier: "ordinary",
  sourceRef: a,
  cardId: a.entityId,
  abilityId: "test",
  dedupKey: "__proto__",
};
test("Trigger ordering stays stable and cannot cross frames or revive cancelled items", () => {
  const q = createTriggerQueue();
  const parent = enqueueTriggerBatch(q, "parent", [
    observation,
    observation,
    { ...observation, dedupKey: "second" },
  ]);
  assert.equal(parent.length, 2);
  const id = parent[0]!.id;
  assert.equal(settleTriggerQueue(q, seats, 0), null);
  const prompt = q.pendingOrder!;
  assert.equal(prompt.batchId, "parent");
  const before = structuredClone(q);
  settleTriggerQueue(q, seats, 0);
  assert.deepEqual(q, before);
  const child = enqueueTriggerBatch(q, "child", [observation])[0]!;
  assert.equal(q.pendingOrder, null);
  assert.equal(chooseTriggerOrder(q, id), null);
  q.pendingOrder = prompt;
  const snapshot = structuredClone(q);
  assert.equal(chooseTriggerOrder(q, id), null);
  assert.deepEqual(q, snapshot);
  assert.equal(settleTriggerQueue(q, seats, 0), child);
  completeRunningTrigger(q);
  settleTriggerQueue(q, seats, 0);
  for (const change of ["batch", "running", "seat", "waiting", "cancelled"]) {
    const copy = structuredClone(q);
    const top = copy.frames[0]!;
    if (change === "batch") copy.pendingOrder!.batchId = "old";
    if (change === "running") top.runningId = parent[1]!.id;
    if (change === "seat") copy.pendingOrder!.seatIndex = 1;
    if (change === "waiting") top.waitingIds.shift();
    if (change === "cancelled") copy.items[0]!.status = "cancelled";
    const original = structuredClone(copy);
    assert.equal(chooseTriggerOrder(copy, id), null);
    assert.deepEqual(copy, original);
  }
  delete q.pendingOrder!.batchId;
  assert.equal(chooseTriggerOrder(q, id), parent[0]);
});
test("Eliminated controllers are skipped across tiers", () => {
  const q = createTriggerQueue();
  const items = enqueueTriggerBatch(q, "batch", [
    { ...observation, controllerSeat: 1, tier: "burst" },
    { ...observation, dedupKey: "next" },
  ]);
  assert.equal(settleTriggerQueue(q, seats, 0), items[1]);
  assert.equal(items[0]!.status, "cancelled");
  completeRunningTrigger(q);
  assert.equal(settleTriggerQueue(q, seats, 0), null);
  assert.equal(q.frames.length, 0);
  assert.equal(q.items.length, 0);
});
test("Resolved and cancelled triggers are pruned once their enclosing frame pops", () => {
  const q = createTriggerQueue();
  const resolvedIds: string[] = [];
  for (let i = 0; i < 60; i++) {
    const batch = enqueueTriggerBatch(q, `b-${i}`, [
      { ...observation, dedupKey: `k-${i}-1` },
      {
        ...observation,
        dedupKey: `k-${i}-2`,
        controllerSeat: 1,
        tier: "burst",
      },
    ]);
    assert.equal(batch.length, 2);
    const first = settleTriggerQueue(q, seats, 0);
    assert.equal(first?.id, batch[0]!.id);
    assert.equal(batch[1]!.status, "cancelled");
    resolvedIds.push(first!.id);
    completeRunningTrigger(q);
    // While enclosing frame has not popped yet, items remain until settleTriggerQueue pops it.
    assert.ok(q.items.length <= 2);
    assert.equal(settleTriggerQueue(q, seats, 0), null);
    assert.equal(q.frames.length, 0);
    assert.equal(q.items.length, 0);
  }
  assert.equal(resolvedIds.length, 60);
  assert.equal(resolvedIds[0], "trig-1");
  assert.equal(resolvedIds[59], "trig-119");

  // Nested child frame prunes its own resolved/cancelled items without dropping parent items
  const nested = createTriggerQueue();
  const parent = enqueueTriggerBatch(nested, "parent-b", [
    { ...observation, dedupKey: "p1" },
    { ...observation, dedupKey: "p2" },
  ]);
  assert.equal(settleTriggerQueue(nested, seats, 0), null);
  assert.equal(chooseTriggerOrder(nested, parent[0]!.id), parent[0]);
  const child = enqueueTriggerBatch(nested, "child-b", [
    { ...observation, dedupKey: "c1" },
  ]);
  assert.equal(settleTriggerQueue(nested, seats, 0), child[0]);
  completeRunningTrigger(nested);
  assert.equal(settleTriggerQueue(nested, seats, 0), parent[0]);
  assert.equal(nested.frames.length, 1);
  assert.equal(nested.items.length, 2);
  completeRunningTrigger(nested);
  assert.equal(settleTriggerQueue(nested, seats, 0), parent[1]);
  completeRunningTrigger(nested);
  assert.equal(settleTriggerQueue(nested, seats, 0), null);
  assert.equal(nested.items.length, 0);
});
test("Priority actions cannot reopen empty or passed windows", () => {
  for (const participants of [[], seats]) {
    const win = openPriorityWindow({
      windowId: "w",
      seats: participants,
      startSeat: 0,
      includeStart: true,
    });
    assert.equal(win.closed, participants.length === 0);
    assert.deepEqual(recordPriorityPass(win), { closed: true, nextSeat: null });
    assert.equal(currentPrioritySeat(win), null);
    const closed = structuredClone(win);
    assert.equal(recordPriorityAction(win).nextSeat, null);
    recordPriorityPass(win);
    assert.deepEqual(win, closed);
    assert.ok(Number.isFinite(win.currentIndex));
  }
});
test("Resource payments reject invalid costs and malformed, repeated or stale refs", () => {
  const resources = [a, b].map((ref) => ({
    ref,
    active: true,
    consumable: false,
  }));
  for (const cost of [-1, 0.5, Infinity, NaN])
    assert.equal(suggestResourcePayment(resources, cost), null);
  assert.deepEqual(suggestResourcePayment(resources, 0), []);
  for (const refs of [
    [a, a],
    [stale, b],
    [null, b],
  ])
    assert.equal(
      validateResourcePayment(resources, refs as EntityRef[], 2),
      false,
    );
  assert.ok(validateResourcePayment(resources, [a, b], 2));
});
test("SemVer validates identifiers and compares prereleases independently of builds", () => {
  for (const v of [
    "01.0.0",
    "1.00.0",
    "1.0.00",
    "1.0.0-01",
    "1.0.0-x.01",
    "1.0.0-.",
    "1.0.0--",
    "1.0.0+",
    "1.0.0+a..b",
  ])
    assert.equal(isValidSemver(v), false, v);
  const versions = [
    "alpha",
    "alpha.1",
    "alpha.2",
    "alpha.10",
    "alpha.beta",
    "beta",
    "rc-1",
  ]
    .map((v) => "1.0.0-" + v)
    .concat("1.0.0");
  for (let i = 1; i < versions.length; i++) {
    assert.ok(isValidSemver(versions[i]!));
    assert.equal(compareSemver(versions[i - 1]!, versions[i]!), -1);
    assert.equal(compareSemver(versions[i]!, versions[i - 1]!), 1);
  }
  assert.equal(compareSemver("1.0.0-alpha+01", "1.0.0-alpha+b"), 0);
  assert.equal(
    compareSemver("9007199254740992.0.0", "9007199254740993.0.0"),
    -1,
  );
  const protocolVersion = createRuntimeSdk().protocolVersion,
    minSdkVersion = "1.0.0";
  for (const compat of [
    {},
    { protocolVersion },
    { minSdkVersion },
    { protocolVersion, minSdkVersion: "" },
    { protocolVersion: " ", minSdkVersion },
  ]) {
    assert.equal(checkEngineCompat(compat).ok, false);
  }
  assert.equal(
    checkEngineCompat(
      { protocolVersion, minSdkVersion },
      protocolVersion,
      "1.0.0-alpha",
    ).ok,
    false,
  );
});

test("Pack builder confines inputs, validates exports and emits portable ES5", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sdk-test-"));
  try {
    const packDir = path.join(root, "pack"),
      outDir = path.join(packDir, "dist");
    fs.mkdirSync(packDir);
    const write = (file: string, data: unknown) =>
      fs.writeFileSync(path.join(packDir, file), JSON.stringify(data));
    const manifest = {
      schema: "tcg-pack-manifest-1",
      packId: "test-pack",
      packVersion: "1.0.0",
      engineCompat: {
        protocolVersion: createRuntimeSdk().protocolVersion,
        minSdkVersion: "1.0.0",
      },
      formats: [{ formatId: "test" }],
      boardFile: "board.json",
      cardFiles: ["cards.json"],
      rulesEntry: "rules.ts",
    };
    const card = {
      cardId: "TST-01",
      setId: "TST",
      cardType: "unit",
      name: label,
    };
    const rules = `import {SDK_API_VERSION} from "@tcg/sdk";
 const base={packId:"test-pack",version:SDK_API_VERSION};
 export default {...base,validateDeck(){},createInitialState(){},dispatch(){},projectForSeat(){},queryLegalActions(){},extractClockFacts(){}};`;
    const entry = path.join(packDir, manifest.rulesEntry);
    fs.writeFileSync(entry, rules);
    write("cards.json", [card]);
    write("board.json", { cardZones: [] });
    const build = (
      overrides: Record<string, unknown> = {},
      output = outDir,
    ) => {
      write("manifest.json", { ...manifest, ...overrides });
      return buildGamePack({ packDir, outDir: output });
    };
    const result = await build();
    assert.equal(result.cardCount, 1);
    assert.deepEqual(fs.readdirSync(outDir).sort(), [
      "board.json",
      "catalog.json",
      "client-pack.json",
      "manifest.json",
      "rules.es5.js",
    ]);
    const code = fs.readFileSync(path.join(outDir, "rules.es5.js"), "utf8");
    assert.doesNotMatch(code, /getOwnPropertyDescriptors|__spreadProps/);
    const mod = { exports: {} };
    const loaded = vm.runInNewContext(
      "Object.assign=undefined;Object.getOwnPropertyDescriptors=undefined;\n" +
        code +
        "\nmodule.exports.default;",
      { module: mod, exports: mod.exports, sdk: createRuntimeSdk() },
    );
    assert.equal(loaded.version, SDK_API_VERSION);
    assert.equal(loaded.packId, manifest.packId);
    for (const dir of [packDir, root])
      await assert.rejects(build({}, dir), /Unsafe outDir/);
    for (const [field, value] of Object.entries({
      packId: "../bad",
      packVersion: "1.0.00",
      formats: [],
      cardFiles: [],
      engineCompat: undefined,
    }))
      await assert.rejects(build({ [field]: value }), new RegExp(field));

    fs.symlinkSync(root, path.join(packDir, "outside"));
    for (const overrides of [
      { boardFile: "../board.json" },
      { cardFiles: ["../cards.json"] },
      { rulesEntry: path.join(root, "outside.ts") },
    ])
      await assert.rejects(build(overrides), /Invalid pack path/);
    write("../board.json", { cardZones: [] });
    await assert.rejects(
      build({ boardFile: "outside/board.json" }),
      /Invalid pack path/,
    );
    write("board.json", {});
    await assert.rejects(build(), /cardZones/);
    write("board.json", {
      cardZones: [{ zoneId: "hand" }, { zoneId: "hand" }],
    });
    await assert.rejects(build(), /Duplicate zoneId/);
    write("board.json", { cardZones: [] });
    await assert.rejects(
      build({
        formats: [{ formatId: "test", overrides: { MISSING: { cost: 1 } } }],
      }),
      /Unknown override card/,
    );
    await assert.rejects(
      build({
        presets: [{ id: "bad", deck: { sections: { main: ["MISSING"] } } }],
      }),
      /Unknown preset card/,
    );
    await assert.rejects(build({ boardFile: "" }), /Missing boardFile/);
    await assert.rejects(build({ rulesEntry: " " }), /Missing rulesEntry/);
    await assert.rejects(build({ cardFiles: [""] }), /Invalid cardFiles entry/);
    await assert.rejects(
      build({ formats: [{ formatId: "dup" }, { formatId: "dup" }] }),
      /Duplicate formatId/,
    );
    await assert.rejects(
      build({
        formats: [{ formatId: "f1", banlist: { MISSING: 0 } }],
      }),
      /Unknown banlist card/,
    );
    await assert.rejects(
      build({
        formats: [{ formatId: "f1", banlist: { "TST-01": -1 } }],
      }),
      /Invalid banlist limit/,
    );
    await assert.rejects(
      build({
        presets: [
          { id: "dup-p", deck: { sections: { main: ["TST-01"] } } },
          { id: "dup-p", deck: { sections: { main: ["TST-01"] } } },
        ],
      }),
      /Duplicate preset id/,
    );
    await assert.rejects(
      build({
        formats: [{ formatId: "real-fmt" }],
        presets: [
          {
            id: "p1",
            formatIds: ["missing-fmt"],
            deck: { sections: { main: ["TST-01"] } },
          },
        ],
      }),
      /Unknown formatId/,
    );
    await assert.rejects(
      build({ formats: [{ formatId: "f1", overrides: "bad" }] }),
      /Invalid overrides/,
    );
    await assert.rejects(
      build({ presets: "bad" }),
      /Invalid presets in manifest/,
    );
    for (const badPreset of [[null], [["bad"]]]) {
      await assert.rejects(
        build({ presets: badPreset }),
        /Invalid preset entry at index 0/,
      );
    }
    write("cards.json", []);
    await assert.rejects(build(), /Missing cards in cards\.json/);
    for (const key of ["cardId", "setId", "cardType", "name"]) {
      write("cards.json", [{ ...card, [key]: undefined }]);
      await assert.rejects(build(), /Invalid card metadata in cards\.json/);
    }
    write("cards.json", { cards: [card] });
    await assert.rejects(
      build({ cardFiles: ["cards.json", "cards.json"] }),
      /Duplicate cardId/,
    );
    fs.writeFileSync(entry, rules.replace("test-pack", "other"));
    await assert.rejects(build(), /packId mismatch/);
    fs.writeFileSync(entry, rules.replace("extractClockFacts", "missing"));
    await assert.rejects(build(), /extractClockFacts/);
    assert.equal(
      fs.readFileSync(path.join(outDir, "rules.es5.js"), "utf8"),
      code,
    );
    fs.writeFileSync(
      entry,
      rules.replace("export default", "module.exports ="),
    );
    assert.equal((await build()).packId, manifest.packId);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("completeRunningTrigger prunes single-trigger sequential batches and StackKit removePrioritySeat updates priority cleanly", () => {
  const seats = [
    { seatIndex: 0, eliminated: false, playerId: "p0" },
    { seatIndex: 1, eliminated: false, playerId: "p1" },
    { seatIndex: 2, eliminated: false, playerId: "p2" },
  ];
  const queue = createTriggerQueue(["ordinary"]);
  let peakItems = 0;
  for (let i = 0; i < 200; i++) {
    enqueueTriggerBatch(queue, `seq-${i}`, [
      {
        dedupKey: `k-${i}`,
        tier: "ordinary",
        controllerSeat: i % 3,
        sourceRef: { entityId: `s-${i}`, generation: 0 },
        cardId: "C-1",
        abilityId: "ab",
      },
    ]);
    const next = settleTriggerQueue(queue, seats, 0);
    assert.ok(next !== null);
    completeRunningTrigger(queue);
    if (queue.items.length > peakItems) peakItems = queue.items.length;
  }
  assert.equal(peakItems, 0);
  assert.equal(queue.frames.length, 0);
  assert.equal(queue.items.length, 0);

  // Also test nested empty parent frame pop + simultaneous batch with byId map
  enqueueTriggerBatch(queue, "parent", [
    {
      dedupKey: "p1",
      tier: "ordinary",
      controllerSeat: 0,
      sourceRef: { entityId: "s-p1", generation: 0 },
      cardId: "C-1",
      abilityId: "ab",
    },
  ]);
  const parentItem = settleTriggerQueue(queue, seats, 0);
  assert.ok(parentItem !== null);
  enqueueTriggerBatch(queue, "child", [
    {
      dedupKey: "c1",
      tier: "ordinary",
      controllerSeat: 1,
      sourceRef: { entityId: "s-c1", generation: 0 },
      cardId: "C-1",
      abilityId: "ab",
    },
  ]);
  // Resolve child while parent frame is still open and waiting
  const childItem = settleTriggerQueue(queue, seats, 0);
  assert.equal(childItem?.batchId, "child");
  completeRunningTrigger(queue);
  assert.equal(queue.frames.length, 1);
  completeRunningTrigger(queue);
  assert.equal(queue.frames.length, 0);
  assert.equal(queue.items.length, 0);

  const win = openPriorityWindow({
    windowId: "w-elim",
    seats,
    startSeat: 0,
    includeStart: true,
  });
  assert.equal(currentPrioritySeat(win), 0);
  assert.deepEqual(recordPriorityPass(win), { closed: false, nextSeat: 1 });
  // Eliminating seat 0 (before currentIndex=1) keeps priority on seat 1.
  assert.deepEqual(removePrioritySeat(win, 0), { closed: false, nextSeat: 1 });
  assert.equal(currentPrioritySeat(win), 1);
  // Eliminating current holder seat 1 advances to seat 2; if seat 2 then passes, closes.
  assert.deepEqual(removePrioritySeat(win, 1), { closed: false, nextSeat: 2 });
  assert.deepEqual(recordPriorityPass(win), { closed: true, nextSeat: null });
  // Removing current holder when all remaining seats already passed closes immediately.
  const winClose = openPriorityWindow({
    windowId: "w-close",
    seats: [
      { seatIndex: 0, eliminated: false, playerId: "p0" },
      { seatIndex: 1, eliminated: false, playerId: "p1" },
    ],
    startSeat: 0,
    includeStart: true,
  });
  assert.deepEqual(recordPriorityPass(winClose), {
    closed: false,
    nextSeat: 1,
  });
  assert.deepEqual(removePrioritySeat(winClose, 1), {
    closed: true,
    nextSeat: null,
  });
  // Removing the last remaining seat from a fresh window closes it cleanly.
  const winSolo = openPriorityWindow({
    windowId: "w-solo",
    seats: [{ seatIndex: 4, eliminated: false, playerId: "p4" }],
    startSeat: 4,
    includeStart: true,
  });
  assert.deepEqual(removePrioritySeat(winSolo, 4), {
    closed: true,
    nextSeat: null,
  });
});

test("property invariant sweep: TriggerScheduler pruning across seeded multi-seat eliminations and ContinuationStack cleanup", () => {
  const runSchedulerSeed = (seedNum: number) => {
    let rng = seedNum >>> 0;
    const nextRand = () => {
      rng = (Math.imul(1664525, rng) + 1013904223) >>> 0;
      return rng;
    };
    const seats = [0, 1, 2, 3].map((seatIndex) => ({
      seatIndex,
      eliminated: false,
      playerId: `p${seatIndex}`,
    }));
    const queue = createTriggerQueue(["burst", "ordinary"]);
    const resolvedIds: string[] = [];

    for (let round = 0; round < 60; round++) {
      if (round === 20) seats[1]!.eliminated = true;
      if (round === 40) seats[3]!.eliminated = true;
      const batchCount = (nextRand() % 3) + 1;
      const obs = [];
      for (let j = 0; j < batchCount; j++) {
        obs.push({
          dedupKey: `r${round}-${j % 2 === 0 ? j : nextRand() % 2}`,
          tier: nextRand() % 3 === 0 ? "burst" : "ordinary",
          controllerSeat: nextRand() % 4,
          sourceRef: { entityId: `s-${round}-${j}`, generation: 0 },
          cardId: "C-1",
          abilityId: "ab",
        });
      }
      enqueueTriggerBatch(queue, `b-${round}`, obs);
      let guard = 0;
      while (queue.frames.length > 0 && guard++ < 200) {
        const settled = settleTriggerQueue(queue, seats, round % 4);
        if (settled) {
          assert.equal(seats[settled.controllerSeat]!.eliminated, false);
          resolvedIds.push(settled.id);
          // Occasionally spawn a nested child batch before completing parent
          if (guard === 1 && round % 7 === 0) {
            enqueueTriggerBatch(queue, `child-${round}`, [
              {
                dedupKey: `c-${round}`,
                tier: "burst",
                controllerSeat: 0,
                sourceRef: { entityId: `sc-${round}`, generation: 0 },
                cardId: "C-2",
                abilityId: "sub",
              },
            ]);
            const child = settleTriggerQueue(queue, seats, 0);
            assert.ok(child !== null);
            assert.equal(child.batchId, `child-${round}`);
            resolvedIds.push(child.id);
            completeRunningTrigger(queue);
          }
          completeRunningTrigger(queue);
        } else if (queue.pendingOrder) {
          const choices = queue.pendingOrder.triggerIds;
          const pick = choices[nextRand() % choices.length]!;
          const chosen = chooseTriggerOrder(queue, pick);
          assert.ok(chosen !== null);
          assert.equal(seats[chosen.controllerSeat]!.eliminated, false);
          resolvedIds.push(chosen.id);
          completeRunningTrigger(queue);
        }
      }
      assert.equal(queue.frames.length, 0);
      assert.equal(queue.items.length, 0);
      assert.equal(queue.pendingOrder, null);
    }
    return resolvedIds;
  };

  assert.deepEqual(runSchedulerSeed(1337), runSchedulerSeed(1337));
  assert.ok(runSchedulerSeed(1337).length >= 40);

  // ContinuationStack cleanup & rejected-answer non-corruption invariants
  const rA: EntityRef = { entityId: "A", generation: 0 };
  const rB: EntityRef = { entityId: "B", generation: 1 };
  const frame = createContinuationFrame({
    frameId: "cont-inv",
    sourceRef: rA,
    controllerSeat: 0,
    cardId: "C-1",
    abilityId: "ab",
    steps: [
      {
        step: "choose_entities",
        bind: "strictSkip",
        seatIndex: 0,
        label: { en: "Need 2" },
        min: 2,
        max: 2,
        strictMin: true,
        candidateRefs: [rA],
      },
      {
        step: "choose_entities",
        bind: "picked",
        seatIndex: 0,
        label: { en: "Pick 1" },
        min: 1,
        max: 1,
        candidateRefs: [rA, rB],
        cancelable: true,
      },
      fx.chooseOption("opt", 0, { en: "Opt" }, [
        { id: "go", label: { en: "Go" } },
      ]),
      fx.when("opt", [fx.op("emit", { v: 1 }, "out")]),
    ],
  });
  let seq = 0;
  const ctx = {
    state: { log: [] as string[] },
    executeOp: (s: { log: string[] }, op: string) => {
      s.log.push(op);
      return op;
    },
    allocatePromptId: () => `p-${++seq}`,
  };
  // Verify pay_cost 0-cost [] + invalid-answer waitingPrompt preservation
  frame.waitingPrompt = {
    kind: "pay_cost",
    promptId: "p-free",
    seatIndex: 0,
    label: { en: "Free" },
    amount: 0,
    poolRefs: [],
    suggestedRefs: [],
    allowManualOverride: false,
    cancelable: false,
  };
  frame.waitingBind = "paid0";
  assert.equal(resumeContinuation(frame, "p-free", "bad"), false);
  assert.ok(frame.waitingPrompt !== null);
  assert.equal(resumeContinuation(frame, "p-free", []), true);
  assert.equal(frame.waitingPrompt, null);
  assert.equal(frame.waitingBind, null);
  assert.deepEqual(frame.bindings.paid0, []);

  // strictMin skipped -> reaches cancelable choose_entities
  const step2 = advanceContinuation(frame, ctx);
  assert.equal(step2.done, false);
  assert.deepEqual(frame.bindings.strictSkip, []);
  assert.equal(step2.prompt?.kind, "select_entities");
  // Duplicate/foreign refs rejected cleanly without clearing waitingPrompt
  assert.equal(
    resumeContinuation(frame, step2.prompt!.promptId, [
      { entityId: "FOREIGN", generation: 0 },
    ]),
    false,
  );
  assert.ok(frame.waitingPrompt !== null);
  // Cancelable null clears prompt & binds []
  assert.equal(resumeContinuation(frame, step2.prompt!.promptId, null), true);
  assert.equal(frame.waitingPrompt, null);
  assert.deepEqual(frame.bindings.picked, []);

  const step3 = advanceContinuation(frame, ctx);
  assert.equal(step3.done, false);
  assert.equal(step3.prompt?.kind, "choose_option");
  assert.equal(resumeContinuation(frame, step3.prompt!.promptId, "go"), true);
  const done = advanceContinuation(frame, ctx);
  assert.equal(done.done, true);
  assert.equal(done.prompt, null);
  assert.deepEqual(ctx.state.log, ["emit"]);
  assert.equal(frame.bindings.out, "emit");
});

test("ContinuationStack edge cases: bounds clamping, pause idempotency, JSON round-trip, and nested fx.when", () => {
  const r1: EntityRef = { entityId: "E-1", generation: 0 };
  const r2: EntityRef = { entityId: "E-2", generation: 0 };
  const r3: EntityRef = { entityId: "E-3", generation: 0 };
  const sourceRef: EntityRef = { entityId: "SRC", generation: 0 };
  const initialBindings: Record<string, unknown> = { seed: 7 };
  const steps: EffectStep[] = [
    {
      step: "choose_entities",
      bind: "impossibleStrict",
      seatIndex: 0,
      label: { en: "Strict min>max" },
      min: 3,
      max: 2,
      strictMin: true,
      candidateRefs: [r1, r2, r3],
    },
    {
      step: "choose_entities",
      bind: "nanMax",
      seatIndex: 0,
      label: { en: "NaN max" },
      min: 1,
      max: Number.NaN,
      candidateRefs: [r1, r2],
    },
    {
      step: "choose_entities",
      bind: "clamped",
      seatIndex: 0,
      label: { en: "Clamped min>max" },
      min: 3,
      max: 1,
      ordered: true,
      candidateRefs: [r1, r2, r3],
    },
    fx.when(
      "clamped",
      [
        fx.chooseOption("branchOpt", 0, { en: "Branch" }, [
          {
            id: "inner",
            label: { en: "Inner" },
            description: { en: "Run inner" },
          },
        ]),
        fx.when("branchOpt", [fx.op("inner_op", { n: 1 })]),
      ],
      [fx.op("else_op", { n: 2 })],
    ),
    fx.op("outer_op", {}, "outerOut"),
  ];

  const frame = createContinuationFrame({
    frameId: "cont-edge",
    sourceRef,
    controllerSeat: 0,
    cardId: "C-EDGE",
    abilityId: "ab-edge",
    steps,
    initialBindings,
  });
  // Mutating caller inputs must not leak into frame
  sourceRef.generation = 99;
  steps.pop();
  initialBindings.seed = 999;
  assert.equal(frame.sourceRef.generation, 0);
  assert.equal(frame.remaining.length, 5);
  assert.equal(frame.bindings.seed, 7);

  let seq = 0;
  const ctx = {
    state: { ops: [] as string[] },
    executeOp: (s: { ops: string[] }, op: string) => {
      s.ops.push(op);
      return `res:${op}`;
    },
    allocatePromptId: () => `edge-p-${++seq}`,
  };

  // Strict min>max & NaN max skipped; clamped min>max caps min<=max<=1
  const pause1 = advanceContinuation(frame, ctx);
  assert.equal(pause1.done, false);
  assert.deepEqual(frame.bindings.impossibleStrict, []);
  assert.deepEqual(frame.bindings.nanMax, []);
  assert.equal(pause1.prompt?.kind, "select_entities");
  assert.equal(pause1.prompt.min, 1);
  assert.equal(pause1.prompt.max, 1);
  assert.equal(pause1.prompt.ordered, true);

  // Idempotent advance while paused
  const pause1Again = advanceContinuation(frame, ctx);
  assert.deepEqual(pause1Again, pause1);
  assert.equal(seq, 1);

  // JSON round-trip mid-pause and resume
  const restored = JSON.parse(JSON.stringify(frame)) as ContinuationFrame;
  assert.equal(resumeContinuation(restored, "edge-p-1", [r2]), true);
  // Resuming again after prompt cleared fails cleanly
  assert.equal(resumeContinuation(restored, "edge-p-1", [r1]), false);

  const pause2 = advanceContinuation(restored, ctx);
  assert.equal(pause2.done, false);
  assert.equal(pause2.prompt?.kind, "choose_option");
  assert.equal(pause2.prompt.options[0]?.description?.en, "Run inner");
  assert.equal(resumeContinuation(restored, "edge-p-2", "inner"), true);

  const finished = advanceContinuation(restored, ctx);
  assert.equal(finished.done, true);
  assert.equal(finished.prompt, null);
  assert.deepEqual(ctx.state.ops, ["inner_op", "outer_op"]);
  assert.equal("undefined" in restored.bindings, false);
  assert.equal(restored.bindings.outerOut, "res:outer_op");
});

test("ResourceShieldKit edge cases: preferConsumable, cost > 8 validation, and safe interleaved team stacks", () => {
  const mk = (id: string, active: boolean, consumable: boolean) => ({
    ref: { entityId: id, generation: 0 } as EntityRef,
    active,
    consumable,
  });
  const pool = [
    mk("n-rested", false, false),
    mk("c-1", true, true),
    mk("n-1", true, false),
    mk("c-rested", false, true),
    mk("c-2", true, true),
    mk("n-2", true, false),
  ];
  assert.deepEqual(suggestResourcePayment(pool, 3, false), [
    { entityId: "n-1", generation: 0 },
    { entityId: "n-2", generation: 0 },
    { entityId: "c-1", generation: 0 },
  ]);
  assert.deepEqual(suggestResourcePayment(pool, 3, true), [
    { entityId: "c-1", generation: 0 },
    { entityId: "c-2", generation: 0 },
    { entityId: "n-1", generation: 0 },
  ]);
  assert.equal(
    validateResourcePayment(pool, [pool[0]!.ref, pool[2]!.ref], 2),
    false,
  );
  assert.equal(
    validateResourcePayment(pool, null as unknown as EntityRef[], 0),
    false,
  );

  // Cost > 8 exercises Object.create(null) seen-map path safely even with __proto__/constructor ids
  const largePool = [
    "__proto__",
    "constructor",
    "toString",
    ...Array.from({ length: 7 }, (_, i) => `res-${i}`),
  ].map((id) => mk(id, true, false));
  const largeSuggest = suggestResourcePayment(largePool, 10);
  assert.equal(largeSuggest?.length, 10);
  assert.equal(validateResourcePayment(largePool, largeSuggest!, 10), true);
  assert.equal(
    validateResourcePayment(
      largePool,
      [...largeSuggest!.slice(0, 9), largeSuggest![0]!],
      10,
    ),
    false,
  );

  // Uneven decks + surplus preservation
  const dA = ["a1", "a2", "a3"];
  const dB = ["b1"];
  assert.deepEqual(buildInterleavedTeamStack([dA, dB], 2), ["a1", "b1", "a2"]);
  assert.deepEqual(dA, ["a3"]);
  assert.deepEqual(dB, []);

  // Invalid/non-finite cardsPerMember must not hang or mutate decks
  const safeDeck = ["x1", "x2"];
  for (const badCount of [0, -2, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.deepEqual(buildInterleavedTeamStack([safeDeck], badCount), []);
  }
  assert.deepEqual(buildInterleavedTeamStack([], 3), []);
  assert.deepEqual(buildInterleavedTeamStack([[]], 3), []);
  assert.deepEqual(safeDeck, ["x1", "x2"]);
});

test("StackKit edge cases: CCW ring, unknown start/remove seats, and wraparound elimination pass tracking", () => {
  const fourSeats = [
    { seatIndex: 0, playerId: "p0", eliminated: false },
    { seatIndex: 1, playerId: "p1", eliminated: false },
    { seatIndex: 2, playerId: "p2", eliminated: true },
    { seatIndex: 3, playerId: "p3", eliminated: false },
  ];
  const ccw = openPriorityWindow({
    windowId: "ccw",
    seats: fourSeats,
    startSeat: 1,
    direction: "counterclockwise",
    includeStart: false,
  });
  assert.deepEqual(ccw.order, [0, 3, 1]);
  assert.equal(currentPrioritySeat(ccw), 0);

  const missingStart = openPriorityWindow({
    windowId: "missing",
    seats: fourSeats,
    startSeat: 99,
  });
  assert.equal(missingStart.closed, true);
  assert.equal(currentPrioritySeat(missingStart), null);
  assert.deepEqual(removePrioritySeat(missingStart, 0), {
    closed: true,
    nextSeat: null,
  });

  // Wraparound elimination: 0 acts -> 1 passes -> 2 passes -> current=0 (consecutivePasses=2)
  const ring = openPriorityWindow({
    windowId: "wrap",
    seats: [
      { seatIndex: 0, playerId: "p0", eliminated: false },
      { seatIndex: 1, playerId: "p1", eliminated: false },
      { seatIndex: 2, playerId: "p2", eliminated: false },
    ],
    startSeat: 0,
    includeStart: true,
  });
  assert.equal(recordPriorityAction(ring).nextSeat, 1);
  assert.equal(recordPriorityPass(ring).nextSeat, 2);
  assert.equal(recordPriorityPass(ring).nextSeat, 0);
  // Removing unknown seat is a no-op
  assert.deepEqual(removePrioritySeat(ring, 77), {
    closed: false,
    nextSeat: 0,
  });
  assert.equal(ring.consecutivePasses, 2);

  // Removing seat 2 (just passed before current holder 0) decrements consecutivePasses 2 -> 1
  const wrapCopy = structuredClone(ring);
  assert.deepEqual(removePrioritySeat(wrapCopy, 2), {
    closed: false,
    nextSeat: 0,
  });
  assert.equal(wrapCopy.consecutivePasses, 1);
  assert.deepEqual(recordPriorityPass(wrapCopy), {
    closed: true,
    nextSeat: null,
  });

  // Removing current holder 0 when 1 & 2 already passed closes immediately
  assert.deepEqual(removePrioritySeat(ring, 0), {
    closed: true,
    nextSeat: null,
  });
});

test("ContinuousLayer handles layer sorting, idempotent upsert/removal, and non-finite guards", () => {
  const layers: (ContinuousLayerEntry & { label: string })[] = [
    { id: "b", layer: 7, timestamp: 2, order: 1, label: "7-t2" },
    { id: "a", layer: 7, timestamp: 2, order: 1, label: "7-t2-a" },
    { id: "c", layer: 4, timestamp: 10, label: "4-t10" },
    { id: "d", layer: 7, timestamp: 1, order: 2, label: "7-t1" },
  ];
  assert.deepEqual(
    sortContinuousLayers(layers).map((l) => l.id),
    ["c", "d", "a", "b"],
  );
  // Original array was not mutated
  assert.equal(layers[0]!.id, "b");

  const srcA: EntityRef = { entityId: "aura-a", generation: 1 };
  const srcB: EntityRef = { entityId: "aura-b", generation: 1 };
  const tgt: EntityRef = { entityId: "u-1", generation: 1 };
  let mods: StatModifier[] = [];
  const mod1: StatModifier = {
    id: "m1",
    targetRef: tgt,
    stat: "ap",
    delta: 2,
    sourceRef: srcA,
    abilityId: "aura",
    expiry: { kind: "while_source_exists", sourceRef: srcA },
  };
  mods = upsertModifier(mods, mod1);
  // Re-applying same id replaces in place without duplicating
  mods = upsertModifier(mods, { ...mod1, delta: 3 });
  assert.equal(mods.length, 1);
  assert.equal(sumStatModifiers(mods, tgt, "ap"), 3);

  // Non-finite delta is ignored safely
  mods = upsertModifier(mods, {
    ...mod1,
    id: "m-bad",
    delta: Number.NaN,
    sourceRef: srcB,
  });
  assert.equal(sumStatModifiers(mods, tgt, "ap"), 3);

  // NaN endingTurnNumber must not wipe turn-scoped modifiers
  mods = upsertModifier(mods, {
    ...mod1,
    id: "m-turn",
    delta: 1,
    expiry: { kind: "turn", turnNumber: 2 },
  });
  assert.equal(pruneModifiersByTurn(mods, Number.NaN).length, 3);
  assert.equal(pruneModifiersByTurn(mods, 2).length, 2);

  // Idempotent removals by id and sourceRef (generation-aware)
  assert.equal(removeModifierById(mods, "missing").length, 3);
  assert.equal(removeModifierById(mods, "m-bad").length, 2);
  assert.equal(
    removeModifiersBySource(mods, { entityId: "aura-a", generation: 0 }).length,
    3,
  );
  assert.equal(removeModifiersBySource(mods, srcA).length, 1);

  // Duplicate KeywordGrant ids are deduplicated, and contributions merge cleanly
  const grants: KeywordGrant[] = [
    {
      id: "g1",
      targetRef: tgt,
      keyword: "Guard",
      sourceRef: srcA,
      abilityId: "a1",
      expiry: { kind: "permanent" },
    },
    {
      id: "g1",
      targetRef: tgt,
      keyword: "Guard",
      sourceRef: srcA,
      abilityId: "a1",
      expiry: { kind: "permanent" },
    },
    {
      id: "g2",
      targetRef: tgt,
      keyword: "Repair",
      value: 1,
      sourceRef: srcB,
      abilityId: "a2",
      expiry: { kind: "permanent" },
    },
  ];
  assert.deepEqual(collectGrantedKeywords(grants, tgt), [
    { keyword: "Guard" },
    { keyword: "Repair", value: 1 },
  ]);

  const merged = mergeContinuousContributions([
    {
      statDeltas: { ap: 2, hp: Number.POSITIVE_INFINITY },
      keywords: [{ keyword: "Guard" }, { keyword: "Repair", value: 1 }],
      costDelta: -1,
    },
    {
      statDeltas: { ap: 1, hp: 3 },
      keywords: [{ keyword: "Guard" }, { keyword: "Repair", value: 2 }],
      costDelta: Number.NaN,
    },
  ]);
  assert.deepEqual(merged, {
    statDeltas: { ap: 3, hp: 3 },
    keywords: [
      { keyword: "Guard" },
      { keyword: "Repair", value: 1 },
      { keyword: "Repair", value: 2 },
    ],
    costDelta: -1,
  });
});

test("RNG validates seed/domain strings and supports JSON-serializable deterministic state restore", () => {
  for (const bad of [undefined, null, 123, {}]) {
    assert.throws(
      () => shuffleDeterministic([], bad as unknown as string, "d"),
      TypeError,
    );
    assert.throws(
      () => rollDiceDeterministic(6, 0, "seed", bad as unknown as string),
      TypeError,
    );
    assert.throws(
      () => createRngState(bad as unknown as string, "d"),
      TypeError,
    );
  }

  // Empty strings are valid strings and deterministic
  const emptySeedState = createRngState("", "");
  assert.equal(emptySeedState.counter, 0);

  // Mid-stream save/restore via JSON produces identical remaining sequence
  const s0 = createRngState("restore-seed", "match-1");
  const d1 = rollDiceWithRng(6, 3, s0);
  const savedJson = JSON.stringify(d1.state);
  const restored = JSON.parse(savedJson) as ReturnType<typeof createRngState>;
  const shufFromRestored = shuffleWithRng([1, 2, 3, 4, 5, 6], restored);
  const shufFromDirect = shuffleWithRng([1, 2, 3, 4, 5, 6], d1.state);
  assert.deepEqual(shufFromRestored, shufFromDirect);

  const d2 = rollDiceWithRng(12, 4, shufFromRestored.state);
  const combinedFromStart = [
    ...d1.value,
    ...rollDiceWithRng(
      12,
      4,
      shuffleWithRng([1, 2, 3, 4, 5, 6], d1.state).state,
    ).value,
  ];
  assert.deepEqual([...d1.value, ...d2.value], combinedFromStart);

  // Restored counter at MAX_SAFE_INTEGER allows bound=1 fast path and throws on bound>1
  const exhausted = createRngState("s", "d", Number.MAX_SAFE_INTEGER);
  assert.equal(nextRngUint(exhausted, 1).value, 0);
  assert.throws(() => nextRngUint(exhausted, 2), /counter exhausted/);
});

test("TriggerScheduler recovers from stale runningId, unknown activeSeat, and cancelTrigger", () => {
  const q = createTriggerQueue(["burst", "ordinary"]);
  const batch = enqueueTriggerBatch(q, "b1", [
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
      controllerSeat: 2,
      sourceRef: { entityId: "u2", generation: 1 },
      cardId: "C2",
      abilityId: "a2",
    },
  ]);

  // Unknown activeSeat (e.g. removed from seats array) falls back to alive seat instead of cancelling all
  const activeOnly = [
    { seatIndex: 0, playerId: "p0", eliminated: false },
    { seatIndex: 2, playerId: "p2", eliminated: false },
  ];
  const first = settleTriggerQueue(q, activeOnly, 99);
  assert.equal(first?.id, batch[0]!.id);

  // Externally cancelled running trigger does not wedge settleTriggerQueue
  first!.status = "cancelled";
  const second = settleTriggerQueue(q, activeOnly, 99);
  assert.equal(second?.id, batch[1]!.id);

  // cancelTrigger clears running/waiting items and pops empty frames
  assert.equal(cancelTrigger(q, batch[1]!.id), true);
  assert.equal(cancelTrigger(q, batch[1]!.id), false);
  assert.equal(q.frames.length, 0);
  assert.equal(q.items.length, 0);

  // cancelTrigger clears pendingOrder if one of the tied triggers is cancelled
  const tieQ = createTriggerQueue(["ordinary"]);
  const tieBatch = enqueueTriggerBatch(tieQ, "tie", [
    {
      dedupKey: "t1",
      tier: "ordinary",
      controllerSeat: 0,
      sourceRef: { entityId: "u1", generation: 1 },
      cardId: "C1",
      abilityId: "a1",
    },
    {
      dedupKey: "t2",
      tier: "ordinary",
      controllerSeat: 0,
      sourceRef: { entityId: "u2", generation: 1 },
      cardId: "C2",
      abilityId: "a2",
    },
  ]);
  assert.equal(settleTriggerQueue(tieQ, activeOnly, 0), null);
  assert.ok(tieQ.pendingOrder !== null);
  assert.equal(cancelTrigger(tieQ, tieBatch[0]!.id), true);
  assert.equal(tieQ.pendingOrder, null);
  assert.equal(settleTriggerQueue(tieQ, activeOnly, 0)?.id, tieBatch[1]!.id);
});

test("ResourceShieldKit suggestResourcePayment deduplicates duplicate pool refs", () => {
  const r1: EntityRef = { entityId: "r-dup", generation: 0 };
  const r2: EntityRef = { entityId: "r-ok", generation: 0 };
  const pool = [
    { ref: r1, active: true, consumable: false },
    { ref: { ...r1 }, active: true, consumable: false },
    { ref: r2, active: true, consumable: false },
  ];
  assert.equal(suggestResourcePayment(pool, 3), null);
  const pay2 = suggestResourcePayment(pool, 2);
  assert.ok(pay2 !== null);
  assert.equal(validateResourcePayment(pool, pay2, 2), true);
});

test("Pack builder validates i18n, board topology, formats, overrides, and preset diagnostics", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sdk-diag-"));
  try {
    const packDir = path.join(root, "pack");
    const outDir = path.join(packDir, "dist");
    fs.mkdirSync(packDir);
    const write = (file: string, data: unknown) =>
      fs.writeFileSync(path.join(packDir, file), JSON.stringify(data));
    const baseManifest = {
      schema: "tcg-pack-manifest-1",
      packId: "diag-pack",
      packVersion: "1.0.0",
      engineCompat: {
        protocolVersion: createRuntimeSdk().protocolVersion,
        minSdkVersion: "1.0.0",
      },
      name: { en: "Diagnostic Pack", ja: "診断パック", zh: "诊断包" },
      locales: ["en", "ja", "zh"],
      defaultLocale: "en",
      formats: [
        {
          formatId: "std",
          name: { en: "Standard" },
          seatCount: 2,
          minSeats: 2,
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
        },
      ],
      presets: [
        {
          id: "p1",
          name: { en: "Starter" },
          colors: ["red"],
          formatIds: ["std"],
          deck: { sections: { main: ["TST-01"] } },
        },
      ],
      boardFile: "board.json",
      cardFiles: ["cards.json"],
      rulesEntry: "rules.ts",
    };
    const baseBoard = {
      layoutMode: "1v1",
      cardZones: [
        {
          zoneId: "hand",
          label: { en: "Hand", ja: "手札", zh: "手牌" },
          owner: "seat",
          visibility: "owner_only",
          kind: "fan",
          anchor: "hand",
        },
      ],
    };
    const baseCard = {
      cardId: "TST-01",
      setId: "TST",
      cardType: "unit",
      name: { en: "Test Unit", ja: "テスト", zh: "测试" },
      colors: ["red"],
      cost: 1,
      stats: { ap: 2, hp: 2 },
    };
    fs.writeFileSync(
      path.join(packDir, "rules.ts"),
      `export default { packId:"diag-pack", validateDeck(){}, createInitialState(){}, dispatch(){}, projectForSeat(){}, queryLegalActions(){}, extractClockFacts(){} };`,
    );
    const reset = () => {
      write("manifest.json", baseManifest);
      write("board.json", baseBoard);
      write("cards.json", [baseCard]);
    };
    const buildWithManifest = (overrides: Record<string, unknown>) => {
      reset();
      write("manifest.json", { ...baseManifest, ...overrides });
      return buildGamePack({ packDir, outDir });
    };

    reset();
    assert.equal(
      (await buildGamePack({ packDir, outDir })).packId,
      "diag-pack",
    );

    // Manifest i18n & locale checks
    await assert.rejects(
      buildWithManifest({ name: { en: "" } }),
      /manifest\.name\.en/,
    );
    await assert.rejects(
      buildWithManifest({ locales: ["fr"] }),
      /Invalid locale/,
    );
    await assert.rejects(
      buildWithManifest({ locales: ["en"], defaultLocale: "ja" }),
      /must be included in manifest\.locales/,
    );
    await assert.rejects(
      buildWithManifest({ assetNamespace: "../bad" }),
      /Invalid assetNamespace/,
    );

    // Format schema checks
    await assert.rejects(
      buildWithManifest({ formats: [["bad"]] }),
      /Invalid format entry at index 0/,
    );
    await assert.rejects(
      buildWithManifest({
        formats: [{ ...baseManifest.formats[0], seatCount: 2, minSeats: 3 }],
      }),
      /Invalid minSeats/,
    );
    await assert.rejects(
      buildWithManifest({
        formats: [{ ...baseManifest.formats[0], turnSchedule: "bad_schedule" }],
      }),
      /Invalid turnSchedule/,
    );
    await assert.rejects(
      buildWithManifest({
        formats: [
          {
            ...baseManifest.formats[0],
            seatCount: 2,
            teams: [{ teamId: "a", seats: [0], leaderSeat: 1 }],
          },
        ],
      }),
      /Invalid leaderSeat/,
    );
    await assert.rejects(
      buildWithManifest({
        formats: [
          {
            ...baseManifest.formats[0],
            overrides: { "TST-01": { cost: -2 } },
          },
        ],
      }),
      /Invalid override cost/,
    );
    await assert.rejects(
      buildWithManifest({
        presets: [{ ...baseManifest.presets[0], formatIds: "std" }],
      }),
      /Invalid formatIds/,
    );

    // Board topology checks
    reset();
    write("board.json", { ...baseBoard, layoutMode: "pyramid" });
    await assert.rejects(
      buildGamePack({ packDir, outDir }),
      /Invalid board\.layoutMode/,
    );
    write("board.json", {
      ...baseBoard,
      cardZones: [{ ...baseBoard.cardZones[0], visibility: "secret" }],
    });
    await assert.rejects(
      buildGamePack({ packDir, outDir }),
      /Invalid visibility/,
    );
    write("board.json", {
      ...baseBoard,
      tracks: [
        { trackId: "vp", label: { en: "VP" }, min: 10, max: 1, looping: false },
      ],
    });
    await assert.rejects(
      buildGamePack({ packDir, outDir }),
      /Invalid min\/max bounds/,
    );

    // Card metadata & i18n checks
    reset();
    write("cards.json", [{ ...baseCard, name: { en: "Ok", ja: 42 } }]);
    await assert.rejects(buildGamePack({ packDir, outDir }), /name\.ja/);
    write("cards.json", [{ ...baseCard, stats: { ap: Number.NaN } }]);
    await assert.rejects(
      buildGamePack({ packDir, outDir }),
      /Invalid stat 'ap'/,
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("Wave 7: ContinuousLayer batch upsert/prune and indexed queries match linear scans", () => {
  const u1: EntityRef = { entityId: "u-1", generation: 1 };
  const u2: EntityRef = { entityId: "u-2", generation: 1 };
  const src1: EntityRef = { entityId: "s-1", generation: 0 };
  const src2: EntityRef = { entityId: "s-2", generation: 0 };

  const base: StatModifier[] = [
    {
      id: "m1",
      targetRef: u1,
      stat: "ap",
      delta: 2,
      sourceRef: src1,
      abilityId: "a",
      expiry: { kind: "turn", turnNumber: 1 },
    },
    {
      id: "m2",
      targetRef: u2,
      stat: "hp",
      delta: 3,
      sourceRef: src2,
      abilityId: "b",
      expiry: { kind: "combat", combatId: "c-1" },
    },
  ];
  const updated = upsertModifiersBatch<StatModifier>(base, [
    { ...base[0]!, delta: 5 },
    { ...base[0]!, delta: 7 }, // duplicate id in updates -> last wins
    {
      id: "m3",
      targetRef: u1,
      stat: "ap",
      delta: 4,
      sourceRef: src2,
      abilityId: "c",
      expiry: { kind: "while_source_exists", sourceRef: src2 },
    },
  ]);
  assert.equal(updated.length, 3);
  assert.equal(updated[0]!.delta, 7);

  const grants: KeywordGrant[] = [
    {
      id: "g1",
      targetRef: u1,
      keyword: "Guard",
      sourceRef: src1,
      abilityId: "a",
      expiry: { kind: "permanent" },
    },
    {
      id: "g1",
      targetRef: u1,
      keyword: "Guard",
      sourceRef: src1,
      abilityId: "a",
      expiry: { kind: "permanent" },
    },
    {
      id: "g2",
      targetRef: u1,
      keyword: "Repair",
      value: 1,
      sourceRef: src2,
      abilityId: "b",
      expiry: { kind: "permanent" },
    },
  ];

  const idx = buildContinuousIndex(updated, grants);
  assert.equal(
    getIndexedStatModifier(idx, u1, "ap"),
    sumStatModifiers(updated, u1, "ap"),
  );
  assert.equal(
    getIndexedStatModifier(idx, u2, "hp"),
    sumStatModifiers(updated, u2, "hp"),
  );
  assert.equal(getIndexedStatModifier(idx, u2, "ap"), 0);
  assert.deepEqual(
    getIndexedGrantedKeywords(idx, u1),
    collectGrantedKeywords(grants, u1),
  );
  assert.deepEqual(getIndexedGrantedKeywords(idx, u2), []);

  // Combined batch prune clears turn<=1, combat="c-1", and while_source_exists(src2)
  const pruned = pruneModifiersBatch(updated, {
    endingTurnNumber: 1,
    endingCombatId: "c-1",
    removedRefs: [src2],
  });
  assert.equal(pruned.length, 0);
});

test("Wave 7: checkEngineCompat enforces maxSdkVersion bounds", () => {
  const proto = createRuntimeSdk().protocolVersion;
  assert.equal(
    checkEngineCompat(
      {
        protocolVersion: proto,
        minSdkVersion: "1.0.0",
        maxSdkVersion: "1.5.0",
      },
      proto,
      "1.2.0",
    ).ok,
    true,
  );
  const tooNew = checkEngineCompat(
    { protocolVersion: proto, minSdkVersion: "1.0.0", maxSdkVersion: "1.2.0" },
    proto,
    "1.3.0",
  );
  assert.equal(tooNew.ok, false);
  assert.match(tooNew.errors[0]!, /SDK version too new/);

  const inverted = checkEngineCompat(
    { protocolVersion: proto, minSdkVersion: "1.2.0", maxSdkVersion: "1.0.0" },
    proto,
    "1.2.0",
  );
  assert.equal(inverted.ok, false);
  assert.match(inverted.errors[0]!, /Invalid SDK bounds/);

  const badMax = checkEngineCompat(
    { protocolVersion: proto, minSdkVersion: "1.0.0", maxSdkVersion: "v2" },
    proto,
    "1.0.0",
  );
  assert.equal(badMax.ok, false);
  assert.match(badMax.errors[0]!, /Invalid maxSdkVersion/);
});

test("Wave 7: Pack builder guards symlinked ancestor outDir, requires formatId/preset.id, emits compact client-pack, and builds synthetic stress pack", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sdk-wave7-"));
  try {
    const packDir = path.join(root, "pack");
    const outDir = path.join(root, "dist");
    generateSyntheticStressPack({
      packDir,
      packId: "stress-mini",
      cardCount: 120,
      shardCount: 4,
      overrideCount: 10,
      banlistCount: 5,
    });
    const built = await buildGamePack({ packDir, outDir });
    assert.equal(built.cardCount, 120);
    const clientPackRaw = fs.readFileSync(
      path.join(outDir, "client-pack.json"),
      "utf8",
    );
    // Compact single-line JSON (only trailing newline)
    assert.equal(clientPackRaw.trimEnd().indexOf("\n"), -1);
    const parsedClient = JSON.parse(clientPackRaw) as {
      manifest: { packId: string };
      catalog: { cards: Record<string, unknown> };
    };
    assert.equal(parsedClient.manifest.packId, "stress-mini");
    assert.equal(Object.keys(parsedClient.catalog.cards).length, 120);

    // Symlinked outDir equal to packDir or containing packDir must be rejected
    const linkToPack = path.join(root, "link-to-pack");
    const linkToRoot = path.join(root, "link-to-root");
    fs.symlinkSync(packDir, linkToPack);
    fs.symlinkSync(root, linkToRoot);
    await assert.rejects(
      buildGamePack({ packDir, outDir: linkToPack }),
      /Unsafe outDir/,
    );
    await assert.rejects(
      buildGamePack({ packDir, outDir: linkToRoot }),
      /Unsafe outDir/,
    );
    assert.equal(fs.existsSync(path.join(packDir, "manifest.json")), true);

    // Dangling symlink outDir must be rejected
    const dangling = path.join(root, "dangling-out");
    fs.symlinkSync(path.join(root, "does-not-exist"), dangling);
    await assert.rejects(
      buildGamePack({ packDir, outDir: dangling }),
      /Unsafe outDir/,
    );

    // Missing/empty formatId and preset.id are rejected
    const manifestPath = path.join(packDir, "manifest.json");
    const baseManifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as {
      formats: Record<string, unknown>[];
      presets: Record<string, unknown>[];
    };
    const badFmt = structuredClone(baseManifest);
    badFmt.formats[0]!.formatId = "  ";
    fs.writeFileSync(manifestPath, JSON.stringify(badFmt));
    await assert.rejects(
      buildGamePack({ packDir, outDir }),
      /Invalid or missing formatId/,
    );

    const badPreset = structuredClone(baseManifest);
    badPreset.presets[0]!.id = "";
    fs.writeFileSync(manifestPath, JSON.stringify(badPreset));
    await assert.rejects(
      buildGamePack({ packDir, outDir }),
      /Invalid or missing preset id/,
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("Wave 7: ContinuationStack and ResourceShieldKit large-pool Map paths validate strictly", () => {
  const pool50 = Array.from({ length: 50 }, (_, i) => ({
    entityId: `e-${i}`,
    generation: 1,
  }));
  const resources50 = pool50.map((ref, i) => ({
    ref,
    active: i !== 49,
    consumable: i % 5 === 0,
  }));
  const pick20 = suggestResourcePayment(resources50, 20)!;
  assert.equal(pick20.length, 20);
  assert.equal(validateResourcePayment(resources50, pick20, 20), true);
  // Rejects inactive ref or duplicate ref in >8 pool
  assert.equal(
    validateResourcePayment(
      resources50,
      [...pick20.slice(0, 19), pool50[49]!],
      20,
    ),
    false,
  );
  assert.equal(
    validateResourcePayment(
      resources50,
      [...pick20.slice(0, 19), pick20[0]!],
      20,
    ),
    false,
  );

  const frame = createContinuationFrame({
    frameId: "f-large",
    sourceRef: pool50[0]!,
    controllerSeat: 0,
    cardId: "C",
    abilityId: "ab",
    steps: [fx.chooseEntities("picks", 0, { en: "Pick 20" }, pool50, 20, 20)],
  });
  const adv = advanceContinuation(frame, {
    state: {},
    executeOp: () => null,
    allocatePromptId: () => "p-large",
  });
  assert.equal(adv.prompt?.promptId, "p-large");
  assert.equal(
    resumeContinuation(frame, "p-large", [
      ...pick20.slice(0, 19),
      { entityId: "outside", generation: 1 },
    ]),
    false,
  );
  assert.equal(resumeContinuation(frame, "p-large", pick20), true);
  assert.deepEqual(frame.bindings.picks, pick20);
});

test("Wave 8: ES5 stdlib AST guard rejects unguarded ES6+ globals/methods and allows guarded or shadowed ES5 code", async () => {
  const parseAndValidate = parseAndValidateEs5Snippet;

  // Unguarded ES6+ globals
  for (const snippet of [
    "var s = new Set();",
    "var m = new Map();",
    "var w = new WeakMap();",
    "var p = Promise.resolve(1);",
    "var sym = Symbol('x');",
    "var px = new Proxy({}, {});",
    "var rf = Reflect.ownKeys({});",
    "var bi = BigInt(1);",
    "var gt = globalThis;",
    "var u8 = new Uint8Array(4);",
    "var sc = structuredClone({});",
    "var x = !Set;",
    "var y = Set || [];",
    "var z = typeof Set === 'function' ? [] : new Set();",
    "var r = typeof Set !== 'function' ? new Set() : [];",
  ]) {
    assert.throws(
      () => parseAndValidate(snippet),
      /incompatible with Nakama Goja ES5/,
      `Expected rejection for: ${snippet}`,
    );
  }

  // Unguarded ES6+ static methods & computed/aliased forms
  for (const snippet of [
    "var a = Object.assign({}, {});",
    "var b = Object['assign']({}, {});",
    "var c = Object.assign; c({}, {});",
    "var d = Object.entries({});",
    "var e = Object.values({});",
    "var f = Object.hasOwn({}, 'a');",
    "var g = Array.from({ length: 2 });",
    "var h = Number.isInteger(1);",
    "var i = Number.isFinite(1);",
    "var j = Math.trunc(1.5);",
    "var k = String.fromCodePoint(65);",
    "var l = Array.prototype.at.call([1], 0);",
  ]) {
    assert.throws(
      () => parseAndValidate(snippet),
      /incompatible with Nakama Goja ES5/,
      `Expected rejection for: ${snippet}`,
    );
  }

  // Unguarded ES6+ prototype/instance methods
  for (const snippet of [
    "var a = [1, 2].includes(1);",
    "var b = [[1]].flat();",
    "var c = [1].flatMap(function(x) { return [x]; });",
    "var d = 'a'.padStart(3, '0');",
    "var e = 'aba'.replaceAll('a', 'b');",
    "var f = [1, 2].toReversed();",
    "var g = [1, 2].findLast(function(x) { return x > 0; });",
  ]) {
    assert.throws(
      () => parseAndValidate(snippet),
      /incompatible with Nakama Goja ES5/,
      `Expected rejection for: ${snippet}`,
    );
  }

  // Reassigned guard variable must NOT remain trusted
  assert.throws(
    () =>
      parseAndValidate(
        "var okSet = typeof Set === 'function'; okSet = true; if (okSet) new Set();",
      ),
    /incompatible with Nakama Goja ES5/,
  );

  // Guarded, shadowed, and standard ES5 patterns are allowed
  for (const snippet of [
    "var a = typeof Set === 'function' ? new Set() : null;",
    "var b = typeof Map === 'function' && new Map();",
    "function f1() { if (typeof WeakMap !== 'function') return null; return new WeakMap(); }",
    "function f2() { var canSet = typeof Set === 'function'; if (canSet) return new Set(); return []; }",
    "function f3(arr) { return typeof arr.includes === 'function' && arr.includes(1); }",
    "var assignFallback = Object.assign || function(t) { return t; };",
    "var symIter = typeof Symbol === 'function' && Symbol.iterator;",
    "function shadowed(Set, Math) { return [new Set(), Math.trunc(1.2)]; }",
    "function localVar() { var Map = function() {}; return new Map(); }",
    "var obj = { Set: 1, assign: 2 }; obj.Set; obj.assign;",
    "var hex = { at: function(q, r) { return q + r; } }; hex.at(1, 2);",
    "var es5 = Object.keys(Object.create(null)).concat([1, 2].slice(0)).indexOf('a');",
  ]) {
    assert.doesNotThrow(
      () => parseAndValidate(snippet),
      `Expected allow for: ${snippet}`,
    );
  }

  // End-to-end buildGamePack checks
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sdk-es5-guard-"));
  try {
    const packDir = path.join(root, "pack");
    const outDir = path.join(root, "dist");
    generateSyntheticStressPack({
      packDir,
      packId: "es5-guard-pack",
      cardCount: 4,
      shardCount: 1,
      overrideCount: 0,
      banlistCount: 0,
      writeRules: false,
    });
    const baseExport = `
      packId: "es5-guard-pack",
      validateDeck() { return { ok: true, value: true }; },
      createInitialState() { return { ok: true, value: {} }; },
      projectForSeat() { return {}; },
      queryLegalActions() { return { seatIndex: 0, revision: 0, actions: [], prompt: null, canConcede: false }; },
      extractClockFacts() { return { terminal: false, turnNumber: 1, turnOwnerSeats: [0], decisionSeats: [], turnClockRunning: true, decisionClockRunning: false }; }
    `;

    // Unguarded Map in rules.ts fails buildGamePack
    fs.writeFileSync(
      path.join(packDir, "rules.ts"),
      `export default { ${baseExport}, dispatch(s: unknown) { const m = new Map(); return { ok: true, value: { state: s, events: [m.size], gameOver: null } }; } };`,
    );
    await assert.rejects(
      buildGamePack({ packDir, outDir }),
      /unguarded ES6\+ global 'Map'/,
    );

    // Unguarded Math.trunc in rules.ts fails buildGamePack
    fs.writeFileSync(
      path.join(packDir, "rules.ts"),
      `export default { ${baseExport}, dispatch(s: unknown) { return { ok: true, value: { state: s, events: [Math.trunc(1.8)], gameOver: null } }; } };`,
    );
    await assert.rejects(
      buildGamePack({ packDir, outDir }),
      /unguarded ES6\+ API 'Math\.trunc'/,
    );

    // Unguarded Array.prototype.includes fails buildGamePack
    fs.writeFileSync(
      path.join(packDir, "rules.ts"),
      `export default { ${baseExport}, dispatch(s: unknown) { return { ok: true, value: { state: s, events: [[1, 2].includes(1)], gameOver: null } }; } };`,
    );
    await assert.rejects(
      buildGamePack({ packDir, outDir }),
      /unguarded ES6\+ method '\.includes\(\)'/,
    );

    // Guarded Set + Object spread compiles cleanly and runs without ES6 globals
    fs.writeFileSync(
      path.join(packDir, "rules.ts"),
      `export default { ${baseExport}, dispatch(s: Record<string, unknown>) { const hasSet = typeof Set === "function"; const count = hasSet ? new Set([1, 2]).size : 2; return { ok: true, value: { state: { ...s, count }, events: [], gameOver: null } }; } };`,
    );
    const built = await buildGamePack({ packDir, outDir });
    assert.equal(built.packId, "es5-guard-pack");
    const compiled = fs.readFileSync(path.join(outDir, "rules.es5.js"), "utf8");
    const mod = {
      exports: {} as {
        default?: {
          dispatch: (s: Record<string, unknown>) => {
            ok: boolean;
            value: { state: { count: number } };
          };
        };
      },
    };
    vm.runInNewContext(
      "Set=undefined;Map=undefined;WeakMap=undefined;Promise=undefined;Object.assign=undefined;\n" +
        compiled,
      { module: mod, exports: mod.exports, sdk: createRuntimeSdk() },
    );
    const res = mod.exports.default!.dispatch({ a: 1 });
    assert.equal(res.ok, true);
    assert.equal(res.value.state.count, 2);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("Wave 9: ES5 stdlib AST guard handles host aliases, dynamic computed lookups, and tricky guard forms", () => {
  const parseAndValidate = parseAndValidateEs5Snippet;

  for (const snippet of [
    "var w = window;",
    "var sf = self;",
    "var gl = global;",
    "var ws = window.Set;",
    "var gts = globalThis['Set'];",
    "if (typeof window !== 'undefined') window.Set;",
    "var m = (typeof globalThis !== 'undefined' ? globalThis : {}).Map;",
    "if (typeof window !== 'undefined') window.Object.assign({}, {});",
    "var s0 = (0, Set);",
    "var inc = [1, 2]['includes'](1);",
    "var protoAt = Array['prototype']['at'];",
    "var k = 'assign'; var x = Object[k]({}, {});",
    "var fn = 'trunc'; var n = Math[fn](1.5);",
    "var af = 'from'; var ar = Array[af]([]);",
    "var nf = 'isInteger'; var nb = Number[nf](1);",
    "var k2 = 'Set'; var wdyn = window[k2];",
    "var pk = 'at'; var pdyn = Array.prototype[pk];",
    "var ok = typeof Set === 'function'; function inner(ok) { if (ok) return new Set(); return null; }",
    "var ok2 = typeof Set === 'function'; try { throw 1; } catch (ok2) { if (ok2) new Set(); }",
  ]) {
    assert.throws(
      () => parseAndValidate(snippet),
      /incompatible with Nakama Goja ES5/,
      `Expected AST rejection for: ${snippet}`,
    );
  }

  for (const snippet of [
    "function safeWin() { if (typeof window !== 'undefined' && typeof window.Set === 'function') return new window.Set(); return []; }",
    "function safeGlobal() { var hasSet = typeof Set === 'function'; function helper() { if (hasSet) return new Set(); return []; } return helper(); }",
    "function localWin(window, self, global) { var k = 'Set'; return [window.Set, self[k], global.Promise]; }",
    "var dynPred = typeof Math['unknown'] === 'function';",
    "var es5Fn = new Function('a', 'return a + 1'); var es5Eval = eval('1 + 1');",
  ]) {
    assert.doesNotThrow(
      () => parseAndValidate(snippet),
      `Expected AST allow for: ${snippet}`,
    );
  }
});

test("Wave 9: RNG ASCII fast path, ResourceShieldKit cost<=2 & NUL delimiter, StackKit clamp, Continuous & Continuation edges", () => {
  // RNG ASCII vs escaped JSON preimage determinism
  for (const [seed, domain] of [
    ['seed"with\\quotes\nand\tctrl', "dom\\1"],
    ["plain-ascii-seed", "combat:roll"],
    ["ユニコード", "領域"],
  ] as const) {
    const a = nextBoundedUint(seed, domain, 17, 3);
    const b = nextBoundedUint(seed, domain, 17, 3);
    assert.deepEqual(a, b);
    assert.deepEqual(
      shuffleWithRng([1, 2, 3, 4, 5], createRngState(seed, domain, 0)),
      shuffleWithRng([1, 2, 3, 4, 5], createRngState(seed, domain, 0)),
    );
  }

  // ResourceShieldKit cost <= 2 on >8 resources + entityId containing '@' vs NUL
  const bigPool = Array.from({ length: 12 }, (_, idx) => ({
    ref: {
      entityId: idx === 0 ? "card@1" : `r-${idx}`,
      generation: idx === 0 ? 0 : 1,
    },
    active: idx !== 1,
    consumable: idx >= 10,
  }));
  // Add duplicate entityId with '@' to verify dedup without collision
  bigPool.push({
    ref: { entityId: "card@1", generation: 0 },
    active: true,
    consumable: false,
  });
  assert.deepEqual(suggestResourcePayment(bigPool, 1, false), [
    { entityId: "card@1", generation: 0 },
  ]);
  assert.deepEqual(suggestResourcePayment(bigPool, 1, true), [
    { entityId: "r-10", generation: 1 },
  ]);
  assert.equal(
    validateResourcePayment(
      bigPool,
      [{ entityId: "card@1", generation: 0 }],
      1,
    ),
    true,
  );
  assert.equal(
    validateResourcePayment(
      bigPool,
      [
        { entityId: "card@1", generation: 0 },
        { entityId: "r-2", generation: 1 },
      ],
      2,
    ),
    true,
  );
  assert.equal(
    validateResourcePayment(
      bigPool,
      [
        { entityId: "card@1", generation: 0 },
        { entityId: "card@1", generation: 0 },
      ],
      2,
    ),
    false,
  );

  // StackKit negative / NaN consecutivePasses clamp
  const seats = [
    { seatIndex: 0, playerId: "p0", eliminated: false },
    { seatIndex: 1, playerId: "p1", eliminated: false },
    { seatIndex: 2, playerId: "p2", eliminated: false },
  ];
  const win = openPriorityWindow({
    windowId: "w-clamp",
    seats,
    startSeat: 0,
    includeStart: true,
  });
  win.consecutivePasses = -5;
  assert.deepEqual(recordPriorityPass(win), { closed: false, nextSeat: 1 });
  assert.equal(win.consecutivePasses, 1);
  win.consecutivePasses = Number.NaN;
  assert.deepEqual(removePrioritySeat(win, 2), { closed: false, nextSeat: 1 });
  assert.equal(win.consecutivePasses, 0);

  // Continuous empty and single-contribution fast paths preserve sanitization & __proto__ safety
  assert.deepEqual(mergeContinuousContributions([]), {
    statDeltas: {},
    keywords: [],
    costDelta: 0,
  });
  const protoDeltas: Record<string, number> = {};
  Object.defineProperty(protoDeltas, "__proto__", {
    value: 3,
    enumerable: true,
    writable: true,
    configurable: true,
  });
  protoDeltas.ap = 2;
  protoDeltas.bad = Number.NaN;
  const singleMerged = mergeContinuousContributions([
    {
      statDeltas: protoDeltas,
      keywords: [
        { keyword: "Guard", value: Number.POSITIVE_INFINITY },
        { keyword: "Guard" },
        { keyword: "Pierce", value: 1 },
      ],
      costDelta: Number.NaN,
    },
  ]);
  assert.equal(singleMerged.statDeltas.ap, 2);
  assert.equal(
    Object.prototype.hasOwnProperty.call(singleMerged.statDeltas, "__proto__"),
    true,
  );
  assert.equal(
    Object.prototype.hasOwnProperty.call(singleMerged.statDeltas, "bad"),
    false,
  );
  assert.deepEqual(singleMerged.keywords, [
    { keyword: "Guard" },
    { keyword: "Pierce", value: 1 },
  ]);
  assert.equal(singleMerged.costDelta, 0);

  // Continuation cursor flush across skipped choose_entities, empty if_truthy, executeOp, and completion
  let promptCounter = 0;
  const frame = createContinuationFrame({
    frameId: "f-cursor",
    sourceRef: { entityId: "src", generation: 1 },
    controllerSeat: 0,
    cardId: "C1",
    abilityId: "ab1",
    initialBindings: { ok: false },
    steps: [
      fx.chooseEntities("emptyPick", 0, { en: "None" }, []),
      fx.when("ok", [fx.op("shouldSkip")], []),
      fx.op("ping", { n: 1 }, "pingRes"),
      fx.chooseEntities("target", 0, { en: "Pick" }, [
        { entityId: "u1", generation: 1 },
      ]),
      fx.op("after", {}, "done"),
    ],
  });
  const ops: string[] = [];
  const ctx = {
    state: { count: 0 },
    allocatePromptId: () => `p-${++promptCounter}`,
    executeOp: (
      state: { count: number },
      op: string,
      _p: Record<string, unknown>,
      f: ContinuationFrame,
    ) => {
      ops.push(`${op}:${f.remaining.length}`);
      state.count++;
      return op;
    },
  };
  const paused = advanceContinuation(frame, ctx);
  assert.equal(paused.done, false);
  assert.equal(paused.prompt?.promptId, "p-1");
  assert.deepEqual(ops, ["ping:2"]);
  assert.equal(frame.remaining.length, 1);
  assert.equal(
    resumeContinuation(frame, "p-1", [{ entityId: "u1", generation: 1 }]),
    true,
  );
  const done = advanceContinuation(frame, ctx);
  assert.equal(done.done, true);
  assert.equal(frame.remaining.length, 0);
  assert.deepEqual(ops, ["ping:2", "after:0"]);
});

test("Wave 10: RegExp flags AST guard, 0o755/0o644 pack outputs, consumeResourcePayment, fx.seq, and scheduler pendingOrder equality", async () => {
  const parseAndValidate = parseAndValidateEs5Snippet;

  for (const snippet of [
    "var r1 = new RegExp('a', 'u');",
    "var r2 = RegExp('a', 'y');",
    "var r3 = new RegExp('a', 'gs');",
    "if (typeof window !== 'undefined') new window.RegExp('a', 'd');",
  ]) {
    assert.throws(
      () => parseAndValidate(snippet),
      /non-ES5 RegExp flags/,
      `Expected RegExp flag rejection for: ${snippet}`,
    );
  }
  for (const snippet of [
    "var r1 = new RegExp('a', 'gim');",
    "var r2 = RegExp('a', 'i');",
    "function shadowed(RegExp) { return new RegExp('a', 'u'); }",
  ]) {
    assert.doesNotThrow(
      () => parseAndValidate(snippet),
      `Expected RegExp allow for: ${snippet}`,
    );
  }

  // SemVer zero-prefixed prerelease check remains rejected cleanly
  assert.equal(isValidSemver("1.0.0-alpha.01"), false);
  assert.equal(isValidSemver("1.0.0-alpha.1"), true);

  // buildGamePack normalizes outDir (0o755) + 5 files (0o644) and preserves outDir inode on rebuild
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sdk-w10-perms-"));
  try {
    const packDir = path.join(root, "pack");
    const outDir = path.join(root, "dist");
    generateSyntheticStressPack({
      packDir,
      packId: "w10-perm-pack",
      cardCount: 2,
      shardCount: 1,
      overrideCount: 0,
      banlistCount: 0,
      writeRules: true,
    });
    await buildGamePack({ packDir, outDir });
    const firstInode = fs.statSync(outDir).ino;
    await buildGamePack({ packDir, outDir });
    const secondStat = fs.statSync(outDir);
    assert.equal(secondStat.ino, firstInode);
    assert.equal(secondStat.mode & 0o777, 0o755);
    for (const fileName of [
      "manifest.json",
      "board.json",
      "catalog.json",
      "rules.es5.js",
      "client-pack.json",
    ]) {
      assert.equal(
        fs.statSync(path.join(outDir, fileName)).mode & 0o777,
        0o644,
        `Expected 0o644 on ${fileName}`,
      );
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }

  // consumeResourcePayment validates atomically and mutates normal vs consumable units
  const resPool = [
    { ref: { entityId: "m1", generation: 1 }, active: true, consumable: false },
    { ref: { entityId: "ex1", generation: 1 }, active: true, consumable: true },
    { ref: { entityId: "m2", generation: 1 }, active: true, consumable: false },
  ];
  assert.equal(
    consumeResourcePayment(
      resPool,
      [{ entityId: "missing", generation: 1 }],
      1,
    ),
    false,
  );
  assert.equal(resPool.length, 3);
  assert.equal(resPool[0]!.active, true);
  assert.equal(
    consumeResourcePayment(
      resPool,
      [
        { entityId: "m1", generation: 1 },
        { entityId: "ex1", generation: 1 },
      ],
      2,
    ),
    true,
  );
  assert.equal(resPool.length, 2);
  assert.equal(resPool[0]!.active, false);
  assert.equal(resPool[1]!.ref.entityId, "m2");
  assert.equal(consumeResourcePayment(resPool, [], 0), true);

  // fx.seq composes flat & nested steps skipping falsy entries cleanly
  const seqSteps = fx.seq(fx.op("a", {}, "ba"), false, null, [
    fx.op("b", {}, "bb"),
    fx.op("c", {}, "bc"),
  ]);
  assert.equal(seqSteps.length, 3);
  const fSeq = createContinuationFrame({
    frameId: "f-seq",
    sourceRef: { entityId: "s", generation: 1 },
    controllerSeat: 0,
    cardId: "C1",
    abilityId: "ab",
    steps: seqSteps,
  });
  const ran: string[] = [];
  const seqRes = advanceContinuation(fSeq, {
    state: {},
    allocatePromptId: () => "p0",
    executeOp: (_st, op) => {
      ran.push(op);
      return op;
    },
  });
  assert.equal(seqRes.done, true);
  assert.deepEqual(ran, ["a", "b", "c"]);

  // TriggerScheduler settleTriggerQueue preserves identical pendingOrder and regenerates after cancel
  const q = createTriggerQueue();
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
  ]);
  const ring = [
    { seatIndex: 0, playerId: "p0", eliminated: false },
    { seatIndex: 1, playerId: "p1", eliminated: false },
  ];
  assert.equal(settleTriggerQueue(q, ring, 0), null);
  const firstPromptId = q.pendingOrder?.promptId;
  assert.ok(firstPromptId);
  assert.equal(settleTriggerQueue(q, ring, 0), null);
  assert.equal(q.pendingOrder?.promptId, firstPromptId);
  assert.equal(cancelTrigger(q, q.items[0]!.id), true);
  const nextRunning = settleTriggerQueue(q, ring, 0);
  assert.equal(nextRunning?.id, q.items[1]!.id);
});

test("Wave 11: pure-Node es5-ast-guard import, multi-frame ContinuationStack, cancel/timeout helpers, and remainingPriorityPasses", () => {
  // 1) Pure Node bare ESM import (no tsx) matches pack-builder re-export & respects custom labels
  assert.equal(validateEs5FromGuard, validateEs5RuntimeStdlib);
  assert.deepEqual(ES5_PARSE_OPTIONS, {
    ecmaVersion: 5,
    sourceType: "script",
    locations: true,
  });
  assert.throws(
    () =>
      parseAndValidateEs5("var x = new Set();", acorn.parse, {
        label: "Custom bundle",
      }),
    /Custom bundle uses unguarded ES6\+ global 'Set'/,
  );
  const nodeRes = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import { parseAndValidateEs5 } from "@tcg/sdk/es5-ast-guard";
       import * as acorn from "acorn";
       parseAndValidateEs5("var a = 1;", acorn.parse);
       try { parseAndValidateEs5("var s = new Map();", acorn.parse, { label: "BareNode" }); process.exit(2); }
       catch (e) { if (!/BareNode/.test(e.message)) process.exit(3); }`,
    ],
    { encoding: "utf8" },
  );
  assert.equal(nodeRes.status, 0, nodeRes.stderr);

  // 2) Multi-frame LIFO ContinuationStack with child push, JSON round-trip, and combined step cap
  let nextPid = 1;
  const log: string[] = [];
  const stack = createContinuationStack();
  pushContinuationFrame(stack, {
    frameId: "parent",
    sourceRef: { entityId: "u1", generation: 1 },
    controllerSeat: 0,
    cardId: "C1",
    abilityId: "parent-ab",
    steps: [
      fx.op("parent_before"),
      fx.op("spawn_child"),
      fx.op("parent_after"),
    ],
  });
  const ctx = {
    state: { log },
    allocatePromptId: () => `p-${nextPid++}`,
    executeOp: (st: { log: string[] }, op: string) => {
      st.log.push(op);
      if (op === "spawn_child") {
        pushContinuationFrame(stack, {
          frameId: "child",
          sourceRef: { entityId: "u2", generation: 1 },
          controllerSeat: 1,
          cardId: "C2",
          abilityId: "child-ab",
          steps: [
            fx.chooseOption(
              "mode",
              1,
              { en: "Choose" },
              [
                { id: "opt-a", label: { en: "A" } },
                { id: "opt-b", label: { en: "B" } },
              ],
              { cancelable: true },
            ),
            fx.when("mode", [fx.op("child_picked")]),
          ],
        });
      }
      return op;
    },
  };
  const paused = advanceContinuationStack(stack, ctx);
  assert.equal(paused.done, false);
  assert.equal(paused.activeFrameId, "child");
  assert.equal(paused.prompt?.seatIndex, 1);
  assert.deepEqual(log, ["parent_before", "spawn_child"]);

  // JSON round-trip preserves full stack before resuming
  const restored = JSON.parse(JSON.stringify(stack)) as typeof stack;
  assert.equal(
    resumeContinuationStack(restored, paused.prompt!.promptId, "opt-b"),
    true,
  );
  const completed = advanceContinuationStack(restored, ctx);
  assert.equal(completed.done, true);
  assert.equal(completed.activeFrameId, null);
  assert.equal(restored.frames.length, 0);
  assert.deepEqual(log, [
    "parent_before",
    "spawn_child",
    "child_picked",
    "parent_after",
  ]);

  // Combined maxTotalSteps guard throws structured ContinuationError
  const cappedStack = createContinuationStack();
  pushContinuationFrame(cappedStack, {
    frameId: "f-cap",
    sourceRef: { entityId: "u1", generation: 1 },
    controllerSeat: 0,
    cardId: "C1",
    abilityId: "ab-cap",
    steps: [fx.op("s1"), fx.op("s2"), fx.op("s3")],
  });
  assert.throws(
    () => advanceContinuationStack(cappedStack, ctx, 2),
    (err: unknown) =>
      isContinuationError(err) &&
      err.code === "MAX_STEPS_EXCEEDED" &&
      err.frameId === "f-cap",
  );

  // Op failure wraps in typed OP_EXECUTION_FAILED without dropping frame identity
  const errFrame = createContinuationFrame({
    frameId: "f-err",
    sourceRef: { entityId: "u1", generation: 1 },
    controllerSeat: 0,
    cardId: "C-ERR",
    abilityId: "ab-err",
    steps: [fx.op("boom")],
  });
  assert.throws(
    () =>
      advanceContinuation(errFrame, {
        state: {},
        allocatePromptId: () => "p0",
        executeOp: () => {
          throw new Error("boom-cause");
        },
      }),
    (err: unknown) =>
      isContinuationError(err) &&
      err.code === "OP_EXECUTION_FAILED" &&
      err.opType === "boom" &&
      err.cardId === "C-ERR",
  );

  // 3) cancelContinuation with abortOnCancel and timeoutContinuation (fallback/canceled/aborted)
  const abortStack = createContinuationStack();
  pushContinuationFrame(abortStack, {
    frameId: "f-abort",
    sourceRef: { entityId: "u1", generation: 1 },
    controllerSeat: 0,
    cardId: "C1",
    abilityId: "ab-abort",
    steps: [
      fx.chooseEntities(
        "targets",
        0,
        { en: "Pick" },
        [{ entityId: "t1", generation: 1 }],
        1,
        1,
        {
          ordered: true,
          strictMin: true,
          cancelable: true,
          abortOnCancel: true,
        },
      ),
      fx.op("never_runs"),
    ],
  });
  const abortPaused = advanceContinuationStack(abortStack, ctx);
  assert.equal(abortPaused.done, false);
  assert.deepEqual(
    cancelContinuation(abortStack, abortPaused.prompt!.promptId),
    {
      ok: true,
      canceled: true,
      aborted: true,
    },
  );
  assert.equal(abortStack.frames.length, 0);

  // timeoutContinuation: fallback -> canceled -> aborted
  const tStack = createContinuationStack();
  pushContinuationFrame(tStack, {
    frameId: "f-t1",
    sourceRef: { entityId: "u1", generation: 1 },
    controllerSeat: 0,
    cardId: "C1",
    abilityId: "ab-t1",
    steps: [
      fx.chooseOption(
        "m",
        0,
        { en: "Opt" },
        [{ id: "x", label: { en: "X" } }],
        {
          cancelable: false,
        },
      ),
    ],
  });
  const tp1 = advanceContinuationStack(tStack, ctx);
  assert.deepEqual(timeoutContinuation(tStack, tp1.prompt!.promptId, "x"), {
    resolved: true,
    mode: "fallback",
  });
  assert.equal(advanceContinuationStack(tStack, ctx).done, true);

  pushContinuationFrame(tStack, {
    frameId: "f-t2",
    sourceRef: { entityId: "u1", generation: 1 },
    controllerSeat: 0,
    cardId: "C1",
    abilityId: "ab-t2",
    steps: [
      fx.chooseOption(
        "m",
        0,
        { en: "Opt" },
        [{ id: "x", label: { en: "X" } }],
        {
          cancelable: false,
        },
      ),
      fx.op("skipped_after_timeout"),
    ],
  });
  const tp2 = advanceContinuationStack(tStack, ctx);
  assert.deepEqual(timeoutContinuation(tStack, tp2.prompt!.promptId), {
    resolved: true,
    mode: "aborted",
  });
  assert.equal(tStack.frames.length, 0);

  // 4) remainingPriorityPasses across 3-seat priority window
  const pw = openPriorityWindow({
    windowId: "pw-1",
    seats: [
      { seatIndex: 0, playerId: "p0", eliminated: false },
      { seatIndex: 1, playerId: "p1", eliminated: false },
      { seatIndex: 2, playerId: "p2", eliminated: false },
    ],
    startSeat: 0,
    includeStart: true,
  });
  assert.equal(remainingPriorityPasses(pw), 3);
  recordPriorityPass(pw);
  assert.equal(remainingPriorityPasses(pw), 2);
  recordPriorityAction(pw);
  assert.equal(remainingPriorityPasses(pw), 3);
  recordPriorityPass(pw);
  recordPriorityPass(pw);
  recordPriorityPass(pw);
  assert.equal(remainingPriorityPasses(pw), 0);
});

test("Wave 12: ContinuousLayer prototype-key merge safety, [] vs null cancel abort semantics, and multi-frame ContinuationStack fuzz sweep", () => {
  // 1) Prototype-safe accumulation across multi-layer ContinuousContribution statDeltas
  const protoA: Record<string, number> = { toString: 2, constructor: 1 };
  Object.defineProperty(protoA, "__proto__", {
    value: 3,
    enumerable: true,
    writable: true,
    configurable: true,
  });
  const protoB: Record<string, number> = { toString: 5, constructor: -1 };
  Object.defineProperty(protoB, "__proto__", {
    value: 4,
    enumerable: true,
    writable: true,
    configurable: true,
  });
  const merged = mergeContinuousContributions([
    { statDeltas: protoA, costDelta: -1 },
    { statDeltas: protoB, costDelta: 2 },
  ]);
  assert.equal(merged.statDeltas.toString, 7);
  assert.equal(merged.statDeltas.constructor, 0);
  assert.equal(
    Object.getOwnPropertyDescriptor(merged.statDeltas, "__proto__")?.value,
    7,
  );
  assert.equal(
    ({} as Record<string, unknown>).toString,
    Object.prototype.toString,
  );

  // 2) [] vs null on cancelable + abortOnCancel choose_entities (min: 1 vs min: 0)
  const r1: EntityRef = { entityId: "c1", generation: 0 };
  const r2: EntityRef = { entityId: "c2", generation: 0 };
  for (const min of [1, 0] as const) {
    for (const answer of [null, []] as const) {
      const f = createContinuationFrame({
        frameId: `f-min-${min}`,
        sourceRef: r1,
        controllerSeat: 0,
        cardId: "C1",
        abilityId: "ab",
        steps: [
          fx.chooseEntities("pick", 0, { en: "Pick" }, [r1, r2], min, 2, {
            cancelable: true,
            abortOnCancel: true,
          }),
          fx.op("after_pick"),
        ],
      });
      let afterRan = false;
      const runCtx = {
        state: {},
        allocatePromptId: () => "p-cancel",
        executeOp: () => {
          afterRan = true;
          return true;
        },
      };
      const paused = advanceContinuation(f, runCtx);
      assert.equal(paused.done, false);
      assert.equal(resumeContinuation(f, "p-cancel", answer), true);
      const done = advanceContinuation(f, runCtx);
      assert.equal(done.done, true);
      assert.equal(afterRan, min === 0 && answer !== null);
    }
  }

  // 3) Deterministic seeded multi-frame ContinuationStack LCG fuzz sweep
  const runStackSeed = (seedNum: number) => {
    let rng = seedNum >>> 0;
    const nextRand = () => {
      rng = (Math.imul(1664525, rng) + 1013904223) >>> 0;
      return rng;
    };
    let nextPromptId = 1;
    let nextFrameId = 1;
    const log: string[] = [];

    const makeRandomSteps = (depth: number): EffectStep[] => {
      const count = 2 + (nextRand() % 4);
      const steps: EffectStep[] = [];
      for (let i = 0; i < count; i++) {
        const kind = nextRand() % 4;
        if (kind === 0 && depth < 4) {
          steps.push(fx.op(`spawn_${depth}_${i}`));
        } else if (kind === 1) {
          steps.push(
            fx.chooseOption(
              `opt_${i}`,
              nextRand() % 4,
              { en: "Choose" },
              [
                { id: "a", label: { en: "A" } },
                { id: "b", label: { en: "B" } },
              ],
              {
                cancelable: (nextRand() & 1) === 1,
                abortOnCancel: (nextRand() & 2) !== 0,
              },
            ),
          );
          steps.push(fx.when(`opt_${i}`, [fx.op(`chosen_${depth}_${i}`)]));
        } else if (kind === 2) {
          steps.push(
            fx.chooseEntities(
              `ent_${i}`,
              nextRand() % 4,
              { en: "Targets" },
              [r1, r2],
              nextRand() % 2,
              2,
              {
                cancelable: (nextRand() & 1) === 1,
                abortOnCancel: (nextRand() & 2) !== 0,
              },
            ),
          );
        } else {
          steps.push(fx.op(`work_${depth}_${i}`));
        }
      }
      return steps;
    };

    let stack = createContinuationStack();
    pushContinuationFrame(stack, {
      frameId: `f-${nextFrameId++}`,
      sourceRef: r1,
      controllerSeat: 0,
      cardId: "C-ROOT",
      abilityId: "root",
      steps: makeRandomSteps(0),
    });

    const ctx = {
      state: { log },
      allocatePromptId: () => `fp-${nextPromptId++}`,
      executeOp: (
        _st: { log: string[] },
        op: string,
        _p: Record<string, unknown>,
        fr: ContinuationFrame,
      ) => {
        log.push(`${fr.frameId}:${op}`);
        if (op.startsWith("spawn_") && stack.frames.length < 5) {
          const depth = Number(op.split("_")[1]!) + 1;
          pushContinuationFrame(stack, {
            frameId: `f-${nextFrameId++}`,
            sourceRef: r2,
            controllerSeat: nextRand() % 4,
            cardId: `C-${depth}`,
            abilityId: `child-${depth}`,
            steps: makeRandomSteps(depth),
          });
        }
        return true;
      },
    };

    let turns = 0;
    while (turns++ < 200) {
      const res = advanceContinuationStack(stack, ctx, 2000);
      if (res.done) break;
      const top = stack.frames[stack.frames.length - 1]!;
      assert.equal(res.activeFrameId, top.frameId);

      // JSON round-trip & rejected-answer immutability invariant
      const beforeJson = JSON.stringify(stack);
      const restored = JSON.parse(beforeJson) as typeof stack;
      assert.equal(resumeContinuationStack(restored, "wrong-id", "a"), false);
      if (res.prompt!.kind === "choose_option") {
        assert.equal(
          resumeContinuationStack(restored, res.prompt!.promptId, "invalid"),
          false,
        );
      } else if (res.prompt!.kind === "select_entities") {
        assert.equal(
          resumeContinuationStack(restored, res.prompt!.promptId, [r1, r1]),
          false,
        );
        assert.equal(
          resumeContinuationStack(restored, res.prompt!.promptId, [
            { entityId: "outside", generation: 0 },
          ]),
          false,
        );
      }
      if (!res.prompt!.cancelable) {
        assert.equal(
          resumeContinuationStack(restored, res.prompt!.promptId, null),
          false,
        );
      }
      assert.equal(JSON.stringify(restored), beforeJson);
      stack = restored;

      const actionRoll = nextRand() % 5;
      if (actionRoll === 0 && res.prompt!.cancelable) {
        const c = cancelContinuation(stack, res.prompt!.promptId);
        assert.equal(c.ok, true);
        assert.equal(c.canceled, true);
      } else if (actionRoll === 1) {
        const fallback = res.prompt!.kind === "choose_option" ? "b" : [r1];
        const t = timeoutContinuation(
          stack,
          res.prompt!.promptId,
          (nextRand() & 1) === 1 ? fallback : undefined,
        );
        assert.equal(t.resolved, true);
      } else {
        const ans = res.prompt!.kind === "choose_option" ? "a" : [r1];
        assert.equal(
          resumeContinuationStack(stack, res.prompt!.promptId, ans),
          true,
        );
      }
    }

    assert.equal(stack.frames.length, 0);
    return log;
  };

  for (const seed of [101, 202, 303, 404]) {
    assert.deepEqual(runStackSeed(seed), runStackSeed(seed));
  }
});

test("Wave 13: es5-ast-guard snippet diagnostics sanitize multiline code and isolate options", () => {
  assert.equal(DEFAULT_RULES_BUNDLE_WARN_BYTES, 512 * 1024);
  assert.equal(DEFAULT_CLIENT_PACK_WARN_BYTES, 8 * 1024 * 1024);
  assert.equal(GUARD_RULES_WARN, DEFAULT_RULES_BUNDLE_WARN_BYTES);
  assert.equal(GUARD_CLIENT_WARN, DEFAULT_CLIENT_PACK_WARN_BYTES);
  assert.equal(extractAstSnippetFromGuard, extractAstSnippet);

  const multiline =
    "function run() {\n\tvar x = 1;\r\n  return new Set([x]);\n}";
  const idx = multiline.indexOf("new Set");
  const snip = extractAstSnippet(multiline, { start: idx, end: idx + 7 }, 16);
  assert.ok(snip !== null && !/[\r\n\t]/.test(snip));
  assert.ok(snip.includes(">>>new Set<<<"));

  // Radius clamping (8..120) & null edge guards
  const longSrc = "a".repeat(200) + "target" + "b".repeat(200);
  const tIdx = longSrc.indexOf("target");
  const minSnip = extractAstSnippet(
    longSrc,
    { start: tIdx, end: tIdx + 6 },
    1,
  )!;
  assert.equal(minSnip, `...${"a".repeat(8)}>>>target<<<${"b".repeat(8)}...`);
  const maxSnip = extractAstSnippet(
    longSrc,
    { start: tIdx, end: tIdx + 6 },
    500,
  )!;
  assert.equal(
    maxSnip,
    `...${"a".repeat(120)}>>>target<<<${"b".repeat(120)}...`,
  );
  assert.equal(extractAstSnippet("", { start: 0, end: 1 }), null);
  assert.equal(extractAstSnippet("abc", { start: 2, end: 2 }), null);
  assert.equal(extractAstSnippet(undefined, { start: 0, end: 1 }), null);

  // parseAndValidateEs5 never mutates caller options (even unfrozen)
  const callerOpts: { label: string; source?: string } = { label: "w13-es5" };
  assert.throws(
    () => parseAndValidateEs5(multiline, acorn.parse, callerOpts),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.match(err.message, /; near ".*>>>Set<<<.*"/);
      assert.doesNotMatch(err.message, /[\r\n\t]/);
      return true;
    },
  );
  assert.equal("source" in callerOpts, false);

  const frozenOpts = Object.freeze({ label: "frozen-es5" });
  assert.throws(
    () => parseAndValidateEs5(multiline, acorn.parse, frozenOpts),
    /frozen-es5.*>>>Set<<</,
  );
});

test("Wave 13: continuation cross-realm Error/op error checks, terminal if_truthy fast path, and scheduler indexed fallback", () => {
  const vmErr = vm.runInNewContext("new Error('cross-realm boom')") as Error;
  const vmContErr = vm.runInNewContext(
    "var e = new Error('vm cont'); e.name = 'ContinuationError'; e.code = 'OP_EXECUTION_FAILED'; e;",
  );
  assert.equal(isContinuationError(vmContErr), true);

  const opFrame: EffectStep[] = [fx.op("fail_op")];
  const stackErr = createContinuationStack();
  pushContinuationFrame(stackErr, {
    frameId: "f-err",
    sourceRef: { entityId: "u1", generation: 0 },
    controllerSeat: 0,
    cardId: "C1",
    abilityId: "ab",
    steps: opFrame,
  });
  assert.throws(
    () =>
      advanceContinuationStack(
        stackErr,
        {
          state: {},
          allocatePromptId: () => "p1",
          executeOp: () => {
            throw vmErr;
          },
        },
        10,
      ),
    (err: unknown) =>
      isContinuationError(err) &&
      err.code === "OP_EXECUTION_FAILED" &&
      err.message.includes("cross-realm boom"),
  );

  // Terminal vs non-terminal if_truthy parity
  const runWhen = (tail: boolean) => {
    const ops: string[] = [];
    const st = createContinuationStack();
    const steps: EffectStep[] = tail
      ? [
          fx.op("set_flag"),
          fx.when("flag", [fx.op("branch_op")], [fx.op("else_op")]),
          fx.op("tail_op"),
        ]
      : [
          fx.op("set_flag"),
          fx.when("flag", [fx.op("branch_op")], [fx.op("else_op")]),
        ];
    pushContinuationFrame(st, {
      frameId: "f-when",
      sourceRef: { entityId: "u1", generation: 0 },
      controllerSeat: 0,
      cardId: "C1",
      abilityId: "ab",
      steps,
    });
    const out = advanceContinuationStack(
      st,
      {
        state: {},
        allocatePromptId: () => "p2",
        executeOp: (_s, op, _p, f) => {
          ops.push(op);
          if (op === "set_flag") f.bindings.flag = true;
          return true;
        },
      },
      20,
    );
    assert.equal(out.done, true);
    return ops;
  };
  assert.deepEqual(runWhen(false), ["set_flag", "branch_op"]);
  assert.deepEqual(runWhen(true), ["set_flag", "branch_op", "tail_op"]);

  // Scheduler fallback when activeSeat is eliminated or missing
  const q = createTriggerQueue(["ordinary"]);
  enqueueTriggerBatch(q, "b1", [
    {
      dedupKey: "k0",
      tier: "ordinary",
      controllerSeat: 1,
      sourceRef: { entityId: "u1", generation: 0 },
      cardId: "C1",
      abilityId: "ab",
    },
    {
      dedupKey: "k1",
      tier: "ordinary",
      controllerSeat: 2,
      sourceRef: { entityId: "u2", generation: 0 },
      cardId: "C2",
      abilityId: "ab",
    },
  ]);
  const picked = settleTriggerQueue(
    q,
    [
      { seatIndex: 0, playerId: "p0", eliminated: true },
      { seatIndex: 1, playerId: "p1", eliminated: false },
      { seatIndex: 2, playerId: "p2", eliminated: false },
    ],
    0,
  );
  assert.equal(picked?.controllerSeat, 1);
  completeRunningTrigger(q);
  const next = settleTriggerQueue(
    q,
    [
      { seatIndex: 0, playerId: "p0", eliminated: true },
      { seatIndex: 1, playerId: "p1", eliminated: true },
      { seatIndex: 2, playerId: "p2", eliminated: false },
    ],
    99,
  );
  assert.equal(next?.controllerSeat, 2);
});

test("Wave 13: pack-builder normalizePackManifest, catalog schema parity, and build-time preset validation", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sdk-w13-pack-"));
  try {
    const rawManifest = {
      schema: "tcg-pack-manifest-1",
      packId: "w13-pack",
      packVersion: "1.2.3",
      engineCompat: {
        protocolVersion: "tcg-platform-v1",
        minSdkVersion: "1.0.0",
      },
      name: { en: "W13 Pack" },
      formats: [
        {
          formatId: "std",
          name: { en: "Std" },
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
                maxCopiesPerCard: 2,
                allowedCardTypes: ["unit"],
              },
            ],
          },
          banlist: {},
        },
      ],
      presets: [
        {
          id: "legal",
          name: { en: "Legal" },
          formatIds: ["std"],
          deck: { sections: { main: ["W13-01"] } },
        },
      ],
      boardFile: "board.json",
      cardFiles: ["cards.json"],
      rulesEntry: "rules.ts",
    };
    const norm = normalizePackManifest(rawManifest);
    assert.deepEqual(norm.locales, ["en"]);
    assert.equal(norm.defaultLocale, "en");
    assert.equal(norm.assetNamespace, "w13-pack");
    assert.equal("locales" in rawManifest, false);

    assert.throws(
      () =>
        normalizePackManifest({
          ...rawManifest,
          engineCompat: { minSdkVersion: "99.0.0" },
        }),
      /host protocol=.*sdk=/,
    );

    const packDir = path.join(root, "pack");
    const outDir = path.join(root, "dist");
    fs.mkdirSync(packDir, { recursive: true });
    fs.writeFileSync(
      path.join(packDir, "board.json"),
      JSON.stringify({
        layoutMode: "1v1",
        cardZones: [
          {
            zoneId: "hand",
            label: { en: "Hand" },
            owner: "seat",
            visibility: "owner_only",
            kind: "fan",
            anchor: "hand",
          },
        ],
      }),
    );
    fs.writeFileSync(
      path.join(packDir, "cards.json"),
      JSON.stringify([
        {
          cardId: "W13-01",
          setId: "W13",
          cardType: "unit",
          name: { en: "Alpha" },
          colors: ["red"],
          cost: 1,
          stats: { ap: 1, hp: 1 },
        },
      ]),
    );
    const rulesSrc = (
      extra = "",
    ) => `import { validateDeckAgainstFormat } from "@tcg/platform-kernel";
export default {
  packId: "w13-pack",
  packVersion: "1.2.3",
  ${extra}
  validateDeck(deck, fmt, cat) { return validateDeckAgainstFormat(deck, fmt, cat); },
  createInitialState() { return { ok: true, value: {} }; },
  dispatch(s) { return { ok: true, value: { state: s, events: [], gameOver: null } }; },
  projectForSeat() { return {}; },
  queryLegalActions() { return null; },
  extractClockFacts() { return { terminal: false, turnNumber: 1, turnOwnerSeats: [0], decisionSeats: [], turnClockRunning: true, decisionClockRunning: false }; }
};`;
    fs.writeFileSync(path.join(packDir, "rules.ts"), rulesSrc());
    fs.writeFileSync(
      path.join(packDir, "manifest.json"),
      JSON.stringify(rawManifest),
    );
    const warnings: string[] = [];
    const built = await buildGamePack({
      packDir,
      outDir,
      onWarn: (m) => warnings.push(m),
    });
    assert.equal(built.packId, "w13-pack");
    assert.equal(warnings.length, 0);
    const emittedCatalog = JSON.parse(
      fs.readFileSync(path.join(outDir, "catalog.json"), "utf8"),
    ) as { schema?: string };
    assert.equal(emittedCatalog.schema, PACK_CATALOG_SCHEMA);

    // Preset deck failing format rules fails build before emitting dist
    fs.writeFileSync(
      path.join(packDir, "manifest.json"),
      JSON.stringify({
        ...rawManifest,
        presets: [
          {
            id: "illegal-copies",
            name: { en: "Bad" },
            formatIds: ["std"],
            deck: { sections: { main: ["W13-01", "W13-01", "W13-01"] } },
          },
        ],
      }),
    );
    await assert.rejects(
      buildGamePack({ packDir, outDir }),
      /Preset 'illegal-copies' failed validateDeck for format 'std'/,
    );

    // Invalid concede & packVersion mismatch fail exports check
    fs.writeFileSync(
      path.join(packDir, "manifest.json"),
      JSON.stringify(rawManifest),
    );
    fs.writeFileSync(path.join(packDir, "rules.ts"), rulesSrc("concede: 42,"));
    await assert.rejects(
      buildGamePack({ packDir, outDir }),
      /Invalid GameModule concede handler/,
    );
    fs.writeFileSync(
      path.join(packDir, "rules.ts"),
      `import { validateDeckAgainstFormat } from "@tcg/platform-kernel";
export default {
  packId: "w13-pack",
  packVersion: "0.0.1",
  validateDeck(deck, fmt, cat) { return validateDeckAgainstFormat(deck, fmt, cat); },
  createInitialState() { return { ok: true, value: {} }; },
  dispatch(s) { return { ok: true, value: { state: s, events: [], gameOver: null } }; },
  projectForSeat() { return {}; },
  queryLegalActions() { return null; },
  extractClockFacts() { return { terminal: false, turnNumber: 1, turnOwnerSeats: [0], decisionSeats: [], turnClockRunning: true, decisionClockRunning: false }; }
};`,
    );
    await assert.rejects(
      buildGamePack({ packDir, outDir }),
      /GameModule packVersion mismatch/,
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("Wave 14: es5-ast-guard structured diagnostics, ContinuationStack maxDepth cap, ContinuousLayer non-finite costDelta guard, and pack-builder override/extra checks", async () => {
  // 1) diagnoseEs5RuntimeStdlib structured diagnostics + re-export parity
  assert.equal(diagnoseEs5RuntimeStdlib, diagnoseEs5FromGuard);
  const okSrc = "var x = typeof Set === 'function' ? new Set() : [];";
  const okAst = acorn.parse(okSrc, ES5_PARSE_OPTIONS);
  assert.deepEqual(diagnoseEs5RuntimeStdlib(okAst, { source: okSrc }), {
    ok: true,
  });

  const badSrc = "function f() {\n  return Object.assign({}, { a: 1 });\n}";
  const badAst = acorn.parse(badSrc, ES5_PARSE_OPTIONS);
  const diag = diagnoseEs5RuntimeStdlib(badAst, {
    label: "w14-diag",
    source: badSrc,
  });
  assert.equal(diag.ok, false);
  if (!diag.ok) {
    assert.equal(diag.code, "ES5_STDLIB_FORBIDDEN");
    assert.equal(diag.line, 2);
    assert.equal(diag.column, 10);
    assert.match(diag.snippet ?? "", />>>Object\.assign<<</);
    assert.throws(
      () =>
        validateEs5RuntimeStdlib(badAst, { label: "w14-diag", source: badSrc }),
      (err: unknown) => err instanceof Error && err.message === diag.message,
    );
  }

  // 2) ContinuationStack configurable maxDepth (DEFAULT_MAX_CONTINUATION_FRAMES = 64)
  assert.equal(DEFAULT_MAX_CONTINUATION_FRAMES, 64);
  const stackDefault = createContinuationStack();
  for (let i = 0; i < 64; i++) {
    pushContinuationFrame(stackDefault, {
      frameId: `df-${i}`,
      sourceRef: { entityId: "u1", generation: 0 },
      controllerSeat: 0,
      cardId: "C1",
      abilityId: "ab",
      steps: [fx.op("noop")],
    });
  }
  assert.throws(
    () =>
      pushContinuationFrame(stackDefault, {
        frameId: "df-64",
        sourceRef: { entityId: "u1", generation: 0 },
        controllerSeat: 0,
        cardId: "C1",
        abilityId: "ab",
        steps: [fx.op("noop")],
      }),
    (err: unknown) =>
      isContinuationError(err) &&
      err.code === "STACK_DEPTH_EXCEEDED" &&
      err.frameId === "df-64",
  );

  const stackSmall = createContinuationStack();
  for (let i = 0; i < 2; i++) {
    pushContinuationFrame(
      stackSmall,
      {
        frameId: `sm-${i}`,
        sourceRef: { entityId: "u1", generation: 0 },
        controllerSeat: 0,
        cardId: "C1",
        abilityId: "ab",
        steps: [fx.op("noop")],
      },
      2,
    );
  }
  assert.throws(
    () =>
      pushContinuationFrame(
        stackSmall,
        {
          frameId: "sm-2",
          sourceRef: { entityId: "u1", generation: 0 },
          controllerSeat: 0,
          cardId: "C1",
          abilityId: "ab",
          steps: [fx.op("noop")],
        },
        2,
      ),
    (err: unknown) =>
      isContinuationError(err) && err.code === "STACK_DEPTH_EXCEEDED",
  );
  assert.throws(
    () =>
      pushContinuationFrame(
        stackSmall,
        {
          frameId: "sm-bad",
          sourceRef: { entityId: "u1", generation: 0 },
          controllerSeat: 0,
          cardId: "C1",
          abilityId: "ab",
          steps: [fx.op("noop")],
        },
        0,
      ),
    (err: unknown) =>
      isContinuationError(err) && err.code === "INVALID_CONTINUATION_STATE",
  );

  // 3) ContinuousLayer non-finite costDelta & overflow guards + deterministic sorting
  const singleInf = mergeContinuousContributions([
    { costDelta: Number.POSITIVE_INFINITY },
  ]);
  assert.equal(singleInf.costDelta, 0);
  const singleNegZero = mergeContinuousContributions([{ costDelta: -0 }]);
  assert.equal(Object.is(singleNegZero.costDelta, 0), true);
  const multiCost = mergeContinuousContributions([
    { costDelta: Number.NaN, statDeltas: { power: Number.NaN } },
    { costDelta: Number.POSITIVE_INFINITY, statDeltas: { power: 2 } },
    {
      costDelta: Number.NEGATIVE_INFINITY,
      statDeltas: { power: Number.POSITIVE_INFINITY },
    },
    { costDelta: -2 },
  ]);
  assert.equal(multiCost.costDelta, -2);
  assert.equal(multiCost.statDeltas.power, 2);

  const overflowCost = mergeContinuousContributions([
    { costDelta: Number.MAX_VALUE },
    { costDelta: Number.MAX_VALUE },
  ]);
  assert.equal(Number.isFinite(overflowCost.costDelta), true);

  const sortedNonFinite = sortContinuousLayers([
    { id: "b", layer: Number.NaN, timestamp: Number.POSITIVE_INFINITY },
    { id: "a", layer: 0, timestamp: 0 },
  ]);
  assert.deepEqual(
    sortedNonFinite.map((x) => x.id),
    ["a", "b"],
  );

  // 4) pack-builder cardRaw.extra prototype pollution guard & orphan overrides rejection
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sdk-w14-pack-"));
  try {
    const packDir = path.join(root, "pack");
    const outDir = path.join(root, "dist");
    fs.mkdirSync(packDir, { recursive: true });
    fs.writeFileSync(
      path.join(packDir, "board.json"),
      JSON.stringify({
        layoutMode: "1v1",
        cardZones: [
          {
            zoneId: "hand",
            label: { en: "Hand" },
            owner: "seat",
            visibility: "owner_only",
            kind: "fan",
            anchor: "hand",
          },
        ],
      }),
    );
    fs.writeFileSync(
      path.join(packDir, "rules.ts"),
      `import { validateDeckAgainstFormat } from "@tcg/platform-kernel";
export default {
  packId: "w14-pack",
  packVersion: "1.0.0",
  validateDeck(d, f, c) { return validateDeckAgainstFormat(d, f, c); },
  createInitialState() { return { ok: true, value: {} }; },
  dispatch(s) { return { ok: true, value: { state: s, events: [], gameOver: null } }; },
  projectForSeat() { return {}; },
  queryLegalActions() { return null; },
  extractClockFacts() { return { terminal: false, turnNumber: 1, turnOwnerSeats: [0], decisionSeats: [], turnClockRunning: true, decisionClockRunning: false }; }
};`,
    );
    const baseManifest = {
      schema: "tcg-pack-manifest-1",
      packId: "w14-pack",
      packVersion: "1.0.0",
      engineCompat: {
        protocolVersion: "tcg-platform-v1",
        minSdkVersion: "1.0.0",
      },
      name: { en: "W14 Pack" },
      formats: [
        {
          formatId: "std",
          name: { en: "Std" },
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
                maxCopiesPerCard: 2,
                allowedCardTypes: ["unit"],
              },
            ],
          },
          banlist: {},
        },
      ],
      boardFile: "board.json",
      cardFiles: ["cards.json"],
      rulesEntry: "rules.ts",
    };
    fs.writeFileSync(
      path.join(packDir, "manifest.json"),
      JSON.stringify(baseManifest),
    );

    for (const unsafeKey of ["__proto__", "constructor", "prototype"]) {
      fs.writeFileSync(
        path.join(packDir, "cards.json"),
        `[{"cardId":"W14-01","setId":"W14","cardType":"unit","name":{"en":"Card"},"colors":["red"],"stats":{"ap":1},"extra":{"nested":{"${unsafeKey}":{"polluted":true}}}}]`,
      );
      await assert.rejects(
        buildGamePack({ packDir, outDir }),
        new RegExp(`Unsafe property key '${unsafeKey}'`),
      );
    }

    // Valid card extra succeeds, then orphan format override cardId fails
    fs.writeFileSync(
      path.join(packDir, "cards.json"),
      JSON.stringify([
        {
          cardId: "W14-01",
          setId: "W14",
          cardType: "unit",
          name: { en: "Card" },
          colors: ["red"],
          stats: { ap: 1 },
          extra: { rarity: "rare" },
        },
      ]),
    );
    fs.writeFileSync(
      path.join(packDir, "manifest.json"),
      JSON.stringify({
        ...baseManifest,
        formats: [
          {
            ...baseManifest.formats[0],
            overrides: { "W14-TYPO": { cost: 2 } },
          },
        ],
      }),
    );
    await assert.rejects(
      buildGamePack({ packDir, outDir }),
      /Unknown override card 'W14-TYPO' in format 'std'/,
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("Wave 15 es5-ast-guard + pack-builder: collectEs5RuntimeStdlibIssues, diagnoseEs5Source, UTF-16 snippet bounds, routing & ID/locale guards", async () => {
  const os = await import("node:os");
  const path = await import("node:path");
  const es5Guard = await import("@tcg/sdk/es5-ast-guard");
  const packBuilder = await import("../src/pack-builder.js");

  assert.equal(
    packBuilder.collectEs5RuntimeStdlibIssues,
    es5Guard.collectEs5RuntimeStdlibIssues,
  );
  assert.equal(packBuilder.diagnoseEs5Source, es5Guard.diagnoseEs5Source);

  // diagnoseEs5Source non-throwing syntax error, multi-issue collection & clean ES5
  const syn = es5Guard.diagnoseEs5Source("const x = (;", acorn.parse);
  assert.equal(syn.ok, false);
  assert.equal(syn.code, "ES5_SYNTAX_ERROR");
  assert.deepEqual(syn.issues, []);

  const badEs6 = es5Guard.diagnoseEs5Source(
    "var a = Object.assign({}, x); var b = Array.from(y); var m = new Map();",
    acorn.parse,
  );
  assert.equal(badEs6.ok, false);
  assert.equal(badEs6.code, "ES5_STDLIB_FORBIDDEN");
  assert.equal(badEs6.issues.length, 3);

  const limitedAst = acorn.parse(
    "var a = Object.assign({}, x); var b = Array.from(y); var m = new Map();",
    { ecmaVersion: 5 },
  );
  const capped = es5Guard.collectEs5RuntimeStdlibIssues(limitedAst, {
    maxIssues: 2,
  });
  assert.equal(capped.length, 2);

  const goodEs5 = es5Guard.diagnoseEs5Source(
    "function add(a, b) { return a + b; }",
    acorn.parse,
  );
  assert.deepEqual(goodEs5, { ok: true, issues: [] });

  // UTF-16 surrogate pair boundary clamping around emoji prefix
  const emojiCode =
    "\uD83D\uDEE1\uFE0F " + "x".repeat(40) + " Object.assign({}, x)";
  const emojiAst = acorn.parse(
    "var v = " +
      JSON.stringify("\uD83D\uDEE1\uFE0F") +
      "; var z = Object.assign({}, x);",
    {
      ecmaVersion: 5,
    },
  );
  const issues = es5Guard.collectEs5RuntimeStdlibIssues(emojiAst);
  assert.equal(issues.length, 1);
  // Direct snippet clamp on surrogate boundaries must stay well-formed UTF-16
  const snippet = extractAstSnippet(emojiCode, { start: 1, end: 20 }, 16);
  assert.ok(snippet !== null);
  for (let i = 0; i < snippet.length; i++) {
    const cu = snippet.charCodeAt(i);
    if (cu >= 0xd800 && cu <= 0xdbff) {
      const next = snippet.charCodeAt(i + 1);
      assert.ok(next >= 0xdc00 && next <= 0xdfff);
      i++;
    } else {
      assert.ok(!(cu >= 0xdc00 && cu <= 0xdfff));
    }
  }

  // buildGamePack routing, forbidden subpath rejection, and manifest/catalog guards
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "w15-pb-"));
  const writePackTree = (opts: {
    entryCode: string;
    formatId?: string;
    cardId?: string;
    setId?: string;
    extraNameLocale?: Record<string, unknown>;
  }): string => {
    const dir = fs.mkdtempSync(path.join(tmpDir, "case-"));
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    fs.mkdirSync(path.join(dir, "cards"), { recursive: true });
    const cardId = opts.cardId ?? "EL-001";
    const setId = opts.setId ?? "CORE";
    const formatId = opts.formatId ?? "duel";
    fs.writeFileSync(path.join(dir, "src/index.ts"), opts.entryCode, "utf8");
    fs.writeFileSync(
      path.join(dir, "board.json"),
      JSON.stringify({
        layoutMode: "1v1",
        cardZones: [
          {
            zoneId: "hand",
            label: { en: "Hand", ja: "手札", zh: "手牌" },
            owner: "seat",
            visibility: "owner_only",
            kind: "fan",
            anchor: "hand",
          },
        ],
      }),
      "utf8",
    );
    fs.writeFileSync(
      path.join(dir, "cards/core.json"),
      JSON.stringify([
        {
          cardId,
          setId,
          cardType: "unit",
          name: opts.extraNameLocale ?? { en: "Spark" },
          colors: ["red"],
          cost: 1,
          stats: { ap: 2, hp: 2 },
        },
      ]),
      "utf8",
    );
    fs.writeFileSync(
      path.join(dir, "manifest.json"),
      JSON.stringify({
        schema: "tcg-pack-manifest-1",
        packId: "w15-test-pack",
        packVersion: "1.0.0",
        engineCompat: {
          protocolVersion: createRuntimeSdk().protocolVersion,
          minSdkVersion: "1.0.0",
        },
        name: { en: "Wave 15 Test Pack" },
        locales: ["en", "ja", "zh"],
        defaultLocale: "en",
        boardFile: "board.json",
        cardFiles: ["cards/core.json"],
        rulesEntry: "src/index.ts",
        formats: [
          {
            formatId,
            name: { en: "Duel" },
            seatCount: 2,
            minSeats: 2,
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
          },
        ],
        presets: [
          {
            id: "starter",
            name: { en: "Starter" },
            colors: ["red"],
            formatIds: [formatId],
            deck: { sections: { main: [cardId] } },
          },
        ],
      }),
      "utf8",
    );
    return dir;
  };

  try {
    // Allowed subpath routing (@tcg/platform-kernel/facilities & /replay) + uppercase EL-001/CORE
    const validDir = writePackTree({
      entryCode: `
        import { PLATFORM_PROTOCOL_VERSION, ok } from "@tcg/platform-kernel";
        import { attachFacilities } from "@tcg/platform-kernel/facilities";
        import { buildReplayTimelineChunk } from "@tcg/platform-kernel/replay";
        export default {
          packId: "w15-test-pack",
          packVersion: "1.0.0",
          validateDeck: () => ok(true),
          createInitialState: () => ok({ v: PLATFORM_PROTOCOL_VERSION, hasF: typeof attachFacilities, hasR: typeof buildReplayTimelineChunk }),
          dispatch: (s: { v: number }) => ok({ state: s, events: [], gameOver: null }),
          projectForSeat: () => null,
          queryLegalActions: (_s: unknown, seatIndex: number) => ({ seatIndex, revision: 0, actions: [], prompt: null, canConcede: true }),
          extractClockFacts: () => ({ terminal: false, turnNumber: 1, turnOwnerSeats: [0], decisionSeats: [], turnClockRunning: true, decisionClockRunning: false }),
        };
      `,
    });
    const outDir = path.join(validDir, "dist");
    const built = await buildGamePack({ packDir: validDir, outDir });
    assert.ok(built.rulesBytes > 0);

    // Forbidden build-time SDK subpaths fail closed
    for (const forbiddenSubpath of [
      "@tcg/sdk/pack-builder",
      "@tcg/sdk/es5-ast-guard",
    ]) {
      const badDir = writePackTree({
        entryCode: `
          import { diagnoseEs5RuntimeStdlib } from "${forbiddenSubpath}";
          export default { leak: typeof diagnoseEs5RuntimeStdlib };
        `,
      });
      await assert.rejects(
        () =>
          buildGamePack({ packDir: badDir, outDir: path.join(badDir, "dist") }),
        /cannot bundle build-time subpath/i,
      );
    }

    // Invalid formatId / cardId / setId / proto key / bad locale fail closed
    const badFormatDir = writePackTree({
      entryCode: "export default {};",
      formatId: "../bad-format",
    });
    await assert.rejects(
      () =>
        buildGamePack({
          packDir: badFormatDir,
          outDir: path.join(badFormatDir, "dist"),
        }),
      /Invalid or missing formatId/,
    );

    const badCardDir = writePackTree({
      entryCode: "export default {};",
      cardId: "bad card/id",
    });
    await assert.rejects(
      () =>
        buildGamePack({
          packDir: badCardDir,
          outDir: path.join(badCardDir, "dist"),
        }),
      /Invalid cardId/,
    );

    const protoSetDir = writePackTree({
      entryCode: "export default {};",
      setId: "__proto__",
    });
    await assert.rejects(
      () =>
        buildGamePack({
          packDir: protoSetDir,
          outDir: path.join(protoSetDir, "dist"),
        }),
      /Invalid setId/,
    );

    const badLocaleDir = writePackTree({
      entryCode: "export default {};",
      extraNameLocale: { en: "Spark", de: "Funke" },
    });
    await assert.rejects(
      () =>
        buildGamePack({
          packDir: badLocaleDir,
          outDir: path.join(badLocaleDir, "dist"),
        }),
      /name\.de: expected string locale/,
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Wave 15 runtime kits & primitives: stack-kit, partitionActiveResources, rng, scheduler, and continuation", async () => {
  const sdk = await import("../src/index.js");
  type RngState = Parameters<typeof sdk.nextRngUint>[0];
  type ContinuationStackArg = Parameters<typeof sdk.createContinuationStack>[0];

  // stack-kit: remainingPriorityPasses clamps negative consecutivePasses & removePrioritySeat purges duplicates + ignores invalid seats
  const seats = [0, 1, 2].map((seatIndex) => ({
    seatIndex,
    playerId: `p${seatIndex}`,
    eliminated: false,
  }));
  const win = sdk.openPriorityWindow({
    windowId: "main",
    seats,
    startSeat: 0,
    includeStart: true,
  });
  const wNeg = { ...win, consecutivePasses: -5 };
  assert.equal(sdk.remainingPriorityPasses(wNeg), 3);
  assert.equal(sdk.recordPriorityPass(wNeg).closed, false);

  const dupWin = {
    ...win,
    order: [0, 1, 1, 2, 1],
    currentIndex: 3,
  };
  const negIgnored = sdk.removePrioritySeat(
    { ...dupWin, order: dupWin.order.slice() },
    -1,
  );
  assert.equal(negIgnored.closed, false);
  const nanIgnored = sdk.removePrioritySeat(
    { ...dupWin, order: dupWin.order.slice() },
    1.5,
  );
  assert.equal(nanIgnored.closed, false);
  const dupTarget = { ...dupWin, order: dupWin.order.slice() };
  const removed = sdk.removePrioritySeat(dupTarget, 1);
  assert.deepEqual(dupTarget.order, [0, 2]);
  assert.equal(removed.nextSeat, 2);

  // resource-shield-kit: partitionActiveResources
  const part = partitionActiveResources([
    {
      ref: { entityId: "r0", generation: 0 },
      active: false,
      consumable: false,
    },
    { ref: { entityId: "r1", generation: 0 }, active: true, consumable: false },
    { ref: { entityId: "ex", generation: 0 }, active: true, consumable: true },
  ]);
  assert.equal(part.normal.length, 1);
  assert.equal(part.consumable.length, 1);
  assert.equal(part.normal[0]!.entityId, "r1");
  assert.equal(part.consumable[0]!.entityId, "ex");

  // rng: bound === 1 at MAX_SAFE_INT (nextRngUint succeeds, nextBoundedUint requires < MAX_SAFE_INT) + non-array state guards
  assert.throws(
    () => sdk.nextBoundedUint("w15", "d", 1, Number.MAX_SAFE_INTEGER),
    RangeError,
  );
  assert.equal(
    sdk.nextRngUint(sdk.createRngState("w15", "d", Number.MAX_SAFE_INTEGER), 1)
      .value,
    0,
  );
  assert.throws(
    () => sdk.nextBoundedUint("w15", "d", 2, Number.MAX_SAFE_INTEGER),
    RangeError,
  );
  assert.throws(() => sdk.nextRngUint("bad" as unknown as RngState, 4), Error);
  assert.throws(
    () => sdk.shuffleWithRng([1, 2], "bad" as unknown as RngState),
    Error,
  );
  assert.throws(
    () => sdk.rollDiceWithRng(6, 2, "bad" as unknown as RngState),
    Error,
  );

  // scheduler: createTriggerQueue & enqueueTriggerBatch guards + QueueByIdCache nextId parity
  assert.throws(
    () => sdk.createTriggerQueue("bad" as unknown as string[]),
    /non-empty|array|tiers/i,
  );
  assert.throws(() => sdk.createTriggerQueue([]), /non-empty|tiers/i);
  assert.throws(
    () => sdk.createTriggerQueue(["turn", "turn"]),
    /duplicate|tiers/i,
  );

  const q = sdk.createTriggerQueue(["state", "effect"]);
  assert.throws(
    () => sdk.enqueueTriggerBatch(q, "b1", "bad" as unknown as []),
    /array/i,
  );
  assert.throws(() => sdk.enqueueTriggerBatch(q, "", []), /batchId/i);
  const items1 = sdk.enqueueTriggerBatch(q, "b1", [
    {
      dedupKey: "k1",
      tier: "effect",
      controllerSeat: 0,
      sourceRef: { entityId: "u1", generation: 0 },
      cardId: "C1",
      abilityId: "a1",
    },
  ]);
  assert.equal(items1.length, 1);
  assert.throws(
    () =>
      sdk.enqueueTriggerBatch(q, "b1", [
        {
          dedupKey: "k2",
          tier: "effect",
          controllerSeat: 0,
          sourceRef: { entityId: "u2", generation: 0 },
          cardId: "C2",
          abilityId: "a2",
        },
      ]),
    /already active/i,
  );
  const settled = sdk.settleTriggerQueue(q, seats, 0);
  assert.equal(settled?.id, items1[0]!.id);
  sdk.completeRunningTrigger(q);
  const items2 = sdk.enqueueTriggerBatch(q, "b2", [
    {
      dedupKey: "k3",
      tier: "state",
      controllerSeat: 1,
      sourceRef: { entityId: "u3", generation: 0 },
      cardId: "C3",
      abilityId: "a3",
    },
  ]);
  assert.equal(items2.length, 1);

  // continuation: createContinuationStack & peekContinuationFrame
  assert.equal(peekContinuationFrame(sdk.createContinuationStack([])), null);
  assert.throws(
    () => sdk.createContinuationStack("bad" as unknown as ContinuationStackArg),
    sdk.isContinuationError,
  );
  assert.throws(
    () =>
      sdk.createContinuationStack([
        null as unknown as NonNullable<ContinuationStackArg>[number],
      ]),
    sdk.isContinuationError,
  );
  const f1 = sdk.createContinuationFrame({
    frameId: "f1",
    sourceRef: { entityId: "u1", generation: 0 },
    controllerSeat: 0,
    cardId: "C1",
    abilityId: "a1",
    steps: [],
  });
  assert.throws(
    () => sdk.createContinuationStack([f1, f1]),
    sdk.isContinuationError,
  );
  const stacked = sdk.createContinuationStack([f1]);
  assert.equal(peekContinuationFrame(stacked)?.frameId, "f1");
  assert.equal(stacked.frames.length, 1);
});
