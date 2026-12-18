import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  checkPackBundleSizes,
  parseBundleSizeThresholds,
  parseStageArgs,
  stagePacks,
} from "../stage-packs.mjs";

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const STAGE_SCRIPT = path.join(REPO_ROOT, "scripts", "stage-packs.mjs");

function makeValidPack(
  dir,
  {
    packId = "synth-pack",
    packVersion = "1.0.0",
    minSdkVersion = "1.0.0",
    protocolVersion = "tcg-platform-v1",
    rules = "exports.pack = { packId: 'synth-pack' };\n",
  } = {},
) {
  fs.mkdirSync(dir, { recursive: true });
  const manifest = {
    schema: "tcg-pack-manifest-1",
    packId,
    packVersion,
    engineCompat: { protocolVersion, minSdkVersion },
    formats: [{ formatId: `${packId}-1v1`, seatCount: 2 }],
    presets: [],
  };
  const board = {
    layoutMode: "1v1",
    cardZones: [{ zoneId: "hand", owner: "seat", visibility: "owner_only" }],
  };
  const catalog = { packId, packVersion, cards: {} };
  const clientPack = { manifest, board, catalog };
  fs.writeFileSync(
    path.join(dir, "manifest.json"),
    JSON.stringify(manifest, null, 2),
  );
  fs.writeFileSync(
    path.join(dir, "board.json"),
    JSON.stringify(board, null, 2),
  );
  fs.writeFileSync(
    path.join(dir, "catalog.json"),
    JSON.stringify(catalog, null, 2),
  );
  fs.writeFileSync(
    path.join(dir, "client-pack.json"),
    JSON.stringify(clientPack, null, 2),
  );
  fs.writeFileSync(path.join(dir, "rules.es5.js"), rules);
  return dir;
}

test("stage-packs CLI handles --help and rejects unknown flags with exit 2", () => {
  const help = spawnSync(process.execPath, [STAGE_SCRIPT, "--help"], {
    encoding: "utf8",
  });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /--out <dir>/);

  const badFlag = spawnSync(process.execPath, [STAGE_SCRIPT, "--bogus"], {
    encoding: "utf8",
  });
  assert.equal(badFlag.status, 2);
  assert.match(badFlag.stderr, /STAGE_CLI_ERROR/);

  const missingOut = spawnSync(process.execPath, [STAGE_SCRIPT, "--out"], {
    encoding: "utf8",
  });
  assert.equal(missingOut.status, 2);
});

test("stagePacks stages multiple packs via --out and --skip-demo without touching .local-packs", (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "stage-packs-test-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const packA = makeValidPack(path.join(tmp, "src-a"), { packId: "pack-a" });
  const packB = makeValidPack(path.join(tmp, "src-b"), { packId: "pack-b" });
  fs.writeFileSync(path.join(packA, ".DS_Store"), "ignore-me");
  const outDir = path.join(tmp, "staged-out");
  fs.mkdirSync(outDir);
  fs.writeFileSync(path.join(outDir, "stale.txt"), "stale");
  const beforeInode = fs.statSync(outDir).ino;

  const res = spawnSync(
    process.execPath,
    [STAGE_SCRIPT, "--skip-demo", "--out", outDir],
    {
      encoding: "utf8",
      env: { ...process.env, TCG_PACKS: `${packA},${packB}` },
    },
  );
  assert.equal(res.status, 0, res.stderr);
  assert.equal(fs.statSync(outDir).ino, beforeInode);
  assert.equal(fs.existsSync(path.join(outDir, "stale.txt")), false);
  assert.equal(fs.existsSync(path.join(outDir, "pack-a", ".DS_Store")), false);
  assert.equal(
    fs.existsSync(path.join(outDir, "pack-b", "rules.es5.js")),
    true,
  );

  const index = JSON.parse(
    fs.readFileSync(path.join(outDir, "index.json"), "utf8"),
  );
  assert.equal(index.schema, "tcg-packs-index-1");
  assert.deepEqual(
    index.packs.map((p) => p.packId),
    ["pack-a", "pack-b"],
  );
});

test("stagePacks rejects invalid semver, ES6 syntax, dotfiles, symlinks, duplicates, and overlaps", (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "stage-packs-neg-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const outDir = path.join(tmp, "out");

  const badSemver = makeValidPack(path.join(tmp, "bad-semver"), {
    packId: "bad-semver",
    packVersion: "1.0",
  });
  assert.throws(
    () =>
      stagePacks({
        root: tmp,
        outDir,
        skipDemo: true,
        tcgPacks: badSemver,
      }),
    /strict semver/,
  );

  const badEs5 = makeValidPack(path.join(tmp, "bad-es5"), {
    packId: "bad-es5",
    rules: "const x = () => 1;\n",
  });
  assert.throws(
    () =>
      stagePacks({
        root: tmp,
        outDir,
        skipDemo: true,
        tcgPacks: badEs5,
      }),
    /rules\.es5\.js/,
  );

  const withDotfile = makeValidPack(path.join(tmp, "with-dot"), {
    packId: "with-dot",
  });
  fs.writeFileSync(path.join(withDotfile, ".secret"), "nope");
  assert.throws(
    () =>
      stagePacks({
        root: tmp,
        outDir,
        skipDemo: true,
        tcgPacks: withDotfile,
      }),
    /Dotfile not allowed/,
  );

  const compatFail = makeValidPack(path.join(tmp, "compat-fail"), {
    packId: "compat-fail",
    minSdkVersion: "99.0.0",
  });
  assert.throws(
    () =>
      stagePacks({
        root: tmp,
        outDir,
        skipDemo: true,
        tcgPacks: compatFail,
      }),
    /SDK version too old/,
  );

  const dupA = makeValidPack(path.join(tmp, "dup-a"), { packId: "dup-pack" });
  const dupB = makeValidPack(path.join(tmp, "dup-b"), { packId: "dup-pack" });
  assert.throws(
    () =>
      stagePacks({
        root: tmp,
        outDir,
        skipDemo: true,
        tcgPacks: `${dupA},${dupB}`,
      }),
    /Duplicate packId/,
  );

  const symlinkOut = path.join(tmp, "sym-out");
  fs.symlinkSync(outDir, symlinkOut);
  fs.mkdirSync(outDir, { recursive: true });
  const valid = makeValidPack(path.join(tmp, "valid"), {
    packId: "valid-pack",
  });
  assert.throws(
    () =>
      stagePacks({
        root: tmp,
        outDir: symlinkOut,
        skipDemo: true,
        tcgPacks: valid,
      }),
    /Symlink not allowed/,
  );

  assert.throws(
    () =>
      stagePacks({
        root: tmp,
        outDir: path.join(valid, "nested"),
        skipDemo: true,
        tcgPacks: valid,
      }),
    /overlaps staging directory/,
  );
});

test("stagePacks enforces maxSdkVersion bounds, schema, and unique cardZones", (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "stage-packs-wave8-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const outDir = path.join(tmp, "out");

  const makeWithManifestPatch = (name, manifestPatch, boardPatch) => {
    const dir = makeValidPack(path.join(tmp, name), { packId: name });
    if (manifestPatch) {
      const mPath = path.join(dir, "manifest.json");
      const m = {
        ...JSON.parse(fs.readFileSync(mPath, "utf8")),
        ...manifestPatch,
      };
      fs.writeFileSync(mPath, JSON.stringify(m, null, 2));
    }
    if (boardPatch) {
      const bPath = path.join(dir, "board.json");
      const b = {
        ...JSON.parse(fs.readFileSync(bPath, "utf8")),
        ...boardPatch,
      };
      fs.writeFileSync(bPath, JSON.stringify(b, null, 2));
    }
    return dir;
  };

  const tooNew = makeWithManifestPatch("max-too-new", {
    engineCompat: {
      protocolVersion: "tcg-platform-v1",
      minSdkVersion: "0.5.0",
      maxSdkVersion: "0.9.0",
    },
  });
  assert.throws(
    () => stagePacks({ root: tmp, outDir, skipDemo: true, tcgPacks: tooNew }),
    /SDK version too new/,
  );

  const badBounds = makeWithManifestPatch("max-lt-min", {
    engineCompat: {
      protocolVersion: "tcg-platform-v1",
      minSdkVersion: "1.0.0",
      maxSdkVersion: "0.9.0",
    },
  });
  assert.throws(
    () =>
      stagePacks({ root: tmp, outDir, skipDemo: true, tcgPacks: badBounds }),
    /Invalid SDK bounds/,
  );

  const badSchema = makeWithManifestPatch("bad-schema", {
    schema: "tcg-pack-manifest-99",
  });
  assert.throws(
    () =>
      stagePacks({ root: tmp, outDir, skipDemo: true, tcgPacks: badSchema }),
    /schema must be "tcg-pack-manifest-1"/,
  );

  const dupZones = makeWithManifestPatch("dup-zones", null, {
    cardZones: [
      { zoneId: "hand", owner: "seat", visibility: "owner_only" },
      { zoneId: "hand", owner: "shared", visibility: "public" },
    ],
  });
  assert.throws(
    () => stagePacks({ root: tmp, outDir, skipDemo: true, tcgPacks: dupZones }),
    /duplicate cardZones zoneId/,
  );

  const okMax = makeWithManifestPatch("max-ok", {
    engineCompat: {
      protocolVersion: "tcg-platform-v1",
      minSdkVersion: "1.0.0",
      maxSdkVersion: "1.99.0",
    },
  });
  const staged = stagePacks({
    root: tmp,
    outDir,
    skipDemo: true,
    tcgPacks: okMax,
  });
  assert.equal(staged.packs.length, 1);
});

test("stagePacks copies only REQUIRED_FILES and normalizes directory/file modes to 0755/0644", (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "stage-packs-perms-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const src = makeValidPack(path.join(tmp, "src-perms"), {
    packId: "perm-pack",
  });
  fs.writeFileSync(path.join(src, "rules.es5.js.map"), "{}");
  fs.mkdirSync(path.join(src, "debug"));
  fs.writeFileSync(path.join(src, "debug", "notes.txt"), "extra");
  fs.chmodSync(path.join(src, "rules.es5.js"), 0o600);

  const outDir = path.join(tmp, "out");
  stagePacks({ root: tmp, outDir, skipDemo: true, tcgPacks: src });

  assert.equal(
    fs.existsSync(path.join(outDir, "perm-pack", "rules.es5.js.map")),
    false,
  );
  assert.equal(fs.existsSync(path.join(outDir, "perm-pack", "debug")), false);
  assert.equal(
    fs.statSync(path.join(outDir, "perm-pack", "rules.es5.js")).mode & 0o777,
    0o644,
  );
  assert.equal(
    fs.statSync(path.join(outDir, "index.json")).mode & 0o777,
    0o644,
  );
  assert.equal(fs.statSync(path.join(outDir, "perm-pack")).mode & 0o777, 0o755);
});

test("stagePacks --scan-dir discovers */dist/manifest.json and */manifest.json deterministically while skipping dotfiles and symlinks", (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "stage-packs-scan-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const scanRoot = path.join(tmp, "ext");
  fs.mkdirSync(scanRoot, { recursive: true });
  makeValidPack(path.join(scanRoot, "z-dist-pack", "dist"), {
    packId: "pack-z",
  });
  makeValidPack(path.join(scanRoot, "a-flat-pack"), {
    packId: "pack-a",
  });
  makeValidPack(path.join(scanRoot, ".hidden-pack", "dist"), {
    packId: "hidden-pack",
  });
  const realTarget = makeValidPack(path.join(tmp, "outside-pack", "dist"), {
    packId: "outside-pack",
  });
  fs.symlinkSync(path.dirname(realTarget), path.join(scanRoot, "symlink-pack"));

  const outDir = path.join(tmp, "out");
  const res = spawnSync(
    process.execPath,
    [STAGE_SCRIPT, "--skip-demo", "--scan-dir", scanRoot, "--out", outDir],
    { encoding: "utf8" },
  );
  assert.equal(res.status, 0, res.stderr);
  const index = JSON.parse(
    fs.readFileSync(path.join(outDir, "index.json"), "utf8"),
  );
  assert.deepEqual(
    index.packs.map((p) => p.packId),
    ["pack-a", "pack-z"],
  );
  assert.equal(fs.existsSync(path.join(outDir, "hidden-pack")), false);
  assert.equal(fs.existsSync(path.join(outDir, "outside-pack")), false);
});

test("stagePacks enforces Goja ES5 stdlib AST guard, emits contentSha256, and deduplicates identical scan-dir copies", (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "stage-packs-wave11-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const outDir = path.join(tmp, "out");
  const badStdlib = makeValidPack(path.join(tmp, "bad-stdlib"), {
    packId: "bad-stdlib",
    rules: 'exports.bad = function () { return new Set(["a"]); };\n',
  });
  assert.throws(
    () =>
      stagePacks({
        root: tmp,
        outDir,
        skipDemo: true,
        tcgPacks: badStdlib,
      }),
    /Set/,
  );

  const badRegExp = makeValidPack(path.join(tmp, "bad-regexp"), {
    packId: "bad-regexp",
    rules: 'exports.re = function () { return new RegExp("a", "u"); };\n',
  });
  assert.throws(
    () =>
      stagePacks({
        root: tmp,
        outDir,
        skipDemo: true,
        tcgPacks: badRegExp,
      }),
    /RegExp/,
  );

  const packMain = makeValidPack(path.join(tmp, "main-pack"), {
    packId: "dup-pack",
    rules: "exports.v = 1;\n",
  });
  const scanRoot = path.join(tmp, "scan");
  const packClone = makeValidPack(path.join(scanRoot, "dup-pack-copy"), {
    packId: "dup-pack",
    rules: "exports.v = 1;\n",
  });
  assert.ok(fs.existsSync(packClone));

  const staged1 = stagePacks({
    root: tmp,
    outDir,
    skipDemo: true,
    tcgPacks: packMain,
    scanDirs: [scanRoot],
  });
  const sha1 = staged1.index.packs[0].contentSha256;
  assert.match(sha1, /^[a-f0-9]{64}$/);
  assert.equal(staged1.index.packs.length, 1);

  fs.writeFileSync(path.join(packMain, "rules.es5.js"), "exports.v = 2;\n");
  const staged2 = stagePacks({
    root: tmp,
    outDir,
    skipDemo: true,
    tcgPacks: packMain,
  });
  const sha2 = staged2.index.packs[0].contentSha256;
  assert.match(sha2, /^[a-f0-9]{64}$/);
  assert.notEqual(sha2, sha1);
});

test("stagePacks emits non-blocking soft bundle-size warnings from @tcg/sdk thresholds", (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "stage-packs-warn-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const packDir = makeValidPack(path.join(tmp, "large-pack"), {
    packId: "large-pack",
    rules: "exports.v = 1;\n// " + "a".repeat(200) + "\n",
  });
  const outDir = path.join(tmp, "out");

  assert.throws(
    () => parseBundleSizeThresholds({}, { TCG_RULES_BUNDLE_WARN_BYTES: "0" }),
    /Invalid TCG_RULES_BUNDLE_WARN_BYTES/,
  );

  const check = checkPackBundleSizes(packDir, "large-pack", {
    rulesWarnBytes: 64,
    clientPackWarnBytes: 64,
  });
  assert.equal(check.warnings.length, 2);

  const res = stagePacks({
    root: tmp,
    outDir,
    skipDemo: true,
    tcgPacks: packDir,
    rulesWarnBytes: 64,
    clientPackWarnBytes: 64,
  });
  assert.equal(res.packs.length, 1);
  assert.equal(res.warnings.length, 2);
  assert.match(res.warnings[0], /rules\.es5\.js/);
  assert.match(res.warnings[1], /client-pack\.json/);

  // CLI override via env var warns without failing exit status
  const cli = spawnSync(
    process.execPath,
    [STAGE_SCRIPT, "--skip-demo", "--out", outDir],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        TCG_PACKS: packDir,
        TCG_RULES_BUNDLE_WARN_BYTES: "64",
      },
    },
  );
  assert.equal(cli.status, 0, cli.stderr);
  assert.match(cli.stderr, /WARN: Pack "large-pack" rules\.es5\.js/);
});

test("stage-packs supports --json tcg-ops-report-1, --strict-warnings, and rejects fractional bundle thresholds", (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "stage-w15-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const packDir = path.join(tmp, "strict-pack");
  const outDir = path.join(tmp, "out");
  makeValidPack(packDir, {
    packId: "strict-pack",
    rules:
      "exports.pack = { packId: 'strict-pack', payload: '" +
      "a".repeat(128) +
      "' };\n",
  });

  const parsed = parseStageArgs([
    "--skip-demo",
    "--json",
    "--strict-warnings",
    "--out",
    outDir,
  ]);
  assert.equal(parsed.json, true);
  assert.equal(parsed.strictWarnings, true);

  assert.throws(
    () => parseBundleSizeThresholds({ rulesWarnBytes: 1.5 }, {}),
    /Invalid bundle size warning threshold/,
  );
  assert.throws(
    () =>
      parseBundleSizeThresholds({}, { TCG_RULES_BUNDLE_WARN_BYTES: "64.5" }),
    /Invalid TCG_RULES_BUNDLE_WARN_BYTES/,
  );
  assert.throws(
    () => parseBundleSizeThresholds({}, { TCG_CLIENT_PACK_WARN_BYTES: "64.9" }),
    /Invalid TCG_CLIENT_PACK_WARN_BYTES/,
  );

  // Clean --json success report
  const okJson = spawnSync(
    process.execPath,
    [
      STAGE_SCRIPT,
      "--skip-demo",
      "--out",
      outDir,
      "--strict-warnings",
      "--json",
    ],
    {
      encoding: "utf8",
      env: { ...process.env, TCG_PACKS: packDir },
    },
  );
  assert.equal(okJson.status, 0, okJson.stderr);
  const report = JSON.parse(okJson.stdout);
  assert.equal(report.schema, "tcg-ops-report-1");
  assert.equal(report.ok, true);
  assert.equal(report.packs.length, 1);
  assert.deepEqual(report.warnings, []);

  // --strict-warnings + --json fails cleanly with STAGE_STRICT_WARNINGS_FAILED when budget exceeded
  const warnFailJson = spawnSync(
    process.execPath,
    [
      STAGE_SCRIPT,
      "--skip-demo",
      "--out",
      outDir,
      "--strict-warnings",
      "--json",
    ],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        TCG_PACKS: packDir,
        TCG_RULES_BUNDLE_WARN_BYTES: "64",
      },
    },
  );
  assert.equal(warnFailJson.status, 1);
  const strictErr = JSON.parse(warnFailJson.stdout);
  assert.equal(strictErr.schema, "tcg-ops-report-1");
  assert.equal(strictErr.ok, false);
  assert.equal(strictErr.code, "STAGE_STRICT_WARNINGS_FAILED");
  assert.ok(strictErr.warnings.length >= 1);

  // CLI flag error + --json returns exit 2 and STAGE_CLI_ERROR envelope
  const cliErrJson = spawnSync(
    process.execPath,
    [STAGE_SCRIPT, "--unknown-flag", "--json"],
    { encoding: "utf8" },
  );
  assert.equal(cliErrJson.status, 2);
  const cliErr = JSON.parse(cliErrJson.stdout);
  assert.equal(cliErr.schema, "tcg-ops-report-1");
  assert.equal(cliErr.ok, false);
  assert.equal(cliErr.code, "STAGE_CLI_ERROR");

  // Runtime staging error + --json returns exit 1 and STAGE_PACKS_FAILED envelope
  const runErrJson = spawnSync(
    process.execPath,
    [STAGE_SCRIPT, "--skip-demo", "--out", outDir, "--json"],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        TCG_PACKS: packDir,
        TCG_RULES_BUNDLE_WARN_BYTES: "64.5",
      },
    },
  );
  assert.equal(runErrJson.status, 1);
  const runErr = JSON.parse(runErrJson.stdout);
  assert.equal(runErr.schema, "tcg-ops-report-1");
  assert.equal(runErr.ok, false);
  assert.equal(runErr.code, "STAGE_PACKS_FAILED");
});
