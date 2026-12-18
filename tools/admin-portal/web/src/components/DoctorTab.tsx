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

type Props = {
  activePackId: string | null;
  onPacksChanged: () => void;
  onOpenSettings?: () => void;
};

type PackMatrixRowProps = {
  pack: DoctorPackCheck;
  trustUpdating: boolean;
  anyTrustUpdating: boolean;
  taskBusy: boolean;
  onToggleTrust: (packId: string, trusted: boolean) => void;
  onTriggerTask: (task: string, packId: string) => void;
};

const PackMatrixRow = memo(function PackMatrixRow({
  pack: p,
  trustUpdating,
  anyTrustUpdating,
  taskBusy,
  onToggleTrust,
  onTriggerTask,
}: PackMatrixRowProps) {
  return (
    <tr>
      <td>
        <div style={{ fontWeight: 600 }}>{p.packId}</div>
        <div className="muted mono">v{p.packVersion}</div>
        <div className="row" style={{ gap: 6, marginTop: 4 }}>
          <span className={p.trust.trusted ? "pill ok" : "pill warn"}>
            {p.trust.trusted ? "Trusted" : "Untrusted"}
          </span>
          <button
            type="button"
            className="sm"
            aria-label={`${p.trust.trusted ? "Revoke trust for" : "Trust scripts for"} ${p.packId}`}
            disabled={anyTrustUpdating}
            onClick={(e) => {
              e.stopPropagation();
              onToggleTrust(p.packId, !p.trust.trusted);
            }}
          >
            {trustUpdating
              ? "Updating..."
              : p.trust.trusted
                ? "Revoke Trust"
                : "Trust Pack Scripts"}
          </button>
        </div>
        {p.studioConfigError && (
          <div className="banner warn" style={{ marginTop: 6 }}>
            {p.studioConfigError}
          </div>
        )}
      </td>
      <td>
        <span className="pill">{p.source}</span>
      </td>
      <td>
        <span className={`pill ${p.compat.ok ? "ok" : "error"}`}>
          {p.compat.ok ? "COMPATIBLE" : "INCOMPATIBLE"}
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
      </td>
      <td style={{ maxWidth: 340 }}>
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
            Untrusted:{" "}
            {p.trust.reason ?? "Click Trust Pack Scripts to enable pack gates."}
          </div>
        )}
        {p.distFreshness !== "fresh" && (
          <div style={{ color: "var(--warn)", fontSize: 12 }}>
            dist/ {p.distFreshness}: run pack:build
            {p.trust.trusted ? "" : " (after trusting scripts)"}.
          </div>
        )}
        {p.stagingStatus === "unstaged" && p.hasDist && (
          <div className="muted" style={{ fontSize: 12 }}>
            Built dist/ is unstaged: run stage:packs above.
          </div>
        )}
        {p.compat.errors.length === 0 &&
          p.compat.warnings.length === 0 &&
          p.trust.trusted &&
          p.distFreshness === "fresh" &&
          p.stagingStatus === "fresh" && (
            <span className="muted">
              Matches {p.compat.protocolVersion} / SDK {p.compat.sdkApiVersion}
            </span>
          )}
      </td>
      <td>
        <div className="row">
          <button
            type="button"
            className="sm"
            aria-label={`Run typecheck for ${p.packId}`}
            disabled={!p.trust.trusted || taskBusy}
            title={
              !p.trust.trusted
                ? "Trust pack scripts to run pack gates"
                : taskBusy
                  ? "Wait for the active job to finish"
                  : "Run pack typecheck"
            }
            onClick={() => onTriggerTask("pack:typecheck", p.packId)}
          >
            typecheck
          </button>
          <button
            type="button"
            className="sm"
            aria-label={`Run test for ${p.packId}`}
            disabled={!p.trust.trusted || taskBusy}
            title={
              !p.trust.trusted
                ? "Trust pack scripts to run pack gates"
                : taskBusy
                  ? "Wait for the active job to finish"
                  : "Run pack tests"
            }
            onClick={() => onTriggerTask("pack:test", p.packId)}
          >
            test
          </button>
          <button
            type="button"
            className="sm"
            aria-label={`Run build for ${p.packId}`}
            disabled={!p.trust.trusted || taskBusy}
            title={
              !p.trust.trusted
                ? "Trust pack scripts to run pack gates"
                : taskBusy
                  ? "Wait for the active job to finish"
                  : "Build pack"
            }
            onClick={() => onTriggerTask("pack:build", p.packId)}
          >
            build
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
};

const LiveJobConsole = memo(function LiveJobConsole({
  jobs,
  activeJobId,
  cancelingJob,
  onSelectJob,
  onCancelJob,
  onJobDone,
  onStreamError,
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
  const displayStatus = status ?? activeJob?.status ?? null;

  return (
    <div className="panel">
      <div className="panel-header">
        <div className="row">
          <h3 className="panel-title">{t("doctor.live_console")}</h3>
          {activeJobId && displayStatus === "running" && (
            <button
              type="button"
              className="sm danger"
              aria-disabled={cancelingJob}
              onClick={() => {
                if (cancelingJob) return;
                onCancelJob();
                scrollRef.current?.focus();
              }}
            >
              {cancelingJob ? "Cancelling..." : "Cancel Job"}
            </button>
          )}
          {reconnectingAttempt > 0 && (
            <span className="pill warn">
              {t("common.stream.reconnecting", {
                attempt: reconnectingAttempt,
              })}
            </span>
          )}
          {streamError && (
            <button type="button" className="sm" onClick={reconnect}>
              {t("common.stream.reconnect")}
            </button>
          )}
          {!isAtBottom && output && (
            <button
              type="button"
              className="sm ghost"
              onClick={() => {
                jumpToLatest();
                scrollRef.current?.focus();
              }}
            >
              {t("common.stream.jump_latest")}
            </button>
          )}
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
            aria-label="Job History"
            style={{ width: "min(280px, 100%)" }}
            value={activeJobId ?? ""}
            onChange={(e) => onSelectJob(e.target.value || null)}
          >
            <option value="">Select a job run...</option>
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
        {announcement}
      </div>
      {activeJob && (
        <div className="muted mono" style={{ marginBottom: 8 }}>
          cwd: {activeJob.cwd}
        </div>
      )}
      <div
        className="console"
        ref={scrollRef}
        onScroll={handleScroll}
        role="log"
        tabIndex={output ? 0 : -1}
        aria-label="Live Job Output Console"
        aria-live="off"
        aria-busy={displayStatus === "running"}
      >
        {output ||
          "Run any check or pack task above to stream live stdout/stderr here."}
      </div>
    </div>
  );
});

export function DoctorTab({
  activePackId,
  onPacksChanged,
  onOpenSettings,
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
  const [statusAnnouncement, setStatusAnnouncement] = useState("");

  const mountedRef = useRef(false);
  const hasLoadedRef = useRef(false);
  const loadRef = useRef<AbortController | null>(null);
  const loadGenRef = useRef(0);
  const jobRef = useRef(activeJobId);
  jobRef.current = activeJobId;
  const onPacksChangedRef = useRef(onPacksChanged);
  onPacksChangedRef.current = onPacksChanged;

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
    try {
      const [doc, jobList] = await Promise.all([
        studioApi.getDoctor(signal),
        studioApi.listJobs(signal),
      ]);
      if (stale()) return;
      setReport(doc);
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
    };
  }, [loadDoctor]);

  const activeJob = useMemo(
    () => jobs.find((j) => j.jobId === activeJobId) ?? null,
    [jobs, activeJobId],
  );
  const taskBusy = startingTask || activeJob?.status === "running";

  const triggerTask = useCallback(
    async (task: string, packId?: string) => {
      if (startingTask || activeJob?.status === "running") return;
      loadGenRef.current++;
      loadRef.current?.abort();
      setLoading(false);
      setErrorBanner(null);
      setStartingTask(true);
      try {
        const job = await studioApi.runDoctorTask(task, packId);
        if (!mountedRef.current) return;
        setJobs((prev) => [job, ...prev.filter((j) => j.jobId !== job.jobId)]);
        setActiveJobId(job.jobId);
      } catch (err) {
        if (!mountedRef.current) return;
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
          onDismiss={() => setErrorBanner(null)}
          onRetry={!report ? () => void loadDoctor() : undefined}
          onOpenSettings={onOpenSettings}
        />
      )}

      <div className="panel">
        <div className="panel-header">
          <div>
            <h2 className="panel-title">{t("doctor.title")}</h2>
            <div className="muted">
              Verifies Node/Docker/Godot environment, protocol/SDK contracts,
              Nakama ES5 bundle budget, and every discovered pack&apos;s{" "}
              <span className="mono">engineCompat</span>.
            </div>
          </div>
          <div className="row">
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
            Running platform and pack health checks...
          </div>
        )}

        {report && (
          <div className="grid-4">
            {report.checks.map((chk) => (
              <div key={chk.id} className="stat-card">
                <div className="row-between">
                  <span className="stat-label">{chk.label}</span>
                  <span className={`pill ${chk.status}`}>
                    <span className="dot" />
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
        )}
      </div>

      <div className="panel">
        <div className="panel-header">
          <h3 className="panel-title">Quick Platform Gates &amp; Staging</h3>
          <span className="muted">
            Whitelisted tasks run safely from repository root (
            <span className="mono">stage:packs</span> auto-includes built
            external packs via <span className="mono">TCG_PACKS</span>).
          </span>
        </div>
        <div className="row" role="group" aria-label="Quick Platform Gates">
          <button
            type="button"
            className="primary"
            disabled={taskBusy}
            onClick={() => void triggerTask("ci:fast")}
          >
            Run ci:fast
          </button>
          <button
            type="button"
            disabled={taskBusy}
            onClick={() => void triggerTask("format:check")}
          >
            format:check
          </button>
          <button
            type="button"
            disabled={taskBusy}
            onClick={() => void triggerTask("build:server")}
          >
            build:server
          </button>
          <button
            type="button"
            className="ok"
            disabled={taskBusy}
            onClick={() => void triggerTask("stage:packs")}
          >
            stage:packs (All Built Packs)
          </button>
          <button
            type="button"
            disabled={taskBusy}
            onClick={() => void triggerTask("test:godot")}
          >
            test:godot
          </button>
          <button
            type="button"
            disabled={taskBusy}
            onClick={() => void triggerTask("test:nakama-smoke")}
          >
            test:nakama-smoke
          </button>
          {activeJobId && activeJob?.status === "running" && (
            <button
              type="button"
              className="danger"
              disabled={cancelingJob}
              onClick={() => void handleCancelActiveJob()}
            >
              {cancelingJob ? "Cancelling..." : "Cancel Running Job"}
            </button>
          )}
        </div>
      </div>

      <div className="panel">
        <div className="panel-header">
          <h3 className="panel-title">
            Pack Contract Compatibility Matrix ({report?.packs.length ?? 0})
          </h3>
          {activePackId && (
            <span className="pill info">Active Pack: {activePackId}</span>
          )}
        </div>
        <div className="table-wrap">
          <table aria-label="Pack Contract Compatibility Matrix">
            <thead>
              <tr>
                <th scope="col">Pack</th>
                <th scope="col">Source</th>
                <th scope="col">engineCompat</th>
                <th scope="col">dist/ Status</th>
                <th scope="col">.local-packs</th>
                <th scope="col">Diagnostics</th>
                <th scope="col">Pack Gates</th>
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
                  onToggleTrust={(id, next) => void handleToggleTrust(id, next)}
                  onTriggerTask={(task, id) => void triggerTask(task, id)}
                />
              ))}
              {report && report.packs.length === 0 && (
                <tr>
                  <td colSpan={7} className="muted">
                    No packs discovered yet. Mount an external pack from the top
                    bar.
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
      />
    </div>
  );
}
