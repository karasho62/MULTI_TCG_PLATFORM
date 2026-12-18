import { Component, type ReactNode, useEffect, useRef, useState } from "react";
import type {
  LlmProviderKind,
  NakamaStatusReport,
  PackSummary,
  PublicStudioSettings,
} from "../../server/studio-types.js";
import { studioApi, isAbortError } from "./api.js";
import { CardStudioTab } from "./components/CardStudioTab.js";
import { DoctorTab } from "./components/DoctorTab.js";
import { NakamaOpsTab } from "./components/NakamaOpsTab.js";
import { PacksTab } from "./components/PacksTab.js";

type ActiveTab = "doctor" | "packs" | "studio" | "nakama";

const defaults = {
  "openai-compatible": ["https://api.openai.com/v1", "OPENAI_API_KEY"],
  gemini: [
    "https://generativelanguage.googleapis.com/v1beta",
    "GEMINI_API_KEY",
  ],
  anthropic: ["https://api.anthropic.com/v1", "ANTHROPIC_API_KEY"],
} as const;
const TAB_ORDER: ActiveTab[] = ["doctor", "packs", "studio", "nakama"];

class StudioErrorBoundary extends Component<
  { children: ReactNode; resetKey: string },
  { error: Error | null }
> {
  override state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  override componentDidUpdate(prevProps: { resetKey: string }) {
    if (prevProps.resetKey !== this.props.resetKey && this.state.error) {
      this.setState({ error: null });
    }
  }

  override render() {
    if (this.state.error) {
      return (
        <div className="panel stack" role="alert">
          <div className="banner error">
            View error: {this.state.error.message}
          </div>
          <div className="row">
            <button
              className="sm primary"
              onClick={() => this.setState({ error: null })}
            >
              Retry View
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

export function App() {
  const [tab, setTab] = useState<ActiveTab>("doctor");
  const [packs, setPacks] = useState<PackSummary[]>([]);
  const [activePackId, setActivePackId] = useState<string | null>(null);
  const [settings, setSettings] = useState<PublicStudioSettings | null>(null);
  const [nakamaStatus, setNakamaStatus] = useState<NakamaStatusReport | null>(
    null,
  );

  // Mount External Pack Modal
  const [showMountModal, setShowMountModal] = useState(false);
  const [mountPath, setMountPath] = useState("");
  const [mountError, setMountError] = useState<string | null>(null);
  const [mounting, setMounting] = useState(false);

  // Studio Settings Modal
  const [showSettingsModal, setShowSettingsModal] = useState(false);
  const [savingSettings, setSavingSettings] = useState(false);
  const [workspaceLoading, setWorkspaceLoading] = useState(true);
  const [godotAssetDir, setGodotAssetDir] = useState("");
  const [nakamaUrl, setNakamaUrl] = useState("");
  const [nakamaConsoleUrl, setNakamaConsoleUrl] = useState("");
  const [nakamaServerKey, setNakamaServerKey] = useState("");
  const [llmProvider, setLlmProvider] =
    useState<LlmProviderKind>("openai-compatible");
  const [llmBaseUrl, setLlmBaseUrl] = useState("");
  const [llmModel, setLlmModel] = useState("");
  const [llmApiKeyEnv, setLlmApiKeyEnv] = useState("");
  const [llmApiKey, setLlmApiKey] = useState("");
  const [settingsMsg, setSettingsMsg] = useState<{
    kind: "ok" | "error";
    text: string;
  } | null>(null);
  const [clearServerKey, setClearServerKey] = useState(false);
  const [clearLocalApiKey, setClearLocalApiKey] = useState(false);
  const [workspaceError, setWorkspaceError] = useState<string | null>(null);
  const loadRef = useRef<AbortController | null>(null);
  const loadWorkspace = async () => {
    loadRef.current?.abort();
    const controller = new AbortController();
    loadRef.current = controller;
    const { signal } = controller;
    setWorkspaceLoading(true);
    try {
      const results = await Promise.allSettled([
        studioApi.listPacks(signal),
        studioApi.getSettings(signal),
        studioApi.getNakamaStatus(signal),
      ]);
      if (signal.aborted) return;
      const [list, config, status] = results;
      if (list.status === "fulfilled") {
        const { packs } = list.value;
        setPacks(packs);
        setActivePackId((prev) =>
          prev && packs.some((p) => p.packId === prev)
            ? prev
            : (packs[0]?.packId ?? null),
        );
      }
      if (config.status === "fulfilled") setSettings(config.value);
      if (status.status === "fulfilled") setNakamaStatus(status.value);
      const errors = results.flatMap((result, i) =>
        result.status === "rejected" && !isAbortError(result.reason)
          ? [["Packs", "Settings", "Nakama"][i] + ": " + String(result.reason)]
          : [],
      );
      setWorkspaceError(errors.join(" · ") || null);
    } finally {
      if (!signal.aborted) setWorkspaceLoading(false);
    }
  };
  useEffect(() => {
    void loadWorkspace();
    return () => loadRef.current?.abort();
  }, []);
  useEffect(() => {
    if (!showMountModal && !showSettingsModal) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (showMountModal && !mounting) setShowMountModal(false);
      else if (showSettingsModal && !savingSettings) closeSettings();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [showMountModal, showSettingsModal, mounting, savingSettings]);
  const changeProvider = (next: LlmProviderKind) => {
    const [url, env] = defaults[llmProvider];
    if (!llmBaseUrl.trim() || llmBaseUrl === url)
      setLlmBaseUrl(defaults[next][0]);
    if (!llmApiKeyEnv.trim() || llmApiKeyEnv === env)
      setLlmApiKeyEnv(defaults[next][1]);
    setLlmProvider(next);
  };
  const closeSettings = () => {
    setNakamaServerKey("");
    setLlmApiKey("");
    setShowSettingsModal(false);
  };
  const openSettings = () => {
    setClearServerKey(false);
    setClearLocalApiKey(false);
    setLlmApiKey("");
    setNakamaServerKey("");
    if (settings) {
      setGodotAssetDir(settings.godotAssetDir);
      setNakamaUrl(settings.nakama.httpUrl);
      setNakamaConsoleUrl(settings.nakama.consoleUrl);
      setLlmProvider(settings.llm.provider);
      setLlmBaseUrl(settings.llm.baseUrl);
      setLlmModel(settings.llm.model);
      setLlmApiKeyEnv(settings.llm.apiKeyEnv ?? "");
    } else {
      setGodotAssetDir("");
      setNakamaUrl("http://127.0.0.1:7350");
      setNakamaConsoleUrl("http://127.0.0.1:7351");
      setLlmProvider("openai-compatible");
      setLlmBaseUrl(defaults["openai-compatible"][0]);
      setLlmModel("gpt-4o-mini");
      setLlmApiKeyEnv(defaults["openai-compatible"][1]);
    }
    setSettingsMsg(null);
    setShowSettingsModal(true);
  };

  const handleSaveSettings = async () => {
    setSettingsMsg(null);
    setSavingSettings(true);
    try {
      const updated = await studioApi.updateSettings({
        godotAssetDir,
        nakama: {
          httpUrl: nakamaUrl,
          consoleUrl: nakamaConsoleUrl,
          clearServerKey,
          ...(!clearServerKey && nakamaServerKey.trim()
            ? { serverKey: nakamaServerKey }
            : {}),
        },
        llm: {
          provider: llmProvider,
          baseUrl: llmBaseUrl,
          model: llmModel,
          apiKeyEnv: llmApiKeyEnv,
          clearLocalApiKey,
          ...(!clearLocalApiKey && llmApiKey.trim()
            ? { apiKey: llmApiKey.trim() }
            : {}),
        },
      });
      setSettings(updated);
      setLlmApiKey("");
      setNakamaServerKey("");
      setClearServerKey(false);
      setClearLocalApiKey(false);
      setSettingsMsg({
        kind: "ok",
        text: "Settings saved to .studio.local.json.",
      });
      void loadWorkspace();
    } catch (err) {
      setSettingsMsg({ kind: "error", text: String(err) });
    } finally {
      setSavingSettings(false);
    }
  };

  const handleMountPack = async () => {
    if (!mountPath.trim() || mounting) return;
    setMountError(null);
    setMounting(true);
    try {
      const mounted = await studioApi.mountPack(mountPath);
      setMountPath("");
      setShowMountModal(false);
      await loadWorkspace();
      setActivePackId(mounted.summary.packId);
    } catch (err) {
      setMountError(err instanceof Error ? err.message : String(err));
    } finally {
      setMounting(false);
    }
  };

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark">M</span>
          <span>Multi-TCG Pack Studio</span>
        </div>

        <nav
          className="nav-tabs"
          role="tablist"
          aria-label="Studio Sections"
          onKeyDown={(e) => {
            const idx = TAB_ORDER.indexOf(tab);
            let nextIdx = -1;
            if (e.key === "ArrowRight") nextIdx = (idx + 1) % TAB_ORDER.length;
            else if (e.key === "ArrowLeft")
              nextIdx = (idx - 1 + TAB_ORDER.length) % TAB_ORDER.length;
            else if (e.key === "Home") nextIdx = 0;
            else if (e.key === "End") nextIdx = TAB_ORDER.length - 1;
            if (nextIdx >= 0) {
              e.preventDefault();
              const nextTab = TAB_ORDER[nextIdx]!;
              setTab(nextTab);
              document.getElementById(`studio-tab-${nextTab}`)?.focus();
            }
          }}
        >
          {(
            [
              ["doctor", "Upgrade Doctor"],
              ["packs", "Packs & Formats"],
              ["studio", "Card Studio & Inbox"],
              ["nakama", "Live Nakama Ops"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              id={`studio-tab-${id}`}
              role="tab"
              aria-selected={tab === id}
              aria-controls={`studio-tabpanel-${id}`}
              tabIndex={tab === id ? 0 : -1}
              className={`nav-tab ${tab === id ? "active" : ""}`}
              onClick={() => setTab(id)}
            >
              {label}
            </button>
          ))}
        </nav>

        <div className="topbar-right">
          <div className="pack-picker">
            <select
              aria-label="Active Pack"
              disabled={workspaceLoading && packs.length === 0}
              value={activePackId ?? ""}
              onChange={(e) => setActivePackId(e.target.value || null)}
            >
              {packs.length === 0 && (
                <option value="">
                  {workspaceLoading ? "Loading packs..." : "No packs found"}
                </option>
              )}
              {packs.map((p) => (
                <option key={p.packId} value={p.packId}>
                  {p.packId} ({p.cardCount} cards · {p.source})
                </option>
              ))}
            </select>
            <button
              className="sm"
              onClick={() => {
                setMountError(null);
                setShowMountModal(true);
              }}
            >
              + Mount External Pack
            </button>
          </div>

          <button className="sm" onClick={openSettings}>
            Settings
          </button>

          <button
            className={`pill ${nakamaStatus?.online ? "ok" : "error"}`}
            onClick={() => setTab("nakama")}
            title="View Live Nakama Operations"
          >
            <span className="dot" />
            Nakama: {nakamaStatus?.online ? "ONLINE" : "OFFLINE"}
          </button>
        </div>
      </header>

      <main className="main-content">
        {workspaceError && (
          <div className="banner error row-between" role="alert">
            <span>{workspaceError}</span>
            <div className="row">
              <button className="sm" onClick={() => void loadWorkspace()}>
                Retry
              </button>
              <button className="sm" onClick={() => setWorkspaceError(null)}>
                Dismiss
              </button>
            </div>
          </div>
        )}
        <StudioErrorBoundary resetKey={`${tab}:${activePackId ?? ""}`}>
          <div
            role="tabpanel"
            id={`studio-tabpanel-${tab}`}
            aria-labelledby={`studio-tab-${tab}`}
          >
            {tab === "doctor" && (
              <DoctorTab
                activePackId={activePackId}
                onPacksChanged={() => void loadWorkspace()}
              />
            )}
            {tab === "packs" && (
              <PacksTab
                key={activePackId}
                packs={packs}
                activePackId={activePackId}
                onSelectPack={(id) => setActivePackId(id)}
                onRefreshPacks={() => void loadWorkspace()}
              />
            )}
            {tab === "studio" && (
              <CardStudioTab
                key={activePackId}
                onPacksChanged={() => void loadWorkspace()}
                packId={activePackId}
                settings={settings}
                onOpenSettings={openSettings}
              />
            )}
            {tab === "nakama" && (
              <NakamaOpsTab onStatusUpdated={(s) => setNakamaStatus(s)} />
            )}
          </div>
        </StudioErrorBoundary>
      </main>

      {/* Mount External Pack Modal */}
      {showMountModal && (
        <div
          className="modal-backdrop"
          onClick={() => {
            if (!mounting) setShowMountModal(false);
          }}
        >
          <div
            className="modal stack"
            role="dialog"
            aria-modal="true"
            aria-labelledby="mount-modal-title"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="row-between">
              <h3 id="mount-modal-title" className="panel-title">
                Mount External Game Pack
              </h3>
              <button
                className="sm ghost"
                disabled={mounting}
                onClick={() => setShowMountModal(false)}
              >
                Close
              </button>
            </div>
            <div className="muted">
              Enter an absolute path (or path relative to repository root) to
              any directory containing a valid{" "}
              <span className="mono">manifest.json</span>. Mounted paths are
              stored locally in gitignored{" "}
              <span className="mono">.studio.local.json</span>.
            </div>
            {mountError && (
              <div className="banner error" role="alert">
                {mountError}
              </div>
            )}
            <div className="field">
              <label htmlFor="mount-pack-path">
                External Pack Directory Path
              </label>
              <input
                id="mount-pack-path"
                type="text"
                autoFocus
                disabled={mounting}
                placeholder="../external-packs/my-pack"
                value={mountPath}
                onChange={(e) => setMountPath(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && mountPath.trim()) {
                    void handleMountPack();
                  }
                }}
              />
            </div>
            <div className="row-between">
              <button
                disabled={mounting}
                onClick={() => setShowMountModal(false)}
              >
                Cancel
              </button>
              <button
                className="primary"
                disabled={mounting || !mountPath.trim()}
                onClick={() => void handleMountPack()}
              >
                {mounting ? "Mounting..." : "Mount Pack"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Studio Settings Modal */}
      {showSettingsModal && (
        <div
          className="modal-backdrop"
          onClick={() => {
            if (!savingSettings) closeSettings();
          }}
        >
          <div
            className="modal stack"
            role="dialog"
            aria-modal="true"
            aria-labelledby="settings-modal-title"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="row-between">
              <h3 id="settings-modal-title" className="panel-title">
                Local Studio Settings
              </h3>
              <button
                className="sm ghost"
                disabled={savingSettings}
                onClick={closeSettings}
              >
                Close
              </button>
            </div>
            {settingsMsg && (
              <div className={`banner ${settingsMsg.kind}`}>
                {settingsMsg.text}
              </div>
            )}

            <div className="field">
              <label htmlFor="settings-godot-dir">
                Godot User Asset Packs Directory
              </label>
              <input
                id="settings-godot-dir"
                type="text"
                value={godotAssetDir}
                onChange={(e) => setGodotAssetDir(e.target.value)}
              />
            </div>

            <div className="grid-2">
              <div className="field">
                <label htmlFor="settings-nakama-url">
                  Nakama HTTP Endpoint
                </label>
                <input
                  id="settings-nakama-url"
                  type="text"
                  value={nakamaUrl}
                  onChange={(e) => setNakamaUrl(e.target.value)}
                />
              </div>
              <div className="field">
                <label htmlFor="settings-nakama-console">
                  Nakama Console URL
                </label>
                <input
                  id="settings-nakama-console"
                  type="text"
                  value={nakamaConsoleUrl}
                  onChange={(e) => setNakamaConsoleUrl(e.target.value)}
                />
              </div>
            </div>

            <div className="field">
              <label htmlFor="settings-nakama-key">Nakama Server Key</label>
              <input
                id="settings-nakama-key"
                type="password"
                placeholder={
                  settings?.nakama.hasServerKey
                    ? "•••••••• (saved locally; leave blank to keep)"
                    : "Enter Nakama server key"
                }
                disabled={clearServerKey}
                value={nakamaServerKey}
                onChange={(e) => setNakamaServerKey(e.target.value)}
              />
              <label>
                <input
                  type="checkbox"
                  checked={clearServerKey}
                  onChange={(e) => setClearServerKey(e.target.checked)}
                />
                Clear Nakama Key
              </label>
            </div>

            <hr
              style={{ border: "none", borderTop: "1px solid var(--border)" }}
            />

            <div className="row-between">
              <strong>LLM Rules Authoring Provider</strong>
              <span
                className={`pill ${settings?.llm.hasEffectiveApiKey ? "ok" : "warn"}`}
              >
                {settings?.llm.hasEffectiveApiKey
                  ? "API Key Active"
                  : "API Key Missing"}
              </span>
            </div>

            <div className="grid-2">
              <div className="field">
                <label htmlFor="settings-llm-provider">Provider</label>
                <select
                  id="settings-llm-provider"
                  value={llmProvider}
                  onChange={(e) =>
                    changeProvider(e.target.value as LlmProviderKind)
                  }
                >
                  <option value="openai-compatible">openai-compatible</option>
                  <option value="gemini">gemini</option>
                  <option value="anthropic">anthropic</option>
                </select>
              </div>
              <div className="field">
                <label htmlFor="settings-llm-model">Model</label>
                <input
                  id="settings-llm-model"
                  type="text"
                  value={llmModel}
                  onChange={(e) => setLlmModel(e.target.value)}
                />
              </div>
            </div>

            <div className="field">
              <label htmlFor="settings-llm-base-url">API Base URL</label>
              <input
                id="settings-llm-base-url"
                type="text"
                value={llmBaseUrl}
                onChange={(e) => setLlmBaseUrl(e.target.value)}
              />
            </div>

            <div className="grid-2">
              <div className="field">
                <label htmlFor="settings-llm-key-env">
                  API Key Environment Variable
                </label>
                <input
                  id="settings-llm-key-env"
                  type="text"
                  placeholder="OPENAI_API_KEY"
                  value={llmApiKeyEnv}
                  onChange={(e) => setLlmApiKeyEnv(e.target.value)}
                />
                {settings?.llm.hasLocalApiKey && (
                  <label>
                    <input
                      type="checkbox"
                      checked={clearLocalApiKey}
                      onChange={(e) => setClearLocalApiKey(e.target.checked)}
                    />
                    Clear Saved Local LLM Key
                  </label>
                )}
              </div>
              <div className="field">
                <label htmlFor="settings-llm-api-key">
                  Local API Key Override (Optional)
                </label>
                <input
                  id="settings-llm-api-key"
                  type="password"
                  placeholder={
                    settings?.llm.hasLocalApiKey
                      ? "•••••••• (saved locally)"
                      : "Leave blank to use env var"
                  }
                  disabled={clearLocalApiKey}
                  value={llmApiKey}
                  onChange={(e) => setLlmApiKey(e.target.value)}
                />
              </div>
            </div>

            <div className="row-between">
              <button disabled={savingSettings} onClick={closeSettings}>
                Close
              </button>
              <button
                className="primary"
                disabled={savingSettings}
                onClick={() => void handleSaveSettings()}
              >
                {savingSettings ? "Saving..." : "Save Settings"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
