import {
  StudioError,
  validateHttpUrl,
  parseUpstreamJson,
  readBoundedResponseText,
} from "./command-utils.js";
import type {
  NakamaConnectionConfig,
  NakamaPackSummary,
  NakamaStatusReport,
} from "./studio-types.js";
import type { WorkspaceRegistry } from "./workspace-registry.js";

const STUDIO_DEVICE_ID = "multi-tcg-pack-studio-ops-v1";
const NAKAMA_TIMEOUT_MS = 8_000;
const JWT_EXPIRY_SKEW_MS = 15_000;
const FALLBACK_TOKEN_TTL_MS = 45_000;

type TokenCacheEntry = {
  endpointKey: string;
  token: string;
  expiresAtMs: number;
};

let cachedAuth: TokenCacheEntry | null = null;
let inflightAuth: {
  endpointKey: string;
  promise: Promise<string>;
} | null = null;

function computeTokenExpiresAtMs(token: string, nowMs = Date.now()): number {
  const parts = token.split(".");
  if (parts.length >= 2 && parts[1]) {
    try {
      const payloadJson = Buffer.from(parts[1], "base64url").toString("utf8");
      const claims = JSON.parse(payloadJson) as { exp?: unknown };
      if (typeof claims.exp === "number" && Number.isFinite(claims.exp)) {
        return claims.exp * 1000 - JWT_EXPIRY_SKEW_MS;
      }
    } catch {
      /* Fall back to conservative TTL for opaque or malformed tokens. */
    }
  }
  return nowMs + FALLBACK_TOKEN_TTL_MS;
}

async function fetchWithNakamaTimeout(
  url: string,
  init: RequestInit,
): Promise<Response> {
  try {
    return await fetch(url, {
      ...init,
      signal: AbortSignal.timeout(NAKAMA_TIMEOUT_MS),
    });
  } catch (err) {
    if (
      err instanceof Error &&
      (err.name === "TimeoutError" || err.name === "AbortError")
    ) {
      throw new StudioError(
        504,
        "NAKAMA_TIMEOUT",
        `Nakama request timed out after ${NAKAMA_TIMEOUT_MS}ms`,
      );
    }
    throw new StudioError(
      502,
      "NAKAMA_UNREACHABLE",
      `Unable to reach Nakama: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

async function authenticateStudioDevice(
  cfg: NakamaConnectionConfig,
  forceRefresh = false,
  failedToken?: string,
): Promise<string> {
  validateHttpUrl(cfg.httpUrl, "nakama.httpUrl");
  const endpointKey = `${cfg.httpUrl}|${cfg.serverKey}`;
  if (
    cachedAuth &&
    cachedAuth.endpointKey === endpointKey &&
    Date.now() < cachedAuth.expiresAtMs &&
    (!forceRefresh ||
      (failedToken !== undefined && cachedAuth.token !== failedToken))
  ) {
    return cachedAuth.token;
  }
  if (inflightAuth && inflightAuth.endpointKey === endpointKey) {
    return inflightAuth.promise;
  }

  const basic = Buffer.from(`${cfg.serverKey}:`).toString("base64");
  const authPromise = (async () => {
    const res = await fetchWithNakamaTimeout(
      `${cfg.httpUrl}/v2/account/authenticate/device?create=true`,
      {
        method: "POST",
        headers: {
          Authorization: `Basic ${basic}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ id: STUDIO_DEVICE_ID }),
      },
    );
    const raw = await readBoundedResponseText(res, 8 * 1024 * 1024);
    if (!res.ok) {
      throw new StudioError(
        502,
        "NAKAMA_AUTH_FAILED",
        `Nakama device auth failed (HTTP ${res.status}): ${raw.slice(0, 300)}`,
      );
    }
    const parsed = parseUpstreamJson(raw, "NAKAMA_RPC_MALFORMED") as {
      token?: string;
    };
    if (!parsed.token) {
      throw new StudioError(
        502,
        "NAKAMA_AUTH_INVALID",
        "Nakama device auth response omitted token",
      );
    }
    cachedAuth = {
      endpointKey,
      token: parsed.token,
      expiresAtMs: computeTokenExpiresAtMs(parsed.token),
    };
    return parsed.token;
  })();

  const entry = { endpointKey, promise: authPromise };
  inflightAuth = entry;
  try {
    return await authPromise;
  } finally {
    if (inflightAuth === entry) {
      inflightAuth = null;
    }
  }
}

type RpcEnvelope<T> = { ok: true; value: T } | { ok: false; error: string };

/**
 * Invokes a Nakama `/v2/rpc/<id>` endpoint using Nakama's required double-JSON encoding:
 * `JSON.stringify(JSON.stringify(body))`.
 */
export async function callNakamaRpc<T>(
  cfg: NakamaConnectionConfig,
  rpcId: string,
  body: Record<string, unknown> = {},
  allowRetry = true,
): Promise<T> {
  const token = await authenticateStudioDevice(cfg, false);
  const res = await fetchWithNakamaTimeout(
    `${cfg.httpUrl}/v2/rpc/${encodeURIComponent(rpcId)}`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(JSON.stringify(body)),
    },
  );

  if (res.status === 401 && allowRetry) {
    await authenticateStudioDevice(cfg, true, token);
    return callNakamaRpc<T>(cfg, rpcId, body, false);
  }

  const rawText = await readBoundedResponseText(res, 8 * 1024 * 1024);
  if (!res.ok) {
    throw new StudioError(
      502,
      "NAKAMA_RPC_HTTP_ERROR",
      `Nakama RPC '${rpcId}' failed (HTTP ${res.status}): ${rawText.slice(0, 300)}`,
    );
  }

  const outer = parseUpstreamJson(rawText, "NAKAMA_RPC_MALFORMED") as {
    payload?: string;
  };
  if (typeof outer.payload !== "string") {
    throw new StudioError(
      502,
      "NAKAMA_RPC_MALFORMED",
      `Nakama RPC '${rpcId}' returned an invalid outer envelope`,
    );
  }

  const inner = parseUpstreamJson(
    outer.payload,
    "NAKAMA_RPC_MALFORMED",
  ) as RpcEnvelope<T>;
  if (!inner.ok) {
    throw new StudioError(
      400,
      "NAKAMA_RPC_ERROR",
      `Nakama RPC '${rpcId}' returned error: ${inner.error}`,
    );
  }
  return inner.value;
}

export async function getNakamaStatus(
  registry: WorkspaceRegistry,
): Promise<NakamaStatusReport> {
  const cfg = registry.getSettings().nakama;
  const checkedAt = new Date().toISOString();
  try {
    const health = await callNakamaRpc<{
      service?: string;
      protocolVersion?: string;
      packCount?: number;
      packs?: string[];
    }>(cfg, "tcg_health", {});

    const list = await callNakamaRpc<{
      packs?: NakamaPackSummary[];
    }>(cfg, "tcg_list_packs", {});

    return {
      online: true,
      httpUrl: cfg.httpUrl,
      consoleUrl: cfg.consoleUrl,
      checkedAt,
      ...(health.service !== undefined ? { service: health.service } : {}),
      ...(health.protocolVersion !== undefined
        ? { protocolVersion: health.protocolVersion }
        : {}),
      packCount: health.packCount ?? list.packs?.length ?? 0,
      packRefs: Array.isArray(health.packs) ? health.packs : [],
      packs: Array.isArray(list.packs) ? list.packs : [],
    };
  } catch (err) {
    return {
      online: false,
      httpUrl: cfg.httpUrl,
      consoleUrl: cfg.consoleUrl,
      checkedAt,
      packCount: 0,
      packRefs: [],
      packs: [],
      error:
        err instanceof Error
          ? err.message
          : "Unable to reach Nakama HTTP endpoint",
    };
  }
}

export async function getNakamaPack(
  registry: WorkspaceRegistry,
  packId: string,
): Promise<Record<string, unknown>> {
  const trimmed = packId.trim();
  if (!trimmed) {
    throw new StudioError(400, "INVALID_PACK_ID", "packId is required");
  }
  const cfg = registry.getSettings().nakama;
  return callNakamaRpc<Record<string, unknown>>(cfg, "tcg_get_pack", {
    packId: trimmed,
  });
}

export async function createNakamaRoom(
  registry: WorkspaceRegistry,
  input: {
    packId: string;
    formatId: string;
    roomMode?: "hotseat" | "bot" | "multiplayer";
    presetId?: string;
    botPresetId?: string;
    seatCount?: number;
  },
): Promise<Record<string, unknown>> {
  const packId = typeof input.packId === "string" ? input.packId.trim() : "";
  const formatId =
    typeof input.formatId === "string" ? input.formatId.trim() : "";
  if (!packId || !formatId) {
    throw new StudioError(
      400,
      "VALIDATION_ERROR",
      "packId and formatId are required to create a room",
    );
  }
  const roomMode = input.roomMode ?? "hotseat";
  if (
    roomMode !== "hotseat" &&
    roomMode !== "bot" &&
    roomMode !== "multiplayer"
  ) {
    throw new StudioError(
      422,
      "VALIDATION_ERROR",
      "roomMode must be one of: hotseat, bot, multiplayer",
    );
  }
  if (
    input.seatCount !== undefined &&
    (typeof input.seatCount !== "number" ||
      !Number.isInteger(input.seatCount) ||
      input.seatCount < 2 ||
      input.seatCount > 8)
  ) {
    throw new StudioError(
      422,
      "VALIDATION_ERROR",
      "seatCount must be an integer between 2 and 8",
    );
  }
  const cfg = registry.getSettings().nakama;
  const payload: Record<string, unknown> = {
    packId,
    formatId,
    roomMode,
  };
  if (input.presetId) payload.presetId = input.presetId;
  if (input.botPresetId) payload.botPresetId = input.botPresetId;
  if (input.seatCount !== undefined) payload.seatCount = input.seatCount;
  return callNakamaRpc<Record<string, unknown>>(
    cfg,
    "tcg_room_create",
    payload,
  );
}

export async function getNakamaRoomStatus(
  registry: WorkspaceRegistry,
  roomCode: string,
): Promise<Record<string, unknown>> {
  const code = roomCode.trim().toUpperCase();
  if (!code) {
    throw new StudioError(400, "INVALID_ROOM_CODE", "Room code is required");
  }
  const cfg = registry.getSettings().nakama;
  return callNakamaRpc<Record<string, unknown>>(cfg, "tcg_room_status", {
    roomCode: code,
  });
}

export async function getNakamaSeriesStatus(
  registry: WorkspaceRegistry,
  seriesCode: string,
): Promise<Record<string, unknown>> {
  const code = seriesCode.trim().toUpperCase();
  if (!code) {
    throw new StudioError(
      400,
      "INVALID_SERIES_CODE",
      "Series code is required",
    );
  }
  const cfg = registry.getSettings().nakama;
  return callNakamaRpc<Record<string, unknown>>(cfg, "tcg_series_status", {
    seriesCode: code,
  });
}

export async function listNakamaReplays(
  registry: WorkspaceRegistry,
): Promise<{ replays: Array<Record<string, unknown>> }> {
  const cfg = registry.getSettings().nakama;
  return callNakamaRpc<{ replays: Array<Record<string, unknown>> }>(
    cfg,
    "tcg_replay_list",
    {},
  );
}

export async function getNakamaReplay(
  registry: WorkspaceRegistry,
  replayId: string,
): Promise<Record<string, unknown>> {
  const trimmed = replayId.trim();
  if (!trimmed) {
    throw new StudioError(400, "INVALID_REPLAY_ID", "replayId is required");
  }
  const cfg = registry.getSettings().nakama;
  return callNakamaRpc<Record<string, unknown>>(cfg, "tcg_replay_get", {
    replayId: trimmed,
  });
}
