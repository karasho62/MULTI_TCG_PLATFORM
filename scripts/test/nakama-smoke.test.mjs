import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import test from "node:test";
import {
  authDevice,
  closeActiveSockets,
  connectSocket,
  deriveNakamaWsUrl,
  fetchRawRpcText,
  normalizeNakamaHttpUrl,
  resolvePositiveTimeoutMs,
  resolveSmokeConfig,
  rpc,
  withStartupRetry,
} from "../nakama-smoke.mjs";

function startHttpServer(handler) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(handler);
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve({
        server,
        url: `http://127.0.0.1:${addr.port}`,
        close: () =>
          new Promise((res) => {
            server.close(() => res());
          }),
      });
    });
  });
}

function getUnusedPort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
  });
}

test("normalizeNakamaHttpUrl and deriveNakamaWsUrl handle http/https, subpaths, and reject unsafe URLs", () => {
  assert.equal(
    normalizeNakamaHttpUrl("http://127.0.0.1:7350"),
    "http://127.0.0.1:7350",
  );
  assert.equal(
    normalizeNakamaHttpUrl("https://example.com/"),
    "https://example.com",
  );
  assert.equal(
    normalizeNakamaHttpUrl("  HTTPS://example.com:8443/nakama///  "),
    "https://example.com:8443/nakama",
  );

  assert.equal(
    deriveNakamaWsUrl("http://127.0.0.1:7350"),
    "ws://127.0.0.1:7350",
  );
  assert.equal(deriveNakamaWsUrl("https://example.com/"), "wss://example.com");
  assert.equal(
    deriveNakamaWsUrl("https://example.com:8443/nakama/"),
    "wss://example.com:8443/nakama",
  );

  assert.throws(() => normalizeNakamaHttpUrl(""), /must not be empty/);
  assert.throws(
    () => normalizeNakamaHttpUrl("ws://example.com:7350"),
    /expected http: or https:/,
  );
  assert.throws(
    () => normalizeNakamaHttpUrl("https://user:secret-pass@example.com:7350"),
    (err) =>
      /embedded credentials are not allowed/.test(err.message) &&
      !err.message.includes("secret-pass"),
  );
  assert.throws(
    () => normalizeNakamaHttpUrl("https://example.com/?token=bad"),
    /query strings and hash fragments are not supported/,
  );
});

test("resolveSmokeConfig handles remote URLs, server keys, ports, and timeout bounds", () => {
  const defaults = resolveSmokeConfig({});
  assert.deepEqual(defaults, {
    httpBase: "http://127.0.0.1:7350",
    wsBase: "ws://127.0.0.1:7350",
    serverKey: "defaultkey",
    httpTimeoutMs: 10_000,
    wsTimeoutMs: 10_000,
  });

  const remote = resolveSmokeConfig({
    NAKAMA_HTTP_URL: "https://example.com:7350/",
    NAKAMA_SERVER_KEY: "  remote-key-123  ",
    NAKAMA_HTTP_TIMEOUT_MS: "25000",
    NAKAMA_WS_TIMEOUT_MS: "30000",
  });
  assert.deepEqual(remote, {
    httpBase: "https://example.com:7350",
    wsBase: "wss://example.com:7350",
    serverKey: "remote-key-123",
    httpTimeoutMs: 25_000,
    wsTimeoutMs: 30_000,
  });

  const portOnly = resolveSmokeConfig({
    NAKAMA_HTTP_PORT: "17350",
    NAKAMA_SERVER_KEY: "",
  });
  assert.equal(portOnly.httpBase, "http://127.0.0.1:17350");
  assert.equal(portOnly.wsBase, "ws://127.0.0.1:17350");
  assert.equal(portOnly.serverKey, "defaultkey");

  assert.throws(
    () => resolveSmokeConfig({ NAKAMA_SERVER_KEY: "   " }),
    /must not be whitespace-only/,
  );
  assert.throws(
    () => resolvePositiveTimeoutMs("0", 10_000, "NAKAMA_HTTP_TIMEOUT_MS"),
    /must be > 0ms/,
  );
  assert.throws(
    () => resolvePositiveTimeoutMs("abc", 10_000, "NAKAMA_WS_TIMEOUT_MS"),
    /expected positive integer/,
  );
});

test("authDevice, rpc, and withStartupRetry enforce auth, timeouts, and clean error reporting", async (t) => {
  let authAttempts = 0;
  let seenAuthHeader = "";
  const srv = await startHttpServer((req, res) => {
    if (req.url?.startsWith("/v2/account/authenticate/device")) {
      authAttempts++;
      seenAuthHeader = req.headers.authorization || "";
      if (req.headers["x-test-mode"] === "slow") return;
      if (
        seenAuthHeader !==
        `Basic ${Buffer.from("my-nas-key:").toString("base64")}`
      ) {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ message: "Unauthorized" }));
        return;
      }
      if (authAttempts === 1) {
        res.writeHead(503, { "Content-Type": "text/plain" });
        res.end("upstream starting");
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ token: "jwt-test-token" }));
      return;
    }
    if (req.url === "/v2/rpc/tcg_health") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ payload: JSON.stringify({ ok: true }) }));
      return;
    }
    if (req.url === "/v2/rpc/bad_payload") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ notPayload: true }));
      return;
    }
    res.writeHead(404).end("not found");
  });
  t.after(() => srv.close());

  const badKeyConfig = resolveSmokeConfig({
    NAKAMA_HTTP_URL: srv.url,
    NAKAMA_SERVER_KEY: "wrong-secret-key",
    NAKAMA_HTTP_TIMEOUT_MS: "1000",
  });
  let badKeyCalls = 0;
  await assert.rejects(
    () =>
      withStartupRetry(
        () => {
          badKeyCalls++;
          return authDevice("dev-1", badKeyConfig);
        },
        "authDevice(bad)",
        0,
      ),
    (err) =>
      /Auth failed \(401\)/.test(err.message) &&
      /verify NAKAMA_SERVER_KEY/.test(err.message) &&
      !err.message.includes("wrong-secret-key"),
  );
  assert.equal(badKeyCalls, 1, "401 must fail fast without startup retries");

  const goodConfig = resolveSmokeConfig({
    NAKAMA_HTTP_URL: srv.url,
    NAKAMA_SERVER_KEY: "my-nas-key",
    NAKAMA_HTTP_TIMEOUT_MS: "1000",
  });
  const token = await withStartupRetry(
    () => authDevice("dev-2", goodConfig),
    "authDevice(good)",
    0,
  );
  assert.equal(token, "jwt-test-token");
  assert.equal(authAttempts, 2, "503 must retry transiently and succeed");

  const health = await rpc(token, "tcg_health", {}, goodConfig);
  assert.deepEqual(health, { ok: true });

  await assert.rejects(
    () => rpc(token, "bad_payload", {}, goodConfig),
    /RPC bad_payload returned invalid JSON payload/,
  );

  // Verify AbortSignal timeout produces clean error message
  const slowSrv = await startHttpServer(() => {
    // intentionally never respond to trigger timeout
  });
  t.after(() => slowSrv.close());
  const slowConfig = resolveSmokeConfig({
    NAKAMA_HTTP_URL: slowSrv.url,
    NAKAMA_HTTP_TIMEOUT_MS: "80",
  });
  await assert.rejects(
    () => authDevice("dev-slow", slowConfig),
    /timed out after 80ms/,
  );
});

test("connectSocket reports connection failures and timeouts cleanly without leaking token", async (t) => {
  t.after(() => closeActiveSockets());
  const closedPort = await getUnusedPort();
  const cfg = resolveSmokeConfig({
    NAKAMA_HTTP_URL: `http://127.0.0.1:${closedPort}`,
    NAKAMA_WS_TIMEOUT_MS: "500",
  });
  await assert.rejects(
    () => connectSocket("super-secret-jwt-token", cfg, 500),
    (err) =>
      err.message.includes(cfg.wsBase) &&
      !err.message.includes("super-secret-jwt-token"),
  );

  // Also test connectTimeoutMs against a silent TCP listener that stalls handshake.
  const sockets = new Set();
  const silentSrv = await new Promise((resolve, reject) => {
    const srv = net.createServer((sock) => {
      sockets.add(sock);
      sock.on("close", () => sockets.delete(sock));
    });
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => resolve(srv));
  });
  t.after(async () => {
    for (const sock of sockets) sock.destroy();
    await new Promise((res) => silentSrv.close(() => res()));
  });
  const silentPort = silentSrv.address().port;
  const timeoutCfg = resolveSmokeConfig({
    NAKAMA_HTTP_URL: `http://127.0.0.1:${silentPort}`,
    NAKAMA_WS_TIMEOUT_MS: "100",
  });
  await assert.rejects(
    () => connectSocket("super-secret-jwt-token", timeoutCfg, 100),
    (err) =>
      /WebSocket connect timeout after 100ms/.test(err.message) &&
      err.message.includes(timeoutCfg.wsBase) &&
      !err.message.includes("super-secret-jwt-token"),
  );
});

test("fetchRawRpcText double-encodes JSON string body for Nakama RPC, unwraps JSON string payloads, accepts plain text, and fails cleanly on timeout", async (t) => {
  const seenBodies = [];
  const srv = await startHttpServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      seenBodies.push(Buffer.concat(chunks).toString("utf8"));
      if (req.url === "/v2/rpc/tcg_metrics") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            payload: "# TYPE tcg_active_matches gauge\ntcg_active_matches 0\n",
          }),
        );
        return;
      }
      if (req.url === "/v2/rpc/plain_text") {
        res.writeHead(200, { "content-type": "text/plain" });
        res.end("# TYPE raw_metric gauge\nraw_metric 1\n");
        return;
      }
      res.writeHead(500);
      res.end("boom");
    });
  });
  t.after(() => srv.close());

  const cfg = resolveSmokeConfig({
    NAKAMA_HTTP_URL: srv.url,
    NAKAMA_HTTP_TIMEOUT_MS: "500",
  });
  const prom = await fetchRawRpcText("tok-a", "tcg_metrics", {}, cfg);
  assert.match(prom, /# TYPE tcg_active_matches gauge/);
  const plain = await fetchRawRpcText("tok-a", "plain_text", '{"ping":1}', cfg);
  assert.match(plain, /raw_metric 1/);
  assert.equal(seenBodies.length, 2);
  for (const rawBody of seenBodies) {
    assert.equal(typeof JSON.parse(rawBody), "string");
  }
  assert.equal(JSON.parse(seenBodies[0]), "{}");
  assert.equal(JSON.parse(seenBodies[1]), '{"ping":1}');

  const slowSrv = await startHttpServer(() => {});
  t.after(() => slowSrv.close());
  const slowCfg = resolveSmokeConfig({
    NAKAMA_HTTP_URL: slowSrv.url,
    NAKAMA_HTTP_TIMEOUT_MS: "60",
  });
  await assert.rejects(
    () => fetchRawRpcText("secret-tok", "tcg_metrics", {}, slowCfg),
    (err) =>
      /timed out after 60ms/.test(err.message) &&
      !err.message.includes("secret-tok"),
  );
});
