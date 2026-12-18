import { memo, useMemo } from "react";
import type {
  AuthoringProposal,
  CardTestResult,
  DraftCardView,
  PackDetail,
  ReviewStatus,
} from "../../../../server/studio-types.js";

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
  onResolve: (index: number, action: "accept" | "dismiss") => void;
};

const PendingProposalsList = memo(function PendingProposalsList({
  proposals,
  currentStatus,
  currentEngineMode,
  currentSpec,
  currentScript,
  disabled,
  onResolve,
}: ProposalListProps) {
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
        Pending Proposals ({proposals.length}) &mdash; Protected by
        manualOverrides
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
                disabled={disabled}
                onClick={() => onResolve(idx, "accept")}
              >
                Accept Proposal
              </button>
              <button
                type="button"
                className="sm danger"
                disabled={disabled}
                onClick={() => onResolve(idx, "dismiss")}
              >
                Dismiss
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

type Props = {
  packId: string;
  detail: PackDetail | null;
  activeCardView: DraftCardView | null;
  loading: boolean;
  hasAnyCards: boolean;
  trusted: boolean;
  busy: boolean;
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
  busy,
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
  onRunCardTest,
  llmPreview,
  cardTestResult,
}: Props) {
  const compileHook = detail?.summary.studioConfig?.hooks?.compile;
  const packMismatch = detail?.summary.packId !== packId;

  if (!activeCardView) {
    return (
      <div className="panel stack">
        <div className="muted" role="status" aria-live="polite">
          {loading && !hasAnyCards
            ? "Loading card reviewer..."
            : "Select a card from the list to inspect artwork, localization, and hybrid rules."}
        </div>
      </div>
    );
  }

  const artKey = `${packId}:${activeCardView.card.cardId}`;

  return (
    <div className="panel stack">
      <div className="row-between">
        <div>
          <h3 className="panel-title">
            <span className="mono">{activeCardView.card.cardId}</span> &mdash;{" "}
            {activeCardView.card.name.en}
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
          type="button"
          className="sm"
          disabled={busy || !trusted}
          title={
            !trusted
              ? "Trust pack scripts to run card tests"
              : "Run targeted tests for this card"
          }
          onClick={onRunCardTest}
        >
          Run Card Test
        </button>
      </div>

      <div className="card-preview-layout">
        <div className="card-art-frame">
          {failedArtKey !== artKey ? (
            <img
              key={artKey}
              src={`/api/packs/${encodeURIComponent(packId)}/art/${encodeURIComponent(activeCardView.card.cardId)}`}
              alt={activeCardView.card.name.en}
              onError={() => onArtError(artKey)}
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
              type="button"
              className="sm"
              disabled={busy || packMismatch}
              onClick={onSaveLocalization}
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
                aria-invalid={Boolean(locNameError) || undefined}
                aria-describedby={
                  locNameError ? "card-loc-name-en-error" : undefined
                }
                value={locNameEn}
                disabled={busy}
                onChange={(e) => onLocFieldChange("nameEn", e.target.value)}
              />
              {locNameError && (
                <div id="card-loc-name-en-error" className="field-error">
                  {locNameError}
                </div>
              )}
            </div>
            <div className="field">
              <label htmlFor="card-loc-name-ja">Name (JA)</label>
              <input
                id="card-loc-name-ja"
                type="text"
                value={locNameJa}
                disabled={busy}
                onChange={(e) => onLocFieldChange("nameJa", e.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor="card-loc-name-zh">Name (ZH)</label>
              <input
                id="card-loc-name-zh"
                type="text"
                value={locNameZh}
                disabled={busy}
                onChange={(e) => onLocFieldChange("nameZh", e.target.value)}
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
              onChange={(e) => onLocFieldChange("textEn", e.target.value)}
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
                onChange={(e) => onLocFieldChange("textJa", e.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor="card-loc-text-zh">Text (ZH)</label>
              <textarea
                id="card-loc-text-zh"
                rows={2}
                value={locTextZh}
                disabled={busy}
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
            disabled={busy || packMismatch}
            onResolve={onResolveProposal}
          />
        )}

      {/* Hybrid Rules Editor + manualOverrides Lock Toggles */}
      <div className="stack" style={{ gap: 8 }}>
        <div className="row-between">
          <div className="row" style={{ gap: 10 }}>
            <strong style={{ fontSize: 13 }}>Hybrid Rules Authoring</strong>
            {activeCardView.staleDigest && (
              <label className="row" style={{ gap: 4, fontSize: 12 }}>
                <input
                  type="checkbox"
                  disabled={busy}
                  checked={ackSourceChange}
                  onChange={(e) => onAckSourceChange(e.target.checked)}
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
              onClick={() => onCompileCard(activeCardView.card.cardId)}
            >
              Compile Card
            </button>
            <button
              type="button"
              className="sm"
              disabled={busy}
              onClick={() => onLlmDraftCard(activeCardView.card.cardId)}
            >
              LLM Draft Card
            </button>
            <button
              type="button"
              className="sm primary"
              disabled={busy || packMismatch}
              onClick={onSaveDraft}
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
            <label htmlFor="card-engine-mode">Engine Mode</label>
            <select
              id="card-engine-mode"
              value={engineMode}
              disabled={busy}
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
          aria-label="Manual override field locks"
        >
          <span className="muted" style={{ fontSize: 12 }}>
            manualOverrides Locks:
          </span>
          {LOCKABLE_FIELDS.map((field) => (
            <label key={field} className="row" style={{ gap: 4, fontSize: 12 }}>
              <input
                type="checkbox"
                checked={lockedFields.includes(field)}
                disabled={busy}
                onChange={() => onToggleLockField(field)}
              />
              <span className="mono">{field}</span>
            </label>
          ))}
        </div>

        <div className="field">
          <label htmlFor="card-declarative-spec">Declarative Spec (JSON)</label>
          <textarea
            id="card-declarative-spec"
            aria-invalid={Boolean(specJsonError) || undefined}
            aria-describedby={
              specJsonError ? "card-declarative-spec-error" : undefined
            }
            className="code"
            rows={8}
            value={specJson}
            disabled={busy}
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
            TypeScript Script Escape Hatch
          </label>
          <textarea
            id="card-script-snippet"
            className="code"
            rows={5}
            placeholder="// Optional custom TypeScript handler snippet when declarativeSpec is insufficient"
            value={scriptSnippet}
            disabled={busy}
            onChange={(e) => onScriptSnippetChange(e.target.value)}
          />
        </div>

        <div className="field">
          <label htmlFor="card-review-notes">Review Notes</label>
          <input
            id="card-review-notes"
            type="text"
            value={reviewNotes}
            disabled={busy}
            onChange={(e) => onReviewNotesChange(e.target.value)}
            placeholder="Edge-case timing notes, QA status, etc."
          />
        </div>
      </div>

      {llmPreview && (
        <div className="stack" style={{ gap: 4 }}>
          <strong style={{ fontSize: 12.5 }}>LLM Dry-Run Preview</strong>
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
    </div>
  );
});
