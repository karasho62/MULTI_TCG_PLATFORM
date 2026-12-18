import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
} from "react";
import { createPortal } from "react-dom";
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
import type { LocaleCode } from "@tcg/platform-kernel";
import {
  StudioApiError,
  isAbortError,
  studioApi,
  type DraftsQueryParams,
} from "../api.js";
import { useI18n, type UiMessageKey } from "../i18n.js";
import { useDebouncedValue } from "../useDebouncedValue.js";
import { useDialogFocus } from "../useDialogFocus.js";
import { ErrorBanner, type BannerState } from "./ErrorBanner.js";
import { AgentBatchImportModal } from "./studio/AgentBatchImportModal.js";
import { CardCatalogPane } from "./studio/CardCatalogPane.js";
import {
  CardReviewerPane,
  type UnsavedDiffEntry,
} from "./studio/CardReviewerPane.js";
import { HookJobConsole } from "./studio/HookJobConsole.js";

type Props = {
  packId: string | null;
  settings: PublicStudioSettings | null;
  onPacksChanged?: () => void;
  onOpenSettings: () => void;
  onModalOpenChange?: (open: boolean) => void;
  onAnnounce?: (msg: string) => void;
};

type UndoResetSnapshot = {
  cardKey: string;
  locNameEn: string;
  locNameJa: string;
  locNameZh: string;
  locTextEn: string;
  locTextJa: string;
  locTextZh: string;
  locDirty: boolean;
  draftStatus: ReviewStatus;
  engineMode: "declarative" | "script" | "hybrid";
  specJson: string;
  scriptSnippet: string;
  reviewNotes: string;
  draftDirtyFields: string[];
  lockedFields: string[];
  locksDirty: boolean;
  ackSourceChange: boolean;
};

type SavedCatalogFilters = {
  query: string;
  setFilter: string;
  typeFilter: string;
  colorFilter: string;
  statusFilter: "" | ReviewStatus;
  flagFilter: "" | "stale" | "proposals" | "locked";
  pageSize: number;
};

const VALID_PAGE_SIZES = new Set([25, 50, 100, 200, 500]);
const VALID_STATUSES = new Set<string>([
  "unparsed",
  "draft",
  "needs_review",
  "verified",
  "blocked",
]);
const VALID_FLAGS = new Set<string>(["stale", "proposals", "locked"]);
const LARGE_BATCH_CONFIRM_THRESHOLD = 500;
type LargeBatchAction = "compile" | "llm" | "export" | "verify";

const DEFAULT_CATALOG_FILTERS: SavedCatalogFilters = {
  query: "",
  setFilter: "",
  typeFilter: "",
  colorFilter: "",
  statusFilter: "",
  flagFilter: "",
  pageSize: 50,
};

function readSavedCatalogFilters(packId: string | null): SavedCatalogFilters {
  if (!packId || typeof window === "undefined" || !window.sessionStorage) {
    return DEFAULT_CATALOG_FILTERS;
  }
  try {
    const raw = window.sessionStorage.getItem(
      `studio.catalog.filters.${packId}`,
    );
    if (!raw) return DEFAULT_CATALOG_FILTERS;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return DEFAULT_CATALOG_FILTERS;
    }
    const rec = parsed as Record<string, unknown>;
    return {
      query: typeof rec.query === "string" ? rec.query : "",
      setFilter: typeof rec.setFilter === "string" ? rec.setFilter : "",
      typeFilter: typeof rec.typeFilter === "string" ? rec.typeFilter : "",
      colorFilter: typeof rec.colorFilter === "string" ? rec.colorFilter : "",
      statusFilter:
        typeof rec.statusFilter === "string" &&
        VALID_STATUSES.has(rec.statusFilter)
          ? (rec.statusFilter as ReviewStatus)
          : "",
      flagFilter:
        typeof rec.flagFilter === "string" && VALID_FLAGS.has(rec.flagFilter)
          ? (rec.flagFilter as "stale" | "proposals" | "locked")
          : "",
      pageSize:
        typeof rec.pageSize === "number" && VALID_PAGE_SIZES.has(rec.pageSize)
          ? rec.pageSize
          : 50,
    };
  } catch {
    return DEFAULT_CATALOG_FILTERS;
  }
}

function writeSavedCatalogFilters(
  packId: string | null,
  filters: SavedCatalogFilters,
): void {
  if (!packId || typeof window === "undefined" || !window.sessionStorage) {
    return;
  }
  try {
    window.sessionStorage.setItem(
      `studio.catalog.filters.${packId}`,
      JSON.stringify(filters),
    );
  } catch {
    /* ignore storage restriction */
  }
}

export const MAX_INBOX_UPLOAD_BYTES = 16 * 1024 * 1024;

function readFileAsBase64(file: File, signal?: AbortSignal): Promise<string> {
  if (file.size > MAX_INBOX_UPLOAD_BYTES) {
    return Promise.reject(
      new StudioApiError({
        status: 413,
        code: "PAYLOAD_TOO_LARGE",
        message: `File "${file.name}" exceeds the ${MAX_INBOX_UPLOAD_BYTES / (1024 * 1024)} MiB upload limit.`,
      }),
    );
  }
  if (signal?.aborted) {
    return Promise.reject(new DOMException("Aborted", "AbortError"));
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    const onAbort = () => {
      try {
        reader.abort();
      } catch {
        /* ignore */
      }
      reject(new DOMException("Aborted", "AbortError"));
    };
    const cleanup = () => signal?.removeEventListener("abort", onAbort);
    signal?.addEventListener("abort", onAbort, { once: true });
    reader.onload = () => {
      cleanup();
      const result = String(reader.result ?? "");
      const idx = result.indexOf(",");
      resolve(idx >= 0 ? result.slice(idx + 1) : result);
    };
    reader.onerror = () => {
      cleanup();
      reject(new Error("Failed to read file"));
    };
    reader.onabort = () => {
      cleanup();
      reject(new DOMException("Aborted", "AbortError"));
    };
    reader.readAsDataURL(file);
  });
}

export function CardStudioTab({
  packId,
  settings,
  onPacksChanged,
  onOpenSettings,
  onModalOpenChange,
  onAnnounce,
}: Props) {
  const { locale, t } = useI18n();
  const [previewLocaleOverride, setPreviewLocaleOverride] =
    useState<LocaleCode | null>(null);
  const previewLocale = previewLocaleOverride ?? locale;
  const [validationFocusNonce, setValidationFocusNonce] = useState(0);
  const [detail, setDetail] = useState<PackDetail | null>(null);
  const [cards, setCards] = useState<DraftCardView[]>([]);
  const [totalCardsCount, setTotalCardsCount] = useState(0);
  const [filteredTotalCount, setFilteredTotalCount] = useState(0);
  const [inbox, setInbox] = useState<InboxScanResult | null>(null);
  const [audit, setAudit] = useState<PackAuditReport | null>(null);
  const [batches, setBatches] = useState<AgentBatchSummary[]>([]);

  // Filters, Pagination & Selection
  const initialFilters = useMemo(() => readSavedCatalogFilters(packId), []);
  const [query, setQuery] = useState(initialFilters.query);
  const debouncedQuery = useDebouncedValue(query, 150);
  const [setFilter, setSetFilter] = useState(initialFilters.setFilter);
  const [typeFilter, setTypeFilter] = useState(initialFilters.typeFilter);
  const [colorFilter, setColorFilter] = useState(initialFilters.colorFilter);
  const [statusFilter, setStatusFilter] = useState<"" | ReviewStatus>(
    initialFilters.statusFilter,
  );
  const [flagFilter, setFlagFilter] = useState<
    "" | "stale" | "proposals" | "locked"
  >(initialFilters.flagFilter);
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState(initialFilters.pageSize);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [selectFilteredProgress, setSelectFilteredProgress] = useState<{
    loaded: number;
    total: number;
  } | null>(null);
  const [filterSelectionNotice, setFilterSelectionNotice] = useState(false);
  const [pendingLargeBatch, setPendingLargeBatch] = useState<{
    action: LargeBatchAction;
    count: number;
  } | null>(null);
  const [activeCardId, setActiveCardId] = useState<string | null>(null);
  const [activeCardSnapshot, setActiveCardSnapshot] =
    useState<DraftCardView | null>(null);

  // Inbox & Plugin Fetch Bar
  const [dragging, setDragging] = useState(false);
  const [fetchSetsInput, setFetchSetsInput] = useState("");
  const [fetchWithArt, setFetchWithArt] = useState(false);
  const [hookJob, setHookJob] = useState<JobRecord | null>(null);

  const mountedRef = useRef(true);
  const loadAbortRef = useRef<AbortController | null>(null);
  const pageAbortRef = useRef<AbortController | null>(null);
  const loadGenRef = useRef(0);
  const pageGenRef = useRef(0);
  const activePackRef = useRef(packId);
  activePackRef.current = packId;
  const loadedFilterKeyRef = useRef<string | null>(null);
  const syncedKeyRef = useRef<string | null>(null);
  const [storeRevision, setStoreRevision] = useState(0);
  const [locDirty, setLocDirty] = useState(false);
  const [draftDirtyFields, setDraftDirtyFields] = useState(new Set<string>());
  const markDirty = useCallback(
    (field: string) => setDraftDirtyFields((prev) => new Set(prev).add(field)),
    [],
  );
  const [ackSourceChange, setAckSourceChange] = useState(false);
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
  const [locNameError, setLocNameError] = useState<string | null>(null);

  // Hybrid Draft Editor State
  const [draftStatus, setDraftStatus] = useState<ReviewStatus>("draft");
  const [engineMode, setEngineMode] = useState<
    "declarative" | "script" | "hybrid"
  >("declarative");
  const [specJson, setSpecJson] = useState("{}");
  const [specJsonError, setSpecJsonError] = useState<string | null>(null);
  const [scriptSnippet, setScriptSnippet] = useState("");
  const [reviewNotes, setReviewNotes] = useState("");
  const [lockedFields, setLockedFields] = useState<string[]>([]);
  const [locksDirty, setLocksDirty] = useState(false);
  const [undoResetSnapshot, setUndoResetSnapshot] =
    useState<UndoResetSnapshot | null>(null);

  // Test, Emit & Modals
  const [cardTestResult, setCardTestResult] = useState<CardTestResult | null>(
    null,
  );
  const [emitResult, setEmitResult] = useState<EmitPackCodeResult | null>(null);
  const [showImportModal, setShowImportModal] = useState(false);
  const [importBatchId, setImportBatchId] = useState("");
  const [importJsonText, setImportJsonText] = useState("");
  const [importError, setImportError] = useState<BannerState | null>(null);
  const [llmDryRun, setLlmDryRun] = useState(false);
  const [llmPreview, setLlmPreview] = useState<string | null>(null);

  const [loading, setLoading] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [banner, setBanner] = useState<BannerState | null>(null);
  const [statusAnnouncement, setStatusAnnouncement] = useState("");
  const [pendingCardSwitchId, setPendingCardSwitchId] = useState<string | null>(
    null,
  );
  const [dismissedConfigErrorPackId, setDismissedConfigErrorPackId] = useState<
    string | null
  >(null);
  const selectAllAbortRef = useRef<AbortController | null>(null);
  const filterGenRef = useRef(0);
  const [filtersPackId, setFiltersPackId] = useState<string | null>(packId);
  const selectedIdsCountRef = useRef(0);
  selectedIdsCountRef.current = selectedIds.size;
  const emitDialogRef = useRef<HTMLDivElement | null>(null);
  const emitCloseRef = useRef<HTMLButtonElement | null>(null);
  const emitTriggerRef = useRef<HTMLButtonElement | null>(null);
  const importTriggerRef = useRef<HTMLButtonElement | null>(null);
  const onPacksChangedRef = useRef(onPacksChanged);
  onPacksChangedRef.current = onPacksChanged;
  const onModalOpenChangeRef = useRef(onModalOpenChange);
  onModalOpenChangeRef.current = onModalOpenChange;
  const onAnnounceRef = useRef(onAnnounce);
  onAnnounceRef.current = onAnnounce;

  const openEmitModal = useCallback((res: EmitPackCodeResult) => {
    onModalOpenChangeRef.current?.(true);
    setEmitResult(res);
  }, []);

  const closeEmitModal = useCallback(() => {
    onModalOpenChangeRef.current?.(showImportModal);
    setEmitResult(null);
  }, [showImportModal]);

  const buildFilterParams = useCallback(
    (overrideOffset?: number, overrideLimit?: number): DraftsQueryParams => ({
      offset: overrideOffset ?? page * pageSize,
      limit: overrideLimit ?? pageSize,
      ...(debouncedQuery.trim() ? { q: debouncedQuery.trim() } : {}),
      ...(setFilter ? { setId: setFilter } : {}),
      ...(typeFilter ? { cardType: typeFilter } : {}),
      ...(colorFilter ? { color: colorFilter } : {}),
      ...(statusFilter ? { status: statusFilter } : {}),
      ...(flagFilter ? { flag: flagFilter } : {}),
    }),
    [
      page,
      pageSize,
      debouncedQuery,
      setFilter,
      typeFilter,
      colorFilter,
      statusFilter,
      flagFilter,
    ],
  );

  const currentFilterKey = JSON.stringify([
    page,
    pageSize,
    debouncedQuery.trim(),
    setFilter,
    typeFilter,
    colorFilter,
    statusFilter,
    flagFilter,
  ]);
  const filterScopeKey = JSON.stringify([
    debouncedQuery.trim(),
    setFilter,
    typeFilter,
    colorFilter,
    statusFilter,
    flagFilter,
  ]);
  const filterScopeRef = useRef(filterScopeKey);
  if (filterScopeRef.current !== filterScopeKey) {
    filterScopeRef.current = filterScopeKey;
    filterGenRef.current++;
    selectAllAbortRef.current?.abort();
  }

  useEffect(() => {
    if (selectedIdsCountRef.current > 0) {
      setFilterSelectionNotice(true);
    }
  }, [filterScopeKey]);

  useEffect(() => {
    if (selectedIds.size === 0) {
      setFilterSelectionNotice(false);
    }
  }, [selectedIds.size]);

  const isCurrentPack = useCallback(
    (targetPackId: string | null) =>
      Boolean(
        targetPackId &&
        mountedRef.current &&
        activePackRef.current === targetPackId,
      ),
    [],
  );

  const loadAll = useCallback(
    async (
      targetPackId: string,
      options?: { preserveBanner?: boolean; filters?: SavedCatalogFilters },
    ) => {
      if (activePackRef.current !== targetPackId) return;
      loadAbortRef.current?.abort();
      pageAbortRef.current?.abort();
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
        const f = options?.filters;
        const draftParams: DraftsQueryParams = f
          ? {
              offset: 0,
              limit: f.pageSize,
              ...(f.query.trim() ? { q: f.query.trim() } : {}),
              ...(f.setFilter ? { setId: f.setFilter } : {}),
              ...(f.typeFilter ? { cardType: f.typeFilter } : {}),
              ...(f.colorFilter ? { color: f.colorFilter } : {}),
              ...(f.statusFilter ? { status: f.statusFilter } : {}),
              ...(f.flagFilter ? { flag: f.flagFilter } : {}),
            }
          : buildFilterParams();
        const [packDetail, draftData, inboxData, batchData] = await Promise.all(
          [
            studioApi.getPackDetail(targetPackId, signal),
            studioApi.getDrafts(targetPackId, draftParams, signal),
            studioApi.scanInbox(targetPackId, signal),
            studioApi.listAgentBatches(targetPackId, signal),
          ],
        );
        if (stale()) return;
        loadedFilterKeyRef.current = JSON.stringify([
          f ? 0 : page,
          draftParams.limit ?? 50,
          draftParams.q ?? "",
          draftParams.setId ?? "",
          draftParams.cardType ?? "",
          draftParams.color ?? "",
          draftParams.status ?? "",
          draftParams.flag ?? "",
        ]);
        setDetail(packDetail);
        setStoreRevision(draftData.store.revision ?? 0);
        setCards(draftData.cards);
        setTotalCardsCount(draftData.total ?? draftData.cards.length);
        setFilteredTotalCount(
          draftData.filteredTotal ?? draftData.cards.length,
        );
        setInbox(inboxData);
        setBatches(batchData.batches);
        setSelectedIds(new Set());
        const firstView = draftData.cards[0] ?? null;
        setActiveCardId((prev) => {
          if (prev && draftData.cards.some((c) => c.card.cardId === prev)) {
            return prev;
          }
          return firstView?.card.cardId ?? null;
        });
        setActiveCardSnapshot((prev) => {
          const match = prev
            ? draftData.cards.find((c) => c.card.cardId === prev.card.cardId)
            : undefined;
          return match ?? firstView;
        });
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
          error: err,
        });
      } finally {
        if (!stale()) {
          setLoading(false);
          setBusy(false);
        }
      }
    },
    [buildFilterParams],
  );

  useEffect(() => {
    mountedRef.current = true;
    activePackRef.current = packId;
    loadedFilterKeyRef.current = null;
    const cleanup = () => {
      loadAbortRef.current?.abort();
      pageAbortRef.current?.abort();
      selectAllAbortRef.current?.abort();
      loadGenRef.current++;
      pageGenRef.current++;
      filterGenRef.current++;
    };
    cleanup();
    syncedKeyRef.current = null;
    setDetail(null);
    setCards([]);
    setTotalCardsCount(0);
    setFilteredTotalCount(0);
    setStoreRevision(0);
    setInbox(null);
    setBatches([]);
    const restored = readSavedCatalogFilters(packId);
    setFiltersPackId(packId);
    setQuery(restored.query);
    setSetFilter(restored.setFilter);
    setTypeFilter(restored.typeFilter);
    setColorFilter(restored.colorFilter);
    setStatusFilter(restored.statusFilter);
    setFlagFilter(restored.flagFilter);
    setPage(0);
    setPageSize(restored.pageSize);
    setSelectedIds(new Set());
    setSelectFilteredProgress(null);
    setFilterSelectionNotice(false);
    setPendingLargeBatch(null);
    setActiveCardId(null);
    setActiveCardSnapshot(null);
    setAudit(null);
    setHookJob(null);
    setFetchSetsInput("");
    setFetchWithArt(false);
    setCardTestResult(null);
    onModalOpenChangeRef.current?.(false);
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
    setStatusAnnouncement("");
    setPendingCardSwitchId(null);
    setDismissedConfigErrorPackId(null);
    setLocDirty(false);
    setLocNameError(null);
    setDraftDirtyFields(new Set());
    setSpecJsonError(null);
    setLocksDirty(false);
    setAckSourceChange(false);
    setUndoResetSnapshot(null);
    setReloadAfterHook(false);
    setLoading(false);
    setLoadFailed(false);
    setBusy(false);
    if (packId) void loadAll(packId, { filters: restored });
    return () => {
      mountedRef.current = false;
      activePackRef.current = null;
      onModalOpenChangeRef.current?.(false);
      cleanup();
    };
  }, [packId]);

  useEffect(() => {
    if (!packId || filtersPackId !== packId) return;
    writeSavedCatalogFilters(packId, {
      query,
      setFilter,
      typeFilter,
      colorFilter,
      statusFilter,
      flagFilter,
      pageSize,
    });
  }, [
    packId,
    filtersPackId,
    query,
    setFilter,
    typeFilter,
    colorFilter,
    statusFilter,
    flagFilter,
    pageSize,
  ]);

  useEffect(() => {
    if (!packId) return;
    if (
      loadedFilterKeyRef.current === null ||
      loadedFilterKeyRef.current === currentFilterKey
    ) {
      return;
    }
    loadedFilterKeyRef.current = currentFilterKey;
    pageAbortRef.current?.abort();
    const controller = new AbortController();
    pageAbortRef.current = controller;
    const gen = ++pageGenRef.current;
    const stale = () =>
      controller.signal.aborted ||
      gen !== pageGenRef.current ||
      activePackRef.current !== packId;

    setLoading(true);
    void studioApi
      .getDrafts(packId, buildFilterParams(), controller.signal)
      .then(
        (draftData) => {
          if (stale()) return;
          setStoreRevision(draftData.store.revision ?? 0);
          setCards(draftData.cards);
          setTotalCardsCount(draftData.total ?? draftData.cards.length);
          setFilteredTotalCount(
            draftData.filteredTotal ?? draftData.cards.length,
          );
          if (
            draftData.filteredTotal !== undefined &&
            page > 0 &&
            page * pageSize >= draftData.filteredTotal
          ) {
            setPage(
              Math.max(0, Math.ceil(draftData.filteredTotal / pageSize) - 1),
            );
          }
        },
        (err) => {
          if (stale() || isAbortError(err)) return;
          setBanner({
            kind: "error",
            text: err instanceof Error ? err.message : String(err),
            error: err,
          });
        },
      )
      .finally(() => {
        if (!stale()) setLoading(false);
      });
  }, [packId, currentFilterKey, buildFilterParams, page, pageSize]);

  useDialogFocus({
    open: Boolean(emitResult),
    containerRef: emitDialogRef,
    initialFocusRef: emitCloseRef,
    fallbackFocusRef: emitTriggerRef,
    onEscape: closeEmitModal,
  });

  const cardById = useMemo(
    () => new Map(cards.map((c) => [c.card.cardId, c])),
    [cards],
  );

  const activeCardView = useMemo(() => {
    if (!activeCardId) return null;
    return cardById.get(activeCardId) ?? activeCardSnapshot;
  }, [cardById, activeCardId, activeCardSnapshot]);

  // Keep activeCardSnapshot synchronized whenever activeCardId appears on page
  useEffect(() => {
    if (!activeCardId) {
      setActiveCardSnapshot(null);
      return;
    }
    const onPage = cardById.get(activeCardId);
    if (onPage) setActiveCardSnapshot(onPage);
  }, [activeCardId, cardById]);

  // Sync editors whenever activeCardView changes
  useEffect(() => {
    const key = activeCardView
      ? `${packId}:${activeCardView.card.cardId}`
      : null;
    const changed = key !== syncedKeyRef.current;
    if (changed) {
      syncedKeyRef.current = key;
      setLocDirty(false);
      setLocNameError(null);
      setDraftDirtyFields(new Set());
      setSpecJsonError(null);
      setLocksDirty(false);
      setAckSourceChange(false);
      setUndoResetSnapshot(null);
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

  const totalPages = Math.max(1, Math.ceil(filteredTotalCount / pageSize));
  const safePage = Math.min(page, totalPages - 1);
  const hasActiveFilters = Boolean(
    query.trim() ||
    setFilter ||
    typeFilter ||
    colorFilter ||
    statusFilter ||
    flagFilter,
  );

  const resetFilters = useCallback(() => {
    setQuery("");
    setSetFilter("");
    setTypeFilter("");
    setColorFilter("");
    setStatusFilter("");
    setFlagFilter("");
    setPage(0);
  }, []);

  const targetBatchIds = useCallback((): string[] => {
    if (selectedIds.size > 0) return Array.from(selectedIds);
    if (activeCardId) return [activeCardId];
    return cards.map((c) => c.card.cardId);
  }, [selectedIds, activeCardId, cards]);

  const refreshAuditOnly = useCallback(async (targetPackId: string) => {
    const gen = loadGenRef.current;
    const signal = loadAbortRef.current?.signal;
    if (activePackRef.current !== targetPackId || signal?.aborted) return;
    try {
      const [auditReport, batchData] = await Promise.all([
        studioApi.getPackAudit(targetPackId, signal),
        studioApi.listAgentBatches(targetPackId, signal),
      ]);
      if (gen !== loadGenRef.current || activePackRef.current !== targetPackId)
        return;
      setAudit(auditReport);
      setBatches(batchData.batches);
    } catch {
      /* non-blocking background audit refresh */
    }
  }, []);

  const refreshCurrentPageAndAudit = useCallback(
    async (targetPackId: string) => {
      const gen = loadGenRef.current;
      const signal = loadAbortRef.current?.signal;
      if (activePackRef.current !== targetPackId || signal?.aborted) return;
      const [draftData, auditReport, batchData] = await Promise.all([
        studioApi.getDrafts(targetPackId, buildFilterParams(), signal),
        studioApi.getPackAudit(targetPackId, signal),
        studioApi.listAgentBatches(targetPackId, signal),
      ]);
      if (gen !== loadGenRef.current || activePackRef.current !== targetPackId)
        return;
      setStoreRevision(draftData.store.revision ?? 0);
      setCards(draftData.cards);
      setTotalCardsCount(draftData.total ?? draftData.cards.length);
      setFilteredTotalCount(draftData.filteredTotal ?? draftData.cards.length);
      setAudit(auditReport);
      setBatches(batchData.batches);
    },
    [buildFilterParams],
  );

  const patchSingleCardView = useCallback(
    (cardId: string, updater: (prev: DraftCardView) => DraftCardView) => {
      setCards((prev) =>
        prev.map((view) =>
          view.card.cardId === cardId ? updater(view) : view,
        ),
      );
      setActiveCardSnapshot((prev) =>
        prev && prev.card.cardId === cardId ? updater(prev) : prev,
      );
    },
    [],
  );

  const packWritable = detail?.summary.writable !== false;

  const handleFilesUpload = async (fileList: FileList | null) => {
    const targetPackId = packId;
    if (
      !targetPackId ||
      !packWritable ||
      !fileList ||
      fileList.length === 0 ||
      uploadingInbox
    )
      return;
    setBanner(null);
    setUploadingInbox(true);
    try {
      let lastScan: InboxScanResult | null = null;
      for (const file of Array.from(fileList)) {
        if (!mountedRef.current || activePackRef.current !== targetPackId)
          return;
        if (file.size > MAX_INBOX_UPLOAD_BYTES) {
          throw new StudioApiError({
            status: 413,
            code: "PAYLOAD_TOO_LARGE",
            message: t("studio.inbox.file_too_large", {
              name: file.name,
              maxMb: MAX_INBOX_UPLOAD_BYTES / (1024 * 1024),
            }),
          });
        }
        const base64 = await readFileAsBase64(
          file,
          loadAbortRef.current?.signal,
        );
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
      if (
        !mountedRef.current ||
        activePackRef.current !== targetPackId ||
        isAbortError(err)
      )
        return;
      setBanner({
        kind: "error",
        text: err instanceof Error ? err.message : String(err),
        error: err,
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
    if (busy || uploadingInbox || !packWritable) return;
    void handleFilesUpload(e.dataTransfer.files);
  };

  const [reloadAfterHook, setReloadAfterHook] = useState(false);
  useEffect(() => {
    if (!busy && reloadAfterHook && packId) {
      setReloadAfterHook(false);
      void loadAll(packId, { preserveBanner: true });
    }
  }, [busy, reloadAfterHook, packId, loadAll]);

  const perform = useCallback(
    async (
      action: (targetPackId: string) => Promise<void>,
      options?: {
        clearBanner?: boolean;
        onError?: (msg: string, err: unknown) => void;
      },
    ) => {
      const targetPackId = activePackRef.current;
      if (!targetPackId || !isCurrentPack(targetPackId)) return;
      if (options?.clearBanner !== false) setBanner(null);
      setBusy(true);
      try {
        await action(targetPackId);
      } catch (err) {
        if (isCurrentPack(targetPackId)) {
          const msg = err instanceof Error ? err.message : String(err);
          options?.onError?.(msg, err);
          setBanner({ kind: "error", text: msg, error: err });
        }
      } finally {
        if (isCurrentPack(targetPackId)) setBusy(false);
      }
    },
    [isCurrentPack],
  );

  const handleTrustPack = useCallback(
    (nextTrusted: boolean) =>
      perform(async (targetPackId) => {
        const { trust } = await studioApi.setPackTrust(
          targetPackId,
          nextTrusted,
        );
        if (!isCurrentPack(targetPackId)) return;
        setDetail((prev) =>
          prev ? { ...prev, summary: { ...prev.summary, trust } } : null,
        );
        onPacksChangedRef.current?.();
      }),
    [perform, isCurrentPack],
  );

  const hookBusy = busy || hookJob?.status === "running";
  const handleRunFetch = (checkUpdates = false) => {
    if (!packWritable) return Promise.resolve();
    return perform(async (targetPackId) => {
      const sets = fetchSetsInput
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const job = await studioApi.runFetchHook(targetPackId, {
        ...(sets.length > 0 ? { sets } : {}),
        withArt: fetchHook?.supportsWithArt !== false && fetchWithArt,
        checkUpdates,
      });
      if (isCurrentPack(targetPackId)) setHookJob(job);
    });
  };

  const handleRunArtExtract = () => {
    if (!packWritable) return Promise.resolve();
    return perform(async (targetPackId) => {
      const job = await studioApi.runArtExtractHook(targetPackId, {});
      if (isCurrentPack(targetPackId)) setHookJob(job);
    });
  };

  const handleHookDone = useCallback(
    (done: {
      jobId: string;
      status: JobRecord["status"];
      exitCode: number;
    }) => {
      setHookJob((prev) =>
        prev?.jobId === done.jobId
          ? { ...prev, status: done.status, exitCode: done.exitCode }
          : prev,
      );
      setBanner({
        kind: done.exitCode === 0 ? "ok" : "error",
        text: `${hookJob?.label ?? "Hook job"} ${done.status} (exit ${done.exitCode}).`,
      });
      setReloadAfterHook(true);
    },
    [hookJob?.label],
  );

  const handleHookError = useCallback((err: Error) => {
    setBanner({ kind: "warn", text: err.message, error: err });
  }, []);

  const hookJobId = hookJob?.jobId ?? null;
  const handleCancelHook = useCallback(() => {
    if (!hookJobId) return;
    const targetPackId = packId;
    setCancelingHook(true);
    void studioApi
      .cancelJob(hookJobId)
      .then((cancelled) => {
        if (isCurrentPack(targetPackId)) setHookJob(cancelled);
      })
      .catch((err) => {
        if (isCurrentPack(targetPackId)) {
          setBanner({
            kind: "error",
            text: err instanceof Error ? err.message : String(err),
            error: err,
          });
        }
      })
      .finally(() => {
        if (isCurrentPack(targetPackId)) setCancelingHook(false);
      });
  }, [hookJobId, packId, isCurrentPack]);

  const handleCompile = useCallback(
    (cardIds?: string[]) => {
      if (!packWritable) return Promise.resolve();
      return perform(async (targetPackId) => {
        const ids = cardIds ?? targetBatchIds();
        const res = await studioApi.compileCards(targetPackId, {
          cardIds: ids,
        });
        await refreshCurrentPageAndAudit(targetPackId);
        if (!isCurrentPack(targetPackId)) return;
        if (res.exitCode !== 0) {
          const detailMsg = (res.stderr || res.stdout).trim().slice(0, 400);
          setBanner({
            kind: "error",
            text: `Compile (${res.mode}) failed (exit ${res.exitCode})${detailMsg ? `: ${detailMsg}` : ""}`,
          });
        } else {
          setBanner({
            kind: "ok",
            text: `Compile (${res.mode}): ${res.updatedCount} updated, ${res.proposedCount} queued as pendingProposals (locked).`,
          });
        }
      });
    },
    [
      packWritable,
      perform,
      targetBatchIds,
      refreshCurrentPageAndAudit,
      isCurrentPack,
    ],
  );

  const handleLlmGenerate = useCallback(
    (cardIds?: string[]) => {
      if (!packWritable && !llmDryRun) return Promise.resolve();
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
          ) {
            setLlmPreview(JSON.stringify(res.outcomes, null, 2));
          }
          setBanner({
            kind: "ok",
            text: `LLM dry-run generated ${res.outcomes.length} preview(s) via ${res.provider}/${res.model}.`,
          });
        } else {
          await refreshCurrentPageAndAudit(targetPackId);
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
    },
    [
      packWritable,
      perform,
      targetBatchIds,
      llmDryRun,
      activeCardId,
      refreshCurrentPageAndAudit,
      isCurrentPack,
    ],
  );

  const handleExportAgentBatch = useCallback(() => {
    if (!packWritable) return Promise.resolve();
    return perform(async (targetPackId) => {
      const ids = targetBatchIds();
      const res = await studioApi.exportAgentBatch(targetPackId, {
        cardIds: ids,
      });
      await refreshAuditOnly(targetPackId);
      if (!isCurrentPack(targetPackId)) return;
      setImportBatchId(res.batchId);
      setBanner({
        kind: "ok",
        text: `Exported Agent Batch ${res.batchId} (${res.cardCount} cards) -> ${res.jsonPath}`,
      });
    });
  }, [packWritable, perform, targetBatchIds, refreshAuditOnly, isCurrentPack]);

  const handleImportAgentBatch = useCallback(() => {
    if (!packWritable) return Promise.resolve();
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
          if (!items || items.length === 0) {
            throw new Error(
              "Expected a non-empty JSON array or { items: [...] } object",
            );
          }
          payload = { items: items as AgentBatchImportEntry[] };
        } else {
          payload = { batchId: importBatchId };
        }
        const res = await studioApi.importAgentBatch(targetPackId, payload);
        await refreshCurrentPageAndAudit(targetPackId);
        if (!isCurrentPack(targetPackId)) return;
        onModalOpenChangeRef.current?.(Boolean(emitResult));
        setShowImportModal(false);
        setImportJsonText("");
        setImportError(null);
        const summaryText = `Agent Batch imported: ${res.applied.length} applied, ${res.proposed.length} queued as pendingProposals, ${res.skipped.length} skipped.`;
        setBanner({
          kind: "ok",
          text: summaryText,
        });
        onAnnounceRef.current?.(summaryText);
      },
      {
        onError: (msg, err) =>
          setImportError({ kind: "error", text: msg, error: err }),
      },
    );
  }, [
    packWritable,
    perform,
    importJsonText,
    importBatchId,
    emitResult,
    refreshCurrentPageAndAudit,
    isCurrentPack,
  ]);

  const handleBatchVerify = useCallback(async () => {
    if (!packWritable) return;
    const targetPackId = activePackRef.current;
    if (!targetPackId || !isCurrentPack(targetPackId)) return;
    const ids = targetBatchIds();
    if (ids.length === 0) return;
    setBusy(true);
    setBanner(null);
    try {
      const { verified, rejected } = await studioApi.batchVerifyDrafts(
        targetPackId,
        { cardIds: ids },
      );
      if (isCurrentPack(targetPackId)) {
        const previewRejected = rejected
          .slice(0, 8)
          .map((x) => `${x.cardId}: ${x.reason}`);
        if (rejected.length > 8) {
          previewRejected.push(`+${rejected.length - 8} more rejected`);
        }
        setBanner({
          kind: rejected.length ? "warn" : "ok",
          text: [`${verified.length} verified`, ...previewRejected].join(" · "),
        });
      }
    } catch (err) {
      if (isCurrentPack(targetPackId)) {
        setBanner({
          kind: "error",
          text: err instanceof Error ? err.message : String(err),
          error: err,
        });
      }
    } finally {
      try {
        if (isCurrentPack(targetPackId)) {
          await refreshCurrentPageAndAudit(targetPackId);
        }
      } catch (err) {
        if (isCurrentPack(targetPackId)) {
          const msg = err instanceof Error ? err.message : String(err);
          setBanner((prev) => ({
            kind: "error",
            text:
              (prev?.text ? prev.text + " · " : "") + "Refresh failed: " + msg,
            error: err,
          }));
        }
      }
      if (isCurrentPack(targetPackId)) setBusy(false);
    }
  }, [packWritable, isCurrentPack, targetBatchIds, refreshCurrentPageAndAudit]);

  const handleEmitPackCode = useCallback(() => {
    if (!packWritable) return Promise.resolve();
    return perform(async (targetPackId) => {
      const payload =
        selectedIds.size > 0
          ? { cardIds: Array.from(selectedIds) }
          : { includeDrafts: false };
      const res = await studioApi.emitPackCode(targetPackId, payload);
      if (!isCurrentPack(targetPackId)) return;
      openEmitModal(res);
      const summaryText = `Emitted ${res.cardCount} card draft(s) -> ${res.outputPath}`;
      setBanner({
        kind: "ok",
        text: summaryText,
      });
      onAnnounceRef.current?.(summaryText);
    });
  }, [packWritable, perform, selectedIds, isCurrentPack, openEmitModal]);

  const handleSaveLocalization = useCallback(async () => {
    if (
      !packId ||
      !packWritable ||
      !activeCardView ||
      detail?.summary.packId !== packId
    )
      return;
    if (!locNameEn.trim()) {
      const msg = "Name (EN) is required before saving card metadata.";
      setLocNameError(msg);
      setValidationFocusNonce((n) => n + 1);
      setBanner({ kind: "error", text: msg });
      return;
    }
    setLocNameError(null);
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
      const updated = await studioApi.updateCard(targetPackId, targetCardId, {
        name,
        ...(text !== undefined ? { text } : {}),
      });
      if (!isCurrentPack(targetPackId)) return;
      if (syncedKeyRef.current === `${targetPackId}:${targetCardId}`) {
        setLocDirty(false);
        setUndoResetSnapshot(null);
      }
      patchSingleCardView(targetCardId, (prev) => ({
        ...prev,
        card: updated.card,
        cardFile: updated.cardFile,
        currentDigest: updated.sourceDigest,
        staleDigest:
          prev.draft !== null &&
          prev.draft.sourceDigest !== updated.sourceDigest,
      }));
      void refreshAuditOnly(targetPackId);
      setBanner({
        kind: "ok",
        text: `Saved EN/JA/ZH metadata for ${targetCardId} and refreshed SHA-256 digest.`,
      });
    });
  }, [
    packId,
    packWritable,
    activeCardView,
    detail?.summary.packId,
    locNameEn,
    locNameJa,
    locNameZh,
    locTextEn,
    locTextJa,
    locTextZh,
    perform,
    isCurrentPack,
    patchSingleCardView,
    refreshAuditOnly,
  ]);

  const handleSaveDraft = useCallback(async () => {
    if (
      !packId ||
      !packWritable ||
      !activeCardView ||
      detail?.summary.packId !== packId
    )
      return;
    const targetCardId = activeCardView.card.cardId;
    await perform(async (targetPackId) => {
      if (!draftDirtyFields.size && !locksDirty && !ackSourceChange) {
        setBanner({ kind: "warn", text: t("studio.draft.no_changes") });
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
          let parsedSpec: unknown;
          try {
            parsedSpec = JSON.parse(specJson);
          } catch (parseErr) {
            const msg =
              parseErr instanceof Error ? parseErr.message : String(parseErr);
            setSpecJsonError(msg);
            setValidationFocusNonce((n) => n + 1);
            throw parseErr;
          }
          if (
            parsedSpec === null ||
            typeof parsedSpec !== "object" ||
            Array.isArray(parsedSpec)
          ) {
            const msg = "Declarative Spec JSON must be an object";
            setSpecJsonError(msg);
            setValidationFocusNonce((n) => n + 1);
            throw new Error(msg);
          }
          setSpecJsonError(null);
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
      if (typeof savedDraft.revision === "number") {
        setStoreRevision(savedDraft.revision);
      }
      if (syncedKeyRef.current === `${targetPackId}:${targetCardId}`) {
        setDraftDirtyFields(new Set());
        setLocksDirty(false);
        setAckSourceChange(false);
        setUndoResetSnapshot(null);
      }
      patchSingleCardView(targetCardId, (prev) => ({
        ...prev,
        currentDigest:
          typeof savedDraft.currentDigest === "string"
            ? savedDraft.currentDigest
            : prev.currentDigest,
        staleDigest:
          typeof savedDraft.staleDigest === "boolean"
            ? savedDraft.staleDigest
            : savedDraft.sourceDigest !== prev.currentDigest,
        draft: savedDraft,
      }));
      void refreshAuditOnly(targetPackId);
      setBanner({
        kind: "ok",
        text: `Saved draft for ${targetCardId} (locks: ${savedDraft.manualOverrides.lockedFields.join(", ") || "none"}).`,
      });
    });
  }, [
    packId,
    activeCardView,
    detail?.summary.packId,
    perform,
    draftDirtyFields,
    locksDirty,
    ackSourceChange,
    storeRevision,
    draftStatus,
    engineMode,
    specJson,
    scriptSnippet,
    reviewNotes,
    lockedFields,
    isCurrentPack,
    patchSingleCardView,
    refreshAuditOnly,
  ]);

  const handleResolveProposal = useCallback(
    async (index: number, action: "accept" | "dismiss") => {
      if (
        !packId ||
        !packWritable ||
        !activeCardView ||
        detail?.summary.packId !== packId
      )
        return;
      const targetCardId = activeCardView.card.cardId;
      await perform(async (targetPackId) => {
        const payload: Record<string, unknown> =
          action === "accept"
            ? { acceptProposalIndex: index }
            : { dismissProposalIndex: index };
        payload.expectedRevision = storeRevision;
        const savedDraft = await studioApi.saveDraft(
          targetPackId,
          targetCardId,
          payload,
        );
        if (!isCurrentPack(targetPackId)) return;
        if (typeof savedDraft.revision === "number") {
          setStoreRevision(savedDraft.revision);
        }
        patchSingleCardView(targetCardId, (prev) => ({
          ...prev,
          currentDigest:
            typeof savedDraft.currentDigest === "string"
              ? savedDraft.currentDigest
              : prev.currentDigest,
          staleDigest:
            typeof savedDraft.staleDigest === "boolean"
              ? savedDraft.staleDigest
              : savedDraft.sourceDigest !== prev.currentDigest,
          draft: savedDraft,
        }));
        void refreshAuditOnly(targetPackId);
        setBanner({
          kind: "ok",
          text:
            action === "accept"
              ? "Accepted pending proposal into active draft."
              : "Dismissed pending proposal.",
        });
      });
    },
    [
      packId,
      packWritable,
      activeCardView,
      detail?.summary.packId,
      perform,
      storeRevision,
      isCurrentPack,
      patchSingleCardView,
      refreshAuditOnly,
    ],
  );

  const handleRunCardTest = useCallback(async () => {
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
  }, [packId, activeCardView, detail?.summary.packId, perform, isCurrentPack]);

  const handleToggleLockField = useCallback((field: string) => {
    setUndoResetSnapshot(null);
    setLocksDirty(true);
    setLockedFields((prev) =>
      prev.includes(field) ? prev.filter((f) => f !== field) : [...prev, field],
    );
  }, []);

  const handleToggleSelectCard = useCallback((cardId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(cardId)) next.delete(cardId);
      else next.add(cardId);
      return next;
    });
  }, []);

  const handleToggleSelectPage = useCallback(
    (checked: boolean) => {
      setSelectedIds((prev) => {
        const next = new Set(prev);
        if (checked) {
          for (const c of cards) next.add(c.card.cardId);
        } else {
          for (const c of cards) next.delete(c.card.cardId);
        }
        return next;
      });
    },
    [cards],
  );

  const handleSelectPage = useCallback(() => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const c of cards) next.add(c.card.cardId);
      return next;
    });
  }, [cards]);

  const handleSelectAllFiltered = useCallback(() => {
    if (filteredTotalCount === cards.length && cards.length > 0) {
      setSelectedIds(new Set(cards.map((c) => c.card.cardId)));
      setFilterSelectionNotice(false);
      return;
    }
    const targetPackId = activePackRef.current;
    if (!targetPackId || !isCurrentPack(targetPackId)) return;
    selectAllAbortRef.current?.abort();
    const controller = new AbortController();
    selectAllAbortRef.current = controller;
    const expectedFilterGen = filterGenRef.current;
    setBanner(null);
    setSelectFilteredProgress({ loaded: 0, total: filteredTotalCount });
    void (async () => {
      try {
        const ids = new Set<string>();
        const chunkLimit = 500;
        for (
          let offset = 0;
          offset < filteredTotalCount;
          offset += chunkLimit
        ) {
          if (
            !isCurrentPack(targetPackId) ||
            controller.signal.aborted ||
            filterGenRef.current !== expectedFilterGen
          ) {
            return;
          }
          const pageRes = await studioApi.getDrafts(
            targetPackId,
            buildFilterParams(offset, chunkLimit),
            controller.signal,
          );
          for (const c of pageRes.cards) ids.add(c.card.cardId);
          if (
            isCurrentPack(targetPackId) &&
            !controller.signal.aborted &&
            filterGenRef.current === expectedFilterGen
          ) {
            setSelectFilteredProgress({
              loaded: Math.min(filteredTotalCount, ids.size),
              total: filteredTotalCount,
            });
          }
          if (pageRes.cards.length < chunkLimit) break;
        }
        if (
          isCurrentPack(targetPackId) &&
          !controller.signal.aborted &&
          filterGenRef.current === expectedFilterGen
        ) {
          setSelectedIds(ids);
          setFilterSelectionNotice(false);
        }
      } catch (err) {
        if (isCurrentPack(targetPackId) && !isAbortError(err)) {
          setBanner({
            kind: "error",
            text: err instanceof Error ? err.message : String(err),
            error: err,
          });
        }
      } finally {
        if (
          isCurrentPack(targetPackId) &&
          selectAllAbortRef.current === controller
        ) {
          setSelectFilteredProgress(null);
        }
      }
    })();
  }, [filteredTotalCount, cards, isCurrentPack, buildFilterParams]);

  const handleCancelSelectFiltered = useCallback(() => {
    selectAllAbortRef.current?.abort();
    setSelectFilteredProgress(null);
  }, []);

  const handleClearSelection = useCallback(() => {
    setSelectedIds(new Set());
    setFilterSelectionNotice(false);
  }, []);

  const runCatalogBatchAction = useCallback(
    (action: LargeBatchAction, bypassConfirm = false) => {
      const count = targetBatchIds().length;
      if (!bypassConfirm && count > LARGE_BATCH_CONFIRM_THRESHOLD) {
        setPendingLargeBatch({ action, count });
        return;
      }
      setPendingLargeBatch(null);
      if (action === "compile") void handleCompile();
      else if (action === "llm") void handleLlmGenerate();
      else if (action === "export") void handleExportAgentBatch();
      else void handleBatchVerify();
    },
    [
      targetBatchIds,
      handleCompile,
      handleLlmGenerate,
      handleExportAgentBatch,
      handleBatchVerify,
    ],
  );

  const handleLocFieldChange = useCallback(
    (
      field: "nameEn" | "nameJa" | "nameZh" | "textEn" | "textJa" | "textZh",
      value: string,
    ) => {
      setUndoResetSnapshot(null);
      setLocDirty(true);
      if (field === "nameEn") {
        setLocNameEn(value);
        if (value.trim()) setLocNameError(null);
      } else if (field === "nameJa") setLocNameJa(value);
      else if (field === "nameZh") setLocNameZh(value);
      else if (field === "textEn") setLocTextEn(value);
      else if (field === "textJa") setLocTextJa(value);
      else setLocTextZh(value);
    },
    [],
  );

  const handleDraftStatusChange = useCallback(
    (status: ReviewStatus) => {
      setUndoResetSnapshot(null);
      markDirty("status");
      setDraftStatus(status);
    },
    [markDirty],
  );

  const handleEngineModeChange = useCallback(
    (mode: "declarative" | "script" | "hybrid") => {
      setUndoResetSnapshot(null);
      markDirty("engineMode");
      setEngineMode(mode);
    },
    [markDirty],
  );

  const handleSpecJsonChange = useCallback(
    (val: string) => {
      setUndoResetSnapshot(null);
      markDirty("declarativeSpec");
      setSpecJson(val);
      setSpecJsonError(null);
    },
    [markDirty],
  );

  const handleScriptSnippetChange = useCallback(
    (val: string) => {
      setUndoResetSnapshot(null);
      markDirty("scriptSnippet");
      setScriptSnippet(val);
    },
    [markDirty],
  );

  const handleReviewNotesChange = useCallback(
    (val: string) => {
      setUndoResetSnapshot(null);
      markDirty("reviewNotes");
      setReviewNotes(val);
    },
    [markDirty],
  );

  const handleAckSourceChangeWrapped = useCallback((checked: boolean) => {
    setUndoResetSnapshot(null);
    setAckSourceChange(checked);
  }, []);

  const unsavedDiffs = useMemo<UnsavedDiffEntry[]>(() => {
    if (!activeCardView) return [];
    const { card, draft } = activeCardView;
    const savedSpec = draft?.declarativeSpec
      ? JSON.stringify(draft.declarativeSpec, null, 2)
      : "{}";
    const pairs: Array<[string, UiMessageKey, string, string]> = [
      [
        "nameEn",
        "studio.reviewer.diff_field.name_en",
        card.name.en ?? "",
        locNameEn,
      ],
      [
        "nameJa",
        "studio.reviewer.diff_field.name_ja",
        card.name.ja ?? "",
        locNameJa,
      ],
      [
        "nameZh",
        "studio.reviewer.diff_field.name_zh",
        card.name.zh ?? "",
        locNameZh,
      ],
      [
        "textEn",
        "studio.reviewer.diff_field.text_en",
        card.text?.en ?? "",
        locTextEn,
      ],
      [
        "textJa",
        "studio.reviewer.diff_field.text_ja",
        card.text?.ja ?? "",
        locTextJa,
      ],
      [
        "textZh",
        "studio.reviewer.diff_field.text_zh",
        card.text?.zh ?? "",
        locTextZh,
      ],
      [
        "status",
        "studio.reviewer.diff_field.status",
        draft?.status ?? "unparsed",
        draftStatus,
      ],
      [
        "engineMode",
        "studio.reviewer.diff_field.engine_mode",
        draft?.engineMode ?? "declarative",
        engineMode,
      ],
      [
        "declarativeSpec",
        "studio.reviewer.diff_field.spec_json",
        savedSpec,
        specJson,
      ],
      [
        "scriptSnippet",
        "studio.reviewer.diff_field.script_snippet",
        draft?.scriptSnippet ?? "",
        scriptSnippet,
      ],
      [
        "reviewNotes",
        "studio.reviewer.diff_field.review_notes",
        draft?.reviewNotes ?? "",
        reviewNotes,
      ],
      [
        "lockedFields",
        "studio.reviewer.diff_field.locked_fields",
        (draft?.manualOverrides.lockedFields ?? []).join(", "),
        lockedFields.join(", "),
      ],
      [
        "ackSource",
        "studio.reviewer.diff_field.ack_source",
        "false",
        String(ackSourceChange),
      ],
    ];
    return pairs
      .filter(([, , before, after]) => before !== after)
      .map(([fieldKey, msgKey, before, after]) => ({
        fieldKey,
        label: t(msgKey),
        before,
        after,
      }));
  }, [
    activeCardView,
    locNameEn,
    locNameJa,
    locNameZh,
    locTextEn,
    locTextJa,
    locTextZh,
    draftStatus,
    engineMode,
    specJson,
    scriptSnippet,
    reviewNotes,
    lockedFields,
    ackSourceChange,
    t,
  ]);

  const handleResetToSaved = useCallback(() => {
    if (!packId || !activeCardView) return;
    const { card, draft } = activeCardView;
    const cardKey = `${packId}:${card.cardId}`;
    setUndoResetSnapshot({
      cardKey,
      locNameEn,
      locNameJa,
      locNameZh,
      locTextEn,
      locTextJa,
      locTextZh,
      locDirty,
      draftStatus,
      engineMode,
      specJson,
      scriptSnippet,
      reviewNotes,
      draftDirtyFields: Array.from(draftDirtyFields),
      lockedFields: [...lockedFields],
      locksDirty,
      ackSourceChange,
    });
    setLocNameEn(card.name.en ?? "");
    setLocNameJa(card.name.ja ?? "");
    setLocNameZh(card.name.zh ?? "");
    setLocTextEn(card.text?.en ?? "");
    setLocTextJa(card.text?.ja ?? "");
    setLocTextZh(card.text?.zh ?? "");
    setLocDirty(false);
    setLocNameError(null);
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
    setDraftDirtyFields(new Set());
    setSpecJsonError(null);
    setLocksDirty(false);
    setAckSourceChange(false);
    setStatusAnnouncement(t("studio.reviewer.announced_reset"));
  }, [
    packId,
    activeCardView,
    locNameEn,
    locNameJa,
    locNameZh,
    locTextEn,
    locTextJa,
    locTextZh,
    locDirty,
    draftStatus,
    engineMode,
    specJson,
    scriptSnippet,
    reviewNotes,
    draftDirtyFields,
    lockedFields,
    locksDirty,
    ackSourceChange,
    t,
  ]);

  const handleUndoReset = useCallback(() => {
    if (!packId || !activeCardView || !undoResetSnapshot) return;
    const cardKey = `${packId}:${activeCardView.card.cardId}`;
    if (undoResetSnapshot.cardKey !== cardKey) return;
    setLocNameEn(undoResetSnapshot.locNameEn);
    setLocNameJa(undoResetSnapshot.locNameJa);
    setLocNameZh(undoResetSnapshot.locNameZh);
    setLocTextEn(undoResetSnapshot.locTextEn);
    setLocTextJa(undoResetSnapshot.locTextJa);
    setLocTextZh(undoResetSnapshot.locTextZh);
    setLocDirty(undoResetSnapshot.locDirty);
    setDraftStatus(undoResetSnapshot.draftStatus);
    setEngineMode(undoResetSnapshot.engineMode);
    setSpecJson(undoResetSnapshot.specJson);
    setScriptSnippet(undoResetSnapshot.scriptSnippet);
    setReviewNotes(undoResetSnapshot.reviewNotes);
    setDraftDirtyFields(new Set(undoResetSnapshot.draftDirtyFields));
    setLockedFields([...undoResetSnapshot.lockedFields]);
    setLocksDirty(undoResetSnapshot.locksDirty);
    setAckSourceChange(undoResetSnapshot.ackSourceChange);
    setLocNameError(null);
    setSpecJsonError(null);
    setUndoResetSnapshot(null);
    setStatusAnnouncement(t("studio.reviewer.announced_undo_reset"));
  }, [packId, activeCardView, undoResetSnapshot, t]);

  const handleSaveShortcut = useCallback(async () => {
    if (locDirty) {
      if (!locNameEn.trim()) {
        await handleSaveLocalization();
        return;
      }
      await handleSaveLocalization();
    }
    if (
      draftDirtyFields.size > 0 ||
      locksDirty ||
      ackSourceChange ||
      !locDirty
    ) {
      await handleSaveDraft();
    }
  }, [
    locDirty,
    locNameEn,
    draftDirtyFields.size,
    locksDirty,
    ackSourceChange,
    handleSaveLocalization,
    handleSaveDraft,
  ]);

  const handleOpenImportModal = useCallback(() => {
    if (!packWritable) return;
    onModalOpenChangeRef.current?.(true);
    setImportError(null);
    setShowImportModal(true);
  }, [packWritable]);

  const handleCloseImportModal = useCallback(() => {
    onModalOpenChangeRef.current?.(Boolean(emitResult));
    setShowImportModal(false);
    setImportError(null);
  }, [emitResult]);

  const handleImportBatchIdChange = useCallback((val: string) => {
    setImportBatchId(val);
    setImportError(null);
  }, []);

  const handleImportJsonTextChange = useCallback((val: string) => {
    setImportJsonText(val);
    setImportError(null);
  }, []);

  const hasUnsavedCardChanges =
    Boolean(packId) && (locDirty || draftDirtyFields.size > 0 || locksDirty);

  useEffect(() => {
    if (!hasUnsavedCardChanges || typeof window === "undefined") return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [hasUnsavedCardChanges]);

  if (!packId) {
    return <div className="panel">{t("studio.select_pack_prompt")}</div>;
  }

  const trusted = detail?.summary.trust.trusted ?? false;
  const hasUnsavedChanges = hasUnsavedCardChanges;

  const handleRequestSelectCard = useCallback(
    (nextId: string) => {
      if (nextId === activeCardId) return;
      if (hasUnsavedChanges && activeCardView) {
        setPendingCardSwitchId(nextId);
        return;
      }
      setPendingCardSwitchId(null);
      setActiveCardId(nextId);
    },
    [activeCardId, hasUnsavedChanges, activeCardView],
  );

  const fetchHook = detail?.summary.studioConfig?.hooks?.fetch;
  const artExtractHook = detail?.summary.studioConfig?.hooks?.artExtract;
  const hooksBadgeText = !detail?.summary.studioConfig
    ? t("studio.hooks.no_config")
    : fetchHook && artExtractHook
      ? t("studio.hooks.both")
      : fetchHook
        ? t("studio.hooks.fetch_only")
        : artExtractHook
          ? t("studio.hooks.art_only")
          : t("studio.hooks.none");
  const batchCount = selectedIds.size || (activeCardId ? 1 : cards.length);

  const emitModalNode = emitResult ? (
    <div className="modal-backdrop" onClick={closeEmitModal}>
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
          <h2 id="emit-modal-title" className="panel-title">
            {t("studio.emit_modal.title")}
          </h2>
          <button
            ref={emitCloseRef}
            type="button"
            className="sm ghost"
            onClick={closeEmitModal}
          >
            {t("common.close")}
          </button>
        </div>
        <div className="row" role="status" aria-live="polite">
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
  ) : null;

  return (
    <div className="stack">
      <div
        className="sr-only"
        role="status"
        aria-live="polite"
        aria-atomic="true"
      >
        {statusAnnouncement}
      </div>
      {banner && (
        <ErrorBanner
          banner={banner}
          onDismiss={() => setBanner(null)}
          onRetry={
            loadFailed && packId ? () => void loadAll(packId) : undefined
          }
          onReloadDrafts={
            packId ? () => void refreshCurrentPageAndAudit(packId) : undefined
          }
          onTrustPack={() => void handleTrustPack(true)}
          onOpenSettings={onOpenSettings}
        />
      )}

      {detail && (
        <div className="row">
          <span className={trusted ? "pill ok" : "pill warn"}>
            {trusted ? "Trusted" : "Untrusted"}
          </span>
          {!packWritable && (
            <span className="pill warn">{t("common.read_only")}</span>
          )}
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleTrustPack(!trusted)}
          >
            {trusted ? t("common.revoke_trust") : t("common.trust_scripts")}
          </button>
        </div>
      )}
      {detail && !packWritable && (
        <div className="banner warn" role="status" aria-live="polite">
          {t("studio.readonly_banner")}
        </div>
      )}
      {detail?.summary.studioConfigError &&
        dismissedConfigErrorPackId !== detail.summary.packId && (
          <ErrorBanner
            banner={{
              kind: "warn",
              text: detail.summary.studioConfigError,
            }}
            onDismiss={() =>
              setDismissedConfigErrorPackId(detail.summary.packId)
            }
          />
        )}
      {/* Top Workflow Bar: Inbox + Plugin Hooks + Audit Badges */}
      <div className="grid-3">
        <div className="panel stack" style={{ gap: 8 }}>
          <div className="row-between">
            <h3 className="panel-title">
              {t("studio.inbox.title", { count: inbox?.files.length ?? 0 })}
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
              {t("studio.inbox.scan")}
            </button>
          </div>
          <div
            className={`dropzone ${dragging ? "dragging" : ""}`}
            onDragOver={(e) => {
              e.preventDefault();
              if (!busy && !uploadingInbox && packWritable) setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={onDrop}
          >
            <div style={{ marginBottom: 6 }}>
              {uploadingInbox
                ? t("studio.inbox.uploading")
                : !packWritable
                  ? t("packs.readonly_hint")
                  : t("studio.inbox.drop_hint")}
            </div>
            <input
              type="file"
              aria-label={t("studio.inbox.upload_aria")}
              multiple
              disabled={busy || uploadingInbox || !packWritable}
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
              <div className="muted">{t("studio.inbox.empty")}</div>
            )}
          </div>
        </div>

        <div className="panel stack" style={{ gap: 8 }}>
          <div className="row-between">
            <h3 className="panel-title">{t("studio.hooks.title")}</h3>
            <span className={`pill ${fetchHook || artExtractHook ? "ok" : ""}`}>
              {hooksBadgeText}
            </span>
          </div>
          <div className="row">
            {fetchHook?.supportedSets && fetchHook.supportedSets.length > 0 ? (
              <select
                aria-label={t("studio.hooks.sets_aria")}
                style={{ flex: 1 }}
                value={fetchSetsInput}
                onChange={(e) => setFetchSetsInput(e.target.value)}
              >
                <option value="">{t("studio.hooks.all_sets")}</option>
                {fetchHook.supportedSets.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
            ) : (
              <input
                type="text"
                aria-label={t("studio.hooks.sets_input_aria")}
                placeholder={t("studio.hooks.sets_placeholder")}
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
              {t("studio.with_art_label")}
            </label>
          </div>
          <div className="row">
            <button
              type="button"
              className="sm primary"
              aria-disabled={
                hookBusy || !trusted || !fetchHook || !packWritable
              }
              title={
                !packWritable
                  ? t("packs.readonly_hint")
                  : !fetchHook
                    ? "No hooks.fetch configured in studio.config.json"
                    : !trusted
                      ? "Trust pack scripts first"
                      : "Run fetch hook"
              }
              onClick={() => {
                if (packWritable && !hookBusy && trusted && fetchHook) {
                  void handleRunFetch(false);
                }
              }}
            >
              {t("studio.hooks.fetch_set")}
            </button>
            <button
              type="button"
              className="sm"
              aria-disabled={
                hookBusy ||
                !trusted ||
                !fetchHook ||
                fetchHook.supportsCheckUpdates === false ||
                !packWritable
              }
              title={
                !packWritable
                  ? t("packs.readonly_hint")
                  : !fetchHook
                    ? "No hooks.fetch configured in studio.config.json"
                    : fetchHook.supportsCheckUpdates === false
                      ? "Fetch hook does not advertise checkUpdates"
                      : !trusted
                        ? "Trust pack scripts first"
                        : "Check upstream updates"
              }
              onClick={() => {
                if (
                  packWritable &&
                  !hookBusy &&
                  trusted &&
                  fetchHook &&
                  fetchHook.supportsCheckUpdates !== false
                ) {
                  void handleRunFetch(true);
                }
              }}
            >
              {t("studio.hooks.check_updates")}
            </button>
            <button
              type="button"
              className="sm"
              aria-disabled={
                hookBusy || !trusted || !artExtractHook || !packWritable
              }
              title={
                !packWritable
                  ? t("packs.readonly_hint")
                  : !artExtractHook
                    ? "No hooks.artExtract configured in studio.config.json"
                    : !trusted
                      ? "Trust pack scripts first"
                      : "Run artExtract hook"
              }
              onClick={() => {
                if (packWritable && !hookBusy && trusted && artExtractHook) {
                  void handleRunArtExtract();
                }
              }}
            >
              {t("studio.hooks.extract_art")}
            </button>
          </div>
          {hookJob && (
            <HookJobConsole
              job={hookJob}
              cancelingHook={cancelingHook}
              onCancelHook={handleCancelHook}
              onDone={handleHookDone}
              onError={handleHookError}
            />
          )}
        </div>

        <div className="panel stack" style={{ gap: 8 }}>
          <div className="row-between">
            <h3 className="panel-title">{t("studio.audit.title")}</h3>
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
              {t("studio.audit.run_btn")}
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
                    {t("studio.audit.inspect_json")}
                  </summary>
                  <div
                    className="console"
                    role="region"
                    aria-label={t("studio.audit_json_region")}
                    tabIndex={0}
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
              <span className="pill info">
                {t("studio.audit.cards", { count: audit.totalCards })}
              </span>
              <span className="pill ok">
                {t("studio.audit.verified", {
                  count: audit.draftCounts.verified,
                })}
              </span>
              <span className="pill warn">
                {t("studio.audit.review", {
                  count: audit.draftCounts.needs_review,
                })}
              </span>
              <span className="pill">
                {t("studio.audit.draft", { count: audit.draftCounts.draft })}
              </span>
              <span className="pill">
                {t("studio.audit.unparsed", {
                  count: audit.draftCounts.unparsed,
                })}
              </span>
              {(audit.staleDigestCards.length > 0 ||
                audit.pendingProposalCards.length > 0) && (
                <div
                  className="row"
                  role="group"
                  aria-label={t("studio.attention_filters")}
                  style={{ gap: 6 }}
                >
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
                        setFlagFilter((prev) =>
                          prev === "stale" ? "" : "stale",
                        );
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
                </div>
              )}
              <span
                className={`pill ${audit.illegalPresets.length > 0 ? "error" : "ok"}`}
              >
                {t("studio.audit.illegal_presets", {
                  count: audit.illegalPresets.length,
                })}
              </span>
              <span className="pill">
                {t("studio.audit.missing_loc", {
                  ja: audit.missingLocalization.ja,
                  zh: audit.missingLocalization.zh,
                })}
              </span>
            </div>
          ) : (
            <div className="muted" role="status" aria-live="polite">
              {t("studio.audit.loading")}
            </div>
          )}
        </div>
      </div>

      {pendingCardSwitchId && activeCardView && (
        <div
          className="banner warn row-between"
          role="alertdialog"
          aria-label={t("studio.reviewer.unsaved_badge")}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              setPendingCardSwitchId(null);
              document.getElementById("card-loc-name-en")?.focus();
            }
          }}
        >
          <span>
            {t("studio.dirty.banner", { cardId: activeCardView.card.cardId })}
          </span>
          <div className="row" style={{ gap: 6 }}>
            <button
              type="button"
              className="sm"
              onClick={() => {
                setPendingCardSwitchId(null);
                document.getElementById("card-loc-name-en")?.focus();
              }}
            >
              {t("studio.dirty.stay_btn")}
            </button>
            <button
              type="button"
              className="sm danger"
              onClick={() => {
                const target = pendingCardSwitchId;
                setPendingCardSwitchId(null);
                setLocDirty(false);
                setDraftDirtyFields(new Set());
                setLocksDirty(false);
                setActiveCardId(target);
              }}
            >
              {t("studio.dirty.discard_btn")}
            </button>
          </div>
        </div>
      )}

      {pendingLargeBatch && (
        <div
          className="banner warn row-between"
          role="alertdialog"
          aria-label={t("studio.catalog.large_batch_confirm", {
            action: pendingLargeBatch.action,
            count: pendingLargeBatch.count,
          })}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              setPendingLargeBatch(null);
            }
          }}
        >
          <span>
            {t("studio.catalog.large_batch_confirm", {
              action:
                pendingLargeBatch.action === "compile"
                  ? t("studio.catalog.compile_builtin", {
                      count: pendingLargeBatch.count,
                    })
                  : pendingLargeBatch.action === "llm"
                    ? t("studio.catalog.llm_generate")
                    : pendingLargeBatch.action === "export"
                      ? t("studio.catalog.export_batch")
                      : t("studio.catalog.mark_verified"),
              count: pendingLargeBatch.count,
            })}
          </span>
          <div className="row" style={{ gap: 6 }}>
            <button
              type="button"
              className="sm"
              autoFocus
              onClick={() => setPendingLargeBatch(null)}
            >
              {t("common.cancel")}
            </button>
            <button
              type="button"
              className="sm primary"
              onClick={() =>
                runCatalogBatchAction(pendingLargeBatch.action, true)
              }
            >
              {t("studio.catalog.large_batch_proceed", {
                count: pendingLargeBatch.count,
              })}
            </button>
          </div>
        </div>
      )}

      {/* Main Split Workspace */}
      <div className="studio-split">
        <CardCatalogPane
          detail={detail}
          settings={settings}
          trusted={trusted}
          writable={packWritable}
          busy={busy}
          loading={loading}
          pagedCards={cards}
          totalCardsCount={totalCardsCount}
          filteredTotalCount={filteredTotalCount}
          page={safePage}
          pageSize={pageSize}
          totalPages={totalPages}
          query={query}
          setFilter={setFilter}
          typeFilter={typeFilter}
          colorFilter={colorFilter}
          statusFilter={statusFilter}
          flagFilter={flagFilter}
          hasActiveFilters={hasActiveFilters}
          selectedIds={selectedIds}
          activeCardId={activeCardId}
          previewLocale={previewLocale}
          batchCount={batchCount}
          selectFilteredProgress={selectFilteredProgress}
          filterSelectionNotice={filterSelectionNotice}
          llmDryRun={llmDryRun}
          importTriggerRef={importTriggerRef}
          emitTriggerRef={emitTriggerRef}
          onQueryChange={(v) => {
            setQuery(v);
            setPage(0);
          }}
          onSetFilterChange={(v) => {
            setSetFilter(v);
            setPage(0);
          }}
          onTypeFilterChange={(v) => {
            setTypeFilter(v);
            setPage(0);
          }}
          onColorFilterChange={(v) => {
            setColorFilter(v);
            setPage(0);
          }}
          onStatusFilterChange={(v) => {
            setStatusFilter(v);
            setPage(0);
          }}
          onFlagFilterChange={(v) => {
            setFlagFilter(v);
            setPage(0);
          }}
          onResetFilters={resetFilters}
          onPageChange={setPage}
          onPageSizeChange={(nextSize) => {
            setPageSize(nextSize);
            setPage(0);
          }}
          onSelectCard={handleRequestSelectCard}
          onToggleSelectCard={handleToggleSelectCard}
          onToggleSelectPage={handleToggleSelectPage}
          onSelectPage={handleSelectPage}
          onSelectAllFiltered={handleSelectAllFiltered}
          onCancelSelectFiltered={handleCancelSelectFiltered}
          onClearSelection={handleClearSelection}
          onCompile={() => runCatalogBatchAction("compile")}
          onLlmGenerate={() => runCatalogBatchAction("llm")}
          onLlmDryRunChange={setLlmDryRun}
          onOpenSettings={onOpenSettings}
          onExportAgentBatch={() => runCatalogBatchAction("export")}
          onOpenImportModal={handleOpenImportModal}
          onBatchVerify={() => runCatalogBatchAction("verify")}
          onEmitPackCode={() => void handleEmitPackCode()}
        />

        <CardReviewerPane
          packId={packId}
          detail={detail}
          activeCardView={activeCardView}
          loading={loading}
          hasAnyCards={totalCardsCount > 0}
          trusted={trusted}
          writable={packWritable}
          hasUnsavedChanges={hasUnsavedChanges}
          unsavedDiffs={unsavedDiffs}
          canUndoReset={
            Boolean(undoResetSnapshot) &&
            undoResetSnapshot?.cardKey ===
              (activeCardView ? `${packId}:${activeCardView.card.cardId}` : "")
          }
          busy={busy}
          previewLocale={previewLocale}
          onPreviewLocaleChange={(next) => {
            setPreviewLocaleOverride(next);
            setStatusAnnouncement(
              t("studio.preview_locale_announced", {
                locale: next.toUpperCase(),
              }),
            );
          }}
          validationFocusNonce={validationFocusNonce}
          failedArtKey={failedArtKey}
          onArtError={setFailedArtKey}
          locNameEn={locNameEn}
          locNameJa={locNameJa}
          locNameZh={locNameZh}
          locTextEn={locTextEn}
          locTextJa={locTextJa}
          locTextZh={locTextZh}
          locNameError={locNameError}
          onLocFieldChange={handleLocFieldChange}
          onSaveLocalization={() => void handleSaveLocalization()}
          draftStatus={draftStatus}
          engineMode={engineMode}
          specJson={specJson}
          specJsonError={specJsonError}
          scriptSnippet={scriptSnippet}
          reviewNotes={reviewNotes}
          lockedFields={lockedFields}
          ackSourceChange={ackSourceChange}
          onAckSourceChange={handleAckSourceChangeWrapped}
          onDraftStatusChange={handleDraftStatusChange}
          onEngineModeChange={handleEngineModeChange}
          onSpecJsonChange={handleSpecJsonChange}
          onScriptSnippetChange={handleScriptSnippetChange}
          onReviewNotesChange={handleReviewNotesChange}
          onToggleLockField={handleToggleLockField}
          onResolveProposal={(idx, act) => void handleResolveProposal(idx, act)}
          onCompileCard={(id) => void handleCompile([id])}
          onLlmDraftCard={(id) => void handleLlmGenerate([id])}
          onSaveDraft={() => void handleSaveDraft()}
          onSaveShortcut={() => void handleSaveShortcut()}
          onResetToSaved={handleResetToSaved}
          onUndoReset={handleUndoReset}
          onRunCardTest={() => void handleRunCardTest()}
          llmPreview={llmPreview}
          cardTestResult={cardTestResult}
        />
      </div>

      {/* Emit Pack Code Preview Modal */}
      {emitModalNode &&
        (typeof document !== "undefined"
          ? createPortal(emitModalNode, document.body)
          : emitModalNode)}

      <AgentBatchImportModal
        open={showImportModal}
        busy={busy}
        batches={batches}
        importBatchId={importBatchId}
        importJsonText={importJsonText}
        importError={importError}
        cardById={cardById}
        allCardsLoaded={totalCardsCount <= cards.length}
        fallbackFocusRef={importTriggerRef}
        onBatchIdChange={handleImportBatchIdChange}
        onJsonTextChange={handleImportJsonTextChange}
        onClearImportError={() => setImportError(null)}
        onClose={handleCloseImportModal}
        onImport={() => void handleImportAgentBatch()}
      />
    </div>
  );
}
