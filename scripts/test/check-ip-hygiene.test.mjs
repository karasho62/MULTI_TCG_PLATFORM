import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { runHygieneCheck } from "../check-ip-hygiene.mjs";

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const HYGIENE_SCRIPT = path.join(REPO_ROOT, "scripts", "check-ip-hygiene.mjs");

function initTempGitRepo(dir) {
  const git = (args) => {
    const res = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
    assert.equal(res.status, 0, res.stderr);
  };
  git(["init"]);
  git(["config", "user.email", "test@example.com"]);
  git(["config", "user.name", "Test"]);
  return git;
}

test("check-ip-hygiene CLI supports --help, --json, and exit 2 on bad args", () => {
  const help = spawnSync(process.execPath, [HYGIENE_SCRIPT, "--help"], {
    encoding: "utf8",
  });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /--base <ref>/);

  const bad = spawnSync(process.execPath, [HYGIENE_SCRIPT, "--nope"], {
    encoding: "utf8",
  });
  assert.equal(bad.status, 2);
});

test("runHygieneCheck detects broken relative links, disallowed binary assets, bad URLs, and synthetic blocklist hits", (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hygiene-test-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const git = initTempGitRepo(tmp);
  fs.mkdirSync(path.join(tmp, "docs"), { recursive: true });
  fs.mkdirSync(path.join(tmp, "godot-client"), { recursive: true });
  fs.writeFileSync(path.join(tmp, "godot-client", "icon.svg"), "<svg/>\n");
  fs.writeFileSync(path.join(tmp, "docs", "guide.md"), "# Guide\n");
  fs.writeFileSync(
    path.join(tmp, "README.md"),
    "# Repo\nSee [guide](docs/guide.md#top) and [ext](http://127.0.0.1:7350).\n`[ignored](missing-in-code.md)`\n",
  );
  git(["add", "."]);
  git(["commit", "-m", "init"]);

  const clean = runHygieneCheck({ root: tmp });
  assert.equal(clean.ok, true, JSON.stringify(clean));
  assert.equal(clean.checkedLinks, 1);

  const unapprovedUrl = "https://" + "unapproved.invalid/db";
  fs.writeFileSync(
    path.join(tmp, "README.md"),
    `Broken [missing](docs/does-not-exist.md) and ${unapprovedUrl}\n`,
  );
  fs.writeFileSync(path.join(tmp, "leak.png"), "not-allowed");
  const blocklist = path.join(tmp, "synthetic-blocklist.txt");
  fs.writeFileSync(blocklist, "synthetic restricted token\n");
  fs.writeFileSync(
    path.join(tmp, "notes.txt"),
    "Contains Synthetic Restricted Token here.\n",
  );
  git(["add", "."]);

  const dirty = runHygieneCheck({ root: tmp, blocklist });
  assert.equal(dirty.ok, false);
  const checks = new Set(dirty.violations.map((v) => v.check));
  assert.equal(checks.has("markdown-links"), true);
  assert.equal(checks.has("url-allowlist"), true);
  assert.equal(checks.has("binary-asset"), true);
  assert.equal(checks.has("blocklist-hash"), true);
});

test("runHygieneCheck --base flags removed public API exports", (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hygiene-api-test-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const git = initTempGitRepo(tmp);
  fs.mkdirSync(path.join(tmp, "packages", "platform-kernel", "src"), {
    recursive: true,
  });
  const indexTs = path.join(
    tmp,
    "packages",
    "platform-kernel",
    "src",
    "index.ts",
  );
  fs.writeFileSync(
    indexTs,
    'export * from "./types.js";\nexport function keepFn(a: string) { return a; }\nexport const KEEP_ME = 1;\n',
  );
  git(["add", "."]);
  git(["commit", "-m", "base"]);

  fs.writeFileSync(
    indexTs,
    'export * from "./types.js";\nexport function keepFn(a: string, opt?: number) { return a; }\n',
  );
  git(["add", "."]);

  const res = runHygieneCheck({ root: tmp, base: "HEAD" });
  assert.equal(res.ok, false);
  assert.equal(res.violations.length, 1);
  assert.equal(res.violations[0].check, "api-compat");
  assert.match(res.violations[0].detail, /KEEP_ME/);
});
