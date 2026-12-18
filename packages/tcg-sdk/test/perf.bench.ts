import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { pathToFileURL, fileURLToPath } from "node:url";
import * as acorn from "acorn";
import {
  diagnoseEs5RuntimeStdlib,
  ES5_PARSE_OPTIONS,
  extractAstSnippet,
  parseAndValidateEs5,
} from "@tcg/sdk/es5-ast-guard";
import { sha256 } from "@tcg/platform-kernel";
import {
  advanceContinuation,
  advanceContinuationStack,
  buildContinuousIndex,
  chooseTriggerOrder,
  completeRunningTrigger,
  createContinuationFrame,
  createContinuationStack,
  createRngState,
  createTriggerQueue,
  enqueueTriggerBatch,
  fx,
  getIndexedStatModifier,
  mergeContinuousContributions,
  nextRngUint,
  pushContinuationFrame,
  resumeContinuation,
  resumeContinuationStack,
  settleTriggerQueue,
  shuffleDeterministic,
  suggestResourcePayment,
  upsertModifiersBatch,
  validateResourcePayment,
  type ContinuousContribution,
  type RngStreamState,
  type StatModifier,
} from "../src/index.js";
import { buildGamePack } from "../src/pack-builder.js";
import { generateSyntheticStressPack } from "./stress-pack.js";

export type BenchStatus = "pass" | "warn" | "fail";

export type BenchCaseResult = {
  id: string;
  label: string;
  minMs: number;
  medianMs: number;
  p95Ms: number;
  maxMs: number;
  peakHeapDeltaKB: number;
  softWarnMs: number;
  hardFailMs: number;
  status: BenchStatus;
  details?: string;
};

type MeasureCaseOpts = {
  id: string;
  label: string;
  softWarnMs: number;
  hardFailMs: number;
  warmupRuns?: number;
  samples?: number;
  run: () => void | Promise<void>;
  checkInvariant?: () => string | null;
};

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p));
  return sorted[idx]!;
}

async function measureBenchCase(
  opts: MeasureCaseOpts,
  multiplier: number,
): Promise<BenchCaseResult> {
  const warmup = opts.warmupRuns ?? 2;
  const samplesCount = opts.samples ?? 5;
  for (let i = 0; i < warmup; i++) {
    await opts.run();
  }
  const times: number[] = [];
  let peakHeapDeltaKB = 0;
  const gc = (globalThis as { gc?: () => void }).gc;
  for (let i = 0; i < samplesCount; i++) {
    if (gc) gc();
    const heapBefore = process.memoryUsage().heapUsed;
    const t0 = performance.now();
    await opts.run();
    const elapsed = performance.now() - t0;
    const heapAfter = process.memoryUsage().heapUsed;
    times.push(elapsed);
    const deltaKB = Math.max(0, (heapAfter - heapBefore) / 1024);
    if (deltaKB > peakHeapDeltaKB) peakHeapDeltaKB = deltaKB;
  }
  const sorted = times.slice().sort((a, b) => a - b);
  const medianMs = +percentile(sorted, 0.5).toFixed(3);
  const minMs = +sorted[0]!.toFixed(3);
  const p95Ms = +percentile(sorted, 0.95).toFixed(3);
  const maxMs = +sorted[sorted.length - 1]!.toFixed(3);
  const invariantErr = opts.checkInvariant ? opts.checkInvariant() : null;

  let status: BenchStatus = "pass";
  if (invariantErr !== null || medianMs > opts.hardFailMs * multiplier) {
    status = "fail";
  } else if (medianMs > opts.softWarnMs) {
    status = "warn";
  }
  return {
    id: opts.id,
    label: opts.label,
    minMs,
    medianMs,
    p95Ms,
    maxMs,
    peakHeapDeltaKB: Math.round(peakHeapDeltaKB),
    softWarnMs: opts.softWarnMs,
    hardFailMs: opts.hardFailMs,
    status,
    ...(invariantErr !== null ? { details: invariantErr } : {}),
  };
}

export async function runSdkBenchmarks(): Promise<{
  suite: string;
  nodeVersion: string;
  cases: BenchCaseResult[];
}> {
  const args = process.argv.slice(2);
  const jsonMode = args.includes("--json");
  const strictMode =
    args.includes("--strict") || process.env.PERF_STRICT === "1";
  const skipMode =
    args.includes("--skip") || process.env.SKIP_PERF_BENCH === "1";
  if (skipMode) {
    const empty = {
      suite: "@tcg/sdk",
      nodeVersion: process.version,
      cases: [],
    };
    if (jsonMode) console.log(JSON.stringify(empty, null, 2));
    return empty;
  }

  const rawMult = Number(process.env.PERF_BUDGET_MULTIPLIER ?? "1");
  const multiplier = Number.isFinite(rawMult) && rawMult > 0 ? rawMult : 1;
  let filter: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--filter" && i + 1 < args.length) {
      filter = args[++i];
    } else if (arg.startsWith("--filter=")) {
      filter = arg.slice("--filter=".length);
    }
  }
  const needle = filter ? filter.toLowerCase() : "";
  const matchesFilter = (id: string): boolean =>
    !needle || id.toLowerCase().includes(needle);
  const cases: BenchCaseResult[] = [];

  if (matchesFilter("B2a") || matchesFilter("B2b")) {
    const mods2k: StatModifier[] = Array.from({ length: 2000 }, (_, i) => ({
      id: `m-${i}`,
      targetRef: { entityId: `u-${i % 40}`, generation: 1 },
      stat: i % 2 === 0 ? "ap" : "hp",
      delta: 1,
      sourceRef: { entityId: "aura", generation: 1 },
      abilityId: "aura",
      expiry: { kind: "permanent" as const },
    }));

    if (matchesFilter("B2a")) {
      cases.push(
        await measureBenchCase(
          {
            id: "B2a",
            label: "ContinuousLayer batch upsert (2,000 modifiers)",
            softWarnMs: 8,
            hardFailMs: 20,
            run: () => {
              const out = upsertModifiersBatch([], mods2k);
              if (out.length !== 2000) throw new Error("Unexpected length");
            },
          },
          multiplier,
        ),
      );
    }

    if (matchesFilter("B2b")) {
      let indexedSum = 0;
      cases.push(
        await measureBenchCase(
          {
            id: "B2b",
            label: "ContinuousLayer indexed query (2k mods, 40 entities x 50)",
            softWarnMs: 35,
            hardFailMs: 80,
            run: () => {
              const idx = buildContinuousIndex(mods2k);
              let acc = 0;
              for (let iter = 0; iter < 50; iter++) {
                for (let e = 0; e < 40; e++) {
                  const ref = { entityId: `u-${e}`, generation: 1 };
                  acc += getIndexedStatModifier(idx, ref, "ap");
                  acc += getIndexedStatModifier(idx, ref, "hp");
                }
              }
              indexedSum = acc;
            },
            checkInvariant: () =>
              indexedSum === 2000 * 50
                ? null
                : `Expected 100000, got ${indexedSum}`,
          },
          multiplier,
        ),
      );
    }
  }

  if (matchesFilter("B2c") || matchesFilter("B2d")) {
    const seats = [0, 1, 2, 3].map((seatIndex) => ({
      seatIndex,
      playerId: `p${seatIndex}`,
      eliminated: false,
    }));
    const runSchedulerDrain = (batchCount: number, perBatch: number) => {
      const q = createTriggerQueue(["burst", "ordinary"]);
      for (let b = 0; b < batchCount; b++) {
        const obs = Array.from({ length: perBatch }, (_, i) => ({
          dedupKey: `k-${b}-${i}`,
          tier: i === 0 ? "burst" : "ordinary",
          controllerSeat: (b + i) % 4,
          sourceRef: { entityId: `s-${b}-${i}`, generation: 0 },
          cardId: "SYN-00001",
          abilityId: "ab",
        }));
        enqueueTriggerBatch(q, `b-${b}`, obs);
        let safety = 0;
        while (q.frames.length > 0 && safety++ < perBatch * 4) {
          const item = settleTriggerQueue(q, seats, 0);
          if (item) {
            if (b === 0 && safety === 1) {
              enqueueTriggerBatch(q, "child", [
                {
                  dedupKey: "child-0",
                  tier: "burst",
                  controllerSeat: 0,
                  sourceRef: { entityId: "sc", generation: 0 },
                  cardId: "SYN-00002",
                  abilityId: "sub",
                },
              ]);
              const child = settleTriggerQueue(q, seats, 0);
              if (child) completeRunningTrigger(q);
            }
            completeRunningTrigger(q);
          } else if (q.pendingOrder) {
            const id = q.pendingOrder.triggerIds[0]!;
            if (!chooseTriggerOrder(q, id)) {
              throw new Error(`chooseTriggerOrder failed for ${id}`);
            }
            completeRunningTrigger(q);
          }
        }
      }
      if (q.frames.length !== 0) throw new Error("Scheduler did not drain");
    };

    if (matchesFilter("B2c")) {
      cases.push(
        await measureBenchCase(
          {
            id: "B2c",
            label: "TriggerScheduler drain (500 triggers, nested child)",
            softWarnMs: 15,
            hardFailMs: 30,
            run: () => runSchedulerDrain(100, 5),
          },
          multiplier,
        ),
      );
    }

    if (matchesFilter("B2d")) {
      cases.push(
        await measureBenchCase(
          {
            id: "B2d",
            label: "TriggerScheduler drain (1,000 triggers)",
            softWarnMs: 30,
            hardFailMs: 60,
            run: () => runSchedulerDrain(200, 5),
          },
          multiplier,
        ),
      );
    }
  }

  if (matchesFilter("B2e")) {
    const bigPool = Array.from({ length: 500 }, (_, i) => ({
      ref: { entityId: `r-${i}`, generation: 0 },
      active: true,
      consumable: false,
    }));
    const pick200 = suggestResourcePayment(bigPool, 200)!;
    const baseFrame = createContinuationFrame({
      frameId: "f-bench",
      sourceRef: { entityId: "src", generation: 0 },
      controllerSeat: 0,
      cardId: "SYN-00001",
      abilityId: "ab",
      steps: [
        {
          step: "choose_entities",
          bind: "x",
          seatIndex: 0,
          label: { en: "Pick 200" },
          min: 200,
          max: 200,
          candidateRefs: bigPool.map((p) => p.ref),
        },
      ],
    });
    const pausedPrompt = advanceContinuation(baseFrame, {
      state: {},
      executeOp: () => null,
      allocatePromptId: () => "p-bench",
    }).prompt;

    cases.push(
      await measureBenchCase(
        {
          id: "B2e",
          label: "Large-pool validation (500 pool, 200 pick x 25)",
          softWarnMs: 100,
          hardFailMs: 220,
          run: () => {
            for (let i = 0; i < 25; i++) {
              if (!validateResourcePayment(bigPool, pick200, 200)) {
                throw new Error("Payment validation failed");
              }
              const f = {
                ...baseFrame,
                bindings: {},
                waitingPrompt: pausedPrompt,
                waitingBind: "x",
              };
              if (!resumeContinuation(f, "p-bench", pick200)) {
                throw new Error("Continuation resume failed");
              }
            }
          },
        },
        multiplier,
      ),
    );
  }

  if (matchesFilter("B2f")) {
    const stackSteps = fx.seq(
      Array.from({ length: 120 }, () => [
        fx.op("step", {}, "b"),
        fx.when("b", [
          fx.chooseOption("opt", 0, { en: "Choose" }, [
            { id: "go", label: { en: "Go" } },
          ]),
          fx.op("after"),
        ]),
      ]).flat(),
    );
    let pid = 0;
    let totalOps = 0;
    cases.push(
      await measureBenchCase(
        {
          id: "B2f",
          label:
            "Multi-frame ContinuationStack (~480 steps, suspend/branch/resume x 20)",
          softWarnMs: 80,
          hardFailMs: 200,
          run: () => {
            totalOps = 0;
            const ctx = {
              state: { n: 0 },
              allocatePromptId: () => `p-${++pid}`,
              executeOp: (st: { n: number }, op: string) => {
                totalOps++;
                st.n++;
                return op === "step";
              },
            };
            for (let i = 0; i < 20; i++) {
              const stack = createContinuationStack();
              pushContinuationFrame(stack, {
                frameId: `f-${i}`,
                sourceRef: { entityId: "u1", generation: 1 },
                controllerSeat: 0,
                cardId: "C1",
                abilityId: "ab1",
                steps: stackSteps,
              });
              let step = advanceContinuationStack(stack, ctx, 2000);
              while (!step.done) {
                if (
                  !step.prompt ||
                  !resumeContinuationStack(stack, step.prompt.promptId, "go")
                ) {
                  throw new Error("ContinuationStack suspend/resume failed");
                }
                step = advanceContinuationStack(stack, ctx, 2000);
              }
            }
          },
          checkInvariant: () =>
            totalOps === 4800 ? null : `expected 4800 ops, got ${totalOps}`,
        },
        multiplier,
      ),
    );
  }

  if (matchesFilter("B2g")) {
    const seats = [0, 1, 2, 3].map((seatIndex) => ({
      seatIndex,
      eliminated: false,
      playerId: `p${seatIndex}`,
    }));
    const contributions: ContinuousContribution[] = [
      {
        statDeltas: { ap: 2, hp: 1 },
        keywords: [{ keyword: "guard" }],
        costDelta: -1,
      },
      {
        statDeltas: { ap: 1 },
        keywords: [{ keyword: "rush" }, { keyword: "guard" }],
        costDelta: 0,
      },
      {
        statDeltas: { hp: 3, shield: 1 },
        keywords: [{ keyword: "pierce", value: 2 }],
        costDelta: 1,
      },
    ];
    const childSteps = fx.seq(
      fx.chooseOption("m", 0, { en: "M" }, [{ id: "go", label: { en: "Go" } }]),
      fx.when("m", [fx.op("leaf")]),
    );
    let pid = 0;
    let drainedCount = 0;
    let mergedAp = 0;
    cases.push(
      await measureBenchCase(
        {
          id: "B2g",
          label:
            "Combined TriggerScheduler + ContinuationStack + Continuous merge",
          softWarnMs: 40,
          hardFailMs: 100,
          run: () => {
            drainedCount = 0;
            mergedAp = 0;
            const q = createTriggerQueue(["burst", "ordinary"]);
            const obs = Array.from({ length: 200 }, (_, idx) => ({
              dedupKey: `g-${idx}`,
              tier: idx % 3 === 0 ? "burst" : "ordinary",
              controllerSeat: idx % 4,
              sourceRef: { entityId: `u-${idx}`, generation: 0 },
              cardId: "C1",
              abilityId: "ab",
            }));
            enqueueTriggerBatch(q, "g-batch", obs);
            const stack = createContinuationStack();
            const ctx = {
              state: { n: 0 },
              allocatePromptId: () => `bg-${++pid}`,
              executeOp: (st: { n: number }) => {
                st.n++;
                return true;
              },
            };
            let settled = settleTriggerQueue(q, seats, 0);
            while (settled || q.pendingOrder) {
              if (!settled && q.pendingOrder) {
                settled = chooseTriggerOrder(q, q.pendingOrder.triggerIds[0]!);
              }
              if (!settled) break;
              pushContinuationFrame(stack, {
                frameId: settled.id,
                sourceRef: settled.sourceRef,
                controllerSeat: settled.controllerSeat,
                cardId: settled.cardId,
                abilityId: settled.abilityId,
                steps: childSteps,
              });
              let step = advanceContinuationStack(stack, ctx, 200);
              while (!step.done) {
                if (
                  !step.prompt ||
                  !resumeContinuationStack(stack, step.prompt.promptId, "go")
                ) {
                  throw new Error("B2g stack resume failed");
                }
                step = advanceContinuationStack(stack, ctx, 200);
              }
              const merged = mergeContinuousContributions(contributions);
              mergedAp = merged.statDeltas.ap ?? 0;
              completeRunningTrigger(q);
              drainedCount++;
              settled = settleTriggerQueue(q, seats, 0);
            }
          },
          checkInvariant: () =>
            drainedCount === 200 && mergedAp === 3
              ? null
              : `expected 200 triggers & ap=3, got ${drainedCount} / ${mergedAp}`,
        },
        multiplier,
      ),
    );
  }

  if (matchesFilter("B2h")) {
    const B2H_SHUFFLE_ITERS = 100;
    const B2H_RNG_ITERS = 2500;
    const deck52 = Array.from({ length: 52 }, (_, i) => i);
    const b2hSeeds = Array.from(
      { length: B2H_SHUFFLE_ITERS },
      (_, i) => `b2h-seed-${i}`,
    );
    let shuffleCount = 0;
    let rngCount = 0;
    let lastShuffleTop = -1;
    let lastRngValue = -1;
    let lastRngCounter = 0;

    cases.push(
      await measureBenchCase(
        {
          id: "B2h",
          label:
            "Deterministic RNG sha256FirstUint32 (52-card shuffle x100 + nextRngUint x2500)",
          softWarnMs: 25,
          hardFailMs: 60,
          run: () => {
            shuffleCount = 0;
            rngCount = 0;
            for (let i = 0; i < B2H_SHUFFLE_ITERS; i++) {
              const shuffled = shuffleDeterministic(
                deck52,
                b2hSeeds[i]!,
                "b2h-shuffle",
              );
              if (shuffled.length !== 52) {
                throw new Error("B2h shuffle length mismatch");
              }
              lastShuffleTop = shuffled[0]!;
              shuffleCount++;
            }
            let rngState: RngStreamState = createRngState(
              "b2h-rng-seed",
              "b2h-stream",
              0,
            );
            for (let i = 0; i < B2H_RNG_ITERS; i++) {
              const pick = nextRngUint(rngState, 1000);
              lastRngValue = pick.value;
              rngState = pick.state;
              rngCount++;
            }
            lastRngCounter = rngState.counter;
          },
          checkInvariant: () => {
            if (
              shuffleCount !== B2H_SHUFFLE_ITERS ||
              rngCount !== B2H_RNG_ITERS
            ) {
              return `expected ${B2H_SHUFFLE_ITERS}/${B2H_RNG_ITERS}, got ${shuffleCount}/${rngCount}`;
            }
            const verifyTop = shuffleDeterministic(
              deck52,
              b2hSeeds[B2H_SHUFFLE_ITERS - 1]!,
              "b2h-shuffle",
            )[0]!;
            if (lastShuffleTop !== verifyTop) {
              return `shuffle top mismatch: ${lastShuffleTop} !== ${verifyTop}`;
            }
            const replayPick = nextRngUint(
              createRngState("b2h-rng-seed", "b2h-stream", lastRngCounter - 1),
              1000,
            );
            if (replayPick.value !== lastRngValue) {
              return `RNG replay mismatch: ${lastRngValue} !== ${replayPick.value}`;
            }
            const preimage = `["tcg-sdk-rng-v1","b2h-rng-seed","b2h-stream",${lastRngCounter - 1}]`;
            const hexExpected =
              parseInt(sha256(preimage).slice(0, 8), 16) % 1000;
            if (
              lastRngCounter === B2H_RNG_ITERS &&
              lastRngValue !== hexExpected
            ) {
              return `sha256 hex parity mismatch: ${lastRngValue} !== ${hexExpected}`;
            }
            return null;
          },
        },
        multiplier,
      ),
    );
  }

  if (matchesFilter("B2i")) {
    const demoRulesPath = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      "../../../packs/demo-elements/dist/rules.es5.js",
    );
    const demoRulesSrc = fs.readFileSync(demoRulesPath, "utf8");
    const badSamples = Array.from(
      { length: 10 },
      (_, idx) =>
        `var step${idx} = 0;\nfunction bad${idx}(arr) { return Object.assign({}, { idx: ${idx}, ok: arr.includes(1) }); }\n`,
    );
    const badAsts = badSamples.map((src) => ({
      src,
      ast: acorn.parse(src, ES5_PARSE_OPTIONS),
    }));
    let astStmtCount = 0;
    let diagHits = 0;
    let lastSnippet: string | null = null;

    cases.push(
      await measureBenchCase(
        {
          id: "B2i",
          label:
            "parseAndValidateEs5 on demo-elements rules.es5.js + extractAstSnippet diagnostics x10",
          softWarnMs: 65,
          hardFailMs: 160,
          run: () => {
            const ast = parseAndValidateEs5(demoRulesSrc, acorn.parse, {
              label: "demo-elements",
            });
            astStmtCount = ast.body.length;
            diagHits = 0;
            for (let i = 0; i < badAsts.length; i++) {
              const entry = badAsts[i]!;
              const diag = diagnoseEs5RuntimeStdlib(entry.ast, {
                label: "b2i-probe",
                source: entry.src,
              });
              if (!diag.ok && diag.code === "ES5_STDLIB_FORBIDDEN") {
                diagHits++;
                lastSnippet = extractAstSnippet(entry.src, {
                  start: entry.src.indexOf("Object.assign"),
                  end: entry.src.indexOf("Object.assign") + 13,
                });
              }
            }
          },
          checkInvariant: () =>
            astStmtCount > 0 &&
            diagHits === 10 &&
            typeof lastSnippet === "string" &&
            lastSnippet.includes(">>>Object.assign<<<")
              ? null
              : `B2i failed: stmts=${astStmtCount}, diagHits=${diagHits}, snippet=${String(lastSnippet)}`,
        },
        multiplier,
      ),
    );
  }

  if (matchesFilter("B2j")) {
    const sdkW15 = await import("../src/index.js");
    const b2jResources = Array.from({ length: 24 }, (_, idx) => ({
      ref: { entityId: `b2j-res-${idx}`, generation: 0 },
      active: idx % 3 !== 0,
      consumable: idx % 4 === 0,
    }));
    const b2jFrames = Array.from({ length: 8 }, (_, idx) =>
      sdkW15.createContinuationFrame({
        frameId: `frame-${idx}`,
        sourceRef: { entityId: `b2j-u-${idx}`, generation: 0 },
        controllerSeat: 0,
        cardId: "B2J-1",
        abilityId: "main",
        steps: [],
      }),
    );
    const b2jSeats = Array.from({ length: 8 }, (_, seatIndex) => ({
      seatIndex,
      playerId: `b2j-p${seatIndex}`,
      eliminated: false,
    }));
    const b2jBaseWin = sdkW15.openPriorityWindow({
      windowId: "main",
      seats: b2jSeats,
      startSeat: 0,
      includeStart: true,
    });
    let b2jOps = 0;

    cases.push(
      await measureBenchCase(
        {
          id: "B2j",
          label:
            "Wave 15 partitionActiveResources(24) + removePrioritySeat + createContinuationStack/peek x1000",
          softWarnMs: 25,
          hardFailMs: 60,
          run: () => {
            b2jOps = 0;
            for (let i = 0; i < 1000; i++) {
              const part = sdkW15.partitionActiveResources(b2jResources);
              const win = { ...b2jBaseWin, order: b2jBaseWin.order.slice() };
              sdkW15.recordPriorityPass(win);
              const trimmed = sdkW15.removePrioritySeat(win, i & 7);
              const stack = sdkW15.createContinuationStack(b2jFrames);
              const top = sdkW15.peekContinuationFrame(stack);
              if (
                part.normal.length + part.consumable.length === 16 &&
                !trimmed.closed &&
                win.order.length === 7 &&
                top
              ) {
                b2jOps++;
              }
            }
          },
          checkInvariant: () => {
            if (b2jOps !== 1000) {
              return `Expected 1000 Wave 15 SDK ops, got ${b2jOps}`;
            }
            return null;
          },
        },
        multiplier,
      ),
    );
  }

  let tmpRoot: string | null = null;
  try {
    if (matchesFilter("B4a")) {
      tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "sdk-bench-2k-"));
      let clientPackBytes = 0;
      const packDir = path.join(tmpRoot, "pack");
      const outDir = path.join(tmpRoot, "dist");
      generateSyntheticStressPack({ packDir, cardCount: 2000 });
      cases.push(
        await measureBenchCase(
          {
            id: "B4a",
            label: "PackBuilder 2,000-card build (compact client-pack.json)",
            softWarnMs: 650,
            hardFailMs: 1100,
            warmupRuns: 2,
            samples: 5,
            run: async () => {
              const summary = await buildGamePack({ packDir, outDir });
              clientPackBytes = summary.clientPackBytes;
            },
            checkInvariant: () =>
              clientPackBytes > 0 && clientPackBytes <= 819200
                ? null
                : `client-pack.json ${clientPackBytes}B exceeds 819200B budget`,
          },
          multiplier,
        ),
      );
    }

    const report = {
      suite: "@tcg/sdk",
      nodeVersion: process.version,
      cases,
    };

    if (jsonMode) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      for (const c of cases) {
        console.log(
          `[${c.status.toUpperCase()}] ${c.id} ${c.label}: median=${c.medianMs}ms (soft=${c.softWarnMs}ms, hard=${c.hardFailMs}ms, p95=${c.p95Ms}ms, heap+=${c.peakHeapDeltaKB}KB)${c.details ? ` — ${c.details}` : ""}`,
        );
      }
    }

    const failed = cases.some(
      (c) => c.status === "fail" || (strictMode && c.status === "warn"),
    );
    if (failed) process.exitCode = 1;
    return report;
  } finally {
    if (tmpRoot) fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  await runSdkBenchmarks();
}
