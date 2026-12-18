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
  const packIdRef = useRef(packId);
  packIdRef.current = packId;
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
  const [replayPackFilter, setReplayPackFilter] = useState("");
  const [replayFormatFilter, setReplayFormatFilter] = useState("");
  const replayPackFilterRef = useRef(replayPackFilter);
  replayPackFilterRef.current = replayPackFilter;
  const replayFormatFilterRef = useRef(replayFormatFilter);
  replayFormatFilterRef.current = replayFormatFilter;
  const [pendingDeleteReplay, setPendingDeleteReplay] = useState<{
    replayId: string;
    packId: string;
    formatId: string;
  } | null>(null);
  const [selectedReplay, setSelectedReplay] = useState<Record<
    string,
    unknown
  > | null>(null);
  const [inspectedPackId, setInspectedPackId] = useState<string>("");
  const [inspectedPack, setInspectedPack] = useState<Record<
    string,
    unknown
  > | null>(null);

  const reloadReplaysBtnRef = useRef<HTMLButtonElement | null>(null);
  const deleteBtnRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const pendingReplayFocusRef = useRef<{ nextIdx: number } | null>(null);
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
    overrideFilters?: { packId?: string; formatId?: string },
  ) => {
    let localController: AbortController | null = null;
    if (!parentSignal) {
      replaysAbortRef.current?.abort();
      localController = new AbortController();
      replaysAbortRef.current = localController;
    }
    const signal = parentSignal ?? localController!.signal;
    if (fromAction) {
      actionAbortRef.current?.abort();
      setErrorBanner(null);
      setErrorRetry(null);
      setActionBusy(true);
    }
    const filterPack = overrideFilters?.packId ?? replayPackFilterRef.current;
    const filterFmt =
      overrideFilters?.formatId ?? replayFormatFilterRef.current;
    try {
      const result = await studioApi.listNakamaReplays(
        {
          ...(filterPack ? { packId: filterPack } : {}),
          ...(filterFmt ? { formatId: filterFmt } : {}),
        },
        signal,
      );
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
        setErrorRetry(
          () => () =>
            void reloadReplays(fromAction, undefined, overrideFilters),
        );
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
        const currentPackId = packIdRef.current;
        const chosen =
          s.packs.find((p) => p.packId === currentPackId) ?? s.packs[0]!;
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
    replaysAbortRef.current?.abort();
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

  const handleConfirmDeleteReplay = (target: {
    replayId: string;
    packId: string;
    formatId: string;
  }) => {
    const targetIdx = replays.findIndex(
      (rep) => String(rep.replayId ?? "") === target.replayId,
    );
    return runAction(async (signal) => {
      await studioApi.deleteNakamaReplay(target.replayId, signal);
      if (!mountedRef.current || signal.aborted) return;
      pendingReplayFocusRef.current = { nextIdx: Math.max(0, targetIdx) };
      setPendingDeleteReplay(null);
      setReplays((prev) =>
        prev.filter((rep) => String(rep.replayId ?? "") !== target.replayId),
      );
      setSelectedReplay((prev) =>
        prev && String(prev.replayId ?? "") === target.replayId ? null : prev,
      );
      setStatusAnnouncement(
        t("nakama.announced.replay_deleted", { replayId: target.replayId }),
      );
    });
  };

  const handleReplayPackFilterChange = (nextPackId: string) => {
    setReplayPackFilter(nextPackId);
    replayPackFilterRef.current = nextPackId;
    setReplayFormatFilter("");
    replayFormatFilterRef.current = "";
    setPendingDeleteReplay(null);
    void reloadReplays(true, undefined, { packId: nextPackId, formatId: "" });
  };

  const handleReplayFormatFilterChange = (nextFormatId: string) => {
    setReplayFormatFilter(nextFormatId);
    replayFormatFilterRef.current = nextFormatId;
    setPendingDeleteReplay(null);
    void reloadReplays(true, undefined, {
      packId: replayPackFilterRef.current,
      formatId: nextFormatId,
    });
  };

  const handleResetReplayFilters = () => {
    setReplayPackFilter("");
    replayPackFilterRef.current = "";
    setReplayFormatFilter("");
    replayFormatFilterRef.current = "";
    setPendingDeleteReplay(null);
    void reloadReplays(true, undefined, { packId: "", formatId: "" });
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

  useEffect(() => {
    replayRowRefs.current.length = replays.length;
    const pendingFocus = pendingReplayFocusRef.current;
    if (pendingFocus) {
      pendingReplayFocusRef.current = null;
      if (replays.length === 0) {
        setFocusedReplayId(null);
        reloadReplaysBtnRef.current?.focus();
      } else {
        const idx = Math.min(replays.length - 1, pendingFocus.nextIdx);
        const nextId = String(replays[idx]?.replayId ?? "");
        setFocusedReplayId(nextId);
        replayRowRefs.current[idx]?.focus();
      }
    }
  }, [replays]);

  const replayPackOptions = useMemo(() => {
    const ids = new Set<string>();
    for (const p of status?.packs ?? []) ids.add(p.packId);
    for (const rep of replays) {
      if (typeof rep.packId === "string" && rep.packId) ids.add(rep.packId);
    }
    if (replayPackFilter) ids.add(replayPackFilter);
    return Array.from(ids);
  }, [status?.packs, replays, replayPackFilter]);

  const replayFormatOptions = useMemo(() => {
    const ids = new Set<string>();
    for (const p of status?.packs ?? []) {
      if (!replayPackFilter || p.packId === replayPackFilter) {
        for (const f of p.formats ?? []) ids.add(f.formatId);
      }
    }
    for (const rep of replays) {
      if (
        typeof rep.formatId === "string" &&
        rep.formatId &&
        (!replayPackFilter || rep.packId === replayPackFilter)
      ) {
        ids.add(rep.formatId);
      }
    }
    if (replayFormatFilter) ids.add(replayFormatFilter);
    return Array.from(ids);
  }, [status?.packs, replays, replayPackFilter, replayFormatFilter]);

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
            <h2 className="panel-title">{t("nakama.title")}</h2>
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
            {t("nakama.checking_endpoint")}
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
              <div className="stat-label">{t("nakama.stats.http_api")}</div>
              <div className="stat-value mono">{status.httpUrl}</div>
            </div>
            <div className="stat-card">
              <div className="stat-label">{t("nakama.stats.protocol")}</div>
              <div className="stat-value mono">
                {status.protocolVersion ?? "tcg-platform-v1"}
              </div>
            </div>
            <div className="stat-card">
              <div className="stat-label">
                {t("nakama.stats.mounted_packs")}
              </div>
              <div className="stat-value">{status.packCount}</div>
            </div>
            <div className="stat-card">
              <div className="stat-label">
                {t("nakama.stats.pack_versions")}
              </div>
              <div className="stat-value mono">
                {status.packRefs.join(", ") || t("common.none")}
              </div>
            </div>
          </div>
        )}
      </div>

      <div className="grid-2">
        <div className="panel stack">
          <div className="panel-header" style={{ marginBottom: 0 }}>
            <h3 className="panel-title">{t("nakama.launcher.title")}</h3>
            <span className="muted">{t("nakama.launcher.subtitle")}</span>
          </div>
          <div className="grid-2">
            <div className="field">
              <label htmlFor="nakama-pack-select">
                {t("nakama.launcher.pack")}
              </label>
              <select
                id="nakama-pack-select"
                value={packId}
                onChange={(e) => handlePackChange(e.target.value)}
                disabled={!status?.online}
              >
                {status?.online && status.packs.length === 0 && (
                  <option value="">{t("nakama.launcher.no_packs")}</option>
                )}
                {(status?.packs ?? []).map((p) => (
                  <option key={p.packId} value={p.packId}>
                    {p.packId} (v{p.packVersion})
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="nakama-format-select">
                {t("nakama.launcher.format")}
              </label>
              <select
                id="nakama-format-select"
                value={formatId}
                onChange={(e) => setFormatId(e.target.value)}
                disabled={!status?.online}
              >
                {status?.online &&
                  (selectedPack?.formats ?? []).length === 0 && (
                    <option value="">{t("nakama.launcher.no_formats")}</option>
                  )}
                {(selectedPack?.formats ?? []).map((f) => (
                  <option key={f.formatId} value={f.formatId}>
                    {f.formatId} ({f.seatCount ?? 2}P)
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="nakama-mode-select">
                {t("nakama.launcher.mode")}
              </label>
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
                <option value="hotseat">
                  {t("nakama.launcher.mode_hotseat")}
                </option>
                <option value="bot">{t("nakama.launcher.mode_bot")}</option>
                <option value="multiplayer">
                  {t("nakama.launcher.mode_multiplayer")}
                </option>
              </select>
            </div>
            <div className="field">
              <label htmlFor="nakama-preset-select">
                {t("nakama.launcher.preset")}
              </label>
              <select
                id="nakama-preset-select"
                value={presetId}
                onChange={(e) => setPresetId(e.target.value)}
                disabled={!status?.online}
              >
                <option value="">{t("nakama.launcher.default_preset")}</option>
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
              ? t("common.working")
              : t("nakama.launcher.launch_btn", {
                  mode: roomMode.toUpperCase(),
                })}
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
                    aria-label={t("nakama.copy_code_aria", {
                      code: createdRoom.roomCode,
                    })}
                    onClick={() => void copyValue(String(createdRoom.roomCode))}
                  >
                    {copiedText === createdRoom.roomCode
                      ? t("common.copied")
                      : t("nakama.copy_code")}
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
                      aria-label={t("nakama.copy_match_id_aria", {
                        matchId: createdRoom.matchId,
                      })}
                      onClick={() =>
                        void copyValue(String(createdRoom.matchId))
                      }
                    >
                      {copiedText === createdRoom.matchId
                        ? t("common.copied")
                        : t("nakama.copy_match_id")}
                    </button>
                  </div>
                )}
            </div>
          )}
        </div>

        <div className="panel stack">
          <h3 className="panel-title">{t("nakama.inspector.title")}</h3>
          <div className="row">
            <input
              type="text"
              aria-label={t("nakama.inspector.room_aria")}
              placeholder={t("nakama.inspector.room_placeholder")}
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
              {t("nakama.inspector.inspect_room")}
            </button>
          </div>
          <JsonPreviewPanel
            data={roomResult}
            label={t("nakama.inspector.room_json_aria")}
          />

          <div className="row">
            <input
              type="text"
              aria-label={t("nakama.inspector.series_aria")}
              placeholder={t("nakama.inspector.series_placeholder")}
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
              {t("nakama.inspector.inspect_series")}
            </button>
          </div>
          <JsonPreviewPanel
            data={seriesResult}
            label={t("nakama.inspector.series_json_aria")}
          />
        </div>
      </div>

      <div className="panel stack">
        <div className="panel-header" style={{ marginBottom: 0 }}>
          <div>
            <h3 className="panel-title">
              {t("nakama.mounted.title")} (
              <span className="mono">tcg_get_pack</span>)
            </h3>
            <div className="muted">{t("nakama.mounted.subtitle")}</div>
          </div>
          <div
            className="row"
            role="group"
            aria-label={t("nakama.mounted.group_aria")}
          >
            {(status?.packs ?? []).length === 0 ? (
              <span className="muted">{t("nakama.no_packs")}</span>
            ) : (
              (status?.packs ?? []).map((p) => (
                <button
                  key={p.packId}
                  type="button"
                  className={`sm ${inspectedPackId === p.packId ? "primary" : ""}`}
                  aria-pressed={inspectedPackId === p.packId}
                  aria-label={t("nakama.mounted.inspect_btn", {
                    packId: p.packId,
                  })}
                  aria-disabled={actionBusy || loading || !status?.online}
                  onClick={() => {
                    if (!actionBusy && !loading && status?.online) {
                      void handleInspectPack(p.packId);
                    }
                  }}
                >
                  {t("nakama.mounted.inspect_btn", { packId: p.packId })}
                </button>
              ))
            )}
          </div>
        </div>
        <JsonPreviewPanel
          data={inspectedPack}
          label={t("nakama.mounted.json_aria")}
        />
      </div>

      <div className="panel stack">
        <div className="panel-header" style={{ marginBottom: 0 }}>
          <h3 className="panel-title">
            {t("nakama.replays.title", { count: replays.length })}
          </h3>
          <div className="row">
            <select
              aria-label={t("nakama.replays.filter_pack_aria")}
              style={{ width: "auto", minWidth: 140 }}
              disabled={actionBusy || loading || !status?.online}
              value={replayPackFilter}
              onChange={(e) => handleReplayPackFilterChange(e.target.value)}
            >
              <option value="">{t("nakama.replays.all_packs")}</option>
              {replayPackOptions.map((id) => (
                <option key={id} value={id}>
                  {id}
                </option>
              ))}
            </select>
            <select
              aria-label={t("nakama.replays.filter_format_aria")}
              style={{ width: "auto", minWidth: 130 }}
              disabled={actionBusy || loading || !status?.online}
              value={replayFormatFilter}
              onChange={(e) => handleReplayFormatFilterChange(e.target.value)}
            >
              <option value="">{t("nakama.replays.all_formats")}</option>
              {replayFormatOptions.map((id) => (
                <option key={id} value={id}>
                  {id}
                </option>
              ))}
            </select>
            {(replayPackFilter || replayFormatFilter) && (
              <button
                type="button"
                className="sm ghost"
                aria-disabled={actionBusy || loading || !status?.online}
                onClick={() => {
                  if (!actionBusy && !loading && status?.online) {
                    handleResetReplayFilters();
                  }
                }}
              >
                {t("nakama.replays.reset_filters")}
              </button>
            )}
            <button
              ref={reloadReplaysBtnRef}
              type="button"
              className="sm"
              aria-disabled={actionBusy || loading || !status?.online}
              onClick={() => {
                if (!actionBusy && !loading && status?.online) {
                  void reloadReplays(true);
                }
              }}
            >
              {t("nakama.replays.reload")}
            </button>
          </div>
        </div>

        {pendingDeleteReplay && (
          <div
            className="banner warn row-between"
            role="alertdialog"
            aria-label={t("nakama.replays.delete_aria", {
              replayId: pendingDeleteReplay.replayId,
            })}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                const trigger =
                  deleteBtnRefs.current[pendingDeleteReplay.replayId];
                setPendingDeleteReplay(null);
                trigger?.focus();
              }
            }}
          >
            <span>
              {t("nakama.replays.delete_confirm", pendingDeleteReplay)}
            </span>
            <div className="row" style={{ gap: 6 }}>
              <button
                type="button"
                className="sm"
                autoFocus
                disabled={actionBusy}
                onClick={() => {
                  const trigger =
                    deleteBtnRefs.current[pendingDeleteReplay.replayId];
                  setPendingDeleteReplay(null);
                  trigger?.focus();
                }}
              >
                {t("common.cancel")}
              </button>
              <button
                type="button"
                className="sm danger"
                disabled={actionBusy}
                onClick={() =>
                  void handleConfirmDeleteReplay(pendingDeleteReplay)
                }
              >
                {t("nakama.replays.delete_confirm_btn")}
              </button>
            </div>
          </div>
        )}

        <div className="grid-2">
          <div className="table-wrap">
            <table aria-label={t("nakama.replays.table_aria")}>
              <thead>
                <tr>
                  <th scope="col">{t("nakama.replays.th_id")}</th>
                  <th scope="col">{t("nakama.replays.th_pack_format")}</th>
                  <th scope="col">{t("nakama.replays.th_actions")}</th>
                  <th scope="col">
                    <span className="sr-only">
                      {t("nakama.replays.inspect_sr")}
                    </span>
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
                          const nextRow = replayRowRefs.current[nextIdx];
                          nextRow?.focus();
                          nextRow?.scrollIntoView?.({ block: "nearest" });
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
                        <div className="row" style={{ gap: 6 }}>
                          <button
                            type="button"
                            className="sm"
                            aria-label={`${t("nakama.replays.inspect_btn")} ${id}`}
                            disabled={actionBusy}
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleInspectReplay(id);
                            }}
                          >
                            {t("nakama.replays.inspect_btn")}
                          </button>
                          <button
                            ref={(el) => {
                              if (el) deleteBtnRefs.current[id] = el;
                              else delete deleteBtnRefs.current[id];
                            }}
                            type="button"
                            className="sm danger"
                            aria-label={t("nakama.replays.delete_aria", {
                              replayId: id,
                            })}
                            disabled={actionBusy}
                            onClick={(e) => {
                              e.stopPropagation();
                              setPendingDeleteReplay({
                                replayId: id,
                                packId: String(rep.packId ?? ""),
                                formatId: String(rep.formatId ?? ""),
                              });
                            }}
                          >
                            {t("nakama.replays.delete_btn")}
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
                {replays.length === 0 && (
                  <tr>
                    <td colSpan={4} className="muted">
                      {status?.online
                        ? t("nakama.replays.empty_online")
                        : t("nakama.replays.empty_offline")}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          <JsonPreviewPanel
            data={selectedReplay}
            label={t("nakama.replays.json_aria")}
            emptyText={t("nakama.replays.empty_json")}
          />
        </div>
      </div>
    </div>
  );
}
