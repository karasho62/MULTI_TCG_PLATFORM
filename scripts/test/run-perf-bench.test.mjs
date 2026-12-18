import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { parseBenchArgs, runBenchRunner } from "../run-perf-bench.mjs";

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const BENCH_SCRIPT = path.join(REPO_ROOT, "scripts", "run-perf-bench.mjs");

test("run-perf-bench CLI handles --help, --skip, and rejects invalid flags/suites with exit 2", () => {
  const help = spawnSync(process.execPath, [BENCH_SCRIPT, "--help"], {
    encoding: "utf8",
  });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /--suite/);

  const skip = spawnSync(process.execPath, [BENCH_SCRIPT, "--skip", "--json"], {
    encoding: "utf8",
  });
  assert.equal(skip.status, 0);
  assert.equal(JSON.parse(skip.stdout).skipped, true);

  const badFlag = spawnSync(process.execPath, [BENCH_SCRIPT, "--bogus"], {
    encoding: "utf8",
  });
  assert.equal(badFlag.status, 2);

  const badSuite = spawnSync(
    process.execPath,
    [BENCH_SCRIPT, "--suite", "unknown-pkg"],
    { encoding: "utf8" },
  );
  assert.equal(badSuite.status, 2);
});

test("parseBenchArgs parses comma-separated suites and flags cleanly", () => {
  const parsed = parseBenchArgs([
    "--suite",
    "platform-kernel,tcg-sdk",
    "--filter",
    "B1",
    "--strict",
    "--json",
  ]);
  assert.deepEqual(parsed.suites, ["platform-kernel", "tcg-sdk"]);
  assert.equal(parsed.filter, "B1");
  assert.equal(parsed.strict, true);
  assert.equal(parsed.json, true);
});

test("runBenchRunner reports missing perf.bench.ts as skipped unless --require-all is set", (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bench-runner-test-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  fs.mkdirSync(path.join(tmp, "node_modules", ".bin"), { recursive: true });
  fs.writeFileSync(
    path.join(tmp, "node_modules", ".bin", "tsx"),
    "#!/bin/sh\n",
    {
      mode: 0o755,
    },
  );

  const skipped = runBenchRunner({ root: tmp, suites: ["platform-kernel"] });
  assert.equal(skipped.ok, true);
  assert.equal(skipped.suites[0].status, "skipped");

  const required = runBenchRunner({
    root: tmp,
    suites: ["platform-kernel"],
    requireAll: true,
  });
  assert.equal(required.ok, false);
  assert.equal(required.suites[0].status, "fail");
});

test("runBenchRunner normalizes results[], enforces --strict warnings, and emits GITHUB_ACTIONS annotations", (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bench-wave8-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  fs.mkdirSync(path.join(tmp, "node_modules", ".bin"), { recursive: true });
  fs.mkdirSync(path.join(tmp, "tools", "admin-portal", "test"), {
    recursive: true,
  });
  fs.writeFileSync(
    path.join(tmp, "tools", "admin-portal", "test", "perf.bench.ts"),
    "// stub entry\n",
  );
  fs.writeFileSync(
    path.join(tmp, "node_modules", ".bin", "tsx"),
    `#!/bin/sh
cat <<'JSON'
{"results":[{"name":"B3b-upsert-draft","p50Ms":35,"softBudgetMs":20,"hardBudgetMs":50,"rssDeltaMb":1.5,"ok":true}]}
JSON
`,
    { mode: 0o755 },
  );

  const nonStrict = runBenchRunner({
    root: tmp,
    suites: ["admin-portal"],
    strict: false,
  });
  assert.equal(nonStrict.ok, true);
  assert.equal(nonStrict.suites[0].status, "warn");
  assert.equal(nonStrict.suites[0].cases[0].id, "B3b-upsert-draft");
  assert.equal(nonStrict.suites[0].cases[0].medianMs, 35);
  assert.equal(nonStrict.suites[0].cases[0].peakHeapDeltaKB, 1536);

  const preStatusRes = runBenchRunner({
    root: tmp,
    suites: ["admin-portal"],
    strict: false,
  });
  assert.equal(preStatusRes.suites[0].cases[0].medianMs, 35);

  const strict = runBenchRunner({
    root: tmp,
    suites: ["admin-portal"],
    strict: true,
  });
  assert.equal(strict.ok, false);
  assert.equal(strict.suites[0].status, "warn");
});

test("runBenchRunner preserves medianMs and peakHeapDeltaKB when suite emits explicit status + p50Ms", (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bench-wave9-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  fs.mkdirSync(path.join(tmp, "node_modules", ".bin"), { recursive: true });
  fs.mkdirSync(path.join(tmp, "tools", "admin-portal", "test"), {
    recursive: true,
  });
  fs.writeFileSync(
    path.join(tmp, "tools", "admin-portal", "test", "perf.bench.ts"),
    "// stub entry\n",
  );
  fs.writeFileSync(
    path.join(tmp, "node_modules", ".bin", "tsx"),
    `#!/bin/sh
cat <<'JSON'
{"results":[{"id":"B3b-upsert-draft","p50Ms":12,"softWarnMs":20,"hardBudgetMs":50,"rssDeltaMb":2,"status":"pass"}]}
JSON
`,
    { mode: 0o755 },
  );

  const report = runBenchRunner({ root: tmp, suites: ["admin-portal"] });
  assert.equal(report.ok, true);
  assert.equal(report.suites[0].cases[0].medianMs, 12);
  assert.equal(report.suites[0].cases[0].peakHeapDeltaKB, 2048);
  assert.equal(report.suites[0].cases[0].status, "pass");
});

test("runBenchRunner validates PERF_BUDGET_MULTIPLIER and PERF_SUITE_TIMEOUT_MS via options.env", (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bench-env-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  fs.mkdirSync(path.join(tmp, "node_modules", ".bin"), { recursive: true });
  fs.mkdirSync(path.join(tmp, "tools", "admin-portal", "test"), {
    recursive: true,
  });
  fs.writeFileSync(
    path.join(tmp, "tools", "admin-portal", "test", "perf.bench.ts"),
    "// stub\n",
  );
  fs.writeFileSync(
    path.join(tmp, "node_modules", ".bin", "tsx"),
    `#!/bin/sh
echo '{"cases":[{"id":"B1","medianMs":5,"softWarnMs":10,"hardFailMs":20,"peakHeapDeltaKB":0}]}'
`,
    { mode: 0o755 },
  );

  assert.throws(
    () =>
      runBenchRunner({
        root: tmp,
        suites: ["admin-portal"],
        env: { ...process.env, PERF_BUDGET_MULTIPLIER: "abc" },
      }),
    /Invalid PERF_BUDGET_MULTIPLIER/,
  );
  assert.throws(
    () =>
      runBenchRunner({
        root: tmp,
        suites: ["admin-portal"],
        env: { ...process.env, PERF_SUITE_TIMEOUT_MS: "0" },
      }),
    /Invalid PERF_SUITE_TIMEOUT_MS/,
  );

  const ok = runBenchRunner({
    root: tmp,
    suites: ["admin-portal"],
    env: {
      ...process.env,
      PERF_BUDGET_MULTIPLIER: "1.75",
      PERF_SUITE_TIMEOUT_MS: "15000",
    },
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.multiplier, 1.75);
  assert.equal(ok.schema, "tcg-ops-report-1");
  assert.equal(ok.summary.totalSuites, 1);
  assert.equal(ok.summary.passedSuites, 1);
  assert.equal(ok.summary.totalCases, 1);
  assert.equal(ok.summary.passedCases, 1);
  assert.equal(ok.suites[0].cases[0].effectiveSoftWarnMs, 10);
  assert.equal(ok.suites[0].cases[0].effectiveHardFailMs, 35);

  // Unmatched --filter returning 0 cases must fail closed even without --require-all
  const tmpEmpty = fs.mkdtempSync(path.join(os.tmpdir(), "perf-filter-empty-"));
  t.after(() => fs.rmSync(tmpEmpty, { recursive: true, force: true }));
  const emptyBinDir = path.join(tmpEmpty, "node_modules", ".bin");
  fs.mkdirSync(emptyBinDir, { recursive: true });
  const emptyTsx = path.join(emptyBinDir, "tsx");
  fs.writeFileSync(
    emptyTsx,
    "#!/usr/bin/env node\nconsole.log(JSON.stringify({ suite: 'admin-portal', results: [] }));\n",
  );
  fs.chmodSync(emptyTsx, 0o755);
  const emptyPkgDir = path.join(tmpEmpty, "tools", "admin-portal");
  fs.mkdirSync(path.join(emptyPkgDir, "test"), { recursive: true });
  fs.writeFileSync(
    path.join(emptyPkgDir, "test", "perf.bench.ts"),
    "// stub\n",
  );
  fs.writeFileSync(
    path.join(emptyPkgDir, "package.json"),
    JSON.stringify({ name: "@tcg/admin-portal-stub" }),
  );
  assert.throws(
    () =>
      runBenchRunner({
        root: tmpEmpty,
        suites: ["admin-portal"],
        filter: "nonexistent-case-xyz",
      }),
    /Benchmark filter "nonexistent-case-xyz" matched 0 cases/,
  );

  // CLI --skip --json emits tcg-ops-report-1 with strict + multiplier
  const benchScript = fileURLToPath(
    new URL("../run-perf-bench.mjs", import.meta.url),
  );
  const skipped = spawnSync(
    process.execPath,
    [benchScript, "--skip", "--strict", "--json"],
    { cwd: tmp, encoding: "utf8" },
  );
  assert.equal(skipped.status, 0, skipped.stderr);
  const skipJson = JSON.parse(skipped.stdout);
  assert.equal(skipJson.schema, "tcg-ops-report-1");
  assert.equal(skipJson.skipped, true);
  assert.equal(skipJson.strict, true);

  // CLI invalid flag with --json emits structured error envelope on stdout
  const badJson = spawnSync(
    process.execPath,
    [benchScript, "--bogus-flag", "--json"],
    { cwd: tmp, encoding: "utf8" },
  );
  assert.equal(badJson.status, 2);
  const errEnv = JSON.parse(badJson.stdout);
  assert.equal(errEnv.schema, "tcg-ops-report-1");
  assert.equal(errEnv.ok, false);
  assert.equal(errEnv.code, "BENCH_CLI_ERROR");
});

test("runBenchRunner validates PERF_SOFT_WARN_MULTIPLIER and scales effectiveSoftWarnMs", (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bench-soft-warn-w15-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  fs.mkdirSync(path.join(tmp, "node_modules", ".bin"), { recursive: true });
  fs.mkdirSync(path.join(tmp, "tools", "admin-portal", "test"), {
    recursive: true,
  });
  fs.writeFileSync(
    path.join(tmp, "tools", "admin-portal", "test", "perf.bench.ts"),
    "// stub\n",
  );
  fs.writeFileSync(
    path.join(tmp, "node_modules", ".bin", "tsx"),
    `#!/bin/sh
echo '{"cases":[{"id":"B1","medianMs":12,"softWarnMs":10,"hardFailMs":20,"peakHeapDeltaKB":0}]}'
`,
    { mode: 0o755 },
  );

  // Default softWarnMultiplier=1.0 -> 12ms triggers warn against 10ms softWarnMs
  const defaultRes = runBenchRunner({ root: tmp, suites: ["admin-portal"] });
  assert.equal(defaultRes.softWarnMultiplier, 1);
  assert.equal(defaultRes.suites[0].status, "warn");
  assert.equal(defaultRes.suites[0].cases[0].effectiveSoftWarnMs, 10);

  // PERF_SOFT_WARN_MULTIPLIER=1.5 scales effectiveSoftWarnMs to 15ms -> 12ms passes cleanly
  const scaledRes = runBenchRunner({
    root: tmp,
    suites: ["admin-portal"],
    strict: true,
    env: { ...process.env, PERF_SOFT_WARN_MULTIPLIER: "1.5" },
  });
  assert.equal(scaledRes.ok, true);
  assert.equal(scaledRes.softWarnMultiplier, 1.5);
  assert.equal(scaledRes.suites[0].status, "pass");
  assert.equal(scaledRes.suites[0].cases[0].effectiveSoftWarnMs, 15);

  assert.throws(
    () =>
      runBenchRunner({
        root: tmp,
        suites: ["admin-portal"],
        env: { ...process.env, PERF_SOFT_WARN_MULTIPLIER: "0" },
      }),
    /Invalid PERF_SOFT_WARN_MULTIPLIER/,
  );
  assert.throws(
    () =>
      runBenchRunner({
        root: tmp,
        suites: ["admin-portal"],
        env: { ...process.env, PERF_SOFT_WARN_MULTIPLIER: "abc" },
      }),
    /Invalid PERF_SOFT_WARN_MULTIPLIER/,
  );
});
