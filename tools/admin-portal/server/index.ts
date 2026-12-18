import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import zlib from "node:zlib";
import type { DeckSubmission } from "@tcg/platform-kernel";
import {
  VALID_REVIEW_STATUSES,
  compilePackCards,
  batchVerifyDrafts,
  emitPackCode,
  exportAgentBatch,
  generatePackCardsWithLlm,
  getAuthoringCacheStats,
  getDraftCardViewsPaged,
  importAgentBatch,
  listAgentBatches,
  runArtExtractHook,
  runFetchHook,
  runPackAudit,
  runTargetedCardTest,
  scanInbox,
  uploadInboxFile,
  upsertCardDraft,
  type DraftCardFlagFilter,
  type UpsertDraftInput,
} from "./authoring-service.js";
import {
  JobManager,
  StudioError,
  formatSseFrame,
  isPlainObject,
  packLockKey,
  packMutex,
  resolveInsideDirReal,
  sanitizeErrorText,
} from "./command-utils.js";
import {
  getHealthStagedCount,
  runDoctorReport,
  runDoctorTask,
} from "./doctor-service.js";
import {
  clearNakamaReadCache,
  createNakamaRoom,
  deleteNakamaReplay,
  deleteNakamaReplaysBatch,
  getNakamaMetrics,
  getNakamaPack,
  getNakamaReplay,
  getNakamaReplayFrames,
  getNakamaRoomStatus,
  getNakamaSeriesStatus,
  getNakamaStatus,
  listNakamaReplays,
  pruneNakamaReplays,
  pruneNakamaRooms,
  recoverNakamaSeries,
} from "./nakama-ops-service.js";
import { getOpenApiEtag, getOpenApiSpec } from "./openapi.js";
import {
  evictPackCaches,
  filterPackCardLazyEntries,
  getPackCacheStats,
  getPackCatalogSignature,
  getPackDetail,
  listPackSummaries,
  resolveCardArtFile,
  updatePackBoard,
  updatePackCard,
  updatePackManifest,
  validateDeckForPack,
} from "./pack-service.js";
import type {
  AgentBatchImportEntry,
  ApiErrorBody,
  NakamaPruneReplaysOptions,
  NakamaPruneRoomsOptions,
  NakamaReplayFramesOptions,
  NakamaReplayOutcome,
  ReviewStatus,
  StudioErrorCode,
} from "./studio-types.js";
import {
  WorkspaceRegistry,
  type WorkspaceRegistryOptions,
} from "./workspace-registry.js";

const MAX_JSON_BODY_BYTES = 25 * 1024 * 1024; // 25 MB to support inbox file drops
const MAX_DEFAULT_JSON_BODY_BYTES = 1024 * 1024; // 1 MB default for general JSON mutations
const GZIP_MIN_BYTES = 4096;
const MAX_SSE_CLIENTS = 32;
const MAX_SSE_BUFFER_BYTES = 512 * 1024;
const MAX_MUTATION_CARD_IDS = 2_000;
const MAX_AGENT_BATCH_IMPORT_ITEMS = 2_000;
const MAX_RATE_LIMIT_BUCKETS = 256;
const DEFAULT_RATE_LIMIT_WINDOW_MS = 60_000;
const DEFAULT_MUTATION_RATE_LIMIT = 2_000;
const DEFAULT_LLM_OPS_RATE_LIMIT = 500;
const VALID_REQUEST_ID_RE = /^[a-zA-Z0-9._-]{1,64}$/;
const COMPRESSIBLE_STATIC_MIME_PREFIXES = [
  "text/",
  "application/javascript",
  "application/json",
  "image/svg+xml",
];
const gzipAsync = promisify(zlib.gzip);
const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
type AllowedHostRule = {
  hostname: string;
  port: number | null;
};

function splitAllowlistEntries(
  envValue: string | undefined,
  extra?: ReadonlyArray<string>,
): string[] {
  const out: string[] = [];
  if (envValue) {
    for (const part of envValue.split(",")) {
      const trimmed = part.trim();
      if (trimmed) out.push(trimmed);
    }
  }
  if (extra) {
    for (const part of extra) {
      const trimmed = part.trim();
      if (trimmed) out.push(trimmed);
    }
  }
  return out;
}

function parseHostHeaderLike(raw: string): {
  hostname: string;
  port: number | null;
} | null {
  if (!raw || /[\s\r\n\0/?#@*]/.test(raw) || raw.includes("://")) {
    return null;
  }
  const normalizedRaw = net.isIPv6(raw) ? `[${raw}]` : raw;
  const hostPortMatch = /^(\[[^\]]+\]|[^:\[\]]+)(?::(\d+))?$/.exec(
    normalizedRaw,
  );
  if (!hostPortMatch) return null;
  let explicitPort: number | null = null;
  if (hostPortMatch[2] !== undefined) {
    if (!/^[1-9]\d{0,4}$/.test(hostPortMatch[2])) return null;
    const p = Number(hostPortMatch[2]);
    if (!Number.isInteger(p) || p < 1 || p > 65535) return null;
    explicitPort = p;
  }
  try {
    const parsed = new URL("http://" + normalizedRaw);
    if (
      !parsed.hostname ||
      parsed.username ||
      parsed.password ||
      parsed.pathname !== "/" ||
      parsed.search ||
      parsed.hash
    ) {
      return null;
    }
    return {
      hostname: parsed.hostname.toLowerCase(),
      port: explicitPort,
    };
  } catch {
    return null;
  }
}

function parseAllowedHosts(
  envValue: string | undefined,
  extra?: ReadonlyArray<string>,
): AllowedHostRule[] {
  const rules: AllowedHostRule[] = [];
  for (const entry of splitAllowlistEntries(envValue, extra)) {
    const parsed = parseHostHeaderLike(entry);
    if (!parsed) {
      throw new StudioError(
        500,
        "INVALID_STUDIO_CONFIG",
        "Invalid STUDIO_ALLOWED_HOSTS entry",
      );
    }
    rules.push(parsed);
  }
  return rules;
}

function parseAllowedOrigins(
  envValue: string | undefined,
  extra?: ReadonlyArray<string>,
): Set<string> {
  const origins = new Set<string>();
  for (const entry of splitAllowlistEntries(envValue, extra)) {
    if (entry.includes("*") || /[\s\r\n\0]/.test(entry)) {
      throw new StudioError(
        500,
        "INVALID_STUDIO_CONFIG",
        "Invalid STUDIO_ALLOWED_ORIGINS entry",
      );
    }
    let parsed: URL;
    try {
      parsed = new URL(entry);
    } catch {
      throw new StudioError(
        500,
        "INVALID_STUDIO_CONFIG",
        "Invalid STUDIO_ALLOWED_ORIGINS entry",
      );
    }
    if (
      (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
      parsed.username ||
      parsed.password ||
      parsed.pathname !== "/" ||
      parsed.search ||
      parsed.hash
    ) {
      throw new StudioError(
        500,
        "INVALID_STUDIO_CONFIG",
        "Invalid STUDIO_ALLOWED_ORIGINS entry",
      );
    }
    origins.add(parsed.origin.toLowerCase());
  }
  return origins;
}

function assertLocalhostHost(
  req: http.IncomingMessage,
  boundPort: number | null,
  allowedHosts: ReadonlyArray<AllowedHostRule>,
) {
  const raw = req.headers.host;
  if (raw && req.headersDistinct.host?.length === 1) {
    const parsed = parseHostHeaderLike(raw);
    if (parsed) {
      const effectivePort = parsed.port ?? 80;
      if (LOOPBACK_HOSTS.has(parsed.hostname) && effectivePort === boundPort) {
        return;
      }
      if (
        allowedHosts.some(
          (rule) =>
            rule.hostname === parsed.hostname &&
            (rule.port === null || rule.port === effectivePort),
        )
      ) {
        return;
      }
    }
  }
  throw new StudioError(
    403,
    "INVALID_HOST",
    "Invalid Host header; only local loopback or configured Studio hosts are permitted",
  );
}
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

const STATIC_MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};

function parseOptionalStrictQueryInt(
  raw: string | null,
  field: string,
  errorCode: StudioErrorCode,
  minValue: number,
  maxValue?: number,
): number | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) return undefined;
  const parsed = /^-?\d+$/.test(trimmed) ? Number.parseInt(trimmed, 10) : NaN;
  if (
    !Number.isSafeInteger(parsed) ||
    parsed < minValue ||
    (maxValue !== undefined && parsed > maxValue)
  ) {
    throw new StudioError(400, errorCode, `${field} is out of range`);
  }
  return parsed;
}

function parseOptionalStrictQueryBool(
  raw: string | null,
  field: string,
  errorCode: StudioErrorCode,
  statusCode = 400,
): boolean | undefined {
  const trimmed = raw?.trim().toLowerCase();
  if (!trimmed) return undefined;
  if (trimmed === "1" || trimmed === "true") return true;
  if (trimmed === "0" || trimmed === "false") return false;
  throw new StudioError(statusCode, errorCode, `${field} must be a boolean`);
}

function validateCardIdArray(
  val: unknown,
  maxItems = MAX_MUTATION_CARD_IDS,
): string[] {
  if (!Array.isArray(val) || !val.every((id) => typeof id === "string")) {
    throw new StudioError(
      400,
      "INVALID_CARD_ID",
      "Expected an array of card IDs",
    );
  }
  if (val.length > maxItems) {
    throw new StudioError(
      422,
      "VALIDATION_ERROR",
      `Too many cardIds (maximum ${maxItems})`,
    );
  }
  return val;
}

function normalizeRequestId(raw: string | string[] | undefined): string {
  const first = Array.isArray(raw) ? raw[0] : raw;
  const trimmed = typeof first === "string" ? first.trim() : "";
  if (trimmed && VALID_REQUEST_ID_RE.test(trimmed)) {
    return trimmed;
  }
  return crypto.randomUUID();
}

function stripWeakEtagPrefix(tag: string): string {
  const trimmed = tag.trim();
  if (trimmed === "*") return "*";
  if (
    trimmed.startsWith('W/"') &&
    trimmed.endsWith('"') &&
    trimmed.length >= 4
  ) {
    const inner = trimmed.slice(2);
    return inner.indexOf('"', 1) === inner.length - 1 ? inner : "";
  }
  if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) {
    return trimmed.indexOf('"', 1) === trimmed.length - 1 ? trimmed : "";
  }
  return "";
}

function splitIfNoneMatchTags(raw: string): string[] {
  const parts: string[] = [];
  let inQuotes = false;
  let start = 0;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!;
    if (ch === '"') {
      inQuotes = !inQuotes;
    } else if (ch === "," && !inQuotes) {
      parts.push(raw.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(raw.slice(start));
  return parts;
}

function matchesIfNoneMatch(
  headerValue: string | string[] | undefined,
  ...candidates: string[]
): boolean {
  if (!headerValue || candidates.length === 0) return false;
  const raw = Array.isArray(headerValue) ? headerValue.join(",") : headerValue;
  const trimmed = raw.trim();
  if (!trimmed) return false;
  if (trimmed === "*") return true;
  const normalizedCandidates = new Set(
    candidates.map(stripWeakEtagPrefix).filter(Boolean),
  );
  if (normalizedCandidates.size === 0) return false;
  for (const part of splitIfNoneMatchTags(trimmed)) {
    const cleaned = stripWeakEtagPrefix(part);
    if (cleaned === "*" || (cleaned && normalizedCandidates.has(cleaned))) {
      return true;
    }
  }
  return false;
}

function acceptsGzip(req: http.IncomingMessage): boolean {
  const raw = req.headers["accept-encoding"];
  if (!raw) return false;
  const joined = Array.isArray(raw) ? raw.join(",") : raw;
  return /\bgzip\b/i.test(joined);
}

function sendJson(
  res: http.ServerResponse,
  statusCode: number,
  body: unknown,
  headers?: Record<string, string>,
): void {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...(headers ?? {}),
  });
  res.end(payload);
}

async function sendApiJson(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  statusCode: number,
  body: unknown,
  headers?: Record<string, string>,
  options?: { etag?: string },
): Promise<void> {
  const etag = options?.etag;
  if (etag && matchesIfNoneMatch(req.headers["if-none-match"], etag)) {
    res.writeHead(304, {
      "Cache-Control": headers?.["Cache-Control"] ?? "private, no-cache",
      ETag: etag,
      Vary: "Accept-Encoding",
    });
    res.end();
    return;
  }

  const rawBuf = Buffer.from(JSON.stringify(body), "utf8");
  const baseHeaders: Record<string, string> = {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    Vary: "Accept-Encoding",
    ...(etag ? { ETag: etag } : {}),
    ...(headers ?? {}),
  };

  const isHead = (req.method ?? "GET").toUpperCase() === "HEAD";
  if (!isHead && rawBuf.byteLength >= GZIP_MIN_BYTES && acceptsGzip(req)) {
    try {
      const gz = await gzipAsync(rawBuf);
      if (gz.byteLength < rawBuf.byteLength) {
        res.writeHead(statusCode, {
          ...baseHeaders,
          "Content-Encoding": "gzip",
          "Content-Length": String(gz.byteLength),
        });
        res.end(gz);
        return;
      }
    } catch {
      // Fall back to uncompressed JSON response
    }
  }

  res.writeHead(statusCode, {
    ...baseHeaders,
    "Content-Length": String(rawBuf.byteLength),
  });
  res.end(isHead ? undefined : rawBuf);
}

function sendError(res: http.ServerResponse, err: unknown): void {
  if (err instanceof StudioError) {
    const body: ApiErrorBody = {
      error: {
        code: err.code,
        message: err.message,
        ...(err.details !== undefined ? { details: err.details } : {}),
      },
    };
    sendJson(res, err.statusCode, body, err.headers);
    return;
  }
  const body: ApiErrorBody = {
    error: {
      code: "INTERNAL_ERROR",
      message: "Internal server error",
    },
  };
  sendJson(res, 500, body);
}

function assertLocalhostMutationSafety(
  req: http.IncomingMessage,
  method: string,
  allowedOrigins: ReadonlySet<string>,
): void {
  if (!MUTATING_METHODS.has(method)) return;

  if ((req.headersDistinct.origin?.length ?? 0) > 1) {
    throw new StudioError(
      403,
      "CSRF_ORIGIN_REJECTED",
      "Multiple Origin headers are not permitted",
    );
  }
  const originHeader = req.headers.origin;
  const originOrReferer =
    originHeader !== undefined
      ? originHeader
      : typeof req.headers.referer === "string" &&
          req.headers.referer.trim() !== ""
        ? req.headers.referer
        : undefined;
  if (originOrReferer !== undefined) {
    let parsedOrigin: URL;
    try {
      parsedOrigin = new URL(originOrReferer);
    } catch {
      throw new StudioError(
        403,
        "CSRF_ORIGIN_REJECTED",
        originHeader !== undefined
          ? "Malformed Origin header on mutating request"
          : "Malformed Referer header on mutating request",
      );
    }
    const isHttp =
      parsedOrigin.protocol === "http:" || parsedOrigin.protocol === "https:";
    const isLoopback = LOOPBACK_HOSTS.has(parsedOrigin.hostname.toLowerCase());
    const isAllowlisted = allowedOrigins.has(parsedOrigin.origin.toLowerCase());
    if (!isHttp || (!isLoopback && !isAllowlisted)) {
      throw new StudioError(
        403,
        "CSRF_ORIGIN_REJECTED",
        `Cross-origin mutating request from '${parsedOrigin.origin}' is not permitted`,
      );
    }
  }

  const contentType = req.headers["content-type"] ?? "";
  const mediaType = contentType.split(";")[0]?.trim().toLowerCase() ?? "";
  if (mediaType !== "application/json") {
    throw new StudioError(
      415,
      "UNSUPPORTED_MEDIA_TYPE",
      "Content-Type: application/json is required for mutating API requests",
    );
  }
}

async function readJsonBody(
  req: http.IncomingMessage,
  maxBytes = MAX_DEFAULT_JSON_BODY_BYTES,
): Promise<Record<string, unknown>> {
  const limitLabel =
    maxBytes >= 1024 * 1024
      ? `${Math.round(maxBytes / (1024 * 1024))} MB`
      : `${maxBytes} bytes`;
  const clHeader = req.headers["content-length"];
  const declaredLen =
    typeof clHeader === "string" && /^\d+$/.test(clHeader.trim())
      ? Number.parseInt(clHeader.trim(), 10)
      : undefined;
  if (declaredLen !== undefined && declaredLen > maxBytes) {
    throw new StudioError(
      413,
      "PAYLOAD_TOO_LARGE",
      `Request payload exceeds ${limitLabel} limit`,
    );
  }

  const chunks: Buffer[] = [];
  let total = 0;

  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      throw new StudioError(
        413,
        "PAYLOAD_TOO_LARGE",
        `Request payload exceeds ${limitLabel} limit`,
      );
    }
    chunks.push(buf);
  }

  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) return {};

  try {
    const parsed = JSON.parse(raw) as unknown;
    if (
      parsed === null ||
      typeof parsed !== "object" ||
      Array.isArray(parsed)
    ) {
      throw new StudioError(
        400,
        "INVALID_JSON_OBJECT",
        "Request body must be a JSON object",
      );
    }
    return parsed as Record<string, unknown>;
  } catch (err) {
    if (err instanceof StudioError) throw err;
    throw new StudioError(400, "INVALID_JSON", "Malformed JSON request body");
  }
}

function decodeSegment(raw: string): string {
  try {
    const decoded = decodeURIComponent(raw);
    if (decoded.includes("\0")) {
      throw new StudioError(
        400,
        "INVALID_PATH_ENCODING",
        "Invalid URL segment",
      );
    }
    return decoded;
  } catch (err) {
    if (err instanceof StudioError) throw err;
    throw new StudioError(400, "INVALID_PATH_ENCODING", "Invalid URL segment");
  }
}

function streamFileResponse(
  res: http.ServerResponse,
  filePath: string,
  headers: Record<string, string>,
  fallbackMessage: string,
): void {
  res.writeHead(200, headers);
  const stream = fs.createReadStream(filePath);
  stream.on("error", () => {
    if (!res.headersSent) {
      res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
      res.end(fallbackMessage);
    } else if (!res.destroyed) {
      res.destroy();
    }
  });
  res.once("close", () => {
    if (!stream.destroyed) stream.destroy();
  });
  stream.pipe(res);
}

function serveStaticFile(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  webDistDir: string,
  pathname: string,
): boolean {
  if (!fs.existsSync(webDistDir)) {
    return false;
  }
  const cleanRel = pathname.replace(/^\/+/, "");
  let targetPath: string;
  try {
    targetPath = resolveInsideDirReal(webDistDir, cleanRel || "index.html");
  } catch {
    return false;
  }

  let fileToServe = targetPath;
  let st = fs.lstatSync(fileToServe, { throwIfNoEntry: false });
  if (!st || st.isDirectory()) {
    // SPA history fallback
    try {
      fileToServe = resolveInsideDirReal(webDistDir, "index.html");
    } catch {
      return false;
    }
    st = fs.lstatSync(fileToServe, { throwIfNoEntry: false });
  }
  if (!st || st.isSymbolicLink() || !st.isFile()) {
    return false;
  }

  const ext = path.extname(fileToServe).toLowerCase();
  const mime = STATIC_MIME_TYPES[ext] ?? "application/octet-stream";
  const rawEtag = `"${Math.trunc(st.mtimeMs).toString(36)}-${st.size.toString(36)}"`;
  const cacheControl = ext === ".html" ? "no-cache" : "public, max-age=3600";
  const wantsGzip =
    (req.method ?? "GET").toUpperCase() !== "HEAD" &&
    st.size >= GZIP_MIN_BYTES &&
    acceptsGzip(req) &&
    COMPRESSIBLE_STATIC_MIME_PREFIXES.some((prefix) => mime.startsWith(prefix));
  const etag = wantsGzip ? rawEtag.replace(/"$/, '-gz"') : rawEtag;

  if (
    matchesIfNoneMatch(
      req.headers["if-none-match"],
      rawEtag,
      `${rawEtag.slice(0, -1)}-gz"`,
    )
  ) {
    res.writeHead(304, {
      ETag: etag,
      "Cache-Control": cacheControl,
      Vary: "Accept-Encoding",
    });
    res.end();
    return true;
  }

  if (wantsGzip) {
    res.writeHead(200, {
      "Content-Type": mime,
      "Content-Encoding": "gzip",
      Vary: "Accept-Encoding",
      ETag: etag,
      "Cache-Control": cacheControl,
    });
    const fileStream = fs.createReadStream(fileToServe);
    const gzipStream = zlib.createGzip();
    const failStream = () => {
      if (!fileStream.destroyed) fileStream.destroy();
      if (!gzipStream.destroyed) gzipStream.destroy();
      if (!res.destroyed) res.destroy();
    };
    fileStream.on("error", failStream);
    gzipStream.on("error", failStream);
    res.once("close", () => {
      if (!fileStream.destroyed) fileStream.destroy();
      if (!gzipStream.destroyed) gzipStream.destroy();
    });
    fileStream.pipe(gzipStream).pipe(res);
    return true;
  }

  streamFileResponse(
    res,
    fileToServe,
    {
      "Content-Type": mime,
      "Content-Length": String(st.size),
      ETag: rawEtag,
      Vary: "Accept-Encoding",
      "Cache-Control": cacheControl,
    },
    "Static read error",
  );
  return true;
}

export type StudioAuditLogEvent = {
  timestamp: string;
  requestId: string;
  method: string;
  path: string;
  statusCode: number;
  durationMs: number;
  responseBytes?: number;
  errorCode?: string;
};

export function createStudioAuditLoggerFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): ((event: StudioAuditLogEvent) => void) | undefined {
  if (env.STUDIO_AUDIT_LOG?.trim().toLowerCase() !== "json") {
    return undefined;
  }
  return (event) => {
    console.log(JSON.stringify(event));
  };
}

export type StudioRateLimitOptions = {
  windowMs?: number;
  maxRequests?: number;
  mutatingMaxRequests?: number;
};

export type CreateStudioAppOptions = WorkspaceRegistryOptions & {
  webDistDir?: string;
  allowedHosts?: ReadonlyArray<string>;
  allowedOrigins?: ReadonlyArray<string>;
  logger?: (event: StudioAuditLogEvent) => void;
  rateLimit?: StudioRateLimitOptions;
};

export type StudioAppHandle = {
  server: http.Server;
  registry: WorkspaceRegistry;
  jobManager: JobManager;
  start: (
    port?: number,
    host?: string,
  ) => Promise<{ host: string; port: number; url: string }>;
  close: () => Promise<void>;
};

export function createStudioApp(
  options?: CreateStudioAppOptions,
): StudioAppHandle {
  const registry = new WorkspaceRegistry(options);
  const allowedHosts = parseAllowedHosts(
    process.env.STUDIO_ALLOWED_HOSTS,
    options?.allowedHosts,
  );
  const allowedOrigins = parseAllowedOrigins(
    process.env.STUDIO_ALLOWED_ORIGINS,
    options?.allowedOrigins,
  );
  const jobManager = new JobManager();
  const assertNoFetchRunning = (packDir: string): void => {
    const key = packLockKey(packDir);
    const active = jobManager
      .listJobs()
      .find(
        (j) =>
          j.status === "running" &&
          j.task === "hook:fetch" &&
          packLockKey(j.cwd) === key,
      );
    if (active) {
      throw new StudioError(
        409,
        "REVISION_CONFLICT",
        `Cannot modify pack while fetch job '${active.jobId}' is running`,
      );
    }
  };
  let boundPort: number | null = null;
  const streams = new Set<http.ServerResponse>();
  const streamCleanups = new Map<
    http.ServerResponse,
    (shutdownReason?: string) => void
  >();
  const webDistDir = path.resolve(
    options?.webDistDir ?? path.join(registry.portalRoot, "dist", "web"),
  );
  const auditLogger = options?.logger;
  const rateLimitWindowMs = Math.max(
    100,
    Math.trunc(options?.rateLimit?.windowMs ?? DEFAULT_RATE_LIMIT_WINDOW_MS),
  );
  const llmOpsMaxRequests = Math.max(
    1,
    Math.trunc(
      options?.rateLimit?.maxRequests ??
        (process.env.STUDIO_RATE_LIMIT_MAX
          ? Number.parseInt(process.env.STUDIO_RATE_LIMIT_MAX, 10) ||
            DEFAULT_LLM_OPS_RATE_LIMIT
          : DEFAULT_LLM_OPS_RATE_LIMIT),
    ),
  );
  const mutatingMaxRequests = Math.max(
    1,
    Math.trunc(
      options?.rateLimit?.mutatingMaxRequests ??
        options?.rateLimit?.maxRequests ??
        DEFAULT_MUTATION_RATE_LIMIT,
    ),
  );
  const rateBuckets = new Map<string, { count: number; resetAtMs: number }>();

  const enforceRateLimit = (
    req: http.IncomingMessage,
    method: string,
    pathname: string,
  ): void => {
    const isLlmOrOps =
      pathname.endsWith("/authoring/llm-generate") ||
      pathname.startsWith("/api/nakama/ops/");
    const isMutating = MUTATING_METHODS.has(method);
    if (!isLlmOrOps && !isMutating) return;

    const bucketScope = isLlmOrOps ? "llm-ops" : "mutate";
    const maxAllowed = isLlmOrOps ? llmOpsMaxRequests : mutatingMaxRequests;
    const remote = req.socket?.remoteAddress || "local";
    const key = `${bucketScope}:${remote}`;
    const now = Date.now();

    for (const [bKey, bVal] of rateBuckets) {
      if (bVal.resetAtMs <= now) rateBuckets.delete(bKey);
    }

    let bucket = rateBuckets.get(key);
    if (!bucket || bucket.resetAtMs <= now) {
      bucket = { count: 0, resetAtMs: now + rateLimitWindowMs };
    }
    bucket.count++;
    rateBuckets.delete(key);
    rateBuckets.set(key, bucket);
    while (rateBuckets.size > MAX_RATE_LIMIT_BUCKETS) {
      const oldestKey = rateBuckets.keys().next().value;
      if (oldestKey === undefined) break;
      rateBuckets.delete(oldestKey);
    }
    if (bucket.count > maxAllowed) {
      const retryAfterSec = Math.max(
        1,
        Math.ceil((bucket.resetAtMs - now) / 1000),
      );
      throw new StudioError(
        429,
        "RATE_LIMITED",
        `Rate limit exceeded for ${bucketScope} requests; retry in ${retryAfterSec}s`,
        undefined,
        { "Retry-After": String(retryAfterSec) },
      );
    }
  };

  const handleApiRequest = async (
    req: http.IncomingMessage,
    res: http.ServerResponse,
    url: URL,
    requestAbortSignal?: AbortSignal,
  ): Promise<void> => {
    const method = (req.method ?? "GET").toUpperCase();
    assertLocalhostMutationSafety(req, method, allowedOrigins);
    enforceRateLimit(req, method, url.pathname);
    const replyJson = (
      statusCode: number,
      body: unknown,
      headers?: Record<string, string>,
      jsonOptions?: { etag?: string },
    ) => sendApiJson(req, res, statusCode, body, headers, jsonOptions);

    const pathname = url.pathname;
    const segments = pathname.split("/").filter(Boolean); // ["api", ...]

    if (
      (method === "GET" || method === "HEAD") &&
      pathname === "/api/openapi.json"
    ) {
      await replyJson(
        200,
        getOpenApiSpec(),
        {
          "Cache-Control": "public, max-age=60",
        },
        { etag: getOpenApiEtag() },
      );
      return;
    }

    // --- Health & Settings ---
    if (method === "GET" && pathname === "/api/health") {
      const detailFlag = url.searchParams.get("detail");
      const wantDetail = detailFlag === "1" || detailFlag === "true";
      if (!wantDetail) {
        await replyJson(200, {
          ok: true,
          service: "multi-tcg-pack-studio",
          timestamp: new Date().toISOString(),
        });
        return;
      }
      const packCaches = getPackCacheStats();
      const authoringCaches = getAuthoringCacheStats();
      const jobStats = jobManager.getRuntimeStats();
      await replyJson(200, {
        ok: true,
        service: "multi-tcg-pack-studio",
        timestamp: new Date().toISOString(),
        packsCount: registry.listDiscoveredPacks().length,
        stagedPacksCount: getHealthStagedCount(registry.platformRoot),
        activeSseStreams: streams.size,
        ...(jobStats.oldestRunningJobAgeMs !== undefined
          ? { oldestRunningJobAgeMs: jobStats.oldestRunningJobAgeMs }
          : {}),
        packMutex: packMutex.getStats(),
        truncatedJobs: jobStats.truncatedJobs,
        reapedOrphanJobs: jobStats.reapedOrphanJobs,
        cacheCounts: {
          cardFiles: packCaches.cardFiles,
          catalogIndexes: packCaches.catalogIndexes,
          authoringStores: authoringCaches.authoringStores,
          cardFileBytes: packCaches.cardFileBytes,
          distCaches: packCaches.distCaches,
        },
      });
      return;
    }

    if (method === "GET" && pathname === "/api/settings") {
      await replyJson(200, registry.getPublicSettings());
      return;
    }

    if (method === "PUT" && pathname === "/api/settings") {
      const body = await readJsonBody(req);
      const updated = await registry.updateSettings(
        body as Parameters<WorkspaceRegistry["updateSettings"]>[0],
      );
      clearNakamaReadCache();
      await replyJson(200, updated);
      return;
    }

    // --- Module 1: Platform Upgrade & Health Doctor + Jobs ---
    if (method === "GET" && pathname === "/api/doctor") {
      const report = await runDoctorReport(registry, {
        getActiveSseStreams: () => streams.size,
        getJobStats: () => jobManager.getRuntimeStats(),
      });
      await replyJson(200, report);
      return;
    }

    if (method === "POST" && pathname === "/api/doctor/run") {
      const body = await readJsonBody(req);
      const task = typeof body.task === "string" ? body.task : "";
      if (body.packId !== undefined && typeof body.packId !== "string") {
        throw new StudioError(
          422,
          "VALIDATION_ERROR",
          "packId must be a string",
        );
      }
      const packId =
        typeof body.packId === "string" && body.packId.trim() !== ""
          ? body.packId.trim()
          : undefined;
      const job = runDoctorTask(registry, jobManager, task, packId);
      sendJson(res, 202, job);
      return;
    }

    if (
      method === "POST" &&
      segments.length === 4 &&
      segments[0] === "api" &&
      segments[1] === "jobs" &&
      segments[3] === "cancel"
    ) {
      const job = jobManager.cancelJob(decodeSegment(segments[2]!));
      if (!job) throw new StudioError(404, "JOB_NOT_FOUND", "Job not found");
      sendJson(res, 200, job);
      return;
    }
    if (method === "GET" && pathname === "/api/jobs") {
      sendJson(res, 200, { jobs: jobManager.listJobs() });
      return;
    }

    if (
      method === "GET" &&
      segments.length === 3 &&
      segments[0] === "api" &&
      segments[1] === "jobs"
    ) {
      const jobId = decodeSegment(segments[2]!);
      const job = jobManager.getJob(jobId);
      if (!job) {
        throw new StudioError(404, "JOB_NOT_FOUND", `Job '${jobId}' not found`);
      }
      sendJson(res, 200, job);
      return;
    }

    if (
      method === "GET" &&
      segments.length === 4 &&
      segments[0] === "api" &&
      segments[1] === "jobs" &&
      segments[3] === "stream"
    ) {
      const jobId = decodeSegment(segments[2]!);
      const job = jobManager.getJob(jobId);
      if (!job) {
        throw new StudioError(404, "JOB_NOT_FOUND", `Job '${jobId}' not found`);
      }
      const rawOffset = url.searchParams.get("offset");
      let resumeOffset = 0;
      if (rawOffset !== null) {
        if (!/^\d+$/.test(rawOffset.trim())) {
          throw new StudioError(
            422,
            "VALIDATION_ERROR",
            "offset must be a non-negative integer",
          );
        }
        resumeOffset = Number.parseInt(rawOffset.trim(), 10);
      } else {
        const lastEventIdHeader = req.headers["last-event-id"];
        const lastId =
          typeof lastEventIdHeader === "string" ? lastEventIdHeader.trim() : "";
        if (/^\d+$/.test(lastId)) {
          resumeOffset = Number.parseInt(lastId, 10);
        }
      }

      if (streams.size >= MAX_SSE_CLIENTS) {
        throw new StudioError(
          503,
          "SSE_CLIENT_LIMIT",
          `Active SSE client limit (${MAX_SSE_CLIENTS}) reached`,
        );
      }

      let keepalive: NodeJS.Timeout | undefined;
      let unsubscribe = () => {};
      let cleaned = false;
      let awaitingDrain = false;
      const onDrain = () => {
        awaitingDrain = false;
      };
      const cleanup = (shutdownReason?: string) => {
        if (cleaned) return;
        cleaned = true;
        if (keepalive) clearInterval(keepalive);
        streams.delete(res);
        streamCleanups.delete(res);
        unsubscribe();
        res.off("drain", onDrain);
        res.off("close", onDisconnect);
        res.off("error", onDisconnect);
        req.off("close", onDisconnect);
        if (shutdownReason && !res.destroyed && !res.writableEnded) {
          res.write(
            formatSseFrame({
              event: "shutdown",
              data: { reason: shutdownReason },
            }) +
              formatSseFrame({
                event: "done",
                data: {
                  status: "failed",
                  exitCode: -1,
                  reason: shutdownReason,
                },
              }),
          );
          res.end();
        }
      };
      const onDisconnect = () => cleanup();

      streams.add(res);
      streamCleanups.set(res, cleanup);
      res.on("drain", onDrain);
      const writeEvent = (data: string) => {
        if (cleaned || res.destroyed || res.writableEnded) return;
        if (
          res.writableLength + Buffer.byteLength(data, "utf8") >
          MAX_SSE_BUFFER_BYTES
        ) {
          cleanup();
          if (!res.destroyed) res.destroy();
          return;
        }
        const ok = res.write(data);
        if (!ok || res.writableNeedDrain) {
          awaitingDrain = true;
        }
      };
      res.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
      });

      const totalOffset = job.outputOffset ?? job.output.length;
      const tailStart = job.tailStartOffset ?? 0;
      let snapshotOutput: string;
      let resumed: boolean;
      if (resumeOffset <= 0) {
        snapshotOutput = job.output;
        resumed = false;
      } else if (resumeOffset >= totalOffset) {
        snapshotOutput = "";
        resumed = true;
      } else if (resumeOffset >= tailStart) {
        const unread = totalOffset - resumeOffset;
        snapshotOutput = job.output.slice(job.output.length - unread);
        resumed = true;
      } else {
        snapshotOutput = job.output;
        resumed = false;
      }

      writeEvent(
        formatSseFrame({
          id: totalOffset,
          event: "snapshot",
          data: {
            jobId: job.jobId,
            status: job.status,
            exitCode: job.exitCode,
            output: snapshotOutput,
            offset: totalOffset,
            resumed,
          },
        }),
      );
      if (job.status !== "running") {
        writeEvent(
          formatSseFrame({
            event: "done",
            data: {
              status: job.status,
              exitCode: job.exitCode ?? 0,
            },
          }),
        );
        cleanup();
        if (!res.destroyed && !res.writableEnded) res.end();
        return;
      }

      keepalive = setInterval(() => {
        if (!awaitingDrain) {
          writeEvent(": keepalive\n\n");
        }
      }, 15_000);
      keepalive.unref();

      unsubscribe = jobManager.subscribe(jobId, (event) => {
        if (cleaned || res.destroyed || res.writableEnded) return;
        if (event.type === "chunk") {
          writeEvent(
            formatSseFrame({
              id: event.offset,
              event: "chunk",
              data: {
                chunk: event.chunk,
                offset: event.offset,
              },
            }),
          );
        } else {
          writeEvent(
            formatSseFrame({
              event: "done",
              data: {
                status: event.status,
                exitCode: event.exitCode,
              },
            }),
          );
          cleanup();
          if (!res.destroyed && !res.writableEnded) res.end();
        }
      });
      res.once("close", onDisconnect);
      res.once("error", onDisconnect);
      req.once("close", onDisconnect);
      return;
    }

    // --- Module 2: Packs, Formats, Banlists, Overrides, Board, Presets, Cards, Art ---
    if (method === "GET" && pathname === "/api/packs") {
      await replyJson(200, { packs: listPackSummaries(registry) });
      return;
    }

    if (method === "POST" && pathname === "/api/packs/mount") {
      const body = await readJsonBody(req);
      const rawPath = typeof body.path === "string" ? body.path : "";
      const mounted = await registry.mountPackPath(rawPath);
      const detail = getPackDetail(mounted, registry);
      sendJson(res, 201, detail, {
        Location: `/api/packs/${encodeURIComponent(mounted.packId)}`,
      });
      return;
    }

    if (method === "POST" && pathname === "/api/packs/unmount") {
      const body = await readJsonBody(req);
      const rawPath = typeof body.path === "string" ? body.path : "";
      const targetDir = registry.resolveMountTargetDir(rawPath);
      const removed = await registry.unmountPackPath(rawPath);
      if (removed && targetDir) {
        evictPackCaches(targetDir);
      }
      sendJson(res, 200, { removed, packs: listPackSummaries(registry) });
      return;
    }

    // All pack-scoped routes: /api/packs/:packId/...
    if (
      segments[0] === "api" &&
      segments[1] === "packs" &&
      segments.length >= 3
    ) {
      const packId = decodeSegment(segments[2]!);
      const pack = registry.getDiscoveredPack(packId);
      const sub = segments.slice(3).map(decodeSegment);

      // GET /api/packs/:packId
      if (method === "GET" && sub.length === 0) {
        await replyJson(200, getPackDetail(pack, registry));
        return;
      }

      // PUT /api/packs/:packId/manifest
      if (method === "PUT" && sub.length === 1 && sub[0] === "manifest") {
        const body = await readJsonBody(req);
        const detail = await updatePackManifest(
          pack,
          body as Parameters<typeof updatePackManifest>[1],
          registry,
        );
        sendJson(res, 200, detail);
        return;
      }

      // PUT /api/packs/:packId/board
      if (method === "PUT" && sub.length === 1 && sub[0] === "board") {
        const body = await readJsonBody(req);
        const detail = await updatePackBoard(pack, body, registry);
        sendJson(res, 200, detail);
        return;
      }

      // POST /api/packs/:packId/validate-deck
      if (method === "POST" && sub.length === 1 && sub[0] === "validate-deck") {
        const body = await readJsonBody(req);
        if (typeof body.formatId !== "string") {
          throw new StudioError(
            422,
            "VALIDATION_ERROR",
            "formatId must be a string",
          );
        }
        const formatId = body.formatId;
        if (!isPlainObject(body.deck)) {
          throw new StudioError(
            422,
            "VALIDATION_ERROR",
            "deck must be a JSON object",
          );
        }
        const deck = body.deck as DeckSubmission;
        const result = validateDeckForPack(pack, formatId, deck);
        sendJson(res, 200, result);
        return;
      }

      // GET /api/packs/:packId/cards
      if (method === "GET" && sub.length === 1 && sub[0] === "cards") {
        const q = (url.searchParams.get("q") ?? "").trim().toLowerCase();
        const setId = (url.searchParams.get("setId") ?? "").trim();
        const cardType = (url.searchParams.get("cardType") ?? "").trim();
        const color = (url.searchParams.get("color") ?? "").trim();
        if (
          q.length > 256 ||
          setId.length > 128 ||
          cardType.length > 128 ||
          color.length > 64
        ) {
          throw new StudioError(
            422,
            "VALIDATION_ERROR",
            "Card filter parameters exceed maximum length",
          );
        }
        const offsetRaw = url.searchParams.get("offset");
        const limitRaw = url.searchParams.get("limit");

        if (offsetRaw !== null && !/^\d+$/.test(offsetRaw.trim())) {
          throw new StudioError(
            422,
            "VALIDATION_ERROR",
            "offset must be a non-negative integer",
          );
        }
        if (limitRaw !== null && !/^\d+$/.test(limitRaw.trim())) {
          throw new StudioError(
            422,
            "VALIDATION_ERROR",
            "limit must be a non-negative integer",
          );
        }

        const records = filterPackCardLazyEntries(pack, {
          ...(q ? { q } : {}),
          ...(setId ? { setId } : {}),
          ...(cardType ? { cardType } : {}),
          ...(color ? { color } : {}),
        });

        let paged = records;
        let offset = 0;
        if (offsetRaw !== null || limitRaw !== null) {
          offset =
            offsetRaw !== null ? Number.parseInt(offsetRaw.trim(), 10) : 0;
          const parsedLimit =
            limitRaw !== null
              ? Number.parseInt(limitRaw.trim(), 10)
              : records.length;
          const limit = Number.isFinite(parsedLimit)
            ? Math.min(500, parsedLimit)
            : 500;
          paged = records.slice(offset, offset + limit);
        }

        const catalogSig = getPackCatalogSignature(pack);
        const queryHash = crypto
          .createHash("sha256")
          .update(url.search)
          .digest("hex")
          .slice(0, 8);
        const etag = `W/"cards-${catalogSig}-${queryHash}"`;
        await replyJson(
          200,
          {
            packId: pack.packId,
            total: records.length,
            ...(offsetRaw !== null || limitRaw !== null
              ? { offset, limit: paged.length }
              : {}),
            cards: paged.map((rec) => ({
              card: rec.card,
              cardFile: rec.cardFile,
              sourceDigest: rec.getSourceDigest(),
            })),
          },
          { "Cache-Control": "private, no-cache" },
          { etag },
        );
        return;
      }

      // PUT /api/packs/:packId/cards/:cardId
      if (method === "PUT" && sub.length === 2 && sub[0] === "cards") {
        const cardId = sub[1]!;
        assertNoFetchRunning(pack.packDir);
        const body = await readJsonBody(req);
        const updated = await updatePackCard(pack, cardId, body);
        sendJson(res, 200, updated);
        return;
      }

      // GET /api/packs/:packId/art/:cardId
      if (method === "GET" && sub.length === 2 && sub[0] === "art") {
        const cardId = sub[1]!;
        const found = resolveCardArtFile(registry, pack, cardId);
        if (!found) {
          throw new StudioError(
            404,
            "ART_NOT_FOUND",
            `No local artwork found for card '${cardId}'`,
          );
        }
        const st = fs.lstatSync(found.filePath, { throwIfNoEntry: false });
        if (!st || st.isSymbolicLink() || !st.isFile()) {
          throw new StudioError(
            404,
            "ART_NOT_FOUND",
            `No local artwork found for card '${cardId}'`,
          );
        }
        const etag = `"${Math.trunc(st.mtimeMs).toString(36)}-${st.size.toString(36)}"`;
        if (matchesIfNoneMatch(req.headers["if-none-match"], etag)) {
          res.writeHead(304, {
            ETag: etag,
            "Cache-Control": "no-cache",
          });
          res.end();
          return;
        }
        streamFileResponse(
          res,
          found.filePath,
          {
            "Content-Type": found.mimeType,
            "Content-Length": String(st.size),
            ETag: etag,
            "Cache-Control": "no-cache",
          },
          "Art read error",
        );
        return;
      }

      // --- Module 3: Inbox, Hooks, Drafts, Dual-Entry Authoring, Emit, Audit ---

      // GET /api/packs/:packId/inbox
      if (method === "GET" && sub.length === 1 && sub[0] === "inbox") {
        sendJson(res, 200, scanInbox(pack));
        return;
      }

      // POST /api/packs/:packId/inbox/upload
      if (
        method === "POST" &&
        sub.length === 2 &&
        sub[0] === "inbox" &&
        sub[1] === "upload"
      ) {
        const body = await readJsonBody(req, MAX_JSON_BODY_BYTES);
        const filename = typeof body.filename === "string" ? body.filename : "";
        const uploadInput: {
          filename: string;
          contentText?: string;
          contentBase64?: string;
        } = { filename };
        if (typeof body.contentText === "string") {
          uploadInput.contentText = body.contentText;
        }
        if (typeof body.contentBase64 === "string") {
          uploadInput.contentBase64 = body.contentBase64;
        }
        const result = await uploadInboxFile(pack, uploadInput);
        sendJson(res, 201, result);
        return;
      }

      // POST /api/packs/:packId/hooks/fetch
      if (
        method === "POST" &&
        sub.length === 2 &&
        sub[0] === "hooks" &&
        sub[1] === "fetch"
      ) {
        const body = await readJsonBody(req);
        const fetchInput: {
          sets?: string[];
          withArt?: boolean;
          checkUpdates?: boolean;
          fromFile?: string;
        } = {};
        if (body.sets !== undefined) fetchInput.sets = body.sets as string[];
        if (body.withArt !== undefined) {
          if (typeof body.withArt !== "boolean") {
            throw new StudioError(
              422,
              "VALIDATION_ERROR",
              "withArt must be a boolean",
            );
          }
          fetchInput.withArt = body.withArt;
        }
        if (body.checkUpdates !== undefined) {
          if (typeof body.checkUpdates !== "boolean") {
            throw new StudioError(
              422,
              "VALIDATION_ERROR",
              "checkUpdates must be a boolean",
            );
          }
          fetchInput.checkUpdates = body.checkUpdates;
        }
        if (body.fromFile !== undefined) {
          if (typeof body.fromFile !== "string") {
            throw new StudioError(
              422,
              "VALIDATION_ERROR",
              "fromFile must be a string",
            );
          }
          fetchInput.fromFile = body.fromFile;
        }
        const job = runFetchHook(pack, registry, jobManager, fetchInput);
        sendJson(res, 202, job);
        return;
      }

      // POST /api/packs/:packId/hooks/art-extract
      if (
        method === "POST" &&
        sub.length === 2 &&
        sub[0] === "hooks" &&
        sub[1] === "art-extract"
      ) {
        const body = await readJsonBody(req);
        const extractInput: { fromFile?: string } = {};
        if (body.fromFile !== undefined) {
          if (typeof body.fromFile !== "string") {
            throw new StudioError(
              422,
              "VALIDATION_ERROR",
              "fromFile must be a string",
            );
          }
          extractInput.fromFile = body.fromFile;
        }
        const job = runArtExtractHook(pack, registry, jobManager, extractInput);
        sendJson(res, 202, job);
        return;
      }

      // GET /api/packs/:packId/drafts
      if (method === "GET" && sub.length === 1 && sub[0] === "drafts") {
        const includeRaw = url.searchParams.get("includeStoreDrafts");
        if (
          includeRaw !== null &&
          includeRaw !== "" &&
          includeRaw !== "1" &&
          includeRaw !== "true" &&
          includeRaw !== "0" &&
          includeRaw !== "false"
        ) {
          throw new StudioError(
            422,
            "VALIDATION_ERROR",
            "includeStoreDrafts must be 1, true, 0, or false",
          );
        }
        const q = (url.searchParams.get("q") ?? "").trim();
        const setId = (url.searchParams.get("setId") ?? "").trim();
        const cardType = (url.searchParams.get("cardType") ?? "").trim();
        const color = (url.searchParams.get("color") ?? "").trim();
        const statusRaw = (url.searchParams.get("status") ?? "").trim();
        let status: ReviewStatus | undefined;
        if (statusRaw !== "") {
          if (!VALID_REVIEW_STATUSES.has(statusRaw as ReviewStatus)) {
            throw new StudioError(
              422,
              "VALIDATION_ERROR",
              `status must be one of ${[...VALID_REVIEW_STATUSES].join(", ")}`,
            );
          }
          status = statusRaw as ReviewStatus;
        }
        const flagRaw = (url.searchParams.get("flag") ?? "").trim();
        const VALID_DRAFT_FLAGS: readonly DraftCardFlagFilter[] = [
          "stale",
          "staleDigest",
          "pending",
          "pendingProposals",
          "unparsed",
          "unparsedClauses",
          "locked",
        ];
        let flag: DraftCardFlagFilter | undefined;
        if (flagRaw !== "") {
          if (!VALID_DRAFT_FLAGS.includes(flagRaw as DraftCardFlagFilter)) {
            throw new StudioError(
              422,
              "VALIDATION_ERROR",
              `flag must be one of ${VALID_DRAFT_FLAGS.join(", ")}`,
            );
          }
          flag = flagRaw as DraftCardFlagFilter;
        }
        const offsetRaw = url.searchParams.get("offset");
        const limitRaw = url.searchParams.get("limit");
        if (offsetRaw !== null && !/^\d+$/.test(offsetRaw.trim())) {
          throw new StudioError(
            422,
            "VALIDATION_ERROR",
            "offset must be a non-negative integer",
          );
        }
        if (limitRaw !== null && !/^\d+$/.test(limitRaw.trim())) {
          throw new StudioError(
            422,
            "VALIDATION_ERROR",
            "limit must be a non-negative integer",
          );
        }
        const includeStoreDrafts = includeRaw === "1" || includeRaw === "true";
        const result = getDraftCardViewsPaged(pack, {
          ...(q ? { q } : {}),
          ...(setId ? { setId } : {}),
          ...(cardType ? { cardType } : {}),
          ...(color ? { color } : {}),
          ...(status !== undefined ? { status } : {}),
          ...(flag !== undefined ? { flag } : {}),
          ...(offsetRaw !== null
            ? { offset: Number.parseInt(offsetRaw.trim(), 10) }
            : {}),
          ...(limitRaw !== null
            ? { limit: Number.parseInt(limitRaw.trim(), 10) }
            : {}),
        });
        const catalogSig = getPackCatalogSignature(pack);
        const queryHash = crypto
          .createHash("sha256")
          .update(url.search)
          .digest("hex")
          .slice(0, 8);
        const etag = `W/"drafts-${catalogSig}-r${result.store.revision ?? 0}-${queryHash}"`;
        await replyJson(
          200,
          includeStoreDrafts
            ? result
            : {
                store: {
                  schema: result.store.schema,
                  packId: result.store.packId,
                  updatedAt: result.store.updatedAt,
                  revision: result.store.revision ?? 0,
                },
                cards: result.cards,
                total: result.total,
                filteredTotal: result.filteredTotal,
                ...(result.offset !== undefined
                  ? { offset: result.offset }
                  : {}),
                ...(result.limit !== undefined ? { limit: result.limit } : {}),
              },
          { "Cache-Control": "private, no-cache" },
          { etag },
        );
        return;
      }

      if (
        method === "POST" &&
        sub.length === 2 &&
        sub[0] === "drafts" &&
        sub[1] === "batch-verify"
      ) {
        const body = await readJsonBody(req);
        if (
          body.acknowledgeSourceChange !== undefined &&
          typeof body.acknowledgeSourceChange !== "boolean"
        ) {
          throw new StudioError(
            422,
            "VALIDATION_ERROR",
            "acknowledgeSourceChange must be a boolean",
          );
        }
        sendJson(
          res,
          200,
          await batchVerifyDrafts(pack, {
            cardIds: validateCardIdArray(body.cardIds),
            acknowledgeSourceChange: body.acknowledgeSourceChange === true,
          }),
        );
        return;
      }
      // PUT /api/packs/:packId/drafts/:cardId
      if (method === "PUT" && sub.length === 2 && sub[0] === "drafts") {
        const cardId = sub[1]!;
        assertNoFetchRunning(pack.packDir);
        const body = await readJsonBody(req);
        const draft = await upsertCardDraft(
          pack,
          cardId,
          body as UpsertDraftInput,
        );
        sendJson(res, 200, draft);
        return;
      }

      // POST /api/packs/:packId/authoring/compile
      if (
        method === "POST" &&
        sub.length === 2 &&
        sub[0] === "authoring" &&
        sub[1] === "compile"
      ) {
        const body = await readJsonBody(req);
        const result = await compilePackCards(pack, registry, body);
        sendJson(res, 200, result);
        return;
      }

      // POST /api/packs/:packId/authoring/emit
      if (
        method === "POST" &&
        sub.length === 2 &&
        sub[0] === "authoring" &&
        sub[1] === "emit"
      ) {
        const body = await readJsonBody(req);
        const cardIds =
          body.cardIds !== undefined
            ? validateCardIdArray(body.cardIds)
            : undefined;
        if (
          body.includeDrafts !== undefined &&
          typeof body.includeDrafts !== "boolean"
        ) {
          throw new StudioError(
            422,
            "VALIDATION_ERROR",
            "includeDrafts must be a boolean",
          );
        }
        if (body.force !== undefined && typeof body.force !== "boolean") {
          throw new StudioError(
            422,
            "VALIDATION_ERROR",
            "force must be a boolean",
          );
        }
        const result = await emitPackCode(pack, {
          ...(cardIds !== undefined ? { cardIds } : {}),
          includeDrafts: body.includeDrafts === true,
          force: body.force === true,
        });
        sendJson(res, 200, result);
        return;
      }

      // POST /api/packs/:packId/authoring/llm-generate
      if (
        method === "POST" &&
        sub.length === 2 &&
        sub[0] === "authoring" &&
        sub[1] === "llm-generate"
      ) {
        const body = await readJsonBody(req);
        const cardIds =
          body.cardIds !== undefined ? validateCardIdArray(body.cardIds) : [];
        if (cardIds.length < 1 || cardIds.length > 50) {
          throw new StudioError(
            422,
            "VALIDATION_ERROR",
            "cardIds must contain between 1 and 50 card IDs",
          );
        }
        if (body.dryRun !== undefined && typeof body.dryRun !== "boolean") {
          throw new StudioError(
            422,
            "VALIDATION_ERROR",
            "dryRun must be a boolean",
          );
        }
        if (
          body.instructions !== undefined &&
          typeof body.instructions !== "string"
        ) {
          throw new StudioError(
            422,
            "VALIDATION_ERROR",
            "instructions must be a string",
          );
        }
        if (
          typeof body.instructions === "string" &&
          body.instructions.length > 4_000
        ) {
          throw new StudioError(
            422,
            "VALIDATION_ERROR",
            "instructions must not exceed 4000 characters",
          );
        }
        const ac = new AbortController();
        const onClose = () => {
          if (!res.writableFinished) ac.abort();
        };
        res.once("close", onClose);
        try {
          const llmInput: {
            cardIds: string[];
            dryRun?: boolean;
            instructions?: string;
            signal: AbortSignal;
          } = { cardIds, signal: ac.signal };
          if (typeof body.dryRun === "boolean") llmInput.dryRun = body.dryRun;
          if (typeof body.instructions === "string") {
            llmInput.instructions = body.instructions;
          }
          const result = await generatePackCardsWithLlm(
            registry,
            pack,
            llmInput,
          );
          sendJson(res, 200, result);
        } finally {
          res.off("close", onClose);
        }
        return;
      }

      // GET /api/packs/:packId/authoring/agent-batches
      if (
        method === "GET" &&
        sub.length === 2 &&
        sub[0] === "authoring" &&
        sub[1] === "agent-batches"
      ) {
        sendJson(res, 200, { batches: listAgentBatches(pack) });
        return;
      }

      // POST /api/packs/:packId/authoring/agent-batch/export
      if (
        method === "POST" &&
        sub.length === 3 &&
        sub[0] === "authoring" &&
        sub[1] === "agent-batch" &&
        sub[2] === "export"
      ) {
        const body = await readJsonBody(req);
        const exportInput: {
          cardIds?: string[];
          setId?: string;
          statusFilter?: ReviewStatus;
          instructions?: string;
        } = {};
        if (body.cardIds !== undefined) {
          exportInput.cardIds = validateCardIdArray(body.cardIds);
        }
        if (body.setId !== undefined) {
          if (typeof body.setId !== "string") {
            throw new StudioError(
              422,
              "VALIDATION_ERROR",
              "setId must be a string",
            );
          }
          if (body.setId.trim() !== "") {
            exportInput.setId = body.setId.trim();
          }
        }
        if (body.statusFilter !== undefined) {
          if (
            typeof body.statusFilter !== "string" ||
            !VALID_REVIEW_STATUSES.has(body.statusFilter as ReviewStatus)
          ) {
            throw new StudioError(
              422,
              "VALIDATION_ERROR",
              "statusFilter must be one of: unparsed, draft, needs_review, verified, blocked",
            );
          }
          exportInput.statusFilter = body.statusFilter as ReviewStatus;
        }
        if (body.instructions !== undefined) {
          if (typeof body.instructions !== "string") {
            throw new StudioError(
              422,
              "VALIDATION_ERROR",
              "instructions must be a string",
            );
          }
          exportInput.instructions = body.instructions;
        }
        const result = exportAgentBatch(pack, exportInput);
        sendJson(res, 201, result);
        return;
      }

      // POST /api/packs/:packId/authoring/agent-batch/import
      if (
        method === "POST" &&
        sub.length === 3 &&
        sub[0] === "authoring" &&
        sub[1] === "agent-batch" &&
        sub[2] === "import"
      ) {
        const body = await readJsonBody(req);
        const importInput: {
          batchId?: string;
          items?: AgentBatchImportEntry[];
        } = {};
        if (body.batchId !== undefined) {
          if (typeof body.batchId !== "string") {
            throw new StudioError(
              422,
              "VALIDATION_ERROR",
              "batchId must be a string",
            );
          }
          if (body.batchId.trim() !== "") {
            importInput.batchId = body.batchId.trim();
          }
        }
        if (body.items !== undefined) {
          if (!Array.isArray(body.items)) {
            throw new StudioError(
              422,
              "VALIDATION_ERROR",
              "items must be an array",
            );
          }
          if (body.items.length > MAX_AGENT_BATCH_IMPORT_ITEMS) {
            throw new StudioError(
              422,
              "VALIDATION_ERROR",
              `items must not exceed ${MAX_AGENT_BATCH_IMPORT_ITEMS} entries`,
            );
          }
          importInput.items = body.items as AgentBatchImportEntry[];
        }
        const result = await importAgentBatch(pack, importInput);
        sendJson(res, 200, result);
        return;
      }

      // POST /api/packs/:packId/authoring/test-card
      if (
        method === "POST" &&
        sub.length === 2 &&
        sub[0] === "authoring" &&
        sub[1] === "test-card"
      ) {
        const body = await readJsonBody(req);
        const cardId = typeof body.cardId === "string" ? body.cardId : "";
        const result = await runTargetedCardTest(pack, registry, cardId, {
          ...(requestAbortSignal ? { signal: requestAbortSignal } : {}),
        });
        sendJson(res, 200, result);
        return;
      }

      if (method === "POST" && sub.length === 1 && sub[0] === "trust") {
        const body = await readJsonBody(req);
        if (body.trusted !== undefined && typeof body.trusted !== "boolean")
          throw new StudioError(
            422,
            "INVALID_TRUST",
            "trusted must be boolean",
          );
        sendJson(res, 200, {
          packId: pack.packId,
          trust: await registry.setPackTrust(pack, body.trusted ?? true),
        });
        return;
      }
      if (
        (method === "GET" || method === "POST") &&
        sub.length === 1 &&
        sub[0] === "audit"
      ) {
        const report = await runPackAudit(pack, {
          registry,
          executeCustomCommand: method === "POST",
          ...(requestAbortSignal ? { signal: requestAbortSignal } : {}),
        });
        await replyJson(200, report);
        return;
      }
    }

    // --- Module 4: Live Nakama Ops ---
    if (method === "GET" && pathname === "/api/nakama/status") {
      const report = await getNakamaStatus(registry);
      await replyJson(200, report);
      return;
    }

    if (
      (method === "GET" || method === "HEAD") &&
      pathname === "/api/nakama/metrics"
    ) {
      const body = await getNakamaMetrics(registry);
      res.writeHead(200, {
        "Content-Type": "text/plain; version=0.0.4; charset=utf-8",
        "Cache-Control": "no-store",
        "Content-Length": String(Buffer.byteLength(body, "utf8")),
      });
      res.end(method === "HEAD" ? undefined : body);
      return;
    }

    if (method === "POST" && pathname === "/api/nakama/ops/prune-rooms") {
      const body = await readJsonBody(req);
      const result = await pruneNakamaRooms(
        registry,
        body as NakamaPruneRoomsOptions,
        requestAbortSignal,
      );
      await replyJson(200, result);
      return;
    }

    if (method === "POST" && pathname === "/api/nakama/ops/prune-replays") {
      const body = await readJsonBody(req);
      const result = await pruneNakamaReplays(
        registry,
        body as NakamaPruneReplaysOptions,
        requestAbortSignal,
      );
      await replyJson(200, result);
      return;
    }

    if (
      method === "GET" &&
      segments.length === 4 &&
      segments[0] === "api" &&
      segments[1] === "nakama" &&
      segments[2] === "packs"
    ) {
      const packId = decodeSegment(segments[3]!);
      const clientPack = await getNakamaPack(registry, packId);
      await replyJson(200, clientPack);
      return;
    }

    if (method === "POST" && pathname === "/api/nakama/rooms/create") {
      const body = await readJsonBody(req);
      const room = await createNakamaRoom(
        registry,
        body as Parameters<typeof createNakamaRoom>[1],
      );
      await replyJson(201, room);
      return;
    }

    if (
      method === "GET" &&
      segments.length === 4 &&
      segments[0] === "api" &&
      segments[1] === "nakama" &&
      segments[2] === "rooms"
    ) {
      const code = decodeSegment(segments[3]!);
      const room = await getNakamaRoomStatus(registry, code);
      await replyJson(200, room);
      return;
    }

    if (
      method === "POST" &&
      segments.length === 5 &&
      segments[0] === "api" &&
      segments[1] === "nakama" &&
      segments[2] === "series" &&
      segments[4] === "recover"
    ) {
      await readJsonBody(req);
      const code = decodeSegment(segments[3]!);
      const series = await recoverNakamaSeries(registry, code);
      await replyJson(200, series);
      return;
    }

    if (
      method === "GET" &&
      segments.length === 4 &&
      segments[0] === "api" &&
      segments[1] === "nakama" &&
      segments[2] === "series"
    ) {
      const code = decodeSegment(segments[3]!);
      const series = await getNakamaSeriesStatus(registry, code);
      await replyJson(200, series);
      return;
    }

    if (method === "GET" && pathname === "/api/nakama/replays") {
      const packId = url.searchParams.get("packId") ?? undefined;
      const formatId = url.searchParams.get("formatId") ?? undefined;
      const outcomeRaw = url.searchParams.get("outcome");
      const outcome =
        outcomeRaw !== null && outcomeRaw.trim() !== ""
          ? (outcomeRaw.trim() as NakamaReplayOutcome)
          : undefined;
      const sinceMs = parseOptionalStrictQueryInt(
        url.searchParams.get("sinceMs"),
        "sinceMs",
        "INVALID_SINCE_MS",
        0,
      );
      const untilMs = parseOptionalStrictQueryInt(
        url.searchParams.get("untilMs"),
        "untilMs",
        "INVALID_UNTIL_MS",
        0,
      );
      const list = await listNakamaReplays(registry, {
        ...(packId !== undefined ? { packId } : {}),
        ...(formatId !== undefined ? { formatId } : {}),
        ...(outcome !== undefined ? { outcome } : {}),
        ...(sinceMs !== undefined ? { sinceMs } : {}),
        ...(untilMs !== undefined ? { untilMs } : {}),
      });
      await replyJson(200, list);
      return;
    }

    if (method === "POST" && pathname === "/api/nakama/replays/batch-delete") {
      const body = await readJsonBody(req);
      const result = await deleteNakamaReplaysBatch(registry, body.replayIds);
      await replyJson(200, result);
      return;
    }

    if (
      method === "GET" &&
      segments.length === 5 &&
      segments[0] === "api" &&
      segments[1] === "nakama" &&
      segments[2] === "replays" &&
      segments[4] === "frames"
    ) {
      const q = url.searchParams;
      const vk = q.get("viewerKind")?.trim();
      const opts: Record<string, unknown> = vk ? { viewerKind: vk } : {};
      for (const [k, c, m, x] of [
        ["viewerSeat", "INVALID_VIEWER_SEAT", 0],
        ["startStep", "INVALID_START_STEP", 0],
        ["maxFrames", "INVALID_LIMIT", 1, 200],
        ["maxResponseBytes", "INVALID_MAX_RESPONSE_BYTES", 1024, 2_097_152],
      ] as const) {
        const v = parseOptionalStrictQueryInt(q.get(k), k, c, m, x);
        if (v !== undefined) opts[k] = v;
      }
      for (const [k, c, st] of [
        ["includeLegalActions", "VALIDATION_ERROR", 422],
        ["compactTopology", "VALIDATION_ERROR", 422],
        ["deltaEncode", "INVALID_DELTA_ENCODE", 400],
      ] as const) {
        const v = parseOptionalStrictQueryBool(q.get(k), k, c, st);
        if (v !== undefined) opts[k] = v;
      }
      await replyJson(
        200,
        await getNakamaReplayFrames(
          registry,
          decodeSegment(segments[3]!),
          opts as NakamaReplayFramesOptions,
          requestAbortSignal,
        ),
      );
      return;
    }

    if (
      (method === "GET" || method === "DELETE") &&
      segments.length === 4 &&
      segments[0] === "api" &&
      segments[1] === "nakama" &&
      segments[2] === "replays"
    ) {
      const replayId = decodeSegment(segments[3]!);
      if (method === "DELETE") {
        const deleted = await deleteNakamaReplay(registry, replayId);
        await replyJson(200, deleted);
      } else {
        const replay = await getNakamaReplay(registry, replayId);
        await replyJson(200, replay);
      }
      return;
    }

    throw new StudioError(
      404,
      "NOT_FOUND",
      `API route not found: ${method} ${pathname}`,
    );
  };

  const server = http.createServer((req, res) => {
    const startedAtMs = Date.now();
    const requestId = normalizeRequestId(req.headers["x-request-id"]);
    res.setHeader("X-Request-Id", requestId);
    let loggedPathname = "/";
    let loggedErrorCode: string | undefined;
    let loggedResponseBytes = 0;
    if (auditLogger) {
      for (const m of ["write", "end"] as const) {
        const orig = res[m].bind(res) as (...args: unknown[]) => unknown;
        res[m] = ((chunk?: unknown, ...rest: unknown[]) => {
          if (typeof chunk === "string" || ArrayBuffer.isView(chunk)) {
            loggedResponseBytes += Buffer.byteLength(
              chunk as string | NodeJS.ArrayBufferView,
              typeof rest[0] === "string"
                ? (rest[0] as BufferEncoding)
                : "utf8",
            );
          }
          return orig(chunk, ...rest);
        }) as never;
      }

      let emitted = false;
      const emitLog = () => {
        if (emitted) return;
        emitted = true;
        try {
          auditLogger({
            timestamp: new Date().toISOString(),
            requestId,
            method: (req.method ?? "GET").toUpperCase(),
            path: sanitizeErrorText(loggedPathname),
            statusCode: res.statusCode,
            durationMs: Math.max(0, Date.now() - startedAtMs),
            responseBytes: loggedResponseBytes,
            ...(loggedErrorCode ? { errorCode: loggedErrorCode } : {}),
          });
        } catch {
          // Structured logging must never crash request completion
        }
      };
      res.once("finish", emitLog);
      res.once("close", emitLog);
    }

    void (async () => {
      try {
        assertLocalhostHost(req, boundPort, allowedHosts);
        const rawUrl = req.url ?? "/";
        const qIdx = rawUrl.indexOf("?");
        const rawPath = qIdx >= 0 ? rawUrl.slice(0, qIdx) : rawUrl;
        loggedPathname = rawPath;
        const lowerPath = rawPath.toLowerCase();

        // Guard against encoded or literal path traversal and NUL bytes across API & static paths
        if (lowerPath.includes("%00") || rawPath.includes("\0")) {
          throw new StudioError(
            400,
            "PATH_TRAVERSAL",
            "Null bytes are not allowed in request paths",
          );
        }
        if (
          lowerPath.startsWith("/api/") &&
          (lowerPath.includes("%2e%2e") ||
            lowerPath.includes("%2e.") ||
            lowerPath.includes(".%2e") ||
            lowerPath.includes(".."))
        ) {
          throw new StudioError(
            400,
            "PATH_TRAVERSAL",
            "Path traversal sequences are not allowed",
          );
        }

        let url: URL;
        try {
          url = new URL(rawUrl, "http://127.0.0.1");
        } catch {
          throw new StudioError(400, "INVALID_URL", "Malformed request URL");
        }
        loggedPathname = url.pathname;
        if (url.pathname.startsWith("/api/")) {
          const reqAc = new AbortController();
          const onClose = () => {
            if (!res.writableFinished) reqAc.abort();
          };
          res.once("close", onClose);
          try {
            await handleApiRequest(req, res, url, reqAc.signal);
          } finally {
            res.off("close", onClose);
          }
          return;
        }

        if ((req.method ?? "GET").toUpperCase() === "GET") {
          const served = serveStaticFile(req, res, webDistDir, url.pathname);
          if (served) return;
        }

        res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
        res.end(
          "Multi-TCG Pack Studio UI has not been built yet. Run `npm run build --workspace=@tcg/admin-portal` or open Vite dev server.",
        );
      } catch (err) {
        loggedErrorCode =
          err instanceof StudioError ? err.code : "INTERNAL_ERROR";
        if (!res.headersSent) {
          sendError(res, err);
        } else {
          res.end();
        }
      }
    })();
  });

  return {
    server,
    registry,
    jobManager,
    start(port?: number, host?: string) {
      const targetPort =
        port !== undefined
          ? port
          : Number.parseInt(process.env.STUDIO_PORT || "4173", 10);
      const targetHost =
        host !== undefined
          ? host
          : process.env.STUDIO_BIND_HOST?.trim() || "127.0.0.1";
      const listenHost =
        targetHost.startsWith("[") && targetHost.endsWith("]")
          ? targetHost.slice(1, -1)
          : targetHost;
      return new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(targetPort, listenHost, () => {
          server.off("error", reject);
          const addr = server.address() as AddressInfo;
          boundPort = addr.port;
          const displayHost = net.isIPv6(listenHost)
            ? `[${listenHost}]`
            : listenHost;
          const url = `http://${displayHost}:${addr.port}`;
          resolve({ host: listenHost, port: addr.port, url });
        });
      });
    },
    close() {
      return new Promise((resolve, reject) => {
        boundPort = null;
        for (const closeStream of Array.from(streamCleanups.values())) {
          closeStream("shutdown");
        }
        streamCleanups.clear();
        streams.clear();
        jobManager.shutdown();
        if (!server.listening) {
          resolve();
          return;
        }
        const forceTimer = setTimeout(() => {
          server.closeAllConnections?.();
        }, 2000);
        forceTimer.unref();
        server.close((err) => {
          clearTimeout(forceTimer);
          if (err) reject(err);
          else resolve();
        });
        server.closeIdleConnections?.();
      });
    },
  };
}

const isDirectEntry =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) ===
    path.resolve(fileURLToPath(import.meta.url));

if (isDirectEntry) {
  const auditLogger = createStudioAuditLoggerFromEnv();
  const app = createStudioApp(
    auditLogger ? { logger: auditLogger } : undefined,
  );
  let shuttingDown = false;
  const shutdown = (signal: NodeJS.Signals) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`Received ${signal}, shutting down Pack Studio...`);
    void app
      .close()
      .then(() => process.exit(0))
      .catch(() => process.exit(1));
  };
  process.once("SIGTERM", () => shutdown("SIGTERM"));
  process.once("SIGINT", () => shutdown("SIGINT"));

  app
    .start()
    .then(({ url }) => {
      console.log(`Multi-TCG Pack Studio running at ${url}`);
    })
    .catch((err) => {
      console.error("Failed to start Pack Studio:", err);
      process.exit(1);
    });
}
