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
import { studioApi, subscribeToJobStream } from "../api.js";

type Props = {
  packs: PackSummary[];
  activePackId: string | null;
  onSelectPack: (packId: string) => void;
  onRefreshPacks: () => void;
};

type SubView = "formats" | "presets" | "board";

export function PacksTab({
  packs,
  activePackId,
  onSelectPack,
  onRefreshPacks,
}: Props) {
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
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(
    null,
  );
  const [jobLog, setJobLog] = useState<string>("");
  const [activeJob, setActiveJob] = useState<JobRecord | null>(null);
  const jobUnsubRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      jobUnsubRef.current?.();
      jobUnsubRef.current = null;
    };
  }, []);

  const loadDetail = async (packId: string) => {
    setMessage(null);
    setValidateResult(null);
    try {
      const d = await studioApi.getPackDetail(packId);
      setDetail(d);
      const firstFmt = d.manifest.formats[0];
      if (firstFmt) {
        setSelectedFormatId(firstFmt.formatId);
        setFormatJson(JSON.stringify(firstFmt, null, 2));
      } else {
        setSelectedFormatId("");
        setFormatJson("");
      }
      const firstPreset = d.manifest.presets[0];
      if (firstPreset) {
        setSelectedPresetId(firstPreset.id);
        setPresetJson(JSON.stringify(firstPreset, null, 2));
      } else {
        setSelectedPresetId("");
        setPresetJson("");
      }
      setBoardJson(JSON.stringify(d.board, null, 2));
    } catch (err) {
      setMessage({
        kind: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    }
  };

  useEffect(() => {
    if (activePackId) {
      void loadDetail(activePackId);
    } else {
      setDetail(null);
    }
  }, [activePackId]);

  const runPackJob = async (task: string, packId?: string) => {
    setMessage(null);
    try {
      jobUnsubRef.current?.();
      jobUnsubRef.current = null;
      const job = await studioApi.runDoctorTask(task, packId);
      setActiveJob(job);
      setJobLog(job.output);
      jobUnsubRef.current = subscribeToJobStream(job.jobId, {
        onSnapshot: (snap) => setJobLog(snap.output),
        onChunk: (chunk) => setJobLog((prev) => prev + chunk),
        onDone: (done) => {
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
      setMessage({
        kind: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleSelectFormat = (formatId: string) => {
    setSelectedFormatId(formatId);
    const found = detail?.manifest.formats.find((f) => f.formatId === formatId);
    setFormatJson(found ? JSON.stringify(found, null, 2) : "");
  };

  const handleApplyBanEntry = () => {
    if (!banCardId.trim()) return;
    try {
      const parsed = JSON.parse(formatJson) as FormatPolicy;
      const limit = Number.parseInt(banLimit, 10);
      const nextBanlist = { ...(parsed.banlist ?? {}) };
      if (Number.isNaN(limit) || limit < 0) {
        delete nextBanlist[banCardId.trim()];
      } else {
        nextBanlist[banCardId.trim()] = limit;
      }
      parsed.banlist = nextBanlist;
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
    setMessage(null);
    try {
      const edited = JSON.parse(formatJson) as FormatPolicy;
      const nextFormats = detail.manifest.formats.map((f) =>
        f.formatId === selectedFormatId ? edited : f,
      );
      if (!nextFormats.some((f) => f.formatId === edited.formatId)) {
        nextFormats.push(edited);
      }
      const updated = await studioApi.updateManifest(detail.summary.packId, {
        formats: nextFormats,
      });
      setDetail(updated);
      setSelectedFormatId(edited.formatId);
      setFormatJson(JSON.stringify(edited, null, 2));
      setMessage({
        kind: "ok",
        text: `Saved format '${edited.formatId}' to manifest.json and re-validated all presets.`,
      });
      onRefreshPacks();
    } catch (err) {
      setMessage({
        kind: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleSelectPreset = (presetId: string) => {
    setSelectedPresetId(presetId);
    setValidateResult(null);
    const found = detail?.manifest.presets.find((p) => p.id === presetId);
    setPresetJson(found ? JSON.stringify(found, null, 2) : "");
  };

  const handleSavePreset = async () => {
    if (!detail) return;
    setMessage(null);
    try {
      const edited = JSON.parse(presetJson) as PresetDeckSpec;
      const nextPresets = detail.manifest.presets.map((p) =>
        p.id === selectedPresetId ? edited : p,
      );
      if (!nextPresets.some((p) => p.id === edited.id)) {
        nextPresets.push(edited);
      }
      const updated = await studioApi.updateManifest(detail.summary.packId, {
        presets: nextPresets,
      });
      setDetail(updated);
      setSelectedPresetId(edited.id);
      setPresetJson(JSON.stringify(edited, null, 2));
      setMessage({
        kind: "ok",
        text: `Saved preset '${edited.id}' to manifest.json.`,
      });
      onRefreshPacks();
    } catch (err) {
      setMessage({
        kind: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleValidateEditedPreset = async () => {
    if (!detail) return;
    setMessage(null);
    try {
      const edited = JSON.parse(presetJson) as PresetDeckSpec;
      const fmtId =
        edited.formatIds[0] ?? detail.manifest.formats[0]?.formatId ?? "";
      const res = await studioApi.validateDeck(
        detail.summary.packId,
        fmtId,
        edited.deck as DeckSubmission,
      );
      setValidateResult(res);
    } catch (err) {
      setMessage({
        kind: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleSaveBoard = async () => {
    if (!detail) return;
    setMessage(null);
    try {
      const parsed = JSON.parse(boardJson) as Record<string, unknown>;
      const updated = await studioApi.updateBoard(detail.summary.packId, parsed);
      setDetail(updated);
      setBoardJson(JSON.stringify(updated.board, null, 2));
      setMessage({
        kind: "ok",
        text: `Saved board topology (${updated.board.cardZones.length} zones) to ${updated.manifest.boardFile}.`,
      });
      onRefreshPacks();
    } catch (err) {
      setMessage({
        kind: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleUnmount = async (packDir: string) => {
    setMessage(null);
    try {
      await studioApi.unmountPack(packDir);
      onRefreshPacks();
    } catch (err) {
      setMessage({
        kind: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    }
  };

  return (
    <div className="stack">
      {message && (
        <div className={`banner ${message.kind}`}>{message.text}</div>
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
                  className={`selectable ${p.packId === activePackId ? "selected" : ""}`}
                  onClick={() => onSelectPack(p.packId)}
                >
                  <td>
                    <div style={{ fontWeight: 650 }}>
                      {p.name.en}{" "}
                      <span className="muted mono">({p.packId})</span>
                    </div>
                    <div className="muted mono">v{p.packVersion}</div>
                  </td>
                  <td>
                    <span className="pill">{p.source}</span>
                  </td>
                  <td>
                    {p.cardCount} cards &middot; {p.formatCount} formats &middot;{" "}
                    {p.presetCount} presets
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
                        onClick={() => void runPackJob("pack:build", p.packId)}
                      >
                        Build
                      </button>
                      <button
                        className="sm"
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
            </tbody>
          </table>
        </div>

        {activeJob && (
          <div style={{ marginTop: 12 }}>
            <div className="row-between" style={{ marginBottom: 6 }}>
              <span className="mono">{activeJob.label}</span>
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

      {detail && (
        <div className="panel">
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

          <div className="subtabs">
            <button
              className={`subtab ${subView === "formats" ? "active" : ""}`}
              onClick={() => setSubView("formats")}
            >
              Formats, Banlists &amp; Overrides ({detail.manifest.formats.length})
            </button>
            <button
              className={`subtab ${subView === "presets" ? "active" : ""}`}
              onClick={() => setSubView("presets")}
            >
              Presets &amp; Deck Validator ({detail.manifest.presets.length})
            </button>
            <button
              className={`subtab ${subView === "board" ? "active" : ""}`}
              onClick={() => setSubView("board")}
            >
              Board Topology ({detail.board.cardZones.length} zones)
            </button>
          </div>

          {subView === "formats" && (
            <div className="stack">
              <div className="row-between">
                <div className="row">
                  <select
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
                    style={{ width: 150 }}
                    placeholder="Ban/Limit Card ID"
                    value={banCardId}
                    onChange={(e) => setBanCardId(e.target.value)}
                  />
                  <input
                    type="number"
                    style={{ width: 85 }}
                    title="0 = banned, 1..4 = limit, -1 = remove"
                    value={banLimit}
                    onChange={(e) => setBanLimit(e.target.value)}
                  />
                  <button className="sm" onClick={handleApplyBanEntry}>
                    Apply Banlist Entry
                  </button>
                </div>
                <button
                  className="primary"
                  onClick={() => void handleSaveFormat()}
                >
                  Save Format to manifest.json
                </button>
              </div>
              <textarea
                className="code"
                rows={18}
                value={formatJson}
                onChange={(e) => setFormatJson(e.target.value)}
              />
            </div>
          )}

          {subView === "presets" && (
            <div className="stack">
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
                        className={`selectable ${pv.presetId === selectedPresetId ? "selected" : ""}`}
                        onClick={() => handleSelectPreset(pv.presetId)}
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
                              Passed validateDeckAgainstFormat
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
                  <button onClick={() => void handleValidateEditedPreset()}>
                    Validate JSON Against Format
                  </button>
                  <button
                    className="primary"
                    onClick={() => void handleSavePreset()}
                  >
                    Save Preset to manifest.json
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
                className="code"
                rows={14}
                value={presetJson}
                onChange={(e) => setPresetJson(e.target.value)}
              />
            </div>
          )}

          {subView === "board" && (
            <div className="stack">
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
                  onClick={() => void handleSaveBoard()}
                >
                  Save Board to {detail.manifest.boardFile}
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
                            {[z.label.ja, z.label.zh].filter(Boolean).join(" / ")}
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
                          {z.maxSlots !== undefined ? `max ${z.maxSlots}` : "unbounded"}
                          {z.ordered ? " · ordered" : ""}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="field">
                <label>Edit Board Topology JSON ({detail.manifest.boardFile})</label>
                <textarea
                  className="code"
                  rows={16}
                  value={boardJson}
                  onChange={(e) => setBoardJson(e.target.value)}
                />
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
