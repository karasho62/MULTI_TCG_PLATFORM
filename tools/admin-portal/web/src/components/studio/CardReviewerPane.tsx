import {
  memo,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { resolveLocalizedText, type LocaleCode } from "@tcg/platform-kernel";
import type {
  AuthoringProposal,
  CardTestResult,
  DraftCardView,
  PackDetail,
  ReviewStatus,
} from "../../../../server/studio-types.js";
import { apiUrl } from "../../api.js";
import { SUPPORTED_UI_LOCALES, useI18n } from "../../i18n.js";

function focusFieldSafely(el: HTMLElement | null) {
  if (!el) return;
  el.focus();
  if (typeof el.scrollIntoView === "function") {
    const reduced =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    el.scrollIntoView({
      block: "nearest",
      behavior: reduced ? "auto" : "smooth",
    });
  }
}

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

type ProposalListProps = {
  proposals: AuthoringProposal[];
  currentStatus: ReviewStatus;
  currentEngineMode: "declarative" | "script" | "hybrid";
  currentSpec: Record<string, unknown> | null | undefined;
  currentScript: string | undefined;
  disabled: boolean;
  readOnly?: boolean;
  onResolve: (index: number, action: "accept" | "dismiss") => void;
};

const PendingProposalsList = memo(function PendingProposalsList({
  proposals,
  currentStatus,
  currentEngineMode,
  currentSpec,
  currentScript,
  disabled,
  readOnly = false,
  onResolve,
}: ProposalListProps) {
  const { t } = useI18n();
  const currentSpecJson = useMemo(
    () => JSON.stringify(currentSpec ?? null, null, 2),
    [currentSpec],
  );
  const formattedProposals = useMemo(
    () =>
      proposals.map((prop) => ({
        prop,
        proposedSpecJson:
          prop.declarativeSpec !== undefined
            ? JSON.stringify(prop.declarativeSpec, null, 2)
            : null,
      })),
    [proposals],
  );

  return (
    <div className="proposal-box stack" style={{ gap: 8 }}>
      <strong style={{ color: "var(--warn)" }}>
        {t("studio.reviewer.pending_title", { count: proposals.length })}
      </strong>
      {formattedProposals.map(({ prop, proposedSpecJson }, idx) => (
        <div key={idx} className="panel stack" style={{ padding: 10, gap: 6 }}>
          <div className="row-between">
            <span className="pill violet">
              Source: {prop.source} ({prop.createdAt.slice(0, 19)})
            </span>
            <div className="row">
              <button
                type="button"
                className="sm ok"
                aria-disabled={disabled}
                title={readOnly ? t("packs.readonly_hint") : undefined}
                onClick={() => {
                  if (!disabled) onResolve(idx, "accept");
                }}
              >
                {t("studio.reviewer.accept")}
              </button>
              <button
                type="button"
                className="sm danger"
                aria-disabled={disabled}
                title={readOnly ? t("packs.readonly_hint") : undefined}
                onClick={() => {
                  if (!disabled) onResolve(idx, "dismiss");
                }}
              >
                {t("studio.reviewer.dismiss")}
              </button>
            </div>
          </div>
          <div>
            Status:{" "}
            <span className="mono">
              {currentStatus} &rarr; {prop.status ?? "(unchanged)"}
            </span>{" "}
            · Mode:{" "}
            <span className="mono">
              {currentEngineMode} &rarr; {prop.engineMode ?? "(unchanged)"}
            </span>{" "}
            · Digest{" "}
            <span className="mono">
              {prop.sourceDigest?.slice(0, 12) ?? "—"}
            </span>
          </div>
          {prop.unparsedClauses?.map((clause, i) => (
            <div key={i}>Unparsed: {clause}</div>
          ))}
          {prop.notes && <div className="muted">{prop.notes}</div>}
          {proposedSpecJson !== null && (
            <div className="grid-2" style={{ gap: 6 }}>
              <div>
                <div className="muted" style={{ fontSize: 11 }}>
                  Current Spec
                </div>
                <div
                  className="console"
                  role="region"
                  aria-label={`${t("studio.proposals_region")} — Current Spec`}
                  tabIndex={0}
                  style={{ maxHeight: 120 }}
                >
                  {currentSpecJson}
                </div>
              </div>
              <div>
                <div className="muted" style={{ fontSize: 11 }}>
                  Proposed Spec
                </div>
                <div
                  className="console"
                  role="region"
                  aria-label={`${t("studio.proposals_region")} — Proposed Spec`}
                  tabIndex={0}
                  style={{ maxHeight: 120 }}
                >
                  {proposedSpecJson}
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
                  role="region"
                  aria-label={`${t("studio.proposals_region")} — Current Script`}
                  tabIndex={0}
                  style={{ maxHeight: 120 }}
                >
                  {currentScript || "(none)"}
                </div>
              </div>
              <div>
                <div className="muted" style={{ fontSize: 11 }}>
                  Proposed Script
                </div>
                <div
                  className="console"
                  role="region"
                  aria-label={`${t("studio.proposals_region")} — Proposed Script`}
                  tabIndex={0}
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
  );
});

export type UnsavedDiffEntry = {
  fieldKey: string;
  label: string;
  before: string;
  after: string;
};

type Props = {
  packId: string;
  detail: PackDetail | null;
  activeCardView: DraftCardView | null;
  loading: boolean;
  hasAnyCards: boolean;
  trusted: boolean;
  writable?: boolean;
  hasUnsavedChanges?: boolean;
  unsavedDiffs?: UnsavedDiffEntry[];
  canUndoReset?: boolean;
  busy: boolean;
  previewLocale: LocaleCode;
  onPreviewLocaleChange: (locale: LocaleCode) => void;
  validationFocusNonce?: number;
  failedArtKey: string | null;
  onArtError: (artKey: string) => void;
  locNameEn: string;
  locNameJa: string;
  locNameZh: string;
  locTextEn: string;
  locTextJa: string;
  locTextZh: string;
  locNameError: string | null;
  onLocFieldChange: (
    field: "nameEn" | "nameJa" | "nameZh" | "textEn" | "textJa" | "textZh",
    value: string,
  ) => void;
  onSaveLocalization: () => void;
  draftStatus: ReviewStatus;
  engineMode: "declarative" | "script" | "hybrid";
  specJson: string;
  specJsonError: string | null;
  scriptSnippet: string;
  reviewNotes: string;
  lockedFields: string[];
  ackSourceChange: boolean;
  onAckSourceChange: (checked: boolean) => void;
  onDraftStatusChange: (status: ReviewStatus) => void;
  onEngineModeChange: (mode: "declarative" | "script" | "hybrid") => void;
  onSpecJsonChange: (value: string) => void;
  onScriptSnippetChange: (value: string) => void;
  onReviewNotesChange: (value: string) => void;
  onToggleLockField: (field: string) => void;
  onResolveProposal: (index: number, action: "accept" | "dismiss") => void;
  onCompileCard: (cardId: string) => void;
  onLlmDraftCard: (cardId: string) => void;
  onSaveDraft: () => void;
  onSaveShortcut?: () => void;
  onResetToSaved?: () => void;
  onUndoReset?: () => void;
  onRunCardTest: () => void;
  llmPreview: string | null;
  cardTestResult: CardTestResult | null;
};

/**
 * Memoized right-hand Card Reviewer pane handling art preview, localization,
 * memoized pending-proposal diffs, hybrid authoring fields, and card tests.
 */
export const CardReviewerPane = memo(function CardReviewerPane({
  packId,
  detail,
  activeCardView,
  loading,
  hasAnyCards,
  trusted,
  writable = true,
  hasUnsavedChanges = false,
  unsavedDiffs = [],
  canUndoReset = false,
  busy,
  previewLocale,
  onPreviewLocaleChange,
  validationFocusNonce,
  failedArtKey,
  onArtError,
  locNameEn,
  locNameJa,
  locNameZh,
  locTextEn,
  locTextJa,
  locTextZh,
  locNameError,
  onLocFieldChange,
  onSaveLocalization,
  draftStatus,
  engineMode,
  specJson,
  specJsonError,
  scriptSnippet,
  reviewNotes,
  lockedFields,
  ackSourceChange,
  onAckSourceChange,
  onDraftStatusChange,
  onEngineModeChange,
  onSpecJsonChange,
  onScriptSnippetChange,
  onReviewNotesChange,
  onToggleLockField,
  onResolveProposal,
  onCompileCard,
  onLlmDraftCard,
  onSaveDraft,
  onSaveShortcut,
  onResetToSaved,
  onUndoReset,
  onRunCardTest,
  llmPreview,
  cardTestResult,
}: Props) {
  const { t } = useI18n();
  const [showDiff, setShowDiff] = useState(false);
  const locNameEnRef = useRef<HTMLInputElement | null>(null);
  const specJsonRef = useRef<HTMLTextAreaElement | null>(null);
  const localeRadioRefs = useRef<Array<HTMLButtonElement | null>>([]);

  useEffect(() => {
    setShowDiff(false);
  }, [packId, activeCardView?.card.cardId]);

  useEffect(() => {
    if (!hasUnsavedChanges) setShowDiff(false);
  }, [hasUnsavedChanges]);

  useEffect(() => {
    if (locNameError) {
      focusFieldSafely(locNameEnRef.current);
    } else if (specJsonError) {
      focusFieldSafely(specJsonRef.current);
    }
  }, [locNameError, specJsonError, validationFocusNonce]);

  const compileHook = detail?.summary.studioConfig?.hooks?.compile;
  const packMismatch = detail?.summary.packId !== packId;

  if (!activeCardView) {
    return (
      <div className="panel stack">
        <div className="muted" role="status" aria-live="polite">
          {loading && !hasAnyCards
            ? t("studio.reviewer.loading_placeholder")
            : t("studio.reviewer.empty_placeholder")}
        </div>
      </div>
    );
  }

  const artKey = `${packId}:${activeCardView.card.cardId}`;
  const liveNameMap = {
    en: locNameEn.trim() || activeCardView.card.name.en,
    ...(locNameJa.trim() || activeCardView.card.name.ja
      ? { ja: locNameJa.trim() || activeCardView.card.name.ja! }
      : {}),
    ...(locNameZh.trim() || activeCardView.card.name.zh
      ? { zh: locNameZh.trim() || activeCardView.card.name.zh! }
      : {}),
  };
  const liveTextMap =
    locTextEn.trim() ||
    locTextJa.trim() ||
    locTextZh.trim() ||
    activeCardView.card.text
      ? {
          en: locTextEn.trim() || activeCardView.card.text?.en || "",
          ...(locTextJa.trim() || activeCardView.card.text?.ja
            ? { ja: locTextJa.trim() || activeCardView.card.text?.ja! }
            : {}),
          ...(locTextZh.trim() || activeCardView.card.text?.zh
            ? { zh: locTextZh.trim() || activeCardView.card.text?.zh! }
            : {}),
        }
      : undefined;
  const previewName = resolveLocalizedText(liveNameMap, previewLocale);
  const previewText = liveTextMap
    ? resolveLocalizedText(liveTextMap, previewLocale)
    : "";
  const previewNameLang =
    previewLocale === "en" || Boolean(liveNameMap[previewLocale])
      ? previewLocale
      : "en";
  const previewTextLang =
    previewLocale === "en" || Boolean(liveTextMap?.[previewLocale])
      ? previewLocale
      : "en";
  const isFallbackEn =
    previewLocale !== "en" &&
    (!liveNameMap[previewLocale] ||
      (Boolean(liveTextMap?.en) && !liveTextMap?.[previewLocale]));

  const selectPreviewLocaleByIndex = (nextIdx: number) => {
    const target = SUPPORTED_UI_LOCALES[nextIdx];
    if (!target) return;
    onPreviewLocaleChange(target.code);
    localeRadioRefs.current[nextIdx]?.focus();
  };

  const handlePaneKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229 || e.key === "Process") {
      return;
    }
    const keyLower = e.key.toLowerCase();
    if (
      (e.ctrlKey || e.metaKey) &&
      !e.altKey &&
      (keyLower === "s" || e.code === "KeyS")
    ) {
      e.preventDefault();
      if (writable && !busy && !packMismatch) {
        if (onSaveShortcut) onSaveShortcut();
        else onSaveDraft();
      }
      return;
    }
    if (
      e.altKey &&
      e.shiftKey &&
      !e.ctrlKey &&
      !e.metaKey &&
      e.code === "KeyR"
    ) {
      if (
        writable &&
        !busy &&
        !packMismatch &&
        hasUnsavedChanges &&
        onResetToSaved
      ) {
        e.preventDefault();
        onResetToSaved();
      }
    }
  };

  return (
    <div className="panel stack" onKeyDown={handlePaneKeyDown}>
      <div className="row-between">
        <div>
          <h3 className="panel-title">
            <span className="mono">{activeCardView.card.cardId}</span> &mdash;{" "}
            <span lang={previewNameLang}>{previewName}</span>
          </h3>
          <div className="row" style={{ marginTop: 4 }}>
            <span className="pill">{activeCardView.card.setId}</span>
            <span className="pill">{activeCardView.card.cardType}</span>
            {hasUnsavedChanges && (
              <span className="pill warn">
                {t("studio.reviewer.unsaved_badge")}
              </span>
            )}
            <span
              className={`pill ${activeCardView.staleDigest ? "warn" : "ok"}`}
            >
              SHA-256: {activeCardView.currentDigest.slice(0, 12)}
              {activeCardView.staleDigest ? " (STALE)" : ""}
            </span>
            <span className="muted mono">{activeCardView.cardFile}</span>
          </div>
        </div>
        <div className="row" style={{ gap: 6 }}>
          <div
            className="row"
            role="radiogroup"
            aria-label={t("studio.preview_locale_group")}
            style={{ gap: 4 }}
          >
            {SUPPORTED_UI_LOCALES.map((item, idx) => {
              const checked = previewLocale === item.code;
              return (
                <button
                  key={item.code}
                  ref={(el) => {
                    localeRadioRefs.current[idx] = el;
                  }}
                  type="button"
                  role="radio"
                  aria-checked={checked}
                  aria-label={item.label}
                  tabIndex={checked ? 0 : -1}
                  className={`sm ${checked ? "primary" : ""}`}
                  onClick={() => onPreviewLocaleChange(item.code)}
                  onKeyDown={(e) => {
                    if (e.key === "ArrowRight" || e.key === "ArrowDown") {
                      e.preventDefault();
                      selectPreviewLocaleByIndex(
                        (idx + 1) % SUPPORTED_UI_LOCALES.length,
                      );
                    } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
                      e.preventDefault();
                      selectPreviewLocaleByIndex(
                        (idx - 1 + SUPPORTED_UI_LOCALES.length) %
                          SUPPORTED_UI_LOCALES.length,
                      );
                    } else if (e.key === "Home") {
                      e.preventDefault();
                      selectPreviewLocaleByIndex(0);
                    } else if (e.key === "End") {
                      e.preventDefault();
                      selectPreviewLocaleByIndex(
                        SUPPORTED_UI_LOCALES.length - 1,
                      );
                    }
                  }}
                >
                  {item.code.toUpperCase()}
                </button>
              );
            })}
          </div>
          <button
            type="button"
            className="sm"
            aria-disabled={busy || !trusted}
            title={
              !trusted
                ? t("studio.reviewer.tooltip.run_test_untrusted")
                : t("studio.reviewer.tooltip.run_test")
            }
            onClick={() => {
              if (!busy && trusted) onRunCardTest();
            }}
          >
            {t("studio.reviewer.run_test")}
          </button>
        </div>
      </div>

      {(hasUnsavedChanges || canUndoReset) && (
        <div className="stack" style={{ gap: 6 }}>
          <div className="row" style={{ gap: 6 }}>
            {hasUnsavedChanges && (
              <button
                type="button"
                className="sm"
                aria-expanded={showDiff}
                aria-controls="card-unsaved-diff-region"
                onClick={() => setShowDiff((prev) => !prev)}
              >
                {t("studio.reviewer.review_diff_btn")} ({unsavedDiffs.length})
              </button>
            )}
            {onResetToSaved && (
              <button
                type="button"
                className="sm"
                aria-disabled={
                  !hasUnsavedChanges || !writable || busy || packMismatch
                }
                onClick={() => {
                  if (hasUnsavedChanges && writable && !busy && !packMismatch) {
                    onResetToSaved();
                  }
                }}
              >
                {t("studio.reviewer.reset_to_saved_btn")}
              </button>
            )}
            {onUndoReset && (
              <button
                type="button"
                className="sm"
                aria-disabled={
                  !canUndoReset || !writable || busy || packMismatch
                }
                onClick={() => {
                  if (canUndoReset && writable && !busy && !packMismatch) {
                    onUndoReset();
                  }
                }}
              >
                {t("studio.reviewer.undo_reset_btn")}
              </button>
            )}
          </div>
          {showDiff && hasUnsavedChanges && (
            <div
              id="card-unsaved-diff-region"
              role="region"
              aria-label={t("studio.reviewer.diff_region_aria")}
              className="studio-diff-list"
            >
              {unsavedDiffs.length === 0 ? (
                <div className="muted">{t("studio.reviewer.diff_empty")}</div>
              ) : (
                unsavedDiffs.map((entry) => (
                  <div key={entry.fieldKey} className="studio-diff-row">
                    <strong>{entry.label}</strong>
                    <div className="mono" style={{ fontSize: 11.5 }}>
                      <span className="muted">
                        {t("studio.reviewer.diff_saved_label")}:
                      </span>{" "}
                      {entry.before || "—"}
                    </div>
                    <div className="mono" style={{ fontSize: 11.5 }}>
                      <span style={{ color: "var(--warn)" }}>
                        {t("studio.reviewer.diff_unsaved_label")}:
                      </span>{" "}
                      {entry.after || "—"}
                    </div>
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      )}

      <div className="card-preview-layout">
        <div className="card-art-frame">
          {failedArtKey !== artKey ? (
            <img
              key={artKey}
              src={apiUrl(
                `/api/packs/${encodeURIComponent(packId)}/art/${encodeURIComponent(activeCardView.card.cardId)}`,
              )}
              alt={previewName}
              onError={() => onArtError(artKey)}
            />
          ) : (
            <div className="text-card-fallback">
              <div className="text-card-header">
                <div>
                  <div className="text-card-name" lang={previewNameLang}>
                    {previewName}
                  </div>
                  <div className="muted mono" style={{ fontSize: 10.5 }}>
                    {activeCardView.card.cardId} &middot;{" "}
                    {activeCardView.card.cardType}
                  </div>
                </div>
                <div className="row" style={{ gap: 4 }}>
                  {isFallbackEn && (
                    <span className="pill info">{t("studio.fallback_en")}</span>
                  )}
                  <span className="pill info">
                    C{activeCardView.card.cost ?? "-"}
                  </span>
                </div>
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
              <div className="text-card-body" lang={previewTextLang}>
                {previewText || t("studio.no_rules_text")}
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
              {t("studio.reviewer.loc_title")}
            </strong>
            <button
              type="button"
              className="sm"
              aria-disabled={!writable || busy || packMismatch}
              title={!writable ? t("packs.readonly_hint") : undefined}
              onClick={() => {
                if (writable && !busy && !packMismatch) onSaveLocalization();
              }}
            >
              {t("studio.reviewer.save_text")}
            </button>
          </div>
          <div className="grid-3" style={{ gap: 6 }}>
            <div className="field">
              <label htmlFor="card-loc-name-en">
                {t("studio.reviewer.name_en")}
              </label>
              <input
                ref={locNameEnRef}
                id="card-loc-name-en"
                type="text"
                aria-invalid={Boolean(locNameError) || undefined}
                aria-describedby={
                  locNameError ? "card-loc-name-en-error" : undefined
                }
                value={locNameEn}
                readOnly={!writable || busy}
                onChange={(e) => onLocFieldChange("nameEn", e.target.value)}
              />
              {locNameError && (
                <div id="card-loc-name-en-error" className="field-error">
                  {locNameError}
                </div>
              )}
            </div>
            <div className="field">
              <label htmlFor="card-loc-name-ja">
                {t("studio.reviewer.name_ja")}
              </label>
              <input
                id="card-loc-name-ja"
                type="text"
                value={locNameJa}
                readOnly={!writable || busy}
                onChange={(e) => onLocFieldChange("nameJa", e.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor="card-loc-name-zh">
                {t("studio.reviewer.name_zh")}
              </label>
              <input
                id="card-loc-name-zh"
                type="text"
                value={locNameZh}
                readOnly={!writable || busy}
                onChange={(e) => onLocFieldChange("nameZh", e.target.value)}
              />
            </div>
          </div>
          <div className="field">
            <label htmlFor="card-loc-text-en">
              {t("studio.reviewer.text_en")}
            </label>
            <textarea
              id="card-loc-text-en"
              rows={2}
              value={locTextEn}
              readOnly={!writable || busy}
              onChange={(e) => onLocFieldChange("textEn", e.target.value)}
            />
          </div>
          <div className="grid-2" style={{ gap: 6 }}>
            <div className="field">
              <label htmlFor="card-loc-text-ja">
                {t("studio.reviewer.text_ja")}
              </label>
              <textarea
                id="card-loc-text-ja"
                rows={2}
                value={locTextJa}
                readOnly={!writable || busy}
                onChange={(e) => onLocFieldChange("textJa", e.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor="card-loc-text-zh">
                {t("studio.reviewer.text_zh")}
              </label>
              <textarea
                id="card-loc-text-zh"
                rows={2}
                value={locTextZh}
                readOnly={!writable || busy}
                onChange={(e) => onLocFieldChange("textZh", e.target.value)}
              />
            </div>
          </div>
        </div>
      </div>

      {/* Pending Proposals Diff Viewer */}
      {activeCardView.draft?.pendingProposals &&
        activeCardView.draft.pendingProposals.length > 0 && (
          <PendingProposalsList
            proposals={activeCardView.draft.pendingProposals}
            currentStatus={activeCardView.draft.status}
            currentEngineMode={activeCardView.draft.engineMode}
            currentSpec={activeCardView.draft.declarativeSpec}
            currentScript={activeCardView.draft.scriptSnippet}
            disabled={!writable || busy || packMismatch}
            readOnly={!writable}
            onResolve={onResolveProposal}
          />
        )}

      {/* Hybrid Rules Editor + manualOverrides Lock Toggles */}
      <div className="stack" style={{ gap: 8 }}>
        <div className="row-between">
          <div className="row" style={{ gap: 10 }}>
            <strong style={{ fontSize: 13 }}>
              {t("studio.reviewer.hybrid_title")}
            </strong>
            {activeCardView.staleDigest && (
              <label className="row" style={{ gap: 4, fontSize: 12 }}>
                <input
                  type="checkbox"
                  disabled={!writable || busy}
                  checked={ackSourceChange}
                  onChange={(e) => onAckSourceChange(e.target.checked)}
                />
                {t("studio.reviewer.ack_source")}
              </label>
            )}
          </div>
          <div className="row">
            <button
              type="button"
              className="sm"
              aria-disabled={
                !writable || busy || (Boolean(compileHook) && !trusted)
              }
              title={
                !writable
                  ? t("packs.readonly_hint")
                  : compileHook && !trusted
                    ? t("studio.catalog.tooltip.trust_compile")
                    : compileHook
                      ? t("studio.catalog.tooltip.uses_compile_hook", {
                          command: compileHook.command,
                        })
                      : t("studio.catalog.tooltip.uses_builtin_compiler")
              }
              onClick={() => {
                if (writable && !busy && (!compileHook || trusted)) {
                  onCompileCard(activeCardView.card.cardId);
                }
              }}
            >
              {t("studio.reviewer.compile_card")}
            </button>
            <button
              type="button"
              className="sm"
              aria-disabled={!writable || busy}
              title={!writable ? t("packs.readonly_hint") : undefined}
              onClick={() => {
                if (writable && !busy) {
                  onLlmDraftCard(activeCardView.card.cardId);
                }
              }}
            >
              {t("studio.reviewer.llm_draft_card")}
            </button>
            <button
              type="button"
              className="sm primary"
              aria-disabled={!writable || busy || packMismatch}
              title={!writable ? t("packs.readonly_hint") : undefined}
              onClick={() => {
                if (writable && !busy && !packMismatch) onSaveDraft();
              }}
            >
              {t("studio.reviewer.save_draft")}
            </button>
          </div>
        </div>

        <div className="grid-2">
          <div className="field">
            <label htmlFor="card-draft-status">
              {t("studio.reviewer.review_status")}
            </label>
            <select
              id="card-draft-status"
              value={draftStatus}
              disabled={!writable || busy}
              onChange={(e) =>
                onDraftStatusChange(e.target.value as ReviewStatus)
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
            <label htmlFor="card-engine-mode">
              {t("studio.reviewer.engine_mode")}
            </label>
            <select
              id="card-engine-mode"
              value={engineMode}
              disabled={!writable || busy}
              onChange={(e) =>
                onEngineModeChange(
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

        <div
          className="row"
          style={{ gap: 10 }}
          role="group"
          aria-label={t("studio.locks_group")}
        >
          <span className="muted" style={{ fontSize: 12 }}>
            {t("studio.locks_group")}:
          </span>
          {LOCKABLE_FIELDS.map((field) => {
            const labelKey = `studio.lock.${field}` as Parameters<typeof t>[0];
            return (
              <label
                key={field}
                className="row"
                style={{ gap: 4, fontSize: 12 }}
              >
                <input
                  type="checkbox"
                  checked={lockedFields.includes(field)}
                  disabled={!writable || busy}
                  onChange={() => onToggleLockField(field)}
                />
                <span>{t(labelKey)}</span>
              </label>
            );
          })}
        </div>

        <div className="field">
          <label htmlFor="card-declarative-spec">
            {t("studio.reviewer.spec_json")}
          </label>
          <textarea
            ref={specJsonRef}
            id="card-declarative-spec"
            aria-invalid={Boolean(specJsonError) || undefined}
            aria-describedby={
              specJsonError ? "card-declarative-spec-error" : undefined
            }
            className="code"
            rows={8}
            value={specJson}
            readOnly={!writable || busy}
            onChange={(e) => onSpecJsonChange(e.target.value)}
          />
          {specJsonError && (
            <div id="card-declarative-spec-error" className="field-error">
              {specJsonError}
            </div>
          )}
        </div>

        <div className="field">
          <label htmlFor="card-script-snippet">
            {t("studio.reviewer.script_hatch")}
          </label>
          <textarea
            id="card-script-snippet"
            className="code"
            rows={5}
            placeholder={t("studio.reviewer.script_placeholder")}
            value={scriptSnippet}
            readOnly={!writable || busy}
            onChange={(e) => onScriptSnippetChange(e.target.value)}
          />
        </div>

        <div className="field">
          <label htmlFor="card-review-notes">
            {t("studio.reviewer.review_notes")}
          </label>
          <input
            id="card-review-notes"
            type="text"
            value={reviewNotes}
            readOnly={!writable || busy}
            onChange={(e) => onReviewNotesChange(e.target.value)}
            placeholder={t("studio.reviewer.review_notes_placeholder")}
          />
        </div>
      </div>

      {llmPreview && (
        <div className="stack" style={{ gap: 4 }}>
          <strong style={{ fontSize: 12.5 }}>
            {t("studio.reviewer.llm_preview_title")}
          </strong>
          <div
            className="console"
            tabIndex={0}
            role="region"
            aria-label={t("studio.reviewer.llm_preview_title")}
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
    </div>
  );
});
