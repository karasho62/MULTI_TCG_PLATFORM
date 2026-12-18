import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  DoctorPackCheck,
  DoctorReport,
  JobRecord,
} from "../../../server/studio-types.js";
import { isAbortError, studioApi } from "../api.js";
import { useI18n } from "../i18n.js";
import { useJobStream } from "../useJobStream.js";
import { ErrorBanner, type BannerState } from "./ErrorBanner.js";
import { StreamConsoleHeader } from "./StreamConsoleHeader.js";

type Props = {
  activePackId: string | null;
  onPacksChanged: () => void;
  onOpenSettings?: () => void;
  onOpenApiExplorer?: () => void;
  onWritableSettingsChange?: (writable: boolean) => void;
};

type PackMatrixRowProps = {
  pack: DoctorPackCheck;
  trustUpdating: boolean;
  anyTrustUpdating: boolean;
  taskBusy: boolean;
  canRunWorkspaceTasks: boolean;
  onToggleTrust: (packId: string, trusted: boolean) => void;
  onTriggerTask: (task: string, packId: string) => void;
};

const PackMatrixRow = memo(function PackMatrixRow({
  pack: p,
  trustUpdating,
  anyTrustUpdating,
  taskBusy,
  canRunWorkspaceTasks,
  onToggleTrust,
  onTriggerTask,
}: PackMatrixRowProps) {
  const { t } = useI18n();
  const packReadOnly = p.writable === false;
  const shaMismatch = Boolean(
    p.distContentSha256 &&
    p.stagedContentSha256 &&
    p.distContentSha256 !== p.stagedContentSha256,
  );
  const needsRestage = Boolean(
    p.orphan || p.stagingStatus === "stale" || shaMismatch,
  );
  const gateTooltip = (task: string) => {
    if (!canRunWorkspaceTasks) return t("doctor.container_gate_disabled");
    if (!p.trust.trusted) return t("doctor.matrix.trust_tooltip");
    if (task === "pack:build" && packReadOnly) return t("packs.readonly_hint");
    if (taskBusy) return t("doctor.matrix.busy_tooltip");
    return t("doctor.matrix.run_tooltip", { task });
  };

  return (
    <tr>
      <td>
        <div style={{ fontWeight: 600 }}>{p.packId}</div>
        <div className="muted mono">v{p.packVersion}</div>
        <div className="row" style={{ gap: 6, marginTop: 4 }}>
          <span className={p.trust.trusted ? "pill ok" : "pill warn"}>
            {p.trust.trusted ? t("common.trusted") : t("common.untrusted")}
          </span>
          {packReadOnly && (
            <span className="pill warn">{t("common.read_only")}</span>
          )}
          <button
            type="button"
            className="sm"
            aria-label={`${p.trust.trusted ? t("common.revoke_trust") : t("common.trust_scripts")} ${p.packId}`}
            aria-disabled={anyTrustUpdating}
            onClick={(e) => {
              e.stopPropagation();
              if (anyTrustUpdating) return;
              onToggleTrust(p.packId, !p.trust.trusted);
            }}
          >
            {trustUpdating
              ? t("common.updating")
              : p.trust.trusted
                ? t("common.revoke_trust")
                : t("common.trust_scripts")}
          </button>
        </div>
        {p.studioConfigError && (
          <div className="banner warn" role="status" style={{ marginTop: 6 }}>
            {p.studioConfigError}
          </div>
        )}
      </td>
      <td>
        <span className="pill">{p.source}</span>
      </td>
      <td>
        <span className={`pill ${p.compat.ok ? "ok" : "error"}`}>
          {p.compat.ok ? t("doctor.compat.ok") : t("doctor.compat.mismatch")}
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
      <td>
        <span
          className={`pill ${
            p.stagingStatus === "fresh"
              ? "ok"
              : p.stagingStatus === "stale"
                ? "warn"
                : ""
          }`}
          title={p.stagingDetails ?? ""}
        >
          {p.stagingStatus}
          {p.stagedVersion ? ` (v${p.stagedVersion})` : ""}
        </span>
        {p.orphan && (
          <span className="pill warn" style={{ marginLeft: 4 }}>
            {t("doctor.staging.orphan")}
          </span>
        )}
        {needsRestage && canRunWorkspaceTasks && (
          <button
            type="button"
            className="sm"
            style={{ marginLeft: 6 }}
            aria-label={t("doctor.matrix.restage_aria", { packId: p.packId })}
            aria-disabled={taskBusy}
            title={
              taskBusy
                ? t("doctor.matrix.busy_tooltip")
                : t("doctor.matrix.run_tooltip", { task: "stage:packs" })
            }
            onClick={() => {
              if (!taskBusy) onTriggerTask("stage:packs", p.packId);
            }}
          >
            {t("doctor.matrix.restage_btn")}
          </button>
        )}
      </td>
      <td style={{ maxWidth: 340 }}>
        {p.distContentSha256 &&
          p.stagedContentSha256 &&
          p.distContentSha256 !== p.stagedContentSha256 && (
            <div
              className="mono"
              style={{ color: "var(--warn)", fontSize: 11.5 }}
            >
              {t("doctor.staging.sha_diff", {
                distSha: p.distContentSha256.slice(0, 8),
                stagedSha: p.stagedContentSha256.slice(0, 8),
              })}
            </div>
          )}
        {p.compat.errors.map((e, i) => (
          <div key={i} style={{ color: "var(--err)", fontSize: 12 }}>
            {e}
          </div>
        ))}
        {p.compat.warnings.map((w, i) => (
          <div key={i} style={{ color: "var(--warn)", fontSize: 12 }}>
            {w}
          </div>
        ))}
        {p.stagingDetails && p.stagingStatus === "stale" && (
          <div style={{ color: "var(--warn)", fontSize: 12 }}>
            {p.stagingDetails}
          </div>
        )}
        {!p.trust.trusted && (
          <div style={{ color: "var(--warn)", fontSize: 12 }}>
            {t("doctor.matrix.untrusted_prefix", {
              reason: p.trust.reason ?? t("doctor.matrix.trust_default_reason"),
            })}
          </div>
        )}
        {p.distFreshness !== "fresh" && (
          <div style={{ color: "var(--warn)", fontSize: 12 }}>
            {t("doctor.matrix.dist_hint", {
              freshness: p.distFreshness,
              suffix: p.trust.trusted
                ? ""
                : t("doctor.matrix.dist_trust_suffix"),
            })}
          </div>
        )}
        {p.stagingStatus === "unstaged" && p.hasDist && (
          <div className="muted" style={{ fontSize: 12 }}>
            {t("doctor.matrix.unstaged_hint")}
          </div>
        )}
        {p.compat.errors.length === 0 &&
          p.compat.warnings.length === 0 &&
          p.trust.trusted &&
          p.distFreshness === "fresh" &&
          p.stagingStatus === "fresh" && (
            <span className="muted">
              {t("doctor.matrix.matches_hint", {
                protocol: p.compat.protocolVersion,
                sdk: p.compat.sdkApiVersion,
              })}
            </span>
          )}
      </td>
      <td>
        <div className="row">
          <button
            type="button"
            className="sm"
            aria-label={t("doctor.aria.run_task", {
              task: t("doctor.btn.typecheck"),
              packId: p.packId,
            })}
            aria-disabled={
              !p.trust.trusted || taskBusy || !canRunWorkspaceTasks
            }
            title={gateTooltip("pack:typecheck")}
            onClick={() => {
              if (!p.trust.trusted || taskBusy || !canRunWorkspaceTasks) return;
              onTriggerTask("pack:typecheck", p.packId);
            }}
          >
            {t("doctor.btn.typecheck")}
          </button>
          <button
            type="button"
            className="sm"
            aria-label={t("doctor.aria.run_task", {
              task: t("doctor.btn.test"),
              packId: p.packId,
            })}
            aria-disabled={
              !p.trust.trusted || taskBusy || !canRunWorkspaceTasks
            }
            title={gateTooltip("pack:test")}
            onClick={() => {
              if (!p.trust.trusted || taskBusy || !canRunWorkspaceTasks) return;
              onTriggerTask("pack:test", p.packId);
            }}
          >
            {t("doctor.btn.test")}
          </button>
          <button
            type="button"
            className="sm"
            aria-label={t("doctor.aria.run_task", {
              task: t("doctor.btn.build"),
              packId: p.packId,
            })}
            aria-disabled={
              !p.trust.trusted ||
              taskBusy ||
              !canRunWorkspaceTasks ||
              packReadOnly
            }
            title={gateTooltip("pack:build")}
            onClick={() => {
              if (
                !p.trust.trusted ||
                taskBusy ||
                !canRunWorkspaceTasks ||
                packReadOnly
              )
                return;
              onTriggerTask("pack:build", p.packId);
            }}
          >
            {t("doctor.btn.build")}
          </button>
        </div>
      </td>
    </tr>
  );
});

type LiveJobConsoleProps = {
  jobs: JobRecord[];
  activeJobId: string | null;
  cancelingJob: boolean;
  onSelectJob: (jobId: string | null) => void;
  onCancelJob: () => void;
  onJobDone: (done: {
    jobId: string;
    status: JobRecord["status"];
    exitCode: number;
  }) => void;
  onStreamError: (err: Error) => void;
  onClipboardError: (msg: string) => void;
};

const LiveJobConsole = memo(function LiveJobConsole({
  jobs,
  activeJobId,
  cancelingJob,
  onSelectJob,
  onCancelJob,
  onJobDone,
  onStreamError,
  onClipboardError,
}: LiveJobConsoleProps) {
  const activeJob = useMemo(
    () => jobs.find((j) => j.jobId === activeJobId) ?? null,
    [jobs, activeJobId],
  );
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
    job: activeJob,
    onDone: onJobDone,
    onError: onStreamError,
  });

  const { t } = useI18n();
  const [copyAnnouncement, setCopyAnnouncement] = useState("");
  const displayStatus = status ?? activeJob?.status ?? null;

  return (
    <div className="panel">
      <div className="panel-header">
        <div className="row">
          <h3 className="panel-title">{t("doctor.live_console")}</h3>
          <StreamConsoleHeader
            displayStatus={displayStatus}
            cancelingJob={cancelingJob}
            canCancel={Boolean(activeJobId)}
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
          {displayStatus && (
            <span
              className={`pill ${
                displayStatus === "succeeded"
                  ? "ok"
                  : displayStatus === "failed"
                    ? "error"
                    : "info"
              }`}
            >
              {displayStatus.toUpperCase()}
            </span>
          )}
        </div>
        <div className="row">
          <select
            aria-label={t("doctor.job_history")}
            style={{ width: "min(280px, 100%)" }}
            value={activeJobId ?? ""}
            onChange={(e) => onSelectJob(e.target.value || null)}
          >
            <option value="">{t("doctor.select_job")}</option>
            {jobs.map((j) => (
              <option key={j.jobId} value={j.jobId}>
                [{j.status}] {j.label} ({j.startedAt.slice(11, 19)})
              </option>
            ))}
          </select>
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
      {activeJob && (
        <div className="muted mono" style={{ marginBottom: 8 }}>
          {t("doctor.job_cwd", { cwd: activeJob.cwd })}
        </div>
      )}
      <div
        className="console"
        ref={scrollRef}
        onScroll={handleScroll}
        role="log"
        tabIndex={output ? 0 : -1}
        aria-label={t("doctor.console_aria")}
        aria-live="off"
        aria-busy={displayStatus === "running"}
      >
        {output || t("doctor.console_empty")}
      </div>
    </div>
  );
});

export function DoctorTab({
  activePackId,
  onPacksChanged,
  onOpenSettings,
  onOpenApiExplorer,
  onWritableSettingsChange,
}: Props) {
  const { t } = useI18n();
  const [report, setReport] = useState<DoctorReport | null>(null);
  const [jobs, setJobs] = useState<JobRecord[]>([]);
  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [startingTask, setStartingTask] = useState(false);
  const [cancelingJob, setCancelingJob] = useState(false);
  const [trustingPackId, setTrustingPackId] = useState<string | null>(null);
  const [errorBanner, setErrorBanner] = useState<BannerState | null>(null);
  const [errorRetry, setErrorRetry] = useState<(() => void) | null>(null);
  const [retryPackId, setRetryPackId] = useState<string | null>(null);
  const [statusAnnouncement, setStatusAnnouncement] = useState("");
  const [copiedDiagnostics, setCopiedDiagnostics] = useState(false);

  const mountedRef = useRef(false);
  const copyTimerRef = useRef<number | null>(null);
  const hasLoadedRef = useRef(false);
  const loadRef = useRef<AbortController | null>(null);
  const loadGenRef = useRef(0);
  const jobRef = useRef(activeJobId);
  jobRef.current = activeJobId;
  const onPacksChangedRef = useRef(onPacksChanged);
  onPacksChangedRef.current = onPacksChanged;
  const onWritableSettingsChangeRef = useRef(onWritableSettingsChange);
  onWritableSettingsChangeRef.current = onWritableSettingsChange;

  const loadDoctor = useCallback(async () => {
    loadRef.current?.abort();
    const controller = new AbortController();
    loadRef.current = controller;
    const gen = ++loadGenRef.current;
    const { signal } = controller;
    const stale = () =>
      !mountedRef.current || signal.aborted || gen !== loadGenRef.current;
    setLoading(true);
    setErrorBanner(null);
    setErrorRetry(null);
    setRetryPackId(null);
    try {
      const [doc, jobList] = await Promise.all([
        studioApi.getDoctor(signal),
        studioApi.listJobs(signal),
      ]);
      if (stale()) return;
      setReport(doc);
      if (doc.runtime?.writableSettings !== undefined) {
        onWritableSettingsChangeRef.current?.(doc.runtime.writableSettings);
      }
      setJobs(jobList.jobs);
      if (hasLoadedRef.current) {
        setStatusAnnouncement(
          t("doctor.checks_refreshed", {
            checks: doc.checks.length,
            packs: doc.packs.length,
          }),
        );
      }
      hasLoadedRef.current = true;
      if (!jobRef.current && jobList.jobs[0]) {
        setActiveJobId(jobList.jobs[0].jobId);
      }
    } catch (err) {
      if (stale() || isAbortError(err)) return;
      setErrorRetry(() => () => void loadDoctor());
      setRetryPackId(null);
      setErrorBanner({
        kind: "error",
        text: err instanceof Error ? err.message : String(err),
        error: err,
      });
    } finally {
      if (mountedRef.current && gen === loadGenRef.current) setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    mountedRef.current = true;
    void loadDoctor();
    return () => {
      mountedRef.current = false;
      loadRef.current?.abort();
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, [loadDoctor]);

  const handleCopyDiagnosticsJson = useCallback(async () => {
    if (!report) return;
    try {
      if (!navigator.clipboard?.writeText) {
        throw new Error("Clipboard unavailable");
      }
      await navigator.clipboard.writeText(JSON.stringify(report, null, 2));
      if (!mountedRef.current) return;
      setCopiedDiagnostics(true);
      setStatusAnnouncement(t("doctor.copied_json"));
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        if (mountedRef.current) setCopiedDiagnostics(false);
      }, 1500);
    } catch {
      if (mountedRef.current) {
        const msg = t("common.clipboard_unavailable");
        setErrorBanner({ kind: "error", text: msg });
        setStatusAnnouncement(msg);
      }
    }
  }, [report, t]);

  const activeJob = useMemo(
    () => jobs.find((j) => j.jobId === activeJobId) ?? null,
    [jobs, activeJobId],
  );
  const isContainer = report?.runtime?.mode === "container";
  const canRunWorkspaceTasks = report?.runtime
    ? report.runtime.hasNpm && report.runtime.hasPackageJson
    : true;
  const taskBusy = startingTask || activeJob?.status === "running";

  const triggerTask = useCallback(
    async (task: string, packId?: string) => {
      if (startingTask || activeJob?.status === "running") return;
      loadGenRef.current++;
      loadRef.current?.abort();
      setLoading(false);
      setErrorBanner(null);
      setErrorRetry(null);
      setRetryPackId(null);
      setStartingTask(true);
      try {
        const job = await studioApi.runDoctorTask(task, packId);
        if (!mountedRef.current) return;
        setJobs((prev) => [job, ...prev.filter((j) => j.jobId !== job.jobId)]);
        setActiveJobId(job.jobId);
      } catch (err) {
        if (!mountedRef.current) return;
        setErrorRetry(() => () => void triggerTask(task, packId));
        setRetryPackId(packId ?? null);
        setErrorBanner({
          kind: "error",
          text: err instanceof Error ? err.message : String(err),
          error: err,
        });
      } finally {
        if (mountedRef.current) setStartingTask(false);
      }
    },
    [startingTask, activeJob?.status],
  );

  const handleCancelActiveJob = useCallback(async () => {
    if (!activeJobId || cancelingJob) return;
    setCancelingJob(true);
    try {
      const job = await studioApi.cancelJob(activeJobId);
      if (mountedRef.current) {
        setJobs((prev) => prev.map((j) => (j.jobId === job.jobId ? job : j)));
      }
    } catch (err) {
      if (mountedRef.current) {
        setErrorRetry(() => () => void handleCancelActiveJob());
        setRetryPackId(null);
        setErrorBanner({
          kind: "error",
          text: err instanceof Error ? err.message : String(err),
          error: err,
        });
      }
    } finally {
      if (mountedRef.current) setCancelingJob(false);
    }
  }, [activeJobId, cancelingJob]);

  const handleToggleTrust = useCallback(
    async (targetPackId: string, trusted: boolean) => {
      setTrustingPackId(targetPackId);
      try {
        await studioApi.setPackTrust(targetPackId, trusted);
        if (mountedRef.current) {
          setStatusAnnouncement(
            t("doctor.trust_updated", {
              packId: targetPackId,
              state: trusted ? t("common.trusted") : t("common.untrusted"),
            }),
          );
          onPacksChangedRef.current();
          void loadDoctor();
        }
      } catch (err) {
        if (mountedRef.current) {
          setErrorRetry(
            () => () => void handleToggleTrust(targetPackId, trusted),
          );
          setRetryPackId(targetPackId);
          setErrorBanner({
            kind: "error",
            text: err instanceof Error ? err.message : String(err),
            error: err,
          });
        }
      } finally {
        if (mountedRef.current) setTrustingPackId(null);
      }
    },
    [loadDoctor],
  );

  const handleJobDone = useCallback(
    (done: {
      jobId: string;
      status: JobRecord["status"];
      exitCode: number;
    }) => {
      setJobs((prev) =>
        prev.map((j) =>
          j.jobId === done.jobId
            ? { ...j, status: done.status, exitCode: done.exitCode }
            : j,
        ),
      );
      void loadDoctor();
      onPacksChangedRef.current();
    },
    [loadDoctor],
  );

  const handleStreamError = useCallback((err: Error) => {
    setErrorBanner({
      kind: "error",
      text: err.message,
      error: err,
    });
  }, []);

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
            setRetryPackId(null);
          }}
          onRetry={
            errorRetry ?? (!report ? () => void loadDoctor() : undefined)
          }
          onTrustPack={
            retryPackId
              ? () => void handleToggleTrust(retryPackId, true)
              : undefined
          }
          onOpenSettings={onOpenSettings}
        />
      )}

      <div className="panel">
        <div className="panel-header">
          <div>
            <h2 className="panel-title">{t("doctor.title")}</h2>
            <div className="muted">{t("doctor.subtitle")}</div>
          </div>
          <div className="row">
            {onOpenApiExplorer && (
              <button type="button" onClick={onOpenApiExplorer}>
                {t("app.openapi_button")}
              </button>
            )}
            {report && (
              <button
                type="button"
                onClick={() => void handleCopyDiagnosticsJson()}
              >
                {copiedDiagnostics
                  ? t("common.copied")
                  : t("doctor.copy_json_btn")}
              </button>
            )}
            <button
              type="button"
              aria-disabled={loading}
              onClick={() => {
                if (!loading) void loadDoctor();
              }}
            >
              {loading ? t("doctor.scanning") : t("doctor.refresh")}
            </button>
          </div>
        </div>

        {loading && !report && (
          <div className="muted" role="status" aria-live="polite">
            {t("doctor.running_checks")}
          </div>
        )}

        {report && (
          <>
            <div className="grid-4">
              {report.checks.map((chk) => (
                <div key={chk.id} className="stat-card">
                  <div className="row-between">
                    <span className="stat-label">{chk.label}</span>
                    <span className={`pill ${chk.status}`}>
                      <span className="dot" aria-hidden="true" />
                      {chk.status.toUpperCase()}
                    </span>
                  </div>
                  <div className="stat-value">{chk.value}</div>
                  {chk.details && (
                    <div
                      className="muted"
                      style={{
                        fontSize: 11.5,
                        marginTop: 4,
                        wordBreak: "break-word",
                      }}
                    >
                      {chk.details}
                    </div>
                  )}
                </div>
              ))}
            </div>
            {report.runtime?.writableSettings === false && (
              <div
                className="banner warn"
                role="status"
                style={{ fontSize: 12, marginTop: 10 }}
              >
                {t("doctor.runtime.settings_readonly_hint")}
              </div>
            )}
            {report.runtime &&
              (report.runtime.uptimeSec !== undefined ||
                report.runtime.rssBytes !== undefined ||
                report.runtime.activeSseStreams !== undefined ||
                report.runtime.activeJobs !== undefined ||
                report.runtime.historyJobs !== undefined ||
                report.runtime.oldestRunningJobAgeMs !== undefined ||
                report.runtime.packMutex !== undefined ||
                report.runtime.truncatedJobs !== undefined ||
                report.runtime.reapedOrphanJobs !== undefined ||
                report.runtime.cacheCounts !== undefined ||
                report.runtime.llmStats !== undefined) && (
                <div
                  className="studio-runtime-metrics"
                  aria-label={t("doctor.runtime.title")}
                >
                  <span className="pill info">
                    {t("doctor.runtime.mode", { mode: report.runtime.mode })}
                  </span>
                  {report.runtime.uptimeSec !== undefined && (
                    <span className="pill">
                      {t("doctor.runtime.uptime", {
                        seconds: report.runtime.uptimeSec,
                      })}
                    </span>
                  )}
                  {report.runtime.rssBytes !== undefined && (
                    <span className="pill">
                      {t("doctor.runtime.memory_mb", {
                        mb: Math.round(report.runtime.rssBytes / (1024 * 1024)),
                      })}
                    </span>
                  )}
                  {report.runtime.activeSseStreams !== undefined && (
                    <span className="pill">
                      {t("doctor.runtime.sse_streams", {
                        count: report.runtime.activeSseStreams,
                      })}
                    </span>
                  )}
                  {(report.runtime.activeJobs !== undefined ||
                    report.runtime.historyJobs !== undefined) && (
                    <span className="pill">
                      {t("doctor.runtime.jobs", {
                        active: report.runtime.activeJobs ?? 0,
                        history: report.runtime.historyJobs ?? 0,
                      })}
                    </span>
                  )}
                  {report.runtime.oldestRunningJobAgeMs !== undefined && (
                    <span className="pill">
                      {t("doctor.runtime.oldest_job_age", {
                        seconds: Math.round(
                          report.runtime.oldestRunningJobAgeMs / 1000,
                        ),
                      })}
                    </span>
                  )}
                  {report.runtime.cacheCounts && (
                    <>
                      <span className="pill">
                        {t("doctor.runtime.caches", {
                          files: report.runtime.cacheCounts.cardFiles,
                          indexes: report.runtime.cacheCounts.catalogIndexes,
                          stores: report.runtime.cacheCounts.authoringStores,
                        })}
                      </span>
                      {report.runtime.cacheCounts.cardFileBytes !==
                        undefined && (
                        <span className="pill">
                          {t("doctor.runtime.card_cache_mb", {
                            mb: (
                              report.runtime.cacheCounts.cardFileBytes /
                              (1024 * 1024)
                            ).toFixed(1),
                            dist: report.runtime.cacheCounts.distCaches
                              ? report.runtime.cacheCounts.distCaches
                                  .distFreshness +
                                report.runtime.cacheCounts.distCaches
                                  .distContentSha256 +
                                report.runtime.cacheCounts.distCaches
                                  .distStageSha256
                              : 0,
                          })}
                        </span>
                      )}
                    </>
                  )}
                  {report.runtime.packMutex && (
                    <span
                      className={`pill ${report.runtime.packMutex.waitingCount > 0 ? "warn" : ""}`}
                    >
                      {t("doctor.runtime.pack_mutex", {
                        active: report.runtime.packMutex.activeLocks,
                        waiting: report.runtime.packMutex.waitingCount,
                      })}
                    </span>
                  )}
                  {(report.runtime.truncatedJobs !== undefined ||
                    report.runtime.reapedOrphanJobs !== undefined) && (
                    <span className="pill">
                      {t("doctor.runtime.job_cleanup", {
                        truncated: report.runtime.truncatedJobs ?? 0,
                        reaped: report.runtime.reapedOrphanJobs ?? 0,
                      })}
                    </span>
                  )}
                  {report.runtime.llmStats && (
                    <>
                      <span className="pill">
                        {t("doctor.runtime.llm_stats", {
                          requests: report.runtime.llmStats.llmRequests,
                          retries: report.runtime.llmStats.llmRetries,
                          rateLimited: report.runtime.llmStats.llmRateLimited,
                        })}
                      </span>
                      <span
                        className={`pill ${
                          report.runtime.llmStats.llmCircuitOpen > 0
                            ? "warn"
                            : "ok"
                        }`}
                      >
                        {report.runtime.llmStats.llmCircuitOpen > 0
                          ? t("doctor.runtime.llm_circuit_open", {
                              count: report.runtime.llmStats.llmCircuitOpen,
                            })
                          : t("doctor.runtime.llm_circuit_ok")}
                      </span>
                      {(report.runtime.llmStats.llmTimeouts !== undefined ||
                        report.runtime.llmStats.llmInvalidJson !== undefined ||
                        report.runtime.llmStats.llmUpstreamErrors !==
                          undefined) && (
                        <span
                          className={`pill ${
                            (report.runtime.llmStats.llmTimeouts ?? 0) +
                              (report.runtime.llmStats.llmInvalidJson ?? 0) +
                              (report.runtime.llmStats.llmUpstreamErrors ?? 0) >
                            0
                              ? "warn"
                              : ""
                          }`}
                        >
                          {t("doctor.runtime.llm_failures", {
                            timeouts: report.runtime.llmStats.llmTimeouts ?? 0,
                            invalidJson:
                              report.runtime.llmStats.llmInvalidJson ?? 0,
                            upstream:
                              report.runtime.llmStats.llmUpstreamErrors ?? 0,
                          })}
                        </span>
                      )}
                    </>
                  )}
                </div>
              )}
          </>
        )}
      </div>

      <div className="panel">
        <div className="panel-header">
          <h3 className="panel-title">{t("doctor.gates_title")}</h3>
          <span className="muted">{t("doctor.gates_hint")}</span>
        </div>
        {(isContainer || !canRunWorkspaceTasks) && (
          <div
            className="banner info"
            role="status"
            aria-live="polite"
            style={{ marginBottom: 10 }}
          >
            {t("doctor.container_banner")}
          </div>
        )}
        <div className="row" role="group" aria-label={t("doctor.gates_title")}>
          <button
            type="button"
            className="primary"
            aria-disabled={taskBusy || !canRunWorkspaceTasks}
            title={
              !canRunWorkspaceTasks
                ? t("doctor.container_gate_disabled")
                : undefined
            }
            onClick={() => {
              if (!taskBusy && canRunWorkspaceTasks)
                void triggerTask("ci:fast");
            }}
          >
            {t("doctor.gate.ci_fast")}
          </button>
          <button
            type="button"
            aria-disabled={taskBusy || !canRunWorkspaceTasks}
            title={
              !canRunWorkspaceTasks
                ? t("doctor.container_gate_disabled")
                : undefined
            }
            onClick={() => {
              if (!taskBusy && canRunWorkspaceTasks)
                void triggerTask("format:check");
            }}
          >
            format:check
          </button>
          <button
            type="button"
            aria-disabled={taskBusy || !canRunWorkspaceTasks}
            title={
              !canRunWorkspaceTasks
                ? t("doctor.container_gate_disabled")
                : undefined
            }
            onClick={() => {
              if (!taskBusy && canRunWorkspaceTasks)
                void triggerTask("build:server");
            }}
          >
            build:server
          </button>
          <button
            type="button"
            className="ok"
            aria-disabled={taskBusy || !canRunWorkspaceTasks}
            title={
              !canRunWorkspaceTasks
                ? t("doctor.container_gate_disabled")
                : undefined
            }
            onClick={() => {
              if (!taskBusy && canRunWorkspaceTasks)
                void triggerTask("stage:packs");
            }}
          >
            {t("doctor.gate.stage_packs")}
          </button>
          <button
            type="button"
            aria-disabled={taskBusy || !canRunWorkspaceTasks}
            title={
              !canRunWorkspaceTasks
                ? t("doctor.container_gate_disabled")
                : undefined
            }
            onClick={() => {
              if (!taskBusy && canRunWorkspaceTasks)
                void triggerTask("test:godot");
            }}
          >
            test:godot
          </button>
          <button
            type="button"
            aria-disabled={taskBusy || !canRunWorkspaceTasks}
            title={
              !canRunWorkspaceTasks
                ? t("doctor.container_gate_disabled")
                : undefined
            }
            onClick={() => {
              if (!taskBusy && canRunWorkspaceTasks)
                void triggerTask("test:nakama-smoke");
            }}
          >
            test:nakama-smoke
          </button>
          {activeJobId && activeJob?.status === "running" && (
            <button
              type="button"
              className="danger"
              aria-disabled={cancelingJob}
              onClick={() => {
                if (!cancelingJob) void handleCancelActiveJob();
              }}
            >
              {cancelingJob
                ? t("common.canceling")
                : t("doctor.cancel_running")}
            </button>
          )}
        </div>
      </div>

      <div className="panel">
        <div className="panel-header">
          <h3 className="panel-title">
            {t("doctor.matrix_title", { count: report?.packs.length ?? 0 })}
          </h3>
          {activePackId && (
            <span className="pill info">
              {t("doctor.active_pack", { packId: activePackId })}
            </span>
          )}
        </div>
        <div className="table-wrap">
          <table
            aria-label={t("doctor.matrix_title", {
              count: report?.packs.length ?? 0,
            })}
          >
            <thead>
              <tr>
                <th scope="col">{t("doctor.th.pack")}</th>
                <th scope="col">{t("doctor.th.source")}</th>
                <th scope="col">{t("doctor.th.compat")}</th>
                <th scope="col">{t("doctor.th.dist")}</th>
                <th scope="col">{t("doctor.th.staging")}</th>
                <th scope="col">{t("doctor.th.diagnostics")}</th>
                <th scope="col">{t("doctor.th.gates")}</th>
              </tr>
            </thead>
            <tbody>
              {(report?.packs ?? []).map((p) => (
                <PackMatrixRow
                  key={p.packId}
                  pack={p}
                  trustUpdating={trustingPackId === p.packId}
                  anyTrustUpdating={trustingPackId !== null}
                  taskBusy={taskBusy}
                  canRunWorkspaceTasks={canRunWorkspaceTasks}
                  onToggleTrust={(id, next) => void handleToggleTrust(id, next)}
                  onTriggerTask={(task, id) => void triggerTask(task, id)}
                />
              ))}
              {report && report.packs.length === 0 && (
                <tr>
                  <td colSpan={7} className="muted">
                    {t("doctor.empty_packs")}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      <LiveJobConsole
        jobs={jobs}
        activeJobId={activeJobId}
        cancelingJob={cancelingJob}
        onSelectJob={setActiveJobId}
        onCancelJob={() => void handleCancelActiveJob()}
        onJobDone={handleJobDone}
        onStreamError={handleStreamError}
        onClipboardError={(msg) => {
          setErrorRetry(null);
          setRetryPackId(null);
          setErrorBanner({ kind: "error", text: msg });
        }}
      />
    </div>
  );
}
