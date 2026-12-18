import type { CardMetadata, DeckSubmission } from "@tcg/platform-kernel";
import type { ReplayTimelineChunk } from "@tcg/platform-kernel/replay";
import type {
  AgentBatchExportResult,
  AgentBatchImportEntry,
  AgentBatchImportResult,
  AgentBatchSummary,
  ApiErrorBody,
  AuthoringCardDraft,
  AuthoringStore,
  CardRecordWithSource,
  CardTestResult,
  CompileResult,
  DoctorReport,
  DraftCardView,
  EmitPackCodeResult,
  InboxScanResult,
  JobRecord,
  JobSseChunkData,
  JobSseDoneData,
  JobSseShutdownData,
  JobSseSnapshotData,
  LlmGenerateResult,
  NakamaBatchDeleteResult,
  NakamaPruneReplaysOptions,
  NakamaPruneReplaysResult,
  NakamaPruneRoomsOptions,
  NakamaPruneRoomsResult,
  NakamaReplayFramesOptions,
  NakamaReplayListFilters,
  NakamaStatusReport,
  PackAuditReport,
  PackDetail,
  PackSummary,
  PackTrustInfo,
  PublicStudioSettings,
  ReviewStatus,
  StudioJobSseEvent,
} from "../../server/studio-types.js";

export type ApiErrorDetail = NonNullable<
  ApiErrorBody["error"]["details"]
>[number];

export class StudioApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details: ApiErrorDetail[] | undefined;
  readonly retryable: boolean;

  constructor(options: {
    status: number;
    code: string;
    message: string;
    details?: ApiErrorDetail[] | undefined;
    retryable?: boolean;
  }) {
    super(options.message);
    this.name = "StudioApiError";
    this.status = options.status;
    this.code = options.code;
    this.details = options.details;
    this.retryable =
      options.retryable ??
      ((options.status === 408 ||
        options.status === 429 ||
        options.status >= 502 ||
        options.code === "NETWORK_ERROR" ||
        options.code === "REQUEST_TIMEOUT") &&
        options.code !== "SSE_CLIENT_LIMIT");
  }
}

export function getApiErrorInfo(err: unknown): {
  status: number;
  code: string;
  message: string;
  details: ApiErrorDetail[] | undefined;
  retryable: boolean;
} {
  if (err instanceof StudioApiError) {
    return {
      status: err.status,
      code: err.code,
      message: err.message,
      details: err.details,
      retryable: err.retryable,
    };
  }
  return {
    status: 0,
    code: "CLIENT_ERROR",
    message: err instanceof Error ? err.message : String(err),
    details: undefined,
    retryable: false,
  };
}

export function isSafeHttpUrl(raw: string) {
  try {
    const url = new URL(raw);
    return (
      (url.protocol === "http:" || url.protocol === "https:") &&
      Boolean(url.hostname)
    );
  } catch {
    return false;
  }
}
export function isAbortError(err: unknown) {
  return (
    (err instanceof DOMException || err instanceof Error) &&
    err.name === "AbortError"
  );
}

export function apiUrl(path: string, baseUrl?: string): string {
  if (/^https?:\/\//i.test(path)) return path;
  const rawBase =
    baseUrl ??
    (import.meta as unknown as { env?: { BASE_URL?: string } }).env?.BASE_URL ??
    "/";
  const base = rawBase.trim();
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  if (!base || base === "/") return normalizedPath;
  if (base === "./" || base === ".") return `.${normalizedPath}`;
  return `${base.replace(/\/+$/, "")}${normalizedPath}`;
}

const LOG_TRUNCATED_MARKER = "\n[output truncated]\n";

export class LogRingBuffer {
  private chunks: string[] = [];
  private head = 0;
  private totalChars = 0;
  private lineCount = 0;
  private truncated = false;
  private cachedRender: string | null = null;
  readonly maxChars: number;
  readonly maxLines: number;

  constructor(maxChars = 250_000, maxLines = 2_000) {
    this.maxChars = maxChars;
    this.maxLines = maxLines;
  }

  private countLines(text: string): number {
    let count = 0;
    for (let i = 0; i < text.length; i++) {
      if (text.charCodeAt(i) === 10) count++;
    }
    return count;
  }

  reset(initialText = ""): void {
    this.chunks = [];
    this.head = 0;
    this.totalChars = 0;
    this.lineCount = 0;
    this.truncated = false;
    this.cachedRender = null;
    if (initialText) this.push(initialText);
  }

  push(chunk: string): void {
    if (!chunk) return;
    this.chunks.push(chunk);
    this.totalChars += chunk.length;
    this.lineCount += this.countLines(chunk);
    this.cachedRender = null;
    this.trim();
  }

  private trim(): void {
    if (this.totalChars <= this.maxChars && this.lineCount <= this.maxLines) {
      return;
    }
    this.truncated = true;
    const budget = Math.max(0, this.maxChars - LOG_TRUNCATED_MARKER.length);
    // Drop whole leading chunks only when the remaining tail still fills the budget/line limit.
    while (this.head < this.chunks.length - 1) {
      const dropped = this.chunks[this.head];
      if (dropped === undefined) break;
      const droppedLines = this.countLines(dropped);
      const remChars = this.totalChars - dropped.length;
      const remLines = this.lineCount - droppedLines;
      if (remChars < budget && remLines < this.maxLines) {
        break;
      }
      this.head++;
      this.totalChars = remChars;
      this.lineCount = remLines;
    }
    const headChunk = this.chunks[this.head];
    if (
      headChunk !== undefined &&
      (this.totalChars > budget || this.lineCount > this.maxLines)
    ) {
      let trimmed = headChunk;
      let curChars = this.totalChars;
      let curLines = this.lineCount;
      if (curChars > budget) {
        const prevLen = trimmed.length;
        const prevLines = this.countLines(trimmed);
        const excessChars = curChars - budget;
        trimmed =
          excessChars >= trimmed.length ? "" : trimmed.slice(excessChars);
        curChars -= prevLen - trimmed.length;
        curLines -= prevLines - this.countLines(trimmed);
      }
      if (curLines > this.maxLines && trimmed.length > 0) {
        const prevLen = trimmed.length;
        const prevLines = this.countLines(trimmed);
        let linesToDrop = curLines - this.maxLines;
        let pos = 0;
        while (linesToDrop > 0) {
          const nl = trimmed.indexOf("\n", pos);
          if (nl === -1) {
            pos = trimmed.length;
            break;
          }
          pos = nl + 1;
          linesToDrop--;
        }
        trimmed = trimmed.slice(pos);
        curChars -= prevLen - trimmed.length;
        curLines -= prevLines - this.countLines(trimmed);
      }
      this.chunks[this.head] = trimmed;
      this.totalChars = Math.max(0, curChars);
      this.lineCount = Math.max(0, curLines);
      if (trimmed.length === 0 && this.head < this.chunks.length - 1) {
        this.head++;
      }
    }
    if (this.head > 64) {
      this.chunks = this.chunks.slice(this.head);
      this.head = 0;
    }
  }

  render(): string {
    if (this.cachedRender !== null) return this.cachedRender;
    if (this.head >= this.chunks.length) {
      this.cachedRender = this.truncated ? LOG_TRUNCATED_MARKER : "";
      return this.cachedRender;
    }
    const body =
      this.head === 0
        ? this.chunks.join("")
        : this.chunks.slice(this.head).join("");
    this.cachedRender = this.truncated ? LOG_TRUNCATED_MARKER + body : body;
    return this.cachedRender;
  }

  isTruncated(): boolean {
    return this.truncated;
  }
}

export function appendBoundedLog(
  prev: string,
  chunk: string,
  maxChars = 250_000,
) {
  const output = prev + chunk;
  if (output.length <= maxChars) return output;
  if (maxChars <= LOG_TRUNCATED_MARKER.length) {
    return LOG_TRUNCATED_MARKER.slice(0, Math.max(0, maxChars));
  }
  return (
    LOG_TRUNCATED_MARKER + output.slice(LOG_TRUNCATED_MARKER.length - maxChars)
  );
}
const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;
const LONG_REQUEST_TIMEOUT_MS = 90_000;

async function fetchResponseText(
  url: string,
  init?: RequestInit,
  timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
): Promise<{ res: Response; text: string }> {
  const method = (init?.method ?? "GET").toUpperCase();
  const isMutating =
    method === "POST" ||
    method === "PUT" ||
    method === "PATCH" ||
    method === "DELETE";
  const callerSignal = init?.signal ?? undefined;
  const controller = new AbortController();
  let timedOut = false;
  let timer: ReturnType<typeof globalThis.setTimeout> | null = null;
  const onCallerAbort = () => controller.abort(callerSignal?.reason);
  if (callerSignal) {
    if (callerSignal.aborted) {
      controller.abort(callerSignal.reason);
    } else {
      callerSignal.addEventListener("abort", onCallerAbort, { once: true });
    }
  }
  if (timeoutMs > 0 && Number.isFinite(timeoutMs)) {
    timer = globalThis.setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
  }
  let res: Response;
  try {
    res = await fetch(apiUrl(url), {
      ...init,
      signal: controller.signal,
      headers: {
        ...(isMutating ? { "Content-Type": "application/json" } : {}),
        ...(init?.headers ?? {}),
      },
      ...(isMutating && init?.body === undefined ? { body: "{}" } : {}),
    });
  } catch (err) {
    if (timedOut && !callerSignal?.aborted) {
      throw new StudioApiError({
        status: 408,
        code: "REQUEST_TIMEOUT",
        message: "Studio server request timed out",
        retryable: true,
      });
    }
    if (isAbortError(err)) throw err;
    throw new StudioApiError({
      status: 0,
      code: "NETWORK_ERROR",
      message:
        err instanceof Error
          ? err.message
          : "Network request failed while reaching studio server",
      retryable: true,
    });
  } finally {
    if (timer !== null) globalThis.clearTimeout(timer);
    callerSignal?.removeEventListener("abort", onCallerAbort);
  }
  const text = await res.text();
  return { res, text };
}

function throwApiErrorFromText(res: Response, text: string): never {
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new StudioApiError({
      status: res.status,
      code: res.ok ? "INVALID_RESPONSE" : "HTTP_ERROR",
      message: res.ok
        ? "Received invalid JSON response from studio server"
        : `Request failed with HTTP ${res.status}`,
      retryable: res.status === 408 || res.status === 429 || res.status >= 502,
    });
  }
  const errBody = parsed as Partial<ApiErrorBody>;
  const msg =
    errBody?.error?.message || `Request failed with HTTP ${res.status}`;
  const code = errBody?.error?.code || "HTTP_ERROR";
  throw new StudioApiError({
    status: res.status,
    code,
    message: msg,
    details: errBody?.error?.details,
  });
}

async function requestJson<T>(
  url: string,
  init?: RequestInit,
  timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
): Promise<T> {
  const { res, text } = await fetchResponseText(url, init, timeoutMs);
  if (!res.ok) {
    throwApiErrorFromText(res, text);
  }
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new StudioApiError({
      status: res.status,
      code: "INVALID_RESPONSE",
      message: "Received invalid JSON response from studio server",
      retryable: res.status === 408 || res.status === 429 || res.status >= 502,
    });
  }
}

export type DraftsQueryParams = {
  offset?: number;
  limit?: number;
  q?: string;
  setId?: string;
  cardType?: string;
  color?: string;
  status?: ReviewStatus;
  flag?: "stale" | "proposals" | "locked";
};

export type DraftsResponse = {
  store: Omit<AuthoringStore, "drafts"> & {
    drafts?: AuthoringStore["drafts"];
  };
  cards: DraftCardView[];
  total?: number;
  filteredTotal?: number;
  offset?: number;
  limit?: number;
};

export type CardUpdateResponse = CardRecordWithSource & {
  cardView?: DraftCardView;
  revision?: number;
};

export type DraftSaveResponse = AuthoringCardDraft & {
  draft?: AuthoringCardDraft;
  cardView?: DraftCardView;
  revision?: number;
  currentDigest?: string;
  staleDigest?: boolean;
};

export type OpenApiOperationDoc = {
  tags?: string[];
  summary?: string;
  operationId?: string;
  parameters?: Array<{
    name?: string;
    in?: string;
    required?: boolean;
    schema?: unknown;
  }>;
  requestBody?: unknown;
  responses?: Record<string, unknown>;
};

export type OpenApiSpecDoc = {
  openapi: string;
  info?: { title?: string; version?: string; description?: string };
  paths?: Record<string, Record<string, OpenApiOperationDoc>>;
  components?: { schemas?: Record<string, unknown> };
};

export const SAFE_READ_ONLY_GET_PATHS: ReadonlySet<string> = new Set([
  "/api/health",
  "/api/doctor",
  "/api/packs",
  "/api/nakama/status",
  "/api/nakama/metrics",
]);

export type ReadOnlyGetPreviewResult = {
  status: number;
  contentType: string;
  format: "json" | "text";
  data: unknown;
  rawText: string;
};

export const studioApi = {
  getOpenApiSpec(signal?: AbortSignal): Promise<OpenApiSpecDoc> {
    return requestJson<OpenApiSpecDoc>(
      "/api/openapi.json",
      signal ? { signal } : undefined,
    );
  },
  async readOnlyGetPreview(
    endpointPath: string,
    signal?: AbortSignal,
  ): Promise<ReadOnlyGetPreviewResult> {
    if (!SAFE_READ_ONLY_GET_PATHS.has(endpointPath)) {
      throw new StudioApiError({
        status: 400,
        code: "CLIENT_ERROR",
        message:
          "Direct test execution is restricted to safe parameterless GET endpoints.",
        retryable: false,
      });
    }
    const { res, text } = await fetchResponseText(
      endpointPath,
      signal ? { method: "GET", signal } : { method: "GET" },
    );
    if (!res.ok) {
      throwApiErrorFromText(res, text);
    }
    const rawCt = res.headers.get("content-type") ?? "";
    const contentType = rawCt.trim() || "text/plain";
    const isJson = /\bjson\b/i.test(contentType);
    if (isJson || !rawCt) {
      try {
        const parsed: unknown = JSON.parse(text);
        return {
          status: res.status,
          contentType: rawCt ? contentType : "application/json",
          format: "json",
          data: parsed,
          rawText: text,
        };
      } catch {
        if (isJson) {
          throw new StudioApiError({
            status: res.status,
            code: "INVALID_RESPONSE",
            message: "Received invalid JSON response from studio server",
            retryable: false,
          });
        }
      }
    }
    return {
      status: res.status,
      contentType,
      format: "text",
      data: text,
      rawText: text,
    };
  },
  // Settings & Packs Mounting
  getSettings(signal?: AbortSignal): Promise<PublicStudioSettings> {
    return requestJson("/api/settings", signal ? { signal } : undefined);
  },
  updateSettings(
    patch: Record<string, unknown>,
  ): Promise<PublicStudioSettings> {
    return requestJson("/api/settings", {
      method: "PUT",
      body: JSON.stringify(patch),
    });
  },
  listPacks(signal?: AbortSignal): Promise<{ packs: PackSummary[] }> {
    return requestJson("/api/packs", signal ? { signal } : undefined);
  },
  mountPack(packPath: string): Promise<PackDetail> {
    return requestJson("/api/packs/mount", {
      method: "POST",
      body: JSON.stringify({ path: packPath }),
    });
  },
  unmountPack(
    packPath: string,
  ): Promise<{ removed: boolean; packs: PackSummary[] }> {
    return requestJson("/api/packs/unmount", {
      method: "POST",
      body: JSON.stringify({ path: packPath }),
    });
  },

  // Module 1: Upgrade Doctor & Jobs
  getDoctor(signal?: AbortSignal): Promise<DoctorReport> {
    return requestJson("/api/doctor", signal ? { signal } : undefined);
  },
  runDoctorTask(task: string, packId?: string): Promise<JobRecord> {
    return requestJson("/api/doctor/run", {
      method: "POST",
      body: JSON.stringify(packId ? { task, packId } : { task }),
    });
  },
  listJobs(signal?: AbortSignal): Promise<{ jobs: JobRecord[] }> {
    return requestJson("/api/jobs", signal ? { signal } : undefined);
  },
  getJob(jobId: string, signal?: AbortSignal): Promise<JobRecord> {
    return requestJson(
      `/api/jobs/${encodeURIComponent(jobId)}`,
      signal ? { signal } : undefined,
    );
  },

  // Module 2: Packs, Manifest, Deck Validator & Cards
  getPackDetail(packId: string, signal?: AbortSignal): Promise<PackDetail> {
    return requestJson(
      `/api/packs/${encodeURIComponent(packId)}`,
      signal ? { signal } : undefined,
    );
  },
  updateManifest(
    packId: string,
    patch: Record<string, unknown>,
  ): Promise<PackDetail> {
    return requestJson(`/api/packs/${encodeURIComponent(packId)}/manifest`, {
      method: "PUT",
      body: JSON.stringify(patch),
    });
  },
  updateBoard(
    packId: string,
    board: Record<string, unknown>,
  ): Promise<PackDetail> {
    return requestJson(`/api/packs/${encodeURIComponent(packId)}/board`, {
      method: "PUT",
      body: JSON.stringify(board),
    });
  },
  validateDeck(
    packId: string,
    formatId: string,
    deck: DeckSubmission,
  ): Promise<{
    legal: boolean;
    errors: Array<{ code: string; message: string; path?: string }>;
  }> {
    return requestJson(
      `/api/packs/${encodeURIComponent(packId)}/validate-deck`,
      {
        method: "POST",
        body: JSON.stringify({ formatId, deck }),
      },
    );
  },
  updateCard(
    packId: string,
    cardId: string,
    patch: Partial<Omit<CardMetadata, "cardId">>,
  ): Promise<CardUpdateResponse> {
    return requestJson(
      `/api/packs/${encodeURIComponent(packId)}/cards/${encodeURIComponent(cardId)}`,
      {
        method: "PUT",
        body: JSON.stringify(patch),
      },
    );
  },

  // Module 3: Inbox, Hooks, Drafts, Dual-Entry Authoring, Audit
  scanInbox(packId: string, signal?: AbortSignal): Promise<InboxScanResult> {
    return requestJson(
      `/api/packs/${encodeURIComponent(packId)}/inbox`,
      signal ? { signal } : undefined,
    );
  },
  uploadInboxFile(
    packId: string,
    payload: { filename: string; contentText?: string; contentBase64?: string },
  ): Promise<{ scan: InboxScanResult }> {
    return requestJson(
      `/api/packs/${encodeURIComponent(packId)}/inbox/upload`,
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
      LONG_REQUEST_TIMEOUT_MS,
    );
  },
  runFetchHook(
    packId: string,
    payload: {
      sets?: string[];
      withArt?: boolean;
      checkUpdates?: boolean;
      fromFile?: string;
    },
  ): Promise<JobRecord> {
    return requestJson(`/api/packs/${encodeURIComponent(packId)}/hooks/fetch`, {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },
  runArtExtractHook(
    packId: string,
    payload: { fromFile?: string },
  ): Promise<JobRecord> {
    return requestJson(
      `/api/packs/${encodeURIComponent(packId)}/hooks/art-extract`,
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
    );
  },
  getDrafts(
    packId: string,
    paramsOrSignal?: DraftsQueryParams | AbortSignal,
    maybeSignal?: AbortSignal,
  ): Promise<DraftsResponse> {
    const isSignal =
      paramsOrSignal !== undefined &&
      typeof AbortSignal !== "undefined" &&
      paramsOrSignal instanceof AbortSignal;
    const params: DraftsQueryParams | undefined = isSignal
      ? undefined
      : (paramsOrSignal as DraftsQueryParams | undefined);
    const signal: AbortSignal | undefined = isSignal
      ? (paramsOrSignal as AbortSignal)
      : maybeSignal;
    const qs = new URLSearchParams();
    if (params) {
      if (params.offset !== undefined) qs.set("offset", String(params.offset));
      if (params.limit !== undefined) qs.set("limit", String(params.limit));
      if (params.q) qs.set("q", params.q);
      if (params.setId) qs.set("setId", params.setId);
      if (params.cardType) qs.set("cardType", params.cardType);
      if (params.color) qs.set("color", params.color);
      if (params.status) qs.set("status", params.status);
      if (params.flag) {
        qs.set(
          "flag",
          params.flag === "proposals" ? "pendingProposals" : params.flag,
        );
      }
    }
    const queryStr = qs.toString();
    return requestJson(
      `/api/packs/${encodeURIComponent(packId)}/drafts${queryStr ? `?${queryStr}` : ""}`,
      signal ? { signal } : undefined,
    );
  },
  saveDraft(
    packId: string,
    cardId: string,
    payload: Record<string, unknown>,
  ): Promise<DraftSaveResponse> {
    return requestJson(
      `/api/packs/${encodeURIComponent(packId)}/drafts/${encodeURIComponent(cardId)}`,
      {
        method: "PUT",
        body: JSON.stringify(payload),
      },
    );
  },
  compileCards(
    packId: string,
    payload: { cardIds?: string[]; setId?: string },
  ): Promise<CompileResult> {
    return requestJson(
      `/api/packs/${encodeURIComponent(packId)}/authoring/compile`,
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
      LONG_REQUEST_TIMEOUT_MS,
    );
  },
  emitPackCode(
    packId: string,
    payload: { cardIds?: string[]; includeDrafts?: boolean; force?: boolean },
  ): Promise<EmitPackCodeResult> {
    return requestJson(
      `/api/packs/${encodeURIComponent(packId)}/authoring/emit`,
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
      LONG_REQUEST_TIMEOUT_MS,
    );
  },
  llmGenerate(
    packId: string,
    payload: { cardIds: string[]; dryRun?: boolean; instructions?: string },
  ): Promise<LlmGenerateResult> {
    return requestJson(
      `/api/packs/${encodeURIComponent(packId)}/authoring/llm-generate`,
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
      LONG_REQUEST_TIMEOUT_MS,
    );
  },
  listAgentBatches(
    packId: string,
    signal?: AbortSignal,
  ): Promise<{ batches: AgentBatchSummary[] }> {
    return requestJson(
      `/api/packs/${encodeURIComponent(packId)}/authoring/agent-batches`,
      signal ? { signal } : undefined,
    );
  },
  exportAgentBatch(
    packId: string,
    payload: {
      cardIds?: string[];
      setId?: string;
      statusFilter?: ReviewStatus;
      instructions?: string;
    },
  ): Promise<AgentBatchExportResult> {
    return requestJson(
      `/api/packs/${encodeURIComponent(packId)}/authoring/agent-batch/export`,
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
    );
  },
  importAgentBatch(
    packId: string,
    payload: { batchId?: string; items?: AgentBatchImportEntry[] },
  ): Promise<AgentBatchImportResult> {
    return requestJson(
      `/api/packs/${encodeURIComponent(packId)}/authoring/agent-batch/import`,
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
    );
  },
  runCardTest(packId: string, cardId: string): Promise<CardTestResult> {
    return requestJson(
      `/api/packs/${encodeURIComponent(packId)}/authoring/test-card`,
      {
        method: "POST",
        body: JSON.stringify({ cardId }),
      },
      LONG_REQUEST_TIMEOUT_MS,
    );
  },
  getPackAudit(packId: string, signal?: AbortSignal): Promise<PackAuditReport> {
    return requestJson(
      `/api/packs/${encodeURIComponent(packId)}/audit`,
      signal ? { signal } : undefined,
    );
  },

  runPackAudit(packId: string): Promise<PackAuditReport> {
    return requestJson(
      `/api/packs/${encodeURIComponent(packId)}/audit`,
      {
        method: "POST",
      },
      LONG_REQUEST_TIMEOUT_MS,
    );
  },
  setPackTrust(
    packId: string,
    trusted: boolean,
  ): Promise<{ packId: string; trust: PackTrustInfo }> {
    return requestJson(`/api/packs/${encodeURIComponent(packId)}/trust`, {
      method: "POST",
      body: JSON.stringify({ trusted }),
    });
  },
  cancelJob(jobId: string): Promise<JobRecord> {
    return requestJson(`/api/jobs/${encodeURIComponent(jobId)}/cancel`, {
      method: "POST",
    });
  },
  batchVerifyDrafts(
    packId: string,
    payload: { cardIds: string[]; acknowledgeSourceChange?: boolean },
  ): Promise<{
    packId: string;
    verified: string[];
    rejected: Array<{ cardId: string; reason: string }>;
    revision: number;
  }> {
    return requestJson(
      `/api/packs/${encodeURIComponent(packId)}/drafts/batch-verify`,
      { method: "POST", body: JSON.stringify(payload) },
    );
  },
  // Module 4: Live Nakama Ops
  getNakamaStatus(signal?: AbortSignal): Promise<NakamaStatusReport> {
    return requestJson("/api/nakama/status", signal ? { signal } : undefined);
  },
  getNakamaPack(
    packId: string,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    return requestJson(
      `/api/nakama/packs/${encodeURIComponent(packId)}`,
      signal ? { signal } : undefined,
    );
  },
  createNakamaRoom(payload: {
    packId: string;
    formatId: string;
    roomMode: "hotseat" | "bot" | "multiplayer";
    presetId?: string;
    botPresetId?: string;
  }): Promise<Record<string, unknown>> {
    return requestJson("/api/nakama/rooms/create", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },
  getNakamaRoom(
    code: string,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    return requestJson(
      `/api/nakama/rooms/${encodeURIComponent(code)}`,
      signal ? { signal } : undefined,
    );
  },
  getNakamaSeries(
    code: string,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    return requestJson(
      `/api/nakama/series/${encodeURIComponent(code)}`,
      signal ? { signal } : undefined,
    );
  },
  recoverNakamaSeries(
    code: string,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    return requestJson(
      `/api/nakama/series/${encodeURIComponent(code)}/recover`,
      {
        method: "POST",
        ...(signal ? { signal } : {}),
      },
    );
  },
  listNakamaReplays(
    paramsOrSignal?: NakamaReplayListFilters | AbortSignal,
    maybeSignal?: AbortSignal,
  ): Promise<{ replays: Array<Record<string, unknown>> }> {
    const isSignal =
      paramsOrSignal !== undefined &&
      typeof (paramsOrSignal as AbortSignal).aborted === "boolean";
    const params = isSignal
      ? undefined
      : (paramsOrSignal as NakamaReplayListFilters | undefined);
    const signal = isSignal ? (paramsOrSignal as AbortSignal) : maybeSignal;
    const qs = new URLSearchParams();
    if (params?.packId) qs.set("packId", params.packId);
    if (params?.formatId) qs.set("formatId", params.formatId);
    if (params?.outcome) qs.set("outcome", params.outcome);
    if (typeof params?.sinceMs === "number" && Number.isFinite(params.sinceMs))
      qs.set("sinceMs", String(params.sinceMs));
    if (typeof params?.untilMs === "number" && Number.isFinite(params.untilMs))
      qs.set("untilMs", String(params.untilMs));
    const query = qs.toString();
    return requestJson(
      query ? `/api/nakama/replays?${query}` : "/api/nakama/replays",
      signal ? { signal } : undefined,
    );
  },
  getNakamaReplay(
    replayId: string,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    return requestJson(
      `/api/nakama/replays/${encodeURIComponent(replayId)}`,
      signal ? { signal } : undefined,
    );
  },
  getNakamaReplayFrames(
    replayId: string,
    options: NakamaReplayFramesOptions = {},
    signal?: AbortSignal,
  ): Promise<ReplayTimelineChunk> {
    const qs = new URLSearchParams();
    if (options.viewerKind) qs.set("viewerKind", options.viewerKind);
    if (
      typeof options.viewerSeat === "number" &&
      Number.isFinite(options.viewerSeat)
    ) {
      qs.set("viewerSeat", String(options.viewerSeat));
    }
    if (
      typeof options.startStep === "number" &&
      Number.isFinite(options.startStep)
    ) {
      qs.set("startStep", String(options.startStep));
    }
    if (
      typeof options.maxFrames === "number" &&
      Number.isFinite(options.maxFrames)
    ) {
      qs.set("maxFrames", String(options.maxFrames));
    }
    if (typeof options.includeLegalActions === "boolean") {
      qs.set("includeLegalActions", String(options.includeLegalActions));
    }
    if (typeof options.compactTopology === "boolean") {
      qs.set("compactTopology", String(options.compactTopology));
    }
    if (typeof options.deltaEncode === "boolean") {
      qs.set("deltaEncode", String(options.deltaEncode));
    }
    if (
      typeof options.maxResponseBytes === "number" &&
      Number.isFinite(options.maxResponseBytes)
    ) {
      qs.set("maxResponseBytes", String(options.maxResponseBytes));
    }
    const query = qs.toString();
    return requestJson<ReplayTimelineChunk>(
      query
        ? `/api/nakama/replays/${encodeURIComponent(replayId)}/frames?${query}`
        : `/api/nakama/replays/${encodeURIComponent(replayId)}/frames`,
      signal ? { signal } : undefined,
    );
  },
  deleteNakamaReplay(
    replayId: string,
    signal?: AbortSignal,
  ): Promise<{ deleted: boolean; replayId: string }> {
    return requestJson(`/api/nakama/replays/${encodeURIComponent(replayId)}`, {
      method: "DELETE",
      ...(signal ? { signal } : {}),
    });
  },
  deleteNakamaReplaysBatch(
    replayIds: string[],
    signal?: AbortSignal,
  ): Promise<NakamaBatchDeleteResult> {
    return requestJson("/api/nakama/replays/batch-delete", {
      method: "POST",
      body: JSON.stringify({ replayIds }),
      ...(signal ? { signal } : {}),
    });
  },
  pruneNakamaRooms(
    options: NakamaPruneRoomsOptions = {},
    signal?: AbortSignal,
  ): Promise<NakamaPruneRoomsResult> {
    return requestJson("/api/nakama/ops/prune-rooms", {
      method: "POST",
      body: JSON.stringify(options),
      ...(signal ? { signal } : {}),
    });
  },
  pruneNakamaReplays(
    options: NakamaPruneReplaysOptions = {},
    signal?: AbortSignal,
  ): Promise<NakamaPruneReplaysResult> {
    return requestJson("/api/nakama/ops/prune-replays", {
      method: "POST",
      body: JSON.stringify(options),
      ...(signal ? { signal } : {}),
    });
  },
};

export const SSE_RECONNECT_BACKOFF_MS = [500, 1500, 3000, 5000] as const;

export function subscribeToJobStream(
  jobId: string,
  callbacks: {
    onError?: (err: Error) => void;
    onReconnecting?: (attempt: number) => void;
    onSnapshot: (data: {
      jobId: string;
      status: JobRecord["status"];
      exitCode: number | null;
      output: string;
      offset?: number;
      resumed?: boolean;
    }) => void;
    onChunk: (chunk: string, offset?: number) => void;
    onDone: (data: {
      status: JobRecord["status"];
      exitCode: number;
      reason?: string;
    }) => void;
  },
  initialOffset = 0,
  baseUrl?: string,
): () => void {
  let closed = false,
    finished = false,
    recovering = false,
    reconnectAttempts = 0,
    receivedChars = Math.max(0, initialOffset);
  let activeEs: EventSource | null = null;
  let retryTimer: number | null = null;
  let rafId: number | null = null;
  let flushTimer: number | null = null;
  const pendingChunks: string[] = [];
  const recoveryController = new AbortController();

  const isObj = (v: unknown): v is Record<string, unknown> =>
    v !== null && typeof v === "object" && !Array.isArray(v);

  const flushPendingChunks = () => {
    if (rafId !== null) {
      window.cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (flushTimer !== null) {
      window.clearTimeout(flushTimer);
      flushTimer = null;
    }
    if (pendingChunks.length === 0 || closed || finished) {
      pendingChunks.length = 0;
      return;
    }
    const merged = pendingChunks.join("");
    pendingChunks.length = 0;
    callbacks.onChunk(merged, receivedChars);
  };

  const scheduleFlush = () => {
    if (rafId !== null || flushTimer !== null) return;
    rafId = window.requestAnimationFrame(() => {
      flushPendingChunks();
    });
    flushTimer = window.setTimeout(() => {
      flushPendingChunks();
    }, 50);
  };

  const scheduleReconnect = (): boolean => {
    const delay = SSE_RECONNECT_BACKOFF_MS[reconnectAttempts];
    if (delay === undefined) return false;
    reconnectAttempts++;
    callbacks.onReconnecting?.(reconnectAttempts);
    retryTimer = window.setTimeout(() => {
      retryTimer = null;
      connect(receivedChars);
    }, delay);
    return true;
  };

  const connect = (offset: number) => {
    if (closed || finished) return;
    const url = apiUrl(
      offset > 0
        ? `/api/jobs/${encodeURIComponent(jobId)}/stream?offset=${offset}`
        : `/api/jobs/${encodeURIComponent(jobId)}/stream`,
      baseUrl,
    );
    const es = new EventSource(url);
    activeEs = es;

    es.addEventListener("snapshot", (ev) => {
      if (closed || finished || activeEs !== es) return;
      try {
        const parsed: unknown = JSON.parse((ev as MessageEvent<string>).data);
        if (
          isObj(parsed) &&
          typeof parsed.jobId === "string" &&
          typeof parsed.status === "string" &&
          typeof parsed.output === "string"
        ) {
          const data = parsed as unknown as JobSseSnapshotData;
          pendingChunks.length = 0;
          const snapOffset =
            typeof data.offset === "number" ? data.offset : undefined;
          const resumed = data.resumed === true;
          receivedChars = Math.max(
            receivedChars,
            snapOffset !== undefined ? snapOffset : data.output.length,
          );
          reconnectAttempts = 0;
          callbacks.onSnapshot({
            jobId: data.jobId,
            status: data.status,
            exitCode: typeof data.exitCode === "number" ? data.exitCode : null,
            output: data.output,
            ...(snapOffset !== undefined ? { offset: snapOffset } : {}),
            ...(resumed ? { resumed: true } : {}),
          });
        }
      } catch {
        /* ignore malformed SSE frame */
      }
    });

    es.addEventListener("chunk", (ev) => {
      if (closed || finished || activeEs !== es) return;
      try {
        const parsed: unknown = JSON.parse((ev as MessageEvent<string>).data);
        if (isObj(parsed) && typeof parsed.chunk === "string") {
          const data = parsed as unknown as JobSseChunkData;
          receivedChars =
            typeof data.offset === "number"
              ? Math.max(receivedChars, data.offset)
              : receivedChars + data.chunk.length;
          reconnectAttempts = 0;
          pendingChunks.push(data.chunk);
          scheduleFlush();
        }
      } catch {
        /* ignore malformed SSE frame */
      }
    });

    es.addEventListener("done", (ev) => {
      if (closed || finished || activeEs !== es) return;
      try {
        const parsed: unknown = JSON.parse((ev as MessageEvent<string>).data);
        if (isObj(parsed) && typeof parsed.status === "string") {
          const data = parsed as unknown as JobSseDoneData & {
            event?: StudioJobSseEvent["event"];
          };
          flushPendingChunks();
          finished = true;
          callbacks.onDone({
            status: data.status,
            exitCode: typeof data.exitCode === "number" ? data.exitCode : -1,
            ...(typeof data.reason === "string" ? { reason: data.reason } : {}),
          });
          es.close();
        }
      } catch {
        /* ignore malformed SSE frame */
      }
    });

    es.addEventListener("shutdown", (ev) => {
      if (closed || finished || activeEs !== es) return;
      try {
        const parsed: unknown = JSON.parse((ev as MessageEvent<string>).data);
        const data = isObj(parsed)
          ? (parsed as unknown as JobSseShutdownData)
          : { reason: "Server shutting down." };
        flushPendingChunks();
        finished = true;
        es.close();
        callbacks.onError?.(
          new StudioApiError({
            status: 503,
            code: "SHUTDOWN",
            message:
              typeof data.reason === "string" && data.reason
                ? data.reason
                : "Server shutting down.",
            retryable: false,
          }),
        );
      } catch {
        /* ignore malformed SSE frame */
      }
    });

    es.onerror = () => {
      es.close();
      if (closed || finished || recovering || activeEs !== es) return;
      recovering = true;
      flushPendingChunks();
      void studioApi.getJob(jobId, recoveryController.signal).then(
        (job) => {
          recovering = false;
          if (closed || finished) return;
          if (job.status !== "running") {
            finished = true;
            callbacks.onSnapshot(job);
            callbacks.onDone({
              status: job.status,
              exitCode: job.exitCode ?? -1,
            });
            return;
          }
          if (scheduleReconnect()) return;
          finished = true;
          void studioApi.getDoctor(recoveryController.signal).then(
            (doc) => {
              if (closed) return;
              const active = doc?.runtime?.activeSseStreams;
              if (typeof active === "number" && active >= 32) {
                callbacks.onError?.(
                  new StudioApiError({
                    status: 503,
                    code: "SSE_CLIENT_LIMIT",
                    message:
                      "Active SSE client limit reached; close another tab and reconnect",
                    retryable: false,
                  }),
                );
                return;
              }
              callbacks.onError?.(
                new StudioApiError({
                  status: 0,
                  code: "SSE_DISCONNECTED",
                  message: "Job stream disconnected after reconnect attempts",
                  retryable: true,
                }),
              );
            },
            () => {
              if (closed) return;
              callbacks.onError?.(
                new StudioApiError({
                  status: 0,
                  code: "SSE_DISCONNECTED",
                  message: "Job stream disconnected after reconnect attempts",
                  retryable: true,
                }),
              );
            },
          );
        },
        (err) => {
          recovering = false;
          if (closed || finished || isAbortError(err)) return;
          if (getApiErrorInfo(err).retryable && scheduleReconnect()) return;
          finished = true;
          callbacks.onError?.(
            err instanceof Error ? err : new Error(String(err)),
          );
        },
      );
    };
  };

  connect(receivedChars);

  return () => {
    closed = true;
    if (rafId !== null) window.cancelAnimationFrame(rafId);
    if (flushTimer !== null) window.clearTimeout(flushTimer);
    if (retryTimer !== null) window.clearTimeout(retryTimer);
    recoveryController.abort();
    activeEs?.close();
  };
}
