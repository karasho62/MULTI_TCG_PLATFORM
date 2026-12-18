import { useEffect, useMemo, useRef, useState } from "react";
import type { NakamaStatusReport } from "../../../server/studio-types.js";
import { isAbortError, isSafeHttpUrl, studioApi } from "../api.js";
import { useI18n } from "../i18n.js";
import { ErrorBanner, type BannerState } from "./ErrorBanner.js";
import { JsonPreviewPanel } from "./JsonPreviewPanel.js";

type Props = {
  onStatusUpdated: (status: NakamaStatusReport) => void;
  onOpenSettings?: () => void;
};

function isInternalContainerUrl(raw: string): boolean {
  try {
    const hostname = new URL(raw).hostname.toLowerCase();
    if (!hostname || hostname === "localhost" || hostname.includes(".")) {
      return false;
    }
    const browserHost =
      typeof window !== "undefined"
        ? window.location.hostname.toLowerCase()
        : "";
    return browserHost !== hostname;
  } catch {
    return false;
  }
}

export function NakamaOpsTab({ onStatusUpdated, onOpenSettings }: Props) {
  const { t } = useI18n();
  const [status, setStatus] = useState<NakamaStatusReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const [errorBanner, setErrorBanner] = useState<BannerState | null>(null);
  const [errorRetry, setErrorRetry] = useState<(() => void) | null>(null);
  const [statusAnnouncement, setStatusAnnouncement] = useState("");
  const [focusedReplayId, setFocusedReplayId] = useState<string | null>(null);
  const replayRowRefs = useRef<Array<HTMLTableRowElement | null>>([]);

  const [packId, setPackId] = useState("");
  const [formatId, setFormatId] = useState("");
  const [presetId, setPresetId] = useState("");
  const [roomMode, setRoomMode] = useState<"hotseat" | "bot" | "multiplayer">(
    "hotseat",
  );
  const [createdRoom, setCreatedRoom] = useState<Record<
    string,
    unknown
  > | null>(null);
  const [copiedText, setCopiedText] = useState<string | null>(null);

  const [lookupRoomCode, setLookupRoomCode] = useState("");
  const [roomResult, setRoomResult] = useState<Record<string, unknown> | null>(
    null,
  );

  const [lookupSeriesCode, setLookupSeriesCode] = useState("");
  const [seriesResult, setSeriesResult] = useState<Record<
    string,
    unknown
  > | null>(null);

  const [replays, setReplays] = useState<Array<Record<string, unknown>>>([]);
  const [selectedReplay, setSelectedReplay] = useState<Record<
    string,
    unknown
  > | null>(null);
  const [inspectedPackId, setInspectedPackId] = useState<string>("");
  const [inspectedPack, setInspectedPack] = useState<Record<
    string,
    unknown
  > | null>(null);

  const copyTimerRef = useRef<number | null>(null);
  const loadRef = useRef<AbortController | null>(null);
  const replaysAbortRef = useRef<AbortController | null>(null);
  const actionAbortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);
  const onStatusUpdatedRef = useRef(onStatusUpdated);
  onStatusUpdatedRef.current = onStatusUpdated;
  const reloadReplays = async (
    fromAction = false,
    parentSignal?: AbortSignal,
  ) => {
    let localController: AbortController | null = null;
    if (!parentSignal) {
      replaysAbortRef.current?.abort();
      localController = new AbortController();
      replaysAbortRef.current = localController;
    }
    const signal = parentSignal ?? localController!.signal;
    if (fromAction) {
      setErrorBanner(null);
      setErrorRetry(null);
      setActionBusy(true);
    }
    try {
      const result = await studioApi.listNakamaReplays(signal);
      if (mountedRef.current && !signal.aborted) {
        setReplays(result.replays);
        if (fromAction) {
          setStatusAnnouncement(
            t("nakama.announced.replays_reloaded", {
              count: result.replays.length,
            }),
          );
        }
      }
    } catch (err) {
      if (mountedRef.current && !signal.aborted && !isAbortError(err)) {
        setErrorRetry(() => () => void reloadReplays(fromAction));
        setErrorBanner({
          kind: "error",
          text: err instanceof Error ? err.message : String(err),
          error: err,
        });
      }
    } finally {
      if (fromAction && mountedRef.current && !signal.aborted)
        setActionBusy(false);
    }
  };
  const refreshStatus = async () => {
    loadRef.current?.abort();
    replaysAbortRef.current?.abort();
    const controller = new AbortController();
    loadRef.current = controller;
    const { signal } = controller;
    setLoading(true);
    setErrorBanner(null);
    setErrorRetry(null);
    try {
      const s = await studioApi.getNakamaStatus(signal);
      if (!mountedRef.current || signal.aborted) return;
      setStatus(s);
      onStatusUpdatedRef.current(s);
      setStatusAnnouncement(
        t("nakama.announced.refreshed", { count: s.packCount }),
      );
      if (s.online && s.packs.length > 0) {
        const chosen = s.packs.find((p) => p.packId === packId) ?? s.packs[0]!;
        setPackId(chosen.packId);
        const fmt = chosen.formats?.[0]?.formatId ?? "";
        setFormatId((prev) =>
          chosen.formats?.some((f) => f.formatId === prev) ? prev : fmt,
        );
        const pre = chosen.presets?.[0]?.id ?? "";
        setPresetId((prev) =>
          chosen.presets?.some((p) => p.id === prev) ? prev : pre,
        );
        await reloadReplays(false, signal);
      } else if (s.online && s.packs.length === 0) {
        setPackId("");
        setFormatId("");
        setPresetId("");
      } else if (!s.online) {
        setReplays([]);
      }
    } catch (err) {
      if (mountedRef.current && !signal.aborted && !isAbortError(err)) {
        setErrorRetry(() => () => void refreshStatus());
        setErrorBanner({
          kind: "error",
          text: err instanceof Error ? err.message : String(err),
          error: err,
        });
      }
    } finally {
      if (mountedRef.current && !signal.aborted) setLoading(false);
    }
  };
  useEffect(() => {
    mountedRef.current = true;
    void refreshStatus();
    return () => {
      mountedRef.current = false;
      loadRef.current?.abort();
      replaysAbortRef.current?.abort();
      actionAbortRef.current?.abort();
      if (copyTimerRef.current !== null)
        window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  const selectedPack = useMemo(
    () => status?.packs.find((p) => p.packId === packId) ?? null,
    [status?.packs, packId],
  );

  const handlePackChange = (nextPackId: string) => {
    setPackId(nextPackId);
    const p = status?.packs.find((item) => item.packId === nextPackId);
    setFormatId(p?.formats?.[0]?.formatId ?? "");
    setPresetId(p?.presets?.[0]?.id ?? "");
  };

  const runAction = async (fn: (signal: AbortSignal) => Promise<void>) => {
    actionAbortRef.current?.abort();
    const controller = new AbortController();
    actionAbortRef.current = controller;
    const { signal } = controller;
    setErrorBanner(null);
    setErrorRetry(null);
    setActionBusy(true);
    try {
      await fn(signal);
    } catch (err) {
      if (mountedRef.current && !signal.aborted && !isAbortError(err)) {
        setErrorRetry(() => () => void runAction(fn));
        setErrorBanner({
          kind: "error",
          text: err instanceof Error ? err.message : String(err),
          error: err,
        });
      }
    } finally {
      if (mountedRef.current && !signal.aborted) setActionBusy(false);
    }
  };

  const handleCreateRoom = () =>
    runAction(async (signal) => {
      const room = await studioApi.createNakamaRoom({
        packId,
        formatId,
        roomMode,
        ...(presetId ? { presetId } : {}),
      });
      if (!mountedRef.current || signal.aborted) return;
      setCreatedRoom(room);
      if (typeof room.roomCode === "string") {
        setLookupRoomCode(room.roomCode);
      }
    });

  const handleLookupRoom = () => {
    if (!lookupRoomCode.trim()) return;
    const code = lookupRoomCode.trim();
    return runAction(async (signal) => {
      const res = await studioApi.getNakamaRoom(code, signal);
      if (mountedRef.current && !signal.aborted) {
        setRoomResult(res);
        setStatusAnnouncement(t("nakama.announced.loaded_room", { code }));
      }
    });
  };

  const handleLookupSeries = () => {
    if (!lookupSeriesCode.trim()) return;
    const code = lookupSeriesCode.trim();
    return runAction(async (signal) => {
      const res = await studioApi.getNakamaSeries(code, signal);
      if (mountedRef.current && !signal.aborted) {
        setSeriesResult(res);
        setStatusAnnouncement(t("nakama.announced.loaded_series", { code }));
      }
    });
  };

  const handleInspectPack = (targetPackId: string) => {
    if (!targetPackId) return;
    return runAction(async (signal) => {
      const data = await studioApi.getNakamaPack(targetPackId, signal);
      if (mountedRef.current && !signal.aborted) {
        setInspectedPackId(targetPackId);
        setInspectedPack(data);
        setStatusAnnouncement(
          t("nakama.announced.loaded_pack", { packId: targetPackId }),
        );
      }
    });
  };

  const handleInspectReplay = (replayId: string) => {
    if (!replayId) return;
    return runAction(async (signal) => {
      const data = await studioApi.getNakamaReplay(replayId, signal);
      if (mountedRef.current && !signal.aborted) {
        setSelectedReplay(data);
        setStatusAnnouncement(
          t("nakama.announced.loaded_replay", { replayId }),
        );
      }
    });
  };

  const copyValue = async (val: string) => {
    try {
      await navigator.clipboard.writeText(val);
      if (!mountedRef.current) return;
      setCopiedText(val);
      setStatusAnnouncement(t("nakama.announced.copied"));
      if (copyTimerRef.current !== null)
        window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => {
        if (mountedRef.current) setCopiedText(null);
      }, 1500);
    } catch {
      if (mountedRef.current) {
        setErrorRetry(null);
        setErrorBanner({
          kind: "error",
          text: t("nakama.clipboard_unavailable"),
        });
      }
    }
  };

  const selectedReplayId =
    typeof selectedReplay?.replayId === "string"
      ? selectedReplay.replayId
      : null;
  const effectiveFocusedReplayId =
    focusedReplayId &&
    replays.some((rep) => String(rep.replayId ?? "") === focusedReplayId)
      ? focusedReplayId
      : (selectedReplayId ??
        (replays[0] ? String(replays[0].replayId ?? "") : null));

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
      {errorBanner && (
        <ErrorBanner
          banner={errorBanner}
          onDismiss={() => {
            setErrorBanner(null);
            setErrorRetry(null);
          }}
          onRetry={
            errorRetry ?? (!status ? () => void refreshStatus() : undefined)
          }
          onOpenSettings={onOpenSettings}
        />
      )}

      <div className="panel">
        <div className="panel-header">
          <div className="row">
            <h2 className="panel-title">Live Nakama Authoritative Server</h2>
            <span className={`pill ${status?.online ? "ok" : "error"}`}>
              <span className="dot" />
              {status?.online ? t("common.online") : t("common.offline")}
            </span>
          </div>
          <div className="row">
            {status &&
              (isSafeHttpUrl(status.consoleUrl) ? (
                isInternalContainerUrl(status.consoleUrl) ? (
                  <span className="pill">
                    {t("nakama.console_internal", { url: status.consoleUrl })}
                  </span>
                ) : (
                  <a
                    href={status.consoleUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="pill info"
                  >
                    {t("nakama.open_console", { url: status.consoleUrl })}
                  </a>
                )
              ) : (
                <span>{status.consoleUrl}</span>
              ))}
            <button
              type="button"
              aria-disabled={loading}
              onClick={() => {
                if (!loading) void refreshStatus();
              }}
            >
              {loading ? t("nakama.checking") : t("common.refresh")}
            </button>
          </div>
        </div>

        {loading && !status && (
          <div className="muted" role="status" aria-live="polite">
            Checking Nakama endpoint status...
          </div>
        )}

        {status && !status.online && (
          <div
            className="banner warn row-between"
            role="status"
            aria-live="polite"
          >
            <div>
              {t("nakama.offline_hint", { url: status.httpUrl })}
              {status.error && (
                <div className="muted mono" style={{ marginTop: 4 }}>
                  {status.error}
                </div>
              )}
            </div>
            <button
              type="button"
              className="sm"
              aria-disabled={loading}
              onClick={() => {
                if (!loading) void refreshStatus();
              }}
            >
              {loading ? t("nakama.checking") : t("nakama.retry_connection")}
            </button>
          </div>
        )}

        {status?.online && (
          <div className="grid-4">
            <div className="stat-card">
              <div className="stat-label">HTTP API</div>
              <div className="stat-value mono">{status.httpUrl}</div>
            </div>
            <div className="stat-card">
              <div className="stat-label">Protocol</div>
              <div className="stat-value mono">
                {status.protocolVersion ?? "tcg-platform-v1"}
              </div>
            </div>
            <div className="stat-card">
              <div className="stat-label">Mounted Packs</div>
              <div className="stat-value">{status.packCount}</div>
            </div>
            <div className="stat-card">
              <div className="stat-label">Pack Versions</div>
              <div className="stat-value mono">
                {status.packRefs.join(", ") || "none"}
              </div>
            </div>
          </div>
        )}
      </div>

      <div className="grid-2">
        <div className="panel stack">
          <div className="panel-header" style={{ marginBottom: 0 }}>
            <h3 className="panel-title">One-Click Room Launcher</h3>
            <span className="muted">Hotseat / Practice Bot / Multiplayer</span>
          </div>
          <div className="grid-2">
            <div className="field">
              <label htmlFor="nakama-pack-select">Mounted Pack</label>
              <select
                id="nakama-pack-select"
                value={packId}
                onChange={(e) => handlePackChange(e.target.value)}
                disabled={!status?.online}
              >
                {status?.online && status.packs.length === 0 && (
                  <option value="">No packs mounted on Nakama</option>
                )}
                {(status?.packs ?? []).map((p) => (
                  <option key={p.packId} value={p.packId}>
                    {p.packId} (v{p.packVersion})
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="nakama-format-select">Format</label>
              <select
                id="nakama-format-select"
                value={formatId}
                onChange={(e) => setFormatId(e.target.value)}
                disabled={!status?.online}
              >
                {status?.online &&
                  (selectedPack?.formats ?? []).length === 0 && (
                    <option value="">No formats available</option>
                  )}
                {(selectedPack?.formats ?? []).map((f) => (
                  <option key={f.formatId} value={f.formatId}>
                    {f.formatId} ({f.seatCount ?? 2}P)
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="nakama-mode-select">Room Mode</label>
              <select
                id="nakama-mode-select"
                value={roomMode}
                onChange={(e) =>
                  setRoomMode(
                    e.target.value as "hotseat" | "bot" | "multiplayer",
                  )
                }
                disabled={!status?.online}
              >
                <option value="hotseat">Hotseat (Local All-Seats)</option>
                <option value="bot">Practice Bot</option>
                <option value="multiplayer">Multiplayer Room Code</option>
              </select>
            </div>
            <div className="field">
              <label htmlFor="nakama-preset-select">Host Preset Deck</label>
              <select
                id="nakama-preset-select"
                value={presetId}
                onChange={(e) => setPresetId(e.target.value)}
                disabled={!status?.online}
              >
                <option value="">Default Preset</option>
                {(selectedPack?.presets ?? []).map((pre) => (
                  <option key={pre.id} value={pre.id}>
                    {pre.id}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <button
            type="button"
            className="primary"
            disabled={actionBusy || !status?.online || !packId || !formatId}
            onClick={() => void handleCreateRoom()}
          >
            {actionBusy
              ? "Working..."
              : `Launch ${roomMode.toUpperCase()} Room`}
          </button>

          {createdRoom && (
            <div
              className="banner ok stack"
              style={{ gap: 6 }}
              role="status"
              aria-live="polite"
            >
              <div className="row-between">
                <div>
                  <strong>Room Code:</strong>{" "}
                  <span className="mono">
                    {String(createdRoom.roomCode ?? "")}
                  </span>
                </div>
                {typeof createdRoom.roomCode === "string" && (
                  <button
                    type="button"
                    className="sm"
                    onClick={() => void copyValue(String(createdRoom.roomCode))}
                  >
                    {copiedText === createdRoom.roomCode
                      ? "Copied"
                      : "Copy Code"}
                  </button>
                )}
              </div>
              {typeof createdRoom.matchId === "string" &&
                createdRoom.matchId && (
                  <div className="row-between">
                    <div>
                      <strong>Match ID:</strong>{" "}
                      <span className="mono">{createdRoom.matchId}</span>
                    </div>
                    <button
                      type="button"
                      className="sm"
                      onClick={() =>
                        void copyValue(String(createdRoom.matchId))
                      }
                    >
                      {copiedText === createdRoom.matchId
                        ? "Copied"
                        : "Copy Match ID"}
                    </button>
                  </div>
                )}
            </div>
          )}
        </div>

        <div className="panel stack">
          <h3 className="panel-title">Room &amp; Team Series Inspector</h3>
          <div className="row">
            <input
              type="text"
              aria-label="Room Code"
              placeholder="Room Code (e.g. ABC123)"
              value={lookupRoomCode}
              onChange={(e) => setLookupRoomCode(e.target.value)}
              onKeyDown={(e) => {
                if (
                  e.key === "Enter" &&
                  !actionBusy &&
                  status?.online &&
                  lookupRoomCode.trim()
                ) {
                  void handleLookupRoom();
                }
              }}
              style={{ flex: 1 }}
            />
            <button
              type="button"
              aria-disabled={
                actionBusy || !status?.online || !lookupRoomCode.trim()
              }
              onClick={() => {
                if (!actionBusy && status?.online && lookupRoomCode.trim()) {
                  void handleLookupRoom();
                }
              }}
            >
              Inspect Room
            </button>
          </div>
          <JsonPreviewPanel data={roomResult} label="Room Inspection JSON" />

          <div className="row">
            <input
              type="text"
              aria-label="Team Series Code"
              placeholder="Team Series Code"
              value={lookupSeriesCode}
              onChange={(e) => setLookupSeriesCode(e.target.value)}
              onKeyDown={(e) => {
                if (
                  e.key === "Enter" &&
                  !actionBusy &&
                  status?.online &&
                  lookupSeriesCode.trim()
                ) {
                  void handleLookupSeries();
                }
              }}
              style={{ flex: 1 }}
            />
            <button
              type="button"
              aria-disabled={
                actionBusy || !status?.online || !lookupSeriesCode.trim()
              }
              onClick={() => {
                if (!actionBusy && status?.online && lookupSeriesCode.trim()) {
                  void handleLookupSeries();
                }
              }}
            >
              Inspect Series
            </button>
          </div>
          <JsonPreviewPanel
            data={seriesResult}
            label="Team Series Inspection JSON"
          />
        </div>
      </div>

      <div className="panel stack">
        <div className="panel-header" style={{ marginBottom: 0 }}>
          <div>
            <h3 className="panel-title">
              Mounted Pack Inspector (<span className="mono">tcg_get_pack</span>
              )
            </h3>
            <div className="muted">
              Inspect the live client-pack JSON served by Nakama for any mounted
              pack.
            </div>
          </div>
          <div className="row" role="group" aria-label="Mounted Nakama Packs">
            {(status?.packs ?? []).length === 0 ? (
              <span className="muted">{t("nakama.no_packs")}</span>
            ) : (
              (status?.packs ?? []).map((p) => (
                <button
                  key={p.packId}
                  type="button"
                  className={`sm ${inspectedPackId === p.packId ? "primary" : ""}`}
                  aria-pressed={inspectedPackId === p.packId}
                  aria-label={`Inspect pack ${p.packId}`}
                  aria-disabled={actionBusy || loading || !status?.online}
                  onClick={() => {
                    if (!actionBusy && !loading && status?.online) {
                      void handleInspectPack(p.packId);
                    }
                  }}
                >
                  Inspect {p.packId}
                </button>
              ))
            )}
          </div>
        </div>
        <JsonPreviewPanel data={inspectedPack} label="Mounted Pack JSON" />
      </div>

      <div className="panel stack">
        <div className="panel-header" style={{ marginBottom: 0 }}>
          <h3 className="panel-title">
            Studio Device Replays ({replays.length})
          </h3>
          <button
            type="button"
            className="sm"
            aria-disabled={actionBusy || loading || !status?.online}
            onClick={() => {
              if (!actionBusy && !loading && status?.online) {
                void reloadReplays(true);
              }
            }}
          >
            Reload Replays
          </button>
        </div>

        <div className="grid-2">
          <div className="table-wrap">
            <table aria-label="Studio Device Replays">
              <thead>
                <tr>
                  <th scope="col">Replay ID</th>
                  <th scope="col">Pack / Format</th>
                  <th scope="col">Actions</th>
                  <th scope="col">
                    <span className="sr-only">Inspect</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {replays.map((rep, idx) => {
                  const id = String(rep.replayId ?? "");
                  const isSelected = selectedReplay?.replayId === id;
                  return (
                    <tr
                      key={id}
                      ref={(el) => {
                        replayRowRefs.current[idx] = el;
                      }}
                      tabIndex={id === effectiveFocusedReplayId ? 0 : -1}
                      aria-selected={isSelected}
                      className={`selectable ${isSelected ? "selected" : ""}`}
                      onFocus={() => setFocusedReplayId(id)}
                      onClick={() => {
                        setFocusedReplayId(id);
                        if (!actionBusy) void handleInspectReplay(id);
                      }}
                      onKeyDown={(e) => {
                        if (e.target !== e.currentTarget) return;
                        if (
                          (e.key === "Enter" || e.key === " ") &&
                          !actionBusy
                        ) {
                          e.preventDefault();
                          void handleInspectReplay(id);
                          return;
                        }
                        let nextIdx = -1;
                        if (e.key === "ArrowDown") {
                          nextIdx = Math.min(replays.length - 1, idx + 1);
                        } else if (e.key === "ArrowUp") {
                          nextIdx = Math.max(0, idx - 1);
                        } else if (e.key === "Home") {
                          nextIdx = 0;
                        } else if (e.key === "End") {
                          nextIdx = replays.length - 1;
                        }
                        if (nextIdx >= 0 && replays[nextIdx]) {
                          e.preventDefault();
                          const nextId = String(
                            replays[nextIdx]!.replayId ?? "",
                          );
                          setFocusedReplayId(nextId);
                          replayRowRefs.current[nextIdx]?.focus();
                        }
                      }}
                    >
                      <td className="mono">{id}</td>
                      <td>
                        {String(rep.packId ?? "")} /{" "}
                        {String(rep.formatId ?? "")}
                      </td>
                      <td>{String(rep.actionCount ?? 0)}</td>
                      <td>
                        <button
                          type="button"
                          className="sm"
                          aria-label={`Inspect replay ${id}`}
                          disabled={actionBusy}
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleInspectReplay(id);
                          }}
                        >
                          Inspect JSON
                        </button>
                      </td>
                    </tr>
                  );
                })}
                {replays.length === 0 && (
                  <tr>
                    <td colSpan={4} className="muted">
                      {status?.online
                        ? "No replays recorded for the studio device yet."
                        : "Connect to Nakama to load studio device replays."}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          <JsonPreviewPanel
            data={selectedReplay}
            label="Selected Replay JSON"
            emptyText="Select a replay to inspect its deterministic seed and action stream."
          />
        </div>
      </div>
    </div>
  );
}
