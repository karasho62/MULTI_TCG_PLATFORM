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
  const rowRefs = useRef<Array<HTMLTableRowElement | null>>([]);
  const [focusedCardId, setFocusedCardId] = useState<string | null>(null);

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
        rowRefs.current[nextIdx]?.focus();
      }
    },
    [pagedCards, onSelectCard],
  );

  return (
    <div className="panel stack">
      <div className="row">
        <input
          type="text"
          aria-label="Search Cards"
          placeholder="Search ID, name (EN/JA/ZH), text, traits, keywords..."
          value={query}
          onChange={(e) => onQueryChange(e.target.value)}
          style={{ flex: "2 1 180px", minWidth: 160 }}
        />
        <select
          aria-label="Filter by Set"
          style={{ flex: "1 1 105px", minWidth: 100 }}
          value={setFilter}
          onChange={(e) => onSetFilterChange(e.target.value)}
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
          onChange={(e) => onTypeFilterChange(e.target.value)}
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
          onChange={(e) => onColorFilterChange(e.target.value)}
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
          onChange={(e) =>
            onStatusFilterChange(e.target.value as "" | ReviewStatus)
          }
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
          onChange={(e) =>
            onFlagFilterChange(
              e.target.value as "" | "stale" | "proposals" | "locked",
            )
          }
        >
          <option value="">All Flags</option>
          <option value="proposals">Has Proposals</option>
          <option value="stale">Stale Digest</option>
          <option value="locked">Locked Fields</option>
        </select>
        {hasActiveFilters && (
          <button type="button" className="sm ghost" onClick={onResetFilters}>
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
            onClick={onCompile}
          >
            {compileHook ? "Compile Hook" : "Deterministic Compile"} (
            {batchCount})
          </button>
          <button
            id="catalog-llm-generate-btn"
            type="button"
            className="sm"
            disabled={busy || batchCount === 0}
            onClick={onLlmGenerate}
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
              aria-describedby="catalog-llm-generate-btn"
              checked={llmDryRun}
              onChange={(e) => onLlmDryRunChange(e.target.checked)}
            />
            {t("studio.dry_run_label")}
          </label>
          <button type="button" className="sm ghost" onClick={onOpenSettings}>
            LLM Settings
          </button>
        </div>
        <div className="row">
          <button
            type="button"
            className="sm"
            disabled={busy || batchCount === 0}
            onClick={onExportAgentBatch}
          >
            Export Agent Batch
          </button>
          <button
            ref={importTriggerRef}
            type="button"
            className="sm"
            disabled={busy}
            onClick={onOpenImportModal}
          >
            Import Agent Batch
          </button>
          <button
            type="button"
            className="sm ok"
            disabled={busy || batchCount === 0}
            onClick={onBatchVerify}
          >
            Mark Verified
          </button>
          <button
            ref={emitTriggerRef}
            type="button"
            className="sm primary"
            disabled={busy || totalCardsCount === 0}
            onClick={onEmitPackCode}
            title="Emit verified (or selected) drafts into authoring/generated-cards.ts"
          >
            Emit Pack Code
          </button>
        </div>
      </div>

      <div className="row-between muted" style={{ fontSize: 12 }}>
        <span>
          Showing{" "}
          {filteredTotalCount === 0 || pagedCards.length === 0
            ? 0
            : `${page * pageSize + 1}–${page * pageSize + pagedCards.length}`}{" "}
          of {filteredTotalCount} matching ({totalCardsCount} total ·{" "}
          {selectedIds.size} selected)
        </span>
        <div className="row">
          <button
            type="button"
            className="sm ghost"
            disabled={pagedCards.length === 0}
            onClick={onSelectPage}
          >
            Select Page ({pagedCards.length})
          </button>
          <button
            type="button"
            className="sm ghost"
            disabled={busy || filteredTotalCount === 0}
            onClick={onSelectAllFiltered}
          >
            Select All Filtered ({filteredTotalCount})
          </button>
          <button
            type="button"
            className="sm ghost"
            disabled={selectedIds.size === 0}
            onClick={onClearSelection}
          >
            Clear
          </button>
        </div>
      </div>

      <div className="sr-only" role="status" aria-live="polite">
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
        <table aria-label="Pack Card Catalog">
          <thead>
            <tr>
              <th scope="col" style={{ width: 28 }}>
                <input
                  ref={selectAllRef}
                  type="checkbox"
                  aria-label="Toggle Select Current Page"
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
              <th scope="col">Card</th>
              <th scope="col">Type / Color</th>
              <th scope="col">Status &amp; Flags</th>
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
                  Loading pack catalog and authoring drafts...
                </td>
              </tr>
            )}
            {!loading && pagedCards.length === 0 && (
              <tr>
                <td colSpan={4} className="muted">
                  {totalCardsCount === 0
                    ? "This pack has no cards defined yet."
                    : "No cards match the current filter."}
                  {hasActiveFilters && (
                    <button
                      type="button"
                      className="sm ghost"
                      style={{ marginLeft: 8 }}
                      onClick={onResetFilters}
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
            disabled={page === 0}
            onClick={() => onPageChange(0)}
          >
            First
          </button>
          <button
            type="button"
            className="sm"
            disabled={page === 0}
            onClick={() => onPageChange(Math.max(0, page - 1))}
          >
            Prev
          </button>
          <span>
            Page {page + 1} / {totalPages}
          </span>
          <button
            type="button"
            className="sm"
            disabled={page + 1 >= totalPages}
            onClick={() => onPageChange(Math.min(totalPages - 1, page + 1))}
          >
            Next
          </button>
          <button
            type="button"
            className="sm"
            disabled={page + 1 >= totalPages}
            onClick={() => onPageChange(totalPages - 1)}
          >
            Last
          </button>
        </div>
        <div className="row">
          <select
            aria-label="Cards per page"
            style={{ width: "auto", minWidth: 100 }}
            value={pageSize}
            onChange={(e) => onPageSizeChange(Number(e.target.value))}
          >
            {[25, 50, 100, 200, 500].map((size) => (
              <option key={size} value={size}>
                {size} / page
              </option>
            ))}
          </select>
        </div>
      </nav>
    </div>
  );
});
