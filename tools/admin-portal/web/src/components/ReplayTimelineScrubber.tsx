import { useEffect, useId, useMemo, useState, type KeyboardEvent } from "react";
import {
  expandReplayTimelineChunk,
  type ReplayFrame,
  type ReplayFrameDelta,
  type ReplayTimelineChunk,
  type ReplayZoneKey,
} from "@tcg/platform-kernel/replay";
import { useI18n } from "../i18n.js";
import { JsonPreviewPanel } from "./JsonPreviewPanel.js";

export type ReplayTimelineScrubberProps = {
  chunk: ReplayTimelineChunk | null;
  loading?: boolean;
  onImportChunk?: (chunk: ReplayTimelineChunk) => void;
};

function formatZoneBadge(z: ReplayZoneKey): string {
  const seatOrTeam =
    z.ownerSeat !== undefined
      ? ` #${z.ownerSeat}`
      : z.teamId
        ? ` · ${z.teamId}`
        : "";
  return `${z.zoneId} (${z.ownerScope}${seatOrTeam})`;
}

export function isReplayTimelineChunkCandidate(
  value: unknown,
): value is ReplayTimelineChunk {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const obj = value as Record<string, unknown>;
  return (
    Array.isArray(obj.frames) &&
    typeof obj.totalFrames === "number" &&
    typeof obj.startStep === "number" &&
    typeof obj.nextStartStep === "number" &&
    typeof obj.truncated === "boolean"
  );
}

export function ReplayTimelineScrubber({
  chunk,
  loading = false,
  onImportChunk,
}: ReplayTimelineScrubberProps) {
  const { t } = useI18n();
  const importId = useId();
  const fileInputId = useId();
  const [stepIndex, setStepIndex] = useState(0);
  const [rawDeltaMode, setRawDeltaMode] = useState(false);
  const [offlineText, setOfflineText] = useState("");
  const [importError, setImportError] = useState<string | null>(null);

  const expansion = useMemo<{
    frames: ReplayFrame[];
    error: boolean;
  }>(() => {
    if (!chunk) return { frames: [], error: false };
    try {
      return { frames: expandReplayTimelineChunk(chunk), error: false };
    } catch {
      return { frames: [], error: true };
    }
  }, [chunk]);

  const expandedFrames = expansion.frames;
  const maxStepIdx = Math.max(0, expandedFrames.length - 1);
  const clampedStepIdx = Math.min(Math.max(0, stepIndex), maxStepIdx);

  useEffect(() => {
    setStepIndex(0);
    setRawDeltaMode(false);
  }, [chunk]);

  const activeDelta: ReplayFrameDelta | null = useMemo(() => {
    if (!chunk?.deltaFrames || chunk.deltaFrames.length === 0) return null;
    const anchorCount = chunk.frames.length;
    if (clampedStepIdx < anchorCount) return null;
    return chunk.deltaFrames[clampedStepIdx - anchorCount] ?? null;
  }, [chunk, clampedStepIdx]);

  const canShowRawDelta = activeDelta !== null;

  useEffect(() => {
    if (!canShowRawDelta && rawDeltaMode) {
      setRawDeltaMode(false);
    }
  }, [canShowRawDelta, rawDeltaMode]);

  const previewData =
    rawDeltaMode && activeDelta
      ? activeDelta
      : (expandedFrames[clampedStepIdx] ?? null);

  const handleContainerKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    const target = e.target as HTMLElement | null;
    if (
      target &&
      (target.tagName === "TEXTAREA" || target.tagName === "INPUT")
    ) {
      if (
        target.tagName !== "INPUT" ||
        (target as HTMLInputElement).type !== "range"
      ) {
        return;
      }
    }
    const native = e.nativeEvent as globalThis.KeyboardEvent;
    if (native.isComposing || e.keyCode === 229 || e.key === "Process") {
      return;
    }
    if (e.key === "ArrowLeft" && clampedStepIdx > 0) {
      e.preventDefault();
      setStepIndex(clampedStepIdx - 1);
    } else if (e.key === "ArrowRight" && clampedStepIdx < maxStepIdx) {
      e.preventDefault();
      setStepIndex(clampedStepIdx + 1);
    }
  };

  const applyImportedText = (raw: string) => {
    setImportError(null);
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      setImportError(t("nakama.replays.import_chunk_invalid"));
      return;
    }
    if (!isReplayTimelineChunkCandidate(parsed)) {
      setImportError(t("nakama.replays.import_chunk_invalid"));
      return;
    }
    try {
      expandReplayTimelineChunk(parsed);
    } catch {
      setImportError(t("nakama.replays.import_chunk_invalid"));
      return;
    }
    onImportChunk?.(parsed);
  };

  return (
    <section
      className="panel stack"
      style={{ marginTop: 10 }}
      aria-label={t("nakama.replays.scrubber_title")}
      onKeyDown={handleContainerKeyDown}
    >
      <div className="panel-header" style={{ marginBottom: 0 }}>
        <h4 className="panel-title" style={{ margin: 0, fontSize: 13 }}>
          {t("nakama.replays.scrubber_title")}
        </h4>
        <div className="row" style={{ gap: 6 }}>
          {expandedFrames.length > 0 && (
            <span className="pill mono" role="status" aria-live="polite">
              {t("nakama.replays.scrubber_step_status", {
                step: clampedStepIdx + 1,
                total: expandedFrames.length,
              })}
            </span>
          )}
          {chunk?.truncated && (
            <span className="pill warn">
              {t("nakama.replays.truncated_notice", {
                next: chunk.nextStartStep,
              })}
            </span>
          )}
        </div>
      </div>

      {loading && (
        <div className="muted" role="status" aria-live="polite">
          {t("nakama.replays.loading_frames")}
        </div>
      )}

      {!loading && chunk && expansion.error && (
        <div className="banner error" role="alert">
          {t("nakama.replays.import_chunk_invalid")}
        </div>
      )}

      {!loading &&
        (!chunk || (!expansion.error && expandedFrames.length === 0)) && (
          <div className="muted" style={{ fontSize: 12 }}>
            {t("nakama.replays.no_frames")}
          </div>
        )}

      {!loading && expandedFrames.length > 0 && (
        <div className="stack" style={{ gap: 8 }}>
          <div className="row" style={{ gap: 8 }}>
            <button
              type="button"
              className="sm"
              aria-disabled={clampedStepIdx <= 0}
              onClick={() => {
                if (clampedStepIdx > 0) setStepIndex(clampedStepIdx - 1);
              }}
            >
              {t("nakama.replays.prev_step")}
            </button>
            <input
              type="range"
              className="replay-scrubber-range"
              min={0}
              max={maxStepIdx}
              step={1}
              value={clampedStepIdx}
              aria-label={t("nakama.replays.scrubber_step_aria", {
                step: clampedStepIdx + 1,
                total: expandedFrames.length,
              })}
              onChange={(e) => setStepIndex(Number(e.target.value))}
            />
            <button
              type="button"
              className="sm"
              aria-disabled={clampedStepIdx >= maxStepIdx}
              onClick={() => {
                if (clampedStepIdx < maxStepIdx) {
                  setStepIndex(clampedStepIdx + 1);
                }
              }}
            >
              {t("nakama.replays.next_step")}
            </button>
            <button
              type="button"
              className="sm"
              aria-pressed={rawDeltaMode && canShowRawDelta}
              aria-disabled={!canShowRawDelta}
              onClick={() => {
                if (canShowRawDelta) setRawDeltaMode((prev) => !prev);
              }}
            >
              {t("nakama.replays.raw_delta_toggle")}
            </button>
          </div>

          {activeDelta ? (
            <div className="studio-diff-list">
              <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
                <span className="pill info">
                  {t("nakama.replays.changed_zones", {
                    count: activeDelta.changedZones.length,
                  })}
                </span>
                {activeDelta.changedZones.map((z, idx) => (
                  <span
                    key={`chg-${idx}-${z.zoneId}-${z.ownerScope}-${z.ownerSeat ?? ""}-${z.teamId ?? ""}`}
                    className="pill info mono"
                  >
                    {formatZoneBadge(z)}
                  </span>
                ))}
                {(activeDelta.removedZones?.length ?? 0) > 0 && (
                  <>
                    <span className="pill error">
                      {t("nakama.replays.removed_zones", {
                        count: activeDelta.removedZones!.length,
                      })}
                    </span>
                    {activeDelta.removedZones!.map((z, idx) => (
                      <span
                        key={`rem-${idx}-${z.zoneId}-${z.ownerScope}-${z.ownerSeat ?? ""}-${z.teamId ?? ""}`}
                        className="pill error mono"
                      >
                        {formatZoneBadge(z)}
                      </span>
                    ))}
                  </>
                )}
              </div>
              <div className="muted" style={{ fontSize: 11.5 }}>
                {t("nakama.replays.seats_teams_changed", {
                  seats: activeDelta.seatsChanged?.length ?? 0,
                  teams: activeDelta.teamsChanged?.length ?? 0,
                })}
              </div>
            </div>
          ) : (
            <div className="muted" style={{ fontSize: 12 }}>
              {t("nakama.replays.non_delta_hint")}
            </div>
          )}

          <JsonPreviewPanel
            data={previewData}
            label={t("nakama.replays.frame_preview_label", {
              step: clampedStepIdx + 1,
            })}
          />
        </div>
      )}

      {onImportChunk && (
        <div className="stack" style={{ gap: 6, marginTop: 4 }}>
          <label htmlFor={importId} className="muted" style={{ fontSize: 12 }}>
            {t("nakama.replays.import_chunk_json")}
          </label>
          <textarea
            id={importId}
            className="code"
            rows={3}
            value={offlineText}
            placeholder={t("nakama.replays.import_chunk_placeholder")}
            onChange={(e) => setOfflineText(e.target.value)}
          />
          {importError && (
            <div className="field-error" role="alert">
              {importError}
            </div>
          )}
          <div className="row" style={{ gap: 8 }}>
            <button
              type="button"
              className="sm primary"
              aria-disabled={!offlineText.trim()}
              onClick={() => {
                if (offlineText.trim()) applyImportedText(offlineText);
              }}
            >
              {t("nakama.replays.import_chunk_json")}
            </button>
            <label
              htmlFor={fileInputId}
              className="button sm"
              style={{ cursor: "pointer" }}
            >
              {t("nakama.replays.import_chunk_file")}
              <input
                id={fileInputId}
                type="file"
                accept="application/json,.json"
                className="sr-only"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (!file) return;
                  void file.text().then((txt) => {
                    setOfflineText(txt);
                    applyImportedText(txt);
                  });
                }}
              />
            </label>
          </div>
        </div>
      )}
    </section>
  );
}
