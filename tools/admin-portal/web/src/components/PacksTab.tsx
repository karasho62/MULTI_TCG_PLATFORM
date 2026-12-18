import { useEffect, useRef, useState } from "react";
import type {
  DeckSubmission,
  FormatPolicy,
  PresetDeckSpec,
} from "@tcg/platform-kernel";
import type {
  JobRecord,
  PackDetail,
  PackSummary,
} from "../../../server/studio-types.js";
import {
  appendBoundedLog,
  isAbortError,
  studioApi,
  subscribeToJobStream,
} from "../api.js";

function parseJsonObject(raw: string, label: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(raw);
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`${label} must be a JSON object`);
  }
  return parsed as Record<string, unknown>;
}

type Props = {
  packs: PackSummary[];
  activePackId: string | null;
  onSelectPack: (packId: string) => void;
  onRefreshPacks: () => void;
};

type SubView = "formats" | "presets" | "board";
const SUBVIEW_ORDER: SubView[] = ["formats", "presets", "board"];

export function PacksTab({
  packs,
  activePackId,
  onSelectPack,
  onRefreshPacks,
}: Props) {
  const [saving, setSaving] = useState(false);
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
  const [message, setMessage] = useState<{
    kind: "ok" | "error";
    text: string;
  } | null>(null);
  const [jobLog, setJobLog] = useState<string>("");
  const [activeJob, setActiveJob] = useState<JobRecord | null>(null);
  const jobUnsubRef = useRef<(() => void) | null>(null);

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
  const loadDetail = async (packId: string) => {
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
    setValidateResult(null);
    setLoadingDetail(true);
    try {
      const d = await studioApi.getPackDetail(packId, controller.signal);
      if (stale()) return;
      setDetail(d);
    } catch (err) {
      if (stale() || isAbortError(err)) return;
      setMessage({
        kind: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      if (!stale()) setLoadingDetail(false);
    }
  };

  useEffect(() => {
    mountedRef.current = true;
    activePackRef.current = activePackId;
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
    setActiveJob(null);
    setJobLog("");
    if (activePackId) void loadDetail(activePackId);
    return () => {
      mountedRef.current = false;
      activePackRef.current = null;
      loadGenRef.current++;
      jobGenRef.current++;
      loadAbortRef.current?.abort();
      jobUnsubRef.current?.();
      jobUnsubRef.current = null;
    };
  }, [activePackId]);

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

  const runPackJob = async (task: string, packId?: string) => {
    const gen = ++jobGenRef.current;
    const stale = () =>
      gen !== jobGenRef.current || activePackRef.current !== activePackId;
    setMessage(null);
    try {
      jobUnsubRef.current?.();
      jobUnsubRef.current = null;
      const job = await studioApi.runDoctorTask(task, packId);
      if (stale()) return;
      setActiveJob(job);
      setJobLog(appendBoundedLog("", job.output));
      jobUnsubRef.current = subscribeToJobStream(job.jobId, {
        onSnapshot: (snap) => setJobLog(appendBoundedLog("", snap.output)),
        onChunk: (chunk) => setJobLog((prev) => appendBoundedLog(prev, chunk)),
        onError: (err) => {
          if (!stale()) setMessage({ kind: "error", text: err.message });
        },
        onDone: (done) => {
          if (stale()) return;
          setActiveJob((prev) =>
            prev
              ? { ...prev, status: done.status, exitCode: done.exitCode }
              : null,
          );
          onRefreshPacks();
          if (activePackId) void loadDetail(activePackId);
        },
      });
    } catch (err) {
      if (!stale()) setMessage({ kind: "error", text: String(err) });
    }
  };
  const handleSelectFormat = (formatId: string) => {
    formatDirty.current = false;
    setSelectedFormatId(formatId);
    const found = detail?.manifest.formats.find((f) => f.formatId === formatId);
    setFormatJson(found ? JSON.stringify(found, null, 2) : "");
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
      setMessage({
        kind: "error",
        text: `Format JSON is invalid: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  };

  const handleSaveFormat = async () => {
    if (!detail) return;
    const targetPackId = detail.summary.packId;
    setSaving(true);
    setMessage(null);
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
      loadAbortRef.current?.abort();
      setDetail(updated);
      formatDirty.current = false;
      setSelectedFormatId(edited.formatId);
      setFormatJson(JSON.stringify(edited, null, 2));
      setMessage({
        kind: "ok",
        text: `Saved format '${edited.formatId}' to manifest.json and re-validated all presets.`,
      });
      onRefreshPacks();
    } catch (err) {
      if (mountedRef.current && activePackRef.current === targetPackId) {
        setMessage({
          kind: "error",
          text: err instanceof Error ? err.message : String(err),
        });
      }
    } finally {
      if (mountedRef.current) setSaving(false);
    }
  };

  const handleSelectPreset = (presetId: string) => {
    presetDirty.current = false;
    setSelectedPresetId(presetId);
    setValidateResult(null);
    const found = detail?.manifest.presets.find((p) => p.id === presetId);
    setPresetJson(found ? JSON.stringify(found, null, 2) : "");
  };

  const handleSavePreset = async () => {
    if (!detail) return;
    const targetPackId = detail.summary.packId;
    setSaving(true);
    setMessage(null);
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
      loadAbortRef.current?.abort();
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
        setMessage({
          kind: "error",
          text: err instanceof Error ? err.message : String(err),
        });
      }
    } finally {
      if (mountedRef.current) setSaving(false);
    }
  };

  const handleValidateEditedPreset = async () => {
    if (!detail) return;
    const targetPackId = detail.summary.packId;
    setMessage(null);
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
    } catch (err) {
      if (mountedRef.current && activePackRef.current === targetPackId) {
        setMessage({
          kind: "error",
          text: err instanceof Error ? err.message : String(err),
        });
      }
    }
  };

  const handleSaveBoard = async () => {
    if (!detail) return;
    const targetPackId = detail.summary.packId;
    setSaving(true);
    setMessage(null);
    try {
      const parsed = parseJsonObject(boardJson, "Board JSON");
      const updated = await studioApi.updateBoard(targetPackId, parsed);
      if (!mountedRef.current || activePackRef.current !== targetPackId) return;
      loadAbortRef.current?.abort();
      setDetail(updated);
      boardDirty.current = false;
      setBoardJson(JSON.stringify(updated.board, null, 2));
      setMessage({
        kind: "ok",
        text: `Saved board topology (${updated.board.cardZones.length} zones) to ${updated.manifest.boardFile}.`,
      });
      onRefreshPacks();
    } catch (err) {
      if (mountedRef.current && activePackRef.current === targetPackId) {
        setMessage({
          kind: "error",
          text: err instanceof Error ? err.message : String(err),
        });
      }
    } finally {
      if (mountedRef.current) setSaving(false);
    }
  };

  const handleUnmount = async (packDir: string) => {
    setMessage(null);
    try {
      await studioApi.unmountPack(packDir);
      if (mountedRef.current) onRefreshPacks();
    } catch (err) {
      if (mountedRef.current) {
        setMessage({
          kind: "error",
          text: err instanceof Error ? err.message : String(err),
        });
      }
    }
  };

  return (
    <div className="stack">
      {message && (
        <div
          className={`banner ${message.kind} row-between`}
          role={message.kind === "error" ? "alert" : "status"}
        >
          <span>{message.text}</span>
          <div className="row">
            {message.kind === "error" && activePackId && !detail && (
              <button
                className="sm"
                onClick={() => void loadDetail(activePackId)}
              >
                Retry
              </button>
            )}
            <button className="sm" onClick={() => setMessage(null)}>
              Dismiss
            </button>
          </div>
        </div>
      )}

      <div className="panel">
        <div className="panel-header">
          <div>
            <h2 className="panel-title">Mounted Packs ({packs.length})</h2>
            <div className="muted">
              Auto-discovered built-in packs, sibling external packs, and
              user-mounted external repositories.
            </div>
          </div>
          <button className="ok" onClick={() => void runPackJob("stage:packs")}>
            Stage All Built Packs to Nakama
          </button>
        </div>

        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Pack</th>
                <th>Source</th>
                <th>Cards / Formats / Presets</th>
                <th>Compat</th>
                <th>dist/</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {packs.map((p) => (
                <tr
                  key={p.packId}
                  tabIndex={0}
                  aria-selected={p.packId === activePackId}
                  className={`selectable ${p.packId === activePackId ? "selected" : ""}`}
                  onClick={() => onSelectPack(p.packId)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      onSelectPack(p.packId);
                    }
                  }}
                >
                  <td>
                    <div style={{ fontWeight: 650 }}>
                      {p.name.en}{" "}
                      <span className="muted mono">({p.packId})</span>
                    </div>
                    <div className="muted mono">v{p.packVersion}</div>
                    <span className={p.trust.trusted ? "pill ok" : "pill warn"}>
                      {p.trust.trusted ? "Trusted" : "Untrusted"}
                    </span>
                    <button
                      className="sm"
                      disabled={trustingPackId === p.packId}
                      onClick={async (e) => {
                        e.stopPropagation();
                        setTrustingPackId(p.packId);
                        try {
                          await studioApi.setPackTrust(
                            p.packId,
                            !p.trust.trusted,
                          );
                          if (mountedRef.current) onRefreshPacks();
                        } catch (err) {
                          if (mountedRef.current)
                            setMessage({ kind: "error", text: String(err) });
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
                    {p.studioConfigError && (
                      <div className="banner warn">{p.studioConfigError}</div>
                    )}
                    {p.loadError && (
                      <div className="banner error">{p.loadError}</div>
                    )}
                  </td>
                  <td>
                    <span className="pill">{p.source}</span>
                  </td>
                  <td>
                    {p.cardCount} cards &middot; {p.formatCount} formats
                    &middot; {p.presetCount} presets
                  </td>
                  <td>
                    <span className={`pill ${p.compat.ok ? "ok" : "error"}`}>
                      {p.compat.ok ? "OK" : "MISMATCH"}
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
                        className="sm primary"
                        disabled={!p.trust.trusted}
                        title={
                          p.trust.trusted
                            ? "Build pack"
                            : "Trust pack scripts before running commands"
                        }
                        onClick={() => void runPackJob("pack:build", p.packId)}
                      >
                        Build
                      </button>
                      <button
                        className="sm"
                        disabled={!p.trust.trusted}
                        title={
                          p.trust.trusted
                            ? "Run pack tests"
                            : "Trust pack scripts before running commands"
                        }
                        onClick={() => void runPackJob("pack:test", p.packId)}
                      >
                        Test
                      </button>
                      {p.source === "mounted" && (
                        <button
                          className="sm danger"
                          onClick={() => void handleUnmount(p.packDir)}
                        >
                          Unmount
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
              {packs.length === 0 && (
                <tr>
                  <td colSpan={6} className="muted">
                    No packs discovered yet. Click &ldquo;+ Mount External
                    Pack&rdquo; in the top bar to mount one.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {activeJob && (
          <div style={{ marginTop: 12 }}>
            <div className="row-between" style={{ marginBottom: 6 }}>
              <span className="mono">{activeJob.label}</span>
              {activeJob.status === "running" && (
                <button
                  onClick={async () => {
                    try {
                      const job = await studioApi.cancelJob(activeJob.jobId);
                      setActiveJob((prev) =>
                        prev?.jobId === job.jobId && prev.status === "running"
                          ? job
                          : prev,
                      );
                    } catch (err) {
                      setMessage({ kind: "error", text: String(err) });
                    }
                  }}
                >
                  Cancel Job
                </button>
              )}
              <span
                className={`pill ${
                  activeJob.status === "succeeded"
                    ? "ok"
                    : activeJob.status === "failed"
                      ? "error"
                      : "info"
                }`}
              >
                {activeJob.status}
              </span>
            </div>
            <div className="console">{jobLog}</div>
          </div>
        )}
      </div>

      {loadingDetail && !detail && activePackId && (
        <div className="panel muted">
          Loading pack details for <span className="mono">{activePackId}</span>
          ...
        </div>
      )}

      {detail && (
        <fieldset
          disabled={saving}
          className="panel"
          style={{ minWidth: 0, margin: 0 }}
        >
          <div className="panel-header">
            <div>
              <h3 className="panel-title">
                {detail.manifest.name.en} &mdash;{" "}
                <span className="mono">{detail.summary.packId}</span>
              </h3>
              <div className="muted mono">{detail.summary.packDir}</div>
            </div>
            <div className="row">
              <span className="pill info">
                Asset Namespace: {detail.summary.assetNamespace}
              </span>
              <span className="pill">
                Locales: {detail.manifest.locales.join(", ")}
              </span>
            </div>
          </div>

          <div
            className="subtabs"
            role="tablist"
            aria-label="Pack Sections"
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
                setSubView(nextView);
                document.getElementById(`pack-subtab-${nextView}`)?.focus();
              }
            }}
          >
            <button
              id="pack-subtab-formats"
              role="tab"
              aria-selected={subView === "formats"}
              aria-controls="pack-subpanel-formats"
              tabIndex={subView === "formats" ? 0 : -1}
              className={`subtab ${subView === "formats" ? "active" : ""}`}
              onClick={() => setSubView("formats")}
            >
              Formats, Banlists &amp; Overrides (
              {detail.manifest.formats.length})
            </button>
            <button
              id="pack-subtab-presets"
              role="tab"
              aria-selected={subView === "presets"}
              aria-controls="pack-subpanel-presets"
              tabIndex={subView === "presets" ? 0 : -1}
              className={`subtab ${subView === "presets" ? "active" : ""}`}
              onClick={() => setSubView("presets")}
            >
              Presets &amp; Deck Validator ({detail.manifest.presets.length})
            </button>
            <button
              id="pack-subtab-board"
              role="tab"
              aria-selected={subView === "board"}
              aria-controls="pack-subpanel-board"
              tabIndex={subView === "board" ? 0 : -1}
              className={`subtab ${subView === "board" ? "active" : ""}`}
              onClick={() => setSubView("board")}
            >
              Board Topology ({detail.board.cardZones.length} zones)
            </button>
          </div>

          {subView === "formats" && (
            <div
              className="stack"
              role="tabpanel"
              id="pack-subpanel-formats"
              aria-labelledby="pack-subtab-formats"
            >
              <div className="row-between">
                <div className="row">
                  <select
                    aria-label="Select Format"
                    style={{ width: 260 }}
                    value={selectedFormatId}
                    onChange={(e) => handleSelectFormat(e.target.value)}
                  >
                    {detail.manifest.formats.map((f) => (
                      <option key={f.formatId} value={f.formatId}>
                        {f.formatId} &mdash; {f.name.en}
                      </option>
                    ))}
                  </select>
                  <input
                    type="text"
                    aria-label="Ban or Limit Card ID"
                    style={{ width: 150 }}
                    placeholder="Ban/Limit Card ID"
                    value={banCardId}
                    onChange={(e) => setBanCardId(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && banCardId.trim()) {
                        e.preventDefault();
                        handleApplyBanEntry();
                      }
                    }}
                  />
                  <input
                    type="number"
                    aria-label="Copy Limit"
                    style={{ width: 85 }}
                    title="0 = banned, 1..4 = limit, -1 = remove"
                    value={banLimit}
                    onChange={(e) => setBanLimit(e.target.value)}
                  />
                  <button
                    className="sm"
                    disabled={saving}
                    onClick={handleApplyBanEntry}
                  >
                    Apply Banlist Entry
                  </button>
                </div>
                <button
                  className="primary"
                  disabled={saving}
                  onClick={() => void handleSaveFormat()}
                >
                  {saving ? "Saving..." : "Save Format to manifest.json"}
                </button>
              </div>
              <textarea
                id="pack-format-json"
                aria-label="Edit Format JSON"
                className="code"
                rows={18}
                value={formatJson}
                onChange={(e) => {
                  formatDirty.current = true;
                  setFormatJson(e.target.value);
                }}
              />
            </div>
          )}

          {subView === "presets" && (
            <div
              className="stack"
              role="tabpanel"
              id="pack-subpanel-presets"
              aria-labelledby="pack-subtab-presets"
            >
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Preset ID</th>
                      <th>Format</th>
                      <th>Legality</th>
                      <th>Diagnostics</th>
                    </tr>
                  </thead>
                  <tbody>
                    {detail.presetValidations.map((pv) => (
                      <tr
                        key={`${pv.presetId}:${pv.formatId}`}
                        tabIndex={0}
                        aria-selected={pv.presetId === selectedPresetId}
                        className={`selectable ${pv.presetId === selectedPresetId ? "selected" : ""}`}
                        onClick={() => handleSelectPreset(pv.presetId)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            handleSelectPreset(pv.presetId);
                          }
                        }}
                      >
                        <td className="mono">{pv.presetId}</td>
                        <td className="mono">{pv.formatId}</td>
                        <td>
                          <span className={`pill ${pv.legal ? "ok" : "error"}`}>
                            {pv.legal ? "LEGAL" : "ILLEGAL"}
                          </span>
                        </td>
                        <td>
                          {pv.errors.length === 0 ? (
                            <span className="muted">
                              Deck meets all format rules
                            </span>
                          ) : (
                            pv.errors.map((e, idx) => (
                              <div
                                key={idx}
                                style={{ color: "var(--err)", fontSize: 12 }}
                              >
                                [{e.code}] {e.message}
                              </div>
                            ))
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="row-between">
                <select
                  aria-label="Select Preset"
                  style={{ width: 280 }}
                  value={selectedPresetId}
                  onChange={(e) => handleSelectPreset(e.target.value)}
                >
                  {detail.manifest.presets.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.id} &mdash; {p.name.en}
                    </option>
                  ))}
                </select>
                <div className="row">
                  <button
                    disabled={saving}
                    onClick={() => void handleValidateEditedPreset()}
                  >
                    Validate JSON Against Format
                  </button>
                  <button
                    className="primary"
                    disabled={saving}
                    onClick={() => void handleSavePreset()}
                  >
                    {saving ? "Saving..." : "Save Preset to manifest.json"}
                  </button>
                </div>
              </div>

              {validateResult && (
                <div
                  className={`banner ${validateResult.legal ? "ok" : "error"}`}
                >
                  {validateResult.legal
                    ? "Deck is LEGAL for the selected format."
                    : validateResult.errors
                        .map((e) => `[${e.code}] ${e.message}`)
                        .join(" | ")}
                </div>
              )}

              <textarea
                id="pack-preset-json"
                aria-label="Edit Preset JSON"
                className="code"
                rows={14}
                value={presetJson}
                onChange={(e) => {
                  presetDirty.current = true;
                  setPresetJson(e.target.value);
                }}
              />
            </div>
          )}

          {subView === "board" && (
            <div
              className="stack"
              role="tabpanel"
              id="pack-subpanel-board"
              aria-labelledby="pack-subtab-board"
            >
              <div className="row-between">
                <div className="row">
                  <span className="pill info">
                    Layout Mode: {detail.board.layoutMode}
                  </span>
                  {detail.board.tracks && (
                    <span className="pill">
                      Tracks: {detail.board.tracks.length}
                    </span>
                  )}
                  {detail.board.hexMap && (
                    <span className="pill">
                      Hex Map: {detail.board.hexMap.mapId}
                    </span>
                  )}
                </div>
                <button
                  className="primary"
                  disabled={saving}
                  onClick={() => void handleSaveBoard()}
                >
                  {saving
                    ? "Saving..."
                    : `Save Board to ${detail.manifest.boardFile}`}
                </button>
              </div>
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Zone ID</th>
                      <th>Label (EN / JA / ZH)</th>
                      <th>Owner</th>
                      <th>Visibility</th>
                      <th>Kind</th>
                      <th>Anchor</th>
                      <th>Slots / Ordered</th>
                    </tr>
                  </thead>
                  <tbody>
                    {detail.board.cardZones.map((z) => (
                      <tr key={z.zoneId}>
                        <td className="mono">{z.zoneId}</td>
                        <td>
                          <div>{z.label.en}</div>
                          <div className="muted" style={{ fontSize: 11.5 }}>
                            {[z.label.ja, z.label.zh]
                              .filter(Boolean)
                              .join(" / ")}
                          </div>
                        </td>
                        <td>
                          <span className="pill">{z.owner}</span>
                        </td>
                        <td>
                          <span className="pill">{z.visibility}</span>
                        </td>
                        <td className="mono">{z.kind}</td>
                        <td className="mono">{z.anchor}</td>
                        <td>
                          {z.maxSlots !== undefined
                            ? `max ${z.maxSlots}`
                            : "unbounded"}
                          {z.ordered ? " · ordered" : ""}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="field">
                <label htmlFor="pack-board-json">
                  Edit Board Topology JSON ({detail.manifest.boardFile})
                </label>
                <textarea
                  id="pack-board-json"
                  className="code"
                  rows={16}
                  value={boardJson}
                  onChange={(e) => {
                    boardDirty.current = true;
                    setBoardJson(e.target.value);
                  }}
                />
              </div>
            </div>
          )}
        </fieldset>
      )}
    </div>
  );
}
