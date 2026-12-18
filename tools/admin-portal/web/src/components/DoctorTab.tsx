import { useEffect, useRef, useState } from "react";
import type { DoctorReport, JobRecord } from "../../../server/studio-types.js";
import {
  appendBoundedLog,
  isAbortError,
  studioApi,
  subscribeToJobStream,
} from "../api.js";

type Props = {
  activePackId: string | null;
  onPacksChanged: () => void;
};

export function DoctorTab({ activePackId, onPacksChanged }: Props) {
  const [report, setReport] = useState<DoctorReport | null>(null);
  const [jobs, setJobs] = useState<JobRecord[]>([]);
  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const [streamOutput, setStreamOutput] = useState<string>("");
  const [streamStatus, setStreamStatus] = useState<JobRecord["status"] | null>(
    null,
  );
  const [loading, setLoading] = useState(false);
  const [startingTask, setStartingTask] = useState(false);
  const [cancelingJob, setCancelingJob] = useState(false);
  const [trustingPackId, setTrustingPackId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const consoleRef = useRef<HTMLDivElement | null>(null);

  const mountedRef = useRef(false);
  const loadRef = useRef<AbortController | null>(null);
  const loadGenRef = useRef(0);
  const jobRef = useRef(activeJobId);
  jobRef.current = activeJobId;
  const loadDoctor = async () => {
    loadRef.current?.abort();
    const controller = new AbortController();
    loadRef.current = controller;
    const gen = ++loadGenRef.current;
    const { signal } = controller;
    const stale = () =>
      !mountedRef.current || signal.aborted || gen !== loadGenRef.current;
    setLoading(true);
    setError(null);
    try {
      const [doc, jobList] = await Promise.all([
        studioApi.getDoctor(signal),
        studioApi.listJobs(signal),
      ]);
      if (stale()) return;
      setReport(doc);
      setJobs(jobList.jobs);
      if (!jobRef.current && jobList.jobs[0]) {
        setActiveJobId(jobList.jobs[0].jobId);
        setStreamOutput(appendBoundedLog("", jobList.jobs[0].output));
        setStreamStatus(jobList.jobs[0].status);
      }
    } catch (err) {
      if (stale() || isAbortError(err)) return;
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (mountedRef.current && gen === loadGenRef.current) setLoading(false);
    }
  };

  useEffect(() => {
    mountedRef.current = true;
    void loadDoctor();
    return () => {
      mountedRef.current = false;
      loadRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (!activeJobId) return;
    const selected = jobs.find((j) => j.jobId === activeJobId);
    if (selected && selected.status !== "running") return;
    const unsub = subscribeToJobStream(activeJobId, {
      onSnapshot: (snap) => {
        if (!mountedRef.current || jobRef.current !== activeJobId) return;
        setStreamOutput(appendBoundedLog("", snap.output));
        setStreamStatus(snap.status);
      },
      onChunk: (chunk) => {
        if (!mountedRef.current || jobRef.current !== activeJobId) return;
        setStreamOutput((prev) => appendBoundedLog(prev, chunk));
      },
      onError: (err) => {
        if (mountedRef.current && jobRef.current === activeJobId)
          setError(err.message);
      },
      onDone: (done) => {
        if (!mountedRef.current || jobRef.current !== activeJobId) return;
        setStreamStatus(done.status);
        void loadDoctor();
        onPacksChanged();
      },
    });
    return unsub;
  }, [activeJobId]);

  useEffect(() => {
    if (consoleRef.current) {
      consoleRef.current.scrollTop = consoleRef.current.scrollHeight;
    }
  }, [streamOutput]);

  const taskBusy = startingTask || streamStatus === "running";

  const triggerTask = async (task: string, packId?: string) => {
    if (taskBusy) return;
    loadGenRef.current++;
    loadRef.current?.abort();
    setLoading(false);
    setError(null);
    setStartingTask(true);
    try {
      const job = await studioApi.runDoctorTask(task, packId);
      if (!mountedRef.current) return;
      setJobs((prev) => [job, ...prev.filter((j) => j.jobId !== job.jobId)]);
      setActiveJobId(job.jobId);
      setStreamOutput(appendBoundedLog("", job.output));
      setStreamStatus(job.status);
    } catch (err) {
      if (!mountedRef.current) return;
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (mountedRef.current) setStartingTask(false);
    }
  };

  const handleCancelActiveJob = async () => {
    if (!activeJobId || cancelingJob) return;
    setCancelingJob(true);
    try {
      const job = await studioApi.cancelJob(activeJobId);
      if (mountedRef.current && jobRef.current === job.jobId) {
        setStreamStatus(job.status);
        setJobs((prev) => prev.map((j) => (j.jobId === job.jobId ? job : j)));
      }
    } catch (err) {
      if (mountedRef.current)
        setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (mountedRef.current) setCancelingJob(false);
    }
  };

  const activeJob = jobs.find((j) => j.jobId === activeJobId) ?? null;

  return (
    <div className="stack">
      {error && (
        <div className="banner error row-between" role="alert">
          <span>{error}</span>
          <div className="row">
            {!report && (
              <button
                type="button"
                className="sm"
                onClick={() => void loadDoctor()}
              >
                Retry
              </button>
            )}
            <button type="button" className="sm" onClick={() => setError(null)}>
              Dismiss
            </button>
          </div>
        </div>
      )}

      <div className="panel">
        <div className="panel-header">
          <div>
            <h2 className="panel-title">
              Platform Upgrade &amp; Health Doctor
            </h2>
            <div className="muted">
              Verifies Node/Docker/Godot environment, protocol/SDK contracts,
              Nakama ES5 bundle budget, and every discovered pack&apos;s{" "}
              <span className="mono">engineCompat</span>.
            </div>
          </div>
          <div className="row">
            <button
              type="button"
              onClick={() => void loadDoctor()}
              disabled={loading}
            >
              {loading ? "Scanning..." : "Refresh Checks"}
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
          {activeJobId && streamStatus === "running" && (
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
                <tr key={p.packId}>
                  <td>
                    <div style={{ fontWeight: 600 }}>{p.packId}</div>
                    <div className="muted mono">v{p.packVersion}</div>
                    <div className="row" style={{ gap: 6, marginTop: 4 }}>
                      <span
                        className={p.trust.trusted ? "pill ok" : "pill warn"}
                      >
                        {p.trust.trusted ? "Trusted" : "Untrusted"}
                      </span>
                      <button
                        type="button"
                        className="sm"
                        aria-label={`${p.trust.trusted ? "Revoke trust for" : "Trust scripts for"} ${p.packId}`}
                        disabled={trustingPackId !== null}
                        onClick={async (e) => {
                          e.stopPropagation();
                          setTrustingPackId(p.packId);
                          try {
                            await studioApi.setPackTrust(
                              p.packId,
                              !p.trust.trusted,
                            );
                            if (mountedRef.current) {
                              onPacksChanged();
                              void loadDoctor();
                            }
                          } catch (err) {
                            if (mountedRef.current)
                              setError(
                                err instanceof Error
                                  ? err.message
                                  : String(err),
                              );
                          } finally {
                            if (mountedRef.current) setTrustingPackId(null);
                          }
                        }}
                      >
                        {trustingPackId === p.packId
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
                      <div
                        key={i}
                        style={{ color: "var(--err)", fontSize: 12 }}
                      >
                        {e}
                      </div>
                    ))}
                    {p.compat.warnings.map((w, i) => (
                      <div
                        key={i}
                        style={{ color: "var(--warn)", fontSize: 12 }}
                      >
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
                        {p.trust.reason ??
                          "Click Trust Pack Scripts to enable pack gates."}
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
                          Matches {p.compat.protocolVersion} / SDK{" "}
                          {p.compat.sdkApiVersion}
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
                        onClick={() =>
                          void triggerTask("pack:typecheck", p.packId)
                        }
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
                        onClick={() => void triggerTask("pack:test", p.packId)}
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
                        onClick={() => void triggerTask("pack:build", p.packId)}
                      >
                        build
                      </button>
                    </div>
                  </td>
                </tr>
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

      <div className="panel">
        <div className="panel-header">
          <div className="row">
            <h3 className="panel-title">Live Job Console</h3>
            {activeJobId && streamStatus === "running" && (
              <button
                type="button"
                className="sm danger"
                disabled={cancelingJob}
                onClick={() => void handleCancelActiveJob()}
              >
                {cancelingJob ? "Cancelling..." : "Cancel Job"}
              </button>
            )}
            {streamStatus && (
              <span
                role="status"
                aria-live="polite"
                className={`pill ${
                  streamStatus === "succeeded"
                    ? "ok"
                    : streamStatus === "failed"
                      ? "error"
                      : "info"
                }`}
              >
                {streamStatus.toUpperCase()}
              </span>
            )}
          </div>
          <div className="row">
            <select
              aria-label="Job History"
              style={{ width: "min(280px, 100%)" }}
              value={activeJobId ?? ""}
              onChange={(e) => {
                const id = e.target.value || null;
                setActiveJobId(id);
                const found = jobs.find((j) => j.jobId === id);
                if (found) {
                  setStreamOutput(appendBoundedLog("", found.output));
                  setStreamStatus(found.status);
                } else {
                  setStreamOutput("");
                  setStreamStatus(null);
                }
              }}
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
        {activeJob && (
          <div className="muted mono" style={{ marginBottom: 8 }}>
            cwd: {activeJob.cwd}
          </div>
        )}
        <div
          className="console"
          ref={consoleRef}
          role="log"
          tabIndex={0}
          aria-label="Live Job Output Console"
          aria-live="polite"
        >
          {streamOutput ||
            "Run any check or pack task above to stream live stdout/stderr here."}
        </div>
      </div>
    </div>
  );
}
