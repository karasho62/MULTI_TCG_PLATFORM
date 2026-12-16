import { useEffect, useState } from "react";
import type {
  LlmProviderKind,
  NakamaStatusReport,
  PackSummary,
  PublicStudioSettings,
} from "../../server/studio-types.js";
import { studioApi } from "./api.js";
import { CardStudioTab } from "./components/CardStudioTab.js";
import { DoctorTab } from "./components/DoctorTab.js";
import { NakamaOpsTab } from "./components/NakamaOpsTab.js";
import { PacksTab } from "./components/PacksTab.js";

type ActiveTab = "doctor" | "packs" | "studio" | "nakama";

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

  // Studio Settings Modal
  const [showSettingsModal, setShowSettingsModal] = useState(false);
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
  const [settingsMsg, setSettingsMsg] = useState<string | null>(null);

  const loadWorkspace = async () => {
    try {
      const [packRes, settingsRes, nakamaRes] = await Promise.all([
        studioApi.listPacks(),
        studioApi.getSettings(),
        studioApi.getNakamaStatus(),
      ]);
      setPacks(packRes.packs);
      setSettings(settingsRes);
      setNakamaStatus(nakamaRes);
      setActivePackId((prev) =>
        prev && packRes.packs.some((p) => p.packId === prev)
          ? prev
          : (packRes.packs[0]?.packId ?? null),
      );
    } catch {
      // handled per tab
    }
  };

  useEffect(() => {
    void loadWorkspace();
  }, []);

  const openSettings = () => {
    if (settings) {
      setGodotAssetDir(settings.godotAssetDir);
      setNakamaUrl(settings.nakama.httpUrl);
      setNakamaConsoleUrl(settings.nakama.consoleUrl);
      setNakamaServerKey("");
      setLlmProvider(settings.llm.provider);
      setLlmBaseUrl(settings.llm.baseUrl);
      setLlmModel(settings.llm.model);
      setLlmApiKeyEnv(settings.llm.apiKeyEnv ?? "");
      setLlmApiKey("");
    }
    setSettingsMsg(null);
    setShowSettingsModal(true);
  };

  const handleSaveSettings = async () => {
    setSettingsMsg(null);
    try {
      const updated = await studioApi.updateSettings({
        godotAssetDir,
        nakama: {
          httpUrl: nakamaUrl,
          consoleUrl: nakamaConsoleUrl,
          ...(nakamaServerKey.trim() ? { serverKey: nakamaServerKey } : {}),
        },
        llm: {
          provider: llmProvider,
          baseUrl: llmBaseUrl,
          model: llmModel,
          apiKeyEnv: llmApiKeyEnv,
          ...(llmApiKey.trim() ? { apiKey: llmApiKey.trim() } : {}),
        },
      });
      setSettings(updated);
      setLlmApiKey("");
      setSettingsMsg("Settings saved to .studio.local.json.");
      const nk = await studioApi.getNakamaStatus();
      setNakamaStatus(nk);
    } catch (err) {
      setSettingsMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const handleMountPack = async () => {
    setMountError(null);
    try {
      const mounted = await studioApi.mountPack(mountPath);
      setMountPath("");
      setShowMountModal(false);
      await loadWorkspace();
      setActivePackId(mounted.summary.packId);
    } catch (err) {
      setMountError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark">M</span>
          <span>Multi-TCG Pack Studio</span>
        </div>

        <nav className="nav-tabs" aria-label="Studio Sections">
          <button
            className={`nav-tab ${tab === "doctor" ? "active" : ""}`}
            onClick={() => setTab("doctor")}
          >
            Upgrade Doctor
          </button>
          <button
            className={`nav-tab ${tab === "packs" ? "active" : ""}`}
            onClick={() => setTab("packs")}
          >
            Packs &amp; Formats
          </button>
          <button
            className={`nav-tab ${tab === "studio" ? "active" : ""}`}
            onClick={() => setTab("studio")}
          >
            Card Studio &amp; Inbox
          </button>
          <button
            className={`nav-tab ${tab === "nakama" ? "active" : ""}`}
            onClick={() => setTab("nakama")}
          >
            Live Nakama Ops
          </button>
        </nav>

        <div className="topbar-right">
          <div className="pack-picker">
            <select
              aria-label="Active Pack"
              value={activePackId ?? ""}
              onChange={(e) => setActivePackId(e.target.value || null)}
            >
              {packs.length === 0 && <option value="">No packs found</option>}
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
        {tab === "doctor" && (
          <DoctorTab
            activePackId={activePackId}
            onPacksChanged={() => void loadWorkspace()}
          />
        )}
        {tab === "packs" && (
          <PacksTab
            packs={packs}
            activePackId={activePackId}
            onSelectPack={(id) => setActivePackId(id)}
            onRefreshPacks={() => void loadWorkspace()}
          />
        )}
        {tab === "studio" && (
          <CardStudioTab
            packId={activePackId}
            settings={settings}
            onOpenSettings={openSettings}
          />
        )}
        {tab === "nakama" && (
          <NakamaOpsTab onStatusUpdated={(s) => setNakamaStatus(s)} />
        )}
      </main>

      {/* Mount External Pack Modal */}
      {showMountModal && (
        <div
          className="modal-backdrop"
          onClick={() => setShowMountModal(false)}
        >
          <div className="modal stack" onClick={(e) => e.stopPropagation()}>
            <div className="row-between">
              <h3 className="panel-title">Mount External Game Pack</h3>
              <button
                className="sm ghost"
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
            {mountError && <div className="banner error">{mountError}</div>}
            <div className="field">
              <label>External Pack Directory Path</label>
              <input
                type="text"
                placeholder="../external-packs/my-pack"
                value={mountPath}
                onChange={(e) => setMountPath(e.target.value)}
              />
            </div>
            <div className="row-between">
              <button onClick={() => setShowMountModal(false)}>Cancel</button>
              <button
                className="primary"
                disabled={!mountPath.trim()}
                onClick={() => void handleMountPack()}
              >
                Mount Pack
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Studio Settings Modal */}
      {showSettingsModal && (
        <div
          className="modal-backdrop"
          onClick={() => setShowSettingsModal(false)}
        >
          <div className="modal stack" onClick={(e) => e.stopPropagation()}>
            <div className="row-between">
              <h3 className="panel-title">Local Studio Settings</h3>
              <button
                className="sm ghost"
                onClick={() => setShowSettingsModal(false)}
              >
                Close
              </button>
            </div>
            {settingsMsg && <div className="banner ok">{settingsMsg}</div>}

            <div className="field">
              <label>Godot User Asset Packs Directory</label>
              <input
                type="text"
                value={godotAssetDir}
                onChange={(e) => setGodotAssetDir(e.target.value)}
              />
            </div>

            <div className="grid-2">
              <div className="field">
                <label>Nakama HTTP Endpoint</label>
                <input
                  type="text"
                  value={nakamaUrl}
                  onChange={(e) => setNakamaUrl(e.target.value)}
                />
              </div>
              <div className="field">
                <label>Nakama Console URL</label>
                <input
                  type="text"
                  value={nakamaConsoleUrl}
                  onChange={(e) => setNakamaConsoleUrl(e.target.value)}
                />
              </div>
            </div>

            <div className="field">
              <label>Nakama Server Key</label>
              <input
                type="text"
                value={nakamaServerKey}
                onChange={(e) => setNakamaServerKey(e.target.value)}
              />
            </div>

            <hr style={{ border: "none", borderTop: "1px solid var(--border)" }} />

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
                <label>Provider</label>
                <select
                  value={llmProvider}
                  onChange={(e) =>
                    setLlmProvider(e.target.value as LlmProviderKind)
                  }
                >
                  <option value="openai-compatible">openai-compatible</option>
                  <option value="gemini">gemini</option>
                  <option value="anthropic">anthropic</option>
                </select>
              </div>
              <div className="field">
                <label>Model</label>
                <input
                  type="text"
                  value={llmModel}
                  onChange={(e) => setLlmModel(e.target.value)}
                />
              </div>
            </div>

            <div className="field">
              <label>API Base URL</label>
              <input
                type="text"
                value={llmBaseUrl}
                onChange={(e) => setLlmBaseUrl(e.target.value)}
              />
            </div>

            <div className="grid-2">
              <div className="field">
                <label>API Key Environment Variable</label>
                <input
                  type="text"
                  placeholder="OPENAI_API_KEY"
                  value={llmApiKeyEnv}
                  onChange={(e) => setLlmApiKeyEnv(e.target.value)}
                />
              </div>
              <div className="field">
                <label>Local API Key Override (Optional)</label>
                <input
                  type="password"
                  placeholder={
                    settings?.llm.hasLocalApiKey
                      ? "•••••••• (saved locally)"
                      : "Leave blank to use env var"
                  }
                  value={llmApiKey}
                  onChange={(e) => setLlmApiKey(e.target.value)}
                />
              </div>
            </div>

            <div className="row-between">
              <button onClick={() => setShowSettingsModal(false)}>Close</button>
              <button
                className="primary"
                onClick={() => void handleSaveSettings()}
              >
                Save Settings
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
