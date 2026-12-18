import {
  StudioError,
  isPlainObject,
  validateHttpUrl,
  parseUpstreamJson,
  readBoundedResponseText,
  sanitizeErrorText,
} from "./command-utils.js";
import type {
  NakamaBatchDeleteResult,
  NakamaConnectionConfig,
  NakamaHealthCaches,
  NakamaHealthMetrics,
  NakamaLoopLatencyHistogram,
  NakamaPackLoadMetrics,
  NakamaPackSummary,
  NakamaPruneReplaysOptions,
  NakamaPruneReplaysResult,
  NakamaPruneRoomsOptions,
  NakamaPruneRoomsResult,
  NakamaReplayFramesOptions,
  NakamaReplayListFilters,
  NakamaReplayOutcome,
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
const REPLAY_ID_RE = /^[A-Za-z0-9_.:-]{1,160}$/;
const FORMAT_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
const MAX_REPLAY_BATCH_DELETE = 25;
const MAX_REPLAY_FRAMES_PER_CHUNK = 200;
const MIN_REPLAY_FRAME_RESPONSE_BYTES = 1024;
const MAX_REPLAY_FRAME_RESPONSE_BYTES = 2 * 1024 * 1024;
const MAX_PRUNE_ROOMS_DELETES = 100;
const MAX_PRUNE_REPLAY_SCAN_PAGES = 20;
const MAX_CURSOR_LEN = 512;
const NAKAMA_METRICS_CACHE_TTL_MS = 2_000;
const MAX_NAKAMA_METRICS_CACHE = 16;
const VALID_REPLAY_OUTCOMES = new Set<NakamaReplayOutcome>([
  "win",
  "loss",
  "draw",
]);

const NAKAMA_RPC_ERROR_STATUS: Partial<Record<StudioErrorCode, number>> = {
  FORBIDDEN: 403,
  INVALID_CURSOR: 400,
  INVALID_DELTA_ENCODE: 400,
  INVALID_LIMIT: 400,
  INVALID_MAX_AGE_MS: 400,
  INVALID_MAX_DELETES: 400,
  INVALID_MAX_FRAMES: 400,
  INVALID_MAX_RESPONSE_BYTES: 400,
  INVALID_MAX_SCAN_PAGES: 400,
  INVALID_REPLAY_ID: 400,
  INVALID_REPLAY_IDS: 400,
  INVALID_SERIES_CODE: 400,
  INVALID_START_STEP: 400,
  INVALID_OUTCOME: 400,
  INVALID_SINCE_MS: 400,
  INVALID_UNTIL_MS: 400,
  INVALID_VIEWER_KIND: 400,
  INVALID_VIEWER_SEAT: 400,
  REPLAY_BUILD_FAILED: 502,
  REPLAY_NOT_FOUND: 404,
  REPLAY_TOO_LARGE: 413,
  SERIES_NOT_FOUND: 404,
  SERIES_ALREADY_STARTED: 409,
  VERSION_CONFLICT: 409,
};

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

type MetricsCacheEntry = {
  text: string;
  cachedAtMs: number;
  epoch: number;
};

const inflightStatusRequests = new Map<string, Promise<NakamaStatusReport>>();
const metricsCache = new Map<string, MetricsCacheEntry>();
const inflightMetricsRequests = new Map<string, Promise<string>>();
let nakamaReadCacheEpoch = 0;

export function clearNakamaReadCache(): void {
  nakamaReadCacheEpoch++;
  metricsCache.clear();
  inflightStatusRequests.clear();
  inflightMetricsRequests.clear();
}

function nakamaEndpointKey(cfg: NakamaConnectionConfig): string {
  return `${cfg.httpUrl.trim().replace(/\/+$/, "")}|${cfg.serverKey}`;
}

function toOptionalNumber(val: unknown): number | undefined {
  return typeof val === "number" && Number.isFinite(val) ? val : undefined;
}

function normalizeLoopHistogram(
  raw: unknown,
): NakamaLoopLatencyHistogram | undefined {
  if (!isPlainObject(raw)) return undefined;
  const count = toOptionalNumber(raw.count);
  const sumSec = toOptionalNumber(raw.sumSec);
  if (
    count === undefined ||
    sumSec === undefined ||
    !Array.isArray(raw.boundsSec) ||
    !Array.isArray(raw.cumulativeCounts) ||
    !raw.boundsSec.every((v) => typeof v === "number" && Number.isFinite(v)) ||
    !raw.cumulativeCounts.every(
      (v) => typeof v === "number" && Number.isFinite(v),
    )
  ) {
    return undefined;
  }
  return {
    boundsSec: raw.boundsSec.slice(),
    cumulativeCounts: raw.cumulativeCounts.slice(),
    count,
    sumSec,
  };
}

function normalizeNakamaCaches(raw: unknown): NakamaHealthCaches | undefined {
  if (!isPlainObject(raw)) return undefined;
  const packCacheCount = toOptionalNumber(raw.packCacheCount);
  const packCacheMax = toOptionalNumber(raw.packCacheMax);
  const packCacheEvictions = toOptionalNumber(raw.packCacheEvictions);
  const checkpointCacheCount = toOptionalNumber(raw.checkpointCacheCount);
  const checkpointCacheMax = toOptionalNumber(raw.checkpointCacheMax);
  if (
    packCacheCount === undefined ||
    packCacheMax === undefined ||
    packCacheEvictions === undefined ||
    checkpointCacheCount === undefined ||
    checkpointCacheMax === undefined
  ) {
    return undefined;
  }
  const checkpointCacheHits = toOptionalNumber(raw.checkpointCacheHits);
  const checkpointCacheMisses = toOptionalNumber(raw.checkpointCacheMisses);
  const checkpointCacheEvictions = toOptionalNumber(
    raw.checkpointCacheEvictions,
  );
  return {
    packCacheCount,
    packCacheMax,
    packCacheEvictions,
    checkpointCacheCount,
    checkpointCacheMax,
    ...(checkpointCacheHits !== undefined ? { checkpointCacheHits } : {}),
    ...(checkpointCacheMisses !== undefined ? { checkpointCacheMisses } : {}),
    ...(checkpointCacheEvictions !== undefined
      ? { checkpointCacheEvictions }
      : {}),
  };
}

function normalizeNakamaMetrics(raw: unknown): NakamaHealthMetrics | undefined {
  if (!isPlainObject(raw)) return undefined;
  const numericFields = [
    "activeMatches",
    "syncRateLimited",
    "matchesInitialized",
    "matchesCompleted",
    "matchLoopMaxMs",
    "waitingTimeoutForfeits",
    "replaySaveFailures",
    "seriesReportFailures",
    "casRetries",
    "staleLaunchRecoveries",
    "seriesRestartRecoveries",
    "packCacheHits",
    "packCacheMisses",
  ] as const;
  const parsedNumbers: Record<string, number> = {};
  for (const key of numericFields) {
    const num = toOptionalNumber(raw[key]);
    if (num === undefined) return undefined;
    parsedNumbers[key] = num;
  }
  const optionalMetrics: Record<string, number> = {};
  for (const optKey of [
    "matchLoopCount",
    "matchLoopTotalMs",
    "emptyAbandonedCloses",
    "watchdogTerminations",
    "opsRoomsPruned",
    "opsSeriesPruned",
    "opsReplaysPrunedOrphans",
    "opsReplaysPrunedExpired",
    "opsReplayPruneCasSkips",
    "seriesReportExhausted",
    "packHotReloads",
    "packReloadFailures",
  ] as const) {
    const val = toOptionalNumber(raw[optKey]);
    if (val !== undefined) optionalMetrics[optKey] = val;
  }
  const matchLoopDurationBuckets = normalizeLoopHistogram(
    raw.matchLoopDurationBuckets,
  );
  const packs: Record<string, NakamaPackLoadMetrics> = Object.create(null);
  if (isPlainObject(raw.packs)) {
    for (const [packId, entry] of Object.entries(raw.packs)) {
      if (!isPlainObject(entry)) continue;
      if (
        typeof entry.loaded === "boolean" &&
        typeof entry.loadCount === "number" &&
        Number.isFinite(entry.loadCount)
      ) {
        packs[packId] = {
          loaded: entry.loaded,
          loadCount: entry.loadCount,
          ...(typeof entry.contentSha256 === "string" &&
          entry.contentSha256.trim() !== ""
            ? { contentSha256: entry.contentSha256.trim() }
            : {}),
        };
      }
    }
  }
  return {
    activeMatches: parsedNumbers.activeMatches!,
    syncRateLimited: parsedNumbers.syncRateLimited!,
    matchesInitialized: parsedNumbers.matchesInitialized!,
    matchesCompleted: parsedNumbers.matchesCompleted!,
    matchLoopMaxMs: parsedNumbers.matchLoopMaxMs!,
    ...optionalMetrics,
    ...(matchLoopDurationBuckets !== undefined
      ? { matchLoopDurationBuckets }
      : {}),
    waitingTimeoutForfeits: parsedNumbers.waitingTimeoutForfeits!,
    replaySaveFailures: parsedNumbers.replaySaveFailures!,
    seriesReportFailures: parsedNumbers.seriesReportFailures!,
    casRetries: parsedNumbers.casRetries!,
    staleLaunchRecoveries: parsedNumbers.staleLaunchRecoveries!,
    seriesRestartRecoveries: parsedNumbers.seriesRestartRecoveries!,
    packCacheHits: parsedNumbers.packCacheHits!,
    packCacheMisses: parsedNumbers.packCacheMisses!,
    packs,
  };
}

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
  callerSignal?: AbortSignal,
): Promise<{ res: Response; text: string }> {
  if (callerSignal?.aborted) {
    throw new StudioError(
      408,
      "REQUEST_ABORTED",
      "Nakama request was aborted",
      undefined,
      undefined,
      callerSignal.reason,
    );
  }
  const timeoutSignal = AbortSignal.timeout(NAKAMA_TIMEOUT_MS);
  const combinedSignal = callerSignal
    ? AbortSignal.any([timeoutSignal, callerSignal])
    : timeoutSignal;
  try {
    const res = await fetch(url, {
      ...init,
      signal: combinedSignal,
    });
    const text = await readBoundedResponseText(res, 8 * 1024 * 1024);
    return { res, text };
  } catch (err) {
    if (err instanceof StudioError) {
      if (err.code === "REQUEST_ABORTED") {
        throw err;
      }
      if (err.code === "UPSTREAM_TIMEOUT") {
        throw new StudioError(
          504,
          "NAKAMA_TIMEOUT",
          `Nakama request timed out after ${NAKAMA_TIMEOUT_MS}ms`,
          undefined,
          undefined,
          err,
        );
      }
      throw err;
    }
    if (callerSignal?.aborted) {
      throw new StudioError(
        408,
        "REQUEST_ABORTED",
        "Nakama request was aborted",
        undefined,
        undefined,
        err,
      );
    }
    if (
      err instanceof Error &&
      (err.name === "TimeoutError" || err.name === "AbortError")
    ) {
      throw new StudioError(
        504,
        "NAKAMA_TIMEOUT",
        `Nakama request timed out after ${NAKAMA_TIMEOUT_MS}ms`,
        undefined,
        undefined,
        err,
      );
    }
    const rawMsg = err instanceof Error ? err.message : String(err);
    throw new StudioError(
      502,
      "NAKAMA_UNREACHABLE",
      `Unable to reach Nakama: ${sanitizeErrorText(rawMsg, secrets)}`,
      undefined,
      undefined,
      err,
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
  signal?: AbortSignal,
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
    signal,
  );

  if (res.status === 401 && allowRetry) {
    await authenticateStudioDevice(cfg, true, token);
    return callNakamaRpc<T>(cfg, rpcId, body, false, signal);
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
    const rawCode =
      typeof inner.errorCode === "string" && inner.errorCode.trim() !== ""
        ? inner.errorCode.trim()
        : (errMsg.split(":")[0]?.trim() ?? "");
    const mappedStatus = Object.prototype.hasOwnProperty.call(
      NAKAMA_RPC_ERROR_STATUS,
      rawCode,
    )
      ? NAKAMA_RPC_ERROR_STATUS[rawCode as StudioErrorCode]
      : undefined;
    if (mappedStatus !== undefined) {
      throw new StudioError(mappedStatus, rawCode as StudioErrorCode, errMsg);
    }
    throw new StudioError(
      400,
      "NAKAMA_RPC_ERROR",
      `Nakama RPC '${rpcId}' returned error: ${errMsg}`,
    );
  }
  return inner.value as T;
}

async function fetchUnwrappedNakamaRpcText(
  cfg: NakamaConnectionConfig,
  rpcId: string,
  allowRetry = true,
): Promise<string> {
  const httpUrl = validateHttpUrl(cfg.httpUrl, "nakama.httpUrl");
  const token = await authenticateStudioDevice(cfg, false);
  const { res, text: rawText } = await fetchNakamaText(
    `${httpUrl}/v2/rpc/${encodeURIComponent(rpcId)}?unwrap`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: "{}",
    },
    [cfg.serverKey, token],
  );

  if (res.status === 401 && allowRetry) {
    await authenticateStudioDevice(cfg, true, token);
    return fetchUnwrappedNakamaRpcText(cfg, rpcId, false);
  }

  if (!res.ok) {
    throw new StudioError(
      502,
      "NAKAMA_RPC_HTTP_ERROR",
      `Nakama RPC '${rpcId}' failed (HTTP ${res.status}): ${sanitizeErrorText(rawText, [cfg.serverKey, token]).slice(0, 300)}`,
    );
  }

  if (!rawText || rawText.trim() === "") {
    throw new StudioError(
      502,
      "NAKAMA_RPC_MALFORMED",
      `Nakama RPC '${rpcId}' returned empty metrics output`,
    );
  }
  return rawText.endsWith("\n") ? rawText : `${rawText}\n`;
}

export async function getNakamaStatus(
  registry: WorkspaceRegistry,
): Promise<NakamaStatusReport> {
  const cfg = registry.getSettings().nakama;
  const endpointKey = nakamaEndpointKey(cfg);
  const inflight = inflightStatusRequests.get(endpointKey);
  if (inflight) {
    return inflight;
  }

  const run = (async (): Promise<NakamaStatusReport> => {
    const checkedAt = new Date().toISOString();
    try {
      const health = await callNakamaRpc<{
        service?: string;
        protocolVersion?: string;
        packCount?: number;
        packs?: string[];
        caches?: unknown;
        metrics?: unknown;
      }>(cfg, "tcg_health", {});

      const list = await callNakamaRpc<{
        packs?: NakamaPackSummary[];
      }>(cfg, "tcg_list_packs", {});

      const caches = normalizeNakamaCaches(health.caches);
      const metrics = normalizeNakamaMetrics(health.metrics);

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
        ...(caches !== undefined ? { caches } : {}),
        ...(metrics !== undefined ? { metrics } : {}),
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
  })();

  inflightStatusRequests.set(endpointKey, run);
  try {
    return await run;
  } finally {
    if (inflightStatusRequests.get(endpointKey) === run) {
      inflightStatusRequests.delete(endpointKey);
    }
  }
}

export async function getNakamaMetrics(
  registry: WorkspaceRegistry,
): Promise<string> {
  const cfg = registry.getSettings().nakama;
  const endpointKey = nakamaEndpointKey(cfg);
  const nowMs = Date.now();
  const cached = metricsCache.get(endpointKey);
  if (cached && nowMs - cached.cachedAtMs < NAKAMA_METRICS_CACHE_TTL_MS) {
    metricsCache.delete(endpointKey);
    metricsCache.set(endpointKey, cached);
    return cached.text;
  }

  const inflight = inflightMetricsRequests.get(endpointKey);
  if (inflight) {
    return inflight;
  }

  const epochAtStart = nakamaReadCacheEpoch;
  const run = fetchUnwrappedNakamaRpcText(cfg, "tcg_metrics").then((text) => {
    if (nakamaReadCacheEpoch === epochAtStart) {
      metricsCache.delete(endpointKey);
      metricsCache.set(endpointKey, {
        text,
        cachedAtMs: Date.now(),
        epoch: epochAtStart,
      });
      if (metricsCache.size > MAX_NAKAMA_METRICS_CACHE) {
        const oldestKey = metricsCache.keys().next().value;
        if (oldestKey !== undefined) metricsCache.delete(oldestKey);
      }
    }
    return text;
  });

  inflightMetricsRequests.set(endpointKey, run);
  try {
    return await run;
  } finally {
    if (inflightMetricsRequests.get(endpointKey) === run) {
      inflightMetricsRequests.delete(endpointKey);
    }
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

export async function recoverNakamaSeries(
  registry: WorkspaceRegistry,
  seriesCode: string,
): Promise<Record<string, unknown>> {
  const code = validateNakamaIdentifier(
    seriesCode,
    "INVALID_SERIES_CODE",
    "Series code",
  ).toUpperCase();
  const cfg = registry.getSettings().nakama;
  const result = await callNakamaRpc<Record<string, unknown>>(
    cfg,
    "tcg_series_recover",
    { seriesCode: code },
  );
  clearNakamaReadCache();
  return result;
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
  filters?: NakamaReplayListFilters,
): Promise<{ replays: Array<Record<string, unknown>> }> {
  const payload: Record<string, string | number> = {};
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
  if (filters?.outcome !== undefined) {
    if (!VALID_REPLAY_OUTCOMES.has(filters.outcome)) {
      throw new StudioError(
        400,
        "INVALID_OUTCOME",
        "outcome must be 'win', 'loss', or 'draw'",
      );
    }
    payload.outcome = filters.outcome;
  }
  if (filters) {
    assignIntOpts(filters, payload, [
      ["sinceMs", "INVALID_SINCE_MS", 400, 0],
      ["untilMs", "INVALID_UNTIL_MS", 400, 0],
    ]);
  }
  if (
    typeof payload.sinceMs === "number" &&
    typeof payload.untilMs === "number" &&
    payload.sinceMs > payload.untilMs
  ) {
    throw new StudioError(
      400,
      "INVALID_SINCE_MS",
      "sinceMs must be less than or equal to untilMs",
    );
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

function assignIntOpts(
  src: Record<string, unknown>,
  dst: Record<string, unknown>,
  specs: ReadonlyArray<[string, StudioErrorCode, number, number, number?]>,
): void {
  for (const [key, code, status, min, max] of specs) {
    const val = src[key];
    if (val === undefined) continue;
    if (
      typeof val !== "number" ||
      !Number.isSafeInteger(val) ||
      val < min ||
      (max !== undefined && val > max)
    ) {
      throw new StudioError(status, code, `${key} is invalid`);
    }
    dst[key] = val;
  }
}

export async function getNakamaReplayFrames(
  registry: WorkspaceRegistry,
  replayId: string,
  options: NakamaReplayFramesOptions = {},
  signal?: AbortSignal,
): Promise<Record<string, unknown>> {
  const trimmed = validateStrictReplayId(replayId);
  if (!isPlainObject(options)) {
    throw new StudioError(422, "VALIDATION_ERROR", "Expected plain object");
  }
  const viewerKind = options.viewerKind ?? "spectator";
  if (viewerKind !== "spectator" && viewerKind !== "seat") {
    throw new StudioError(400, "INVALID_VIEWER_KIND", "Invalid viewerKind");
  }
  const payload: Record<string, unknown> = { replayId: trimmed, viewerKind };
  if (options.viewerSeat !== undefined) {
    assignIntOpts(options, payload, [
      ["viewerSeat", "INVALID_VIEWER_SEAT", 400, 0],
    ]);
    if (viewerKind !== "seat") delete payload.viewerSeat;
  } else if (viewerKind === "seat") {
    throw new StudioError(400, "INVALID_VIEWER_SEAT", "viewerSeat required");
  }
  assignIntOpts(options, payload, [
    ["startStep", "INVALID_START_STEP", 400, 0],
    ["maxFrames", "INVALID_LIMIT", 400, 1, MAX_REPLAY_FRAMES_PER_CHUNK],
    [
      "maxResponseBytes",
      "INVALID_MAX_RESPONSE_BYTES",
      400,
      MIN_REPLAY_FRAME_RESPONSE_BYTES,
      MAX_REPLAY_FRAME_RESPONSE_BYTES,
    ],
  ]);
  for (const [key, code, status] of [
    ["deltaEncode", "INVALID_DELTA_ENCODE", 400],
    ["compactTopology", "VALIDATION_ERROR", 422],
    ["includeLegalActions", "VALIDATION_ERROR", 422],
  ] as const) {
    const val = options[key];
    if (val === undefined) continue;
    if (typeof val !== "boolean") {
      throw new StudioError(status, code, `${key} must be a boolean`);
    }
    payload[key] = val;
  }
  return callNakamaRpc<Record<string, unknown>>(
    registry.getSettings().nakama,
    "tcg_replay_frames",
    payload,
    true,
    signal,
  );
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
  clearNakamaReadCache();
  return { deleted: true, replayId: trimmed };
}

export async function deleteNakamaReplaysBatch(
  registry: WorkspaceRegistry,
  replayIds: unknown,
): Promise<NakamaBatchDeleteResult> {
  if (
    !Array.isArray(replayIds) ||
    replayIds.length === 0 ||
    replayIds.length > MAX_REPLAY_BATCH_DELETE
  ) {
    throw new StudioError(
      400,
      "INVALID_REPLAY_IDS",
      `replayIds must be an array containing between 1 and ${MAX_REPLAY_BATCH_DELETE} replay IDs`,
    );
  }
  const validatedIds: string[] = [];
  for (let i = 0; i < replayIds.length; i++) {
    const raw = replayIds[i];
    if (typeof raw !== "string") {
      throw new StudioError(
        400,
        "INVALID_REPLAY_ID",
        "Each replayIds entry must be a string",
      );
    }
    validatedIds.push(validateStrictReplayId(raw));
  }
  const cfg = registry.getSettings().nakama;
  const result = await callNakamaRpc<{
    deletedIds?: unknown;
    missingIds?: unknown;
  }>(cfg, "tcg_replay_delete", { replayIds: validatedIds });
  clearNakamaReadCache();
  return {
    deletedIds: Array.isArray(result?.deletedIds)
      ? result.deletedIds.filter((id): id is string => typeof id === "string")
      : [],
    missingIds: Array.isArray(result?.missingIds)
      ? result.missingIds.filter((id): id is string => typeof id === "string")
      : [],
  };
}

function validateOptionalCursor(
  raw: unknown,
  fieldName: string,
): string | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== "string") {
    throw new StudioError(
      422,
      "VALIDATION_ERROR",
      `${fieldName} must be a string`,
    );
  }
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (trimmed.length > MAX_CURSOR_LEN || /[\r\n\0]/.test(trimmed)) {
    throw new StudioError(
      422,
      "VALIDATION_ERROR",
      `${fieldName} is invalid or exceeds ${MAX_CURSOR_LEN} characters`,
    );
  }
  return trimmed;
}

export async function pruneNakamaRooms(
  registry: WorkspaceRegistry,
  options: NakamaPruneRoomsOptions = {},
  signal?: AbortSignal,
): Promise<NakamaPruneRoomsResult> {
  if (!isPlainObject(options)) {
    throw new StudioError(
      422,
      "VALIDATION_ERROR",
      "prune-rooms payload must be a JSON object",
    );
  }
  const payload: Record<string, string | number> = {};
  assignIntOpts(options, payload, [
    ["finishedTtlMs", "VALIDATION_ERROR", 422, 0],
    ["abandonedTtlMs", "VALIDATION_ERROR", 422, 0],
    ["maxDeletes", "VALIDATION_ERROR", 422, 1, MAX_PRUNE_ROOMS_DELETES],
  ]);
  const roomCursor = validateOptionalCursor(options.roomCursor, "roomCursor");
  if (roomCursor !== undefined) payload.roomCursor = roomCursor;
  const seriesCursor = validateOptionalCursor(
    options.seriesCursor,
    "seriesCursor",
  );
  if (seriesCursor !== undefined) payload.seriesCursor = seriesCursor;

  const cfg = registry.getSettings().nakama;
  const result = await callNakamaRpc<Record<string, unknown>>(
    cfg,
    "tcg_ops_prune_rooms",
    payload,
    false,
    signal,
  );
  clearNakamaReadCache();
  return {
    deletedRooms: toOptionalNumber(result?.deletedRooms) ?? 0,
    deletedSeries: toOptionalNumber(result?.deletedSeries) ?? 0,
    scanned: toOptionalNumber(result?.scanned) ?? 0,
    ...(typeof result?.roomCursor === "string" && result.roomCursor !== ""
      ? { roomCursor: result.roomCursor }
      : {}),
    ...(typeof result?.seriesCursor === "string" && result.seriesCursor !== ""
      ? { seriesCursor: result.seriesCursor }
      : {}),
  };
}

export async function pruneNakamaReplays(
  registry: WorkspaceRegistry,
  options: NakamaPruneReplaysOptions = {},
  signal?: AbortSignal,
): Promise<NakamaPruneReplaysResult> {
  if (!isPlainObject(options)) {
    throw new StudioError(
      422,
      "VALIDATION_ERROR",
      "prune-replays payload must be a JSON object",
    );
  }
  const payload: Record<string, string | number> = {};
  assignIntOpts(options, payload, [
    ["maxAgeMs", "INVALID_MAX_AGE_MS", 400, 0],
    ["maxDeletes", "INVALID_LIMIT", 400, 1, MAX_PRUNE_ROOMS_DELETES],
    ["maxScanPages", "VALIDATION_ERROR", 422, 1, MAX_PRUNE_REPLAY_SCAN_PAGES],
  ]);
  const cursor = validateOptionalCursor(options.cursor, "cursor");
  if (cursor !== undefined) payload.cursor = cursor;

  const cfg = registry.getSettings().nakama;
  const result = await callNakamaRpc<Record<string, unknown>>(
    cfg,
    "tcg_ops_prune_replays",
    payload,
    true,
    signal,
  );
  clearNakamaReadCache();
  const orphanDeletes =
    toOptionalNumber(result?.orphanDeletes) ??
    toOptionalNumber(result?.deletedOrphans);
  const expiredDeletes =
    toOptionalNumber(result?.expiredDeletes) ??
    toOptionalNumber(result?.deletedExpired);
  const deletedReplays =
    toOptionalNumber(result?.deletedReplays) ??
    (orphanDeletes !== undefined || expiredDeletes !== undefined
      ? (orphanDeletes ?? 0) + (expiredDeletes ?? 0)
      : 0);
  return {
    deletedReplays,
    ...(orphanDeletes !== undefined ? { orphanDeletes } : {}),
    ...(expiredDeletes !== undefined ? { expiredDeletes } : {}),
    scanned: toOptionalNumber(result?.scanned) ?? 0,
    ...(typeof result?.cursor === "string" && result.cursor !== ""
      ? { cursor: result.cursor }
      : {}),
  };
}
