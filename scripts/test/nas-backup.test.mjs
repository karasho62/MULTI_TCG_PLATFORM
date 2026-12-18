import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  listBackups,
  parseBackupArgs,
  pruneBackups,
  runBackup,
  runRestore,
  verifyBackupChecksum,
  verifyBackupHealth,
} from "../nas-backup.mjs";

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const BACKUP_SCRIPT = path.join(REPO_ROOT, "scripts", "nas-backup.mjs");
const VERIFY_SCRIPT = path.join(REPO_ROOT, "scripts", "verify-deploy.mjs");

function runNodeCli(scriptPath, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [scriptPath, ...args], {
      cwd: options.cwd || REPO_ROOT,
      env: options.env || process.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", reject);
    child.on("close", (code) => {
      resolve({ status: code, stdout, stderr });
    });
  });
}

test("nas-backup CLI parses subcommands, --help, and rejects bad args with exit 2", () => {
  const help = spawnSync(process.execPath, [BACKUP_SCRIPT, "--help"], {
    encoding: "utf8",
  });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /prune/);

  const bad = spawnSync(process.execPath, [BACKUP_SCRIPT, "bogus"], {
    encoding: "utf8",
  });
  assert.equal(bad.status, 2);

  const parsed = parseBackupArgs([
    "restore",
    "--file",
    "backups/test.dump",
    "--env-file",
    ".env.nas",
    "--expect-packs",
    "2",
    "--json",
  ]);
  assert.equal(parsed.subcommand, "restore");
  assert.equal(parsed.file, "backups/test.dump");
  assert.equal(parsed.envFile, ".env.nas");
  assert.equal(parsed.expectPacks, 2);
  assert.equal(parsed.json, true);

  assert.throws(
    () => parseBackupArgs(["prune", "--keep", "0"]),
    /positive integer/,
  );
});

test("runBackup creates 0o600 dump + sha256 and list/prune enforce retention and symlink safety", (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "nas-backup-test-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  let seq = 0;
  const calls = [];
  const fakeExec = (cmd, args, opts) => {
    calls.push({ cmd, args });
    if (opts?.stdio?.[1] && typeof opts.stdio[1] === "number") {
      fs.writeSync(opts.stdio[1], Buffer.from(`PGDMP-DATA-${++seq}`));
    }
    return { status: 0, stdout: "", stderr: "" };
  };

  const b1 = runBackup({
    root: tmp,
    envFile: ".env.nas",
    execFn: fakeExec,
    nowFn: () => new Date("2026-12-19T00:00:01.000Z"),
  });
  const b2 = runBackup({
    root: tmp,
    envFile: ".env.nas",
    execFn: fakeExec,
    nowFn: () => new Date("2026-12-19T00:00:02.000Z"),
  });
  const b3 = runBackup({
    root: tmp,
    envFile: ".env.nas",
    execFn: fakeExec,
    nowFn: () => new Date("2026-12-19T00:00:03.000Z"),
  });

  assert.equal(calls.length, 3);
  assert.ok(calls[0].args.includes("--format=custom"));
  assert.ok(calls[0].args.includes("--compress=9"));
  assert.equal(fs.statSync(b1.dumpPath).mode & 0o777, 0o600);
  assert.equal(fs.statSync(b1.shaPath).mode & 0o777, 0o600);

  // Ensure distinct mtimes for deterministic ordering
  fs.utimesSync(b1.dumpPath, new Date(1000), new Date(1000));
  fs.utimesSync(b2.dumpPath, new Date(2000), new Date(2000));
  fs.utimesSync(b3.dumpPath, new Date(3000), new Date(3000));

  const listed = listBackups({ root: tmp });
  assert.equal(listed.backups.length, 3);
  assert.equal(listed.backups[0].name, path.basename(b3.dumpPath));

  const pruned = pruneBackups({ root: tmp, keep: 1 });
  assert.deepEqual(pruned.kept, [path.basename(b3.dumpPath)]);
  assert.equal(pruned.removed.length, 2);
  assert.equal(fs.existsSync(b1.dumpPath), false);
  assert.equal(fs.existsSync(`${b1.dumpPath}.sha256`), false);

  const linkDir = path.join(tmp, "link-backups");
  fs.symlinkSync(path.join(tmp, "backups"), linkDir);
  assert.throws(
    () => listBackups({ root: tmp, backupDir: "link-backups" }),
    /Symlink is not allowed/,
  );
});

test("runRestore verifies sha256, rejects tampering, stops/restarts nakama, and runs verify", async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "nas-restore-test-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const backup = runBackup({
    root: tmp,
    execFn: (_cmd, _args, opts) => {
      fs.writeSync(opts.stdio[1], Buffer.from("PGDMP-VALID-ARCHIVE"));
      return { status: 0, stdout: "", stderr: "" };
    },
    nowFn: () => new Date("2026-12-19T00:01:00.000Z"),
  });

  const verified = verifyBackupChecksum(backup.dumpPath, tmp);
  assert.equal(verified.sha256, backup.sha256);

  const sequence = [];
  let verifyArgsSeen = null;
  const restored = await runRestore({
    root: tmp,
    file: backup.dumpPath,
    envFile: ".env.nas",
    expectPacks: 2,
    execFn: (_cmd, args, opts) => {
      if (args.includes("stop")) sequence.push("stop");
      else if (args.includes("pg_restore")) {
        const buf = Buffer.alloc(64);
        const bytes = fs.readSync(opts.stdio[0], buf, 0, buf.length, null);
        assert.equal(
          buf.subarray(0, bytes).toString("utf8"),
          "PGDMP-VALID-ARCHIVE",
        );
        sequence.push("pg_restore");
      } else if (args.includes("start")) sequence.push("start");
      return { status: 0, stdout: "", stderr: "" };
    },
    verifyFn: async (opts) => {
      verifyArgsSeen = opts;
      sequence.push("verify");
      return { ok: true };
    },
  });

  assert.equal(restored.ok, true);
  assert.equal(restored.verified, true);
  assert.deepEqual(sequence, ["stop", "pg_restore", "start", "verify"]);
  assert.equal(verifyArgsSeen.healthOnly, true);
  assert.equal(verifyArgsSeen.expectPacks, 2);

  // Post-restart verify retries transient startup errors until Nakama finishes migrate up
  let verifyAttempts = 0;
  const retriedRestore = await runRestore({
    root: tmp,
    file: backup.dumpPath,
    verifyRetryAttempts: 4,
    verifyRetryDelayMs: 1,
    execFn: (_cmd, args, opts) => {
      if (args.includes("pg_restore")) {
        const buf = Buffer.alloc(64);
        fs.readSync(opts.stdio[0], buf, 0, buf.length, null);
      }
      return { status: 0, stdout: "", stderr: "" };
    },
    verifyFn: async () => {
      verifyAttempts++;
      if (verifyAttempts < 3) {
        throw new Error("Nakama HTTP auth request failed (ECONNREFUSED)");
      }
      return { ok: true };
    },
  });
  assert.equal(retriedRestore.ok, true);
  assert.equal(verifyAttempts, 3);

  // Non-transient verify errors fail immediately without waiting through retries
  let fatalAttempts = 0;
  await assert.rejects(
    () =>
      runRestore({
        root: tmp,
        file: backup.dumpPath,
        verifyRetryAttempts: 4,
        verifyRetryDelayMs: 1,
        execFn: (_cmd, args, opts) => {
          if (args.includes("pg_restore")) {
            const buf = Buffer.alloc(64);
            fs.readSync(opts.stdio[0], buf, 0, buf.length, null);
          }
          return { status: 0, stdout: "", stderr: "" };
        },
        verifyFn: async () => {
          fatalAttempts++;
          throw new Error("Nakama tcg_health reported 1 skipped pack(s)");
        },
      }),
    /reported 1 skipped pack/,
  );
  assert.equal(fatalAttempts, 1);

  // Tamper dump and assert fail-closed before touching Docker
  fs.writeFileSync(backup.dumpPath, "CORRUPTED");
  let touchedDocker = false;
  await assert.rejects(
    () =>
      runRestore({
        root: tmp,
        file: backup.dumpPath,
        execFn: () => {
          touchedDocker = true;
          return { status: 0 };
        },
      }),
    /SHA-256 mismatch/,
  );
  assert.equal(touchedDocker, false);
});

test("verifyBackupHealth enforces age bounds and checksum integrity and nas-backup.sh passes sh -n", (t) => {
  const shSyntax = spawnSync(
    "sh",
    ["-n", path.join(REPO_ROOT, "scripts", "nas-backup.sh")],
    { encoding: "utf8" },
  );
  assert.equal(shSyntax.status, 0, shSyntax.stderr);

  const parsedVerify = parseBackupArgs([
    "verify",
    "--max-age-hours",
    "12",
    "--no-verify-sha256",
  ]);
  assert.equal(parsedVerify.subcommand, "verify");
  assert.equal(parsedVerify.maxAgeHours, 12);
  assert.equal(parsedVerify.verifySha256, false);
  assert.throws(
    () => parseBackupArgs(["verify", "--max-age-hours", "0"]),
    /positive number/,
  );

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "nas-verify-health-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  assert.throws(
    () => verifyBackupHealth({ root: tmp, maxAgeHours: 24 }),
    /No backups found/,
  );

  const backup = runBackup({
    root: tmp,
    execFn: (_cmd, _args, opts) => {
      fs.writeSync(opts.stdio[1], Buffer.from("PGDMP-HEALTHY"));
      return { status: 0, stdout: "", stderr: "" };
    },
    nowFn: () => new Date("2026-12-19T00:00:00.000Z"),
  });
  const mtimeMs = new Date("2026-12-19T00:00:00.000Z").getTime();
  fs.utimesSync(backup.dumpPath, mtimeMs / 1000, mtimeMs / 1000);

  const fresh = verifyBackupHealth({
    root: tmp,
    maxAgeHours: 24,
    nowFn: () => new Date("2026-12-19T12:00:00.000Z"),
  });
  assert.equal(fresh.ok, true);
  assert.equal(fresh.sha256Verified, true);
  assert.equal(fresh.ageHours, 12);

  assert.throws(
    () =>
      verifyBackupHealth({
        root: tmp,
        maxAgeHours: 24,
        nowFn: () => new Date("2026-12-20T01:00:00.000Z"),
      }),
    /stale/,
  );

  fs.writeFileSync(backup.dumpPath, "CORRUPT");
  fs.utimesSync(backup.dumpPath, mtimeMs / 1000, mtimeMs / 1000);
  assert.throws(
    () =>
      verifyBackupHealth({
        root: tmp,
        maxAgeHours: 24,
        nowFn: () => new Date("2026-12-19T01:00:00.000Z"),
      }),
    /SHA-256 mismatch/,
  );

  // Verify nas-backup.sh prune safely handles dirs with spaces without word splitting
  const envFile = path.join(tmp, ".env.nas");
  fs.writeFileSync(envFile, "POSTGRES_PASSWORD=StrongDbValue987\n");
  const spacedDir = path.join(tmp, "spaced backups");
  fs.mkdirSync(spacedDir, { recursive: true });
  for (let i = 1; i <= 3; i++) {
    const f = path.join(spacedDir, `nakama-backup-0${i}.dump`);
    fs.writeFileSync(f, `D${i}`);
    fs.writeFileSync(`${f}.sha256`, `abc  nakama-backup-0${i}.dump\n`);
    fs.utimesSync(f, i * 1000, i * 1000);
  }
  const pruneSh = spawnSync(
    "sh",
    [path.join(REPO_ROOT, "scripts", "nas-backup.sh"), "prune", "1"],
    {
      encoding: "utf8",
      env: { ...process.env, ENV_FILE: envFile, BACKUP_DIR: spacedDir },
    },
  );
  assert.equal(pruneSh.status, 0, pruneSh.stderr);
  assert.equal(
    fs.existsSync(path.join(spacedDir, "nakama-backup-03.dump")),
    true,
  );
  assert.equal(
    fs.existsSync(path.join(spacedDir, "nakama-backup-01.dump")),
    false,
  );
  assert.equal(
    fs.existsSync(path.join(spacedDir, "nakama-backup-01.dump.sha256")),
    false,
  );
});

test("nas-backup and verify-deploy CLIs avoid circular ESM top-level-await deadlocks (exit 13 regression)", async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "nas-backup-cli-tla-"));
  const binDir = path.join(tmp, "bin");
  fs.mkdirSync(binDir, { recursive: true });
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const dockerStub = path.join(binDir, "docker");
  fs.writeFileSync(
    dockerStub,
    `#!/bin/sh
if [ "$1" = "compose" ]; then
  for arg in "$@"; do
    if [ "$arg" = "pg_restore" ] || echo "$arg" | grep -q "pg_restore"; then
      cat >/dev/null
    fi
  done
  exit 0
fi
exit 0
`,
    { mode: 0o755 },
  );

  const dumpPath = path.join(tmp, "nakama-backup-tla.dump");
  const payload = Buffer.from("PGDMP-CLI-TLA-REGRESSION");
  fs.writeFileSync(dumpPath, payload);
  const digest = crypto.createHash("sha256").update(payload).digest("hex");
  fs.writeFileSync(`${dumpPath}.sha256`, `${digest}  nakama-backup-tla.dump\n`);

  const envFile = path.join(tmp, ".env.nas");
  fs.writeFileSync(
    envFile,
    [
      "POSTGRES_PASSWORD=StrongDbValue987",
      "NAKAMA_BIND_HOST=127.0.0.1",
      "NAKAMA_SERVER_KEY=ci-synthetic-server-key",
      "NAKAMA_SESSION_ENCRYPTION_KEY=ci-synthetic-session-enc-key-32ch",
      "NAKAMA_SESSION_REFRESH_KEY=ci-synthetic-refresh-enc-key-32ch",
      "NAKAMA_CONSOLE_USER=ci-ops-admin",
      "NAKAMA_CONSOLE_PASSWORD=ci-synthetic-console-password",
      "NAKAMA_CONSOLE_SIGNING_KEY=ci-synthetic-signing-key-32ch",
      "NAKAMA_HTTP_KEY=ci-synthetic-http-key",
    ].join("\n") + "\n",
  );

  const server = http.createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      if (req.url?.startsWith("/v2/account/authenticate/device")) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ token: "stub-jwt-token" }));
        return;
      }
      if (req.url?.startsWith("/v2/rpc/tcg_health")) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            payload: JSON.stringify({
              ok: true,
              value: {
                ok: true,
                packCount: 1,
                skippedPackCount: 0,
                packs: [{ packId: "demo-elements" }],
              },
            }),
          }),
        );
        return;
      }
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "not found" }));
    });
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const addr = server.address();
  const nakamaUrl = `http://127.0.0.1:${addr.port}`;

  const cliEnv = {
    ...process.env,
    PATH: `${binDir}:${process.env.PATH || ""}`,
    NAKAMA_HTTP_URL: nakamaUrl,
  };

  const restoreRun = await runNodeCli(
    BACKUP_SCRIPT,
    [
      "restore",
      "--file",
      dumpPath,
      "--env-file",
      envFile,
      "--expect-packs",
      "1",
      "--json",
    ],
    { env: cliEnv },
  );
  assert.equal(
    restoreRun.status,
    0,
    `nas-backup restore exited ${restoreRun.status}: ${restoreRun.stderr}`,
  );
  assert.doesNotMatch(restoreRun.stderr, /unsettled top-level await/i);
  const parsedRestore = JSON.parse(restoreRun.stdout);
  assert.equal(parsedRestore.ok, true);
  assert.equal(parsedRestore.verified, true);
  assert.equal(parsedRestore.verifyReport.nakamaHealth.packCount, 1);

  const verifyRun = await runNodeCli(
    VERIFY_SCRIPT,
    [
      "--env-file",
      envFile,
      "--skip-nakama-smoke",
      "--max-backup-age-hours",
      "24",
      "--backup-dir",
      "nonexistent-ci-backup-check",
      "--json",
    ],
    { env: cliEnv },
  );
  assert.notEqual(verifyRun.status, 13, verifyRun.stderr);
  assert.doesNotMatch(verifyRun.stderr, /unsettled top-level await/i);
  assert.match(verifyRun.stderr, /No backups found/);
});
