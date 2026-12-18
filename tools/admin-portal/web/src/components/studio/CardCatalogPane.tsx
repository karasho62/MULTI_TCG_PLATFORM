import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from "react";
import type { LocaleCode } from "@tcg/platform-kernel";
import type {
  DraftCardView,
  PackDetail,
  PublicStudioSettings,
  ReviewStatus,
} from "../../../../server/studio-types.js";
import { useI18n } from "../../i18n.js";
import { CardCatalogRow } from "./CardCatalogRow.js";

const ALL_STATUSES: ReviewStatus[] = [
  "unparsed",
  "draft",
  "needs_review",
  "verified",
  "blocked",
];

type Props = {
  detail: PackDetail | null;
  settings: PublicStudioSettings | null;
  trusted: boolean;
  writable?: boolean;
  busy: boolean;
  loading: boolean;
  pagedCards: DraftCardView[];
  totalCardsCount: number;
  filteredTotalCount: number;
  page: number;
  pageSize: number;
  totalPages: number;
  query: string;
  setFilter: string;
  typeFilter: string;
  colorFilter: string;
  statusFilter: "" | ReviewStatus;
  flagFilter: "" | "stale" | "proposals" | "locked";
  hasActiveFilters: boolean;
  selectedIds: Set<string>;
  activeCardId: string | null;
  previewLocale: LocaleCode;
  batchCount: number;
  selectFilteredProgress: { loaded: number; total: number } | null;
  filterSelectionNotice: boolean;
  llmDryRun: boolean;
  importTriggerRef: RefObject<HTMLButtonElement | null>;
  emitTriggerRef: RefObject<HTMLButtonElement | null>;
  onQueryChange: (val: string) => void;
  onSetFilterChange: (val: string) => void;
  onTypeFilterChange: (val: string) => void;
  onColorFilterChange: (val: string) => void;
  onStatusFilterChange: (val: "" | ReviewStatus) => void;
  onFlagFilterChange: (val: "" | "stale" | "proposals" | "locked") => void;
  onResetFilters: () => void;
  onPageChange: (nextPage: number) => void;
  onPageSizeChange: (nextSize: number) => void;
  onSelectCard: (cardId: string) => void;
  onToggleSelectCard: (cardId: string) => void;
  onToggleSelectPage: (checked: boolean) => void;
  onSelectPage: () => void;
  onSelectAllFiltered: () => void;
  onCancelSelectFiltered: () => void;
  onClearSelection: () => void;
  onCompile: () => void;
  onLlmGenerate: () => void;
  onLlmDryRunChange: (checked: boolean) => void;
  onOpenSettings: () => void;
  onExportAgentBatch: () => void;
  onOpenImportModal: () => void;
  onBatchVerify: () => void;
  onEmitPackCode: () => void;
};

/**
 * Memoized left catalog pane isolating filter controls, batch toolbar,
 * server-paged/client-paged rows, and pagination navigation.
 */
export const CardCatalogPane = memo(function CardCatalogPane({
  detail,
  settings,
  trusted,
  writable = true,
  busy,
  loading,
  pagedCards,
  totalCardsCount,
  filteredTotalCount,
  page,
  pageSize,
  totalPages,
  query,
  setFilter,
  typeFilter,
  colorFilter,
  statusFilter,
  flagFilter,
  hasActiveFilters,
  selectedIds,
  activeCardId,
  previewLocale,
  batchCount,
  selectFilteredProgress,
  filterSelectionNotice,
  llmDryRun,
  importTriggerRef,
  emitTriggerRef,
  onQueryChange,
  onSetFilterChange,
  onTypeFilterChange,
  onColorFilterChange,
  onStatusFilterChange,
  onFlagFilterChange,
  onResetFilters,
  onPageChange,
  onPageSizeChange,
  onSelectCard,
  onToggleSelectCard,
  onToggleSelectPage,
  onSelectPage,
  onSelectAllFiltered,
  onCancelSelectFiltered,
  onClearSelection,
  onCompile,
  onLlmGenerate,
  onLlmDryRunChange,
  onOpenSettings,
  onExportAgentBatch,
  onOpenImportModal,
  onBatchVerify,
  onEmitPackCode,
}: Props) {
  const { t } = useI18n();
  const compileHook = detail?.summary.studioConfig?.hooks?.compile;
  const selectAllRef = useRef<HTMLInputElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const rowRefs = useRef<Array<HTMLTableRowElement | null>>([]);
  const pendingRowFocusRef = useRef(false);
  const [focusedCardId, setFocusedCardId] = useState<string | null>(null);
  const [pageInput, setPageInput] = useState(() => String(page + 1));

  useEffect(() => {
    setPageInput(String(page + 1));
  }, [page]);

  useEffect(() => {
    rowRefs.current.length = pagedCards.length;
    if (!loading && pendingRowFocusRef.current && pagedCards.length > 0) {
      pendingRowFocusRef.current = false;
      setFocusedCardId(pagedCards[0]!.card.cardId);
      const firstRow = rowRefs.current[0];
      firstRow?.focus();
      firstRow?.scrollIntoView?.({ block: "nearest" });
    }
  }, [loading, pagedCards]);

  const commitPageJump = useCallback(() => {
    const trimmed = pageInput.trim();
    if (!/^\d+$/.test(trimmed)) {
      setPageInput(String(page + 1));
      return;
    }
    const maxPages = Math.max(1, totalPages);
    const target = Math.max(
      0,
      Math.min(maxPages - 1, Number.parseInt(trimmed, 10) - 1),
    );
    setPageInput(String(target + 1));
    if (target !== page) onPageChange(target);
  }, [pageInput, page, totalPages, onPageChange]);

  const handleResetFilters = useCallback(() => {
    onResetFilters();
    searchInputRef.current?.focus();
  }, [onResetFilters]);

  const allPageSelected = useMemo(
    () =>
      pagedCards.length > 0 &&
      pagedCards.every((c) => selectedIds.has(c.card.cardId)),
    [pagedCards, selectedIds],
  );
  const somePageSelected = useMemo(
    () => pagedCards.some((c) => selectedIds.has(c.card.cardId)),
    [pagedCards, selectedIds],
  );

  useEffect(() => {
    if (selectAllRef.current) {
      selectAllRef.current.indeterminate = somePageSelected && !allPageSelected;
    }
  }, [somePageSelected, allPageSelected]);

  const effectiveFocusedCardId =
    focusedCardId && pagedCards.some((c) => c.card.cardId === focusedCardId)
      ? focusedCardId
      : activeCardId && pagedCards.some((c) => c.card.cardId === activeCardId)
        ? activeCardId
        : (pagedCards[0]?.card.cardId ?? null);

  const handleRowKeyDown = useCallback(
    (e: KeyboardEvent<HTMLTableRowElement>, rowIdx: number, cardId: string) => {
      if (e.target !== e.currentTarget) return;
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        onSelectCard(cardId);
        return;
      }
      if (e.key === "PageDown" && page + 1 < totalPages) {
        e.preventDefault();
        pendingRowFocusRef.current = true;
        onPageChange(page + 1);
        return;
      }
      if (e.key === "PageUp" && page > 0) {
        e.preventDefault();
        pendingRowFocusRef.current = true;
        onPageChange(page - 1);
        return;
      }
      let nextIdx = -1;
      if (e.key === "ArrowDown" && rowIdx + 1 < pagedCards.length) {
        nextIdx = rowIdx + 1;
      } else if (e.key === "ArrowUp" && rowIdx > 0) {
        nextIdx = rowIdx - 1;
      } else if (e.key === "Home" && pagedCards.length > 0) {
        nextIdx = 0;
      } else if (e.key === "End" && pagedCards.length > 0) {
        nextIdx = pagedCards.length - 1;
      }
      if (nextIdx >= 0 && pagedCards[nextIdx]) {
        e.preventDefault();
        const nextId = pagedCards[nextIdx]!.card.cardId;
        setFocusedCardId(nextId);
        const nextRow = rowRefs.current[nextIdx];
        nextRow?.focus();
        nextRow?.scrollIntoView?.({ block: "nearest" });
      }
    },
    [pagedCards, onSelectCard, page, totalPages, onPageChange],
  );

  return (
    <div className="panel stack">
      <div className="catalog-filter-row">
        <div className="catalog-search-group">
          <input
            ref={searchInputRef}
            type="text"
            className="catalog-search-input"
            aria-label={t("studio.catalog.search_aria")}
            placeholder={t("studio.catalog.search_placeholder")}
            value={query}
            onChange={(e) => onQueryChange(e.target.value)}
            onKeyDown={(e) => {
              if (
                e.nativeEvent.isComposing ||
                e.keyCode === 229 ||
                e.key === "Process"
              ) {
                return;
              }
              if (e.key === "Escape" && query) {
                e.preventDefault();
                onQueryChange("");
              }
            }}
          />
          {query && (
            <button
              type="button"
              className="sm ghost"
              aria-label={t("studio.catalog.clear_search")}
              onClick={() => {
                onQueryChange("");
                searchInputRef.current?.focus();
              }}
            >
              ×
            </button>
          )}
        </div>
        <select
          aria-label={t("studio.catalog.filter_set")}
          className="catalog-filter-select"
          value={setFilter}
          onChange={(e) => onSetFilterChange(e.target.value)}
        >
          <option value="">{t("studio.catalog.all_sets")}</option>
          {(detail?.sets ?? []).map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
        <select
          aria-label={t("studio.catalog.filter_type")}
          className="catalog-filter-select"
          value={typeFilter}
          onChange={(e) => onTypeFilterChange(e.target.value)}
        >
          <option value="">{t("studio.catalog.all_types")}</option>
          {(detail?.cardTypes ?? []).map((tp) => (
            <option key={tp} value={tp}>
              {tp}
            </option>
          ))}
        </select>
        <select
          aria-label={t("studio.catalog.filter_color")}
          className="catalog-filter-select"
          value={colorFilter}
          onChange={(e) => onColorFilterChange(e.target.value)}
        >
          <option value="">{t("studio.catalog.all_colors")}</option>
          {(detail?.colors ?? []).map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
        <select
          aria-label={t("studio.catalog.filter_status")}
          className="catalog-filter-select"
          value={statusFilter}
          onChange={(e) =>
            onStatusFilterChange(e.target.value as "" | ReviewStatus)
          }
        >
          <option value="">{t("studio.catalog.all_statuses")}</option>
          {ALL_STATUSES.map((st) => (
            <option key={st} value={st}>
              {t(`studio.status.${st}` as Parameters<typeof t>[0])}
            </option>
          ))}
        </select>
        <select
          aria-label={t("studio.catalog.filter_flag")}
          className="catalog-filter-select"
          value={flagFilter}
          onChange={(e) =>
            onFlagFilterChange(
              e.target.value as "" | "stale" | "proposals" | "locked",
            )
          }
        >
          <option value="">{t("studio.catalog.all_flags")}</option>
          <option value="proposals">
            {t("studio.catalog.flag_proposals")}
          </option>
          <option value="stale">{t("studio.catalog.flag_stale")}</option>
          <option value="locked">{t("studio.catalog.flag_locked")}</option>
        </select>
        {hasActiveFilters && (
          <button
            type="button"
            className="sm ghost"
            onClick={handleResetFilters}
          >
            {t("studio.catalog.reset")}
          </button>
        )}
      </div>

      {/* Dual-Entry Batch Action Toolbar */}
      <div className="row-between">
        <div className="row">
          <button
            type="button"
            className="sm primary"
            aria-disabled={
              !writable ||
              busy ||
              batchCount === 0 ||
              (Boolean(compileHook) && !trusted)
            }
            title={
              !writable
                ? t("studio.readonly_action_hint")
                : batchCount === 0
                  ? t("studio.catalog.tooltip.no_targets")
                  : compileHook && !trusted
                    ? t("studio.catalog.tooltip.trust_compile")
                    : compileHook
                      ? t("studio.catalog.tooltip.uses_compile_hook", {
                          command: compileHook.command,
                        })
                      : t("studio.catalog.tooltip.uses_builtin_compiler")
            }
            onClick={() => {
              if (
                writable &&
                !busy &&
                batchCount > 0 &&
                (!compileHook || trusted)
              ) {
                onCompile();
              }
            }}
          >
            {compileHook
              ? t("studio.catalog.compile_hook", { count: batchCount })
              : t("studio.catalog.compile_builtin", { count: batchCount })}
          </button>
          <button
            id="catalog-llm-generate-btn"
            type="button"
            className="sm"
            aria-disabled={
              (!writable && !llmDryRun) || busy || batchCount === 0
            }
            onClick={() => {
              if ((writable || llmDryRun) && !busy && batchCount > 0) {
                onLlmGenerate();
              }
            }}
            title={
              !writable && !llmDryRun
                ? t("studio.readonly_action_hint")
                : batchCount === 0
                  ? t("studio.catalog.tooltip.no_targets")
                  : settings?.llm.hasEffectiveApiKey
                    ? t("studio.catalog.tooltip.llm_ready", {
                        provider: settings.llm.provider,
                        model: settings.llm.model,
                      })
                    : t("studio.catalog.tooltip.llm_missing_key")
            }
          >
            {t("studio.catalog.llm_generate")}
          </button>
          <label className="row" style={{ gap: 4, fontSize: 11.5 }}>
            <input
              type="checkbox"
              aria-describedby="catalog-llm-generate-btn"
              checked={llmDryRun}
              onChange={(e) => onLlmDryRunChange(e.target.checked)}
            />
            {t("studio.dry_run_label")}
          </label>
          <button type="button" className="sm ghost" onClick={onOpenSettings}>
            {t("studio.catalog.llm_settings")}
          </button>
        </div>
        <div className="row">
          <button
            type="button"
            className="sm"
            aria-disabled={!writable || busy || batchCount === 0}
            title={!writable ? t("studio.readonly_action_hint") : undefined}
            onClick={() => {
              if (writable && !busy && batchCount > 0) onExportAgentBatch();
            }}
          >
            {t("studio.catalog.export_batch")}
          </button>
          <button
            ref={importTriggerRef}
            type="button"
            className="sm"
            aria-disabled={!writable || busy}
            title={!writable ? t("studio.readonly_action_hint") : undefined}
            onClick={() => {
              if (writable && !busy) onOpenImportModal();
            }}
          >
            {t("studio.catalog.import_batch")}
          </button>
          <button
            type="button"
            className="sm ok"
            aria-disabled={!writable || busy || batchCount === 0}
            title={!writable ? t("studio.readonly_action_hint") : undefined}
            onClick={() => {
              if (writable && !busy && batchCount > 0) onBatchVerify();
            }}
          >
            {t("studio.catalog.mark_verified")}
          </button>
          <button
            ref={emitTriggerRef}
            type="button"
            className="sm primary"
            aria-disabled={!writable || busy || totalCardsCount === 0}
            title={
              !writable
                ? t("studio.readonly_action_hint")
                : "Emit verified (or selected) drafts into authoring/generated-cards.ts"
            }
            onClick={() => {
              if (writable && !busy && totalCardsCount > 0) onEmitPackCode();
            }}
          >
            {t("studio.catalog.emit_code")}
          </button>
        </div>
      </div>

      <div className="row-between muted" style={{ fontSize: 12 }}>
        <span>
          {t("studio.catalog.showing_summary", {
            range:
              filteredTotalCount === 0 || pagedCards.length === 0
                ? "0"
                : `${page * pageSize + 1}–${page * pageSize + pagedCards.length}`,
            filtered: filteredTotalCount,
            total: totalCardsCount,
            selected: selectedIds.size,
          })}
        </span>
        <div className="row">
          <button
            type="button"
            className="sm ghost"
            aria-disabled={pagedCards.length === 0}
            onClick={() => {
              if (pagedCards.length > 0) onSelectPage();
            }}
          >
            {t("studio.catalog.select_page", { count: pagedCards.length })}
          </button>
          <button
            type="button"
            className="sm ghost"
            aria-disabled={
              busy ||
              filteredTotalCount === 0 ||
              selectFilteredProgress !== null
            }
            onClick={() => {
              if (
                !busy &&
                filteredTotalCount > 0 &&
                selectFilteredProgress === null
              ) {
                onSelectAllFiltered();
              }
            }}
          >
            {selectFilteredProgress
              ? t("studio.catalog.selecting_progress", {
                  loaded: selectFilteredProgress.loaded,
                  total: selectFilteredProgress.total,
                })
              : t("studio.catalog.select_filtered", {
                  count: filteredTotalCount,
                })}
          </button>
          {selectFilteredProgress && (
            <button
              type="button"
              className="sm danger"
              onClick={onCancelSelectFiltered}
            >
              {t("studio.catalog.cancel_select")}
            </button>
          )}
          <button
            type="button"
            className="sm ghost"
            aria-disabled={selectedIds.size === 0}
            onClick={() => {
              if (selectedIds.size > 0) onClearSelection();
            }}
          >
            {t("studio.catalog.clear")}
          </button>
        </div>
      </div>

      {filterSelectionNotice && selectedIds.size > 0 && (
        <div className="muted" role="status" style={{ fontSize: 11.5 }}>
          {t("studio.catalog.off_filter_notice", {
            selected: selectedIds.size,
          })}
        </div>
      )}

      <div
        className="sr-only"
        role="status"
        aria-live="polite"
        aria-atomic="true"
      >
        {loading
          ? t("common.loading")
          : t("studio.results_announced", {
              shown: pagedCards.length,
              filtered: filteredTotalCount,
              page: page + 1,
              totalPages,
            })}
      </div>

      <div className="card-list-scroll">
        <table aria-label={t("studio.catalog.table_aria")}>
          <thead>
            <tr>
              <th scope="col" style={{ width: 28 }}>
                <input
                  ref={selectAllRef}
                  type="checkbox"
                  aria-label={t("studio.catalog.select_page_aria")}
                  aria-checked={
                    allPageSelected
                      ? "true"
                      : somePageSelected
                        ? "mixed"
                        : "false"
                  }
                  disabled={pagedCards.length === 0}
                  checked={allPageSelected}
                  onChange={(e) => onToggleSelectPage(e.target.checked)}
                />
              </th>
              <th scope="col">{t("studio.catalog.th_card")}</th>
              <th scope="col">{t("studio.catalog.th_type_color")}</th>
              <th scope="col">{t("studio.catalog.th_status_flags")}</th>
            </tr>
          </thead>
          <tbody>
            {pagedCards.map((view, rowIdx) => (
              <CardCatalogRow
                key={view.card.cardId}
                view={view}
                rowIdx={rowIdx}
                isActive={view.card.cardId === activeCardId}
                isSelected={selectedIds.has(view.card.cardId)}
                isTabbable={view.card.cardId === effectiveFocusedCardId}
                previewLocale={previewLocale}
                rowRef={(el) => {
                  rowRefs.current[rowIdx] = el;
                }}
                onFocusRow={setFocusedCardId}
                onSelect={onSelectCard}
                onToggleSelect={onToggleSelectCard}
                onRowKeyDown={handleRowKeyDown}
              />
            ))}
            {loading && pagedCards.length === 0 && (
              <tr>
                <td
                  colSpan={4}
                  className="muted"
                  role="status"
                  aria-live="polite"
                >
                  {t("studio.catalog.loading_rows")}
                </td>
              </tr>
            )}
            {!loading && pagedCards.length === 0 && (
              <tr>
                <td colSpan={4} className="muted">
                  {totalCardsCount === 0
                    ? t("studio.catalog.empty_pack")
                    : t("studio.catalog.empty_filtered")}
                  {hasActiveFilters && (
                    <button
                      type="button"
                      className="sm ghost"
                      style={{ marginLeft: 8 }}
                      onClick={handleResetFilters}
                    >
                      {t("studio.catalog.reset_filters")}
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
        aria-label={t("studio.catalog.nav_aria")}
        style={{ fontSize: 12 }}
      >
        <div className="row">
          <button
            type="button"
            className="sm"
            aria-disabled={page === 0}
            onClick={() => {
              if (page > 0) onPageChange(0);
            }}
          >
            {t("studio.catalog.first")}
          </button>
          <button
            type="button"
            className="sm"
            aria-disabled={page === 0}
            onClick={() => {
              if (page > 0) onPageChange(Math.max(0, page - 1));
            }}
          >
            {t("studio.catalog.prev")}
          </button>
          <span className="row" style={{ gap: 4 }}>
            <input
              type="number"
              min={1}
              max={Math.max(1, totalPages)}
              aria-label={t("studio.catalog.page_jump_aria", {
                total: Math.max(1, totalPages),
              })}
              disabled={totalPages <= 1}
              value={pageInput}
              onChange={(e) => setPageInput(e.target.value)}
              onBlur={commitPageJump}
              onKeyDown={(e) => {
                if (
                  e.nativeEvent.isComposing ||
                  e.keyCode === 229 ||
                  e.key === "Process"
                ) {
                  return;
                }
                if (e.key === "Enter") {
                  e.preventDefault();
                  commitPageJump();
                }
              }}
              style={{ width: 64 }}
            />
            <span>
              {t("studio.catalog.page_of", { total: Math.max(1, totalPages) })}
            </span>
          </span>
          <button
            type="button"
            className="sm"
            aria-disabled={page + 1 >= totalPages}
            onClick={() => {
              if (page + 1 < totalPages)
                onPageChange(Math.min(totalPages - 1, page + 1));
            }}
          >
            {t("studio.catalog.next")}
          </button>
          <button
            type="button"
            className="sm"
            aria-disabled={page + 1 >= totalPages}
            onClick={() => {
              if (page + 1 < totalPages) onPageChange(totalPages - 1);
            }}
          >
            {t("studio.catalog.last")}
          </button>
        </div>
        <div className="row">
          <select
            aria-label={t("studio.catalog.per_page_aria")}
            style={{ width: "auto", minWidth: 100 }}
            value={pageSize}
            onChange={(e) => onPageSizeChange(Number(e.target.value))}
          >
            {[25, 50, 100, 200, 500].map((size) => (
              <option key={size} value={size}>
                {t("studio.catalog.per_page_option", { size })}
              </option>
            ))}
          </select>
        </div>
      </nav>
    </div>
  );
});
