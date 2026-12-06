import { useEffect, useRef, useState } from "react";
import type {
  DoctorReport,
  JobRecord,
} from "../../../server/studio-types.js";
import { studioApi, subscribeToJobStream } from "../api.js";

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
  const [error, setError] = useState<string | null>(null);
  const consoleRef = useRef<HTMLDivElement | null>(null);

  const loadDoctor = async () => {
    setLoading(true);
    setError(null);
    try {
      const [doc, jobList] = await Promise.all([
        studioApi.getDoctor(),
        studioApi.listJobs(),
      ]);
      setReport(doc);
      setJobs(jobList.jobs);
      if (!activeJobId && jobList.jobs[0]) {
        setActiveJobId(jobList.jobs[0].jobId);
        setStreamOutput(jobList.jobs[0].output);
        setStreamStatus(jobList.jobs[0].status);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadDoctor();
  }, []);

  useEffect(() => {
    if (!activeJobId) return;
    const unsub = subscribeToJobStream(activeJobId, {
      onSnapshot: (snap) => {
        setStreamOutput(snap.output);
        setStreamStatus(snap.status);
      },
      onChunk: (chunk) => {
        setStreamOutput((prev) => prev + chunk);
      },
      onDone: (done) => {
        setStreamStatus(done.status);
        void studioApi.listJobs().then((r) => setJobs(r.jobs));
        void studioApi.getDoctor().then((r) => setReport(r));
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

  const triggerTask = async (task: string, packId?: string) => {
    setError(null);
    try {
      const job = await studioApi.runDoctorTask(task, packId);
      setJobs((prev) => [job, ...prev.filter((j) => j.jobId !== job.jobId)]);
      setActiveJobId(job.jobId);
      setStreamOutput(job.output);
      setStreamStatus(job.status);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const activeJob = jobs.find((j) => j.jobId === activeJobId) ?? null;

  return (
    <div className="stack">
      {error && <div className="banner error">{error}</div>}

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
            <button onClick={() => void loadDoctor()} disabled={loading}>
              {loading ? "Scanning..." : "Refresh Checks"}
            </button>
          </div>
        </div>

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
                    style={{ fontSize: 11.5, marginTop: 4, wordBreak: "break-word" }}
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
        <div className="row">
          <button
            className="primary"
            onClick={() => void triggerTask("ci:fast")}
          >
            Run ci:fast
          </button>
          <button onClick={() => void triggerTask("format:check")}>
            format:check
          </button>
          <button onClick={() => void triggerTask("build:server")}>
            build:server
          </button>
          <button className="ok" onClick={() => void triggerTask("stage:packs")}>
            stage:packs (All Built Packs)
          </button>
          <button onClick={() => void triggerTask("test:godot")}>
            test:godot
          </button>
          <button onClick={() => void triggerTask("test:nakama-smoke")}>
            test:nakama-smoke
          </button>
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
          <table>
            <thead>
              <tr>
                <th>Pack</th>
                <th>Source</th>
                <th>engineCompat</th>
                <th>dist/ Status</th>
                <th>.local-packs</th>
                <th>Diagnostics</th>
                <th>Pack Gates</th>
              </tr>
            </thead>
            <tbody>
              {(report?.packs ?? []).map((p) => (
                <tr key={p.packId}>
                  <td>
                    <div style={{ fontWeight: 600 }}>{p.packId}</div>
                    <div className="muted mono">v{p.packVersion}</div>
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
                    {p.compat.errors.length === 0 &&
                      p.compat.warnings.length === 0 &&
                      p.stagingStatus !== "stale" && (
                        <span className="muted">
                          Matches {p.compat.protocolVersion} / SDK{" "}
                          {p.compat.sdkApiVersion}
                        </span>
                      )}
                  </td>
                  <td>
                    <div className="row">
                      <button
                        className="sm"
                        onClick={() => void triggerTask("pack:typecheck", p.packId)}
                      >
                        typecheck
                      </button>
                      <button
                        className="sm"
                        onClick={() => void triggerTask("pack:test", p.packId)}
                      >
                        test
                      </button>
                      <button
                        className="sm"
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
            {streamStatus && (
              <span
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
              style={{ width: 280 }}
              value={activeJobId ?? ""}
              onChange={(e) => {
                const id = e.target.value || null;
                setActiveJobId(id);
                const found = jobs.find((j) => j.jobId === id);
                if (found) {
                  setStreamOutput(found.output);
                  setStreamStatus(found.status);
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
        <div className="console" ref={consoleRef}>
          {streamOutput || "Run any check or pack task above to stream live stdout/stderr here."}
        </div>
      </div>
    </div>
  );
}
