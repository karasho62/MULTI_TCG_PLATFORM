import { useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import type {
  AgentBatchImportEntry,
  AgentBatchSummary,
  CardTestResult,
  DraftCardView,
  EmitPackCodeResult,
  InboxScanResult,
  JobRecord,
  PackAuditReport,
  PackDetail,
  PublicStudioSettings,
  ReviewStatus,
} from "../../../server/studio-types.js";
import {
  appendBoundedLog,
  isAbortError,
  studioApi,
  subscribeToJobStream,
} from "../api.js";
import { useDialogFocus } from "../useDialogFocus.js";

type Props = {
  packId: string | null;
  settings: PublicStudioSettings | null;
  onPacksChanged?: () => void;
  onOpenSettings: () => void;
};

const ALL_STATUSES: ReviewStatus[] = [
  "unparsed",
  "draft",
  "needs_review",
  "verified",
  "blocked",
];

const LOCKABLE_FIELDS = [
  "declarativeSpec",
  "scriptSnippet",
  "status",
  "engineMode",
] as const;

function statusPillTone(status: ReviewStatus): string {
  if (status === "verified") return "ok";
  if (status === "blocked") return "error";
  if (status === "needs_review" || status === "draft") return "warn";
  return "";
}

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result ?? "");
      const idx = result.indexOf(",");
      resolve(idx >= 0 ? result.slice(idx + 1) : result);
    };
    reader.onerror = () => reject(new Error("Failed to read file"));
    reader.readAsDataURL(file);
  });
}

export function CardStudioTab({
  packId,
  settings,
  onPacksChanged,
  onOpenSettings,
}: Props) {
  const [detail, setDetail] = useState<PackDetail | null>(null);
  const [cards, setCards] = useState<DraftCardView[]>([]);
  const [inbox, setInbox] = useState<InboxScanResult | null>(null);
  const [audit, setAudit] = useState<PackAuditReport | null>(null);
  const [batches, setBatches] = useState<AgentBatchSummary[]>([]);

  // Filters, Pagination & Selection
  const [query, setQuery] = useState("");
  const [setFilter, setSetFilter] = useState("");
  const [typeFilter, setTypeFilter] = useState("");
  const [colorFilter, setColorFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState<"" | ReviewStatus>("");
  const [flagFilter, setFlagFilter] = useState<
    "" | "stale" | "proposals" | "locked"
  >("");
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState(50);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [activeCardId, setActiveCardId] = useState<string | null>(null);

  // Inbox & Plugin Fetch Bar
  const [dragging, setDragging] = useState(false);
  const [fetchSetsInput, setFetchSetsInput] = useState("");
  const [fetchWithArt, setFetchWithArt] = useState(false);
  const [hookJob, setHookJob] = useState<JobRecord | null>(null);
  const [hookLog, setHookLog] = useState("");
  const hookUnsubRef = useRef<(() => void) | null>(null);

  const mountedRef = useRef(true);
  const loadAbortRef = useRef<AbortController | null>(null);
  const loadGenRef = useRef(0);
  const activePackRef = useRef(packId);
  activePackRef.current = packId;
  const syncedKeyRef = useRef<string | null>(null);
  const [storeRevision, setStoreRevision] = useState(0);
  const [locDirty, setLocDirty] = useState(false);
  const [draftDirtyFields, setDraftDirtyFields] = useState(new Set<string>());
  const markDirty = (field: string) =>
    setDraftDirtyFields((prev) => new Set(prev).add(field));
  const [ackSourceChange, setAckSourceChange] = useState(false);
  // Active Card Artwork fallback (keyed by packId:cardId to prevent stale flashes)
  const [failedArtKey, setFailedArtKey] = useState<string | null>(null);
  const [uploadingInbox, setUploadingInbox] = useState(false);
  const [cancelingHook, setCancelingHook] = useState(false);

  // Localization Editor State
  const [locNameEn, setLocNameEn] = useState("");
  const [locNameJa, setLocNameJa] = useState("");
  const [locNameZh, setLocNameZh] = useState("");
  const [locTextEn, setLocTextEn] = useState("");
  const [locTextJa, setLocTextJa] = useState("");
  const [locTextZh, setLocTextZh] = useState("");

  // Hybrid Draft Editor State
  const [draftStatus, setDraftStatus] = useState<ReviewStatus>("draft");
  const [engineMode, setEngineMode] = useState<
    "declarative" | "script" | "hybrid"
  >("declarative");
  const [specJson, setSpecJson] = useState("{}");
  const [scriptSnippet, setScriptSnippet] = useState("");
  const [reviewNotes, setReviewNotes] = useState("");
  const [lockedFields, setLockedFields] = useState<string[]>([]);
  const [locksDirty, setLocksDirty] = useState(false);

  // Test, Emit & Modals
  const [cardTestResult, setCardTestResult] = useState<CardTestResult | null>(
    null,
  );
  const [emitResult, setEmitResult] = useState<EmitPackCodeResult | null>(null);
  const [showImportModal, setShowImportModal] = useState(false);
  const [importBatchId, setImportBatchId] = useState("");
  const [importJsonText, setImportJsonText] = useState("");
  const [importError, setImportError] = useState<string | null>(null);
  const [llmDryRun, setLlmDryRun] = useState(false);
  const [llmPreview, setLlmPreview] = useState<string | null>(null);

  const [loading, setLoading] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [banner, setBanner] = useState<{
    kind: "ok" | "error" | "warn";
    text: string;
  } | null>(null);
  const emitDialogRef = useRef<HTMLDivElement | null>(null);
  const emitCloseRef = useRef<HTMLButtonElement | null>(null);
  const importDialogRef = useRef<HTMLDivElement | null>(null);
  const importSelectRef = useRef<HTMLSelectElement | null>(null);

  const loadAll = async (
    targetPackId: string,
    options?: { preserveBanner?: boolean },
  ) => {
    if (activePackRef.current !== targetPackId) return;
    loadAbortRef.current?.abort();
    const controller = new AbortController();
    loadAbortRef.current = controller;
    const { signal } = controller;
    const gen = ++loadGenRef.current;
    const stale = () =>
      gen !== loadGenRef.current ||
      activePackRef.current !== targetPackId ||
      signal.aborted;
    setLoading(true);
    setLoadFailed(false);
    setBusy(true);
    if (!options?.preserveBanner) setBanner(null);
    try {
      const [packDetail, draftData, inboxData, batchData] = await Promise.all([
        studioApi.getPackDetail(targetPackId, signal),
        studioApi.getDrafts(targetPackId, signal),
        studioApi.scanInbox(targetPackId, signal),
        studioApi.listAgentBatches(targetPackId, signal),
      ]);
      if (stale()) return;
      setDetail(packDetail);

      setStoreRevision(draftData.store.revision ?? 0);
      setCards(draftData.cards);
      setInbox(inboxData);
      setBatches(batchData.batches);
      setSelectedIds(new Set());
      const firstId = draftData.cards[0]?.card.cardId ?? null;
      setActiveCardId((prev) =>
        prev && draftData.cards.some((c) => c.card.cardId === prev)
          ? prev
          : firstId,
      );
      const supported =
        packDetail.summary.studioConfig?.hooks?.fetch?.supportedSets ?? [];
      setFetchSetsInput((prev) => prev || supported[0] || "");
      const auditReport = await studioApi.getPackAudit(targetPackId, signal);
      if (stale()) return;
      setAudit(auditReport);
    } catch (err) {
      if (stale() || isAbortError(err)) return;
      setLoadFailed(true);
      setBanner({
        kind: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      if (!stale()) {
        setLoading(false);
        setBusy(false);
      }
    }
  };
  useEffect(() => {
    mountedRef.current = true;
    activePackRef.current = packId;
    const cleanup = () => {
      loadAbortRef.current?.abort();
      hookUnsubRef.current?.();
      hookUnsubRef.current = null;
      loadGenRef.current++;
    };
    cleanup();
    syncedKeyRef.current = null;
    setDetail(null);
    setCards([]);
    setStoreRevision(0);
    setInbox(null);
    setBatches([]);
    setQuery("");
    setSetFilter("");
    setTypeFilter("");
    setColorFilter("");
    setStatusFilter("");
    setFlagFilter("");
    setPage(0);
    setSelectedIds(new Set());
    setActiveCardId(null);
    setAudit(null);
    setHookJob(null);
    setHookLog("");
    setFetchSetsInput("");
    setFetchWithArt(false);
    setCardTestResult(null);
    setEmitResult(null);
    setShowImportModal(false);
    setImportBatchId("");
    setImportJsonText("");
    setImportError(null);
    setLlmDryRun(false);
    setLlmPreview(null);
    setFailedArtKey(null);
    setUploadingInbox(false);
    setCancelingHook(false);
    setBanner(null);
    setLocDirty(false);
    setDraftDirtyFields(new Set());
    setLocksDirty(false);
    setAckSourceChange(false);
    setReloadAfterHook(false);
    setLoading(false);
    setLoadFailed(false);
    setBusy(false);
    if (packId) void loadAll(packId);
    return () => {
      mountedRef.current = false;
      activePackRef.current = null;
      cleanup();
    };
  }, [packId]);
  useDialogFocus({
    open: Boolean(emitResult),
    containerRef: emitDialogRef,
    initialFocusRef: emitCloseRef,
    onEscape: () => setEmitResult(null),
  });
  useDialogFocus({
    open: showImportModal,
    containerRef: importDialogRef,
    initialFocusRef: importSelectRef,
    onEscape: () => {
      if (!busy) {
        setShowImportModal(false);
        setImportError(null);
      }
    },
  });
  const activeCardView = useMemo(
    () => cards.find((c) => c.card.cardId === activeCardId) ?? null,
    [cards, activeCardId],
  );

  // Sync editors whenever activeCardView changes
  useEffect(() => {
    const key = activeCardView
      ? `${packId}:${activeCardView.card.cardId}`
      : null;
    const changed = key !== syncedKeyRef.current;
    if (changed) {
      syncedKeyRef.current = key;
      setLocDirty(false);
      setDraftDirtyFields(new Set());
      setLocksDirty(false);
      setAckSourceChange(false);
      setFailedArtKey(null);
      setCardTestResult(null);
      setLlmPreview(null);
    }
    if (!activeCardView) return;
    const { card, draft } = activeCardView;
    if (changed || !locDirty) {
      setLocNameEn(card.name.en ?? "");
      setLocNameJa(card.name.ja ?? "");
      setLocNameZh(card.name.zh ?? "");
      setLocTextEn(card.text?.en ?? "");
      setLocTextJa(card.text?.ja ?? "");
      setLocTextZh(card.text?.zh ?? "");
    }
    if (changed || (!draftDirtyFields.size && !locksDirty)) {
      setDraftStatus(draft?.status ?? "unparsed");
      setEngineMode(draft?.engineMode ?? "declarative");
      setSpecJson(
        draft?.declarativeSpec
          ? JSON.stringify(draft.declarativeSpec, null, 2)
          : "{}",
      );
      setScriptSnippet(draft?.scriptSnippet ?? "");
      setReviewNotes(draft?.reviewNotes ?? "");
      setLockedFields(draft?.manualOverrides.lockedFields ?? []);
    }
  }, [packId, activeCardView]);

  const indexedCards = useMemo(() => {
    return cards.map((view) => {
      const { card, draft } = view;
      return {
        view,
        effStatus: (draft?.status ?? "unparsed") as ReviewStatus,
        hasProposals: (draft?.pendingProposals?.length ?? 0) > 0,
        hasLocks: (draft?.manualOverrides.lockedFields.length ?? 0) > 0,
        colorSet: new Set(card.colors),
        searchHaystack: [
          card.cardId,
          card.setId,
          card.name.en,
          card.name.ja ?? "",
          card.name.zh ?? "",
          card.text?.en ?? "",
          card.text?.ja ?? "",
          card.text?.zh ?? "",
          ...card.traits,
          ...card.keywords,
        ]
          .join(" ")
          .toLowerCase(),
      };
    });
  }, [cards]);

  const filteredCards = useMemo(() => {
    const q = query.trim().toLowerCase();
    const out: DraftCardView[] = [];
    for (const item of indexedCards) {
      const { card } = item.view;
      if (setFilter && card.setId !== setFilter) continue;
      if (typeFilter && card.cardType !== typeFilter) continue;
      if (colorFilter && !item.colorSet.has(colorFilter)) continue;
      if (statusFilter && item.effStatus !== statusFilter) continue;
      if (flagFilter === "stale" && !item.view.staleDigest) continue;
      if (flagFilter === "proposals" && !item.hasProposals) continue;
      if (flagFilter === "locked" && !item.hasLocks) continue;
      if (q && !item.searchHaystack.includes(q)) continue;
      out.push(item.view);
    }
    return out;
  }, [
    indexedCards,
    query,
    setFilter,
    typeFilter,
    colorFilter,
    statusFilter,
    flagFilter,
  ]);

  const cardById = useMemo(
    () => new Map(cards.map((c) => [c.card.cardId, c])),
    [cards],
  );

  const importPreview = useMemo(() => {
    const raw = importJsonText.trim();
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as unknown;
      const items = Array.isArray(parsed)
        ? parsed
        : parsed &&
            typeof parsed === "object" &&
            Array.isArray((parsed as { items?: unknown }).items)
          ? (parsed as { items: unknown[] }).items
          : null;
      if (!items) {
        return {
          valid: false as const,
          error: "Expected a JSON array or { items: [...] } object.",
        };
      }
      let lockedOrVerified = 0;
      let unknown = 0;
      for (const entry of items) {
        const id =
          entry && typeof entry === "object"
            ? (entry as { cardId?: unknown }).cardId
            : undefined;
        if (typeof id !== "string" || !cardById.has(id)) {
          unknown++;
          continue;
        }
        const draft = cardById.get(id)?.draft;
        if (
          draft &&
          (draft.manualOverrides.lockedFields.length > 0 ||
            draft.status === "verified")
        ) {
          lockedOrVerified++;
        }
      }
      return {
        valid: true as const,
        total: items.length,
        lockedOrVerified,
        unknown,
      };
    } catch (err) {
      return {
        valid: false as const,
        error: err instanceof Error ? err.message : "Invalid JSON",
      };
    }
  }, [importJsonText, cardById]);

  const totalPages = Math.max(1, Math.ceil(filteredCards.length / pageSize));
  const safePage = Math.min(page, totalPages - 1);
  const pagedCards = useMemo(
    () => filteredCards.slice(safePage * pageSize, (safePage + 1) * pageSize),
    [filteredCards, safePage, pageSize],
  );
  const hasActiveFilters = Boolean(
    query.trim() ||
    setFilter ||
    typeFilter ||
    colorFilter ||
    statusFilter ||
    flagFilter,
  );
  const resetFilters = () => {
    setQuery("");
    setSetFilter("");
    setTypeFilter("");
    setColorFilter("");
    setStatusFilter("");
    setFlagFilter("");
    setPage(0);
  };
  const jumpToActiveCardPage = () => {
    if (!activeCardId) return;
    const idx = filteredCards.findIndex((c) => c.card.cardId === activeCardId);
    if (idx >= 0) setPage(Math.floor(idx / pageSize));
  };

  const targetBatchIds = (): string[] => {
    if (selectedIds.size > 0) return Array.from(selectedIds);
    if (activeCardId) return [activeCardId];
    return filteredCards.map((c) => c.card.cardId);
  };

  const refreshDraftsAndAudit = async () => {
    if (!packId) return;
    const gen = loadGenRef.current;
    const signal = loadAbortRef.current?.signal;
    if (activePackRef.current !== packId || signal?.aborted) return;
    const [draftData, auditReport, batchData] = await Promise.all([
      studioApi.getDrafts(packId, signal),
      studioApi.getPackAudit(packId, signal),
      studioApi.listAgentBatches(packId, signal),
    ]);
    if (gen !== loadGenRef.current || activePackRef.current !== packId) return;
    setStoreRevision(draftData.store.revision ?? 0);
    setCards(draftData.cards);
    setAudit(auditReport);
    setBatches(batchData.batches);
  };

  const handleFilesUpload = async (fileList: FileList | null) => {
    const targetPackId = packId;
    if (!targetPackId || !fileList || fileList.length === 0 || uploadingInbox)
      return;
    setBanner(null);
    setUploadingInbox(true);
    try {
      let lastScan: InboxScanResult | null = null;
      for (const file of Array.from(fileList)) {
        if (!mountedRef.current || activePackRef.current !== targetPackId)
          return;
        const base64 = await readFileAsBase64(file);
        if (!mountedRef.current || activePackRef.current !== targetPackId)
          return;
        const res = await studioApi.uploadInboxFile(targetPackId, {
          filename: file.name,
          contentBase64: base64,
        });
        if (!mountedRef.current || activePackRef.current !== targetPackId)
          return;
        lastScan = res.scan;
      }
      if (!mountedRef.current || activePackRef.current !== targetPackId) return;
      if (lastScan) setInbox(lastScan);
      setBanner({
        kind: "ok",
        text: `Uploaded ${fileList.length} file(s) into pack inbox.`,
      });
    } catch (err) {
      if (!mountedRef.current || activePackRef.current !== targetPackId) return;
      setBanner({
        kind: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      if (mountedRef.current && activePackRef.current === targetPackId) {
        setUploadingInbox(false);
      }
    }
  };

  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragging(false);
    if (busy || uploadingInbox) return;
    void handleFilesUpload(e.dataTransfer.files);
  };

  // Wait for any in-flight editor mutation before replacing its read snapshot.
  const [reloadAfterHook, setReloadAfterHook] = useState(false);
  useEffect(() => {
    if (!busy && reloadAfterHook && packId) {
      setReloadAfterHook(false);
      void loadAll(packId, { preserveBanner: true });
    }
  }, [busy, reloadAfterHook, packId]);
  const isCurrentPack = (targetPackId: string | null) =>
    Boolean(
      targetPackId &&
      mountedRef.current &&
      activePackRef.current === targetPackId,
    );

  const perform = async (
    action: (targetPackId: string) => Promise<void>,
    options?: { clearBanner?: boolean; onError?: (msg: string) => void },
  ) => {
    const targetPackId = packId;
    if (!targetPackId || !isCurrentPack(targetPackId)) return;
    if (options?.clearBanner !== false) setBanner(null);
    setBusy(true);
    try {
      await action(targetPackId);
    } catch (err) {
      if (isCurrentPack(targetPackId)) {
        const msg = err instanceof Error ? err.message : String(err);
        options?.onError?.(msg);
        setBanner({ kind: "error", text: msg });
      }
    } finally {
      if (isCurrentPack(targetPackId)) setBusy(false);
    }
  };

  const watchHookJob = (job: JobRecord) => {
    const jobPackId = packId;
    if (!isCurrentPack(jobPackId)) return;
    hookUnsubRef.current?.();
    hookUnsubRef.current = null;
    setHookJob(job);
    setHookLog(appendBoundedLog("", job.output));
    hookUnsubRef.current = subscribeToJobStream(job.jobId, {
      onSnapshot: (snap) => {
        if (isCurrentPack(jobPackId))
          setHookLog(appendBoundedLog("", snap.output));
      },
      onChunk: (chunk) => {
        if (isCurrentPack(jobPackId))
          setHookLog((prev) => appendBoundedLog(prev, chunk));
      },
      onError: (err) => {
        if (!isCurrentPack(jobPackId)) return;
        setBanner({ kind: "warn", text: err.message });
        setHookJob((prev) => (prev ? { ...prev, status: "failed" } : null));
      },
      onDone: (done) => {
        if (!isCurrentPack(jobPackId)) return;
        setHookJob((prev) =>
          prev
            ? { ...prev, status: done.status, exitCode: done.exitCode }
            : null,
        );
        setBanner({
          kind: done.exitCode === 0 ? "ok" : "error",
          text: `${job.label} ${done.status} (exit ${done.exitCode}).`,
        });
        setReloadAfterHook(true);
      },
    });
  };

  const hookBusy = busy || hookJob?.status === "running";
  const handleRunFetch = (checkUpdates = false) =>
    perform(async (targetPackId) => {
      const sets = fetchSetsInput
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const job = await studioApi.runFetchHook(targetPackId, {
        ...(sets.length > 0 ? { sets } : {}),
        withArt: fetchHook?.supportsWithArt !== false && fetchWithArt,
        checkUpdates,
      });
      if (isCurrentPack(targetPackId)) watchHookJob(job);
    });

  const handleRunArtExtract = () =>
    perform(async (targetPackId) => {
      const job = await studioApi.runArtExtractHook(targetPackId, {});
      if (isCurrentPack(targetPackId)) watchHookJob(job);
    });

  const handleCompile = (cardIds?: string[]) =>
    perform(async (targetPackId) => {
      const ids = cardIds ?? targetBatchIds();
      const res = await studioApi.compileCards(targetPackId, { cardIds: ids });
      await refreshDraftsAndAudit();
      if (!isCurrentPack(targetPackId)) return;
      if (res.exitCode !== 0) {
        const detail = (res.stderr || res.stdout).trim().slice(0, 400);
        setBanner({
          kind: "error",
          text: `Compile (${res.mode}) failed (exit ${res.exitCode})${detail ? `: ${detail}` : ""}`,
        });
      } else {
        setBanner({
          kind: "ok",
          text: `Compile (${res.mode}): ${res.updatedCount} updated, ${res.proposedCount} queued as pendingProposals (locked).`,
        });
      }
    });

  const handleLlmGenerate = (cardIds?: string[]) => {
    setLlmPreview(null);
    return perform(async (targetPackId) => {
      const ids = cardIds ?? targetBatchIds();
      const res = await studioApi.llmGenerate(targetPackId, {
        cardIds: ids,
        dryRun: llmDryRun,
      });
      if (!isCurrentPack(targetPackId)) return;
      if (llmDryRun) {
        if (
          syncedKeyRef.current ===
          (activeCardId ? `${targetPackId}:${activeCardId}` : null)
        )
          setLlmPreview(JSON.stringify(res.outcomes, null, 2));
        setBanner({
          kind: "ok",
          text: `LLM dry-run generated ${res.outcomes.length} preview(s) via ${res.provider}/${res.model}.`,
        });
      } else {
        await refreshDraftsAndAudit();
        if (!isCurrentPack(targetPackId)) return;
        const updated = res.outcomes.filter(
          (o) => o.action === "updated",
        ).length;
        const proposed = res.outcomes.filter(
          (o) => o.action === "proposed",
        ).length;
        setBanner({
          kind: "ok",
          text: `LLM (${res.provider}/${res.model}): ${updated} updated, ${proposed} queued as pendingProposals.`,
        });
      }
    });
  };

  const handleExportAgentBatch = () =>
    perform(async (targetPackId) => {
      const ids = targetBatchIds();
      const res = await studioApi.exportAgentBatch(targetPackId, {
        cardIds: ids,
      });
      await refreshDraftsAndAudit();
      if (!isCurrentPack(targetPackId)) return;
      setImportBatchId(res.batchId);
      setBanner({
        kind: "ok",
        text: `Exported Agent Batch ${res.batchId} (${res.cardCount} cards) -> ${res.jsonPath}`,
      });
    });

  const handleImportAgentBatch = () => {
    setImportError(null);
    return perform(
      async (targetPackId) => {
        let payload: { batchId?: string; items?: AgentBatchImportEntry[] };
        if (importJsonText.trim()) {
          const parsed: unknown = JSON.parse(importJsonText);
          const items = Array.isArray(parsed)
            ? parsed
            : parsed !== null &&
                typeof parsed === "object" &&
                Array.isArray((parsed as { items?: unknown }).items)
              ? (parsed as { items: unknown[] }).items
              : null;
          if (!items) {
            throw new Error("Expected a JSON array or { items: [...] } object");
          }
          payload = {
            items: items as AgentBatchImportEntry[],
          };
        } else {
          payload = { batchId: importBatchId };
        }
        const res = await studioApi.importAgentBatch(targetPackId, payload);
        await refreshDraftsAndAudit();
        if (!isCurrentPack(targetPackId)) return;
        setShowImportModal(false);
        setImportJsonText("");
        setImportError(null);
        setBanner({
          kind: "ok",
          text: `Agent Batch imported: ${res.applied.length} applied, ${res.proposed.length} queued as pendingProposals, ${res.skipped.length} skipped.`,
        });
      },
      { onError: (msg) => setImportError(msg) },
    );
  };

  const handleBatchVerify = async () => {
    const targetPackId = packId;
    if (!targetPackId || !isCurrentPack(targetPackId)) return;
    const ids = targetBatchIds();
    if (ids.length === 0) return;
    setBusy(true);
    setBanner(null);
    try {
      const { verified, rejected } = await studioApi.batchVerifyDrafts(
        targetPackId,
        {
          cardIds: ids,
        },
      );
      if (isCurrentPack(targetPackId)) {
        setBanner({
          kind: rejected.length ? "warn" : "ok",
          text: [
            verified.length + " verified",
            ...rejected.map((x) => x.cardId + ": " + x.reason),
          ].join(" · "),
        });
      }
    } catch (err) {
      if (isCurrentPack(targetPackId)) {
        setBanner({
          kind: "error",
          text: err instanceof Error ? err.message : String(err),
        });
      }
    } finally {
      try {
        if (isCurrentPack(targetPackId)) await refreshDraftsAndAudit();
      } catch (err) {
        if (isCurrentPack(targetPackId)) {
          const msg = err instanceof Error ? err.message : String(err);
          setBanner((prev) => ({
            kind: "error",
            text:
              (prev?.text ? prev.text + " · " : "") + "Refresh failed: " + msg,
          }));
        }
      }
      if (isCurrentPack(targetPackId)) setBusy(false);
    }
  };
  const handleEmitPackCode = () =>
    perform(async (targetPackId) => {
      const payload =
        selectedIds.size > 0
          ? { cardIds: Array.from(selectedIds) }
          : { includeDrafts: false };
      const res = await studioApi.emitPackCode(targetPackId, payload);
      if (!isCurrentPack(targetPackId)) return;
      setEmitResult(res);
      setBanner({
        kind: "ok",
        text: `Emitted ${res.cardCount} card draft(s) -> ${res.outputPath}`,
      });
    });

  const handleSaveLocalization = async () => {
    if (!packId || !activeCardView || detail?.summary.packId !== packId) return;
    if (!locNameEn.trim()) {
      setBanner({
        kind: "error",
        text: "Name (EN) is required before saving card metadata.",
      });
      return;
    }
    const targetCardId = activeCardView.card.cardId;
    await perform(async (targetPackId) => {
      const name = {
        en: locNameEn.trim(),
        ...(locNameJa.trim() ? { ja: locNameJa.trim() } : {}),
        ...(locNameZh.trim() ? { zh: locNameZh.trim() } : {}),
      };
      const text =
        locTextEn.trim() || locTextJa.trim() || locTextZh.trim()
          ? {
              en: locTextEn.trim(),
              ...(locTextJa.trim() ? { ja: locTextJa.trim() } : {}),
              ...(locTextZh.trim() ? { zh: locTextZh.trim() } : {}),
            }
          : undefined;
      await studioApi.updateCard(targetPackId, targetCardId, {
        name,
        ...(text !== undefined ? { text } : {}),
      });
      if (!isCurrentPack(targetPackId)) return;
      if (syncedKeyRef.current === `${targetPackId}:${targetCardId}`)
        setLocDirty(false);
      await refreshDraftsAndAudit();
      if (!isCurrentPack(targetPackId)) return;
      setBanner({
        kind: "ok",
        text: `Saved EN/JA/ZH metadata for ${targetCardId} and refreshed SHA-256 digest.`,
      });
    });
  };

  const handleSaveDraft = async () => {
    if (!packId || !activeCardView || detail?.summary.packId !== packId) return;
    const targetCardId = activeCardView.card.cardId;
    await perform(async (targetPackId) => {
      if (!draftDirtyFields.size && !locksDirty && !ackSourceChange) {
        setBanner({ kind: "warn", text: "No draft changes to save." });
        return;
      }
      const payload: Record<string, unknown> = {
        expectedRevision: storeRevision,
      };
      if (draftDirtyFields.has("status")) payload.status = draftStatus;
      if (draftDirtyFields.has("engineMode")) payload.engineMode = engineMode;
      if (draftDirtyFields.has("declarativeSpec")) {
        if (!specJson.trim()) {
          payload.declarativeSpec = null;
        } else {
          const parsedSpec: unknown = JSON.parse(specJson);
          if (
            parsedSpec === null ||
            typeof parsedSpec !== "object" ||
            Array.isArray(parsedSpec)
          ) {
            throw new Error("Declarative Spec JSON must be an object");
          }
          payload.declarativeSpec = parsedSpec;
        }
      }
      if (draftDirtyFields.has("scriptSnippet"))
        payload.scriptSnippet = scriptSnippet;
      if (draftDirtyFields.has("reviewNotes"))
        payload.reviewNotes = reviewNotes;
      if (locksDirty) payload.lockedFields = lockedFields;
      if (ackSourceChange) payload.acknowledgeSourceChange = true;
      const savedDraft = await studioApi.saveDraft(
        targetPackId,
        targetCardId,
        payload,
      );
      if (!isCurrentPack(targetPackId)) return;
      if (syncedKeyRef.current === `${targetPackId}:${targetCardId}`) {
        setDraftDirtyFields(new Set());
        setLocksDirty(false);
        setAckSourceChange(false);
      }
      await refreshDraftsAndAudit();
      if (!isCurrentPack(targetPackId)) return;
      setBanner({
        kind: "ok",
        text: `Saved draft for ${targetCardId} (locks: ${savedDraft.manualOverrides.lockedFields.join(", ") || "none"}).`,
      });
    });
  };

  const handleResolveProposal = async (
    index: number,
    action: "accept" | "dismiss",
  ) => {
    if (!packId || !activeCardView || detail?.summary.packId !== packId) return;
    const targetCardId = activeCardView.card.cardId;
    await perform(async (targetPackId) => {
      const payload: Record<string, unknown> =
        action === "accept"
          ? { acceptProposalIndex: index }
          : { dismissProposalIndex: index };
      payload.expectedRevision = storeRevision;
      await studioApi.saveDraft(targetPackId, targetCardId, payload);
      await refreshDraftsAndAudit();
      if (!isCurrentPack(targetPackId)) return;
      setBanner({
        kind: "ok",
        text:
          action === "accept"
            ? "Accepted pending proposal into active draft."
            : "Dismissed pending proposal.",
      });
    });
  };

  const handleRunCardTest = async () => {
    if (!packId || !activeCardView || detail?.summary.packId !== packId) return;
    const targetCardId = activeCardView.card.cardId;
    setCardTestResult(null);
    await perform(
      async (targetPackId) => {
        const res = await studioApi.runCardTest(targetPackId, targetCardId);
        if (
          isCurrentPack(targetPackId) &&
          syncedKeyRef.current === `${targetPackId}:${targetCardId}`
        ) {
          setCardTestResult(res);
        }
      },
      { clearBanner: false },
    );
  };

  const toggleLockField = (field: string) => {
    setLocksDirty(true);
    setLockedFields((prev) =>
      prev.includes(field) ? prev.filter((f) => f !== field) : [...prev, field],
    );
  };

  const toggleSelectCard = (cardId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(cardId)) next.delete(cardId);
      else next.add(cardId);
      return next;
    });
  };

  if (!packId) {
    return (
      <div className="panel">
        Select or mount a pack from the top bar to open Card Studio.
      </div>
    );
  }

  const trusted = detail?.summary.trust.trusted ?? false;
  const fetchHook = detail?.summary.studioConfig?.hooks?.fetch;
  const artExtractHook = detail?.summary.studioConfig?.hooks?.artExtract;
  const compileHook = detail?.summary.studioConfig?.hooks?.compile;
  const hooksBadgeText = !detail?.summary.studioConfig
    ? "No studio.config.json"
    : fetchHook && artExtractHook
      ? "Fetch & Art Hooks"
      : fetchHook
        ? "Fetch Hook Only"
        : artExtractHook
          ? "Art Extract Only"
          : "Optional Hooks Omitted";

  const batchCount =
    selectedIds.size || (activeCardId ? 1 : filteredCards.length);

  return (
    <div className="stack">
      {banner && (
        <div
          className={`banner ${banner.kind} row-between`}
          role={banner.kind === "error" ? "alert" : "status"}
          aria-live={banner.kind === "error" ? "assertive" : "polite"}
        >
          <span>{banner.text}</span>
          <div className="row">
            {loadFailed && packId && (
              <button
                type="button"
                className="sm"
                onClick={() => void loadAll(packId)}
              >
                Retry
              </button>
            )}
            <button
              type="button"
              className="sm"
              onClick={() => setBanner(null)}
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {detail && (
        <div className="row">
          <span className={trusted ? "pill ok" : "pill warn"}>
            {trusted ? "Trusted" : "Untrusted"}
          </span>
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              void perform(async (targetPackId) => {
                const { trust } = await studioApi.setPackTrust(
                  targetPackId,
                  !trusted,
                );
                if (!isCurrentPack(targetPackId)) return;
                setDetail((prev) =>
                  prev
                    ? { ...prev, summary: { ...prev.summary, trust } }
                    : null,
                );
                onPacksChanged?.();
              })
            }
          >
            {trusted ? "Revoke Trust" : "Trust Pack Scripts"}
          </button>
        </div>
      )}
      {detail?.summary.studioConfigError && (
        <div className="banner warn">{detail.summary.studioConfigError}</div>
      )}
      {/* Top Workflow Bar: Inbox + Plugin Hooks + Audit Badges */}
      <div className="grid-3">
        <div className="panel stack" style={{ gap: 8 }}>
          <div className="row-between">
            <h3 className="panel-title">
              Card Inbox ({inbox?.files.length ?? 0})
            </h3>
            <button
              type="button"
              className="sm"
              disabled={busy || uploadingInbox}
              onClick={() =>
                void perform(async (targetPackId) => {
                  const scanned = await studioApi.scanInbox(targetPackId);
                  if (isCurrentPack(targetPackId)) setInbox(scanned);
                })
              }
            >
              Scan
            </button>
          </div>
          <div
            className={`dropzone ${dragging ? "dragging" : ""}`}
            onDragOver={(e) => {
              e.preventDefault();
              if (!busy && !uploadingInbox) setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={onDrop}
          >
            <div style={{ marginBottom: 6 }}>
              {uploadingInbox
                ? "Uploading file(s) to pack inbox..."
                : "Drop JSON / PDF / image files into pack inbox"}
            </div>
            <input
              type="file"
              aria-label="Upload files to pack inbox"
              multiple
              disabled={busy || uploadingInbox}
              onChange={(e) => {
                const files = e.target.files;
                void handleFilesUpload(files).finally(() => {
                  e.target.value = "";
                });
              }}
            />
          </div>
          <div style={{ maxHeight: 82, overflow: "auto", fontSize: 12 }}>
            {(inbox?.files ?? []).map((f) => (
              <div key={f.name} className="row-between">
                <span className="mono">{f.name}</span>
                <span className="muted">
                  {f.detectedCardCount !== undefined
                    ? `${f.detectedCardCount} cards`
                    : `${Math.ceil(f.sizeBytes / 1024)} KB`}
                </span>
              </div>
            ))}
            {inbox && inbox.files.length === 0 && (
              <div className="muted">Inbox folder is empty.</div>
            )}
          </div>
        </div>

        <div className="panel stack" style={{ gap: 8 }}>
          <div className="row-between">
            <h3 className="panel-title">Plugin Fetch &amp; Art Hooks</h3>
            <span className={`pill ${fetchHook || artExtractHook ? "ok" : ""}`}>
              {hooksBadgeText}
            </span>
          </div>
          <div className="row">
            {fetchHook?.supportedSets && fetchHook.supportedSets.length > 0 ? (
              <select
                aria-label="Fetch Set Filter"
                style={{ flex: 1 }}
                value={fetchSetsInput}
                onChange={(e) => setFetchSetsInput(e.target.value)}
              >
                <option value="">All sets</option>
                {fetchHook.supportedSets.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
            ) : (
              <input
                type="text"
                aria-label="Sets to Fetch"
                placeholder="Sets (comma-separated)"
                value={fetchSetsInput}
                onChange={(e) => setFetchSetsInput(e.target.value)}
                disabled={!fetchHook}
                style={{ flex: 1 }}
              />
            )}
            <label className="row" style={{ gap: 4, fontSize: 12 }}>
              <input
                type="checkbox"
                checked={fetchWithArt}
                onChange={(e) => setFetchWithArt(e.target.checked)}
                disabled={!fetchHook || fetchHook.supportsWithArt === false}
              />
              withArt
            </label>
          </div>
          <div className="row">
            <button
              type="button"
              className="sm primary"
              disabled={hookBusy || !trusted || !fetchHook}
              title={
                !fetchHook
                  ? "No hooks.fetch configured in studio.config.json"
                  : !trusted
                    ? "Trust pack scripts first"
                    : "Run fetch hook"
              }
              onClick={() => void handleRunFetch(false)}
            >
              Fetch Set
            </button>
            <button
              type="button"
              className="sm"
              disabled={
                hookBusy ||
                !trusted ||
                !fetchHook ||
                fetchHook.supportsCheckUpdates === false
              }
              title={
                !fetchHook
                  ? "No hooks.fetch configured in studio.config.json"
                  : fetchHook.supportsCheckUpdates === false
                    ? "Fetch hook does not advertise checkUpdates"
                    : !trusted
                      ? "Trust pack scripts first"
                      : "Check upstream updates"
              }
              onClick={() => void handleRunFetch(true)}
            >
              Check Updates
            </button>
            <button
              type="button"
              className="sm"
              disabled={hookBusy || !trusted || !artExtractHook}
              title={
                !artExtractHook
                  ? "No hooks.artExtract configured in studio.config.json"
                  : !trusted
                    ? "Trust pack scripts first"
                    : "Run artExtract hook"
              }
              onClick={() => void handleRunArtExtract()}
            >
              Extract PDF Art
            </button>
          </div>
          {hookJob && (
            <div className="stack" style={{ gap: 4 }}>
              <div className="row-between" style={{ fontSize: 11.5 }}>
                <span className="mono">{hookJob.status}</span>
                {hookJob.status === "running" && (
                  <button
                    type="button"
                    className="sm danger"
                    disabled={cancelingHook}
                    onClick={async () => {
                      const targetPackId = packId;
                      setCancelingHook(true);
                      try {
                        const cancelled = await studioApi.cancelJob(
                          hookJob.jobId,
                        );
                        if (isCurrentPack(targetPackId)) setHookJob(cancelled);
                      } catch (err) {
                        if (isCurrentPack(targetPackId)) {
                          setBanner({
                            kind: "error",
                            text:
                              err instanceof Error ? err.message : String(err),
                          });
                        }
                      } finally {
                        if (isCurrentPack(targetPackId))
                          setCancelingHook(false);
                      }
                    }}
                  >
                    {cancelingHook ? "Cancelling..." : "Cancel Hook"}
                  </button>
                )}
              </div>
              <div
                className="console"
                style={{ maxHeight: 80 }}
                role="log"
                tabIndex={0}
                aria-label="Hook Job Output"
                aria-live="polite"
              >
                {hookLog}
              </div>
            </div>
          )}
        </div>

        <div className="panel stack" style={{ gap: 8 }}>
          <div className="row-between">
            <h3 className="panel-title">Pack Audit Summary</h3>
            <button
              type="button"
              className="sm"
              disabled={
                busy || (Boolean(audit?.hasCustomAuditCommand) && !trusted)
              }
              title={
                audit?.hasCustomAuditCommand && !trusted
                  ? "Trust pack scripts to run custom audit"
                  : "Run pack audit"
              }
              onClick={() =>
                void perform(async (targetPackId) => {
                  const report = await studioApi.runPackAudit(targetPackId);
                  if (isCurrentPack(targetPackId)) setAudit(report);
                })
              }
            >
              Run Audit
            </button>
          </div>
          {audit?.customAudit ? (
            <div
              className={audit.customAudit.ok ? "banner ok" : "banner error"}
            >
              Custom audit {audit.customAudit.ok ? "PASSED" : "FAILED"} (exit{" "}
              {audit.customAudit.exitCode})
              {audit.customAudit.stderr && (
                <pre style={{ margin: "4px 0 0", whiteSpace: "pre-wrap" }}>
                  {audit.customAudit.stderr.slice(0, 1000)}
                </pre>
              )}
              {audit.customAudit.parsed !== undefined && (
                <details style={{ marginTop: 6 }}>
                  <summary style={{ cursor: "pointer", fontSize: 12 }}>
                    Inspect Custom Audit JSON
                  </summary>
                  <div
                    className="console"
                    style={{ maxHeight: 160, marginTop: 4 }}
                  >
                    {JSON.stringify(audit.customAudit.parsed, null, 2)}
                  </div>
                </details>
              )}
            </div>
          ) : (
            audit?.hasCustomAuditCommand && (
              <div className="muted" style={{ fontSize: 12 }}>
                Built-in summary shown · custom audit available
                {!trusted ? " (trust pack scripts to run)" : ""}
              </div>
            )
          )}
          {audit ? (
            <div className="row" style={{ gap: 6 }}>
              <span className="pill info">Cards: {audit.totalCards}</span>
              <span className="pill ok">
                Verified: {audit.draftCounts.verified}
              </span>
              <span className="pill warn">
                Review: {audit.draftCounts.needs_review}
              </span>
              <span className="pill">Draft: {audit.draftCounts.draft}</span>
              <span className="pill">
                Unparsed: {audit.draftCounts.unparsed}
              </span>
              {audit.staleDigestCards.length > 0 && (
                <button
                  type="button"
                  className={`sm ${flagFilter === "stale" ? "primary" : ""}`}
                  aria-pressed={flagFilter === "stale"}
                  style={{
                    borderRadius: 999,
                    padding: "2px 8px",
                    fontSize: 11.5,
                  }}
                  onClick={() => {
                    setFlagFilter((prev) => (prev === "stale" ? "" : "stale"));
                    setPage(0);
                  }}
                  title="Filter catalog to stale-digest cards"
                >
                  Stale Digest: {audit.staleDigestCards.length}
                </button>
              )}
              {audit.pendingProposalCards.length > 0 && (
                <button
                  type="button"
                  className={`sm ${flagFilter === "proposals" ? "primary" : ""}`}
                  aria-pressed={flagFilter === "proposals"}
                  style={{
                    borderRadius: 999,
                    padding: "2px 8px",
                    fontSize: 11.5,
                  }}
                  onClick={() => {
                    setFlagFilter((prev) =>
                      prev === "proposals" ? "" : "proposals",
                    );
                    setPage(0);
                  }}
                  title="Filter catalog to cards with pending proposals"
                >
                  Proposals: {audit.pendingProposalCards.length}
                </button>
              )}
              <span
                className={`pill ${audit.illegalPresets.length > 0 ? "error" : "ok"}`}
              >
                Illegal Presets: {audit.illegalPresets.length}
              </span>
              <span className="pill">
                Missing JA/ZH: {audit.missingLocalization.ja}/
                {audit.missingLocalization.zh}
              </span>
            </div>
          ) : (
            <div className="muted" role="status" aria-live="polite">
              Loading audit...
            </div>
          )}
        </div>
      </div>

      {/* Main Split Workspace */}
      <div className="studio-split">
        {/* Left Pane: Filterable Catalog + Batch Actions */}
        <div className="panel stack">
          <div className="row">
            <input
              type="text"
              aria-label="Search Cards"
              placeholder="Search ID, name (EN/JA/ZH), text, traits, keywords..."
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setPage(0);
              }}
              style={{ flex: "2 1 180px", minWidth: 160 }}
            />
            <select
              aria-label="Filter by Set"
              style={{ flex: "1 1 105px", minWidth: 100 }}
              value={setFilter}
              onChange={(e) => {
                setSetFilter(e.target.value);
                setPage(0);
              }}
            >
              <option value="">All Sets</option>
              {(detail?.sets ?? []).map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
            <select
              aria-label="Filter by Type"
              style={{ flex: "1 1 105px", minWidth: 100 }}
              value={typeFilter}
              onChange={(e) => {
                setTypeFilter(e.target.value);
                setPage(0);
              }}
            >
              <option value="">All Types</option>
              {(detail?.cardTypes ?? []).map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
            <select
              aria-label="Filter by Color"
              style={{ flex: "1 1 105px", minWidth: 100 }}
              value={colorFilter}
              onChange={(e) => {
                setColorFilter(e.target.value);
                setPage(0);
              }}
            >
              <option value="">All Colors</option>
              {(detail?.colors ?? []).map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
            <select
              aria-label="Filter by Review Status"
              style={{ flex: "1 1 115px", minWidth: 110 }}
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value as "" | ReviewStatus);
                setPage(0);
              }}
            >
              <option value="">All Statuses</option>
              {ALL_STATUSES.map((st) => (
                <option key={st} value={st}>
                  {st}
                </option>
              ))}
            </select>
            <select
              aria-label="Filter by Attention Flag"
              style={{ flex: "1 1 120px", minWidth: 115 }}
              value={flagFilter}
              onChange={(e) => {
                setFlagFilter(
                  e.target.value as "" | "stale" | "proposals" | "locked",
                );
                setPage(0);
              }}
            >
              <option value="">All Flags</option>
              <option value="proposals">Has Proposals</option>
              <option value="stale">Stale Digest</option>
              <option value="locked">Locked Fields</option>
            </select>
            {hasActiveFilters && (
              <button type="button" className="sm ghost" onClick={resetFilters}>
                Reset
              </button>
            )}
          </div>

          {/* Dual-Entry Batch Action Toolbar */}
          <div className="row-between">
            <div className="row">
              <button
                type="button"
                className="sm primary"
                disabled={
                  busy || batchCount === 0 || (Boolean(compileHook) && !trusted)
                }
                title={
                  batchCount === 0
                    ? "No target cards available"
                    : compileHook && !trusted
                      ? "Trust pack scripts to run hooks.compile"
                      : compileHook
                        ? `Uses hooks.compile (${compileHook.command})`
                        : "Uses built-in deterministic compiler scaffold"
                }
                onClick={() => void handleCompile()}
              >
                {compileHook ? "Compile Hook" : "Deterministic Compile"} (
                {batchCount})
              </button>
              <button
                type="button"
                className="sm"
                disabled={busy || batchCount === 0}
                onClick={() => void handleLlmGenerate()}
                title={
                  batchCount === 0
                    ? "No target cards available"
                    : settings?.llm.hasEffectiveApiKey
                      ? `Using ${settings.llm.provider}/${settings.llm.model}`
                      : "Configure LLM API key in Settings"
                }
              >
                LLM Generate
              </button>
              <label className="row" style={{ gap: 4, fontSize: 11.5 }}>
                <input
                  type="checkbox"
                  checked={llmDryRun}
                  onChange={(e) => setLlmDryRun(e.target.checked)}
                />
                Dry-run
              </label>
              <button
                type="button"
                className="sm ghost"
                onClick={onOpenSettings}
              >
                LLM Settings
              </button>
            </div>
            <div className="row">
              <button
                type="button"
                className="sm"
                disabled={busy || batchCount === 0}
                onClick={() => void handleExportAgentBatch()}
              >
                Export Agent Batch
              </button>
              <button
                type="button"
                className="sm"
                disabled={busy}
                onClick={() => {
                  setImportError(null);
                  setShowImportModal(true);
                }}
              >
                Import Agent Batch
              </button>
              <button
                type="button"
                className="sm ok"
                disabled={busy || batchCount === 0}
                onClick={() => void handleBatchVerify()}
              >
                Mark Verified
              </button>
              <button
                type="button"
                className="sm primary"
                disabled={busy || cards.length === 0}
                onClick={() => void handleEmitPackCode()}
                title="Emit verified (or selected) drafts into authoring/generated-cards.ts"
              >
                Emit Pack Code
              </button>
            </div>
          </div>

          <div className="row-between muted" style={{ fontSize: 12 }}>
            <span>
              Showing{" "}
              {filteredCards.length === 0
                ? 0
                : `${safePage * pageSize + 1}–${Math.min(
                    filteredCards.length,
                    (safePage + 1) * pageSize,
                  )}`}{" "}
              of {filteredCards.length} matching ({cards.length} total ·{" "}
              {selectedIds.size} selected)
            </span>
            <div className="row">
              <button
                type="button"
                className="sm ghost"
                disabled={pagedCards.length === 0}
                onClick={() =>
                  setSelectedIds((prev) => {
                    const next = new Set(prev);
                    for (const c of pagedCards) next.add(c.card.cardId);
                    return next;
                  })
                }
              >
                Select Page ({pagedCards.length})
              </button>
              <button
                type="button"
                className="sm ghost"
                disabled={filteredCards.length === 0}
                onClick={() =>
                  setSelectedIds(
                    new Set(filteredCards.map((c) => c.card.cardId)),
                  )
                }
              >
                Select All Filtered ({filteredCards.length})
              </button>
              <button
                type="button"
                className="sm ghost"
                disabled={selectedIds.size === 0}
                onClick={() => setSelectedIds(new Set())}
              >
                Clear
              </button>
            </div>
          </div>

          <div className="card-list-scroll">
            <table aria-label="Pack Card Catalog">
              <thead>
                <tr>
                  <th scope="col" style={{ width: 28 }}>
                    <input
                      type="checkbox"
                      aria-label="Toggle Select Current Page"
                      disabled={pagedCards.length === 0}
                      checked={
                        pagedCards.length > 0 &&
                        pagedCards.every((c) => selectedIds.has(c.card.cardId))
                      }
                      onChange={(e) => {
                        setSelectedIds((prev) => {
                          const next = new Set(prev);
                          if (e.target.checked) {
                            for (const c of pagedCards) next.add(c.card.cardId);
                          } else {
                            for (const c of pagedCards)
                              next.delete(c.card.cardId);
                          }
                          return next;
                        });
                      }}
                    />
                  </th>
                  <th scope="col">Card</th>
                  <th scope="col">Type / Color</th>
                  <th scope="col">Status &amp; Flags</th>
                </tr>
              </thead>
              <tbody>
                {pagedCards.map((view, rowIdx) => {
                  const { card, draft, staleDigest } = view;
                  const status: ReviewStatus = draft?.status ?? "unparsed";
                  const locks = draft?.manualOverrides.lockedFields.length ?? 0;
                  const propCount = draft?.pendingProposals?.length ?? 0;
                  return (
                    <tr
                      key={card.cardId}
                      tabIndex={0}
                      aria-selected={card.cardId === activeCardId}
                      className={`selectable ${card.cardId === activeCardId ? "selected" : ""}`}
                      onClick={() => setActiveCardId(card.cardId)}
                      onKeyDown={(e) => {
                        if (e.target !== e.currentTarget) return;
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          setActiveCardId(card.cardId);
                        } else if (
                          e.key === "ArrowDown" &&
                          rowIdx + 1 < pagedCards.length
                        ) {
                          e.preventDefault();
                          setActiveCardId(pagedCards[rowIdx + 1]!.card.cardId);
                          (
                            e.currentTarget
                              .nextElementSibling as HTMLElement | null
                          )?.focus();
                        } else if (e.key === "ArrowUp" && rowIdx > 0) {
                          e.preventDefault();
                          setActiveCardId(pagedCards[rowIdx - 1]!.card.cardId);
                          (
                            e.currentTarget
                              .previousElementSibling as HTMLElement | null
                          )?.focus();
                        }
                      }}
                    >
                      <td onClick={(e) => e.stopPropagation()}>
                        <input
                          type="checkbox"
                          aria-label={`Select ${card.cardId}`}
                          checked={selectedIds.has(card.cardId)}
                          onChange={() => toggleSelectCard(card.cardId)}
                        />
                      </td>
                      <td>
                        <div style={{ fontWeight: 600 }}>
                          <span className="mono">{card.cardId}</span>{" "}
                          {card.name.en}
                        </div>
                        <div className="muted" style={{ fontSize: 11.5 }}>
                          {card.setId}
                          {card.cost !== undefined
                            ? ` · Cost ${card.cost}`
                            : ""}
                          {card.level !== undefined
                            ? ` · Lv ${card.level}`
                            : ""}
                        </div>
                      </td>
                      <td>
                        <div>{card.cardType}</div>
                        <div className="muted" style={{ fontSize: 11.5 }}>
                          {card.colors.join(", ")}
                        </div>
                      </td>
                      <td>
                        <div className="row" style={{ gap: 4 }}>
                          <span className={`pill ${statusPillTone(status)}`}>
                            {status}
                          </span>
                          {locks > 0 && (
                            <span
                              className="pill info"
                              title="Locked manual overrides"
                            >
                              lock:{locks}
                            </span>
                          )}
                          {staleDigest && (
                            <span className="pill warn">stale</span>
                          )}
                          {propCount > 0 && (
                            <span className="pill violet">
                              +{propCount} prop
                            </span>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
                {loading && cards.length === 0 && (
                  <tr>
                    <td
                      colSpan={4}
                      className="muted"
                      role="status"
                      aria-live="polite"
                    >
                      Loading pack catalog and authoring drafts...
                    </td>
                  </tr>
                )}
                {!loading && filteredCards.length === 0 && (
                  <tr>
                    <td colSpan={4} className="muted">
                      {cards.length === 0
                        ? "This pack has no cards defined yet."
                        : "No cards match the current filter."}
                      {hasActiveFilters && (
                        <button
                          type="button"
                          className="sm ghost"
                          style={{ marginLeft: 8 }}
                          onClick={resetFilters}
                        >
                          Reset Filters
                        </button>
                      )}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          <nav
            className="row-between muted"
            aria-label="Card catalog pagination"
            style={{ fontSize: 12 }}
          >
            <div className="row">
              <button
                type="button"
                className="sm"
                disabled={safePage === 0}
                onClick={() => setPage(0)}
              >
                First
              </button>
              <button
                type="button"
                className="sm"
                disabled={safePage === 0}
                onClick={() => setPage(Math.max(0, safePage - 1))}
              >
                Prev
              </button>
              <span>
                Page {safePage + 1} / {totalPages}
              </span>
              <button
                type="button"
                className="sm"
                disabled={safePage + 1 >= totalPages}
                onClick={() => setPage(Math.min(totalPages - 1, safePage + 1))}
              >
                Next
              </button>
              <button
                type="button"
                className="sm"
                disabled={safePage + 1 >= totalPages}
                onClick={() => setPage(totalPages - 1)}
              >
                Last
              </button>
            </div>
            <div className="row">
              {activeCardId &&
                !pagedCards.some((c) => c.card.cardId === activeCardId) &&
                filteredCards.some((c) => c.card.cardId === activeCardId) && (
                  <button
                    type="button"
                    className="sm ghost"
                    onClick={jumpToActiveCardPage}
                  >
                    Jump to Active
                  </button>
                )}
              <select
                aria-label="Cards per page"
                style={{ width: 92 }}
                value={pageSize}
                onChange={(e) => {
                  setPageSize(Number(e.target.value));
                  setPage(0);
                }}
              >
                {[25, 50, 100, 200].map((size) => (
                  <option key={size} value={size}>
                    {size} / page
                  </option>
                ))}
              </select>
            </div>
          </nav>
        </div>

        {/* Right Pane: Side-by-Side Card Reviewer */}
        <div className="panel stack">
          {!activeCardView ? (
            <div className="muted" role="status" aria-live="polite">
              {loading && cards.length === 0
                ? "Loading card reviewer..."
                : "Select a card from the list to inspect artwork, localization, and hybrid rules."}
            </div>
          ) : (
            <>
              <div className="row-between">
                <div>
                  <h3 className="panel-title">
                    <span className="mono">{activeCardView.card.cardId}</span>{" "}
                    &mdash; {activeCardView.card.name.en}
                  </h3>
                  <div className="row" style={{ marginTop: 4 }}>
                    <span className="pill">{activeCardView.card.setId}</span>
                    <span className="pill">{activeCardView.card.cardType}</span>
                    <span
                      className={`pill ${activeCardView.staleDigest ? "warn" : "ok"}`}
                    >
                      SHA-256: {activeCardView.currentDigest.slice(0, 12)}
                      {activeCardView.staleDigest ? " (STALE)" : ""}
                    </span>
                    <span className="muted mono">
                      {activeCardView.cardFile}
                    </span>
                  </div>
                </div>
                <button
                  type="button"
                  className="sm"
                  disabled={busy || !trusted}
                  title={
                    !trusted
                      ? "Trust pack scripts to run card tests"
                      : "Run targeted tests for this card"
                  }
                  onClick={() => void handleRunCardTest()}
                >
                  Run Card Test
                </button>
              </div>

              {/* Art Preview (with crisp Text Card fallback) + Localization Editor */}
              <div className="card-preview-layout">
                <div className="card-art-frame">
                  {failedArtKey !==
                  `${packId}:${activeCardView.card.cardId}` ? (
                    <img
                      key={`${packId}:${activeCardView.card.cardId}`}
                      src={`/api/packs/${encodeURIComponent(packId)}/art/${encodeURIComponent(activeCardView.card.cardId)}`}
                      alt={activeCardView.card.name.en}
                      onError={() =>
                        setFailedArtKey(
                          `${packId}:${activeCardView.card.cardId}`,
                        )
                      }
                    />
                  ) : (
                    <div className="text-card-fallback">
                      <div className="text-card-header">
                        <div>
                          <div className="text-card-name">
                            {activeCardView.card.name.en}
                          </div>
                          <div
                            className="muted mono"
                            style={{ fontSize: 10.5 }}
                          >
                            {activeCardView.card.cardId} &middot;{" "}
                            {activeCardView.card.cardType}
                          </div>
                        </div>
                        <span className="pill info">
                          C{activeCardView.card.cost ?? "-"}
                        </span>
                      </div>
                      <div className="row" style={{ gap: 4 }}>
                        {activeCardView.card.colors.map((c) => (
                          <span key={c} className="pill">
                            {c}
                          </span>
                        ))}
                        {activeCardView.card.keywords.map((k) => (
                          <span key={k} className="pill violet">
                            {k}
                          </span>
                        ))}
                      </div>
                      <div className="text-card-body">
                        {activeCardView.card.text?.en || "(No rules text)"}
                      </div>
                      <div className="text-card-footer">
                        <span className="muted">
                          {activeCardView.card.traits.join(" / ") || "—"}
                        </span>
                        <span className="mono">
                          {Object.entries(activeCardView.card.stats)
                            .map(([k, v]) => `${k.toUpperCase()}:${v}`)
                            .join(" ")}
                        </span>
                      </div>
                    </div>
                  )}
                </div>

                {/* Localization Editor */}
                <div className="stack" style={{ gap: 8 }}>
                  <div className="row-between">
                    <strong style={{ fontSize: 12.5 }}>
                      EN / JA / ZH Localization
                    </strong>
                    <button
                      type="button"
                      className="sm"
                      disabled={
                        busy ||
                        !packId ||
                        !activeCardView ||
                        detail?.summary.packId !== packId
                      }
                      onClick={() => void handleSaveLocalization()}
                    >
                      Save Card Text
                    </button>
                  </div>
                  <div className="grid-3" style={{ gap: 6 }}>
                    <div className="field">
                      <label htmlFor="card-loc-name-en">Name (EN)</label>
                      <input
                        id="card-loc-name-en"
                        type="text"
                        value={locNameEn}
                        disabled={busy}
                        onChange={(e) => {
                          setLocDirty(true);
                          setLocNameEn(e.target.value);
                        }}
                      />
                    </div>
                    <div className="field">
                      <label htmlFor="card-loc-name-ja">Name (JA)</label>
                      <input
                        id="card-loc-name-ja"
                        type="text"
                        value={locNameJa}
                        disabled={busy}
                        onChange={(e) => {
                          setLocDirty(true);
                          setLocNameJa(e.target.value);
                        }}
                      />
                    </div>
                    <div className="field">
                      <label htmlFor="card-loc-name-zh">Name (ZH)</label>
                      <input
                        id="card-loc-name-zh"
                        type="text"
                        value={locNameZh}
                        disabled={busy}
                        onChange={(e) => {
                          setLocDirty(true);
                          setLocNameZh(e.target.value);
                        }}
                      />
                    </div>
                  </div>
                  <div className="field">
                    <label htmlFor="card-loc-text-en">Printed Text (EN)</label>
                    <textarea
                      id="card-loc-text-en"
                      rows={2}
                      value={locTextEn}
                      disabled={busy}
                      onChange={(e) => {
                        setLocDirty(true);
                        setLocTextEn(e.target.value);
                      }}
                    />
                  </div>
                  <div className="grid-2" style={{ gap: 6 }}>
                    <div className="field">
                      <label htmlFor="card-loc-text-ja">Text (JA)</label>
                      <textarea
                        id="card-loc-text-ja"
                        rows={2}
                        value={locTextJa}
                        disabled={busy}
                        onChange={(e) => {
                          setLocDirty(true);
                          setLocTextJa(e.target.value);
                        }}
                      />
                    </div>
                    <div className="field">
                      <label htmlFor="card-loc-text-zh">Text (ZH)</label>
                      <textarea
                        id="card-loc-text-zh"
                        rows={2}
                        value={locTextZh}
                        disabled={busy}
                        onChange={(e) => {
                          setLocDirty(true);
                          setLocTextZh(e.target.value);
                        }}
                      />
                    </div>
                  </div>
                </div>
              </div>

              {/* Pending Proposals Diff Viewer */}
              {activeCardView.draft?.pendingProposals &&
                activeCardView.draft.pendingProposals.length > 0 && (
                  <div className="proposal-box stack" style={{ gap: 8 }}>
                    <strong style={{ color: "var(--warn)" }}>
                      Pending Proposals (
                      {activeCardView.draft.pendingProposals.length}) &mdash;
                      Protected by manualOverrides
                    </strong>
                    {activeCardView.draft.pendingProposals.map((prop, idx) => (
                      <div
                        key={idx}
                        className="panel stack"
                        style={{ padding: 10, gap: 6 }}
                      >
                        <div className="row-between">
                          <span className="pill violet">
                            Source: {prop.source} ({prop.createdAt.slice(0, 19)}
                            )
                          </span>
                          <div className="row">
                            <button
                              type="button"
                              className="sm ok"
                              disabled={
                                busy ||
                                !packId ||
                                !activeCardView ||
                                detail?.summary.packId !== packId
                              }
                              onClick={() =>
                                void handleResolveProposal(idx, "accept")
                              }
                            >
                              Accept Proposal
                            </button>
                            <button
                              type="button"
                              className="sm danger"
                              disabled={
                                busy ||
                                !packId ||
                                !activeCardView ||
                                detail?.summary.packId !== packId
                              }
                              onClick={() =>
                                void handleResolveProposal(idx, "dismiss")
                              }
                            >
                              Dismiss
                            </button>
                          </div>
                        </div>
                        <div>
                          Status:{" "}
                          <span className="mono">
                            {activeCardView.draft?.status ?? "unparsed"} &rarr;{" "}
                            {prop.status ?? "(unchanged)"}
                          </span>{" "}
                          · Mode:{" "}
                          <span className="mono">
                            {activeCardView.draft?.engineMode ?? "declarative"}{" "}
                            &rarr; {prop.engineMode ?? "(unchanged)"}
                          </span>{" "}
                          · Digest{" "}
                          <span className="mono">
                            {prop.sourceDigest?.slice(0, 12) ?? "—"}
                          </span>
                        </div>
                        {prop.unparsedClauses?.map((clause, i) => (
                          <div key={i}>Unparsed: {clause}</div>
                        ))}
                        {prop.notes && (
                          <div className="muted">{prop.notes}</div>
                        )}
                        {prop.declarativeSpec !== undefined && (
                          <div className="grid-2" style={{ gap: 6 }}>
                            <div>
                              <div className="muted" style={{ fontSize: 11 }}>
                                Current Spec
                              </div>
                              <div
                                className="console"
                                style={{ maxHeight: 120 }}
                              >
                                {JSON.stringify(
                                  activeCardView.draft?.declarativeSpec ?? null,
                                  null,
                                  2,
                                )}
                              </div>
                            </div>
                            <div>
                              <div className="muted" style={{ fontSize: 11 }}>
                                Proposed Spec
                              </div>
                              <div
                                className="console"
                                style={{ maxHeight: 120 }}
                              >
                                {JSON.stringify(prop.declarativeSpec, null, 2)}
                              </div>
                            </div>
                          </div>
                        )}
                        {prop.scriptSnippet && (
                          <div className="grid-2" style={{ gap: 6 }}>
                            <div>
                              <div className="muted" style={{ fontSize: 11 }}>
                                Current Script
                              </div>
                              <div
                                className="console"
                                style={{ maxHeight: 120 }}
                              >
                                {activeCardView.draft?.scriptSnippet ||
                                  "(none)"}
                              </div>
                            </div>
                            <div>
                              <div className="muted" style={{ fontSize: 11 }}>
                                Proposed Script
                              </div>
                              <div
                                className="console"
                                style={{ maxHeight: 120 }}
                              >
                                {prop.scriptSnippet}
                              </div>
                            </div>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}

              {/* Hybrid Rules Editor + manualOverrides Lock Toggles */}
              <div className="stack" style={{ gap: 8 }}>
                <div className="row-between">
                  <div className="row" style={{ gap: 10 }}>
                    <strong style={{ fontSize: 13 }}>
                      Hybrid Rules Authoring
                    </strong>
                    {activeCardView.staleDigest && (
                      <label className="row" style={{ gap: 4, fontSize: 12 }}>
                        <input
                          type="checkbox"
                          disabled={busy}
                          checked={ackSourceChange}
                          onChange={(e) => setAckSourceChange(e.target.checked)}
                        />
                        Acknowledge Source Change
                      </label>
                    )}
                  </div>
                  <div className="row">
                    <button
                      type="button"
                      className="sm"
                      disabled={busy || (Boolean(compileHook) && !trusted)}
                      title={
                        compileHook && !trusted
                          ? "Trust pack scripts to run hooks.compile"
                          : compileHook
                            ? `Uses hooks.compile (${compileHook.command})`
                            : "Compile this card with deterministic fallback"
                      }
                      onClick={() =>
                        void handleCompile([activeCardView.card.cardId])
                      }
                    >
                      Compile Card
                    </button>
                    <button
                      type="button"
                      className="sm"
                      disabled={busy}
                      onClick={() =>
                        void handleLlmGenerate([activeCardView.card.cardId])
                      }
                    >
                      LLM Draft Card
                    </button>
                    <button
                      type="button"
                      className="sm primary"
                      disabled={
                        busy ||
                        !packId ||
                        !activeCardView ||
                        detail?.summary.packId !== packId
                      }
                      onClick={() => void handleSaveDraft()}
                    >
                      Save Draft
                    </button>
                  </div>
                </div>

                <div className="grid-2">
                  <div className="field">
                    <label htmlFor="card-draft-status">Review Status</label>
                    <select
                      id="card-draft-status"
                      value={draftStatus}
                      disabled={busy}
                      onChange={(e) => {
                        markDirty("status");
                        setDraftStatus(e.target.value as ReviewStatus);
                      }}
                    >
                      {ALL_STATUSES.map((st) => (
                        <option key={st} value={st}>
                          {st}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="field">
                    <label htmlFor="card-engine-mode">Engine Mode</label>
                    <select
                      id="card-engine-mode"
                      value={engineMode}
                      disabled={busy}
                      onChange={(e) => {
                        markDirty("engineMode");
                        setEngineMode(
                          e.target.value as "declarative" | "script" | "hybrid",
                        );
                      }}
                    >
                      <option value="declarative">declarative</option>
                      <option value="hybrid">hybrid</option>
                      <option value="script">script</option>
                    </select>
                  </div>
                </div>

                <div
                  className="row"
                  style={{ gap: 10 }}
                  role="group"
                  aria-label="Manual override field locks"
                >
                  <span className="muted" style={{ fontSize: 12 }}>
                    manualOverrides Locks:
                  </span>
                  {LOCKABLE_FIELDS.map((field) => (
                    <label
                      key={field}
                      className="row"
                      style={{ gap: 4, fontSize: 12 }}
                    >
                      <input
                        type="checkbox"
                        checked={lockedFields.includes(field)}
                        disabled={busy}
                        onChange={() => toggleLockField(field)}
                      />
                      <span className="mono">{field}</span>
                    </label>
                  ))}
                </div>

                <div className="field">
                  <label htmlFor="card-declarative-spec">
                    Declarative Spec (JSON)
                  </label>
                  <textarea
                    id="card-declarative-spec"
                    className="code"
                    rows={8}
                    value={specJson}
                    disabled={busy}
                    onChange={(e) => {
                      markDirty("declarativeSpec");
                      setSpecJson(e.target.value);
                    }}
                  />
                </div>

                <div className="field">
                  <label htmlFor="card-script-snippet">
                    TypeScript Script Escape Hatch
                  </label>
                  <textarea
                    id="card-script-snippet"
                    className="code"
                    rows={5}
                    placeholder="// Optional custom TypeScript handler snippet when declarativeSpec is insufficient"
                    value={scriptSnippet}
                    disabled={busy}
                    onChange={(e) => {
                      markDirty("scriptSnippet");
                      setScriptSnippet(e.target.value);
                    }}
                  />
                </div>

                <div className="field">
                  <label htmlFor="card-review-notes">Review Notes</label>
                  <input
                    id="card-review-notes"
                    type="text"
                    value={reviewNotes}
                    disabled={busy}
                    onChange={(e) => {
                      markDirty("reviewNotes");
                      setReviewNotes(e.target.value);
                    }}
                    placeholder="Edge-case timing notes, QA status, etc."
                  />
                </div>
              </div>

              {llmPreview && (
                <div className="stack" style={{ gap: 4 }}>
                  <strong style={{ fontSize: 12.5 }}>
                    LLM Dry-Run Preview
                  </strong>
                  <div
                    className="console"
                    tabIndex={0}
                    role="region"
                    aria-label="LLM Dry-Run Preview"
                  >
                    {llmPreview}
                  </div>
                </div>
              )}

              {cardTestResult && (
                <div className="stack" style={{ gap: 6 }}>
                  <div className="row-between">
                    <span className="mono">{cardTestResult.command}</span>
                    <span
                      role="status"
                      aria-live="polite"
                      className={`pill ${cardTestResult.passed ? "ok" : "error"}`}
                    >
                      {cardTestResult.passed ? "PASSED" : "FAILED"} (
                      {cardTestResult.durationMs}ms)
                    </span>
                  </div>
                  <div
                    className="console"
                    tabIndex={0}
                    role="region"
                    aria-label="Card Test Output"
                  >
                    {[cardTestResult.stdout, cardTestResult.stderr]
                      .filter(Boolean)
                      .join("\n") || "(no output)"}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {/* Emit Pack Code Preview Modal */}
      {emitResult && (
        <div className="modal-backdrop" onClick={() => setEmitResult(null)}>
          <div
            ref={emitDialogRef}
            className="modal stack"
            role="dialog"
            aria-modal="true"
            aria-labelledby="emit-modal-title"
            tabIndex={-1}
            style={{ maxWidth: 720 }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="row-between">
              <h3 id="emit-modal-title" className="panel-title">
                Emitted Pack Code Artifact
              </h3>
              <button
                ref={emitCloseRef}
                type="button"
                className="sm ghost"
                onClick={() => setEmitResult(null)}
              >
                Close
              </button>
            </div>
            <div className="row">
              <span className="pill ok">Emitted: {emitResult.cardCount}</span>
              <span className="pill">
                Skipped: {emitResult.skippedCardIds.length}
              </span>
              <span className="muted mono">{emitResult.outputPath}</span>
            </div>
            <div
              className="console"
              tabIndex={0}
              role="region"
              aria-label="Emitted Pack Code Preview"
              style={{ maxHeight: 400 }}
            >
              {emitResult.preview}
            </div>
          </div>
        </div>
      )}

      {/* Agent Batch Import Modal */}
      {showImportModal && (
        <div
          className="modal-backdrop"
          onClick={() => {
            if (!busy) {
              setShowImportModal(false);
              setImportError(null);
            }
          }}
        >
          <div
            ref={importDialogRef}
            className="modal stack"
            role="dialog"
            aria-modal="true"
            aria-labelledby="import-modal-title"
            tabIndex={-1}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="row-between">
              <h3 id="import-modal-title" className="panel-title">
                Import Agent Collaboration Batch
              </h3>
              <button
                type="button"
                className="sm ghost"
                disabled={busy}
                onClick={() => {
                  setShowImportModal(false);
                  setImportError(null);
                }}
              >
                Close
              </button>
            </div>
            <div className="muted">
              Import an edited batch file from{" "}
              <span className="mono">authoring/agent-batches/</span> or paste
              Agent JSON directly. Locked fields remain protected and become{" "}
              <span className="mono">pendingProposals</span>.
            </div>
            {importError && (
              <div className="banner error" role="alert">
                {importError}
              </div>
            )}
            <div className="field">
              <label htmlFor="import-batch-select">Existing Batch File</label>
              <select
                ref={importSelectRef}
                id="import-batch-select"
                value={importBatchId}
                onChange={(e) => {
                  setImportBatchId(e.target.value);
                  setImportError(null);
                }}
              >
                <option value="">Select exported batch...</option>
                {batches.map((b) => (
                  <option key={b.batchId} value={b.batchId}>
                    {b.batchId} ({b.cardCount} cards)
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="import-batch-json">
                Or Paste Reviewed Agent JSON Payload
              </label>
              <textarea
                id="import-batch-json"
                className="code"
                rows={10}
                placeholder='{"items": [{"cardId": "CARD-001", "engineMode": "declarative", "declarativeSpec": {}}]}'
                value={importJsonText}
                onChange={(e) => {
                  setImportJsonText(e.target.value);
                  setImportError(null);
                }}
              />
            </div>
            {importPreview && (
              <div
                role="status"
                aria-live="polite"
                className={`banner ${importPreview.valid ? "info" : "warn"}`}
                style={{ fontSize: 12 }}
              >
                {importPreview.valid
                  ? `Preview: ${importPreview.total} item(s) — ${importPreview.lockedOrVerified} targeting locked/verified cards (will queue pendingProposals)${importPreview.unknown > 0 ? `, ${importPreview.unknown} unknown cardId(s)` : ""}.`
                  : `JSON preview invalid: ${importPreview.error}`}
              </div>
            )}
            <div className="row-between">
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setShowImportModal(false);
                  setImportError(null);
                }}
              >
                Cancel
              </button>
              <button
                type="button"
                className="primary"
                disabled={
                  busy ||
                  (!importBatchId && !importJsonText.trim()) ||
                  Boolean(
                    importJsonText.trim() &&
                    importPreview &&
                    !importPreview.valid,
                  )
                }
                onClick={() => void handleImportAgentBatch()}
              >
                Import into drafts.json
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
