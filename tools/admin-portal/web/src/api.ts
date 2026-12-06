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
  PublicStudioSettings,
  ReviewStatus,
} from "../../server/studio-types.js";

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
  const data = text ? (JSON.parse(text) as unknown) : {};
  if (!res.ok) {
    const errBody = data as Partial<ApiErrorBody>;
    const msg =
      errBody.error?.message || `Request failed with HTTP ${res.status}`;
    throw new Error(msg);
  }
  return data as T;
}

export const studioApi = {
  // Settings & Packs Mounting
  getSettings(): Promise<PublicStudioSettings> {
    return requestJson("/api/settings");
  },
  updateSettings(patch: Record<string, unknown>): Promise<PublicStudioSettings> {
    return requestJson("/api/settings", {
      method: "PUT",
      body: JSON.stringify(patch),
    });
  },
  listPacks(): Promise<{ packs: PackSummary[] }> {
    return requestJson("/api/packs");
  },
  mountPack(packPath: string): Promise<PackDetail> {
    return requestJson("/api/packs/mount", {
      method: "POST",
      body: JSON.stringify({ path: packPath }),
    });
  },
  unmountPack(packPath: string): Promise<{ removed: boolean; packs: PackSummary[] }> {
    return requestJson("/api/packs/unmount", {
      method: "POST",
      body: JSON.stringify({ path: packPath }),
    });
  },

  // Module 1: Upgrade Doctor & Jobs
  getDoctor(): Promise<DoctorReport> {
    return requestJson("/api/doctor");
  },
  runDoctorTask(task: string, packId?: string): Promise<JobRecord> {
    return requestJson("/api/doctor/run", {
      method: "POST",
      body: JSON.stringify(packId ? { task, packId } : { task }),
    });
  },
  listJobs(): Promise<{ jobs: JobRecord[] }> {
    return requestJson("/api/jobs");
  },
  getJob(jobId: string): Promise<JobRecord> {
    return requestJson(`/api/jobs/${encodeURIComponent(jobId)}`);
  },

  // Module 2: Packs, Manifest, Deck Validator & Cards
  getPackDetail(packId: string): Promise<PackDetail> {
    return requestJson(`/api/packs/${encodeURIComponent(packId)}`);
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
  ): Promise<{ legal: boolean; errors: Array<{ code: string; message: string; path?: string }> }> {
    return requestJson(`/api/packs/${encodeURIComponent(packId)}/validate-deck`, {
      method: "POST",
      body: JSON.stringify({ formatId, deck }),
    });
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
  scanInbox(packId: string): Promise<InboxScanResult> {
    return requestJson(`/api/packs/${encodeURIComponent(packId)}/inbox`);
  },
  uploadInboxFile(
    packId: string,
    payload: { filename: string; contentText?: string; contentBase64?: string },
  ): Promise<{ scan: InboxScanResult }> {
    return requestJson(`/api/packs/${encodeURIComponent(packId)}/inbox/upload`, {
      method: "POST",
      body: JSON.stringify(payload),
    });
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
  ): Promise<{ store: AuthoringStore; cards: DraftCardView[] }> {
    return requestJson(`/api/packs/${encodeURIComponent(packId)}/drafts`);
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
    payload: { cardIds?: string[]; includeDrafts?: boolean },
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
  listAgentBatches(packId: string): Promise<{ batches: AgentBatchSummary[] }> {
    return requestJson(
      `/api/packs/${encodeURIComponent(packId)}/authoring/agent-batches`,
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
  runPackAudit(packId: string): Promise<PackAuditReport> {
    return requestJson(`/api/packs/${encodeURIComponent(packId)}/audit`);
  },

  // Module 4: Live Nakama Ops
  getNakamaStatus(): Promise<NakamaStatusReport> {
    return requestJson("/api/nakama/status");
  },
  getNakamaPack(packId: string): Promise<Record<string, unknown>> {
    return requestJson(`/api/nakama/packs/${encodeURIComponent(packId)}`);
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
  getNakamaRoom(code: string): Promise<Record<string, unknown>> {
    return requestJson(`/api/nakama/rooms/${encodeURIComponent(code)}`);
  },
  getNakamaSeries(code: string): Promise<Record<string, unknown>> {
    return requestJson(`/api/nakama/series/${encodeURIComponent(code)}`);
  },
  listNakamaReplays(): Promise<{ replays: Array<Record<string, unknown>> }> {
    return requestJson("/api/nakama/replays");
  },
  getNakamaReplay(replayId: string): Promise<Record<string, unknown>> {
    return requestJson(`/api/nakama/replays/${encodeURIComponent(replayId)}`);
  },
};

export function subscribeToJobStream(
  jobId: string,
  callbacks: {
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
  const es = new EventSource(`/api/jobs/${encodeURIComponent(jobId)}/stream`);
  es.addEventListener("snapshot", (ev) => {
    const data = JSON.parse((ev as MessageEvent<string>).data) as {
      jobId: string;
      status: JobRecord["status"];
      exitCode: number | null;
      output: string;
    };
    callbacks.onSnapshot(data);
  });
  es.addEventListener("chunk", (ev) => {
    const data = JSON.parse((ev as MessageEvent<string>).data) as {
      chunk: string;
    };
    callbacks.onChunk(data.chunk);
  });
  es.addEventListener("done", (ev) => {
    const data = JSON.parse((ev as MessageEvent<string>).data) as {
      status: JobRecord["status"];
      exitCode: number;
    };
    callbacks.onDone(data);
    es.close();
  });
  es.onerror = () => {
    es.close();
  };
  return () => es.close();
}
