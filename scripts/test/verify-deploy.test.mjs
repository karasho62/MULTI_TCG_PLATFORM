import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  loadEnvFileSafe,
  parseVerifyArgs,
  runVerifyDeploy,
  validateNasEnv,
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
