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

test("runHygieneCheck validates heading fragments, duplicate slugs, malformed %, commits, and staged schemas", (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hygiene-wave8-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const git = initTempGitRepo(tmp);
  fs.mkdirSync(path.join(tmp, "docs"), { recursive: true });
  fs.writeFileSync(
    path.join(tmp, "docs", "guide.md"),
    "# Guide\n\n## `API` Section\n\n## Duplicate\n\n## Duplicate\n",
  );
  fs.writeFileSync(
    path.join(tmp, "README.md"),
    "# Home\n\n- [api](docs/guide.md#api-section)\n- [dup](docs/guide.md#duplicate-1)\n- [ref][r1]\n\n[r1]: docs/guide.md#top\n",
  );
  git(["add", "."]);
  git(["commit", "-m", "docs: add initial guide"]);
  git(["commit", "--allow-empty", "-m", "feat(sdk,demo): multi-scope subject"]);
  git([
    "commit",
    "--allow-empty",
    "-m",
    "Merge pull request #26 from org/feat",
  ]);
  git(["commit", "--allow-empty", "-m", 'Revert "feat(sdk,demo): rollback"']);

  const ok = runHygieneCheck({ root: tmp, checkCommits: true });
  assert.equal(ok.ok, true, JSON.stringify(ok));
  assert.equal(ok.checkedLinks, 3);

  fs.writeFileSync(
    path.join(tmp, "README.md"),
    "# Home\n\n[bad-frag](docs/guide.md#no-such-heading) [bad-pct](docs/guide.md#%ZZ)\n",
  );
  git(["add", "."]);
  git(["commit", "-m", "not conventional commit"]);

  const badLinksAndCommit = runHygieneCheck({
    root: tmp,
    checkCommits: true,
    base: "HEAD~1",
  });
  assert.equal(badLinksAndCommit.ok, false);
  const linkViolations = badLinksAndCommit.violations.filter(
    (v) => v.check === "markdown-links",
  );
  assert.equal(linkViolations.length, 2);
  assert.equal(
    badLinksAndCommit.violations.some((v) => v.check === "commit-hygiene"),
    true,
  );

  // Isolated staged schema check without requiring --include-untracked
  const staged = path.join(tmp, ".local-packs");
  fs.mkdirSync(path.join(staged, "bad_id"), { recursive: true });
  fs.writeFileSync(
    path.join(staged, "index.json"),
    JSON.stringify({ schema: "wrong-schema", packs: [] }),
  );
  const badStage = runHygieneCheck({
    root: tmp,
    checkStageSchema: ".local-packs",
  });
  assert.equal(
    badStage.violations.some((v) => v.check === "stage-schema"),
    true,
  );
});

test("runHygieneCheck permits internal Compose nakama ports only and rejects external/credentialed bypasses", (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hygiene-wave9-url-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const git = initTempGitRepo(tmp);
  fs.writeFileSync(
    path.join(tmp, "compose.yml"),
    "NAKAMA_HTTP_URL=http://nakama:7350\nNAKAMA_CONSOLE_URL=http://nakama:7351\nSTUDIO_UPSTREAM=http://studio:4173\n",
  );
  git(["add", "."]);
  git(["commit", "-m", "chore: add compose"]);

  const okRes = runHygieneCheck({ root: tmp });
  assert.equal(okRes.ok, true, JSON.stringify(okRes));

  fs.writeFileSync(
    path.join(tmp, "compose.yml"),
    [
      "http://" + "nakama:8080/leak",
      "https://" + "nakama.invalid:7350/leak",
      "http://" + "user:secret@nakama:7350",
    ].join("\n"),
  );
  const badRes = runHygieneCheck({ root: tmp });
  assert.equal(badRes.ok, false);
  assert.equal(
    badRes.violations.filter((v) => v.check === "url-allowlist").length,
    3,
  );
});

test("runHygieneCheck flags RFC1918 and CGNAT private IPv4 literals in Compose, docs, and env-example files", (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hygiene-private-ip-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const git = initTempGitRepo(tmp);
  fs.writeFileSync(
    path.join(tmp, "docker-compose.nas.yml"),
    "ports: ['127.0.0.1:7350:7350']\n",
  );
  fs.writeFileSync(
    path.join(tmp, ".env.nas.example"),
    "NAKAMA_BIND_HOST=127.0.0.1\n",
  );
  fs.writeFileSync(path.join(tmp, "README.md"), "# Loopback 127.0.0.1\n");
  git(["add", "."]);
  git(["commit", "-m", "chore: clean baseline"]);

  assert.equal(runHygieneCheck({ root: tmp }).ok, true);

  fs.writeFileSync(
    path.join(tmp, "docker-compose.nas.yml"),
    "host: " + "192.168." + "1.50\n",
  );
  fs.writeFileSync(
    path.join(tmp, ".env.nas.example"),
    "NAKAMA_BIND_HOST=" + "100.64." + "12.34\n",
  );
  fs.writeFileSync(
    path.join(tmp, "README.md"),
    "Do not hardcode " + "10.0." + "0.5 or " + "172.16." + "5.9.\n",
  );

  const dirty = runHygieneCheck({ root: tmp });
  assert.equal(dirty.ok, false);
  const ipViolations = dirty.violations.filter((v) => v.check === "private-ip");
  assert.equal(ipViolations.length, 4);
});

test("runHygieneCheck guards docs/**, scripts/*.sh, nakama:9100, CRLF/4-backtick fences, <...> links, and ADR sequence/README coverage", (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hygiene-wave13-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const git = initTempGitRepo(tmp);
  fs.mkdirSync(path.join(tmp, "docs", "adr"), { recursive: true });
  fs.mkdirSync(path.join(tmp, "docs", "ops"), { recursive: true });
  fs.mkdirSync(path.join(tmp, "scripts"), { recursive: true });
  fs.writeFileSync(
    path.join(tmp, "docs", "adr", "0001-alpha.md"),
    "# ADR-0001\r\n````bash\r\n# fenced [ignored](./does-not-exist.md)\r\n````\r\n~~~txt\r\n[also-ignored](./missing-in-tilde.md)\r\n~~~\r\n",
  );
  fs.writeFileSync(
    path.join(tmp, "docs", "ops", "runbook.md"),
    "# Ops Runbook\r\nScrape http://nakama:9100/metrics via loopback.\r\n",
  );
  fs.writeFileSync(
    path.join(tmp, "scripts", "ops.sh"),
    "#!/bin/sh\necho loopback-127.0.0.1\n",
  );
  fs.writeFileSync(
    path.join(tmp, "README.md"),
    "- [ADR-0001](<docs/adr/0001-alpha.md>)\n- [Runbook](docs/ops/runbook.md)\n",
  );
  git(["add", "."]);
  git(["commit", "-m", "chore: wave13 hygiene baseline"]);

  const clean = runHygieneCheck({ root: tmp });
  assert.equal(clean.ok, true, JSON.stringify(clean));

  // Unlinked ADR + duplicate prefix + private IP in docs/** and scripts/*.sh
  fs.writeFileSync(
    path.join(tmp, "docs", "adr", "0001-dup.md"),
    "# Dup\nhost: " + "192.168." + "2.10\n",
  );
  fs.writeFileSync(
    path.join(tmp, "scripts", "ops.sh"),
    "#!/bin/sh\nHOST=" + "100.64." + "9.9\n",
  );

  const dirty = runHygieneCheck({ root: tmp, includeUntracked: true });
  assert.equal(dirty.ok, false);
  assert.ok(
    dirty.violations.some((v) => v.check === "adr-hygiene"),
    "must flag duplicate/unlinked ADRs",
  );
  const privIps = dirty.violations.filter((v) => v.check === "private-ip");
  assert.equal(privIps.length, 2);
});
