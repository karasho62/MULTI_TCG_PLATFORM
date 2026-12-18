import assert from "node:assert/strict";
import { execFile as execFileCb, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFile = promisify(execFileCb);
import {
  deriveNakamaHttpUrlFromBindEnv,
  loadEnvFileSafe,
  parseVerifyArgs,
  runVerifyDeploy,
  validateNasEnv,
  verifyNakamaPromEndpoint,
  verifyStudioEndpoint,
} from "../verify-deploy.mjs";

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const VERIFY_SCRIPT = path.join(REPO_ROOT, "scripts", "verify-deploy.mjs");

function startHttpServer(handler) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(handler);
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve({
        url: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise((res) => server.close(() => res())),
      });
    });
  });
}

function makeValidNasEnv(overrides = {}) {
  return {
    POSTGRES_PASSWORD: "StrongDbValue987",
    NAKAMA_BIND_HOST: "127.0.0.1",
    NAKAMA_SERVER_KEY: "prod-server-key-alpha",
    NAKAMA_SESSION_ENCRYPTION_KEY: "prod-session-encryption-key-32ch",
    NAKAMA_SESSION_REFRESH_KEY: "prod-session-refresh-key-32chars",
    NAKAMA_CONSOLE_USER: "ops-admin",
    NAKAMA_CONSOLE_PASSWORD: "StrongConsoleValue987",
    NAKAMA_CONSOLE_SIGNING_KEY: "prod-console-signing-key-32chars",
    NAKAMA_HTTP_KEY: "prod-http-key-alpha",
    ...overrides,
  };
}

test("verify-deploy CLI handles --help and rejects unknown or incomplete flags with exit 2", () => {
  const help = spawnSync(process.execPath, [VERIFY_SCRIPT, "--help"], {
    encoding: "utf8",
  });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /--env-file/);

  const badFlag = spawnSync(process.execPath, [VERIFY_SCRIPT, "--bogus"], {
    encoding: "utf8",
  });
  assert.equal(badFlag.status, 2);

  const missingEnvFile = spawnSync(
    process.execPath,
    [VERIFY_SCRIPT, "--env-file"],
    { encoding: "utf8" },
  );
  assert.equal(missingEnvFile.status, 2);

  const parsed = parseVerifyArgs([
    "--env-file",
    ".env.nas",
    "--skip-nakama-smoke",
    "--json",
  ]);
  assert.equal(parsed.envFile, ".env.nas");
  assert.equal(parsed.skipNakamaSmoke, true);
  assert.equal(parsed.json, true);
});

test("validateNasEnv and loadEnvFileSafe enforce non-default secrets, URL-safe DB password, and symlink safety", (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "verify-deploy-env-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  assert.equal(validateNasEnv(makeValidNasEnv()).ok, true);

  assert.throws(
    () => validateNasEnv(makeValidNasEnv({ NAKAMA_SERVER_KEY: "defaultkey" })),
    (err) =>
      /dev-default credential/.test(err.message) &&
      err.message.includes("NAKAMA_SERVER_KEY"),
  );

  assert.throws(
    () =>
      validateNasEnv(
        makeValidNasEnv({ POSTGRES_PASSWORD: "REPLACE_WITH_SECRET" }),
      ),
    /template placeholder/,
  );

  assert.throws(
    () =>
      validateNasEnv(
        makeValidNasEnv({ POSTGRES_PASSWORD: "bad@pass:with/chars" }),
      ),
    (err) =>
      /URL-reserved/.test(err.message) &&
      !err.message.includes("bad@pass:with/chars"),
  );

  const envPath = path.join(tmp, ".env.nas");
  fs.writeFileSync(
    envPath,
    [
      "# comment",
      'POSTGRES_PASSWORD="StrongDbValue987"',
      "NAKAMA_BIND_HOST=127.0.0.1",
      "NAKAMA_SERVER_KEY='prod-server-key-alpha'",
    ].join("\n"),
  );
  const loaded = loadEnvFileSafe(".env.nas", tmp);
  assert.equal(loaded.POSTGRES_PASSWORD, "StrongDbValue987");
  assert.equal(loaded.NAKAMA_SERVER_KEY, "prod-server-key-alpha");

  const symEnv = path.join(tmp, ".env.sym");
  fs.symlinkSync(envPath, symEnv);
  assert.throws(
    () => loadEnvFileSafe(".env.sym", tmp),
    /must not be a symlink/,
  );
});

test("verifyStudioEndpoint and runVerifyDeploy validate Studio UI, health, Nakama status, and timeouts", async (t) => {
  let mode = "ok";
  const srv = await startHttpServer((req, res) => {
    if (mode === "slow") return;
    if (mode === "forbidden") {
      res.writeHead(403, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { code: "INVALID_HOST" } }));
      return;
    }
    if (req.url === "/") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end("<!doctype html><html><body>Studio</body></html>");
      return;
    }
    if (req.url === "/api/health") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, service: "multi-tcg-pack-studio" }));
      return;
    }
    if (req.url === "/api/nakama/status") {
      res.writeHead(200, { "Content-Type": "application/json" });
      if (mode === "offline") {
        res.end(JSON.stringify({ online: false, error: "Nakama unreachable" }));
        return;
      }
      res.end(
        JSON.stringify({
          online: true,
          packs: [{ packId: "demo-elements" }],
        }),
      );
      return;
    }
    res.writeHead(404).end("not found");
  });
  t.after(() => srv.close());

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "verify-deploy-full-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const envFile = path.join(tmp, ".env.nas");
  const valid = makeValidNasEnv();
  fs.writeFileSync(
    envFile,
    Object.entries(valid)
      .map(([k, v]) => `${k}=${v}`)
      .join("\n") + "\n",
  );

  const report = await runVerifyDeploy({
    root: tmp,
    envFile: ".env.nas",
    skipNakamaSmoke: true,
    env: { STUDIO_URL: `${srv.url}/` },
  });
  assert.equal(report.ok, true);
  assert.equal(report.envChecked?.checkedKeys, 9);
  assert.equal(report.studio?.nakamaOnline, true);
  assert.equal(report.studio?.packCount, 1);

  mode = "offline";
  await assert.rejects(
    () => verifyStudioEndpoint(srv.url, 1000),
    /reported Nakama offline.*Nakama unreachable/,
  );

  mode = "forbidden";
  await assert.rejects(
    () => verifyStudioEndpoint(srv.url, 1000),
    /returned HTTP 403/,
  );

  mode = "slow";
  await assert.rejects(
    () => verifyStudioEndpoint(srv.url, 80),
    /timed out after 80ms/,
  );
});

test("verifyNakamaHealth supports --health-only, --expect-packs, and fail-closed skippedPackCount checks", async (t) => {
  const parsed = parseVerifyArgs([
    "--health-only",
    "--expect-packs",
    "2",
    "--expect-zero-skipped",
  ]);
  assert.equal(parsed.healthOnly, true);
  assert.equal(parsed.expectPacks, 2);
  assert.equal(parsed.expectZeroSkipped, true);
  assert.throws(
    () => parseVerifyArgs(["--expect-packs", "0"]),
    /positive integer/,
  );

  let healthPayload = {
    ok: true,
    value: {
      service: "multi-tcg-platform",
      packCount: 2,
      skippedPackCount: 0,
      packs: ["demo-elements@1.0.0", "ext-pack@1.0.0"],
    },
  };
  const srv = await startHttpServer((req, res) => {
    if (req.url?.startsWith("/v2/account/authenticate/device")) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ token: "health-jwt" }));
      return;
    }
    if (req.url === "/v2/rpc/tcg_health") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ payload: JSON.stringify(healthPayload) }));
      return;
    }
    res.writeHead(404).end();
  });
  t.after(() => srv.close());

  const okReport = await runVerifyDeploy({
    healthOnly: true,
    expectPacks: 2,
    expectZeroSkipped: true,
    env: {
      NAKAMA_HTTP_URL: srv.url,
      NAKAMA_SERVER_KEY: "test-key",
    },
  });
  assert.equal(okReport.ok, true);
  assert.equal(okReport.nakamaSmoke, null);
  assert.equal(okReport.nakamaHealth?.packCount, 2);
  assert.equal(okReport.nakamaHealth?.skippedPackCount, 0);

  await assert.rejects(
    () =>
      runVerifyDeploy({
        healthOnly: true,
        expectPacks: 3,
        env: { NAKAMA_HTTP_URL: srv.url, NAKAMA_SERVER_KEY: "test-key" },
      }),
    /expected at least 3 pack\(s\), got 2/,
  );

  healthPayload = {
    ok: true,
    value: { packCount: 2, skippedPackCount: 1, packs: [] },
  };
  await assert.rejects(
    () =>
      runVerifyDeploy({
        healthOnly: true,
        expectZeroSkipped: true,
        env: { NAKAMA_HTTP_URL: srv.url, NAKAMA_SERVER_KEY: "test-key" },
      }),
    /reported 1 skipped pack/,
  );

  // Auto-derive NAKAMA_HTTP_URL from NAKAMA_BIND_HOST + NAKAMA_HTTP_PORT when omitted
  healthPayload = {
    ok: true,
    value: {
      service: "multi-tcg-platform",
      packCount: 2,
      skippedPackCount: 0,
      packs: ["demo-elements@1.0.0", "ext-pack@1.0.0"],
    },
  };
  const srvUrl = new URL(srv.url);
  assert.equal(
    deriveNakamaHttpUrlFromBindEnv({
      NAKAMA_BIND_HOST: "0.0.0.0",
      NAKAMA_HTTP_PORT: srvUrl.port,
    }),
    `http://127.0.0.1:${srvUrl.port}`,
  );
  assert.equal(
    deriveNakamaHttpUrlFromBindEnv({
      NAKAMA_HTTP_URL: "https://example.com:7443",
      NAKAMA_BIND_HOST: "127.0.0.1",
    }),
    "https://example.com:7443",
  );
  const derivedReport = await runVerifyDeploy({
    healthOnly: true,
    env: {
      NAKAMA_BIND_HOST: srvUrl.hostname,
      NAKAMA_HTTP_PORT: srvUrl.port,
      NAKAMA_SERVER_KEY: "test-key",
    },
  });
  assert.equal(derivedReport.nakamaHealth?.httpBase, srv.url);
});

test("runVerifyDeploy supports --max-backup-age-hours and --backup-dir for cron-safe ops checks", async (t) => {
  const parsed = parseVerifyArgs([
    "--skip-nakama-smoke",
    "--max-backup-age-hours",
    "26",
    "--backup-dir",
    "custom-backups",
  ]);
  assert.equal(parsed.maxBackupAgeHours, 26);
  assert.equal(parsed.backupDir, "custom-backups");
  assert.throws(
    () => parseVerifyArgs(["--max-backup-age-hours", "0"]),
    /positive number/,
  );

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "verify-backup-age-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const { runBackup } = await import("../nas-backup.mjs");
  const backup = runBackup({
    root: tmp,
    backupDir: "custom-backups",
    execFn: (_cmd, _args, opts) => {
      fs.writeSync(opts.stdio[1], Buffer.from("PGDMP-OPS"));
      return { status: 0, stdout: "", stderr: "" };
    },
    nowFn: () => new Date("2026-12-19T00:00:00.000Z"),
  });
  const t0 = new Date("2026-12-19T00:00:00.000Z").getTime() / 1000;
  fs.utimesSync(backup.dumpPath, t0, t0);

  const ok = await runVerifyDeploy({
    root: tmp,
    skipNakamaSmoke: true,
    backupDir: "custom-backups",
    maxBackupAgeHours: 24,
    nowFn: () => new Date("2026-12-19T10:00:00.000Z"),
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.backupHealth?.latest, path.basename(backup.dumpPath));
  assert.equal(ok.backupHealth?.ageHours, 10);

  await assert.rejects(
    () =>
      runVerifyDeploy({
        root: tmp,
        skipNakamaSmoke: true,
        backupDir: "custom-backups",
        maxBackupAgeHours: 24,
        nowFn: () => new Date("2026-12-20T02:00:00.000Z"),
      }),
    /stale/,
  );
});

test("runVerifyDeploy preserves --env-file NAKAMA_SERVER_KEY when process env provides empty Compose placeholders", async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "verify-empty-env-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const envFile = path.join(tmp, ".env.nas");
  fs.writeFileSync(
    envFile,
    [
      "POSTGRES_PASSWORD=StrongDbValue987",
      "NAKAMA_BIND_HOST=127.0.0.1",
      "NAKAMA_SERVER_KEY=file-env-secret-key",
      "NAKAMA_SESSION_ENCRYPTION_KEY=enc-key-value-32chars-12345678",
      "NAKAMA_SESSION_REFRESH_KEY=ref-key-value-32chars-12345678",
      "NAKAMA_CONSOLE_USER=ops-admin",
      "NAKAMA_CONSOLE_PASSWORD=StrongConsolePassword987",
      "NAKAMA_CONSOLE_SIGNING_KEY=sig-key-value-32chars-12345678",
      "NAKAMA_HTTP_KEY=file-http-key-987",
    ].join("\n") + "\n",
  );

  let seenAuthHeader = "";
  const srv = await startHttpServer((req, res) => {
    if (req.url?.startsWith("/v2/account/authenticate/device")) {
      seenAuthHeader = String(req.headers.authorization || "");
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ token: "empty-env-jwt" }));
      return;
    }
    if (req.url === "/v2/rpc/tcg_health") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          payload: JSON.stringify({
            ok: true,
            value: { packCount: 1, skippedPackCount: 0, packs: ["demo"] },
          }),
        }),
      );
      return;
    }
    res.writeHead(404).end();
  });
  t.after(() => srv.close());

  const report = await runVerifyDeploy({
    root: tmp,
    envFile,
    healthOnly: true,
    expectPacks: 1,
    env: {
      NAKAMA_HTTP_URL: srv.url,
      NAKAMA_SERVER_KEY: "",
      STUDIO_URL: "",
    },
  });
  assert.equal(report.ok, true);
  assert.equal(report.studio, null);
  assert.equal(
    seenAuthHeader,
    "Basic " + Buffer.from("file-env-secret-key:").toString("base64"),
  );
});

test("verify-deploy enforces --expect-pack-ids, failure budgets, --check-metrics, --expect-studio-staged-packs, and tcg-ops-report-1 JSON envelopes", async (t) => {
  const parsed = parseVerifyArgs([
    "--health-only",
    "--expect-pack-ids",
    "demo-elements,pack-b",
    "--max-replay-save-failures",
    "1",
    "--max-series-report-failures",
    "2",
    "--expect-studio-staged-packs",
    "3",
    "--check-metrics",
    "--json",
  ]);
  assert.deepEqual(parsed.expectPackIds, ["demo-elements", "pack-b"]);
  assert.equal(parsed.maxReplaySaveFailures, 1);
  assert.equal(parsed.maxSeriesReportFailures, 2);
  assert.equal(parsed.expectStudioStagedPacks, 3);
  assert.equal(parsed.checkMetrics, true);

  const nakamaSrv = await startHttpServer((req, res) => {
    if (req.url?.startsWith("/v2/account/authenticate/device")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ token: "smoke-token" }));
      return;
    }
    if (req.url === "/v2/rpc/tcg_health") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          payload: JSON.stringify({
            ok: true,
            value: {
              packCount: 1,
              skippedPackCount: 0,
              packs: ["demo-elements"],
              metrics: {
                replaySaveFailures: 2,
                seriesReportFailures: 0,
              },
            },
          }),
        }),
      );
      return;
    }
    if (req.url === "/v2/rpc/tcg_metrics") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          payload: "# TYPE tcg_active_matches gauge\ntcg_active_matches 0\n",
        }),
      );
      return;
    }
    res.writeHead(404);
    res.end();
  });
  t.after(() => nakamaSrv.close());

  const studioSrv = await startHttpServer((req, res) => {
    if (req.url === "/") {
      res.writeHead(200, { "content-type": "text/html" });
      res.end("<html><body>Pack Studio</body></html>");
      return;
    }
    if (req.url?.startsWith("/api/health")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          ok: true,
          service: "multi-tcg-pack-studio",
          nakamaOnline: true,
          packCount: 1,
          stagedPacksCount: 2,
        }),
      );
      return;
    }
    if (req.url === "/api/nakama/status") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          online: true,
          packs: [{ packId: "demo-elements" }],
        }),
      );
      return;
    }
    if (req.url === "/api/nakama/metrics") {
      res.writeHead(200, { "content-type": "text/plain; version=0.0.4" });
      res.end("# TYPE tcg_active_matches gauge\ntcg_active_matches 0\n");
      return;
    }
    res.writeHead(404);
    res.end();
  });
  t.after(() => studioSrv.close());

  const okStudio = await verifyStudioEndpoint(studioSrv.url, 2000, {
    checkMetrics: true,
    expectStudioStagedPacks: 2,
  });
  assert.equal(okStudio.metricsChecked, true);
  assert.equal(okStudio.stagedPacksCount, 2);

  await assert.rejects(
    () =>
      verifyStudioEndpoint(studioSrv.url, 2000, {
        expectStudioStagedPacks: 3,
      }),
    /stagedPacksCount=2.*expected >= 3/,
  );

  await assert.rejects(
    () =>
      runVerifyDeploy({
        root: REPO_ROOT,
        healthOnly: true,
        skipStudio: true,
        expectPackIds: ["missing-pack"],
        env: { NAKAMA_HTTP_URL: nakamaSrv.url },
      }),
    /missing expected pack\(s\): missing-pack/,
  );

  await assert.rejects(
    () =>
      runVerifyDeploy({
        root: REPO_ROOT,
        healthOnly: true,
        skipStudio: true,
        maxReplaySaveFailures: 1,
        env: { NAKAMA_HTTP_URL: nakamaSrv.url },
      }),
    /replaySaveFailures=2 exceeded max 1/,
  );

  const okReport = await runVerifyDeploy({
    root: REPO_ROOT,
    healthOnly: true,
    expectPackIds: ["demo-elements"],
    maxReplaySaveFailures: 2,
    maxSeriesReportFailures: 0,
    expectStudioStagedPacks: 2,
    checkMetrics: true,
    env: {
      NAKAMA_HTTP_URL: nakamaSrv.url,
      STUDIO_URL: studioSrv.url,
    },
  });
  assert.equal(okReport.schema, "tcg-ops-report-1");
  assert.equal(okReport.ok, true);
  assert.equal(okReport.studio.metricsChecked, true);

  const cliErr = spawnSync(
    process.execPath,
    [VERIFY_SCRIPT, "--unknown-flag", "--json"],
    { encoding: "utf8" },
  );
  assert.equal(cliErr.status, 2);
  const errEnv = JSON.parse(cliErr.stdout);
  assert.equal(errEnv.schema, "tcg-ops-report-1");
  assert.equal(errEnv.ok, false);
  assert.equal(errEnv.code, "VERIFY_DEPLOY_CLI_ERROR");
});

test("verify-deploy resolves NAS_BACKUP_DIR from .env.nas unless --backup-dir overrides and supports --nakama-prom-url", async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "verify-w15-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const envBackupDir = path.join(tmp, "nas-env-backups");
  const cliBackupDir = path.join(tmp, "cli-override-backups");
  for (const dir of [envBackupDir, cliBackupDir]) {
    fs.mkdirSync(dir, { recursive: true });
    const dumpPath = path.join(dir, "nakama-backup-20261219-060000.dump");
    fs.writeFileSync(dumpPath, `PGDMP-${path.basename(dir)}`);
    const digest = crypto
      .createHash("sha256")
      .update(fs.readFileSync(dumpPath))
      .digest("hex");
    fs.writeFileSync(
      `${dumpPath}.sha256`,
      `${digest}  nakama-backup-20261219-060000.dump\n`,
    );
    const tsSec = new Date("2026-12-19T06:00:00.000Z").getTime() / 1000;
    fs.utimesSync(dumpPath, tsSec, tsSec);
  }

  const envFile = path.join(tmp, ".env.nas");
  fs.writeFileSync(
    envFile,
    [
      "POSTGRES_PASSWORD=StrongDbValue987",
      "NAKAMA_BIND_HOST=127.0.0.1",
      "NAKAMA_SERVER_KEY=CustomLiveServerKey987",
      "NAKAMA_SESSION_ENCRYPTION_KEY=11223344556677889900aabbccddeeff",
      "NAKAMA_SESSION_REFRESH_KEY=ffeeddccbbaa00998877665544332211",
      "NAKAMA_CONSOLE_USER=ops-admin",
      "NAKAMA_CONSOLE_PASSWORD=StrongConsolePass456",
      "NAKAMA_CONSOLE_SIGNING_KEY=abcdef0123456789abcdef0123456789",
      "NAKAMA_HTTP_KEY=CustomHttpKey456",
      `NAS_BACKUP_DIR=${envBackupDir}`,
    ].join("\n") + "\n",
  );

  // Parsed --backup-dir stays null when omitted so NAS_BACKUP_DIR applies cleanly
  const defaultOpts = parseVerifyArgs([
    "--env-file",
    envFile,
    "--max-backup-age-hours",
    "26",
    "--skip-nakama-smoke",
    "--skip-studio",
  ]);
  assert.equal(defaultOpts.backupDir, null);

  const envResolved = await runVerifyDeploy({
    ...defaultOpts,
    root: tmp,
    nowFn: () => new Date("2026-12-19T10:00:00.000Z"),
  });
  assert.equal(envResolved.backupHealth.backupDir, envBackupDir);
  assert.equal(envResolved.backupHealth.sha256Verified, true);

  // Explicit --backup-dir overrides NAS_BACKUP_DIR from .env.nas
  const cliOpts = parseVerifyArgs([
    "--env-file",
    envFile,
    "--backup-dir",
    cliBackupDir,
    "--max-backup-age-hours",
    "26",
    "--skip-nakama-smoke",
    "--skip-studio",
  ]);
  const cliResolved = await runVerifyDeploy({
    ...cliOpts,
    root: tmp,
    nowFn: () => new Date("2026-12-19T10:00:00.000Z"),
  });
  assert.equal(cliResolved.backupHealth.backupDir, cliBackupDir);

  // Loopback :9100/metrics probe via --nakama-prom-url
  let promMode = "ok";
  const promSrv = await startHttpServer((req, res) => {
    if (req.url !== "/metrics") {
      res.writeHead(404).end("not found");
      return;
    }
    if (promMode === "503") {
      res.writeHead(503).end("unavailable");
      return;
    }
    if (promMode === "missing-gauge") {
      res
        .writeHead(200, { "content-type": "text/plain" })
        .end("go_goroutines 8\n");
      return;
    }
    if (promMode === "secret-leak") {
      res
        .writeHead(200, { "content-type": "text/plain" })
        .end("process_resident_memory_bytes 1024\n# CustomLiveServerKey987\n");
      return;
    }
    res
      .writeHead(200, { "content-type": "text/plain; version=0.0.4" })
      .end(
        "# TYPE process_resident_memory_bytes gauge\nprocess_resident_memory_bytes 4096\n",
      );
  });
  t.after(() => promSrv.close());

  assert.throws(
    () =>
      parseVerifyArgs([
        "--nakama-prom-url",
        "http://user:pass@127.0.0.1:9100/metrics",
      ]),
    /embedded credentials/,
  );

  const { stdout: promStdout } = await execFile(
    process.execPath,
    [
      VERIFY_SCRIPT,
      "--skip-nakama-smoke",
      "--skip-studio",
      "--nakama-prom-url",
      `${promSrv.url}/metrics`,
      "--json",
    ],
    { encoding: "utf8" },
  );
  const promReport = JSON.parse(promStdout);
  assert.equal(promReport.schema, "tcg-ops-report-1");
  assert.equal(promReport.ok, true);
  assert.deepEqual(promReport.nakamaProm, {
    ok: true,
    promUrl: `${promSrv.url}/metrics`,
  });

  promMode = "missing-gauge";
  await assert.rejects(
    () => verifyNakamaPromEndpoint(`${promSrv.url}/metrics`, 2000),
    /process_resident_memory_bytes/,
  );
  promMode = "503";
  await assert.rejects(
    () => verifyNakamaPromEndpoint(`${promSrv.url}/metrics`, 2000),
    /HTTP 503/,
  );
  promMode = "secret-leak";
  await assert.rejects(
    () =>
      verifyNakamaPromEndpoint(
        `${promSrv.url}/metrics`,
        2000,
        "CustomLiveServerKey987",
      ),
    /reflected a secret/,
  );
});
