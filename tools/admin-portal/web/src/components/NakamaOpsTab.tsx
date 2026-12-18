import { useEffect, useMemo, useRef, useState } from "react";
import type { ReplayTimelineChunk } from "@tcg/platform-kernel/replay";
import type {
  NakamaReplayOutcome,
  NakamaStatusReport,
} from "../../../server/studio-types.js";
import { isAbortError, isSafeHttpUrl, studioApi } from "../api.js";
import { useI18n, type UiMessageKey } from "../i18n.js";
import { ErrorBanner, type BannerState } from "./ErrorBanner.js";
import { JsonPreviewPanel } from "./JsonPreviewPanel.js";
import { ReplayTimelineScrubber } from "./ReplayTimelineScrubber.js";

function classifySeriesFinishedReason(reason: string): {
  pillClass: string;
  key: UiMessageKey;
} {
  if (reason === "waiting_timeout_forfeit") {
    return {
      pillClass: "pill warn",
      key: "nakama.series.reason.waiting_forfeit",
    };
  }
  if (reason.startsWith("clock_timeout")) {
    return {
      pillClass: "pill warn",
      key: "nakama.series.reason.clock_timeout",
    };
  }
  if (reason === "watchdog_max_lifetime") {
    return {
      pillClass: "pill error",
      key: "nakama.series.reason.watchdog",
    };
  }
  if (reason === "abandoned") {
    return {
      pillClass: "pill error",
      key: "nakama.series.reason.abandoned",
    };
  }
  if (reason === "ko") {
    return {
      pillClass: "pill ok",
      key: "nakama.series.reason.ko",
    };
  }
  return {
    pillClass: "pill info",
    key: "nakama.series.reason.other",
  };
}

const MAX_BATCH_REPLAY_DELETE = 25;
const REPLAY_PAGE_SIZE = 50;

function parseFilterTimestampMs(raw: string): number | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (/^\d+$/.test(trimmed)) return Number(trimmed);
  const parsed = Date.parse(trimmed);
  return Number.isFinite(parsed) ? parsed : undefined;
}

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
  const [replayOutcomeFilter, setReplayOutcomeFilter] = useState<
    "" | NakamaReplayOutcome
  >("");
  const [replaySinceInput, setReplaySinceInput] = useState("");
  const [replayUntilInput, setReplayUntilInput] = useState("");
  const [replayTimeRangeError, setReplayTimeRangeError] = useState(false);
  const replayPackFilterRef = useRef(replayPackFilter);
  replayPackFilterRef.current = replayPackFilter;
  const replayFormatFilterRef = useRef(replayFormatFilter);
  replayFormatFilterRef.current = replayFormatFilter;
  const replayOutcomeFilterRef = useRef(replayOutcomeFilter);
  replayOutcomeFilterRef.current = replayOutcomeFilter;
  const replaySinceInputRef = useRef(replaySinceInput);
  replaySinceInputRef.current = replaySinceInput;
  const replayUntilInputRef = useRef(replayUntilInput);
  replayUntilInputRef.current = replayUntilInput;
  const [selectedReplayIds, setSelectedReplayIds] = useState<Set<string>>(
    () => new Set(),
  );
  const [pendingDeleteReplay, setPendingDeleteReplay] = useState<{
    replayId: string;
    packId: string;
    formatId: string;
  } | null>(null);
  const [pendingBatchDeleteIds, setPendingBatchDeleteIds] = useState<
    string[] | null
  >(null);
  const [pendingOpsPrune, setPendingOpsPrune] = useState<
    "rooms" | "replays" | null
  >(null);
  const [replayPage, setReplayPage] = useState(0);
  const [selectedReplay, setSelectedReplay] = useState<Record<
    string,
    unknown
  > | null>(null);
  const [replayChunk, setReplayChunk] = useState<ReplayTimelineChunk | null>(
    null,
  );
  const [replayChunkLoading, setReplayChunkLoading] = useState(false);
  const [frameViewerKind, setFrameViewerKind] = useState<"spectator" | "seat">(
    "spectator",
  );
  const [frameViewerSeat, setFrameViewerSeat] = useState(0);
  const framesAbortRef = useRef<AbortController | null>(null);
  const [inspectedPackId, setInspectedPackId] = useState<string>("");
  const [inspectedPack, setInspectedPack] = useState<Record<
    string,
    unknown
  > | null>(null);

  const reloadReplaysBtnRef = useRef<HTMLButtonElement | null>(null);
  const recoverSeriesBtnRef = useRef<HTMLButtonElement | null>(null);
  const pruneRoomsBtnRef = useRef<HTMLButtonElement | null>(null);
  const pruneReplaysBtnRef = useRef<HTMLButtonElement | null>(null);
  const batchDeleteTriggerRef = useRef<HTMLButtonElement | null>(null);
  const deleteBtnRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const pendingReplayFocusRef = useRef<{ nextIdx: number } | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const announceTimerRef = useRef<number | null>(null);
  const lastAnnouncedRef = useRef("");
  const announcePolite = (text: string) => {
    const next = text === lastAnnouncedRef.current ? `${text}\u200B` : text;
    lastAnnouncedRef.current = next;
    setStatusAnnouncement(next);
  };
  const announceDebounced = (text: string) => {
    if (announceTimerRef.current !== null) {
      window.clearTimeout(announceTimerRef.current);
    }
    announceTimerRef.current = window.setTimeout(() => {
      announceTimerRef.current = null;
      if (mountedRef.current) announcePolite(text);
    }, 250);
  };
  const loadRef = useRef<AbortController | null>(null);
  const replaysAbortRef = useRef<AbortController | null>(null);
  const actionAbortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);
  const onStatusUpdatedRef = useRef(onStatusUpdated);
  onStatusUpdatedRef.current = onStatusUpdated;
  const reloadReplays = async (
    fromAction = false,
    parentSignal?: AbortSignal,
    overrideFilters?: {
      packId?: string;
      formatId?: string;
      outcome?: "" | NakamaReplayOutcome;
      sinceRaw?: string;
      untilRaw?: string;
    },
  ) => {
    const filterPack = overrideFilters?.packId ?? replayPackFilterRef.current;
    const filterFmt =
      overrideFilters?.formatId ?? replayFormatFilterRef.current;
    const filterOutcome =
      overrideFilters?.outcome ?? replayOutcomeFilterRef.current;
    const rawSince = overrideFilters?.sinceRaw ?? replaySinceInputRef.current;
    const rawUntil = overrideFilters?.untilRaw ?? replayUntilInputRef.current;
    const sinceMs = parseFilterTimestampMs(rawSince);
    const untilMs = parseFilterTimestampMs(rawUntil);
    if (sinceMs !== undefined && untilMs !== undefined && sinceMs > untilMs) {
      setReplayTimeRangeError(true);
      return;
    }
    setReplayTimeRangeError(false);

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
    try {
      const result = await studioApi.listNakamaReplays(
        {
          ...(filterPack ? { packId: filterPack } : {}),
          ...(filterFmt ? { formatId: filterFmt } : {}),
          ...(filterOutcome ? { outcome: filterOutcome } : {}),
          ...(sinceMs !== undefined ? { sinceMs } : {}),
          ...(untilMs !== undefined ? { untilMs } : {}),
        },
        signal,
      );
      if (mountedRef.current && !signal.aborted) {
        setReplays(result.replays);
        const presentIds = new Set(
          result.replays.map((rep) => String(rep.replayId ?? "")),
        );
        setSelectedReplayIds((prev) => {
          if (prev.size === 0) return prev;
          const next = new Set<string>();
          for (const id of prev) {
            if (presentIds.has(id)) next.add(id);
          }
          return next.size === prev.size ? prev : next;
        });
        if (fromAction) {
          const msg = t("nakama.announced.replays_reloaded", {
            count: result.replays.length,
          });
          if (overrideFilters) {
            announceDebounced(msg);
          } else {
            announcePolite(msg);
          }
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
      framesAbortRef.current?.abort();
      if (copyTimerRef.current !== null)
        window.clearTimeout(copyTimerRef.current);
      if (announceTimerRef.current !== null)
        window.clearTimeout(announceTimerRef.current);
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

  const handleRecoverSeries = () => {
    if (!lookupSeriesCode.trim()) return;
    const code = lookupSeriesCode.trim();
    return runAction(async (signal) => {
      const res = await studioApi.recoverNakamaSeries(code, signal);
      if (mountedRef.current && !signal.aborted) {
        setSeriesResult(res);
        setStatusAnnouncement(t("nakama.announced.recovered_series", { code }));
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
        setReplayChunk(null);
        setStatusAnnouncement(
          t("nakama.announced.loaded_replay", { replayId }),
        );
      }
    });
  };

  const handleLoadReplayFrames = async (replayId: string) => {
    if (!replayId) return;
    framesAbortRef.current?.abort();
    const controller = new AbortController();
    framesAbortRef.current = controller;
    setReplayChunkLoading(true);
    setErrorBanner(null);
    setErrorRetry(null);
    try {
      const chunk = await studioApi.getNakamaReplayFrames(
        replayId,
        {
          deltaEncode: true,
          compactTopology: true,
          maxFrames: 100,
          viewerKind: frameViewerKind,
          ...(frameViewerKind === "seat"
            ? { viewerSeat: frameViewerSeat }
            : {}),
        },
        controller.signal,
      );
      if (mountedRef.current && !controller.signal.aborted) {
        setReplayChunk(chunk);
      }
    } catch (err) {
      if (
        mountedRef.current &&
        !controller.signal.aborted &&
        !isAbortError(err)
      ) {
        setErrorRetry(() => () => void handleLoadReplayFrames(replayId));
        setErrorBanner({
          kind: "error",
          text: err instanceof Error ? err.message : String(err),
          error: err,
        });
      }
    } finally {
      if (mountedRef.current && !controller.signal.aborted) {
        setReplayChunkLoading(false);
      }
    }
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
      setPendingBatchDeleteIds(null);
      setReplays((prev) =>
        prev.filter((rep) => String(rep.replayId ?? "") !== target.replayId),
      );
      setSelectedReplayIds((prev) => {
        if (!prev.has(target.replayId)) return prev;
        const next = new Set(prev);
        next.delete(target.replayId);
        return next;
      });
      setSelectedReplay((prev) => {
        if (prev && String(prev.replayId ?? "") === target.replayId) {
          setReplayChunk(null);
          return null;
        }
        return prev;
      });
      setStatusAnnouncement(
        t("nakama.announced.replay_deleted", { replayId: target.replayId }),
      );
    });
  };

  const handleConfirmBatchDeleteReplays = (ids: string[]) => {
    if (ids.length === 0) return;
    const firstRemovedIdx = replays.findIndex((rep) =>
      ids.includes(String(rep.replayId ?? "")),
    );
    return runAction(async (signal) => {
      const res = await studioApi.deleteNakamaReplaysBatch(ids, signal);
      if (!mountedRef.current || signal.aborted) return;
      const removed = new Set([...res.deletedIds, ...res.missingIds]);
      pendingReplayFocusRef.current = {
        nextIdx: Math.max(0, firstRemovedIdx),
      };
      setPendingBatchDeleteIds(null);
      setPendingDeleteReplay(null);
      setReplays((prev) =>
        prev.filter((rep) => !removed.has(String(rep.replayId ?? ""))),
      );
      setSelectedReplayIds((prev) => {
        const next = new Set(prev);
        for (const id of removed) next.delete(id);
        return next;
      });
      setSelectedReplay((prev) => {
        if (prev && removed.has(String(prev.replayId ?? ""))) {
          setReplayChunk(null);
          return null;
        }
        return prev;
      });
      setStatusAnnouncement(
        t("nakama.announced.replays_batch_deleted", {
          deleted: res.deletedIds.length,
          missing: res.missingIds.length,
        }),
      );
    });
  };

  const handleConfirmOpsPrune = (kind: "rooms" | "replays") => {
    return runAction(async (signal) => {
      if (kind === "rooms") {
        const res = await studioApi.pruneNakamaRooms(
          { maxDeletes: 100 },
          signal,
        );
        if (!mountedRef.current || signal.aborted) return;
        setPendingOpsPrune(null);
        announcePolite(
          t("nakama.ops.prune_rooms_done", {
            rooms: res.deletedRooms,
            series: res.deletedSeries,
            scanned: res.scanned,
          }),
        );
        return;
      }
      const res = await studioApi.pruneNakamaReplays(
        { maxDeletes: 100 },
        signal,
      );
      if (!mountedRef.current || signal.aborted) return;
      setPendingOpsPrune(null);
      announcePolite(
        t("nakama.ops.prune_replays_done", {
          deleted: res.deletedReplays,
          scanned: res.scanned,
        }),
      );
      await reloadReplays(false, signal);
    });
  };

  const toggleReplaySelection = (replayId: string) => {
    setSelectedReplayIds((prev) => {
      const next = new Set(prev);
      if (next.has(replayId)) {
        next.delete(replayId);
      } else if (next.size < MAX_BATCH_REPLAY_DELETE) {
        next.add(replayId);
      }
      return next;
    });
  };

  const handleSelectVisibleReplays = () => {
    const next = new Set<string>();
    for (const rep of replays) {
      const id = String(rep.replayId ?? "");
      if (!id) continue;
      next.add(id);
      if (next.size >= MAX_BATCH_REPLAY_DELETE) break;
    }
    setSelectedReplayIds(next);
  };

  const handleReplayPackFilterChange = (nextPackId: string) => {
    setReplayPackFilter(nextPackId);
    replayPackFilterRef.current = nextPackId;
    setPendingDeleteReplay(null);
    setPendingBatchDeleteIds(null);
    void reloadReplays(true, undefined, { packId: nextPackId, formatId: "" });
  };

  const handleReplayFormatFilterChange = (nextFormatId: string) => {
    setReplayFormatFilter(nextFormatId);
    replayFormatFilterRef.current = nextFormatId;
    setPendingDeleteReplay(null);
    setPendingBatchDeleteIds(null);
    void reloadReplays(true, undefined, {
      packId: replayPackFilterRef.current,
      formatId: nextFormatId,
    });
  };

  const handleReplayOutcomeFilterChange = (
    nextOutcome: "" | NakamaReplayOutcome,
  ) => {
    setReplayOutcomeFilter(nextOutcome);
    replayOutcomeFilterRef.current = nextOutcome;
    setPendingDeleteReplay(null);
    setPendingBatchDeleteIds(null);
    void reloadReplays(true, undefined, { outcome: nextOutcome });
  };

  const handleReplaySinceChange = (nextSince: string) => {
    setReplaySinceInput(nextSince);
    replaySinceInputRef.current = nextSince;
    setPendingDeleteReplay(null);
    setPendingBatchDeleteIds(null);
    void reloadReplays(true, undefined, { sinceRaw: nextSince });
  };

  const handleReplayUntilChange = (nextUntil: string) => {
    setReplayUntilInput(nextUntil);
    replayUntilInputRef.current = nextUntil;
    setPendingDeleteReplay(null);
    setPendingBatchDeleteIds(null);
    void reloadReplays(true, undefined, { untilRaw: nextUntil });
  };

  const handleResetReplayFilters = () => {
    setReplayPackFilter("");
    replayPackFilterRef.current = "";
    setReplayFormatFilter("");
    replayFormatFilterRef.current = "";
    setReplayOutcomeFilter("");
    replayOutcomeFilterRef.current = "";
    setReplaySinceInput("");
    replaySinceInputRef.current = "";
    setReplayUntilInput("");
    replayUntilInputRef.current = "";
    setReplayTimeRangeError(false);
    setPendingDeleteReplay(null);
    setPendingBatchDeleteIds(null);
    void reloadReplays(true, undefined, {
      packId: "",
      formatId: "",
      outcome: "",
      sinceRaw: "",
      untilRaw: "",
    });
  };

  const copyValue = async (val: string) => {
    try {
      await navigator.clipboard.writeText(val);
      if (!mountedRef.current) return;
      setCopiedText(val);
      announcePolite(t("nakama.announced.copied"));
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

  const replayTotalPages = Math.max(
    1,
    Math.ceil(replays.length / REPLAY_PAGE_SIZE),
  );
  const safeReplayPage = Math.min(replayPage, replayTotalPages - 1);
  const pagedReplays = replays.slice(
    safeReplayPage * REPLAY_PAGE_SIZE,
    (safeReplayPage + 1) * REPLAY_PAGE_SIZE,
  );

  useEffect(() => {
    replayRowRefs.current.length = pagedReplays.length;
    const pendingFocus = pendingReplayFocusRef.current;
    if (pendingFocus) {
      pendingReplayFocusRef.current = null;
      if (pagedReplays.length === 0) {
        setFocusedReplayId(null);
        reloadReplaysBtnRef.current?.focus();
      } else {
        const idx = Math.min(pagedReplays.length - 1, pendingFocus.nextIdx);
        const nextId = String(pagedReplays[idx]?.replayId ?? "");
        setFocusedReplayId(nextId);
        replayRowRefs.current[idx]?.focus();
      }
    }
  }, [pagedReplays]);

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
              <span className="dot" aria-hidden="true" />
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
          <div className="stack" style={{ gap: 10 }}>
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

            {(status.metrics || status.caches) && (
              <div
                className="studio-runtime-metrics"
                role="region"
                aria-label={t("nakama.metrics.strip_aria")}
              >
                {status.metrics && (
                  <>
                    <span className="pill info mono">
                      {t("nakama.metrics.active_matches", {
                        count: status.metrics.activeMatches,
                      })}
                    </span>
                    <span className="pill mono">
                      {t("nakama.metrics.initialized_completed", {
                        init: status.metrics.matchesInitialized,
                        done: status.metrics.matchesCompleted,
                      })}
                    </span>
                    <span
                      className={`pill mono ${
                        status.metrics.matchLoopMaxMs >= 50 ? "warn" : "ok"
                      }`}
                    >
                      {t("nakama.metrics.loop_max", {
                        ms: status.metrics.matchLoopMaxMs.toFixed(1),
                      })}
                    </span>
                    <span
                      className={`pill mono ${
                        status.metrics.replaySaveFailures +
                          status.metrics.seriesReportFailures >
                        0
                          ? "error"
                          : status.metrics.waitingTimeoutForfeits +
                                status.metrics.casRetries +
                                status.metrics.syncRateLimited >
                              0
                            ? "warn"
                            : ""
                      }`}
                    >
                      {t("nakama.metrics.timeouts_retries", {
                        forfeits: status.metrics.waitingTimeoutForfeits,
                        cas: status.metrics.casRetries,
                        rateLimited: status.metrics.syncRateLimited,
                        failures:
                          status.metrics.replaySaveFailures +
                          status.metrics.seriesReportFailures,
                      })}
                    </span>
                    <span className="pill mono">
                      {t("nakama.metrics.recoveries", {
                        launch: status.metrics.staleLaunchRecoveries,
                        restart: status.metrics.seriesRestartRecoveries,
                      })}
                    </span>
                    <span className="pill mono">
                      {t("nakama.metrics.cache_hits_misses", {
                        hits: status.metrics.packCacheHits,
                        misses: status.metrics.packCacheMisses,
                      })}
                    </span>
                    {status.metrics.matchLoopCount !== undefined && (
                      <span className="pill mono">
                        {t("nakama.metrics.loop_avg", {
                          count: status.metrics.matchLoopCount,
                          avgMs:
                            status.metrics.matchLoopCount > 0 &&
                            status.metrics.matchLoopTotalMs !== undefined
                              ? (
                                  status.metrics.matchLoopTotalMs /
                                  status.metrics.matchLoopCount
                                ).toFixed(2)
                              : "0.00",
                        })}
                      </span>
                    )}
                    {(status.metrics.packHotReloads !== undefined ||
                      status.metrics.packReloadFailures !== undefined) && (
                      <span
                        className={`pill mono ${
                          (status.metrics.packReloadFailures ?? 0) > 0
                            ? "warn"
                            : ""
                        }`}
                      >
                        {t("nakama.metrics.pack_reloads", {
                          reloads: status.metrics.packHotReloads ?? 0,
                          failures: status.metrics.packReloadFailures ?? 0,
                        })}
                      </span>
                    )}
                    {(status.metrics.emptyAbandonedCloses !== undefined ||
                      status.metrics.watchdogTerminations !== undefined) && (
                      <span
                        className={`pill mono ${
                          (status.metrics.watchdogTerminations ?? 0) > 0
                            ? "warn"
                            : ""
                        }`}
                      >
                        {t("nakama.metrics.abandons_watchdogs", {
                          abandons: status.metrics.emptyAbandonedCloses ?? 0,
                          watchdogs: status.metrics.watchdogTerminations ?? 0,
                        })}
                      </span>
                    )}
                    {(status.metrics.opsRoomsPruned !== undefined ||
                      status.metrics.opsSeriesPruned !== undefined) && (
                      <span className="pill mono">
                        {t("nakama.metrics.ops_pruned", {
                          rooms: status.metrics.opsRoomsPruned ?? 0,
                          series: status.metrics.opsSeriesPruned ?? 0,
                        })}
                      </span>
                    )}
                  </>
                )}
                {status.caches && (
                  <>
                    <span className="pill mono">
                      {t("nakama.metrics.pack_cache", {
                        count: status.caches.packCacheCount,
                        max: status.caches.packCacheMax,
                        evictions: status.caches.packCacheEvictions,
                      })}
                    </span>
                    <span className="pill mono">
                      {t("nakama.metrics.checkpoint_cache", {
                        count: status.caches.checkpointCacheCount,
                        max: status.caches.checkpointCacheMax,
                      })}
                    </span>
                    {(status.caches.checkpointCacheHits !== undefined ||
                      status.caches.checkpointCacheMisses !== undefined ||
                      status.caches.checkpointCacheEvictions !== undefined) && (
                      <span className="pill mono">
                        {t("nakama.metrics.checkpoints_io", {
                          hits: status.caches.checkpointCacheHits ?? 0,
                          misses: status.caches.checkpointCacheMisses ?? 0,
                          evictions:
                            status.caches.checkpointCacheEvictions ?? 0,
                        })}
                      </span>
                    )}
                  </>
                )}
              </div>
            )}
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
                  <strong>{t("nakama.room_code_label")}</strong>{" "}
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
            <button
              ref={recoverSeriesBtnRef}
              type="button"
              aria-disabled={
                actionBusy || !status?.online || !lookupSeriesCode.trim()
              }
              onClick={() => {
                if (!actionBusy && status?.online && lookupSeriesCode.trim()) {
                  void handleRecoverSeries();
                }
              }}
            >
              {t("nakama.inspector.recover_series")}
            </button>
          </div>
          {seriesResult &&
            (() => {
              const reasonItems: Array<{ label: string; reason: string }> = [];
              const rawBoards = seriesResult.boards;
              if (Array.isArray(rawBoards)) {
                rawBoards.forEach((b, idx) => {
                  if (
                    b &&
                    typeof b === "object" &&
                    typeof (b as Record<string, unknown>).finishedReason ===
                      "string"
                  ) {
                    const boardObj = b as Record<string, unknown>;
                    const r = String(boardObj.finishedReason).trim();
                    if (r) {
                      const bIdx =
                        typeof boardObj.boardIndex === "number"
                          ? boardObj.boardIndex + 1
                          : idx + 1;
                      reasonItems.push({ label: `B${bIdx}`, reason: r });
                    }
                  }
                });
              } else if (
                typeof seriesResult.finishedReason === "string" &&
                seriesResult.finishedReason.trim()
              ) {
                reasonItems.push({
                  label: "Series",
                  reason: seriesResult.finishedReason.trim(),
                });
              }
              if (reasonItems.length === 0) return null;
              return (
                <div
                  className="row"
                  style={{ gap: 6, flexWrap: "wrap" }}
                  aria-label={t("nakama.series.reason_label")}
                >
                  <span className="muted" style={{ fontSize: 12 }}>
                    {t("nakama.series.reason_label")}:
                  </span>
                  {reasonItems.map((item) => {
                    const meta = classifySeriesFinishedReason(item.reason);
                    return (
                      <span
                        key={`${item.label}-${item.reason}`}
                        className={meta.pillClass}
                      >
                        {item.label}: {t(meta.key, { reason: item.reason })}
                      </span>
                    );
                  })}
                </div>
              );
            })()}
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
              (status?.packs ?? []).map((p) => {
                const liveSha =
                  status?.metrics?.packs?.[p.packId]?.contentSha256;
                return (
                  <button
                    key={p.packId}
                    type="button"
                    className={`sm ${inspectedPackId === p.packId ? "primary" : ""}`}
                    aria-pressed={inspectedPackId === p.packId}
                    aria-label={t("nakama.mounted.inspect_btn", {
                      packId: p.packId,
                    })}
                    title={liveSha ? `SHA-256: ${liveSha}` : undefined}
                    aria-disabled={actionBusy || loading || !status?.online}
                    onClick={() => {
                      if (!actionBusy && !loading && status?.online) {
                        void handleInspectPack(p.packId);
                      }
                    }}
                  >
                    {t("nakama.mounted.inspect_btn", { packId: p.packId })}
                    {liveSha ? ` (${liveSha.slice(0, 8)})` : ""}
                  </button>
                );
              })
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
            <select
              aria-label={t("nakama.replays.filter_outcome_aria")}
              style={{ width: "auto", minWidth: 120 }}
              disabled={actionBusy || loading || !status?.online}
              value={replayOutcomeFilter}
              onChange={(e) =>
                handleReplayOutcomeFilterChange(
                  e.target.value as "" | NakamaReplayOutcome,
                )
              }
            >
              <option value="">{t("nakama.replays.all_outcomes")}</option>
              <option value="win">{t("nakama.replays.outcome_win")}</option>
              <option value="loss">{t("nakama.replays.outcome_loss")}</option>
              <option value="draw">{t("nakama.replays.outcome_draw")}</option>
            </select>
            <label className="row" style={{ gap: 4, fontSize: 12 }}>
              <span className="muted">{t("nakama.replays.since_label")}</span>
              <input
                type="datetime-local"
                aria-label={t("nakama.replays.filter_since_aria")}
                aria-invalid={replayTimeRangeError || undefined}
                disabled={actionBusy || loading || !status?.online}
                value={replaySinceInput}
                onChange={(e) => handleReplaySinceChange(e.target.value)}
                style={{ width: "auto" }}
              />
            </label>
            <label className="row" style={{ gap: 4, fontSize: 12 }}>
              <span className="muted">{t("nakama.replays.until_label")}</span>
              <input
                type="datetime-local"
                aria-label={t("nakama.replays.filter_until_aria")}
                aria-invalid={replayTimeRangeError || undefined}
                disabled={actionBusy || loading || !status?.online}
                value={replayUntilInput}
                onChange={(e) => handleReplayUntilChange(e.target.value)}
                style={{ width: "auto" }}
              />
            </label>
            {(replayPackFilter ||
              replayFormatFilter ||
              replayOutcomeFilter ||
              replaySinceInput ||
              replayUntilInput) && (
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

        {replayTimeRangeError && (
          <div className="banner warn" role="status" aria-live="polite">
            {t("nakama.replays.invalid_time_range")}
          </div>
        )}

        <div className="row-between" style={{ gap: 8 }}>
          <div className="row" style={{ gap: 6 }}>
            <button
              type="button"
              className="sm"
              aria-disabled={actionBusy || replays.length === 0}
              onClick={() => {
                if (!actionBusy && replays.length > 0) {
                  handleSelectVisibleReplays();
                }
              }}
            >
              {t("nakama.replays.select_visible", {
                max: MAX_BATCH_REPLAY_DELETE,
              })}
            </button>
            {selectedReplayIds.size > 0 && (
              <button
                type="button"
                className="sm ghost"
                aria-disabled={actionBusy}
                onClick={() => {
                  if (!actionBusy) setSelectedReplayIds(new Set());
                }}
              >
                {t("nakama.replays.clear_selection")}
              </button>
            )}
            <span className="pill mono">
              {t("nakama.replays.selected_count", {
                count: selectedReplayIds.size,
                max: MAX_BATCH_REPLAY_DELETE,
              })}
            </span>
            {selectedReplayIds.size >= MAX_BATCH_REPLAY_DELETE && (
              <span className="muted" role="status" aria-live="polite">
                {t("nakama.replays.batch_limit_hint", {
                  max: MAX_BATCH_REPLAY_DELETE,
                })}
              </span>
            )}
          </div>
          <div className="row" style={{ gap: 6 }}>
            <button
              ref={pruneRoomsBtnRef}
              type="button"
              className="sm"
              aria-disabled={actionBusy || !status?.online}
              onClick={() => {
                if (!actionBusy && status?.online) {
                  setPendingBatchDeleteIds(null);
                  setPendingDeleteReplay(null);
                  setPendingOpsPrune("rooms");
                }
              }}
            >
              {t("nakama.ops.prune_rooms_btn")}
            </button>
            <button
              ref={pruneReplaysBtnRef}
              type="button"
              className="sm"
              aria-disabled={actionBusy || !status?.online}
              onClick={() => {
                if (!actionBusy && status?.online) {
                  setPendingBatchDeleteIds(null);
                  setPendingDeleteReplay(null);
                  setPendingOpsPrune("replays");
                }
              }}
            >
              {t("nakama.ops.prune_replays_btn")}
            </button>
            <button
              ref={batchDeleteTriggerRef}
              type="button"
              className="sm danger"
              aria-disabled={actionBusy || selectedReplayIds.size === 0}
              onClick={() => {
                if (!actionBusy && selectedReplayIds.size > 0) {
                  setPendingDeleteReplay(null);
                  setPendingOpsPrune(null);
                  setPendingBatchDeleteIds(Array.from(selectedReplayIds));
                }
              }}
            >
              {t("nakama.replays.batch_delete_btn", {
                count: selectedReplayIds.size,
              })}
            </button>
          </div>
        </div>

        {pendingOpsPrune && (
          <div
            className="banner warn row-between"
            role="alertdialog"
            aria-label={t(
              pendingOpsPrune === "rooms"
                ? "nakama.ops.prune_rooms_btn"
                : "nakama.ops.prune_replays_btn",
            )}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                const ref =
                  pendingOpsPrune === "rooms"
                    ? pruneRoomsBtnRef.current
                    : pruneReplaysBtnRef.current;
                setPendingOpsPrune(null);
                ref?.focus();
              }
            }}
          >
            <span>
              {t(
                pendingOpsPrune === "rooms"
                  ? "nakama.ops.prune_rooms_confirm"
                  : "nakama.ops.prune_replays_confirm",
              )}
            </span>
            <div className="row" style={{ gap: 6 }}>
              <button
                type="button"
                className="sm"
                autoFocus
                disabled={actionBusy}
                onClick={() => {
                  const ref =
                    pendingOpsPrune === "rooms"
                      ? pruneRoomsBtnRef.current
                      : pruneReplaysBtnRef.current;
                  setPendingOpsPrune(null);
                  ref?.focus();
                }}
              >
                {t("common.cancel")}
              </button>
              <button
                type="button"
                className="sm danger"
                disabled={actionBusy}
                onClick={() => void handleConfirmOpsPrune(pendingOpsPrune)}
              >
                {t(
                  pendingOpsPrune === "rooms"
                    ? "nakama.ops.prune_rooms_btn"
                    : "nakama.ops.prune_replays_btn",
                )}
              </button>
            </div>
          </div>
        )}

        {pendingBatchDeleteIds && (
          <div
            className="banner warn row-between"
            role="alertdialog"
            aria-label={t("nakama.replays.batch_delete_aria", {
              count: pendingBatchDeleteIds.length,
            })}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                setPendingBatchDeleteIds(null);
                batchDeleteTriggerRef.current?.focus();
              }
            }}
          >
            <span>
              {t("nakama.replays.batch_delete_confirm", {
                count: pendingBatchDeleteIds.length,
              })}
            </span>
            <div className="row" style={{ gap: 6 }}>
              <button
                type="button"
                className="sm"
                autoFocus
                disabled={actionBusy}
                onClick={() => {
                  setPendingBatchDeleteIds(null);
                  batchDeleteTriggerRef.current?.focus();
                }}
              >
                {t("common.cancel")}
              </button>
              <button
                type="button"
                className="sm danger"
                disabled={actionBusy}
                onClick={() =>
                  void handleConfirmBatchDeleteReplays(pendingBatchDeleteIds)
                }
              >
                {t("nakama.replays.batch_delete_confirm_btn")}
              </button>
            </div>
          </div>
        )}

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
            <table
              aria-label={t("nakama.replays.table_aria")}
              aria-rowcount={replays.length}
            >
              <thead>
                <tr>
                  <th scope="col" style={{ width: 32 }}>
                    <span className="sr-only">
                      {t("nakama.replays.select_visible", {
                        max: MAX_BATCH_REPLAY_DELETE,
                      })}
                    </span>
                  </th>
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
                {pagedReplays.map((rep, idx) => {
                  const id = String(rep.replayId ?? "");
                  const isSelected = selectedReplay?.replayId === id;
                  const isChecked = selectedReplayIds.has(id);
                  const capReached =
                    !isChecked &&
                    selectedReplayIds.size >= MAX_BATCH_REPLAY_DELETE;
                  return (
                    <tr
                      key={id}
                      ref={(el) => {
                        replayRowRefs.current[idx] = el;
                      }}
                      aria-rowindex={
                        safeReplayPage * REPLAY_PAGE_SIZE + idx + 1
                      }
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
                          nextIdx = Math.min(pagedReplays.length - 1, idx + 1);
                        } else if (e.key === "ArrowUp") {
                          nextIdx = Math.max(0, idx - 1);
                        } else if (e.key === "Home") {
                          nextIdx = 0;
                        } else if (e.key === "End") {
                          nextIdx = pagedReplays.length - 1;
                        }
                        if (nextIdx >= 0 && pagedReplays[nextIdx]) {
                          e.preventDefault();
                          const nextId = String(
                            pagedReplays[nextIdx]!.replayId ?? "",
                          );
                          setFocusedReplayId(nextId);
                          const nextRow = replayRowRefs.current[nextIdx];
                          nextRow?.focus();
                          nextRow?.scrollIntoView?.({ block: "nearest" });
                        }
                      }}
                    >
                      <td onClick={(e) => e.stopPropagation()}>
                        <input
                          type="checkbox"
                          tabIndex={id === effectiveFocusedReplayId ? 0 : -1}
                          aria-label={t("nakama.replays.select_row_aria", {
                            replayId: id,
                          })}
                          checked={isChecked}
                          disabled={actionBusy || capReached}
                          onChange={() => toggleReplaySelection(id)}
                        />
                      </td>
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
                              setPendingBatchDeleteIds(null);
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
                    <td colSpan={5} className="muted">
                      {status?.online
                        ? t("nakama.replays.empty_online")
                        : t("nakama.replays.empty_offline")}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
            {replayTotalPages > 1 && (
              <nav
                className="row-between muted"
                aria-label={t("nakama.replays.page_nav_aria")}
                style={{ fontSize: 12, marginTop: 6 }}
              >
                <div className="row" style={{ gap: 6 }}>
                  <button
                    type="button"
                    className="sm"
                    aria-disabled={safeReplayPage === 0}
                    onClick={() => {
                      if (safeReplayPage > 0) setReplayPage(safeReplayPage - 1);
                    }}
                  >
                    {t("packs.pagination.prev")}
                  </button>
                  <button
                    type="button"
                    className="sm"
                    aria-disabled={safeReplayPage + 1 >= replayTotalPages}
                    onClick={() => {
                      if (safeReplayPage + 1 < replayTotalPages)
                        setReplayPage(safeReplayPage + 1);
                    }}
                  >
                    {t("packs.pagination.next")}
                  </button>
                </div>
                <span className="pill mono">
                  {t("packs.pagination.page_status", {
                    page: safeReplayPage + 1,
                    total: replayTotalPages,
                  })}
                </span>
              </nav>
            )}
          </div>
          <div className="stack" style={{ gap: 8 }}>
            <JsonPreviewPanel
              data={selectedReplay}
              label={t("nakama.replays.json_aria")}
              emptyText={t("nakama.replays.empty_json")}
            />
            <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
              <label htmlFor="replay-viewer-kind">
                {t("nakama.replays.viewer_kind_label")}
              </label>
              <select
                id="replay-viewer-kind"
                value={frameViewerKind}
                onChange={(e) =>
                  setFrameViewerKind(e.target.value as "spectator" | "seat")
                }
              >
                <option value="spectator">spectator</option>
                <option value="seat">seat</option>
              </select>
              {frameViewerKind === "seat" && (
                <>
                  <label htmlFor="replay-viewer-seat">
                    {t("nakama.replays.viewer_seat_label")}
                  </label>
                  <input
                    id="replay-viewer-seat"
                    type="number"
                    min={0}
                    max={7}
                    value={frameViewerSeat}
                    onChange={(e) =>
                      setFrameViewerSeat(
                        Math.max(0, Number(e.target.value) || 0),
                      )
                    }
                    style={{ width: 72 }}
                  />
                </>
              )}
              <button
                type="button"
                className="sm primary"
                aria-disabled={
                  replayChunkLoading ||
                  !status?.online ||
                  typeof selectedReplay?.replayId !== "string"
                }
                onClick={() => {
                  const rid =
                    typeof selectedReplay?.replayId === "string"
                      ? selectedReplay.replayId
                      : "";
                  if (rid && status?.online && !replayChunkLoading) {
                    void handleLoadReplayFrames(rid);
                  }
                }}
              >
                {replayChunkLoading
                  ? t("nakama.replays.loading_frames")
                  : t("nakama.replays.fetch_frames")}
              </button>
            </div>
            <ReplayTimelineScrubber
              chunk={replayChunk}
              loading={replayChunkLoading}
              onImportChunk={(imported) => setReplayChunk(imported)}
            />
          </div>
        </div>
      </div>
    </div>
  );
}
