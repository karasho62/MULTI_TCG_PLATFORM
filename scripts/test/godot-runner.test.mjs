import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL, fileURLToPath } from "node:url";
import { findGodotBinary, needsGodotImport } from "../godot-runner.mjs";

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const RUNNER_URL = pathToFileURL(
  path.join(REPO_ROOT, "scripts", "godot-runner.mjs"),
).href;

function makeStubExecutable(filePath, scriptBody) {
  fs.writeFileSync(filePath, `#!/bin/sh\n${scriptBody}\n`, { mode: 0o755 });
}

function makeFakeProject(dir) {
  fs.mkdirSync(path.join(dir, ".godot"), { recursive: true });
  fs.writeFileSync(path.join(dir, "project.godot"), "[application]\n");
  fs.writeFileSync(path.join(dir, "main.gd"), "extends Node\n");
  return dir;
}

test("findGodotBinary accepts 4.3 stub and skips incompatible or directory GODOT_BIN", (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "godot-find-test-"));
  const prevBin = process.env.GODOT_BIN;
  t.after(() => {
    if (prevBin === undefined) delete process.env.GODOT_BIN;
    else process.env.GODOT_BIN = prevBin;
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  const okBin = path.join(tmp, "godot43");
  makeStubExecutable(okBin, 'echo "4.3.stable.official.77dcf97d8"');
  process.env.GODOT_BIN = okBin;
  const found = findGodotBinary();
  assert.equal(found?.bin, okBin);
  assert.equal(found?.version, "4.3.stable.official.77dcf97d8");

  const dirBin = path.join(tmp, "Godot.app");
  fs.mkdirSync(dirBin);
  process.env.GODOT_BIN = dirBin;
  const fromDir = findGodotBinary();
  assert.notEqual(fromDir?.bin, dirBin);
});

test("needsGodotImport detects missing cache, fresh cache, newer .gd input, and GODOT_FORCE_IMPORT", (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "godot-import-test-"));
  const prevForce = process.env.GODOT_FORCE_IMPORT;
  t.after(() => {
    if (prevForce === undefined) delete process.env.GODOT_FORCE_IMPORT;
    else process.env.GODOT_FORCE_IMPORT = prevForce;
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  const proj = makeFakeProject(path.join(tmp, "proj"));
  assert.equal(needsGodotImport(proj), true);

  const classCache = path.join(proj, ".godot", "global_script_class_cache.cfg");
  const uidCache = path.join(proj, ".godot", "uid_cache.bin");
  fs.writeFileSync(classCache, "list=[]\n");
  fs.writeFileSync(uidCache, "uid");
  const nowSec = Math.floor(Date.now() / 1000);
  fs.utimesSync(path.join(proj, "project.godot"), nowSec - 20, nowSec - 20);
  fs.utimesSync(path.join(proj, "main.gd"), nowSec - 20, nowSec - 20);
  fs.utimesSync(classCache, nowSec - 10, nowSec - 10);
  fs.utimesSync(uidCache, nowSec - 10, nowSec - 10);
  assert.equal(needsGodotImport(proj), false);

  fs.utimesSync(path.join(proj, "main.gd"), nowSec, nowSec);
  assert.equal(needsGodotImport(proj), true);

  fs.utimesSync(path.join(proj, "main.gd"), nowSec - 20, nowSec - 20);
  process.env.GODOT_FORCE_IMPORT = "1";
  assert.equal(needsGodotImport(proj), true);
});

test("runGodotScript validates arguments, skips up-to-date import, and catches SCRIPT ERROR / failures", (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "godot-run-test-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const proj = makeFakeProject(path.join(tmp, "proj"));
  const classCache = path.join(proj, ".godot", "global_script_class_cache.cfg");
  const uidCache = path.join(proj, ".godot", "uid_cache.bin");
  fs.writeFileSync(classCache, "list=[]\n");
  fs.writeFileSync(uidCache, "uid");
  const nowSec = Math.floor(Date.now() / 1000);
  fs.utimesSync(path.join(proj, "project.godot"), nowSec - 20, nowSec - 20);
  fs.utimesSync(path.join(proj, "main.gd"), nowSec - 20, nowSec - 20);
  fs.utimesSync(classCache, nowSec - 5, nowSec - 5);
  fs.utimesSync(uidCache, nowSec - 5, nowSec - 5);

  const marker = path.join(tmp, "import-ran");
  const stubBin = path.join(tmp, "godot-stub");
  makeStubExecutable(
    stubBin,
    `
case "$*" in
  *"--version"*)
    echo "4.3.stable.official.77dcf97d8"
    exit 0
    ;;
  *"--import"*)
    touch "${marker}"
    exit 0
    ;;
esac
if [ "$GODOT_STUB_MODE" = "script_err" ]; then
  echo "SCRIPT ERROR: bad script"
  echo "Passed assertions: 5, Failed: 0"
  echo "=== ALL OK ==="
  exit 0
fi
if [ "$GODOT_STUB_MODE" = "sleep" ]; then
  sleep 2
  exit 0
fi
echo "Passed assertions: 12, Failed: 0"
echo "=== ALL OK ==="
exit 0
`,
  );

  const runHelper = (code, extraEnv = {}) =>
    spawnSync(process.execPath, ["--input-type=module", "-e", code], {
      encoding: "utf8",
      env: { ...process.env, GODOT_BIN: stubBin, ...extraEnv },
    });

  const passRes = runHelper(
    `import { runGodotScript } from ${JSON.stringify(RUNNER_URL)};
     runGodotScript({ scriptResPath: "res://tests/run.gd", expectedBanner: "=== ALL OK ===", suiteName: "TestSuite", projectDir: ${JSON.stringify(proj)} });`,
  );
  assert.equal(passRes.status, 0, passRes.stderr);
  assert.match(passRes.stdout, /Skipping Godot --import/);
  assert.equal(fs.existsSync(marker), false);

  const scriptErrRes = runHelper(
    `import { runGodotScript } from ${JSON.stringify(RUNNER_URL)};
     runGodotScript({ scriptResPath: "res://tests/run.gd", expectedBanner: "=== ALL OK ===", suiteName: "TestSuite", projectDir: ${JSON.stringify(proj)} });`,
    { GODOT_STUB_MODE: "script_err" },
  );
  assert.notEqual(scriptErrRes.status, 0);

  const badPathRes = runHelper(
    `import { runGodotScript } from ${JSON.stringify(RUNNER_URL)};
     runGodotScript({ scriptResPath: "/abs/bad.gd", expectedBanner: "OK", suiteName: "TestSuite", projectDir: ${JSON.stringify(proj)} });`,
  );
  assert.notEqual(badPathRes.status, 0);
  assert.match(badPathRes.stderr, /Invalid Godot script path/);

  const timeoutRes = runHelper(
    `import { runGodotScript } from ${JSON.stringify(RUNNER_URL)};
     runGodotScript({ scriptResPath: "res://tests/run.gd", expectedBanner: "=== ALL OK ===", suiteName: "TestSuite", timeoutMs: 150, projectDir: ${JSON.stringify(proj)} });`,
    { GODOT_STUB_MODE: "sleep" },
  );
  assert.notEqual(timeoutRes.status, 0);
  assert.match(timeoutRes.stderr, /timed out/);
});

test("resolveNakamaHttpUrl and GODOT_LOG_FILE enforce bounds, symlink safety, and timeout flushing", (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "godot-wave8-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const proj = makeFakeProject(path.join(tmp, "proj"));
  const classCache = path.join(proj, ".godot", "global_script_class_cache.cfg");
  const uidCache = path.join(proj, ".godot", "uid_cache.bin");
  fs.writeFileSync(classCache, "list=[]\n");
  fs.writeFileSync(uidCache, "uid");
  const nowSec = Math.floor(Date.now() / 1000);
  fs.utimesSync(path.join(proj, "project.godot"), nowSec - 20, nowSec - 20);
  fs.utimesSync(path.join(proj, "main.gd"), nowSec - 20, nowSec - 20);
  fs.utimesSync(classCache, nowSec - 5, nowSec - 5);
  fs.utimesSync(uidCache, nowSec - 5, nowSec - 5);

  const stubBin = path.join(tmp, "godot-stub");
  makeStubExecutable(
    stubBin,
    `
case "$*" in
  *"--version"*)
    echo "4.3.stable.official.77dcf97d8"
    exit 0
    ;;
esac
echo "NAKAMA_URL=$NAKAMA_HTTP_URL"
if [ "$GODOT_STUB_MODE" = "timeout_after_print" ]; then
  sleep 2
  exit 0
fi
echo "Passed assertions: 3, Failed: 0"
echo "=== ALL OK ==="
exit 0
`,
  );

  const logOut = path.join(tmp, "logs", "godot.log");
  const portRun = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import { resolveNakamaHttpUrl, runGodotScript } from ${JSON.stringify(RUNNER_URL)};
       if (resolveNakamaHttpUrl({ NAKAMA_HTTP_URL: "http://127.0.0.1:9999", NAKAMA_HTTP_PORT: "7350" }) !== "http://127.0.0.1:9999") throw new Error("precedence mismatch");
       runGodotScript({ scriptResPath: "res://tests/run.gd", expectedBanner: "=== ALL OK ===", suiteName: "TestSuite", projectDir: ${JSON.stringify(proj)} });`,
    ],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        GODOT_BIN: stubBin,
        NAKAMA_HTTP_PORT: "41234",
        GODOT_LOG_FILE: logOut,
      },
    },
  );
  assert.equal(portRun.status, 0, portRun.stderr);
  assert.match(portRun.stdout, /NAKAMA_URL=http:\/\/127\.0\.0\.1:41234/);
  assert.match(fs.readFileSync(logOut, "utf8"), /Passed assertions: 3/);

  const badPort = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import { runGodotScript } from ${JSON.stringify(RUNNER_URL)};
       runGodotScript({ scriptResPath: "res://tests/run.gd", expectedBanner: "=== ALL OK ===", suiteName: "TestSuite", projectDir: ${JSON.stringify(proj)} });`,
    ],
    {
      encoding: "utf8",
      env: { ...process.env, GODOT_BIN: stubBin, NAKAMA_HTTP_PORT: "70000" },
    },
  );
  assert.notEqual(badPort.status, 0);
  assert.match(badPort.stderr, /Invalid NAKAMA_HTTP_PORT/);

  const symTarget = path.join(tmp, "real.log");
  const symLog = path.join(tmp, "sym.log");
  fs.writeFileSync(symTarget, "");
  fs.symlinkSync(symTarget, symLog);
  const symRun = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import { runGodotScript } from ${JSON.stringify(RUNNER_URL)};
       runGodotScript({ scriptResPath: "res://tests/run.gd", expectedBanner: "=== ALL OK ===", suiteName: "TestSuite", projectDir: ${JSON.stringify(proj)} });`,
    ],
    {
      encoding: "utf8",
      env: { ...process.env, GODOT_BIN: stubBin, GODOT_LOG_FILE: symLog },
    },
  );
  assert.notEqual(symRun.status, 0);
  assert.match(symRun.stderr, /must not be a symlink/);

  const timeoutLog = path.join(tmp, "logs", "timeout.log");
  const timeoutFlush = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import { runGodotScript } from ${JSON.stringify(RUNNER_URL)};
       runGodotScript({ scriptResPath: "res://tests/run.gd", expectedBanner: "=== ALL OK ===", suiteName: "TestSuite", timeoutMs: 150, projectDir: ${JSON.stringify(proj)} });`,
    ],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        GODOT_BIN: stubBin,
        GODOT_STUB_MODE: "timeout_after_print",
        GODOT_LOG_FILE: timeoutLog,
      },
    },
  );
  assert.notEqual(timeoutFlush.status, 0);
  assert.match(fs.readFileSync(timeoutLog, "utf8"), /timed out/);
});

test("resolveNakamaHttpUrl normalizes trailing slashes/scheme and rejects credentials or query/hash", () => {
  const res = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import assert from "node:assert/strict";
       import { resolveNakamaHttpUrl } from ${JSON.stringify(RUNNER_URL)};
       assert.equal(resolveNakamaHttpUrl({ NAKAMA_HTTP_URL: "HTTPS://example.com:7350///" }), "https://example.com:7350");
       assert.throws(() => resolveNakamaHttpUrl({ NAKAMA_HTTP_URL: "https://user:secret-pass@example.com:7350" }), (err) => /embedded credentials/.test(err.message) && !err.message.includes("secret-pass"));
       assert.throws(() => resolveNakamaHttpUrl({ NAKAMA_HTTP_URL: "https://example.com/?x=1" }), /query strings and hash fragments/);`,
    ],
    { encoding: "utf8" },
  );
  assert.equal(res.status, 0, res.stderr);
});

test("executeGodotScript runs in-process without process.exit and throws typed errors on failure", async (t) => {
  const { executeGodotScript } = await import("../godot-runner.mjs");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "godot-exec-test-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const proj = makeFakeProject(path.join(tmp, "proj"));
  const classCache = path.join(proj, ".godot", "global_script_class_cache.cfg");
  const uidCache = path.join(proj, ".godot", "uid_cache.bin");
  fs.writeFileSync(classCache, "list=[]\n");
  fs.writeFileSync(uidCache, "uid");
  const nowSec = Math.floor(Date.now() / 1000);
  fs.utimesSync(path.join(proj, "project.godot"), nowSec - 20, nowSec - 20);
  fs.utimesSync(path.join(proj, "main.gd"), nowSec - 20, nowSec - 20);
  fs.utimesSync(classCache, nowSec - 5, nowSec - 5);
  fs.utimesSync(uidCache, nowSec - 5, nowSec - 5);

  const stubBin = path.join(tmp, "godot-stub");
  makeStubExecutable(
    stubBin,
    `
case "$*" in
  *"--version"*)
    echo "4.3.stable.official.77dcf97d8"
    exit 0
    ;;
esac
if [ "$GODOT_STUB_MODE" = "missing_banner" ]; then
  echo "Passed assertions: 4, Failed: 0"
  exit 0
fi
echo "Passed assertions: 9, Failed: 0"
echo "=== IN_PROC_OK ==="
exit 0
`,
  );

  const ok = executeGodotScript({
    scriptResPath: "res://tests/run.gd",
    expectedBanner: "=== IN_PROC_OK ===",
    suiteName: "InProcSuite",
    projectDir: proj,
    env: { ...process.env, GODOT_BIN: stubBin },
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.passedCount, 9);
  assert.equal(ok.skippedImport, true);

  assert.throws(
    () =>
      executeGodotScript({
        scriptResPath: "res://tests/run.gd",
        expectedBanner: "=== IN_PROC_OK ===",
        suiteName: "InProcSuite",
        projectDir: proj,
        env: {
          ...process.env,
          GODOT_BIN: stubBin,
          GODOT_STUB_MODE: "missing_banner",
        },
      }),
    /missing expected completion banner/,
  );

  assert.throws(
    () =>
      executeGodotScript({
        scriptResPath: "/invalid/path.gd",
        expectedBanner: "OK",
        suiteName: "InProcSuite",
        projectDir: proj,
        env: { GODOT_BIN: stubBin },
      }),
    /Invalid Godot script path/,
  );
});
