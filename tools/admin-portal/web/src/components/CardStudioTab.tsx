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
import { studioApi, subscribeToJobStream } from "../api.js";

type Props = {
  packId: string | null;
  settings: PublicStudioSettings | null;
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

export function CardStudioTab({ packId, settings, onOpenSettings }: Props) {
  const [detail, setDetail] = useState<PackDetail | null>(null);
  const [cards, setCards] = useState<DraftCardView[]>([]);
  const [inbox, setInbox] = useState<InboxScanResult | null>(null);
  const [audit, setAudit] = useState<PackAuditReport | null>(null);
  const [batches, setBatches] = useState<AgentBatchSummary[]>([]);

  // Filters & Selection
  const [query, setQuery] = useState("");
  const [setFilter, setSetFilter] = useState("");
  const [typeFilter, setTypeFilter] = useState("");
  const [colorFilter, setColorFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState<"" | ReviewStatus>("");
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [activeCardId, setActiveCardId] = useState<string | null>(null);

  // Inbox & Plugin Fetch Bar
  const [dragging, setDragging] = useState(false);
  const [fetchSetsInput, setFetchSetsInput] = useState("");
  const [fetchWithArt, setFetchWithArt] = useState(false);
  const [hookJob, setHookJob] = useState<JobRecord | null>(null);
  const [hookLog, setHookLog] = useState("");
  const hookUnsubRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      hookUnsubRef.current?.();
      hookUnsubRef.current = null;
    };
  }, []);

  // Active Card Artwork fallback
  const [artFailed, setArtFailed] = useState(false);

  // Localization Editor State
  const [locNameEn, setLocNameEn] = useState("");
  const [locNameJa, setLocNameJa] = useState("");
  const [locNameZh, setLocNameZh] = useState("");
  const [locTextEn, setLocTextEn] = useState("");
  const [locTextJa, setLocTextJa] = useState("");
  const [locTextZh, setLocTextZh] = useState("");

  // Hybrid Draft Editor State
  const [draftStatus, setDraftStatus] = useState<ReviewStatus>("draft");
  const [engineMode, setEngineMode] = useState<"declarative" | "script" | "hybrid">(
    "declarative",
  );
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
  const [llmDryRun, setLlmDryRun] = useState(false);
  const [llmPreview, setLlmPreview] = useState<string | null>(null);

  const [busy, setBusy] = useState(false);
  const [banner, setBanner] = useState<{
    kind: "ok" | "error" | "warn";
    text: string;
  } | null>(null);

  const loadAll = async (targetPackId: string) => {
    setBusy(true);
    setBanner(null);
    try {
      const [packDetail, draftData, inboxData, batchData] = await Promise.all([
        studioApi.getPackDetail(targetPackId),
        studioApi.getDrafts(targetPackId),
        studioApi.scanInbox(targetPackId),
        studioApi.listAgentBatches(targetPackId),
      ]);
      setDetail(packDetail);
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
      if (supported.length > 0 && !fetchSetsInput) {
        setFetchSetsInput(supported[0] ?? "");
      }
      const auditReport = await studioApi.runPackAudit(targetPackId);
      setAudit(auditReport);
    } catch (err) {
      setBanner({
        kind: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (packId) {
      setAudit(null);
      setHookJob(null);
      setHookLog("");
      setCardTestResult(null);
      setLlmPreview(null);
      void loadAll(packId);
    } else {
      setDetail(null);
      setCards([]);
    }
  }, [packId]);

  const activeCardView = useMemo(
    () => cards.find((c) => c.card.cardId === activeCardId) ?? null,
    [cards, activeCardId],
  );

  // Sync editors whenever activeCardView changes
  useEffect(() => {
    setArtFailed(false);
    setCardTestResult(null);
    setLlmPreview(null);
    if (!activeCardView) return;
    const { card, draft } = activeCardView;
    setLocNameEn(card.name.en ?? "");
    setLocNameJa(card.name.ja ?? "");
    setLocNameZh(card.name.zh ?? "");
    setLocTextEn(card.text?.en ?? "");
    setLocTextJa(card.text?.ja ?? "");
    setLocTextZh(card.text?.zh ?? "");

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
    setLocksDirty(false);
  }, [activeCardView]);

  const filteredCards = useMemo(() => {
    const q = query.trim().toLowerCase();
    return cards.filter((view) => {
      const { card, draft } = view;
      if (setFilter && card.setId !== setFilter) return false;
      if (typeFilter && card.cardType !== typeFilter) return false;
      if (colorFilter && !card.colors.includes(colorFilter)) return false;
      const effStatus: ReviewStatus = draft?.status ?? "unparsed";
      if (statusFilter && effStatus !== statusFilter) return false;
      if (q) {
        const hay = [
          card.cardId,
          card.setId,
          card.name.en,
          card.name.ja ?? "",
          card.name.zh ?? "",
          card.text?.en ?? "",
          ...card.traits,
          ...card.keywords,
        ]
          .join(" ")
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [cards, query, setFilter, typeFilter, colorFilter, statusFilter]);

  const targetBatchIds = (): string[] => {
    if (selectedIds.size > 0) return Array.from(selectedIds);
    if (activeCardId) return [activeCardId];
    return filteredCards.map((c) => c.card.cardId);
  };

  const refreshDraftsAndAudit = async () => {
    if (!packId) return;
    const [draftData, auditReport, batchData] = await Promise.all([
      studioApi.getDrafts(packId),
      studioApi.runPackAudit(packId),
      studioApi.listAgentBatches(packId),
    ]);
    setCards(draftData.cards);
    setAudit(auditReport);
    setBatches(batchData.batches);
  };

  const handleFilesUpload = async (fileList: FileList | null) => {
    if (!packId || !fileList || fileList.length === 0) return;
    setBanner(null);
    try {
      let lastScan: InboxScanResult | null = null;
      for (const file of Array.from(fileList)) {
        const base64 = await readFileAsBase64(file);
        const res = await studioApi.uploadInboxFile(packId, {
          filename: file.name,
          contentBase64: base64,
        });
        lastScan = res.scan;
      }
      if (lastScan) setInbox(lastScan);
      setBanner({
        kind: "ok",
        text: `Uploaded ${fileList.length} file(s) into pack inbox.`,
      });
    } catch (err) {
      setBanner({
        kind: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragging(false);
    void handleFilesUpload(e.dataTransfer.files);
  };

  const watchHookJob = (job: JobRecord) => {
    hookUnsubRef.current?.();
    hookUnsubRef.current = null;
    setHookJob(job);
    setHookLog(job.output);
    hookUnsubRef.current = subscribeToJobStream(job.jobId, {
      onSnapshot: (snap) => setHookLog(snap.output),
      onChunk: (chunk) => setHookLog((prev) => prev + chunk),
      onDone: (done) => {
        setHookJob((prev) =>
          prev ? { ...prev, status: done.status, exitCode: done.exitCode } : null,
        );
        if (packId) void loadAll(packId);
      },
    });
  };

  const handleRunFetch = async (checkUpdates = false) => {
    if (!packId) return;
    setBanner(null);
    try {
      const sets = fetchSetsInput
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const job = await studioApi.runFetchHook(packId, {
        ...(sets.length > 0 ? { sets } : {}),
        withArt: fetchWithArt,
        checkUpdates,
      });
      watchHookJob(job);
    } catch (err) {
      setBanner({
        kind: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleRunArtExtract = async () => {
    if (!packId) return;
    setBanner(null);
    try {
      const job = await studioApi.runArtExtractHook(packId, {});
      watchHookJob(job);
    } catch (err) {
      setBanner({
        kind: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleCompile = async (cardIds?: string[]) => {
    if (!packId) return;
    setBusy(true);
    setBanner(null);
    try {
      const ids = cardIds ?? targetBatchIds();
      const res = await studioApi.compileCards(packId, { cardIds: ids });
      await refreshDraftsAndAudit();
      setBanner({
        kind: res.exitCode === 0 ? "ok" : "error",
        text: `Compile (${res.mode}): ${res.updatedCount} updated, ${res.proposedCount} queued as pendingProposals (locked).`,
      });
    } catch (err) {
      setBanner({
        kind: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusy(false);
    }
  };

  const handleLlmGenerate = async (cardIds?: string[]) => {
    if (!packId) return;
    setBusy(true);
    setBanner(null);
    setLlmPreview(null);
    try {
      const ids = cardIds ?? targetBatchIds();
      const res = await studioApi.llmGenerate(packId, {
        cardIds: ids,
        dryRun: llmDryRun,
      });
      if (llmDryRun) {
        setLlmPreview(JSON.stringify(res.outcomes, null, 2));
        setBanner({
          kind: "ok",
          text: `LLM dry-run generated ${res.outcomes.length} preview(s) via ${res.provider}/${res.model}.`,
        });
      } else {
        await refreshDraftsAndAudit();
        const updated = res.outcomes.filter((o) => o.action === "updated").length;
        const proposed = res.outcomes.filter((o) => o.action === "proposed").length;
        setBanner({
          kind: "ok",
          text: `LLM (${res.provider}/${res.model}): ${updated} updated, ${proposed} queued as pendingProposals.`,
        });
      }
    } catch (err) {
      setBanner({
        kind: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusy(false);
    }
  };

  const handleExportAgentBatch = async () => {
    if (!packId) return;
    setBusy(true);
    setBanner(null);
    try {
      const ids = targetBatchIds();
      const res = await studioApi.exportAgentBatch(packId, { cardIds: ids });
      await refreshDraftsAndAudit();
      setImportBatchId(res.batchId);
      setBanner({
        kind: "ok",
        text: `Exported Agent Batch ${res.batchId} (${res.cardCount} cards) -> ${res.jsonPath}`,
      });
    } catch (err) {
      setBanner({
        kind: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusy(false);
    }
  };

  const handleImportAgentBatch = async () => {
    if (!packId) return;
    setBusy(true);
    setBanner(null);
    try {
      let payload: { batchId?: string; items?: AgentBatchImportEntry[] };
      if (importJsonText.trim()) {
        const parsed = JSON.parse(importJsonText) as
          | AgentBatchImportEntry[]
          | { items: AgentBatchImportEntry[] };
        payload = {
          items: Array.isArray(parsed) ? parsed : parsed.items,
        };
      } else {
        payload = { batchId: importBatchId };
      }
      const res = await studioApi.importAgentBatch(packId, payload);
      await refreshDraftsAndAudit();
      setShowImportModal(false);
      setImportJsonText("");
      setBanner({
        kind: "ok",
        text: `Agent Batch imported: ${res.applied.length} applied, ${res.proposed.length} queued as pendingProposals, ${res.skipped.length} skipped.`,
      });
    } catch (err) {
      setBanner({
        kind: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusy(false);
    }
  };

  const handleBatchVerify = async () => {
    if (!packId) return;
    const ids = targetBatchIds();
    if (ids.length === 0) return;
    setBusy(true);
    setBanner(null);
    try {
      for (const id of ids) {
        await studioApi.saveDraft(packId, id, { status: "verified" });
      }
      await refreshDraftsAndAudit();
      setBanner({
        kind: "ok",
        text: `Marked ${ids.length} card(s) as verified (status locked).`,
      });
    } catch (err) {
      setBanner({
        kind: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusy(false);
    }
  };

  const handleEmitPackCode = async () => {
    if (!packId) return;
    setBusy(true);
    setBanner(null);
    try {
      const payload =
        selectedIds.size > 0
          ? { cardIds: Array.from(selectedIds) }
          : { includeDrafts: false };
      const res = await studioApi.emitPackCode(packId, payload);
      setEmitResult(res);
      setBanner({
        kind: "ok",
        text: `Emitted ${res.cardCount} card draft(s) -> ${res.outputPath}`,
      });
    } catch (err) {
      setBanner({
        kind: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusy(false);
    }
  };

  const handleSaveLocalization = async () => {
    if (!packId || !activeCardView) return;
    setBusy(true);
    setBanner(null);
    try {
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
      await studioApi.updateCard(packId, activeCardView.card.cardId, {
        name,
        ...(text !== undefined ? { text } : {}),
      });
      await refreshDraftsAndAudit();
      setBanner({
        kind: "ok",
        text: `Saved EN/JA/ZH metadata for ${activeCardView.card.cardId} and refreshed SHA-256 digest.`,
      });
    } catch (err) {
      setBanner({
        kind: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusy(false);
    }
  };

  const handleSaveDraft = async () => {
    if (!packId || !activeCardView) return;
    setBusy(true);
    setBanner(null);
    try {
      const parsedSpec = specJson.trim()
        ? (JSON.parse(specJson) as Record<string, unknown>)
        : null;
      const payload: Record<string, unknown> = {
        status: draftStatus,
        engineMode,
        declarativeSpec: parsedSpec,
        scriptSnippet,
        reviewNotes,
      };
      // Only send explicit lockedFields when the user intentionally toggled lock checkboxes;
      // otherwise let server autoLockEdited preserve & lock human-edited fields automatically.
      if (locksDirty) {
        payload.lockedFields = lockedFields;
      }
      const savedDraft = await studioApi.saveDraft(
        packId,
        activeCardView.card.cardId,
        payload,
      );
      setLockedFields(savedDraft.manualOverrides.lockedFields);
      setLocksDirty(false);
      await refreshDraftsAndAudit();
      setBanner({
        kind: "ok",
        text: `Saved draft for ${activeCardView.card.cardId} (locks: ${savedDraft.manualOverrides.lockedFields.join(", ") || "none"}).`,
      });
    } catch (err) {
      setBanner({
        kind: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusy(false);
    }
  };

  const handleResolveProposal = async (
    index: number,
    action: "accept" | "dismiss",
  ) => {
    if (!packId || !activeCardView) return;
    setBusy(true);
    setBanner(null);
    try {
      const payload: Record<string, unknown> =
        action === "accept"
          ? { acceptProposalIndex: index }
          : { dismissProposalIndex: index };
      if (locksDirty) {
        payload.lockedFields = lockedFields;
      }
      await studioApi.saveDraft(packId, activeCardView.card.cardId, payload);
      setLocksDirty(false);
      await refreshDraftsAndAudit();
      setBanner({
        kind: "ok",
        text:
          action === "accept"
            ? "Accepted pending proposal into active draft."
            : "Dismissed pending proposal.",
      });
    } catch (err) {
      setBanner({
        kind: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusy(false);
    }
  };

  const handleRunCardTest = async () => {
    if (!packId || !activeCardView) return;
    setBusy(true);
    setCardTestResult(null);
    try {
      const res = await studioApi.runCardTest(
        packId,
        activeCardView.card.cardId,
      );
      setCardTestResult(res);
    } catch (err) {
      setBanner({
        kind: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusy(false);
    }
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

  const fetchHook = detail?.summary.studioConfig?.hooks?.fetch;
  const artExtractHook = detail?.summary.studioConfig?.hooks?.artExtract;

  return (
    <div className="stack">
      {banner && <div className={`banner ${banner.kind}`}>{banner.text}</div>}

      {/* Top Workflow Bar: Inbox + Plugin Hooks + Audit Badges */}
      <div className="grid-3">
        <div className="panel stack" style={{ gap: 8 }}>
          <div className="row-between">
            <h3 className="panel-title">Card Inbox ({inbox?.files.length ?? 0})</h3>
            <button
              className="sm"
              onClick={() =>
                void studioApi.scanInbox(packId).then((r) => setInbox(r))
              }
            >
              Scan
            </button>
          </div>
          <div
            className={`dropzone ${dragging ? "dragging" : ""}`}
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={onDrop}
          >
            <div style={{ marginBottom: 6 }}>
              Drop JSON / PDF / image files into pack inbox
            </div>
            <input
              type="file"
              multiple
              onChange={(e) => void handleFilesUpload(e.target.files)}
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
            <span className={`pill ${fetchHook ? "ok" : ""}`}>
              {fetchHook ? "studio.config.json" : "No fetch hook"}
            </span>
          </div>
          <div className="row">
            {fetchHook?.supportedSets && fetchHook.supportedSets.length > 0 ? (
              <select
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
                disabled={!fetchHook}
              />
              withArt
            </label>
          </div>
          <div className="row">
            <button
              className="sm primary"
              disabled={!fetchHook}
              onClick={() => void handleRunFetch(false)}
            >
              Fetch Set
            </button>
            <button
              className="sm"
              disabled={!fetchHook || fetchHook.supportsCheckUpdates === false}
              onClick={() => void handleRunFetch(true)}
            >
              Check Updates
            </button>
            <button
              className="sm"
              disabled={!artExtractHook}
              onClick={() => void handleRunArtExtract()}
            >
              Extract PDF Art
            </button>
          </div>
          {hookJob && (
            <div className="console" style={{ maxHeight: 80 }}>
              {hookLog}
            </div>
          )}
        </div>

        <div className="panel stack" style={{ gap: 8 }}>
          <div className="row-between">
            <h3 className="panel-title">Pack Audit Summary</h3>
            <button
              className="sm"
              onClick={() =>
                void studioApi.runPackAudit(packId).then((r) => setAudit(r))
              }
            >
              Run Audit
            </button>
          </div>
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
                <span className="pill warn">
                  Stale Digest: {audit.staleDigestCards.length}
                </span>
              )}
              {audit.pendingProposalCards.length > 0 && (
                <span className="pill violet">
                  Proposals: {audit.pendingProposalCards.length}
                </span>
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
            <div className="muted">Loading audit...</div>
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
              placeholder="Search ID, name (EN/JA/ZH), text, traits, keywords..."
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              style={{ flex: 2, minWidth: 160 }}
            />
            <select
              style={{ width: 110 }}
              value={setFilter}
              onChange={(e) => setSetFilter(e.target.value)}
            >
              <option value="">All Sets</option>
              {(detail?.sets ?? []).map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
            <select
              style={{ width: 110 }}
              value={typeFilter}
              onChange={(e) => setTypeFilter(e.target.value)}
            >
              <option value="">All Types</option>
              {(detail?.cardTypes ?? []).map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
            <select
              style={{ width: 110 }}
              value={colorFilter}
              onChange={(e) => setColorFilter(e.target.value)}
            >
              <option value="">All Colors</option>
              {(detail?.colors ?? []).map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
            <select
              style={{ width: 125 }}
              value={statusFilter}
              onChange={(e) =>
                setStatusFilter(e.target.value as "" | ReviewStatus)
              }
            >
              <option value="">All Statuses</option>
              {ALL_STATUSES.map((st) => (
                <option key={st} value={st}>
                  {st}
                </option>
              ))}
            </select>
          </div>

          {/* Dual-Entry Batch Action Toolbar */}
          <div className="row-between">
            <div className="row">
              <button
                className="sm primary"
                disabled={busy}
                onClick={() => void handleCompile()}
              >
                Deterministic Compile ({selectedIds.size || (activeCardId ? 1 : filteredCards.length)})
              </button>
              <button
                className="sm"
                disabled={busy}
                onClick={() => void handleLlmGenerate()}
                title={
                  settings?.llm.hasEffectiveApiKey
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
              <button className="sm ghost" onClick={onOpenSettings}>
                LLM Settings
              </button>
            </div>
            <div className="row">
              <button
                className="sm"
                disabled={busy}
                onClick={() => void handleExportAgentBatch()}
              >
                Export Agent Batch
              </button>
              <button
                className="sm"
                onClick={() => setShowImportModal(true)}
              >
                Import Agent Batch
              </button>
              <button
                className="sm ok"
                disabled={busy}
                onClick={() => void handleBatchVerify()}
              >
                Mark Verified
              </button>
              <button
                className="sm primary"
                disabled={busy}
                onClick={() => void handleEmitPackCode()}
                title="Emit verified (or selected) drafts into authoring/generated-cards.ts"
              >
                Emit Pack Code
              </button>
            </div>
          </div>

          <div className="row-between muted" style={{ fontSize: 12 }}>
            <span>
              Showing {filteredCards.length} of {cards.length} cards ({selectedIds.size} selected)
            </span>
            <div className="row">
              <button
                className="sm ghost"
                onClick={() =>
                  setSelectedIds(
                    new Set(filteredCards.map((c) => c.card.cardId)),
                  )
                }
              >
                Select Visible
              </button>
              <button
                className="sm ghost"
                onClick={() => setSelectedIds(new Set())}
              >
                Clear
              </button>
            </div>
          </div>

          <div className="card-list-scroll">
            <table>
              <thead>
                <tr>
                  <th style={{ width: 28 }}></th>
                  <th>Card</th>
                  <th>Type / Color</th>
                  <th>Status &amp; Flags</th>
                </tr>
              </thead>
              <tbody>
                {filteredCards.map((view) => {
                  const { card, draft, staleDigest } = view;
                  const status: ReviewStatus = draft?.status ?? "unparsed";
                  const locks = draft?.manualOverrides.lockedFields.length ?? 0;
                  const propCount = draft?.pendingProposals?.length ?? 0;
                  return (
                    <tr
                      key={card.cardId}
                      className={`selectable ${card.cardId === activeCardId ? "selected" : ""}`}
                      onClick={() => setActiveCardId(card.cardId)}
                    >
                      <td onClick={(e) => e.stopPropagation()}>
                        <input
                          type="checkbox"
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
                          {card.cost !== undefined ? ` · Cost ${card.cost}` : ""}
                          {card.level !== undefined ? ` · Lv ${card.level}` : ""}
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
                            <span className="pill info" title="Locked manual overrides">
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
                {filteredCards.length === 0 && (
                  <tr>
                    <td colSpan={4} className="muted">
                      No cards match the current filter.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>

        {/* Right Pane: Side-by-Side Card Reviewer */}
        <div className="panel stack">
          {!activeCardView ? (
            <div className="muted">
              Select a card from the list to inspect artwork, localization, and
              hybrid rules.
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
                    <span className="muted mono">{activeCardView.cardFile}</span>
                  </div>
                </div>
                <button
                  className="sm"
                  disabled={busy}
                  onClick={() => void handleRunCardTest()}
                >
                  Run Card Test
                </button>
              </div>

              {/* Art Preview (with crisp Text Card fallback) + Localization Editor */}
              <div className="card-preview-layout">
                <div className="card-art-frame">
                  {!artFailed ? (
                    <img
                      key={`${packId}:${activeCardView.card.cardId}`}
                      src={`/api/packs/${encodeURIComponent(packId)}/art/${encodeURIComponent(activeCardView.card.cardId)}`}
                      alt={activeCardView.card.name.en}
                      onError={() => setArtFailed(true)}
                    />
                  ) : (
                    <div className="text-card-fallback">
                      <div className="text-card-header">
                        <div>
                          <div className="text-card-name">
                            {activeCardView.card.name.en}
                          </div>
                          <div className="muted mono" style={{ fontSize: 10.5 }}>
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
                      className="sm"
                      disabled={busy}
                      onClick={() => void handleSaveLocalization()}
                    >
                      Save Card Text
                    </button>
                  </div>
                  <div className="grid-3" style={{ gap: 6 }}>
                    <div className="field">
                      <label>Name (EN)</label>
                      <input
                        type="text"
                        value={locNameEn}
                        onChange={(e) => setLocNameEn(e.target.value)}
                      />
                    </div>
                    <div className="field">
                      <label>Name (JA)</label>
                      <input
                        type="text"
                        value={locNameJa}
                        onChange={(e) => setLocNameJa(e.target.value)}
                      />
                    </div>
                    <div className="field">
                      <label>Name (ZH)</label>
                      <input
                        type="text"
                        value={locNameZh}
                        onChange={(e) => setLocNameZh(e.target.value)}
                      />
                    </div>
                  </div>
                  <div className="field">
                    <label>Printed Text (EN)</label>
                    <textarea
                      rows={2}
                      value={locTextEn}
                      onChange={(e) => setLocTextEn(e.target.value)}
                    />
                  </div>
                  <div className="grid-2" style={{ gap: 6 }}>
                    <div className="field">
                      <label>Text (JA)</label>
                      <textarea
                        rows={2}
                        value={locTextJa}
                        onChange={(e) => setLocTextJa(e.target.value)}
                      />
                    </div>
                    <div className="field">
                      <label>Text (ZH)</label>
                      <textarea
                        rows={2}
                        value={locTextZh}
                        onChange={(e) => setLocTextZh(e.target.value)}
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
                            Source: {prop.source} ({prop.createdAt.slice(0, 19)})
                          </span>
                          <div className="row">
                            <button
                              className="sm ok"
                              disabled={busy}
                              onClick={() =>
                                void handleResolveProposal(idx, "accept")
                              }
                            >
                              Accept Proposal
                            </button>
                            <button
                              className="sm danger"
                              disabled={busy}
                              onClick={() =>
                                void handleResolveProposal(idx, "dismiss")
                              }
                            >
                              Dismiss
                            </button>
                          </div>
                        </div>
                        {prop.notes && (
                          <div className="muted">{prop.notes}</div>
                        )}
                        {prop.declarativeSpec !== undefined && (
                          <div className="console" style={{ maxHeight: 120 }}>
                            {JSON.stringify(prop.declarativeSpec, null, 2)}
                          </div>
                        )}
                        {prop.scriptSnippet && (
                          <div className="console" style={{ maxHeight: 120 }}>
                            {prop.scriptSnippet}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}

              {/* Hybrid Rules Editor + manualOverrides Lock Toggles */}
              <div className="stack" style={{ gap: 8 }}>
                <div className="row-between">
                  <strong style={{ fontSize: 13 }}>
                    Hybrid Rules Authoring
                  </strong>
                  <div className="row">
                    <button
                      className="sm"
                      disabled={busy}
                      onClick={() =>
                        void handleCompile([activeCardView.card.cardId])
                      }
                    >
                      Compile Card
                    </button>
                    <button
                      className="sm"
                      disabled={busy}
                      onClick={() =>
                        void handleLlmGenerate([activeCardView.card.cardId])
                      }
                    >
                      LLM Draft Card
                    </button>
                    <button
                      className="sm primary"
                      disabled={busy}
                      onClick={() => void handleSaveDraft()}
                    >
                      Save Draft
                    </button>
                  </div>
                </div>

                <div className="grid-2">
                  <div className="field">
                    <label>Review Status</label>
                    <select
                      value={draftStatus}
                      onChange={(e) =>
                        setDraftStatus(e.target.value as ReviewStatus)
                      }
                    >
                      {ALL_STATUSES.map((st) => (
                        <option key={st} value={st}>
                          {st}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="field">
                    <label>Engine Mode</label>
                    <select
                      value={engineMode}
                      onChange={(e) =>
                        setEngineMode(
                          e.target.value as "declarative" | "script" | "hybrid",
                        )
                      }
                    >
                      <option value="declarative">declarative</option>
                      <option value="hybrid">hybrid</option>
                      <option value="script">script</option>
                    </select>
                  </div>
                </div>

                <div className="row" style={{ gap: 10 }}>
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
                        onChange={() => toggleLockField(field)}
                      />
                      <span className="mono">{field}</span>
                    </label>
                  ))}
                </div>

                <div className="field">
                  <label>Declarative Spec (JSON)</label>
                  <textarea
                    className="code"
                    rows={8}
                    value={specJson}
                    onChange={(e) => setSpecJson(e.target.value)}
                  />
                </div>

                <div className="field">
                  <label>TypeScript Script Escape Hatch</label>
                  <textarea
                    className="code"
                    rows={5}
                    placeholder="// Optional custom TypeScript handler snippet when declarativeSpec is insufficient"
                    value={scriptSnippet}
                    onChange={(e) => setScriptSnippet(e.target.value)}
                  />
                </div>

                <div className="field">
                  <label>Review Notes</label>
                  <input
                    type="text"
                    value={reviewNotes}
                    onChange={(e) => setReviewNotes(e.target.value)}
                    placeholder="Edge-case timing notes, QA status, etc."
                  />
                </div>
              </div>

              {llmPreview && (
                <div className="stack" style={{ gap: 4 }}>
                  <strong style={{ fontSize: 12.5 }}>
                    LLM Dry-Run Preview
                  </strong>
                  <div className="console">{llmPreview}</div>
                </div>
              )}

              {cardTestResult && (
                <div className="stack" style={{ gap: 6 }}>
                  <div className="row-between">
                    <span className="mono">{cardTestResult.command}</span>
                    <span
                      className={`pill ${cardTestResult.passed ? "ok" : "error"}`}
                    >
                      {cardTestResult.passed ? "PASSED" : "FAILED"} (
                      {cardTestResult.durationMs}ms)
                    </span>
                  </div>
                  <div className="console">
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
            className="modal stack"
            style={{ maxWidth: 720 }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="row-between">
              <h3 className="panel-title">Emitted Pack Code Artifact</h3>
              <button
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
            <div className="console" style={{ maxHeight: 400 }}>
              {emitResult.preview}
            </div>
          </div>
        </div>
      )}

      {/* Agent Batch Import Modal */}
      {showImportModal && (
        <div
          className="modal-backdrop"
          onClick={() => setShowImportModal(false)}
        >
          <div className="modal stack" onClick={(e) => e.stopPropagation()}>
            <div className="row-between">
              <h3 className="panel-title">Import Agent Collaboration Batch</h3>
              <button
                className="sm ghost"
                onClick={() => setShowImportModal(false)}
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
            <div className="field">
              <label>Existing Batch File</label>
              <select
                value={importBatchId}
                onChange={(e) => setImportBatchId(e.target.value)}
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
              <label>Or Paste Reviewed Agent JSON Payload</label>
              <textarea
                className="code"
                rows={10}
                placeholder='{"items": [{"cardId": "CARD-001", "engineMode": "declarative", "declarativeSpec": {}}]}'
                value={importJsonText}
                onChange={(e) => setImportJsonText(e.target.value)}
              />
            </div>
            <div className="row-between">
              <button onClick={() => setShowImportModal(false)}>Cancel</button>
              <button
                className="primary"
                disabled={busy || (!importBatchId && !importJsonText.trim())}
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
