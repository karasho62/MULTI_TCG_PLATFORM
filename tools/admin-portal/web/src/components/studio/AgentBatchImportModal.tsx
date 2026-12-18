import {
  memo,
  useEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import type {
  AgentBatchSummary,
  DraftCardView,
} from "../../../../server/studio-types.js";
import { useI18n } from "../../i18n.js";
import { useDebouncedValue } from "../../useDebouncedValue.js";
import { useDialogFocus } from "../../useDialogFocus.js";
import { ErrorBanner, type BannerState } from "../ErrorBanner.js";

const LARGE_IMPORT_PREVIEW_BYTES = 50_000;

type Props = {
  open: boolean;
  busy: boolean;
  batches: AgentBatchSummary[];
  importBatchId: string;
  importJsonText: string;
  importError: BannerState | null;
  cardById: Map<string, DraftCardView>;
  allCardsLoaded: boolean;
  fallbackFocusRef: RefObject<HTMLButtonElement | null>;
  onBatchIdChange: (batchId: string) => void;
  onJsonTextChange: (jsonText: string) => void;
  onClearImportError: () => void;
  onClose: () => void;
  onImport: () => void;
};

/**
 * Memoized Agent Batch Import modal with debounced JSON preview (`250ms`),
 * >50 KB synchronous-parse guard, and focus-trapped dialog lifecycle.
 */
export const AgentBatchImportModal = memo(function AgentBatchImportModal({
  open,
  busy,
  batches,
  importBatchId,
  importJsonText,
  importError,
  cardById,
  allCardsLoaded,
  fallbackFocusRef,
  onBatchIdChange,
  onJsonTextChange,
  onClearImportError,
  onClose,
  onImport,
}: Props) {
  const { t } = useI18n();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const selectRef = useRef<HTMLSelectElement | null>(null);
  const [forceLargePreview, setForceLargePreview] = useState(false);

  useEffect(() => {
    if (!open) {
      setForceLargePreview(false);
    }
  }, [open]);

  useDialogFocus({
    open,
    containerRef: dialogRef,
    initialFocusRef: selectRef,
    fallbackFocusRef,
    onEscape: () => {
      if (!busy) onClose();
    },
  });

  const debouncedText = useDebouncedValue(importJsonText, 250);
  const isTooLargeForAutoPreview =
    debouncedText.length > LARGE_IMPORT_PREVIEW_BYTES && !forceLargePreview;

  const importPreview = useMemo(() => {
    const raw = debouncedText.trim();
    if (!raw || isTooLargeForAutoPreview) return null;
    try {
      const parsed = JSON.parse(raw) as unknown;
      const items = Array.isArray(parsed)
        ? parsed
        : parsed &&
            typeof parsed === "object" &&
            Array.isArray((parsed as { items?: unknown }).items)
          ? (parsed as { items: unknown[] }).items
          : null;
      if (!items || items.length === 0) {
        return {
          valid: false as const,
          error: t("studio.import_modal.err_expected_array"),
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
          if (allCardsLoaded) unknown++;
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
        error:
          err instanceof Error
            ? err.message
            : t("studio.import_modal.invalid_json_fallback"),
      };
    }
  }, [debouncedText, isTooLargeForAutoPreview, cardById, allCardsLoaded, t]);

  if (!open) return null;

  const modalNode = (
    <div
      className="modal-backdrop"
      onClick={() => {
        if (!busy) onClose();
      }}
    >
      <div
        ref={dialogRef}
        className="modal stack"
        role="dialog"
        aria-modal="true"
        aria-busy={busy || undefined}
        aria-labelledby="import-modal-title"
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="row-between">
          <h2 id="import-modal-title" className="panel-title">
            {t("studio.import_modal.title")}
          </h2>
          <button
            type="button"
            className="sm ghost"
            aria-disabled={busy}
            onClick={() => {
              if (!busy) onClose();
            }}
          >
            {t("common.close")}
          </button>
        </div>
        <div className="muted">{t("studio.import_modal.desc")}</div>
        {importError && (
          <ErrorBanner
            banner={importError}
            onDismiss={() => {
              onClearImportError();
              selectRef.current?.focus();
            }}
          />
        )}
        <div className="field">
          <label htmlFor="import-batch-select">
            {t("studio.import_modal.batch_label")}
          </label>
          <select
            ref={selectRef}
            id="import-batch-select"
            value={importBatchId}
            onChange={(e) => onBatchIdChange(e.target.value)}
          >
            <option value="">
              {t("studio.import_modal.batch_placeholder")}
            </option>
            {batches.map((b) => (
              <option key={b.batchId} value={b.batchId}>
                {t("studio.import_modal.batch_option", {
                  batchId: b.batchId,
                  count: b.cardCount,
                })}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="import-batch-json">
            {t("studio.import_modal.json_label")}
          </label>
          <textarea
            id="import-batch-json"
            aria-invalid={
              Boolean(importError || (importPreview && !importPreview.valid)) ||
              undefined
            }
            className="code"
            rows={10}
            placeholder='{"items": [{"cardId": "CARD-001", "engineMode": "declarative", "declarativeSpec": {}}]}'
            value={importJsonText}
            onChange={(e) => {
              setForceLargePreview(false);
              onJsonTextChange(e.target.value);
            }}
          />
        </div>
        {isTooLargeForAutoPreview && (
          <div className="banner info row-between" style={{ fontSize: 12 }}>
            <span>
              {t("studio.import_modal.large_banner", {
                kb: (debouncedText.length / 1024).toFixed(1),
              })}
            </span>
            <button
              type="button"
              className="sm"
              onClick={() => setForceLargePreview(true)}
            >
              {t("studio.import_modal.preview_btn")}
            </button>
          </div>
        )}
        {importPreview && (
          <div
            role="status"
            aria-live="polite"
            className={`banner ${importPreview.valid ? "info" : "warn"}`}
            style={{ fontSize: 12 }}
          >
            {importPreview.valid
              ? t("studio.import_modal.preview_valid", {
                  total: importPreview.total,
                  locked: importPreview.lockedOrVerified,
                  unknownSuffix:
                    importPreview.unknown > 0
                      ? t("studio.import_modal.preview_unknown_suffix", {
                          count: importPreview.unknown,
                        })
                      : "",
                })
              : t("studio.import_modal.preview_invalid", {
                  error: importPreview.error,
                })}
            {!allCardsLoaded && importPreview.valid && (
              <div className="muted" style={{ marginTop: 4 }}>
                {t("studio.import_modal.partial_page_hint")}
              </div>
            )}
          </div>
        )}
        <div className="row-between">
          <button
            type="button"
            aria-disabled={busy}
            onClick={() => {
              if (!busy) onClose();
            }}
          >
            {t("common.cancel")}
          </button>
          <button
            type="button"
            className="primary"
            aria-disabled={
              busy ||
              (!importBatchId && !importJsonText.trim()) ||
              Boolean(
                importJsonText.trim() && importPreview && !importPreview.valid,
              )
            }
            onClick={() => {
              if (
                busy ||
                (!importBatchId && !importJsonText.trim()) ||
                (importJsonText.trim() && importPreview && !importPreview.valid)
              ) {
                return;
              }
              onImport();
            }}
          >
            {t("studio.import_modal.submit_btn")}
          </button>
        </div>
      </div>
    </div>
  );

  return typeof document !== "undefined"
    ? createPortal(modalNode, document.body)
    : modalNode;
});
