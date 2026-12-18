import type { CardMetadata, DeckSubmission } from "@tcg/platform-kernel";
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
  LlmGenerateResult,
  NakamaStatusReport,
  PackAuditReport,
  PackDetail,
  PackSummary,
  PackTrustInfo,
  PublicStudioSettings,
  ReviewStatus,
} from "../../server/studio-types.js";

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
export function appendBoundedLog(
  prev: string,
  chunk: string,
  maxChars = 250_000,
) {
  const marker = "\n[output truncated]\n";
  const output = prev + chunk;
  if (output.length <= maxChars) return output;
  if (maxChars <= marker.length) return marker.slice(0, Math.max(0, maxChars));
  return marker + output.slice(marker.length - maxChars);
}
async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const method = (init?.method ?? "GET").toUpperCase();
  const isMutating =
    method === "POST" ||
    method === "PUT" ||
    method === "PATCH" ||
    method === "DELETE";
  const res = await fetch(url, {
    ...init,
    headers: {
      ...(isMutating ? { "Content-Type": "application/json" } : {}),
      ...(init?.headers ?? {}),
    },
    ...(isMutating && init?.body === undefined ? { body: "{}" } : {}),
  });
  const text = await res.text();
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error(
      res.ok
        ? "Received invalid JSON response from studio server"
        : `Request failed with HTTP ${res.status}`,
    );
  }
  if (!res.ok) {
    const errBody = data as Partial<ApiErrorBody>;
    const msg =
      errBody?.error?.message || `Request failed with HTTP ${res.status}`;
    throw new Error(msg);
  }
  return data as T;
}

export const studioApi = {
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
  ): Promise<CardRecordWithSource> {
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
    signal?: AbortSignal,
  ): Promise<{
    store: Omit<AuthoringStore, "drafts"> & {
      drafts?: AuthoringStore["drafts"];
    };
    cards: DraftCardView[];
  }> {
    return requestJson(
      `/api/packs/${encodeURIComponent(packId)}/drafts`,
      signal ? { signal } : undefined,
    );
  },
  saveDraft(
    packId: string,
    cardId: string,
    payload: Record<string, unknown>,
  ): Promise<AuthoringCardDraft> {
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
    );
  },
  getPackAudit(packId: string, signal?: AbortSignal): Promise<PackAuditReport> {
    return requestJson(
      `/api/packs/${encodeURIComponent(packId)}/audit`,
      signal ? { signal } : undefined,
    );
  },

  runPackAudit(packId: string): Promise<PackAuditReport> {
    return requestJson(`/api/packs/${encodeURIComponent(packId)}/audit`, {
      method: "POST",
    });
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
  listNakamaReplays(
    signal?: AbortSignal,
  ): Promise<{ replays: Array<Record<string, unknown>> }> {
    return requestJson("/api/nakama/replays", signal ? { signal } : undefined);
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
};

export function subscribeToJobStream(
  jobId: string,
  callbacks: {
    onError?: (err: Error) => void;
    onSnapshot: (data: {
      jobId: string;
      status: JobRecord["status"];
      exitCode: number | null;
      output: string;
    }) => void;
    onChunk: (chunk: string) => void;
    onDone: (data: { status: JobRecord["status"]; exitCode: number }) => void;
  },
): () => void {
  let closed = false,
    finished = false,
    recovering = false;
  const recoveryController = new AbortController();
  const isObj = (v: unknown): v is Record<string, unknown> =>
    v !== null && typeof v === "object" && !Array.isArray(v);
  const es = new EventSource(`/api/jobs/${encodeURIComponent(jobId)}/stream`);
  es.addEventListener("snapshot", (ev) => {
    if (closed || finished || recovering) return;
    try {
      const data: unknown = JSON.parse((ev as MessageEvent<string>).data);
      if (
        isObj(data) &&
        typeof data.jobId === "string" &&
        typeof data.status === "string" &&
        typeof data.output === "string"
      ) {
        callbacks.onSnapshot({
          jobId: data.jobId,
          status: data.status as JobRecord["status"],
          exitCode: typeof data.exitCode === "number" ? data.exitCode : null,
          output: data.output,
        });
      }
    } catch {
      /* ignore malformed SSE frame */
    }
  });
  es.addEventListener("chunk", (ev) => {
    if (closed || finished || recovering) return;
    try {
      const data: unknown = JSON.parse((ev as MessageEvent<string>).data);
      if (isObj(data) && typeof data.chunk === "string") {
        callbacks.onChunk(data.chunk);
      }
    } catch {
      /* ignore malformed SSE frame */
    }
  });
  es.addEventListener("done", (ev) => {
    if (closed || finished || recovering) return;
    try {
      const data: unknown = JSON.parse((ev as MessageEvent<string>).data);
      if (isObj(data) && typeof data.status === "string") {
        finished = true;
        callbacks.onDone({
          status: data.status as JobRecord["status"],
          exitCode: typeof data.exitCode === "number" ? data.exitCode : -1,
        });
        es.close();
      }
    } catch {
      /* ignore malformed SSE frame */
    }
  });
  es.onerror = () => {
    es.close();
    if (closed || finished || recovering) return;
    recovering = true;
    void studioApi.getJob(jobId, recoveryController.signal).then(
      (job) => {
        if (closed || finished) return;
        finished = true;
        if (job.status === "running") {
          callbacks.onError?.(new Error("Job stream disconnected"));
          return;
        }
        callbacks.onSnapshot(job);
        callbacks.onDone({ status: job.status, exitCode: job.exitCode ?? -1 });
      },
      (err) => {
        if (!closed && !finished && !isAbortError(err))
          callbacks.onError?.(
            err instanceof Error ? err : new Error(String(err)),
          );
      },
    );
  };
  return () => {
    closed = true;
    recoveryController.abort();
    es.close();
  };
}
