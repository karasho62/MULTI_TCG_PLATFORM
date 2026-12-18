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
import {
  deriveNakamaHttpUrlFromBindEnv,
  loadEnvFileSafe,
  runVerifyDeploy,
  validateNasEnv,
} from "../verify-deploy.mjs";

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

test("nas-backup.sh forwards --project, Docker DNS NAKAMA_HTTP_URL/STUDIO_URL, cron-backup, and reload-nakama retries", (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "nas-backup-sh-ops-"));
  const binDir = path.join(tmp, "bin");
  const backupDir = path.join(tmp, "backups");
  fs.mkdirSync(binDir, { recursive: true });
  fs.mkdirSync(backupDir, { recursive: true });
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const envFile = path.join(tmp, ".env.nas");
  fs.writeFileSync(
    envFile,
    "POSTGRES_PASSWORD=StrongDbValue987\nNAKAMA_BIND_HOST=127.0.0.1\n",
  );
  const dockerLog = path.join(tmp, "docker-calls.log");
  const attemptFile = path.join(tmp, "verify-attempt.txt");
  const dockerStub = path.join(binDir, "docker");
  fs.writeFileSync(
    dockerStub,
    `#!/bin/sh
set -eu
printf '%s\n' "$*" >> "${dockerLog}"
if [ "\${STUB_DEAD_SERVICE:-0}" = "1" ] && echo " $* " | grep -q " ps -q "; then
  exit 0
fi
if echo " $* " | grep -q " ps -q "; then
  echo "stub-cid-123"
  exit 0
fi
if echo " $* " | grep -q " backup-runner"; then
  ts="20261219-010203-$$"
  printf 'PGDMP' > "${backupDir}/nakama-backup-$ts.dump"
  printf 'deadbeef  nakama-backup-%s.dump\n' "$ts" > "${backupDir}/nakama-backup-$ts.dump.sha256"
  exit 0
fi
if echo " $* " | grep -q " verify-runner" && [ "\${STUB_FAIL_FIRST_VERIFY:-0}" = "1" ]; then
  if [ ! -f "${attemptFile}" ]; then
    echo "1" > "${attemptFile}"
    exit 1
  fi
fi
exit 0
`,
    { mode: 0o755 },
  );

  // Stub `flock` cleanly so Linux and macOS runners both exercise `cron-backup` locking
  const flockStub = path.join(binDir, "flock");
  fs.writeFileSync(
    flockStub,
    `#!/bin/sh
set -eu
# Skip -n and lock file path, then exec command
shift 2
exec "$@"
`,
    { mode: 0o755 },
  );

  const shPath = path.join(REPO_ROOT, "scripts", "nas-backup.sh");
  const baseEnv = {
    ...process.env,
    PATH: `${binDir}:${process.env.PATH || ""}`,
    ENV_FILE: envFile,
    BACKUP_DIR: backupDir,
    FLOCK_BIN: flockStub,
    LOCK_FILE: path.join(tmp, "cron.lock"),
    VERIFY_RETRY_ATTEMPTS: "3",
    VERIFY_RETRY_DELAY_SEC: "0",
  };

  const verifyRes = spawnSync(
    "sh",
    [shPath, "--project", "multi-tcg", "verify"],
    {
      encoding: "utf8",
      env: {
        ...baseEnv,
        STUDIO_URL: "http://studio:4173",
        EXPECT_PACKS: "3",
      },
    },
  );
  assert.equal(verifyRes.status, 0, verifyRes.stderr);

  const reloadRes = spawnSync(
    "sh",
    [shPath, "--project=multi-tcg", "reload-nakama"],
    {
      encoding: "utf8",
      env: { ...baseEnv, STUB_FAIL_FIRST_VERIFY: "1" },
    },
  );
  assert.equal(reloadRes.status, 0, reloadRes.stderr);

  // Seed two older dumps so `cron-backup 1` creates a 3rd dump and prunes back to 1
  for (let i = 1; i <= 2; i++) {
    const oldDump = path.join(backupDir, `nakama-backup-old0${i}.dump`);
    fs.writeFileSync(oldDump, `OLD${i}`);
    fs.writeFileSync(`${oldDump}.sha256`, `abc  nakama-backup-old0${i}.dump\n`);
    fs.utimesSync(oldDump, i * 1000, i * 1000);
  }
  const cronRes = spawnSync("sh", [shPath, "cron-backup", "1"], {
    encoding: "utf8",
    env: { ...baseEnv, COMPOSE_PROJECT_NAME: "multi-tcg" },
  });
  assert.equal(cronRes.status, 0, cronRes.stderr);
  const remainingDumps = fs
    .readdirSync(backupDir)
    .filter((f) => f.endsWith(".dump"));
  assert.equal(remainingDumps.length, 1);

  const deadRes = spawnSync(
    "sh",
    [shPath, "--project", "wrong-proj", "backup"],
    {
      encoding: "utf8",
      env: { ...baseEnv, STUB_DEAD_SERVICE: "1" },
    },
  );
  assert.equal(deadRes.status, 1);
  assert.match(deadRes.stderr, /not running in this Compose project/);

  const calls = fs.readFileSync(dockerLog, "utf8");
  assert.match(
    calls,
    /-p multi-tcg --env-file .* -e NAKAMA_HTTP_URL=http:\/\/nakama:7350 -e STUDIO_URL=http:\/\/studio:4173 verify-runner .* --expect-packs 3/,
  );
  assert.match(calls, /-p multi-tcg --env-file .* restart nakama/);
  assert.match(
    calls,
    /-p multi-tcg --env-file .* --profile backup run --rm backup-runner/,
  );
});

test("multi-pack .env.nas integrates validateNasEnv, deriveNakamaHttpUrlFromBindEnv, runVerifyDeploy, and backup/restore", async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "nas-multipack-env-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const envFile = path.join(tmp, ".env.nas");
  fs.writeFileSync(
    envFile,
    [
      "COMPOSE_PROJECT_NAME=multi-tcg",
      "HOST_UID=1000",
      "HOST_GID=1000",
      "POSTGRES_PASSWORD=StrongDbValue987",
      "NAKAMA_BIND_HOST=example.com",
      "NAKAMA_HTTP_PORT=7350",
      "NAKAMA_SERVER_KEY=ci-synthetic-server-key",
      "NAKAMA_SESSION_ENCRYPTION_KEY=ci-synthetic-session-enc-key-32ch",
      "NAKAMA_SESSION_REFRESH_KEY=ci-synthetic-refresh-enc-key-32ch",
      "NAKAMA_CONSOLE_USER=ops-admin",
      "NAKAMA_CONSOLE_PASSWORD=StrongConsolePassword987",
      "NAKAMA_CONSOLE_SIGNING_KEY=ci-synthetic-signing-key-32ch",
      "NAKAMA_HTTP_KEY=ci-synthetic-http-key",
      "TCG_EXTERNAL_PACKS_MOUNT=../external-packs",
      "TCG_PACKS=/packs-in/pack-a/dist,/packs-in/pack-b/dist",
      "TCG_PACKS_SCAN_DIR=/packs-in",
      "NAKAMA_TLS_CERT_DIR=/tmp/certs",
      "STUDIO_ALLOWED_HOSTS=127.0.0.1:4173,127.0.0.1:7443",
      "STUDIO_ALLOWED_ORIGINS=https://127.0.0.1:7443",
    ].join("\n") + "\n",
  );

  const parsedEnv = loadEnvFileSafe(envFile, tmp);
  const envCheck = validateNasEnv(parsedEnv);
  assert.equal(envCheck.ok, true);
  assert.equal(
    deriveNakamaHttpUrlFromBindEnv(parsedEnv),
    "http://example.com:7350",
  );

  const backup = runBackup({
    root: tmp,
    execFn: (_cmd, _args, opts) => {
      fs.writeSync(opts.stdio[1], Buffer.from("PGDMP-MULTIPACK"));
      return { status: 0, stdout: "", stderr: "" };
    },
    nowFn: () => new Date("2026-12-19T06:00:00.000Z"),
  });
  const mtimeSec = new Date("2026-12-19T06:00:00.000Z").getTime() / 1000;
  fs.utimesSync(backup.dumpPath, mtimeSec, mtimeSec);

  const restored = await runRestore({
    root: tmp,
    file: backup.dumpPath,
    envFile,
    expectPacks: 3,
    execFn: (_cmd, args, opts) => {
      if (args.includes("pg_restore")) {
        const buf = Buffer.alloc(64);
        fs.readSync(opts.stdio[0], buf, 0, buf.length, null);
      }
      return { status: 0, stdout: "", stderr: "" };
    },
    verifyFn: async (vOpts) =>
      runVerifyDeploy(
        {
          ...vOpts,
          skipNakamaSmoke: true,
          skipStudio: true,
          maxBackupAgeHours: 24,
          nowFn: () => new Date("2026-12-19T12:00:00.000Z"),
        },
        {},
      ),
  });
  assert.equal(restored.ok, true);
  assert.equal(restored.verified, true);
  assert.equal(restored.verifyReport.envChecked.ok, true);
  assert.equal(restored.verifyReport.backupHealth.ageHours, 6);
  assert.equal(restored.verifyReport.backupHealth.sha256Verified, true);
});

test("nas-backup supports --project/-p, lists verify in usage error, and emits tcg-ops-report-1 JSON envelopes", () => {
  const parsed = parseBackupArgs([
    "backup",
    "--project",
    "custom-nas",
    "--json",
  ]);
  assert.equal(parsed.subcommand, "backup");
  assert.equal(parsed.project, "custom-nas");
  assert.equal(parsed.json, true);

  const parsedShort = parseBackupArgs([
    "restore",
    "-p",
    "short-nas",
    "--file",
    "a.dump",
  ]);
  assert.equal(parsedShort.project, "short-nas");

  const missingSub = spawnSync(process.execPath, [BACKUP_SCRIPT, "--json"], {
    encoding: "utf8",
  });
  assert.equal(missingSub.status, 2);
  const errJson = JSON.parse(missingSub.stdout);
  assert.equal(errJson.schema, "tcg-ops-report-1");
  assert.equal(errJson.ok, false);
  assert.match(errJson.error, /verify/);
});

test("nas-backup.sh resolves NAS_BACKUP_DIR from env file, forwards --check-metrics, and prunes safely", (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "nas-backup-sh-w14-"));
  const binDir = path.join(tmp, "bin");
  const customBackupDir = path.join(tmp, "custom-backups");
  fs.mkdirSync(binDir, { recursive: true });
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const envFile = path.join(tmp, ".env.nas");
  fs.writeFileSync(
    envFile,
    [
      "POSTGRES_PASSWORD=StrongDbValue987",
      "NAKAMA_BIND_HOST=127.0.0.1",
      `NAS_BACKUP_DIR="${customBackupDir}"`,
    ].join("\n") + "\n",
  );
  const dockerLog = path.join(tmp, "docker-calls.log");
  const dockerStub = path.join(binDir, "docker");
  fs.writeFileSync(
    dockerStub,
    `#!/bin/sh
set -eu
printf 'NAS_BACKUP_DIR=%s|%s\n' "\${NAS_BACKUP_DIR:-}" "$*" >> "${dockerLog}"
if echo " $* " | grep -q " ps -q "; then
  echo "stub-cid-123"
  exit 0
fi
if echo " $* " | grep -q " backup-runner"; then
  ts="20261219-090003"
  printf 'PGDMP' > "\${NAS_BACKUP_DIR}/nakama-backup-\${ts}.dump"
  printf 'deadbeef  nakama-backup-%s.dump\n' "\${ts}" > "\${NAS_BACKUP_DIR}/nakama-backup-\${ts}.dump.sha256"
  exit 0
fi
exit 0
`,
    { mode: 0o755 },
  );
  const flockStub = path.join(binDir, "flock");
  fs.writeFileSync(
    flockStub,
    `#!/bin/sh
set -eu
shift 2
exec "$@"
`,
    { mode: 0o755 },
  );

  const shPath = path.join(REPO_ROOT, "scripts", "nas-backup.sh");
  const baseEnv = {
    ...process.env,
    PATH: `${binDir}:${process.env.PATH || ""}`,
    ENV_FILE: envFile,
    FLOCK_BIN: flockStub,
    LOCK_FILE: path.join(tmp, "cron.lock"),
  };
  delete baseEnv.BACKUP_DIR;
  delete baseEnv.NAS_BACKUP_DIR;

  // Empty/non-existent directory prune exits 0 cleanly
  const emptyPrune = spawnSync("sh", [shPath, "prune", "1"], {
    encoding: "utf8",
    env: baseEnv,
  });
  assert.equal(emptyPrune.status, 0, emptyPrune.stderr);

  // Invalid keep counts fail with exit 2
  for (const badKeep of ["0", "abc"]) {
    const badRes = spawnSync("sh", [shPath, "prune", badKeep], {
      encoding: "utf8",
      env: baseEnv,
    });
    assert.equal(badRes.status, 2);
    assert.match(badRes.stderr, /positive integer/);
  }

  // Seed 2 timestamped dumps (+ space-named dump to validate NUL-delimited safety)
  fs.mkdirSync(customBackupDir, { recursive: true });
  const oldDump = path.join(
    customBackupDir,
    "nakama backup 20261219-090001.dump",
  );
  const midDump = path.join(
    customBackupDir,
    "nakama-backup-20261219-090002.dump",
  );
  fs.writeFileSync(oldDump, "OLD");
  fs.writeFileSync(`${oldDump}.sha256`, "aaa  old\n");
  fs.writeFileSync(midDump, "MID");
  fs.writeFileSync(`${midDump}.sha256`, "bbb  mid\n");
  fs.utimesSync(oldDump, 1000, 1000);
  fs.utimesSync(midDump, 2000, 2000);

  // cron-backup 1 creates 090003 and prunes old + mid + their .sha256 sidecars
  const cronRes = spawnSync("sh", [shPath, "cron-backup", "1"], {
    encoding: "utf8",
    env: baseEnv,
  });
  assert.equal(cronRes.status, 0, cronRes.stderr);
  assert.equal(fs.existsSync(oldDump), false);
  assert.equal(fs.existsSync(`${oldDump}.sha256`), false);
  assert.equal(fs.existsSync(midDump), false);
  assert.equal(fs.existsSync(`${midDump}.sha256`), false);

  const listRes = spawnSync("sh", [shPath, "list"], {
    encoding: "utf8",
    env: baseEnv,
  });
  assert.equal(listRes.status, 0, listRes.stderr);
  assert.match(listRes.stdout, /nakama-backup-20261219-090003\.dump/);

  // verify forwards --check-metrics when STUDIO_URL is set
  const verifyRes = spawnSync("sh", [shPath, "verify"], {
    encoding: "utf8",
    env: { ...baseEnv, STUDIO_URL: "http://studio:4173" },
  });
  assert.equal(verifyRes.status, 0, verifyRes.stderr);

  const calls = fs.readFileSync(dockerLog, "utf8");
  assert.match(
    calls,
    new RegExp(
      `NAS_BACKUP_DIR=${customBackupDir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\|.*backup-runner`,
    ),
  );
  assert.match(calls, /verify-runner .* --check-metrics .* --json/);
});
