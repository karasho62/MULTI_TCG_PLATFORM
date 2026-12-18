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
