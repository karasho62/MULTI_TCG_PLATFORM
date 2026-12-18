import os from "node:os";
import process from "node:process";

export type BenchStatus = "pass" | "warn" | "fail";

export type BenchCaseSpec = {
  id: string;
  name: string;
  softWarnMs: number;
  hardFailMs: number;
  warmupRuns?: number;
  samples?: number;
  fn: () => void | Promise<void>;
  check?: () => void | Record<string, number | string | boolean>;
};

export type BenchCaseResult = {
  id: string;
  name: string;
  status: BenchStatus;
  softWarnMs: number;
  hardFailMs: number;
  effectiveHardFailMs: number;
  minMs: number;
  medianMs: number;
  p95Ms: number;
  maxMs: number;
  peakHeapDeltaKB: number;
  metrics?: Record<string, number | string | boolean>;
  error?: string;
};

export type PerfSuiteReport = {
  suite: string;
  skipped: boolean;
  nodeVersion: string;
  cpuModel: string;
  multiplier: number;
  strict: boolean;
  cases: BenchCaseResult[];
};

export type BenchCliOptions = {
  skip: boolean;
  json: boolean;
  strict: boolean;
  filter: string | undefined;
  multiplier: number;
};

export function parseBenchCliOptions(
  argv: readonly string[] = process.argv.slice(2),
  env: Record<string, string | undefined> = process.env,
): BenchCliOptions {
  let skip = env.SKIP_PERF_BENCH === "1";
  let json = false;
  let strict = env.PERF_STRICT === "1";
  let filter: string | undefined;
  const rawMult = Number(env.PERF_BUDGET_MULTIPLIER ?? "1");
  const multiplier = Number.isFinite(rawMult) && rawMult > 0 ? rawMult : 1.0;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--skip") skip = true;
    else if (arg === "--json") json = true;
    else if (arg === "--strict") strict = true;
    else if (arg === "--filter" && i + 1 < argv.length) {
      filter = argv[++i];
    } else if (arg.startsWith("--filter=")) {
      filter = arg.slice("--filter=".length);
    }
  }
  return { skip, json, strict, filter, multiplier };
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil(sorted.length * p) - 1),
  );
  return sorted[idx]!;
}

export async function measureBenchCase(
  spec: BenchCaseSpec,
  multiplier = 1.0,
): Promise<BenchCaseResult> {
  const warmupRuns = spec.warmupRuns ?? 2;
  const sampleCount = Math.max(1, spec.samples ?? 5);
  const effectiveHardFailMs = round1(spec.hardFailMs * multiplier);
  const gc = (globalThis as { gc?: () => void }).gc;

  for (let i = 0; i < warmupRuns; i++) {
    await spec.fn();
  }

  const timings: number[] = [];
  let peakHeapDeltaKB = 0;
  for (let i = 0; i < sampleCount; i++) {
    gc?.();
    const beforeHeap = process.memoryUsage().heapUsed;
    const t0 = performance.now();
    await spec.fn();
    const elapsed = performance.now() - t0;
    const afterHeap = process.memoryUsage().heapUsed;
    const deltaKB = Math.max(0, (afterHeap - beforeHeap) / 1024);
    if (deltaKB > peakHeapDeltaKB) peakHeapDeltaKB = deltaKB;
    timings.push(elapsed);
  }

  timings.sort((a, b) => a - b);
  const minMs = round1(timings[0]!);
  const medianMs = round1(percentile(timings, 0.5));
  const p95Ms = round1(percentile(timings, 0.95));
  const maxMs = round1(timings[timings.length - 1]!);

  let metrics: Record<string, number | string | boolean> | undefined;
  let checkError: string | undefined;
  if (spec.check) {
    try {
      const res = spec.check();
      if (res && typeof res === "object") metrics = res;
    } catch (err) {
      checkError = err instanceof Error ? err.message : String(err);
    }
  }

  let status: BenchStatus = "pass";
  if (checkError !== undefined || medianMs > effectiveHardFailMs) {
    status = "fail";
  } else if (medianMs > spec.softWarnMs) {
    status = "warn";
  }

  const result: BenchCaseResult = {
    id: spec.id,
    name: spec.name,
    status,
    softWarnMs: spec.softWarnMs,
    hardFailMs: spec.hardFailMs,
    effectiveHardFailMs,
    minMs,
    medianMs,
    p95Ms,
    maxMs,
    peakHeapDeltaKB: round1(peakHeapDeltaKB),
  };
  if (metrics !== undefined) result.metrics = metrics;
  if (checkError !== undefined) result.error = checkError;
  return result;
}

export async function runPerfSuite(
  suite: string,
  cases: readonly BenchCaseSpec[],
): Promise<PerfSuiteReport> {
  const opts = parseBenchCliOptions();
  const cpuModel = os.cpus()[0]?.model ?? "unknown";
  if (opts.skip) {
    const skippedReport: PerfSuiteReport = {
      suite,
      skipped: true,
      nodeVersion: process.version,
      cpuModel,
      multiplier: opts.multiplier,
      strict: opts.strict,
      cases: [],
    };
    if (opts.json) {
      console.log(JSON.stringify(skippedReport));
    } else {
      console.log(`[bench:${suite}] skipped (SKIP_PERF_BENCH=1 / --skip)`);
    }
    return skippedReport;
  }

  const filtered = opts.filter
    ? cases.filter(
        (c) =>
          c.id.toLowerCase().includes(opts.filter!.toLowerCase()) ||
          c.name.toLowerCase().includes(opts.filter!.toLowerCase()),
      )
    : cases;

  const results: BenchCaseResult[] = [];
  let hasFail = false;
  let hasWarn = false;

  for (let i = 0; i < filtered.length; i++) {
    const r = await measureBenchCase(filtered[i]!, opts.multiplier);
    results.push(r);
    if (r.status === "fail") hasFail = true;
    if (r.status === "warn") hasWarn = true;
    if (process.env.GITHUB_ACTIONS === "true") {
      if (r.status === "fail") {
        console.error(
          `::error::[${suite}:${r.id}] ${r.name} failed (${r.medianMs}ms > ${r.effectiveHardFailMs}ms${r.error ? `; ${r.error}` : ""})`,
        );
      } else if (r.status === "warn") {
        console.warn(
          `::warning::[${suite}:${r.id}] ${r.name} soft-warn (${r.medianMs}ms > ${r.softWarnMs}ms)`,
        );
      }
    }
  }

  const report: PerfSuiteReport = {
    suite,
    skipped: false,
    nodeVersion: process.version,
    cpuModel,
    multiplier: opts.multiplier,
    strict: opts.strict,
    cases: results,
  };

  if (opts.json) {
    console.log(JSON.stringify(report));
  } else {
    console.log(
      `[bench:${suite}] node=${report.nodeVersion} cpu="${report.cpuModel}" multiplier=${opts.multiplier} strict=${opts.strict}`,
    );
    for (const r of results) {
      const extra = r.error ? ` err="${r.error}"` : "";
      console.log(
        `  ${r.status.toUpperCase().padEnd(4)} ${r.id} ${r.name}: median=${r.medianMs}ms (min=${r.minMs}ms p95=${r.p95Ms}ms heap=${r.peakHeapDeltaKB}KB budget=${r.softWarnMs}/${r.effectiveHardFailMs}ms)${extra}`,
      );
    }
  }

  if (hasFail || (opts.strict && hasWarn)) {
    process.exitCode = 1;
  }
  return report;
}
