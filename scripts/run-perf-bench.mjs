#!/usr/bin/env node
/**
 * Runs Wave 7 workspace performance benchmarks (`perf.bench.ts`) across
 * platform-kernel, tcg-sdk, nakama-server, and admin-portal with median-based
 * soft-warn / hard-fail CI reporting.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);

export const BENCH_SUITES = [
  {
    name: "platform-kernel",
    entry: "packages/platform-kernel/test/perf.bench.ts",
  },
  { name: "tcg-sdk", entry: "packages/tcg-sdk/test/perf.bench.ts" },
  { name: "nakama-server", entry: "nakama-server/test/perf.bench.ts" },
  { name: "admin-portal", entry: "tools/admin-portal/test/perf.bench.ts" },
];

export function resolveBudgetMultiplier(env = process.env) {
  const raw = env?.PERF_BUDGET_MULTIPLIER;
  if (raw === undefined || raw === null || String(raw).trim() === "") {
    return 1.0;
  }
  const num = Number(String(raw).trim());
  if (!Number.isFinite(num) || num <= 0) {
    throw new Error(
      `Invalid PERF_BUDGET_MULTIPLIER "${String(raw)}": expected positive finite number > 0`,
    );
  }
  return num;
}

export function resolveSoftWarnMultiplier(env = process.env) {
  const raw = env?.PERF_SOFT_WARN_MULTIPLIER;
  if (raw === undefined || raw === null || String(raw).trim() === "") {
    return 1.0;
  }
  const num = Number(String(raw).trim());
  if (!Number.isFinite(num) || num <= 0) {
    throw new Error(
      `Invalid PERF_SOFT_WARN_MULTIPLIER "${String(raw)}": expected positive finite number > 0`,
    );
  }
  return num;
}

export function resolveSuiteTimeoutMs(env = process.env) {
  const raw = env?.PERF_SUITE_TIMEOUT_MS;
  if (raw === undefined || raw === null || String(raw).trim() === "") {
    return 120_000;
  }
  const trimmed = String(raw).trim();
  const num = Number(trimmed);
  if (!/^\d+$/.test(trimmed) || !Number.isSafeInteger(num) || num <= 0) {
    throw new Error(
      `Invalid PERF_SUITE_TIMEOUT_MS "${String(raw)}": expected positive integer milliseconds`,
    );
  }
  return num;
}

export function parseBenchArgs(argv, env = process.env) {
  const opts = {
    help: false,
    json: false,
    strict: env.PERF_STRICT === "1",
    skip: env.SKIP_PERF_BENCH === "1",
    requireAll: false,
    filter: null,
    suites: [],
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") opts.help = true;
    else if (arg === "--json") opts.json = true;
    else if (arg === "--strict") opts.strict = true;
    else if (arg === "--skip") opts.skip = true;
    else if (arg === "--require-all") opts.requireAll = true;
    else if (arg === "--suite" || arg === "--filter") {
      const val = argv[++i];
      if (!val || val.startsWith("-")) {
        throw new Error(`Missing value for ${arg}`);
      }
      if (arg === "--suite") {
        opts.suites.push(
          ...val
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean),
        );
      } else {
        opts.filter = val;
      }
    } else if (arg.startsWith("--suite=")) {
      opts.suites.push(
        ...arg
          .slice(8)
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
      );
    } else if (arg.startsWith("--filter=")) {
      opts.filter = arg.slice(9);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  const known = new Set(BENCH_SUITES.map((s) => s.name));
  for (const s of opts.suites) {
    if (!known.has(s)) {
      throw new Error(
        `Unknown suite '${s}'. Expected one of: ${[...known].join(", ")}`,
      );
    }
  }
  if (!opts.help && !opts.skip) {
    resolveBudgetMultiplier(env);
    resolveSoftWarnMultiplier(env);
    resolveSuiteTimeoutMs(env);
  }
  return opts;
}

function parseJsonReport(stdout) {
  const trimmed = (stdout || "").trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    const lines = trimmed.split(/\r?\n/).reverse();
    for (const line of lines) {
      if (!line.trim().startsWith("{")) continue;
      try {
        return JSON.parse(line);
      } catch {
        /* continue searching */
      }
    }
    return null;
  }
}

export function runBenchRunner(options = {}) {
  const root = path.resolve(options.root || DEFAULT_ROOT);
  const env = options.env || process.env;
  const multiplier = resolveBudgetMultiplier(env);
  const softWarnMultiplier = resolveSoftWarnMultiplier(env);
  const timeoutMs = resolveSuiteTimeoutMs(env);
  const selected =
    options.suites && options.suites.length > 0
      ? BENCH_SUITES.filter((s) => options.suites.includes(s.name))
      : BENCH_SUITES;
  const tsxBin = path.join(root, "node_modules", ".bin", "tsx");
  if (!fs.existsSync(tsxBin)) {
    throw new Error(`tsx binary not found at ${tsxBin}`);
  }

  const results = [];
  let hasFail = false;
  let hasWarn = false;
  let matchedCases = 0;

  for (const suite of selected) {
    const entryAbs = path.join(root, suite.entry);
    if (!fs.existsSync(entryAbs)) {
      if (options.requireAll) {
        hasFail = true;
        results.push({
          suite: suite.name,
          status: "fail",
          error: `Missing benchmark file: ${suite.entry}`,
          cases: [],
        });
      } else {
        results.push({
          suite: suite.name,
          status: "skipped",
          reason: `Missing ${suite.entry}`,
          cases: [],
        });
      }
      continue;
    }

    const args = ["--expose-gc", entryAbs, "--json"];
    if (options.filter) args.push("--filter", options.filter);
    if (options.strict) args.push("--strict");

    const proc = spawnSync(tsxBin, args, {
      cwd: root,
      encoding: "utf8",
      env,
      timeout: timeoutMs,
    });

    const parsed = parseJsonReport(proc.stdout);
    const rawCases = Array.isArray(parsed?.cases)
      ? parsed.cases
      : Array.isArray(parsed?.results)
        ? parsed.results
        : [];
    const cases = rawCases.map((c) => {
      const medianMs = c?.medianMs ?? c?.p50Ms ?? 0;
      const softWarnMs = c?.softWarnMs ?? c?.softBudgetMs ?? 0;
      const hardFailMs = c?.hardFailMs ?? c?.hardBudgetMs ?? 0;
      const effectiveSoftWarnMs =
        c?.effectiveSoftWarnMs ??
        (softWarnMs > 0
          ? Number((softWarnMs * softWarnMultiplier).toFixed(3))
          : 0);
      const effectiveHardFailMs =
        c?.effectiveHardFailMs ??
        (hardFailMs > 0 ? Number((hardFailMs * multiplier).toFixed(3)) : 0);
      const peakHeapDeltaKB =
        c?.peakHeapDeltaKB ??
        (typeof c?.rssDeltaMb === "number"
          ? Math.round(c.rssDeltaMb * 1024)
          : 0);
      if (c && typeof c.status === "string") {
        return {
          ...c,
          id: c?.id || c?.name,
          medianMs,
          softWarnMs,
          hardFailMs,
          effectiveSoftWarnMs,
          effectiveHardFailMs,
          peakHeapDeltaKB,
        };
      }
      const failed =
        c?.ok === false ||
        (effectiveHardFailMs > 0 && medianMs > effectiveHardFailMs);
      const warned =
        !failed && effectiveSoftWarnMs > 0 && medianMs > effectiveSoftWarnMs;
      return {
        ...c,
        id: c?.id || c?.name,
        medianMs,
        softWarnMs,
        hardFailMs,
        effectiveSoftWarnMs,
        effectiveHardFailMs,
        peakHeapDeltaKB,
        status: failed ? "fail" : warned ? "warn" : "pass",
      };
    });
    matchedCases += cases.length;
    const suiteWarn = cases.some((c) => c.status === "warn");
    const suiteFail =
      proc.error ||
      proc.status !== 0 ||
      !parsed ||
      cases.some((c) => c.status === "fail");
    if (suiteWarn) hasWarn = true;
    if (suiteFail) hasFail = true;

    results.push({
      suite: suite.name,
      status: suiteFail ? "fail" : suiteWarn ? "warn" : "pass",
      exitCode: proc.status,
      ...(proc.error ? { error: proc.error.message } : {}),
      ...(proc.status !== 0 && !parsed
        ? { stderr: (proc.stderr || proc.stdout || "").trim() }
        : {}),
      cases,
    });
  }

  if (options.filter && matchedCases === 0) {
    throw new Error(
      `Benchmark filter "${options.filter}" matched 0 cases across selected suite(s)`,
    );
  }

  const failures = [];
  let passedCases = 0;
  let warnedCases = 0;
  let failedCases = 0;
  let passedSuites = 0;
  let warnedSuites = 0;
  let skippedSuites = 0;
  let failedSuites = 0;
  for (const s of results) {
    if (s.status === "skipped") skippedSuites++;
    else if (s.status === "fail") {
      failedSuites++;
      if (s.error || s.stderr) {
        failures.push({
          suite: s.suite,
          id: null,
          reason: s.error || s.stderr,
        });
      }
    } else if (s.status === "warn") warnedSuites++;
    else passedSuites++;

    for (const c of s.cases || []) {
      if (c.status === "fail") {
        failedCases++;
        failures.push({
          suite: s.suite,
          id: c.id || c.name || "unknown",
          reason: `median=${c.medianMs}ms > hard=${c.effectiveHardFailMs}ms`,
          medianMs: c.medianMs,
          effectiveHardFailMs: c.effectiveHardFailMs,
        });
      } else if (c.status === "warn") {
        warnedCases++;
      } else {
        passedCases++;
      }
    }
  }

  const ok = !hasFail && (!options.strict || !hasWarn);
  return {
    schema: "tcg-ops-report-1",
    ok,
    strict: options.strict === true,
    multiplier,
    softWarnMultiplier,
    summary: {
      totalSuites: results.length,
      passedSuites,
      warnedSuites,
      skippedSuites,
      failedSuites,
      totalCases: passedCases + warnedCases + failedCases,
      passedCases,
      warnedCases,
      failedCases,
      failures,
    },
    suites: results,
  };
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

function emitBenchJsonError(jsonEnabled, code, err) {
  const message = String(err?.message || err);
  console.error(`${code}: ${message}`);
  if (jsonEnabled) {
    console.log(
      JSON.stringify({
        schema: "tcg-ops-report-1",
        ok: false,
        code,
        error: message,
      }),
    );
  }
}

if (isMain) {
  const rawArgv = process.argv.slice(2);
  const wantJson = rawArgv.includes("--json");
  let opts;
  try {
    opts = parseBenchArgs(rawArgv);
  } catch (err) {
    emitBenchJsonError(wantJson, "BENCH_CLI_ERROR", err);
    process.exit(2);
  }

  if (opts.help) {
    console.log(
      "Usage: node scripts/run-perf-bench.mjs [--suite <names>] [--filter <pattern>] [--strict] [--require-all] [--json] [--skip] [--help]\n" +
        "Runs workspace performance benchmarks (`perf.bench.ts`) with median sampling and soft-warn / hard-fail gates.",
    );
    process.exit(0);
  }

  if (opts.skip) {
    let multiplier = 1;
    try {
      multiplier = resolveBudgetMultiplier(process.env);
    } catch {
      multiplier = 1;
    }
    const skipped = {
      schema: "tcg-ops-report-1",
      ok: true,
      skipped: true,
      strict: opts.strict === true,
      multiplier,
      suites: [],
    };
    if (opts.json) console.log(JSON.stringify(skipped));
    else console.log("⏭ Skipping performance benchmarks (SKIP_PERF_BENCH=1)");
    process.exit(0);
  }

  try {
    const report = runBenchRunner(opts);
    if (opts.json) {
      if (process.env.GITHUB_ACTIONS === "true") {
        for (const s of report.suites) {
          for (const c of s.cases) {
            const line = `${c.id || c.name}: median=${c.medianMs}ms (soft<=${c.effectiveSoftWarnMs}ms, hard<=${c.effectiveHardFailMs}ms, heap=${c.peakHeapDeltaKB}KB) -> ${c.status}`;
            if (c.status === "warn")
              console.error(`::warning::${s.suite} ${line}`);
            if (c.status === "fail")
              console.error(`::error::${s.suite} ${line}`);
          }
        }
      }
      console.log(JSON.stringify(report, null, 2));
    } else {
      for (const s of report.suites) {
        if (s.status === "skipped") {
          console.log(`- ${s.suite}: skipped (${s.reason})`);
          continue;
        }
        console.log(`Suite: ${s.suite} [${s.status.toUpperCase()}]`);
        if (s.error || s.stderr) {
          console.error(`  error: ${s.error || s.stderr}`);
        }
        for (const c of s.cases) {
          const line = `  ${c.id || c.name}: median=${c.medianMs}ms (soft<=${c.effectiveSoftWarnMs}ms, hard<=${c.effectiveHardFailMs}ms, heap=${c.peakHeapDeltaKB}KB) -> ${c.status}`;
          console.log(line);
          if (process.env.GITHUB_ACTIONS === "true") {
            if (c.status === "warn")
              console.log(`::warning::${s.suite} ${line}`);
            if (c.status === "fail") console.log(`::error::${s.suite} ${line}`);
          }
        }
      }
    }
    if (!report.ok) process.exitCode = 1;
  } catch (err) {
    emitBenchJsonError(opts.json, "BENCH_RUNNER_ERROR", err);
    process.exitCode = 1;
  }
}
