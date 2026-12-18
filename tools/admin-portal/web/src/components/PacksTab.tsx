import { memo, useCallback, useEffect, useRef, useState } from "react";
import {
  resolveLocalizedText,
  type DeckSubmission,
  type FormatPolicy,
  type PresetDeckSpec,
} from "@tcg/platform-kernel";
import type {
  JobRecord,
  PackDetail,
  PackSummary,
} from "../../../server/studio-types.js";
import { isAbortError, studioApi } from "../api.js";
import { useI18n, type UiMessageKey } from "../i18n.js";

const PACK_PAGE_SIZE = 25;
const PRESET_PAGE_SIZE = 25;

const ZONE_OWNER_KEY: Record<string, UiMessageKey> = {
  seat: "packs.zone.owner_seat",
  team: "packs.zone.owner_team",
  shared: "packs.zone.owner_shared",
};

const ZONE_VIS_KEY: Record<string, UiMessageKey> = {
  public: "packs.zone.vis_public",
  team: "packs.zone.vis_team",
  owner_only: "packs.zone.vis_owner_only",
  hidden: "packs.zone.vis_hidden",
};
import { useJobStream } from "../useJobStream.js";
import { ErrorBanner, type BannerState } from "./ErrorBanner.js";
import { StreamConsoleHeader } from "./StreamConsoleHeader.js";

function focusTextareaSafely(id: string) {
  const el = document.getElementById(id);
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

function parseJsonObject(raw: string, label: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(raw);
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`${label} must be a JSON object`);
  }
  return parsed as Record<string, unknown>;
}

type DiffKind = "added" | "removed" | "changed";

type FormatDiffRow = {
  id: string;
  formatId: string;
  kind: DiffKind;
  seatSummary: { source?: number; target?: number };
  deckSummary: {
    source?: { min: number; max: number; copies: number; seats: number };
    target?: { min: number; max: number; copies: number; seats: number };
  };
  banAddedCount: number;
  banRemovedCount: number;
  banSummaryText: string;
};

type PresetCardDeltaRow = {
  id: string;
  presetId: string;
  cardId: string;
  kind: DiffKind;
  sourceCount: number;
  targetCount: number;
};

function summarizeDeckSectionBounds(f: FormatPolicy): {
  min: number;
  max: number;
  copies: number;
  seats: number;
} {
  const sections = f.deckRules?.sections ?? [];
  let min = 0;
  let max = 0;
  let copies = 0;
  for (const s of sections) {
    min += s.minCards;
    max += s.maxCards;
    copies = Math.max(copies, s.maxCopiesPerCard);
  }
  return { min, max, copies, seats: f.seatCount };
}

function countPresetCards(preset?: PresetDeckSpec): Map<string, number> {
  const counts = new Map<string, number>();
  if (!preset?.deck?.sections) return counts;
  for (const list of Object.values(preset.deck.sections)) {
    if (!Array.isArray(list)) continue;
    for (const cardId of list) {
      counts.set(cardId, (counts.get(cardId) ?? 0) + 1);
    }
  }
  return counts;
}

export function computeCrossPackDiff(
  source: PackDetail,
  target: PackDetail,
): {
  formatDiffs: FormatDiffRow[];
  presetDiffs: PresetCardDeltaRow[];
} {
  const srcFormats = new Map(
    source.manifest.formats.map((f) => [f.formatId, f]),
  );
  const tgtFormats = new Map(
    target.manifest.formats.map((f) => [f.formatId, f]),
  );
  const formatIds = Array.from(
    new Set([...srcFormats.keys(), ...tgtFormats.keys()]),
  ).sort();

  const formatDiffs: FormatDiffRow[] = [];
  for (const formatId of formatIds) {
    const src = srcFormats.get(formatId);
    const tgt = tgtFormats.get(formatId);
    if (!src && tgt) {
      const banKeys = Object.keys(tgt.banlist ?? {}).sort();
      formatDiffs.push({
        id: `fmt:${formatId}`,
        formatId,
        kind: "added",
        seatSummary: { target: tgt.seatCount },
        deckSummary: { target: summarizeDeckSectionBounds(tgt) },
        banAddedCount: banKeys.length,
        banRemovedCount: 0,
        banSummaryText: banKeys.join(", ") || "-",
      });
      continue;
    }
    if (src && !tgt) {
      const banKeys = Object.keys(src.banlist ?? {}).sort();
      formatDiffs.push({
        id: `fmt:${formatId}`,
        formatId,
        kind: "removed",
        seatSummary: { source: src.seatCount },
        deckSummary: { source: summarizeDeckSectionBounds(src) },
        banAddedCount: 0,
        banRemovedCount: banKeys.length,
        banSummaryText: banKeys.join(", ") || "-",
      });
      continue;
    }
    if (!src || !tgt) continue;
    const srcBounds = summarizeDeckSectionBounds(src);
    const tgtBounds = summarizeDeckSectionBounds(tgt);
    const srcBan = src.banlist ?? {};
    const tgtBan = tgt.banlist ?? {};
    const allBanCards = Array.from(
      new Set([...Object.keys(srcBan), ...Object.keys(tgtBan)]),
    ).sort();
    const banChanges: string[] = [];
    let banAddedCount = 0;
    let banRemovedCount = 0;
    for (const cardId of allBanCards) {
      const sVal = srcBan[cardId];
      const tVal = tgtBan[cardId];
      if (sVal === tVal) continue;
      if (sVal === undefined && tVal !== undefined) {
        banAddedCount++;
        banChanges.push(`+${cardId}(${tVal})`);
      } else if (tVal === undefined && sVal !== undefined) {
        banRemovedCount++;
        banChanges.push(`-${cardId}(${sVal})`);
      } else {
        banChanges.push(`${cardId}:${sVal}->${tVal}`);
      }
    }
    const rulesChanged =
      srcBounds.min !== tgtBounds.min ||
      srcBounds.max !== tgtBounds.max ||
      srcBounds.copies !== tgtBounds.copies ||
      srcBounds.seats !== tgtBounds.seats;
    if (rulesChanged || banChanges.length > 0) {
      formatDiffs.push({
        id: `fmt:${formatId}`,
        formatId,
        kind: "changed",
        seatSummary: { source: src.seatCount, target: tgt.seatCount },
        deckSummary: { source: srcBounds, target: tgtBounds },
        banAddedCount,
        banRemovedCount,
        banSummaryText: banChanges.join(", ") || "-",
      });
    }
  }

  const srcPresets = new Map(source.manifest.presets.map((p) => [p.id, p]));
  const tgtPresets = new Map(target.manifest.presets.map((p) => [p.id, p]));
  const presetIds = Array.from(
    new Set([...srcPresets.keys(), ...tgtPresets.keys()]),
  ).sort();

  const presetDiffs: PresetCardDeltaRow[] = [];
  for (const presetId of presetIds) {
    const srcCounts = countPresetCards(srcPresets.get(presetId));
    const tgtCounts = countPresetCards(tgtPresets.get(presetId));
    const cardIds = Array.from(
      new Set([...srcCounts.keys(), ...tgtCounts.keys()]),
    ).sort();
    for (const cardId of cardIds) {
      const sourceCount = srcCounts.get(cardId) ?? 0;
      const targetCount = tgtCounts.get(cardId) ?? 0;
      if (sourceCount === targetCount) continue;
      const kind: DiffKind =
        sourceCount === 0 ? "added" : targetCount === 0 ? "removed" : "changed";
      presetDiffs.push({
        id: `pre:${presetId}:${cardId}`,
        presetId,
        cardId,
        kind,
        sourceCount,
        targetCount,
      });
    }
  }

  return { formatDiffs, presetDiffs };
}

type Props = {
  packs: PackSummary[];
  activePackId: string | null;
  onSelectPack: (packId: string) => void;
  onRefreshPacks: () => void;
  onOpenSettings?: () => void;
};

type SubView = "formats" | "presets" | "board";
const SUBVIEW_ORDER: SubView[] = ["formats", "presets", "board"];

type PackJobConsoleProps = {
  job: JobRecord;
  cancelingJob: boolean;
  onCancelJob: () => void;
  onJobDone: (done: {
    jobId: string;
    status: JobRecord["status"];
    exitCode: number;
  }) => void;
  onStreamError: (err: Error) => void;
  onClipboardError: (msg: string) => void;
};

const PackJobConsole = memo(function PackJobConsole({
  job,
  cancelingJob,
  onCancelJob,
  onJobDone,
  onStreamError,
  onClipboardError,
}: PackJobConsoleProps) {
  const {
    output,
    status,
    reconnectingAttempt,
    streamError,
    isAtBottom,
    isTruncated,
    announcement,
    scrollRef,
    handleScroll,
    jumpToLatest,
    reconnect,
  } = useJobStream({
    job,
    onDone: onJobDone,
    onError: onStreamError,
  });

  const { t } = useI18n();
  const [copyAnnouncement, setCopyAnnouncement] = useState("");
  const displayStatus = status ?? job.status;

  return (
    <div style={{ marginTop: 12 }}>
      <div className="row-between" style={{ marginBottom: 6 }}>
        <div className="row" style={{ gap: 8 }}>
          <h3 className="panel-title" style={{ margin: 0, fontSize: 13 }}>
            {t("packs.job_console")}
          </h3>
          <span className="mono">{job.label}</span>
        </div>
        <div className="row">
          <StreamConsoleHeader
            displayStatus={displayStatus}
            cancelingJob={cancelingJob}
            canCancel
            reconnectingAttempt={reconnectingAttempt}
            streamError={streamError}
            isAtBottom={isAtBottom}
            isTruncated={isTruncated}
            output={output}
            scrollRef={scrollRef}
            onCancelJob={onCancelJob}
            onReconnect={reconnect}
            onJumpToLatest={jumpToLatest}
            onClipboardError={onClipboardError}
            onAnnounce={setCopyAnnouncement}
          />
          <span
            className={`pill ${
              displayStatus === "succeeded"
                ? "ok"
                : displayStatus === "failed"
                  ? "error"
                  : "info"
            }`}
          >
            {displayStatus}
          </span>
        </div>
      </div>
      <div
        className="sr-only"
        role="status"
        aria-live="polite"
        aria-atomic="true"
      >
        {copyAnnouncement || announcement}
      </div>
      <div
        className="console"
        ref={scrollRef}
        onScroll={handleScroll}
        role="log"
        tabIndex={output ? 0 : -1}
        aria-label={t("packs.job_output_aria")}
        aria-live="off"
        aria-busy={displayStatus === "running"}
      >
        {output}
      </div>
    </div>
  );
});

export function PacksTab({
  packs,
  activePackId,
  onSelectPack,
  onRefreshPacks,
  onOpenSettings,
}: Props) {
  const { locale, t } = useI18n();
  const [saving, setSaving] = useState(false);
  const [validating, setValidating] = useState(false);
  const [startingJob, setStartingJob] = useState(false);
  const [cancelingJob, setCancelingJob] = useState(false);
  const [unmountingDir, setUnmountingDir] = useState<string | null>(null);
  const [trustingPackId, setTrustingPackId] = useState<string | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [detail, setDetail] = useState<PackDetail | null>(null);
  const [subView, setSubView] = useState<SubView>("formats");
  const [selectedFormatId, setSelectedFormatId] = useState<string>("");
  const [formatJson, setFormatJson] = useState<string>("");
  const [selectedPresetId, setSelectedPresetId] = useState<string>("");
  const [presetJson, setPresetJson] = useState<string>("");
  const [boardJson, setBoardJson] = useState<string>("");
  const [banCardId, setBanCardId] = useState("");
  const [banLimit, setBanLimit] = useState("0");
  const [validateResult, setValidateResult] = useState<{
    legal: boolean;
    errors: Array<{ code: string; message: string; path?: string }>;
  } | null>(null);
  const [message, setMessage] = useState<BannerState | null>(null);
  const [errorRetry, setErrorRetry] = useState<(() => void) | null>(null);
  const [retryPackId, setRetryPackId] = useState<string | null>(null);
  const [statusAnnouncement, setStatusAnnouncement] = useState("");
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [activeJob, setActiveJob] = useState<JobRecord | null>(null);
  const [focusedPackId, setFocusedPackId] = useState<string | null>(
    activePackId,
  );
  const [focusedPresetKey, setFocusedPresetKey] = useState<string | null>(null);
  const [packPage, setPackPage] = useState(0);
  const [presetPage, setPresetPage] = useState(0);
  const [pendingSwitchConfirm, setPendingSwitchConfirm] = useState<{
    kind: "format" | "preset" | "board" | "pack";
    nextId: string;
    currentId: string;
  } | null>(null);
  const [comparePackId, setComparePackId] = useState("");
  const [compareDetail, setCompareDetail] = useState<PackDetail | null>(null);
  const [loadingCompare, setLoadingCompare] = useState(false);
  const compareAbortRef = useRef<AbortController | null>(null);
  const packRowRefs = useRef<Array<HTMLTableRowElement | null>>([]);
  const presetRowRefs = useRef<Array<HTMLTableRowElement | null>>([]);
  const stageAllBtnRef = useRef<HTMLButtonElement | null>(null);
  const pendingUnmountFocusRef = useRef<string | null>(null);

  const packTotalPages = Math.max(1, Math.ceil(packs.length / PACK_PAGE_SIZE));
  const safePackPage = Math.min(packPage, packTotalPages - 1);
  const pagedPacks = packs.slice(
    safePackPage * PACK_PAGE_SIZE,
    (safePackPage + 1) * PACK_PAGE_SIZE,
  );
  const presetValidations = detail?.presetValidations ?? [];
  const presetTotalPages = Math.max(
    1,
    Math.ceil(presetValidations.length / PRESET_PAGE_SIZE),
  );
  const safePresetPage = Math.min(presetPage, presetTotalPages - 1);
  const pagedPresets = presetValidations.slice(
    safePresetPage * PRESET_PAGE_SIZE,
    (safePresetPage + 1) * PRESET_PAGE_SIZE,
  );

  useEffect(() => {
    packRowRefs.current.length = pagedPacks.length;
    const pendingPackId = pendingUnmountFocusRef.current;
    if (pendingPackId !== null) {
      pendingUnmountFocusRef.current = null;
      const targetIdx = pagedPacks.findIndex((p) => p.packId === pendingPackId);
      if (targetIdx >= 0) {
        setFocusedPackId(pendingPackId);
        packRowRefs.current[targetIdx]?.focus();
      } else {
        stageAllBtnRef.current?.focus();
      }
    }
  }, [pagedPacks]);

  useEffect(() => {
    presetRowRefs.current.length = pagedPresets.length;
  }, [pagedPresets.length]);

  const mountedRef = useRef(true);
  const loadAbortRef = useRef<AbortController | null>(null);
  const loadGenRef = useRef(0);
  const jobGenRef = useRef(0);
  const activePackRef = useRef(activePackId);
  activePackRef.current = activePackId;
  const syncedPackRef = useRef<string | null>(null);
  const formatDirty = useRef(false);
  const presetDirty = useRef(false);
  const boardDirty = useRef(false);
  const loadDetail = useCallback(async (packId: string) => {
    if (activePackRef.current !== packId) return;
    loadAbortRef.current?.abort();
    const controller = new AbortController();
    loadAbortRef.current = controller;
    const gen = ++loadGenRef.current;
    const stale = () =>
      controller.signal.aborted ||
      gen !== loadGenRef.current ||
      activePackRef.current !== packId;
    setMessage(null);
    setErrorRetry(null);
    setRetryPackId(null);
    setValidateResult(null);
    setLoadingDetail(true);
    try {
      const d = await studioApi.getPackDetail(packId, controller.signal);
      if (stale()) return;
      setDetail(d);
    } catch (err) {
      if (stale() || isAbortError(err)) return;
      setErrorRetry(() => () => void loadDetail(packId));
      setRetryPackId(packId);
      setMessage({
        kind: "error",
        text: err instanceof Error ? err.message : String(err),
        error: err,
      });
    } finally {
      if (
        mountedRef.current &&
        gen === loadGenRef.current &&
        activePackRef.current === packId
      ) {
        setLoadingDetail(false);
      }
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    activePackRef.current = activePackId;
    setFocusedPackId(activePackId ?? packs[0]?.packId ?? null);
    setFocusedPresetKey(null);
    setFieldErrors({});
    syncedPackRef.current = null;
    formatDirty.current = false;
    presetDirty.current = false;
    boardDirty.current = false;
    setDetail(null);
    setSelectedFormatId("");
    setFormatJson("");
    setSelectedPresetId("");
    setPresetJson("");
    setBoardJson("");
    setValidateResult(null);
    setMessage(null);
    setErrorRetry(null);
    setRetryPackId(null);
    setActiveJob(null);
    if (activePackId) void loadDetail(activePackId);
    return () => {
      mountedRef.current = false;
      activePackRef.current = null;
      loadGenRef.current++;
      jobGenRef.current++;
      loadAbortRef.current?.abort();
      compareAbortRef.current?.abort();
    };
  }, [activePackId, loadDetail]);

  useEffect(() => {
    if (!detail || detail.summary.packId !== activePackId) return;
    const same = syncedPackRef.current === activePackId;
    syncedPackRef.current = activePackId;
    const { formats, presets } = detail.manifest;
    const format = same
      ? formats.find((f) => f.formatId === selectedFormatId)
      : undefined;
    const preset = same
      ? presets.find((p) => p.id === selectedPresetId)
      : undefined;
    if (!format || !formatDirty.current) {
      const next = format ?? formats[0];
      setSelectedFormatId(next?.formatId ?? "");
      setFormatJson(next ? JSON.stringify(next, null, 2) : "");
      formatDirty.current = false;
    }
    if (!preset || !presetDirty.current) {
      const next = preset ?? presets[0];
      setSelectedPresetId(next?.id ?? "");
      setPresetJson(next ? JSON.stringify(next, null, 2) : "");
      presetDirty.current = false;
    }
    if (!same || !boardDirty.current) {
      setBoardJson(JSON.stringify(detail.board, null, 2));
      boardDirty.current = false;
    }
  }, [detail, activePackId]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (formatDirty.current || presetDirty.current || boardDirty.current) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, []);

  const resolveDiagnosticTarget = useCallback((rawPath?: string) => {
    const p = (rawPath ?? "").toLowerCase();
    if (p.includes("/format") || p.startsWith("format")) {
      return {
        subView: "formats" as SubView,
        textareaId: "pack-format-json",
        labelKey: "packs.diag.target_formats" as const,
      };
    }
    if (p.includes("/board") || p.startsWith("board")) {
      return {
        subView: "board" as SubView,
        textareaId: "pack-board-json",
        labelKey: "packs.diag.target_board" as const,
      };
    }
    return {
      subView: "presets" as SubView,
      textareaId: "pack-preset-json",
      labelKey: "packs.diag.target_presets" as const,
    };
  }, []);

  const jumpToDiagnosticTarget = useCallback(
    (targetSubView: SubView, textareaId: string) => {
      setSubView(targetSubView);
      const focusTarget = () => focusTextareaSafely(textareaId);
      if (typeof window !== "undefined" && window.requestAnimationFrame) {
        window.requestAnimationFrame(focusTarget);
      } else {
        focusTarget();
      }
    },
    [],
  );

  const handleRequestSelectPack = useCallback(
    (nextPackId: string) => {
      if (
        nextPackId !== activePackId &&
        (formatDirty.current || presetDirty.current || boardDirty.current)
      ) {
        setPendingSwitchConfirm({
          kind: "pack",
          nextId: nextPackId,
          currentId: activePackId ?? "",
        });
        return;
      }
      setPendingSwitchConfirm(null);
      onSelectPack(nextPackId);
    },
    [activePackId, onSelectPack],
  );

  const handleRequestSubView = useCallback(
    (nextSubView: SubView) => {
      if (
        subView === "board" &&
        nextSubView !== "board" &&
        boardDirty.current
      ) {
        setPendingSwitchConfirm({
          kind: "board",
          nextId: nextSubView,
          currentId: "board",
        });
        return;
      }
      setPendingSwitchConfirm(null);
      setSubView(nextSubView);
    },
    [subView],
  );

  const jobBusy = startingJob || activeJob?.status === "running";

  const runPackJob = async (task: string, packId?: string) => {
    if (jobBusy) return;
    const gen = ++jobGenRef.current;
    const stale = () =>
      gen !== jobGenRef.current || activePackRef.current !== activePackId;
    setMessage(null);
    setErrorRetry(null);
    setRetryPackId(null);
    setStartingJob(true);
    try {
      const job = await studioApi.runDoctorTask(task, packId);
      if (stale()) return;
      setActiveJob(job);
    } catch (err) {
      if (!stale()) {
        setErrorRetry(() => () => void runPackJob(task, packId));
        setRetryPackId(packId ?? activePackId ?? null);
        setMessage({
          kind: "error",
          text: err instanceof Error ? err.message : String(err),
          error: err,
        });
      }
    } finally {
      if (mountedRef.current && gen === jobGenRef.current)
        setStartingJob(false);
    }
  };

  const handlePackJobDone = useCallback(
    (done: {
      jobId: string;
      status: JobRecord["status"];
      exitCode: number;
    }) => {
      setActiveJob((prev) =>
        prev?.jobId === done.jobId
          ? { ...prev, status: done.status, exitCode: done.exitCode }
          : prev,
      );
      onRefreshPacks();
      if (activePackRef.current) void loadDetail(activePackRef.current);
    },
    [onRefreshPacks, loadDetail],
  );

  const handlePackStreamError = useCallback((err: Error) => {
    setMessage({ kind: "error", text: err.message, error: err });
  }, []);

  const handleCancelPackJob = useCallback(async () => {
    if (!activeJob || cancelingJob) return;
    setCancelingJob(true);
    try {
      const job = await studioApi.cancelJob(activeJob.jobId);
      if (mountedRef.current) {
        setActiveJob((prev) =>
          prev?.jobId === job.jobId && prev.status === "running" ? job : prev,
        );
      }
    } catch (err) {
      if (mountedRef.current) {
        setMessage({
          kind: "error",
          text: err instanceof Error ? err.message : String(err),
          error: err,
        });
      }
    } finally {
      if (mountedRef.current) setCancelingJob(false);
    }
  }, [activeJob, cancelingJob]);
  const applySelectFormat = (formatId: string) => {
    formatDirty.current = false;
    setSelectedFormatId(formatId);
    const found = detail?.manifest.formats.find((f) => f.formatId === formatId);
    setFormatJson(found ? JSON.stringify(found, null, 2) : "");
  };

  const handleSelectFormat = (formatId: string) => {
    if (formatId !== selectedFormatId && formatDirty.current) {
      setPendingSwitchConfirm({
        kind: "format",
        nextId: formatId,
        currentId: selectedFormatId,
      });
      return;
    }
    setPendingSwitchConfirm(null);
    applySelectFormat(formatId);
  };

  const handleApplyBanEntry = () => {
    if (!banCardId.trim()) return;
    try {
      const parsed = parseJsonObject(formatJson, "Format JSON") as FormatPolicy;
      const limit = Number.parseInt(banLimit, 10);
      const nextBanlist = { ...(parsed.banlist ?? {}) };
      if (Number.isNaN(limit) || limit < 0) {
        delete nextBanlist[banCardId.trim()];
      } else {
        nextBanlist[banCardId.trim()] = limit;
      }
      parsed.banlist = nextBanlist;
      formatDirty.current = true;
      setFormatJson(JSON.stringify(parsed, null, 2));
      setBanCardId("");
    } catch (err) {
      const rawErr = err instanceof Error ? err.message : String(err);
      const msg = t("packs.format.invalid_json", { error: rawErr });
      setFieldErrors((prev) => ({ ...prev, formatJson: msg }));
      setMessage({
        kind: "error",
        text: msg,
        error: err,
      });
      focusTextareaSafely("pack-format-json");
    }
  };

  const handleSaveFormat = async () => {
    if (!detail || saving || detail.summary.writable === false) return;
    const targetPackId = detail.summary.packId;
    setSaving(true);
    setMessage(null);
    setFieldErrors((prev) => {
      const { formatJson: _, ...rest } = prev;
      return rest;
    });
    try {
      const edited = parseJsonObject(formatJson, "Format JSON") as FormatPolicy;
      const nextFormats = detail.manifest.formats.map((f) =>
        f.formatId === selectedFormatId ? edited : f,
      );
      if (!nextFormats.some((f) => f.formatId === edited.formatId)) {
        nextFormats.push(edited);
      }
      const updated = await studioApi.updateManifest(targetPackId, {
        formats: nextFormats,
      });
      if (!mountedRef.current || activePackRef.current !== targetPackId) return;
      loadGenRef.current++;
      loadAbortRef.current?.abort();
      setLoadingDetail(false);
      setDetail(updated);
      formatDirty.current = false;
      setSelectedFormatId(edited.formatId);
      setFormatJson(JSON.stringify(edited, null, 2));
      setMessage({
        kind: "ok",
        text: t("packs.format.saved_banner", { formatId: edited.formatId }),
      });
      setStatusAnnouncement(
        t("packs.announced.saved_format", { formatId: edited.formatId }),
      );
      onRefreshPacks();
    } catch (err) {
      if (mountedRef.current && activePackRef.current === targetPackId) {
        const msg = err instanceof Error ? err.message : String(err);
        if (err instanceof SyntaxError || msg.includes("Format JSON")) {
          setFieldErrors((prev) => ({ ...prev, formatJson: msg }));
          focusTextareaSafely("pack-format-json");
        }
        setErrorRetry(() => () => void handleSaveFormat());
        setRetryPackId(targetPackId);
        setMessage({
          kind: "error",
          text: msg,
          error: err,
        });
      }
    } finally {
      if (mountedRef.current) setSaving(false);
    }
  };

  const applySelectPreset = (presetId: string) => {
    presetDirty.current = false;
    setSelectedPresetId(presetId);
    setValidateResult(null);
    setFieldErrors((prev) => {
      const { presetJson: _, ...rest } = prev;
      return rest;
    });
    const found = detail?.manifest.presets.find((p) => p.id === presetId);
    setPresetJson(found ? JSON.stringify(found, null, 2) : "");
  };

  const handleSelectPreset = (presetId: string) => {
    if (presetId !== selectedPresetId && presetDirty.current) {
      setPendingSwitchConfirm({
        kind: "preset",
        nextId: presetId,
        currentId: selectedPresetId,
      });
      return;
    }
    setPendingSwitchConfirm(null);
    applySelectPreset(presetId);
  };

  const handleSavePreset = async () => {
    if (!detail || saving || detail.summary.writable === false) return;
    const targetPackId = detail.summary.packId;
    setSaving(true);
    setMessage(null);
    setFieldErrors((prev) => {
      const { presetJson: _, ...rest } = prev;
      return rest;
    });
    try {
      const edited = parseJsonObject(
        presetJson,
        "Preset JSON",
      ) as PresetDeckSpec;
      const nextPresets = detail.manifest.presets.map((p) =>
        p.id === selectedPresetId ? edited : p,
      );
      if (!nextPresets.some((p) => p.id === edited.id)) {
        nextPresets.push(edited);
      }
      const updated = await studioApi.updateManifest(targetPackId, {
        presets: nextPresets,
      });
      if (!mountedRef.current || activePackRef.current !== targetPackId) return;
      loadGenRef.current++;
      loadAbortRef.current?.abort();
      setLoadingDetail(false);
      setDetail(updated);
      presetDirty.current = false;
      setSelectedPresetId(edited.id);
      setPresetJson(JSON.stringify(edited, null, 2));
      setMessage({
        kind: "ok",
        text: `Saved preset '${edited.id}' to manifest.json.`,
      });
      onRefreshPacks();
    } catch (err) {
      if (mountedRef.current && activePackRef.current === targetPackId) {
        const msg = err instanceof Error ? err.message : String(err);
        if (err instanceof SyntaxError || msg.includes("Preset JSON")) {
          setFieldErrors((prev) => ({ ...prev, presetJson: msg }));
          focusTextareaSafely("pack-preset-json");
        }
        setMessage({
          kind: "error",
          text: msg,
          error: err,
        });
      }
    } finally {
      if (mountedRef.current) setSaving(false);
    }
  };

  const handleValidateEditedPreset = async () => {
    if (!detail || validating) return;
    const targetPackId = detail.summary.packId;
    setMessage(null);
    setValidateResult(null);
    setFieldErrors((prev) => {
      const { presetJson: _, ...rest } = prev;
      return rest;
    });
    setValidating(true);
    try {
      const edited = parseJsonObject(
        presetJson,
        "Preset JSON",
      ) as PresetDeckSpec;
      const fmtId =
        (Array.isArray(edited.formatIds) ? edited.formatIds[0] : undefined) ??
        detail.manifest.formats[0]?.formatId ??
        "";
      const res = await studioApi.validateDeck(
        targetPackId,
        fmtId,
        edited.deck as DeckSubmission,
      );
      if (!mountedRef.current || activePackRef.current !== targetPackId) return;
      setValidateResult(res);
      setStatusAnnouncement(
        t("packs.announced.validated_presets", {
          legal: res.legal ? 1 : 0,
          total: 1,
        }),
      );
    } catch (err) {
      if (mountedRef.current && activePackRef.current === targetPackId) {
        const msg = err instanceof Error ? err.message : String(err);
        if (err instanceof SyntaxError || msg.includes("Preset JSON")) {
          setFieldErrors((prev) => ({ ...prev, presetJson: msg }));
          focusTextareaSafely("pack-preset-json");
        }
        setErrorRetry(() => () => void handleValidateEditedPreset());
        setRetryPackId(targetPackId);
        setMessage({
          kind: "error",
          text: msg,
          error: err,
        });
      }
    } finally {
      if (mountedRef.current) setValidating(false);
    }
  };

  const handleValidateActivePreset = async () => {
    if (!detail || validating) return;
    const activePreset = detail.manifest.presets.find(
      (p) => p.id === selectedPresetId,
    );
    if (!activePreset) {
      await handleValidateEditedPreset();
      return;
    }
    const targetPackId = detail.summary.packId;
    setMessage(null);
    setValidateResult(null);
    setFieldErrors((prev) => {
      const { presetJson: _, ...rest } = prev;
      return rest;
    });
    setValidating(true);
    try {
      const fmtId =
        activePreset.formatIds[0] ?? detail.manifest.formats[0]?.formatId ?? "";
      const res = await studioApi.validateDeck(
        targetPackId,
        fmtId,
        activePreset.deck,
      );
      if (!mountedRef.current || activePackRef.current !== targetPackId) return;
      setValidateResult(res);
      setStatusAnnouncement(
        t("packs.announced.validated_presets", {
          legal: res.legal ? 1 : 0,
          total: 1,
        }),
      );
    } catch (err) {
      if (mountedRef.current && activePackRef.current === targetPackId) {
        const msg = err instanceof Error ? err.message : String(err);
        setErrorRetry(() => () => void handleValidateActivePreset());
        setRetryPackId(targetPackId);
        setMessage({
          kind: "error",
          text: msg,
          error: err,
        });
      }
    } finally {
      if (mountedRef.current) setValidating(false);
    }
  };

  const handleSaveBoard = async () => {
    if (!detail || detail.summary.writable === false) return;
    const targetPackId = detail.summary.packId;
    setSaving(true);
    setMessage(null);
    setFieldErrors((prev) => {
      const { boardJson: _, ...rest } = prev;
      return rest;
    });
    try {
      const parsed = parseJsonObject(boardJson, "Board JSON");
      const updated = await studioApi.updateBoard(targetPackId, parsed);
      if (!mountedRef.current || activePackRef.current !== targetPackId) return;
      loadGenRef.current++;
      loadAbortRef.current?.abort();
      setLoadingDetail(false);
      setDetail(updated);
      boardDirty.current = false;
      setBoardJson(JSON.stringify(updated.board, null, 2));
      setMessage({
        kind: "ok",
        text: t("packs.board.saved_banner", {
          count: updated.board.cardZones.length,
          file: updated.manifest.boardFile,
        }),
      });
      setStatusAnnouncement(t("packs.announced.saved_board"));
      onRefreshPacks();
    } catch (err) {
      if (mountedRef.current && activePackRef.current === targetPackId) {
        const msg = err instanceof Error ? err.message : String(err);
        if (err instanceof SyntaxError || msg.includes("Board JSON")) {
          setFieldErrors((prev) => ({ ...prev, boardJson: msg }));
          focusTextareaSafely("pack-board-json");
        }
        setErrorRetry(() => () => void handleSaveBoard());
        setRetryPackId(targetPackId);
        setMessage({
          kind: "error",
          text: msg,
          error: err,
        });
      }
    } finally {
      if (mountedRef.current) setSaving(false);
    }
  };

  const handleUnmount = async (packDir: string, targetPackId: string) => {
    if (unmountingDir !== null) return;
    setMessage(null);
    setUnmountingDir(packDir);
    const idx = packs.findIndex((p) => p.packId === targetPackId);
    const fallbackPack =
      idx >= 0 ? (packs[idx + 1] ?? packs[idx - 1] ?? null) : null;
    try {
      await studioApi.unmountPack(packDir);
      if (mountedRef.current) {
        pendingUnmountFocusRef.current = fallbackPack?.packId ?? "";
        setStatusAnnouncement(
          t("packs.announced.unmounted", { packId: targetPackId }),
        );
        onRefreshPacks();
      }
    } catch (err) {
      if (mountedRef.current) {
        pendingUnmountFocusRef.current = null;
        setMessage({
          kind: "error",
          text: err instanceof Error ? err.message : String(err),
          error: err,
        });
      }
    } finally {
      if (mountedRef.current) setUnmountingDir(null);
    }
  };

  const effectiveFocusedPackId =
    focusedPackId && packs.some((p) => p.packId === focusedPackId)
      ? focusedPackId
      : (activePackId ?? packs[0]?.packId ?? null);

  const effectiveFocusedPresetKey =
    focusedPresetKey &&
    detail?.presetValidations.some(
      (pv) => `${pv.presetId}:${pv.formatId}` === focusedPresetKey,
    )
      ? focusedPresetKey
      : detail?.presetValidations[0]
        ? `${detail.presetValidations[0].presetId}:${detail.presetValidations[0].formatId}`
        : null;

  const handleTrustFromBanner = async (targetPackId: string) => {
    if (trustingPackId !== null) return;
    setTrustingPackId(targetPackId);
    try {
      await studioApi.setPackTrust(targetPackId, true);
      if (mountedRef.current) {
        setMessage(null);
        setErrorRetry(null);
        setRetryPackId(null);
        onRefreshPacks();
        if (activePackRef.current) void loadDetail(activePackRef.current);
      }
    } catch (err) {
      if (mountedRef.current) {
        setMessage({
          kind: "error",
          text: err instanceof Error ? err.message : String(err),
          error: err,
        });
      }
    } finally {
      if (mountedRef.current) setTrustingPackId(null);
    }
  };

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
      {message && (
        <ErrorBanner
          banner={message}
          onDismiss={() => {
            setMessage(null);
            setErrorRetry(null);
            setRetryPackId(null);
          }}
          onRetry={
            errorRetry ??
            (message.kind === "error" && activePackId && !detail
              ? () => void loadDetail(activePackId)
              : undefined)
          }
          onTrustPack={
            retryPackId
              ? () => void handleTrustFromBanner(retryPackId)
              : undefined
          }
          onOpenSettings={onOpenSettings}
        />
      )}

      <div className="panel">
        <div className="panel-header">
          <div>
            <h2 className="panel-title">
              {t("packs.mounted_title", { count: packs.length })}
            </h2>
            <div className="muted">{t("packs.subtitle")}</div>
          </div>
          <button
            ref={stageAllBtnRef}
            type="button"
            className="ok"
            aria-disabled={jobBusy || packs.length === 0}
            onClick={() => {
              if (!jobBusy && packs.length > 0) void runPackJob("stage:packs");
            }}
          >
            {t("packs.stage_all")}
          </button>
        </div>

        <div className="table-wrap">
          <table
            aria-label={t("packs.table_aria")}
            aria-rowcount={packs.length}
          >
            <thead>
              <tr>
                <th scope="col">{t("packs.th.pack")}</th>
                <th scope="col">{t("packs.th.source")}</th>
                <th scope="col">{t("packs.th.counts")}</th>
                <th scope="col">{t("packs.th.compat")}</th>
                <th scope="col">{t("packs.th.dist")}</th>
                <th scope="col">{t("packs.th.actions")}</th>
              </tr>
            </thead>
            <tbody>
              {pagedPacks.map((p, idx) => (
                <tr
                  key={p.packId}
                  ref={(el) => {
                    packRowRefs.current[idx] = el;
                  }}
                  aria-rowindex={safePackPage * PACK_PAGE_SIZE + idx + 1}
                  tabIndex={p.packId === effectiveFocusedPackId ? 0 : -1}
                  aria-selected={p.packId === activePackId}
                  className={`selectable ${p.packId === activePackId ? "selected" : ""}`}
                  onFocus={() => setFocusedPackId(p.packId)}
                  onClick={() => {
                    setFocusedPackId(p.packId);
                    handleRequestSelectPack(p.packId);
                  }}
                  onKeyDown={(e) => {
                    if (e.target !== e.currentTarget) return;
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      handleRequestSelectPack(p.packId);
                      return;
                    }
                    let nextIdx = -1;
                    if (e.key === "ArrowDown") {
                      nextIdx = Math.min(pagedPacks.length - 1, idx + 1);
                    } else if (e.key === "ArrowUp") {
                      nextIdx = Math.max(0, idx - 1);
                    } else if (e.key === "Home") {
                      nextIdx = 0;
                    } else if (e.key === "End") {
                      nextIdx = pagedPacks.length - 1;
                    }
                    if (nextIdx >= 0 && pagedPacks[nextIdx]) {
                      e.preventDefault();
                      setFocusedPackId(pagedPacks[nextIdx]!.packId);
                      const rowEl = packRowRefs.current[nextIdx];
                      rowEl?.focus();
                      rowEl?.scrollIntoView?.({ block: "nearest" });
                    }
                  }}
                >
                  <td>
                    <div style={{ fontWeight: 650 }}>
                      {resolveLocalizedText(p.name, locale)}{" "}
                      <span className="muted mono">({p.packId})</span>
                    </div>
                    <div className="muted mono">v{p.packVersion}</div>
                    <div className="row" style={{ gap: 6, marginTop: 4 }}>
                      <span
                        className={p.trust.trusted ? "pill ok" : "pill warn"}
                      >
                        {p.trust.trusted
                          ? t("common.trusted")
                          : t("common.untrusted")}
                      </span>
                      {p.writable === false && (
                        <span className="pill warn">
                          {t("common.read_only")}
                        </span>
                      )}
                      <button
                        type="button"
                        className="sm"
                        aria-label={`${p.trust.trusted ? t("common.revoke_trust") : t("common.trust_scripts")} ${p.packId}`}
                        aria-disabled={trustingPackId !== null}
                        onClick={async (e) => {
                          e.stopPropagation();
                          if (trustingPackId !== null) return;
                          setTrustingPackId(p.packId);
                          try {
                            await studioApi.setPackTrust(
                              p.packId,
                              !p.trust.trusted,
                            );
                            if (mountedRef.current) onRefreshPacks();
                          } catch (err) {
                            if (mountedRef.current)
                              setMessage({
                                kind: "error",
                                text:
                                  err instanceof Error
                                    ? err.message
                                    : String(err),
                                error: err,
                              });
                          } finally {
                            if (mountedRef.current) setTrustingPackId(null);
                          }
                        }}
                      >
                        {trustingPackId === p.packId
                          ? t("common.updating")
                          : p.trust.trusted
                            ? t("common.revoke_trust")
                            : t("common.trust_scripts")}
                      </button>
                    </div>
                    {p.studioConfigError && (
                      <div
                        className="banner warn"
                        role="status"
                        style={{ marginTop: 6 }}
                      >
                        {p.studioConfigError}
                      </div>
                    )}
                    {p.loadError && (
                      <div
                        className="banner error"
                        role="alert"
                        style={{ marginTop: 6 }}
                      >
                        {p.loadError}
                      </div>
                    )}
                  </td>
                  <td>
                    <span className="pill">{p.source}</span>
                  </td>
                  <td>
                    {t("packs.counts_summary", {
                      cards: p.cardCount,
                      formats: p.formatCount,
                      presets: p.presetCount,
                    })}
                  </td>
                  <td>
                    <span className={`pill ${p.compat.ok ? "ok" : "error"}`}>
                      {p.compat.ok
                        ? t("packs.compat.ok")
                        : t("packs.compat.mismatch")}
                    </span>
                  </td>
                  <td>
                    <span
                      className={`pill ${
                        p.distFreshness === "fresh"
                          ? "ok"
                          : p.distFreshness === "stale"
                            ? "warn"
                            : "error"
                      }`}
                    >
                      {p.distFreshness}
                    </span>
                  </td>
                  <td onClick={(e) => e.stopPropagation()}>
                    <div className="row">
                      <button
                        type="button"
                        className="sm primary"
                        aria-label={t("packs.aria.build_pack", {
                          packId: p.packId,
                        })}
                        aria-disabled={
                          !p.trust.trusted || jobBusy || p.writable === false
                        }
                        title={
                          p.writable === false
                            ? t("packs.readonly_hint")
                            : !p.trust.trusted
                              ? "Trust pack scripts before running commands"
                              : jobBusy
                                ? "Wait for the active job to finish"
                                : "Build pack"
                        }
                        onClick={() => {
                          if (
                            p.trust.trusted &&
                            !jobBusy &&
                            p.writable !== false
                          ) {
                            void runPackJob("pack:build", p.packId);
                          }
                        }}
                      >
                        {t("packs.btn.build")}
                      </button>
                      <button
                        type="button"
                        className="sm"
                        aria-label={t("packs.aria.test_pack", {
                          packId: p.packId,
                        })}
                        aria-disabled={!p.trust.trusted || jobBusy}
                        title={
                          !p.trust.trusted
                            ? "Trust pack scripts before running commands"
                            : jobBusy
                              ? "Wait for the active job to finish"
                              : "Run pack tests"
                        }
                        onClick={() => {
                          if (p.trust.trusted && !jobBusy) {
                            void runPackJob("pack:test", p.packId);
                          }
                        }}
                      >
                        {t("packs.btn.test")}
                      </button>
                      {p.source === "mounted" && (
                        <button
                          type="button"
                          className="sm danger"
                          aria-label={t("packs.aria.unmount_pack", {
                            packId: p.packId,
                          })}
                          aria-disabled={unmountingDir !== null}
                          onClick={() => {
                            if (unmountingDir === null)
                              void handleUnmount(p.packDir, p.packId);
                          }}
                        >
                          {unmountingDir === p.packDir
                            ? t("packs.btn.unmounting")
                            : t("packs.btn.unmount")}
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
              {packs.length === 0 && (
                <tr>
                  <td colSpan={6} className="muted">
                    {t("packs.empty_packs")}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        {packTotalPages > 1 && (
          <nav
            className="row-between muted"
            aria-label={t("packs.pagination.nav_aria")}
            style={{ fontSize: 12 }}
          >
            <div className="row" style={{ gap: 6 }}>
              <button
                type="button"
                className="sm"
                aria-disabled={safePackPage === 0}
                onClick={() => {
                  if (safePackPage > 0) setPackPage(safePackPage - 1);
                }}
              >
                {t("packs.pagination.prev")}
              </button>
              <button
                type="button"
                className="sm"
                aria-disabled={safePackPage + 1 >= packTotalPages}
                onClick={() => {
                  if (safePackPage + 1 < packTotalPages)
                    setPackPage(safePackPage + 1);
                }}
              >
                {t("packs.pagination.next")}
              </button>
            </div>
            <span className="pill mono">
              {t("packs.pagination.page_status", {
                page: safePackPage + 1,
                total: packTotalPages,
              })}
            </span>
          </nav>
        )}

        {activeJob && (
          <PackJobConsole
            job={activeJob}
            cancelingJob={cancelingJob}
            onCancelJob={() => void handleCancelPackJob()}
            onJobDone={handlePackJobDone}
            onStreamError={handlePackStreamError}
            onClipboardError={(msg) => {
              setErrorRetry(null);
              setRetryPackId(null);
              setMessage({ kind: "error", text: msg });
            }}
          />
        )}
      </div>

      {loadingDetail && !detail && activePackId && (
        <div className="panel muted" role="status" aria-live="polite">
          {t("packs.loading_detail", { packId: activePackId })}
        </div>
      )}

      {detail &&
        (() => {
          const readOnly = detail.summary.writable === false;
          return (
            <fieldset
              aria-busy={saving}
              className="panel"
              style={{ minWidth: 0, margin: 0 }}
            >
              <div className="panel-header">
                <div>
                  <h3 className="panel-title">
                    {resolveLocalizedText(detail.manifest.name, locale)} &mdash;{" "}
                    <span className="mono">{detail.summary.packId}</span>
                  </h3>
                  <div className="muted mono">{detail.summary.packDir}</div>
                </div>
                <div className="row">
                  {readOnly && (
                    <span className="pill warn">{t("common.read_only")}</span>
                  )}
                  <span className="pill info">
                    {t("packs.asset_ns", { ns: detail.summary.assetNamespace })}
                  </span>
                  <span className="pill">
                    {t("packs.locales", {
                      locales: detail.manifest.locales.join(", "),
                    })}
                  </span>
                </div>
              </div>

              {readOnly && (
                <div
                  className="banner warn"
                  role="status"
                  aria-live="polite"
                  style={{ marginBottom: 12 }}
                >
                  {t("packs.readonly_banner")}
                </div>
              )}

              {pendingSwitchConfirm?.kind === "pack" && (
                <div
                  className="banner warn row-between"
                  role="alertdialog"
                  aria-label={t("packs.dirty.pack_confirm", {
                    packId: pendingSwitchConfirm.currentId,
                  })}
                  style={{ marginBottom: 12 }}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") {
                      e.preventDefault();
                      setPendingSwitchConfirm(null);
                    }
                  }}
                >
                  <span>
                    {t("packs.dirty.pack_confirm", {
                      packId: pendingSwitchConfirm.currentId,
                    })}
                  </span>
                  <div className="row" style={{ gap: 6 }}>
                    <button
                      type="button"
                      className="sm"
                      autoFocus
                      onClick={() => setPendingSwitchConfirm(null)}
                    >
                      {t("packs.dirty.stay_btn")}
                    </button>
                    <button
                      type="button"
                      className="sm danger"
                      onClick={() => {
                        const nextPackId = pendingSwitchConfirm.nextId;
                        setPendingSwitchConfirm(null);
                        formatDirty.current = false;
                        presetDirty.current = false;
                        boardDirty.current = false;
                        onSelectPack(nextPackId);
                      }}
                    >
                      {t("packs.dirty.discard_btn")}
                    </button>
                  </div>
                </div>
              )}

              <div
                className="subtabs"
                role="tablist"
                aria-label={t("packs.subtab_list_aria")}
                onKeyDown={(e) => {
                  const idx = SUBVIEW_ORDER.indexOf(subView);
                  let nextIdx = -1;
                  if (e.key === "ArrowRight")
                    nextIdx = (idx + 1) % SUBVIEW_ORDER.length;
                  else if (e.key === "ArrowLeft")
                    nextIdx =
                      (idx - 1 + SUBVIEW_ORDER.length) % SUBVIEW_ORDER.length;
                  else if (e.key === "Home") nextIdx = 0;
                  else if (e.key === "End") nextIdx = SUBVIEW_ORDER.length - 1;
                  if (nextIdx >= 0) {
                    e.preventDefault();
                    const nextView = SUBVIEW_ORDER[nextIdx]!;
                    handleRequestSubView(nextView);
                    if (subView !== "board" || !boardDirty.current) {
                      document
                        .getElementById(`pack-subtab-${nextView}`)
                        ?.focus();
                    }
                  }
                }}
              >
                <button
                  type="button"
                  id="pack-subtab-formats"
                  role="tab"
                  aria-selected={subView === "formats"}
                  aria-controls="pack-subpanel-formats"
                  tabIndex={subView === "formats" ? 0 : -1}
                  className={`subtab ${subView === "formats" ? "active" : ""}`}
                  onClick={() => handleRequestSubView("formats")}
                >
                  {t("packs.subtab_label.formats", {
                    count: detail.manifest.formats.length,
                  })}
                </button>
                <button
                  type="button"
                  id="pack-subtab-presets"
                  role="tab"
                  aria-selected={subView === "presets"}
                  aria-controls="pack-subpanel-presets"
                  tabIndex={subView === "presets" ? 0 : -1}
                  className={`subtab ${subView === "presets" ? "active" : ""}`}
                  onClick={() => handleRequestSubView("presets")}
                >
                  {t("packs.subtab_label.presets", {
                    count: detail.manifest.presets.length,
                  })}
                </button>
                <button
                  type="button"
                  id="pack-subtab-board"
                  role="tab"
                  aria-selected={subView === "board"}
                  aria-controls="pack-subpanel-board"
                  tabIndex={subView === "board" ? 0 : -1}
                  className={`subtab ${subView === "board" ? "active" : ""}`}
                  onClick={() => handleRequestSubView("board")}
                >
                  {t("packs.subtab_label.board", {
                    count: detail.board.cardZones.length,
                  })}
                </button>
              </div>

              {subView === "formats" && (
                <div
                  className="stack"
                  role="tabpanel"
                  id="pack-subpanel-formats"
                  aria-labelledby="pack-subtab-formats"
                  tabIndex={-1}
                >
                  <h4 style={{ margin: 0, fontSize: 13 }}>
                    {t("packs.subtab.formats")}
                  </h4>
                  {pendingSwitchConfirm?.kind === "format" && (
                    <div
                      className="banner warn row-between"
                      role="alertdialog"
                      aria-label={t("packs.dirty.format_confirm", {
                        formatId: pendingSwitchConfirm.currentId,
                      })}
                      onKeyDown={(e) => {
                        if (e.key === "Escape") {
                          e.preventDefault();
                          setPendingSwitchConfirm(null);
                        }
                      }}
                    >
                      <span>
                        {t("packs.dirty.format_confirm", {
                          formatId: pendingSwitchConfirm.currentId,
                        })}
                      </span>
                      <div className="row" style={{ gap: 6 }}>
                        <button
                          type="button"
                          className="sm"
                          autoFocus
                          onClick={() => setPendingSwitchConfirm(null)}
                        >
                          {t("packs.dirty.stay_btn")}
                        </button>
                        <button
                          type="button"
                          className="sm danger"
                          onClick={() => {
                            const nextId = pendingSwitchConfirm.nextId;
                            setPendingSwitchConfirm(null);
                            applySelectFormat(nextId);
                          }}
                        >
                          {t("packs.dirty.discard_btn")}
                        </button>
                      </div>
                    </div>
                  )}
                  <div className="row-between">
                    <div className="row">
                      <select
                        aria-label={t("packs.formats.select_aria")}
                        style={{ width: "min(260px, 100%)" }}
                        disabled={detail.manifest.formats.length === 0}
                        value={selectedFormatId}
                        onChange={(e) => handleSelectFormat(e.target.value)}
                      >
                        {detail.manifest.formats.length === 0 && (
                          <option value="">{t("packs.empty_formats")}</option>
                        )}
                        {detail.manifest.formats.map((f) => (
                          <option key={f.formatId} value={f.formatId}>
                            {f.formatId} &mdash;{" "}
                            {resolveLocalizedText(f.name, locale)}
                          </option>
                        ))}
                      </select>
                      <input
                        type="text"
                        aria-label={t("packs.formats.ban_id_aria")}
                        style={{ width: "min(180px, 100%)" }}
                        placeholder={t("packs.formats.ban_placeholder")}
                        readOnly={readOnly || saving}
                        value={banCardId}
                        onChange={(e) => setBanCardId(e.target.value)}
                        onKeyDown={(e) => {
                          if (
                            e.nativeEvent.isComposing ||
                            e.keyCode === 229 ||
                            e.key === "Process"
                          ) {
                            return;
                          }
                          if (
                            e.key === "Enter" &&
                            banCardId.trim() &&
                            !readOnly
                          ) {
                            e.preventDefault();
                            handleApplyBanEntry();
                          }
                        }}
                      />
                      <input
                        type="number"
                        aria-label={t("packs.formats.copy_limit_aria")}
                        style={{ width: 85 }}
                        title="0 = banned, 1..4 = limit, -1 = remove"
                        readOnly={readOnly || saving}
                        value={banLimit}
                        onChange={(e) => setBanLimit(e.target.value)}
                      />
                      <button
                        type="button"
                        className="sm"
                        aria-disabled={saving || readOnly || !banCardId.trim()}
                        title={readOnly ? t("packs.readonly_hint") : undefined}
                        onClick={() => {
                          if (!saving && !readOnly && banCardId.trim())
                            handleApplyBanEntry();
                        }}
                      >
                        {t("packs.formats.apply_ban")}
                      </button>
                    </div>
                    <button
                      type="button"
                      className="primary"
                      aria-disabled={saving || readOnly}
                      title={readOnly ? t("packs.readonly_hint") : undefined}
                      onClick={() => {
                        if (!saving && !readOnly) void handleSaveFormat();
                      }}
                    >
                      {saving
                        ? t("common.saving")
                        : t("packs.formats.save_btn")}
                    </button>
                  </div>
                  <textarea
                    id="pack-format-json"
                    aria-label={t("packs.formats.json_aria")}
                    readOnly={readOnly || saving}
                    aria-invalid={Boolean(fieldErrors.formatJson) || undefined}
                    aria-describedby={
                      fieldErrors.formatJson
                        ? "pack-format-json-error"
                        : undefined
                    }
                    className="code"
                    rows={18}
                    value={formatJson}
                    onChange={(e) => {
                      formatDirty.current = true;
                      setFormatJson(e.target.value);
                      setFieldErrors((prev) => {
                        if (!prev.formatJson) return prev;
                        const { formatJson: _, ...rest } = prev;
                        return rest;
                      });
                    }}
                  />
                  {fieldErrors.formatJson && (
                    <div id="pack-format-json-error" className="field-error">
                      <span>{fieldErrors.formatJson} </span>
                      <button
                        type="button"
                        className="sm ghost"
                        onClick={() =>
                          jumpToDiagnosticTarget("formats", "pack-format-json")
                        }
                      >
                        {t("packs.diag.jump_label", {
                          target: t("packs.diag.target_formats"),
                          path: "/formats",
                        })}
                      </button>
                    </div>
                  )}
                </div>
              )}

              {subView === "presets" && (
                <div
                  className="stack"
                  role="tabpanel"
                  id="pack-subpanel-presets"
                  aria-labelledby="pack-subtab-presets"
                  tabIndex={-1}
                >
                  <h4 style={{ margin: 0, fontSize: 13 }}>
                    {t("packs.subtab.presets")}
                  </h4>
                  {pendingSwitchConfirm?.kind === "preset" && (
                    <div
                      className="banner warn row-between"
                      role="alertdialog"
                      aria-label={t("packs.dirty.preset_confirm", {
                        presetId: pendingSwitchConfirm.currentId,
                      })}
                      onKeyDown={(e) => {
                        if (e.key === "Escape") {
                          e.preventDefault();
                          setPendingSwitchConfirm(null);
                        }
                      }}
                    >
                      <span>
                        {t("packs.dirty.preset_confirm", {
                          presetId: pendingSwitchConfirm.currentId,
                        })}
                      </span>
                      <div className="row" style={{ gap: 6 }}>
                        <button
                          type="button"
                          className="sm"
                          autoFocus
                          onClick={() => setPendingSwitchConfirm(null)}
                        >
                          {t("packs.dirty.stay_btn")}
                        </button>
                        <button
                          type="button"
                          className="sm danger"
                          onClick={() => {
                            const nextId = pendingSwitchConfirm.nextId;
                            setPendingSwitchConfirm(null);
                            applySelectPreset(nextId);
                          }}
                        >
                          {t("packs.dirty.discard_btn")}
                        </button>
                      </div>
                    </div>
                  )}
                  <div className="table-wrap">
                    <table
                      aria-label={t("packs.subtab.presets")}
                      aria-rowcount={presetValidations.length}
                    >
                      <thead>
                        <tr>
                          <th scope="col">{t("packs.presets.th_id")}</th>
                          <th scope="col">{t("packs.presets.th_format")}</th>
                          <th scope="col">{t("packs.presets.th_legality")}</th>
                          <th scope="col">{t("packs.presets.th_diag")}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {pagedPresets.length === 0 ? (
                          <tr>
                            <td colSpan={4} className="muted">
                              {t("packs.empty_presets")}
                            </td>
                          </tr>
                        ) : (
                          pagedPresets.map((pv, idx) => {
                            const rowKey = `${pv.presetId}:${pv.formatId}`;
                            return (
                              <tr
                                key={rowKey}
                                ref={(el) => {
                                  presetRowRefs.current[idx] = el;
                                }}
                                aria-rowindex={
                                  safePresetPage * PRESET_PAGE_SIZE + idx + 1
                                }
                                tabIndex={
                                  rowKey === effectiveFocusedPresetKey ? 0 : -1
                                }
                                aria-selected={pv.presetId === selectedPresetId}
                                className={`selectable ${pv.presetId === selectedPresetId ? "selected" : ""}`}
                                onFocus={() => setFocusedPresetKey(rowKey)}
                                onClick={() => {
                                  setFocusedPresetKey(rowKey);
                                  handleSelectPreset(pv.presetId);
                                }}
                                onKeyDown={(e) => {
                                  if (e.target !== e.currentTarget) return;
                                  if (e.key === "Enter" || e.key === " ") {
                                    e.preventDefault();
                                    handleSelectPreset(pv.presetId);
                                    return;
                                  }
                                  const rows = pagedPresets;
                                  let nextIdx = -1;
                                  if (e.key === "ArrowDown") {
                                    nextIdx = Math.min(
                                      rows.length - 1,
                                      idx + 1,
                                    );
                                  } else if (e.key === "ArrowUp") {
                                    nextIdx = Math.max(0, idx - 1);
                                  } else if (e.key === "Home") {
                                    nextIdx = 0;
                                  } else if (e.key === "End") {
                                    nextIdx = rows.length - 1;
                                  }
                                  if (nextIdx >= 0 && rows[nextIdx]) {
                                    e.preventDefault();
                                    const nextItem = rows[nextIdx]!;
                                    setFocusedPresetKey(
                                      `${nextItem.presetId}:${nextItem.formatId}`,
                                    );
                                    const rowEl =
                                      presetRowRefs.current[nextIdx];
                                    rowEl?.focus();
                                    rowEl?.scrollIntoView?.({
                                      block: "nearest",
                                    });
                                  }
                                }}
                              >
                                <td className="mono">{pv.presetId}</td>
                                <td className="mono">{pv.formatId}</td>
                                <td>
                                  <span
                                    className={`pill ${pv.legal ? "ok" : "error"}`}
                                  >
                                    {pv.legal
                                      ? t("packs.presets.legal")
                                      : t("packs.presets.illegal")}
                                  </span>
                                </td>
                                <td>
                                  {pv.errors.length === 0 ? (
                                    <span className="muted">
                                      {t("packs.presets.all_rules_ok")}
                                    </span>
                                  ) : (
                                    pv.errors.map((e, errIdx) => (
                                      <div
                                        key={errIdx}
                                        style={{
                                          color: "var(--err)",
                                          fontSize: 12,
                                        }}
                                      >
                                        [{e.code}] {e.message}
                                      </div>
                                    ))
                                  )}
                                </td>
                              </tr>
                            );
                          })
                        )}
                      </tbody>
                    </table>
                  </div>
                  {presetTotalPages > 1 && (
                    <nav
                      className="row-between muted"
                      aria-label={t("packs.pagination.nav_aria")}
                      style={{ fontSize: 12 }}
                    >
                      <div className="row" style={{ gap: 6 }}>
                        <button
                          type="button"
                          className="sm"
                          aria-disabled={safePresetPage === 0}
                          onClick={() => {
                            if (safePresetPage > 0)
                              setPresetPage(safePresetPage - 1);
                          }}
                        >
                          {t("packs.pagination.prev")}
                        </button>
                        <button
                          type="button"
                          className="sm"
                          aria-disabled={safePresetPage + 1 >= presetTotalPages}
                          onClick={() => {
                            if (safePresetPage + 1 < presetTotalPages)
                              setPresetPage(safePresetPage + 1);
                          }}
                        >
                          {t("packs.pagination.next")}
                        </button>
                      </div>
                      <span className="pill mono">
                        {t("packs.pagination.page_status", {
                          page: safePresetPage + 1,
                          total: presetTotalPages,
                        })}
                      </span>
                    </nav>
                  )}

                  <div className="row-between">
                    <select
                      aria-label={t("packs.presets.select_aria")}
                      style={{ width: "min(280px, 100%)" }}
                      disabled={detail.manifest.presets.length === 0}
                      value={selectedPresetId}
                      onChange={(e) => handleSelectPreset(e.target.value)}
                    >
                      {detail.manifest.presets.length === 0 && (
                        <option value="">{t("packs.empty_presets")}</option>
                      )}
                      {detail.manifest.presets.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.id} &mdash; {resolveLocalizedText(p.name, locale)}
                        </option>
                      ))}
                    </select>
                    <div className="row">
                      <button
                        type="button"
                        aria-disabled={saving || validating}
                        onClick={() => {
                          if (!saving && !validating)
                            void handleValidateActivePreset();
                        }}
                      >
                        {t("packs.presets.validate_active_btn")}
                      </button>
                      <button
                        type="button"
                        aria-disabled={saving || validating}
                        onClick={() => {
                          if (!saving && !validating)
                            void handleValidateEditedPreset();
                        }}
                      >
                        {validating
                          ? t("packs.presets.validating")
                          : t("packs.presets.validate_btn")}
                      </button>
                      <button
                        type="button"
                        className="primary"
                        aria-disabled={saving || readOnly}
                        title={readOnly ? t("packs.readonly_hint") : undefined}
                        onClick={() => {
                          if (!saving && !readOnly) void handleSavePreset();
                        }}
                      >
                        {saving
                          ? t("common.saving")
                          : t("packs.presets.save_btn")}
                      </button>
                    </div>
                  </div>

                  {validateResult && (
                    <div
                      role="status"
                      aria-live="polite"
                      className={`banner ${validateResult.legal ? "ok" : "error"} stack`}
                      style={{ gap: 6 }}
                    >
                      {validateResult.legal ? (
                        t("packs.presets.legal_banner")
                      ) : (
                        <>
                          <div>
                            {validateResult.errors
                              .map((e) => `[${e.code}] ${e.message}`)
                              .join(" | ")}
                          </div>
                          <div
                            className="row"
                            style={{ gap: 6, flexWrap: "wrap" }}
                          >
                            {validateResult.errors.map((e, idx) => {
                              const target = resolveDiagnosticTarget(e.path);
                              return (
                                <button
                                  key={`${e.code}-${idx}`}
                                  type="button"
                                  className="sm ghost"
                                  onClick={() =>
                                    jumpToDiagnosticTarget(
                                      target.subView,
                                      target.textareaId,
                                    )
                                  }
                                >
                                  {t("packs.diag.jump_label", {
                                    target: t(target.labelKey),
                                    path: e.path || "/",
                                  })}
                                </button>
                              );
                            })}
                          </div>
                        </>
                      )}
                    </div>
                  )}

                  <textarea
                    id="pack-preset-json"
                    aria-label={t("packs.presets.json_aria")}
                    readOnly={readOnly || saving}
                    aria-invalid={Boolean(fieldErrors.presetJson) || undefined}
                    aria-describedby={
                      fieldErrors.presetJson
                        ? "pack-preset-json-error"
                        : undefined
                    }
                    className="code"
                    rows={14}
                    value={presetJson}
                    onChange={(e) => {
                      presetDirty.current = true;
                      setPresetJson(e.target.value);
                      setFieldErrors((prev) => {
                        if (!prev.presetJson) return prev;
                        const { presetJson: _, ...rest } = prev;
                        return rest;
                      });
                    }}
                  />
                  {fieldErrors.presetJson && (
                    <div id="pack-preset-json-error" className="field-error">
                      <span>{fieldErrors.presetJson} </span>
                      <button
                        type="button"
                        className="sm ghost"
                        onClick={() =>
                          jumpToDiagnosticTarget("presets", "pack-preset-json")
                        }
                      >
                        {t("packs.diag.jump_label", {
                          target: t("packs.diag.target_presets"),
                          path: "/presets",
                        })}
                      </button>
                    </div>
                  )}
                </div>
              )}

              {subView === "board" && (
                <div
                  className="stack"
                  role="tabpanel"
                  id="pack-subpanel-board"
                  aria-labelledby="pack-subtab-board"
                  tabIndex={-1}
                >
                  <h4 style={{ margin: 0, fontSize: 13 }}>
                    {t("packs.subtab.board")}
                  </h4>
                  <div className="row-between">
                    <div className="row">
                      <span className="pill info">
                        {t("packs.board.layout_mode", {
                          mode: detail.board.layoutMode,
                        })}
                      </span>
                      {detail.board.tracks && (
                        <span className="pill">
                          {t("packs.board.tracks", {
                            count: detail.board.tracks.length,
                          })}
                        </span>
                      )}
                      {detail.board.hexMap && (
                        <span className="pill">
                          {t("packs.board.hex_map", {
                            mapId: detail.board.hexMap.mapId,
                          })}
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      className="primary"
                      aria-disabled={saving || readOnly}
                      title={readOnly ? t("packs.readonly_hint") : undefined}
                      onClick={() => {
                        if (!saving && !readOnly) void handleSaveBoard();
                      }}
                    >
                      {saving
                        ? t("common.saving")
                        : t("packs.board.save_btn", {
                            file: detail.manifest.boardFile,
                          })}
                    </button>
                  </div>
                  {pendingSwitchConfirm?.kind === "board" && (
                    <div
                      className="banner warn row-between"
                      role="alertdialog"
                      aria-label={t("packs.dirty.board_confirm")}
                      onKeyDown={(e) => {
                        if (e.key === "Escape") {
                          e.preventDefault();
                          setPendingSwitchConfirm(null);
                        }
                      }}
                    >
                      <span>{t("packs.dirty.board_confirm")}</span>
                      <div className="row" style={{ gap: 6 }}>
                        <button
                          type="button"
                          className="sm"
                          autoFocus
                          onClick={() => setPendingSwitchConfirm(null)}
                        >
                          {t("packs.dirty.stay_btn")}
                        </button>
                        <button
                          type="button"
                          className="sm danger"
                          onClick={() => {
                            const nextSubView =
                              pendingSwitchConfirm.nextId as SubView;
                            setPendingSwitchConfirm(null);
                            boardDirty.current = false;
                            setBoardJson(JSON.stringify(detail.board, null, 2));
                            setSubView(nextSubView);
                          }}
                        >
                          {t("packs.dirty.discard_btn")}
                        </button>
                      </div>
                    </div>
                  )}
                  <div className="table-wrap">
                    <table aria-label={t("packs.board.table_aria")}>
                      <thead>
                        <tr>
                          <th scope="col">{t("packs.board.th_zone")}</th>
                          <th scope="col">{t("packs.board.th_label")}</th>
                          <th scope="col">{t("packs.board.th_owner")}</th>
                          <th scope="col">{t("packs.board.th_vis")}</th>
                          <th scope="col">{t("packs.board.th_kind")}</th>
                          <th scope="col">{t("packs.board.th_anchor")}</th>
                          <th scope="col">{t("packs.board.th_slots")}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {detail.board.cardZones.length === 0 ? (
                          <tr>
                            <td colSpan={7} className="muted">
                              {t("packs.board.empty_zones")}
                            </td>
                          </tr>
                        ) : (
                          detail.board.cardZones.map((z) => {
                            const zoneLabelText = resolveLocalizedText(
                              z.label,
                              locale,
                            );
                            const zoneLang =
                              locale === "en" || Boolean(z.label[locale])
                                ? locale
                                : "en";
                            const ownerKey = ZONE_OWNER_KEY[z.owner];
                            const visKey = ZONE_VIS_KEY[z.visibility];
                            return (
                              <tr key={z.zoneId}>
                                <td className="mono">{z.zoneId}</td>
                                <td>
                                  <div lang={zoneLang}>{zoneLabelText}</div>
                                </td>
                                <td>
                                  <span className="pill">
                                    {ownerKey ? t(ownerKey) : z.owner}
                                  </span>
                                </td>
                                <td>
                                  <span className="pill">
                                    {visKey ? t(visKey) : z.visibility}
                                  </span>
                                </td>
                                <td className="mono">{z.kind}</td>
                                <td className="mono">{z.anchor}</td>
                                <td>
                                  {z.maxSlots !== undefined
                                    ? t("packs.board.max_slots", {
                                        count: z.maxSlots,
                                      })
                                    : t("packs.board.unbounded")}
                                  {z.ordered ? t("packs.board.ordered") : ""}
                                </td>
                              </tr>
                            );
                          })
                        )}
                      </tbody>
                    </table>
                  </div>
                  <div className="field">
                    <label htmlFor="pack-board-json">
                      {t("packs.board.json_label", {
                        file: detail.manifest.boardFile,
                      })}
                    </label>
                    <textarea
                      id="pack-board-json"
                      readOnly={readOnly || saving}
                      aria-invalid={Boolean(fieldErrors.boardJson) || undefined}
                      aria-describedby={
                        fieldErrors.boardJson
                          ? "pack-board-json-error"
                          : undefined
                      }
                      className="code"
                      rows={16}
                      value={boardJson}
                      onChange={(e) => {
                        boardDirty.current = true;
                        setBoardJson(e.target.value);
                        setFieldErrors((prev) => {
                          if (!prev.boardJson) return prev;
                          const { boardJson: _, ...rest } = prev;
                          return rest;
                        });
                      }}
                    />
                    {fieldErrors.boardJson && (
                      <div id="pack-board-json-error" className="field-error">
                        <span>{fieldErrors.boardJson} </span>
                        <button
                          type="button"
                          className="sm ghost"
                          onClick={() =>
                            jumpToDiagnosticTarget("board", "pack-board-json")
                          }
                        >
                          {t("packs.diag.jump_label", {
                            target: t("packs.diag.target_board"),
                            path: "/board",
                          })}
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {packs.some((p) => p.packId !== detail.summary.packId) && (
                <section
                  className="panel stack"
                  style={{ marginTop: 12 }}
                  aria-label={t("packs.compare.title")}
                >
                  <div className="panel-header" style={{ marginBottom: 0 }}>
                    <h4
                      className="panel-title"
                      style={{ margin: 0, fontSize: 13 }}
                    >
                      {t("packs.compare.title")}
                    </h4>
                    <div className="row" style={{ gap: 8 }}>
                      <label htmlFor="packs-compare-target">
                        {t("packs.compare.target_label")}
                      </label>
                      <select
                        id="packs-compare-target"
                        value={comparePackId}
                        onChange={(e) => {
                          const nextId = e.target.value;
                          setComparePackId(nextId);
                          compareAbortRef.current?.abort();
                          if (!nextId || nextId === detail.summary.packId) {
                            setCompareDetail(null);
                            setLoadingCompare(false);
                            return;
                          }
                          const controller = new AbortController();
                          compareAbortRef.current = controller;
                          setLoadingCompare(true);
                          void studioApi
                            .getPackDetail(nextId, controller.signal)
                            .then((targetDoc) => {
                              if (
                                mountedRef.current &&
                                !controller.signal.aborted
                              ) {
                                setCompareDetail(targetDoc);
                              }
                            })
                            .catch((err) => {
                              if (
                                mountedRef.current &&
                                !controller.signal.aborted &&
                                !isAbortError(err)
                              ) {
                                setCompareDetail(null);
                                setMessage({
                                  kind: "error",
                                  text:
                                    err instanceof Error
                                      ? err.message
                                      : String(err),
                                  error: err,
                                });
                              }
                            })
                            .finally(() => {
                              if (
                                mountedRef.current &&
                                !controller.signal.aborted
                              ) {
                                setLoadingCompare(false);
                              }
                            });
                        }}
                      >
                        <option value="">
                          {t("packs.compare.select_placeholder")}
                        </option>
                        {packs
                          .filter((p) => p.packId !== detail.summary.packId)
                          .map((p) => (
                            <option key={p.packId} value={p.packId}>
                              {p.packId} (v{p.packVersion})
                            </option>
                          ))}
                      </select>
                    </div>
                  </div>

                  {!comparePackId && (
                    <div className="muted" style={{ fontSize: 12 }}>
                      {t("packs.compare.empty")}
                    </div>
                  )}

                  {loadingCompare && (
                    <div className="muted" role="status" aria-live="polite">
                      {t("packs.compare.loading")}
                    </div>
                  )}

                  {compareDetail &&
                    !loadingCompare &&
                    compareDetail.summary.packId !== detail.summary.packId &&
                    (() => {
                      const diff = computeCrossPackDiff(detail, compareDetail);
                      const diffBadge = (kind: DiffKind) => {
                        if (kind === "added") {
                          return (
                            <span className="pill ok">
                              {t("packs.compare.prefix_added")}
                            </span>
                          );
                        }
                        if (kind === "removed") {
                          return (
                            <span className="pill error">
                              {t("packs.compare.prefix_removed")}
                            </span>
                          );
                        }
                        return (
                          <span className="pill warn">
                            {t("packs.compare.prefix_changed")}
                          </span>
                        );
                      };
                      if (
                        diff.formatDiffs.length === 0 &&
                        diff.presetDiffs.length === 0
                      ) {
                        return (
                          <div className="muted" style={{ fontSize: 12 }}>
                            {t("packs.compare.no_diffs")}
                          </div>
                        );
                      }
                      return (
                        <div className="stack">
                          {diff.formatDiffs.length > 0 && (
                            <div className="table-wrap">
                              <table>
                                <caption>
                                  {t("packs.compare.format_table")}
                                </caption>
                                <thead>
                                  <tr>
                                    <th scope="col">
                                      {t("packs.compare.col_item")}
                                    </th>
                                    <th scope="col">
                                      {t("packs.compare.col_status")}
                                    </th>
                                    <th scope="col">
                                      {t("packs.compare.col_source", {
                                        packId: detail.summary.packId,
                                      })}
                                    </th>
                                    <th scope="col">
                                      {t("packs.compare.col_target", {
                                        packId: compareDetail.summary.packId,
                                      })}
                                    </th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {diff.formatDiffs.map((row) => (
                                    <tr key={row.id}>
                                      <td className="mono">{row.formatId}</td>
                                      <td>
                                        {diffBadge(row.kind)}
                                        <div
                                          className="muted mono"
                                          style={{ fontSize: 11, marginTop: 4 }}
                                        >
                                          {t("packs.compare.banlist_delta", {
                                            added: row.banAddedCount,
                                            removed: row.banRemovedCount,
                                            summary: row.banSummaryText,
                                          })}
                                        </div>
                                      </td>
                                      <td className="mono">
                                        {row.deckSummary.source
                                          ? t("packs.compare.deck_limits", {
                                              min: row.deckSummary.source.min,
                                              max: row.deckSummary.source.max,
                                              copies:
                                                row.deckSummary.source.copies,
                                              seats:
                                                row.deckSummary.source.seats,
                                            })
                                          : "-"}
                                      </td>
                                      <td className="mono">
                                        {row.deckSummary.target
                                          ? t("packs.compare.deck_limits", {
                                              min: row.deckSummary.target.min,
                                              max: row.deckSummary.target.max,
                                              copies:
                                                row.deckSummary.target.copies,
                                              seats:
                                                row.deckSummary.target.seats,
                                            })
                                          : "-"}
                                      </td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>
                          )}

                          {diff.presetDiffs.length > 0 && (
                            <div className="table-wrap">
                              <table>
                                <caption>
                                  {t("packs.compare.preset_table")}
                                </caption>
                                <thead>
                                  <tr>
                                    <th scope="col">
                                      {t("packs.compare.col_preset")}
                                    </th>
                                    <th scope="col">
                                      {t("packs.compare.col_status")}
                                    </th>
                                    <th scope="col">
                                      {t("packs.compare.col_source", {
                                        packId: detail.summary.packId,
                                      })}
                                    </th>
                                    <th scope="col">
                                      {t("packs.compare.col_target", {
                                        packId: compareDetail.summary.packId,
                                      })}
                                    </th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {diff.presetDiffs.map((row) => (
                                    <tr key={row.id}>
                                      <td className="mono">
                                        {row.presetId} / {row.cardId}
                                      </td>
                                      <td>{diffBadge(row.kind)}</td>
                                      <td className="mono">
                                        {row.sourceCount}
                                      </td>
                                      <td className="mono">
                                        {row.targetCount}
                                      </td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>
                          )}
                        </div>
                      );
                    })()}
                </section>
              )}
            </fieldset>
          );
        })()}
    </div>
  );
}
