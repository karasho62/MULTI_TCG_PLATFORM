import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { stagePacks } from "../stage-packs.mjs";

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
