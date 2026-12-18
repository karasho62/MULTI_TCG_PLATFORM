import {
  StudioError,
  isPlainObject,
  validateHttpUrl,
  parseUpstreamJson,
  readBoundedResponseText,
  sanitizeErrorText,
} from "./command-utils.js";
import type {
  NakamaConnectionConfig,
  NakamaPackSummary,
  NakamaStatusReport,
  StudioErrorCode,
} from "./studio-types.js";
import {
  VALID_PACK_ID_RE,
  type WorkspaceRegistry,
} from "./workspace-registry.js";

const STUDIO_DEVICE_ID = "multi-tcg-pack-studio-ops-v1";
const NAKAMA_TIMEOUT_MS = 8_000;
const JWT_EXPIRY_SKEW_MS = 15_000;
const FALLBACK_TOKEN_TTL_MS = 45_000;
const REPLAY_ID_RE = /^[A-Za-z0-9_.:-]{1,128}$/;
const FORMAT_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/i;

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

async function fetchNakamaText(
  url: string,
  init: RequestInit,
  secrets: ReadonlyArray<string | undefined> = [],
): Promise<{ res: Response; text: string }> {
  try {
    const res = await fetch(url, {
      ...init,
      signal: AbortSignal.timeout(NAKAMA_TIMEOUT_MS),
    });
    const text = await readBoundedResponseText(res, 8 * 1024 * 1024);
    return { res, text };
  } catch (err) {
    if (err instanceof StudioError) {
      if (err.code === "UPSTREAM_TIMEOUT" || err.code === "REQUEST_ABORTED") {
        throw new StudioError(
          504,
          "NAKAMA_TIMEOUT",
          `Nakama request timed out after ${NAKAMA_TIMEOUT_MS}ms`,
        );
      }
      throw err;
    }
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
    const rawMsg = err instanceof Error ? err.message : String(err);
    throw new StudioError(
      502,
      "NAKAMA_UNREACHABLE",
      `Unable to reach Nakama: ${sanitizeErrorText(rawMsg, secrets)}`,
    );
  }
}

async function authenticateStudioDevice(
  cfg: NakamaConnectionConfig,
  forceRefresh = false,
  failedToken?: string,
): Promise<string> {
  const httpUrl = validateHttpUrl(cfg.httpUrl, "nakama.httpUrl");
  const endpointKey = `${httpUrl}|${cfg.serverKey}`;
  if (
    forceRefresh &&
    cachedAuth?.endpointKey === endpointKey &&
    (failedToken === undefined || cachedAuth.token === failedToken)
  ) {
    cachedAuth = null;
  }
  if (
    cachedAuth &&
    cachedAuth.endpointKey === endpointKey &&
    Date.now() < cachedAuth.expiresAtMs
  ) {
    return cachedAuth.token;
  }
  if (inflightAuth && inflightAuth.endpointKey === endpointKey) {
    return inflightAuth.promise;
  }

  const basic = Buffer.from(`${cfg.serverKey}:`).toString("base64");
  const authPromise = (async () => {
    const { res, text: raw } = await fetchNakamaText(
      `${httpUrl}/v2/account/authenticate/device?create=true`,
      {
        method: "POST",
        headers: {
          Authorization: `Basic ${basic}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ id: STUDIO_DEVICE_ID }),
      },
      [cfg.serverKey, basic],
    );
    if (!res.ok) {
      throw new StudioError(
        502,
        "NAKAMA_AUTH_FAILED",
        `Nakama device auth failed (HTTP ${res.status}): ${sanitizeErrorText(raw, [cfg.serverKey, basic]).slice(0, 300)}`,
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
  const httpUrl = validateHttpUrl(cfg.httpUrl, "nakama.httpUrl");
  const token = await authenticateStudioDevice(cfg, false);
  const { res, text: rawText } = await fetchNakamaText(
    `${httpUrl}/v2/rpc/${encodeURIComponent(rpcId)}`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(JSON.stringify(body)),
    },
    [cfg.serverKey, token],
  );

  if (res.status === 401 && allowRetry) {
    await authenticateStudioDevice(cfg, true, token);
    return callNakamaRpc<T>(cfg, rpcId, body, false);
  }

  if (!res.ok) {
    throw new StudioError(
      502,
      "NAKAMA_RPC_HTTP_ERROR",
      `Nakama RPC '${rpcId}' failed (HTTP ${res.status}): ${sanitizeErrorText(rawText, [cfg.serverKey, token]).slice(0, 300)}`,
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
  ) as Partial<RpcEnvelope<T>> & { errorCode?: unknown };
  if (inner.ok !== true) {
    const errMsg =
      "error" in inner && typeof inner.error === "string"
        ? sanitizeErrorText(inner.error, [cfg.serverKey, token])
        : "Unknown RPC error";
    if (inner.errorCode === "INVALID_REPLAY_ID") {
      throw new StudioError(400, "INVALID_REPLAY_ID", errMsg);
    }
    throw new StudioError(
      400,
      "NAKAMA_RPC_ERROR",
      `Nakama RPC '${rpcId}' returned error: ${errMsg}`,
    );
  }
  return inner.value as T;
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
          ? sanitizeErrorText(err.message, [cfg.serverKey])
          : "Unable to reach Nakama HTTP endpoint",
    };
  }
}

function validateNakamaIdentifier(
  raw: string,
  code: StudioErrorCode,
  label: string,
): string {
  const trimmed = typeof raw === "string" ? raw.trim() : "";
  if (!trimmed || /[\r\n\0]/.test(trimmed)) {
    throw new StudioError(400, code, `${label} is required`);
  }
  return trimmed;
}

export async function getNakamaPack(
  registry: WorkspaceRegistry,
  packId: string,
): Promise<Record<string, unknown>> {
  const trimmed = validateNakamaIdentifier(packId, "INVALID_PACK_ID", "packId");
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
  if (!isPlainObject(input)) {
    throw new StudioError(
      422,
      "VALIDATION_ERROR",
      "Room creation payload must be a JSON object",
    );
  }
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
  if (input.presetId !== undefined && typeof input.presetId !== "string") {
    throw new StudioError(422, "VALIDATION_ERROR", "presetId must be a string");
  }
  if (
    input.botPresetId !== undefined &&
    typeof input.botPresetId !== "string"
  ) {
    throw new StudioError(
      422,
      "VALIDATION_ERROR",
      "botPresetId must be a string",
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
  if (input.presetId?.trim()) payload.presetId = input.presetId.trim();
  if (input.botPresetId?.trim()) payload.botPresetId = input.botPresetId.trim();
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
  const code = validateNakamaIdentifier(
    roomCode,
    "INVALID_ROOM_CODE",
    "Room code",
  ).toUpperCase();
  const cfg = registry.getSettings().nakama;
  return callNakamaRpc<Record<string, unknown>>(cfg, "tcg_room_status", {
    roomCode: code,
  });
}

export async function getNakamaSeriesStatus(
  registry: WorkspaceRegistry,
  seriesCode: string,
): Promise<Record<string, unknown>> {
  const code = validateNakamaIdentifier(
    seriesCode,
    "INVALID_SERIES_CODE",
    "Series code",
  ).toUpperCase();
  const cfg = registry.getSettings().nakama;
  return callNakamaRpc<Record<string, unknown>>(cfg, "tcg_series_status", {
    seriesCode: code,
  });
}

function validateStrictReplayId(replayId: string): string {
  const trimmed = validateNakamaIdentifier(
    replayId,
    "INVALID_REPLAY_ID",
    "replayId",
  );
  if (!REPLAY_ID_RE.test(trimmed)) {
    throw new StudioError(
      400,
      "INVALID_REPLAY_ID",
      "replayId contains invalid characters or exceeds 128 characters",
    );
  }
  return trimmed;
}

export async function listNakamaReplays(
  registry: WorkspaceRegistry,
  filters?: { packId?: string; formatId?: string },
): Promise<{ replays: Array<Record<string, unknown>> }> {
  const payload: Record<string, string> = {};
  if (filters?.packId !== undefined && filters.packId.trim() !== "") {
    const packId = filters.packId.trim();
    if (!VALID_PACK_ID_RE.test(packId)) {
      throw new StudioError(400, "INVALID_PACK_ID", "Invalid packId filter");
    }
    payload.packId = packId;
  }
  if (filters?.formatId !== undefined && filters.formatId.trim() !== "") {
    const formatId = filters.formatId.trim();
    if (!FORMAT_ID_RE.test(formatId)) {
      throw new StudioError(422, "VALIDATION_ERROR", "Invalid formatId filter");
    }
    payload.formatId = formatId;
  }
  const cfg = registry.getSettings().nakama;
  return callNakamaRpc<{ replays: Array<Record<string, unknown>> }>(
    cfg,
    "tcg_replay_list",
    payload,
  );
}

export async function getNakamaReplay(
  registry: WorkspaceRegistry,
  replayId: string,
): Promise<Record<string, unknown>> {
  const trimmed = validateStrictReplayId(replayId);
  const cfg = registry.getSettings().nakama;
  return callNakamaRpc<Record<string, unknown>>(cfg, "tcg_replay_get", {
    replayId: trimmed,
  });
}

export async function deleteNakamaReplay(
  registry: WorkspaceRegistry,
  replayId: string,
): Promise<{ deleted: true; replayId: string }> {
  const trimmed = validateStrictReplayId(replayId);
  const cfg = registry.getSettings().nakama;
  const result = await callNakamaRpc<{ deleted?: boolean }>(
    cfg,
    "tcg_replay_delete",
    { replayId: trimmed },
  );
  if (result?.deleted !== true) {
    throw new StudioError(
      404,
      "REPLAY_NOT_FOUND",
      `Replay '${trimmed}' was not found or is not owned by the Studio user`,
    );
  }
  return { deleted: true, replayId: trimmed };
}
