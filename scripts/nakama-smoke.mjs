#!/usr/bin/env node
/**
 * Real end-to-end smoke test against live Nakama 3.34.0 Docker stack.
 * Exercises HTTP auth, pack registry RPCs, deck storage/validation, private rooms
 * (hotseat + practice bot + multiplayer), real WebSocket gameplay & spectator
 * projection masking, replay persistence, and 2on2/3on3 Team Series rooms.
 */
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resolveNakamaHttpUrl } from "./godot-runner.mjs";

const DEFAULT_HTTP_TIMEOUT_MS = 10_000;
const DEFAULT_WS_TIMEOUT_MS = 10_000;
const activeSockets = new Set();

export function normalizeNakamaHttpUrl(rawUrl, envName = "NAKAMA_HTTP_URL") {
  const trimmed = typeof rawUrl === "string" ? rawUrl.trim() : "";
  if (!trimmed) {
    throw new Error(`Invalid ${envName}: URL must not be empty`);
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch (err) {
    throw new Error(`Invalid ${envName} "${trimmed}": ${err.message}`, {
      cause: err,
    });
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(
      `Invalid ${envName} protocol "${parsed.protocol}": expected http: or https:`,
    );
  }
  if (parsed.username || parsed.password) {
    throw new Error(`Invalid ${envName}: embedded credentials are not allowed`);
  }
  if (parsed.search || parsed.hash) {
    throw new Error(
      `Invalid ${envName} "${trimmed}": query strings and hash fragments are not supported`,
    );
  }
  const cleanPath = parsed.pathname.replace(/\/+$/, "");
  return `${parsed.origin}${cleanPath}`;
}

export function deriveNakamaWsUrl(httpBaseUrl) {
  const normalized = normalizeNakamaHttpUrl(httpBaseUrl);
  const parsed = new URL(normalized);
  const wsProtocol = parsed.protocol === "https:" ? "wss:" : "ws:";
  const cleanPath = parsed.pathname.replace(/\/+$/, "");
  return `${wsProtocol}//${parsed.host}${cleanPath}`;
}

export async function fetchRawRpcText(token, id, body = {}, config) {
  let res;
  try {
    res = await fetch(`${config.httpBase}/v2/rpc/${id}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(
        typeof body === "string" ? body : JSON.stringify(body),
      ),
      signal: AbortSignal.timeout(config.httpTimeoutMs),
    });
  } catch (err) {
    if (err?.name === "TimeoutError") {
      throw new Error(
        `RPC ${id} timed out after ${config.httpTimeoutMs}ms at ${config.httpBase}`,
        { cause: err },
      );
    }
    throw new Error(
      `RPC ${id} failed at ${config.httpBase}: ${err?.message || err}`,
      { cause: err },
    );
  }
  const rawText = await res.text();
  assert.equal(
    res.status,
    200,
    `RPC ${id} HTTP ${res.status} at ${config.httpBase}: ${rawText}`,
  );
  try {
    const outer = JSON.parse(rawText);
    if (outer && typeof outer.payload === "string") {
      return outer.payload;
    }
  } catch {
    // Plain text response returned directly without JSON envelope
  }
  return rawText;
}

export function resolvePositiveTimeoutMs(rawValue, fallbackMs, envName) {
  if (rawValue === undefined || rawValue === null) return fallbackMs;
  const raw = String(rawValue).trim();
  if (!raw) return fallbackMs;
  if (!/^\d+$/.test(raw)) {
    throw new Error(
      `Invalid ${envName} "${raw}": expected positive integer milliseconds`,
    );
  }
  const ms = Number(raw);
  if (!Number.isSafeInteger(ms) || ms <= 0) {
    throw new Error(`Invalid ${envName} "${raw}": must be > 0ms`);
  }
  return ms;
}

export function resolveSmokeConfig(env = process.env) {
  const rawHttp = resolveNakamaHttpUrl(env) || "http://127.0.0.1:7350";
  const httpBase = normalizeNakamaHttpUrl(rawHttp);
  const wsBase = deriveNakamaWsUrl(httpBase);
  let serverKey = "defaultkey";
  if (env.NAKAMA_SERVER_KEY !== undefined && env.NAKAMA_SERVER_KEY !== null) {
    const rawKey = String(env.NAKAMA_SERVER_KEY);
    const trimmedKey = rawKey.trim();
    if (rawKey.length > 0 && !trimmedKey) {
      throw new Error("Invalid NAKAMA_SERVER_KEY: must not be whitespace-only");
    }
    if (trimmedKey) serverKey = trimmedKey;
  }
  const httpTimeoutMs = resolvePositiveTimeoutMs(
    env.NAKAMA_HTTP_TIMEOUT_MS,
    DEFAULT_HTTP_TIMEOUT_MS,
    "NAKAMA_HTTP_TIMEOUT_MS",
  );
  const wsTimeoutMs = resolvePositiveTimeoutMs(
    env.NAKAMA_WS_TIMEOUT_MS,
    DEFAULT_WS_TIMEOUT_MS,
    "NAKAMA_WS_TIMEOUT_MS",
  );
  return { httpBase, wsBase, serverKey, httpTimeoutMs, wsTimeoutMs };
}

export function closeActiveSockets() {
  for (const ws of Array.from(activeSockets)) {
    try {
      if (ws.readyState < WebSocket.CLOSING) ws.close();
    } catch {
      /* ignore cleanup errors */
    }
  }
  activeSockets.clear();
}

export async function authDevice(deviceId, config) {
  let res;
  try {
    res = await fetch(
      `${config.httpBase}/v2/account/authenticate/device?create=true`,
      {
        signal: AbortSignal.timeout(config.httpTimeoutMs),
        method: "POST",
        headers: {
          Authorization:
            "Basic " + Buffer.from(`${config.serverKey}:`).toString("base64"),
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ id: deviceId }),
      },
    );
  } catch (err) {
    if (err?.name === "TimeoutError") {
      throw new Error(
        `Nakama HTTP auth request timed out after ${config.httpTimeoutMs}ms at ${config.httpBase}`,
        { cause: err },
      );
    }
    throw new Error(
      `Nakama HTTP auth request failed at ${config.httpBase} (${err?.message || err}). Is the Nakama server reachable?`,
      { cause: err },
    );
  }
  const rawText = await res.text();
  if (res.status === 401 || res.status === 403) {
    throw new Error(
      `Auth failed (${res.status}) at ${config.httpBase} (verify NAKAMA_SERVER_KEY): ${rawText}`,
    );
  }
  assert.equal(
    res.status,
    200,
    `Auth failed (${res.status}) at ${config.httpBase}: ${rawText}`,
  );
  let data;
  try {
    data = JSON.parse(rawText);
  } catch (err) {
    throw new Error(`Auth returned invalid JSON: ${rawText}`, { cause: err });
  }
  assert.ok(
    typeof data?.token === "string" && data.token.length > 0,
    `Auth response missing token: ${rawText}`,
  );
  return data.token;
}

export async function rpc(token, id, body = {}, config) {
  let res;
  try {
    res = await fetch(`${config.httpBase}/v2/rpc/${id}`, {
      signal: AbortSignal.timeout(config.httpTimeoutMs),
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(JSON.stringify(body)),
    });
  } catch (err) {
    if (err?.name === "TimeoutError") {
      throw new Error(
        `RPC ${id} timed out after ${config.httpTimeoutMs}ms at ${config.httpBase}`,
        { cause: err },
      );
    }
    throw new Error(
      `RPC ${id} request failed at ${config.httpBase} (${err?.message || err})`,
      { cause: err },
    );
  }
  const rawText = await res.text();
  assert.equal(
    res.status,
    200,
    `RPC ${id} HTTP ${res.status} at ${config.httpBase}: ${rawText}`,
  );
  try {
    const outer = JSON.parse(rawText);
    if (typeof outer?.payload !== "string") {
      throw new Error("missing string payload");
    }
    return JSON.parse(outer.payload);
  } catch (err) {
    throw new Error(`RPC ${id} returned invalid JSON payload: ${rawText}`, {
      cause: err,
    });
  }
}

export function connectSocket(
  token,
  config,
  connectTimeoutMs = config.wsTimeoutMs,
) {
  return new Promise((resolve, reject) => {
    let ws;
    try {
      ws = new WebSocket(
        `${config.wsBase}/ws?lang=en&status=false&token=${encodeURIComponent(token)}`,
      );
    } catch (err) {
      reject(
        new Error(
          `WebSocket init failed at ${config.wsBase} (${err?.message || err})`,
          { cause: err },
        ),
      );
      return;
    }
    activeSockets.add(ws);
    const inbox = [];
    const waiters = [];
    let opened = false;
    let failed = false;
    let lastConnectError = null;
    let closeFallbackTimer = null;

    function cleanupHandlers() {
      ws.onopen = null;
      ws.onerror = null;
      ws.onclose = null;
      ws.onmessage = null;
    }

    function fail(error) {
      if (failed) return;
      failed = true;
      clearTimeout(deadline);
      if (closeFallbackTimer !== null) {
        clearTimeout(closeFallbackTimer);
        closeFallbackTimer = null;
      }
      activeSockets.delete(ws);
      cleanupHandlers();
      if (!opened) reject(error);
      for (const waiter of waiters.splice(0)) {
        clearTimeout(waiter.timer);
        waiter.reject(error);
      }
      try {
        if (ws.readyState < WebSocket.CLOSING) ws.close();
      } catch {
        /* ignore close errors */
      }
    }

    const deadline = setTimeout(() => {
      const timeoutErr = new Error(
        `WebSocket connect timeout after ${connectTimeoutMs}ms at ${config.wsBase}`,
      );
      if (!opened && ws.readyState < WebSocket.CLOSED) {
        if (!lastConnectError) lastConnectError = timeoutErr;
        try {
          if (ws.readyState < WebSocket.CLOSING) ws.close();
        } catch {
          /* ignore close errors */
        }
        if (closeFallbackTimer === null) {
          closeFallbackTimer = setTimeout(
            () => fail(lastConnectError ?? timeoutErr),
            50,
          );
        }
        return;
      }
      fail(timeoutErr);
    }, connectTimeoutMs);

    ws.onerror = (ev) => {
      const detail = ev?.error?.message || ev?.message;
      const suffix = detail ? ` (${detail})` : "";
      const err = new Error(
        `WebSocket error at ${config.wsBase}${suffix}`,
        ev?.error ? { cause: ev.error } : undefined,
      );
      // During initial handshake, wait briefly for the paired close event so undici
      // finishes tearing down the socket without stalling if onclose is omitted.
      if (!opened) {
        if (!lastConnectError) lastConnectError = err;
        if (closeFallbackTimer === null) {
          closeFallbackTimer = setTimeout(
            () => fail(lastConnectError ?? err),
            25,
          );
        }
        return;
      }
      fail(err);
    };

    ws.onclose = (event) => {
      const reason = event.reason ? `: ${event.reason}` : "";
      fail(
        lastConnectError ??
          new Error(
            `WebSocket closed at ${config.wsBase} (${event.code}${reason})`,
          ),
      );
    };

    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(String(ev.data));
        const i = waiters.findIndex((w) => w.pred(msg));
        if (i < 0) inbox.push(msg);
        else {
          const [w] = waiters.splice(i, 1);
          clearTimeout(w.timer);
          w.resolve(msg);
        }
      } catch (err) {
        fail(err);
      }
    };

    ws.onopen = () => {
      opened = true;
      clearTimeout(deadline);
      resolve({
        ws,
        send(obj) {
          if (ws.readyState !== WebSocket.OPEN) {
            throw new Error("WebSocket is not open");
          }
          ws.send(JSON.stringify(obj));
        },
        waitFor(
          pred,
          timeoutMs = Math.max(8000, config.wsTimeoutMs),
          label = "message",
        ) {
          if (ws.readyState !== WebSocket.OPEN)
            return Promise.reject(
              new Error(`WebSocket closed while waiting for ${label}`),
            );
          let idx;
          try {
            idx = inbox.findIndex(pred);
          } catch (err) {
            return Promise.reject(err);
          }
          if (idx >= 0) return Promise.resolve(inbox.splice(idx, 1)[0]);
          return new Promise((res, rej) => {
            const entry = { pred, resolve: res, reject: rej };
            entry.timer = setTimeout(() => {
              const i = waiters.indexOf(entry);
              if (i >= 0) waiters.splice(i, 1);
              rej(
                new Error(
                  `WebSocket wait timeout (${label}) after ${timeoutMs}ms`,
                ),
              );
            }, timeoutMs);
            waiters.push(entry);
          });
        },
        close() {
          ws.close();
        },
      });
    };
  });
}

function decodeMatchData(msg) {
  return JSON.parse(
    Buffer.from(msg.match_data.data, "base64").toString("utf8"),
  );
}

function tryDecodeMatchData(msg, opCode = null) {
  if (!msg?.match_data || typeof msg.match_data.data !== "string") return null;
  if (opCode !== null && Number(msg.match_data.op_code) !== opCode) return null;
  try {
    return decodeMatchData(msg);
  } catch {
    return null;
  }
}

function hasActionableOrTerminalState(proj) {
  return Boolean(
    proj &&
    (proj.legalActions?.prompt ||
      (Array.isArray(proj.legalActions?.actions) &&
        proj.legalActions.actions.length > 0) ||
      proj.gameOver),
  );
}

function assertHiddenHandsForSpectator(proj, contextLabel) {
  const hands = proj.zones.filter((zone) => zone.zoneId === "hand");
  assert.ok(hands.length > 0, `${contextLabel}: expected hand zones`);
  for (const hand of hands) {
    assert.ok(
      hand.entities.every(
        (e) => e.hidden === true && !Object.hasOwn(e, "cardId"),
      ),
      `${contextLabel}: spectator must not see hidden hands`,
    );
  }
}

export async function withStartupRetry(fn, label, delayMs = 1000) {
  let lastErr;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      const msg = String(err?.message || err);
      const retryable =
        /request failed|timed out|HTTP 502|HTTP 503|HTTP 504|\(502\)|\(503\)|\(504\)|fetch failed/i.test(
          msg,
        );
      if (!retryable || attempt === 3) throw err;
      console.warn(
        `Retrying ${label} (attempt ${attempt}/3) after transient startup error: ${msg}`,
      );
      if (delayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }
  }
  throw lastErr;
}

export async function main(env = process.env) {
  const config = resolveSmokeConfig(env);
  console.log(
    `Running Nakama smoke suite against ${config.httpBase} (${config.wsBase})`,
  );
  const tokA = await withStartupRetry(
    () => authDevice(`smoke-user-a-${Date.now()}`, config),
    "authDevice(userA)",
  );
  const tokB = await withStartupRetry(
    () => authDevice(`smoke-user-b-${Date.now()}`, config),
    "authDevice(userB)",
  );

  // 1. Health & dynamic pack list
  const health = await withStartupRetry(
    () => rpc(tokA, "tcg_health", {}, config),
    "tcg_health",
  );
  assert.equal(health.ok, true, JSON.stringify(health));
  assert.ok(health.value.packCount >= 1);
  console.log("✔ tcg_health:", health.value.packs.join(", "));

  const promText = await fetchRawRpcText(tokA, "tcg_metrics", {}, config);
  assert.ok(
    promText.includes("# TYPE tcg_active_matches gauge"),
    "tcg_metrics must expose tcg_active_matches gauge",
  );
  assert.ok(
    promText.includes("# TYPE tcg_match_loop_duration_seconds histogram"),
    "tcg_metrics must expose tcg_match_loop_duration_seconds histogram",
  );
  assert.match(
    promText,
    /^tcg_installed_packs [1-9]\d*$/m,
    "tcg_metrics must report at least one installed pack",
  );
  assert.match(
    promText,
    /^tcg_pack_loaded\{pack_id="demo-elements"\} [01]$/m,
    "tcg_metrics must expose demo-elements pack_loaded gauge (0 or 1 per Goja VM)",
  );
  assert.ok(
    !promText.includes(tokA) &&
      !promText.includes(tokB) &&
      (!config.serverKey ||
        config.serverKey.length < 4 ||
        !promText.includes(config.serverKey)),
    "tcg_metrics output must never leak tokens or server keys",
  );
  console.log("✔ tcg_metrics Prometheus exposition verified");

  // Non-destructive ops prune bounds & RPC smoke checks
  const badRoomPrune = await rpc(
    tokA,
    "tcg_ops_prune_rooms",
    { maxDeletes: 101 },
    config,
  );
  assert.equal(badRoomPrune.ok, false);
  const safeRoomPrune = await rpc(
    tokA,
    "tcg_ops_prune_rooms",
    {
      maxDeletes: 10,
      finishedTtlMs: 86_400_000,
      abandonedTtlMs: 86_400_000,
    },
    config,
  );
  assert.equal(safeRoomPrune.ok, true, JSON.stringify(safeRoomPrune));
  assert.equal(typeof safeRoomPrune.value.deletedRooms, "number");

  const badReplayPrune = await rpc(
    tokA,
    "tcg_ops_prune_replays",
    { maxDeletes: 101 },
    config,
  );
  assert.equal(badReplayPrune.ok, false);
  const safeReplayPrune = await rpc(
    tokA,
    "tcg_ops_prune_replays",
    { maxDeletes: 10, maxAgeMs: 86_400_000 },
    config,
  );
  assert.equal(safeReplayPrune.ok, true, JSON.stringify(safeReplayPrune));
  assert.equal(typeof safeReplayPrune.value.deletedOrphans, "number");
  assert.equal(typeof safeReplayPrune.value.deletedExpired, "number");
  console.log("✔ Ops prune RPC bounds checks passed");

  const list = await rpc(tokA, "tcg_list_packs", {}, config);
  assert.equal(list.ok, true);
  const demoPack = list.value.packs.find((p) => p.packId === "demo-elements");
  assert.ok(demoPack, "demo-elements pack must be mounted");

  const clientPack = await rpc(
    tokA,
    "tcg_get_pack",
    {
      packId: "demo-elements",
    },
    config,
  );
  assert.equal(clientPack.ok, true);
  assert.equal(Object.keys(clientPack.value.catalog.cards).length, 16);
  console.log("✔ tcg_get_pack loaded 16 cards + client presentation schema");

  // 2. Deck Lab storage (draft + legal validation)
  const draft = await rpc(
    tokA,
    "tcg_deck_save",
    {
      packId: "demo-elements",
      formatId: "demo-1v1",
      name: "Incomplete Draft",
      deck: { sections: { main: ["EL-001", "EL-002"] } },
    },
    config,
  );
  assert.equal(draft.ok, true);
  assert.equal(draft.value.legal, false);

  const legalDeck = await rpc(
    tokA,
    "tcg_deck_save",
    {
      packId: "demo-elements",
      formatId: "demo-1v1",
      name: "My Ember Deck",
      deck: clientPack.value.manifest.presets[0].deck,
    },
    config,
  );
  assert.equal(legalDeck.ok, true);
  assert.equal(legalDeck.value.legal, true);
  console.log("✔ Deck Lab draft + authoritative server validation passed");

  // 3. Practice Bot live WebSocket match + Spectator masking + Replay persistence
  const botOptions = {
    packId: "demo-elements",
    formatId: "demo-1v1",
    roomMode: "bot",
    deckId: legalDeck.value.deckId,
  };
  const privateBot = await rpc(tokA, "tcg_room_create", botOptions, config);
  assert.equal(privateBot.ok, true);
  assert.ok(privateBot.value.matchId);
  const outsider = await rpc(
    tokB,
    "tcg_room_status",
    {
      roomCode: privateBot.value.roomCode,
    },
    config,
  );
  assert.equal(outsider.ok, false);
  assert.equal(outsider.error, "NOT_ROOM_MEMBER");
  const sockSpec = await connectSocket(tokB, config);
  sockSpec.send({
    cid: "private",
    match_join: {
      match_id: privateBot.value.matchId,
      metadata: { spectator: "true" },
    },
  });
  const denied = await sockSpec.waitFor((m) => m.cid === "private");
  assert.match(
    String(denied.error?.message || ""),
    /SPECTATORS_NOT_ALLOWED/,
    JSON.stringify(denied),
  );

  const botRoom = await rpc(
    tokA,
    "tcg_room_create",
    {
      ...botOptions,
      allowSpectators: true,
    },
    config,
  );
  assert.equal(botRoom.ok, true);
  const matchId = botRoom.value.matchId;
  assert.ok(matchId);

  const sockA = await connectSocket(tokA, config);

  sockA.send({ cid: "1", match_join: { match_id: matchId } });
  const projMsg = await sockA.waitFor(
    (m) => m.match_data && Number(m.match_data.op_code) === 3,
  );
  const proj0 = decodeMatchData(projMsg);
  assert.equal(proj0.packId, "demo-elements");
  assert.equal(proj0.viewer.kind, "seat");
  assert.equal(proj0.viewer.seatIndex, 0);
  assert.ok(
    hasActionableOrTerminalState(proj0),
    "Initial seat 0 projection should expose actionable state",
  );

  // Spectator joins the exact same match and MUST see all hands hidden
  sockSpec.send({
    cid: "2",
    match_join: { match_id: matchId, metadata: { spectator: "true" } },
  });
  const specProjMsg = await sockSpec.waitFor(
    (m) => m.match_data && Number(m.match_data.op_code) === 3,
  );
  const specProj = decodeMatchData(specProjMsg);
  assert.equal(specProj.viewer.kind, "spectator");
  const specHands = specProj.zones.filter((zone) => zone.zoneId === "hand");
  assert.equal(specHands.length, 2);
  assert.ok(specHands.every((hand) => hand.entities.length > 0));
  assertHiddenHandsForSpectator(specProj, "Live spectator projection");

  // Spectator intent submission MUST be rejected authoritatively
  sockSpec.send({
    match_data_send: {
      match_id: matchId,
      op_code: 1,
      data: Buffer.from(
        JSON.stringify({
          protocolVersion: "tcg-platform-v1",
          matchId,
          requestId: "spec-forbidden",
          expectedRevision: specProj.revision,
          intent: { kind: "end_turn" },
        }),
      ).toString("base64"),
    },
  });
  const specReject = decodeMatchData(
    await sockSpec.waitFor(
      (m) => m.match_data && Number(m.match_data.op_code) === 2,
      Math.max(8000, config.wsTimeoutMs),
      "spectator rejection receipt",
    ),
  );
  assert.equal(specReject.result, "rejected");
  assert.equal(specReject.code, "NOT_MEMBER");
  console.log(
    "✔ Live WebSocket match + spectator hidden-info masking & intent guard verified",
  );

  // Player A ends turn -> Bot automatically takes turn -> Player A concedes -> Replay saved!
  const endIntent = {
    protocolVersion: "tcg-platform-v1",
    matchId,
    requestId: "smoke-end-1",
    expectedRevision: proj0.revision,
    intent: { kind: "end_turn" },
  };
  sockA.send({
    match_data_send: {
      match_id: matchId,
      op_code: 1,
      data: Buffer.from(JSON.stringify(endIntent)).toString("base64"),
    },
  });
  const receipt1 = decodeMatchData(
    await sockA.waitFor(
      (m) => m.match_data && Number(m.match_data.op_code) === 2,
    ),
  );
  assert.equal(receipt1.result, "accepted");

  // Wait for bot to act & pass turn back to seat 0 (turnNumber >= 3)
  const afterBot = decodeMatchData(
    await sockA.waitFor(
      (m) => {
        const proj = tryDecodeMatchData(m, 3);
        return Boolean(proj && proj.turnNumber >= 3);
      },
      Math.max(15_000, config.wsTimeoutMs),
      "bot turn completion",
    ),
  );
  assert.ok(afterBot.turnNumber >= 3);
  console.log(
    `✔ Practice Bot automatically played turn (advanced to turn ${afterBot.turnNumber})`,
  );

  // Concede to verify replay persistence
  const concedeEnv = {
    protocolVersion: "tcg-platform-v1",
    matchId,
    requestId: "smoke-concede",
    expectedRevision: afterBot.revision,
    concede: true,
  };
  sockA.send({
    match_data_send: {
      match_id: matchId,
      op_code: 1,
      data: Buffer.from(JSON.stringify(concedeEnv)).toString("base64"),
    },
  });
  const repNotif = decodeMatchData(
    await sockA.waitFor(
      (m) => m.match_data && Number(m.match_data.op_code) === 6,
    ),
  );
  assert.ok(repNotif.replayId);

  const fetchedReplay = await rpc(
    tokA,
    "tcg_replay_get",
    {
      replayId: repNotif.replayId,
    },
    config,
  );
  assert.equal(fetchedReplay.ok, true);
  assert.equal(fetchedReplay.value.seed.randomSeed, "[REDACTED]");
  assert.ok(fetchedReplay.value.actions.length >= 2);

  const replayFramesSpec = await rpc(
    tokA,
    "tcg_replay_frames",
    {
      replayId: repNotif.replayId,
      viewerSeat: -1,
      startStep: 0,
      maxFrames: 2,
      compactTopology: true,
    },
    config,
  );
  assert.equal(replayFramesSpec.ok, true, JSON.stringify(replayFramesSpec));
  assert.ok(replayFramesSpec.value.topology);
  assert.equal(replayFramesSpec.value.startStep, 0);
  assert.equal(replayFramesSpec.value.nextStartStep, 2);
  assert.equal(replayFramesSpec.value.truncated, true);
  assert.equal(replayFramesSpec.value.frames.length, 2);
  assert.equal(
    replayFramesSpec.value.totalFrames,
    fetchedReplay.value.actions.length + 1,
  );
  assert.equal(replayFramesSpec.value.frames[0].stepIndex, 0);
  assert.equal(replayFramesSpec.value.frames[0].action, null);
  assert.equal(replayFramesSpec.value.frames[1].stepIndex, 1);
  assert.ok(replayFramesSpec.value.frames[1].action);
  for (const frame of replayFramesSpec.value.frames) {
    assert.ok(
      !Object.hasOwn(frame.projection, "topology"),
      "compactTopology must omit per-frame projection.topology",
    );
    assert.equal(frame.projection.viewer.kind, "spectator");
    assertHiddenHandsForSpectator(frame.projection, "Replay spectator frame");
  }

  const replayFramesTail = await rpc(
    tokA,
    "tcg_replay_frames",
    {
      replayId: repNotif.replayId,
      viewerSeat: -1,
      startStep: replayFramesSpec.value.nextStartStep,
      maxFrames: 20,
      compactTopology: true,
    },
    config,
  );
  assert.equal(replayFramesTail.ok, true, JSON.stringify(replayFramesTail));
  assert.equal(replayFramesTail.value.startStep, 2);
  assert.equal(
    replayFramesTail.value.nextStartStep,
    replayFramesSpec.value.totalFrames,
  );
  assert.equal(
    replayFramesTail.value.frames.length,
    replayFramesSpec.value.totalFrames - 2,
  );
  assert.equal(replayFramesTail.value.truncated, false);
  for (let i = 0; i < replayFramesTail.value.frames.length; i++) {
    assert.equal(replayFramesTail.value.frames[i].stepIndex, 2 + i);
  }

  const replayFramesPastEnd = await rpc(
    tokA,
    "tcg_replay_frames",
    {
      replayId: repNotif.replayId,
      viewerSeat: -1,
      startStep: replayFramesSpec.value.totalFrames,
      maxFrames: 5,
    },
    config,
  );
  assert.equal(replayFramesPastEnd.ok, true);
  assert.equal(replayFramesPastEnd.value.frames.length, 0);
  assert.equal(replayFramesPastEnd.value.truncated, false);
  assert.equal(
    replayFramesPastEnd.value.nextStartStep,
    replayFramesSpec.value.totalFrames,
  );

  for (const badMax of [0, 201]) {
    const badChunk = await rpc(
      tokA,
      "tcg_replay_frames",
      {
        replayId: repNotif.replayId,
        viewerSeat: -1,
        maxFrames: badMax,
      },
      config,
    );
    assert.equal(badChunk.ok, false);
    assert.equal(badChunk.error, "INVALID_MAX_FRAMES");
  }

  const replayListA = await rpc(tokA, "tcg_replay_list", { limit: 10 }, config);
  assert.equal(replayListA.ok, true);
  assert.ok(
    replayListA.value.replays.some((r) => r.replayId === repNotif.replayId),
    "Participant replay list must include saved replay",
  );
  const replayListLoss = await rpc(
    tokA,
    "tcg_replay_list",
    {
      limit: 10,
      outcome: "loss",
      sinceMs: 0,
      untilMs: Date.now() + 60_000,
    },
    config,
  );
  assert.equal(replayListLoss.ok, true, JSON.stringify(replayListLoss));
  assert.ok(
    replayListLoss.value.replays.some((r) => r.replayId === repNotif.replayId),
    "Conceding seat must match outcome=loss filter",
  );
  const replayListWin = await rpc(
    tokA,
    "tcg_replay_list",
    { limit: 10, outcome: "win" },
    config,
  );
  assert.equal(replayListWin.ok, true);
  assert.ok(
    !replayListWin.value.replays.some((r) => r.replayId === repNotif.replayId),
    "Conceded match must not appear under outcome=win for conceding player",
  );
  const badOutcome = await rpc(
    tokA,
    "tcg_replay_list",
    { limit: 10, outcome: "bogus" },
    config,
  );
  assert.equal(badOutcome.ok, false);
  assert.match(String(badOutcome.error), /^INVALID_/);
  const badTimeWindow = await rpc(
    tokA,
    "tcg_replay_list",
    { limit: 10, sinceMs: 2000, untilMs: 1000 },
    config,
  );
  assert.equal(badTimeWindow.ok, false);
  const outsiderReplay = await rpc(
    tokB,
    "tcg_replay_get",
    {
      replayId: repNotif.replayId,
    },
    config,
  );
  assert.equal(outsiderReplay.ok, false);
  assert.equal(outsiderReplay.error, "REPLAY_NOT_FOUND");
  const outsiderFrames = await rpc(
    tokB,
    "tcg_replay_frames",
    {
      replayId: repNotif.replayId,
      viewerSeat: -1,
    },
    config,
  );
  assert.equal(outsiderFrames.ok, false);
  assert.equal(outsiderFrames.error, "REPLAY_NOT_FOUND");

  const replayFramesSeat0 = await rpc(
    tokA,
    "tcg_replay_frames",
    {
      replayId: repNotif.replayId,
      viewerSeat: 0,
    },
    config,
  );
  assert.equal(replayFramesSeat0.ok, true);
  assert.equal(
    replayFramesSeat0.value.frames[0].projection.viewer.kind,
    "seat",
  );
  console.log(
    `✔ Replay saved, retrieved, authorized & chunk-reconstructed (${replayFramesSpec.value.totalFrames} visual frames)`,
  );

  // Verify Deck Lab delete RPC cleanly removes draft deck
  const delRes = await rpc(
    tokA,
    "tcg_deck_delete",
    {
      packId: "demo-elements",
      deckId: draft.value.deckId,
    },
    config,
  );
  assert.equal(delRes.ok, true);
  sockA.close();
  sockSpec.close();

  // Both seated players should see readiness without receiving the opponent's deck.
  const multiplayer = await rpc(
    tokA,
    "tcg_room_create",
    {
      ...botOptions,
      roomMode: "multiplayer",
    },
    config,
  );
  assert.equal(multiplayer.ok, true);
  const roomCode = multiplayer.value.roomCode;
  const joined = await rpc(
    tokB,
    "tcg_room_join",
    {
      roomCode,
      seatIndex: 1,
      presetId: "demo-ember-aegis",
    },
    config,
  );
  assert.equal(joined.ok, true);
  assert.ok(joined.value.matchId);
  for (const [token, opponent] of [
    [tokA, 1],
    [tokB, 0],
  ]) {
    const status = await rpc(token, "tcg_room_status", { roomCode }, config);
    assert.equal(status.ok, true);
    assert.equal(status.value.seats.length, 2);
    const seat = status.value.seats[opponent];
    assert.equal(seat.deckReady, true);
    assert.ok(!Object.hasOwn(seat, "deck"));
  }

  // Exercise bidirectional win/loss replay outcomes in a real 2P multiplayer match
  const pvpSockA = await connectSocket(tokA, config);
  const pvpSockB = await connectSocket(tokB, config);
  pvpSockA.send({
    cid: "pvp-a-1",
    match_join: { match_id: joined.value.matchId },
  });
  pvpSockB.send({
    cid: "pvp-b-1",
    match_join: { match_id: joined.value.matchId },
  });
  await pvpSockA.waitFor(
    (m) => m.match_data && Number(m.match_data.op_code) === 3,
  );
  const pvpProjB = decodeMatchData(
    await pvpSockB.waitFor(
      (m) => m.match_data && Number(m.match_data.op_code) === 3,
    ),
  );
  pvpSockB.send({
    match_data_send: {
      match_id: joined.value.matchId,
      op_code: 1,
      data: Buffer.from(
        JSON.stringify({
          protocolVersion: "tcg-platform-v1",
          matchId: joined.value.matchId,
          requestId: "pvp-b-concede",
          expectedRevision: pvpProjB.revision,
          concede: true,
        }),
      ).toString("base64"),
    },
  });
  const pvpReplayNotif = decodeMatchData(
    await pvpSockA.waitFor(
      (m) => m.match_data && Number(m.match_data.op_code) === 6,
    ),
  );
  pvpSockA.close();
  pvpSockB.close();
  assert.ok(pvpReplayNotif.replayId);

  const [winListA, lossListA, lossListB, winListB] = await Promise.all([
    rpc(
      tokA,
      "tcg_replay_list",
      { limit: 20, outcome: "win", sinceMs: 0, untilMs: Date.now() + 60_000 },
      config,
    ),
    rpc(tokA, "tcg_replay_list", { limit: 20, outcome: "loss" }, config),
    rpc(
      tokB,
      "tcg_replay_list",
      { limit: 20, outcome: "loss", sinceMs: 0, untilMs: Date.now() + 60_000 },
      config,
    ),
    rpc(tokB, "tcg_replay_list", { limit: 20, outcome: "win" }, config),
  ]);
  assert.equal(winListA.ok, true);
  assert.equal(lossListA.ok, true);
  assert.equal(lossListB.ok, true);
  assert.equal(winListB.ok, true);
  assert.ok(
    winListA.value.replays.some((r) => r.replayId === pvpReplayNotif.replayId),
    "Winner replay list must include PvP replay under outcome=win",
  );
  assert.ok(
    !lossListA.value.replays.some(
      (r) => r.replayId === pvpReplayNotif.replayId,
    ),
    "Winner replay list must exclude PvP replay under outcome=loss",
  );
  assert.ok(
    lossListB.value.replays.some((r) => r.replayId === pvpReplayNotif.replayId),
    "Conceding opponent must see PvP replay under outcome=loss",
  );
  assert.ok(
    !winListB.value.replays.some((r) => r.replayId === pvpReplayNotif.replayId),
    "Conceding opponent must exclude PvP replay under outcome=win",
  );
  console.log("✔ Bidirectional PvP win/loss replay outcome filters verified");

  // 4. Verify 2on2 Parallel Team Series room creation
  const series = await rpc(
    tokA,
    "tcg_series_create",
    {
      packId: "demo-elements",
      formatId: "demo-3on3",
      boardCount: 2,
      presetId: "demo-ember-aegis",
    },
    config,
  );
  assert.equal(series.ok, true);
  assert.equal(series.value.boards.length, 2);
  const seriesCode = series.value.seriesCode;
  const teamB = await rpc(
    tokB,
    "tcg_series_join",
    {
      seriesCode,
      team: "B",
      boardIndex: 0,
      presetId: "demo-ember-aegis",
    },
    config,
  );
  assert.equal(teamB.ok, true, JSON.stringify(teamB));
  const teamA = await rpc(tokA, "tcg_series_status", { seriesCode }, config);
  for (const [view, opponent] of [
    [teamA, "teamBDeck"],
    [teamB, "teamADeck"],
  ]) {
    assert.equal(view.ok, true);
    const board = view.value.boards[0];
    assert.equal(board[opponent + "Ready"], true);
    assert.ok(!Object.hasOwn(board, opponent));
  }
  console.log(`✔ Multi-table Team Series created (${series.value.seriesCode})`);

  // 5. Dynamically test any mounted external pack (e.g. via TCG_PACKS=... npm run stage:packs)
  const externalPacks = list.value.packs.filter(
    (p) => p.packId !== "demo-elements",
  );
  for (const ext of externalPacks) {
    const extClient = await rpc(
      tokA,
      "tcg_get_pack",
      { packId: ext.packId },
      config,
    );
    assert.equal(extClient.ok, true);
    const cardCount = Object.keys(extClient.value.catalog.cards).length;
    assert.ok(
      cardCount > 0,
      `External pack ${ext.packId} must expose catalog cards`,
    );

    const teamFmt = ext.formats.find(
      (f) => f.turnSchedule === "simultaneous_team",
    );
    if (teamFmt) {
      const extRoom = await rpc(
        tokA,
        "tcg_room_create",
        {
          packId: ext.packId,
          formatId: teamFmt.formatId,
          roomMode: "hotseat",
        },
        config,
      );
      assert.equal(extRoom.ok, true, JSON.stringify(extRoom));
      const extSock = await connectSocket(tokA, config);
      extSock.send({
        cid: "ext-1",
        match_join: { match_id: extRoom.value.matchId },
      });
      const extProj = decodeMatchData(
        await extSock.waitFor(
          (m) => m.match_data && Number(m.match_data.op_code) === 3,
        ),
      );
      assert.equal(extProj.packId, ext.packId);
      assert.equal(extProj.seats.length, 4);
      assert.equal(extProj.teams.length, 2);
      extSock.close();
      console.log(
        `✔ External pack ${ext.packId}@${ext.packVersion} (${cardCount} cards) verified live in 2v2 hotseat`,
      );
    }

    const soloFmt = ext.formats.find(
      (f) => f.seatCount === 2 && f.roomKind === "single_table",
    );
    if (soloFmt) {
      const extBot = await rpc(
        tokA,
        "tcg_room_create",
        {
          packId: ext.packId,
          formatId: soloFmt.formatId,
          roomMode: "bot",
        },
        config,
      );
      assert.equal(extBot.ok, true, JSON.stringify(extBot));
      const botSock = await connectSocket(tokA, config);
      botSock.send({
        cid: "ext-bot-1",
        match_join: { match_id: extBot.value.matchId },
      });
      const initialProj = decodeMatchData(
        await botSock.waitFor(
          (m) => m.match_data && Number(m.match_data.op_code) === 3,
          Math.max(10_000, config.wsTimeoutMs),
          `${ext.packId} initial projection`,
        ),
      );
      const botFirstOpening = !hasActionableOrTerminalState(initialProj);
      const botProj = botFirstOpening
        ? decodeMatchData(
            await botSock.waitFor(
              (m) => {
                const proj = tryDecodeMatchData(m, 3);
                return hasActionableOrTerminalState(proj);
              },
              Math.max(15_000, config.wsTimeoutMs),
              `${ext.packId} bot-first opening actionable state`,
            ),
          )
        : initialProj;
      assert.equal(botProj.packId, ext.packId);
      assert.equal(botProj.viewer.kind, "seat");
      assert.equal(botProj.viewer.seatIndex, 0);
      if (botFirstOpening) {
        assert.ok(
          botProj.revision > initialProj.revision,
          `Bot-first opening in ${ext.packId} must advance revision before delivering seat 0 prompt`,
        );
      }
      assert.ok(
        hasActionableOrTerminalState(botProj),
        "Actionable state or terminal state delivered for external pack solo bot",
      );
      botSock.close();
      console.log(
        `✔ External pack ${ext.packId} Practice Bot match booted live (${extBot.value.matchId}${botFirstOpening ? `, bot-first opening resolved at rev ${botProj.revision}` : ""})`,
      );
    }
  }

  console.log("ALL_NAKAMA_SMOKE_TESTS_PASSED");
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  try {
    await main();
  } catch (err) {
    console.error("SMOKE_TEST_FAILED:", err);
    process.exitCode = 1;
  } finally {
    closeActiveSockets();
  }
}
