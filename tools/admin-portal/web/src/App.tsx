import {
  Component,
  lazy,
  type ReactNode,
  Suspense,
  useEffect,
  useRef,
  useState,
} from "react";
import type {
  LlmProviderKind,
  NakamaStatusReport,
  PackSummary,
  PublicStudioSettings,
} from "../../server/studio-types.js";
import { studioApi, isAbortError } from "./api.js";
import { ErrorBanner, type BannerState } from "./components/ErrorBanner.js";
import { SUPPORTED_UI_LOCALES, useI18n } from "./i18n.js";
import { useDialogFocus } from "./useDialogFocus.js";

const DoctorTab = lazy(() =>
  import("./components/DoctorTab.js").then((m) => ({ default: m.DoctorTab })),
);
const PacksTab = lazy(() =>
  import("./components/PacksTab.js").then((m) => ({ default: m.PacksTab })),
);
const CardStudioTab = lazy(() =>
  import("./components/CardStudioTab.js").then((m) => ({
    default: m.CardStudioTab,
  })),
);
const NakamaOpsTab = lazy(() =>
  import("./components/NakamaOpsTab.js").then((m) => ({
    default: m.NakamaOpsTab,
  })),
);
const OpenApiExplorerModal = lazy(() =>
  import("./components/OpenApiExplorerModal.js").then((m) => ({
    default: m.OpenApiExplorerModal,
  })),
);

type ActiveTab = "doctor" | "packs" | "studio" | "nakama";
export type UiTheme = "default" | "high-contrast";
export const UI_THEME_STORAGE_KEY = "studio.ui.theme";
const SHELL_TAB_STORAGE_KEY = "studio.ui.tab";
const SHELL_PACK_STORAGE_KEY = "studio.ui.activePack";

function readInitialTheme(): UiTheme {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      if (
        window.localStorage.getItem(UI_THEME_STORAGE_KEY) === "high-contrast"
      ) {
        return "high-contrast";
      }
    }
  } catch {
    /* ignore storage restriction */
  }
  return "default";
}

function readInitialTab(): ActiveTab {
  try {
    if (typeof window !== "undefined" && window.sessionStorage) {
      const saved = window.sessionStorage.getItem(SHELL_TAB_STORAGE_KEY);
      if (
        saved === "doctor" ||
        saved === "packs" ||
        saved === "studio" ||
        saved === "nakama"
      ) {
        return saved;
      }
    }
  } catch {
    /* ignore storage restriction */
  }
  return "doctor";
}

function readInitialPackId(): string | null {
  try {
    if (typeof window !== "undefined" && window.sessionStorage) {
      return window.sessionStorage.getItem(SHELL_PACK_STORAGE_KEY) || null;
    }
  } catch {
    /* ignore storage restriction */
  }
  return null;
}

const defaults = {
  "openai-compatible": ["https://api.openai.com/v1", "OPENAI_API_KEY"],
  gemini: [
    "https://generativelanguage.googleapis.com/v1beta",
    "GEMINI_API_KEY",
  ],
  anthropic: ["https://api.anthropic.com/v1", "ANTHROPIC_API_KEY"],
} as const;
const TAB_ORDER: ActiveTab[] = ["doctor", "packs", "studio", "nakama"];

class StudioErrorBoundaryInner extends Component<
  {
    children: ReactNode;
    resetKey: string;
    title: string;
    message: string;
    resetLabel: string;
  },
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
          <strong className="panel-title">{this.props.title}</strong>
          <div className="banner error">
            {this.props.message} ({this.state.error.message})
          </div>
          <div className="row">
            <button
              type="button"
              className="sm primary"
              onClick={() => this.setState({ error: null })}
            >
              {this.props.resetLabel}
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

export function StudioErrorBoundary({
  children,
  resetKey,
}: {
  children: ReactNode;
  resetKey: string;
}) {
  const { t } = useI18n();
  return (
    <StudioErrorBoundaryInner
      resetKey={resetKey}
      title={t("app.boundary_title")}
      message={t("app.boundary_message")}
      resetLabel={t("app.boundary_reset")}
    >
      {children}
    </StudioErrorBoundaryInner>
  );
}

export function App() {
  const { locale, setLocale, t } = useI18n();
  const [theme, setThemeState] = useState<UiTheme>(() => readInitialTheme());
  const [tab, setTab] = useState<ActiveTab>(() => readInitialTab());
  const [packs, setPacks] = useState<PackSummary[]>([]);
  const [activePackId, setActivePackId] = useState<string | null>(() =>
    readInitialPackId(),
  );
  const [settings, setSettings] = useState<PublicStudioSettings | null>(null);
  const [nakamaStatus, setNakamaStatus] = useState<NakamaStatusReport | null>(
    null,
  );
  const [shellAnnouncement, setShellAnnouncement] = useState("");
  const [studioModalOpen, setStudioModalOpen] = useState(false);
  const [showApiModal, setShowApiModal] = useState(false);
  const [settingsWritable, setSettingsWritable] = useState<boolean | null>(
    null,
  );

  // Mount External Pack Modal
  const [showMountModal, setShowMountModal] = useState(false);
  const [mountPath, setMountPath] = useState("");
  const [mountError, setMountError] = useState<BannerState | null>(null);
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
  const [settingsMsg, setSettingsMsg] = useState<BannerState | null>(null);
  const [clearServerKey, setClearServerKey] = useState(false);
  const [clearLocalApiKey, setClearLocalApiKey] = useState(false);
  const [workspaceError, setWorkspaceError] = useState<BannerState | null>(
    null,
  );
  const changeTheme = (next: UiTheme) => {
    setThemeState(next);
    try {
      if (typeof window !== "undefined" && window.localStorage) {
        window.localStorage.setItem(UI_THEME_STORAGE_KEY, next);
      }
    } catch {
      /* ignore storage restriction */
    }
  };
  useEffect(() => {
    if (typeof document !== "undefined") {
      if (theme === "high-contrast") {
        document.documentElement.dataset.theme = "high-contrast";
      } else {
        delete document.documentElement.dataset.theme;
      }
    }
  }, [theme]);
  useEffect(() => {
    try {
      if (typeof window !== "undefined" && window.sessionStorage) {
        window.sessionStorage.setItem(SHELL_TAB_STORAGE_KEY, tab);
      }
    } catch {
      /* ignore storage restriction */
    }
  }, [tab]);
  useEffect(() => {
    try {
      if (typeof window !== "undefined" && window.sessionStorage) {
        if (activePackId) {
          window.sessionStorage.setItem(SHELL_PACK_STORAGE_KEY, activePackId);
        } else {
          window.sessionStorage.removeItem(SHELL_PACK_STORAGE_KEY);
        }
      }
    } catch {
      /* ignore storage restriction */
    }
  }, [activePackId]);
  const mountedRef = useRef(true);
  const loadRef = useRef<AbortController | null>(null);
  const mountDialogRef = useRef<HTMLDivElement | null>(null);
  const mountInputRef = useRef<HTMLInputElement | null>(null);
  const mountBtnRef = useRef<HTMLButtonElement | null>(null);
  const settingsDialogRef = useRef<HTMLDivElement | null>(null);
  const settingsInputRef = useRef<HTMLInputElement | null>(null);
  const settingsBtnRef = useRef<HTMLButtonElement | null>(null);
  const apiBtnRef = useRef<HTMLButtonElement | null>(null);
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
      if (!mountedRef.current || signal.aborted) return;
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
      const rejected = results.flatMap((result, i) =>
        result.status === "rejected" && !isAbortError(result.reason)
          ? [
              {
                label: ["Packs", "Settings", "Nakama"][i] ?? "Studio",
                reason: result.reason,
              },
            ]
          : [],
      );
      if (rejected.length > 0) {
        const text = rejected
          .map(
            (r) =>
              `${r.label}: ${r.reason instanceof Error ? r.reason.message : String(r.reason)}`,
          )
          .join(" · ");
        setWorkspaceError({
          kind: "error",
          text,
          ...(rejected.length === 1 ? { error: rejected[0]!.reason } : {}),
        });
      } else {
        setWorkspaceError(null);
      }
    } finally {
      if (mountedRef.current && !signal.aborted) setWorkspaceLoading(false);
    }
  };
  useEffect(() => {
    mountedRef.current = true;
    void loadWorkspace();
    return () => {
      mountedRef.current = false;
      loadRef.current?.abort();
    };
  }, []);
  const closeSettings = () => {
    setNakamaServerKey("");
    setLlmApiKey("");
    setShowSettingsModal(false);
  };
  useDialogFocus({
    open: showMountModal,
    containerRef: mountDialogRef,
    initialFocusRef: mountInputRef,
    fallbackFocusRef: mountBtnRef,
    onEscape: () => {
      if (!mounting) setShowMountModal(false);
    },
  });
  useDialogFocus({
    open: showSettingsModal,
    containerRef: settingsDialogRef,
    initialFocusRef: settingsInputRef,
    fallbackFocusRef: settingsBtnRef,
    onEscape: () => {
      if (!savingSettings) closeSettings();
    },
  });
  const changeProvider = (next: LlmProviderKind) => {
    const [url, env] = defaults[llmProvider];
    if (!llmBaseUrl.trim() || llmBaseUrl === url)
      setLlmBaseUrl(defaults[next][0]);
    if (!llmApiKeyEnv.trim() || llmApiKeyEnv === env)
      setLlmApiKeyEnv(defaults[next][1]);
    setLlmProvider(next);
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
    if (settingsWritable === null) {
      void studioApi
        .getDoctor()
        .then((doc) => {
          if (
            mountedRef.current &&
            doc.runtime?.writableSettings !== undefined
          ) {
            setSettingsWritable(doc.runtime.writableSettings);
          }
        })
        .catch(() => {
          /* non-fatal hint check */
        });
    }
  };

  const handleSaveSettings = async () => {
    if (savingSettings) return;
    setSettingsMsg(null);
    setSavingSettings(true);
    try {
      const nakamaEnv = settings?.nakama.fromEnv;
      const nakamaPatch: Record<string, unknown> = {};
      if (!nakamaEnv?.httpUrl) nakamaPatch.httpUrl = nakamaUrl;
      if (!nakamaEnv?.consoleUrl) nakamaPatch.consoleUrl = nakamaConsoleUrl;
      if (!nakamaEnv?.serverKey) {
        nakamaPatch.clearServerKey = clearServerKey;
        if (!clearServerKey && nakamaServerKey.trim()) {
          nakamaPatch.serverKey = nakamaServerKey;
        }
      }
      const updated = await studioApi.updateSettings({
        godotAssetDir,
        ...(Object.keys(nakamaPatch).length > 0 ? { nakama: nakamaPatch } : {}),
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
      if (!mountedRef.current) return;
      setSettings(updated);
      setLlmApiKey("");
      setNakamaServerKey("");
      setClearServerKey(false);
      setClearLocalApiKey(false);
      setSettingsMsg({
        kind: "ok",
        text: t("app.settings_modal.saved"),
      });
      setShellAnnouncement(t("app.settings_modal.saved"));
      void loadWorkspace();
    } catch (err) {
      if (!mountedRef.current) return;
      setSettingsMsg({
        kind: "error",
        text: err instanceof Error ? err.message : String(err),
        error: err,
      });
      settingsInputRef.current?.focus();
    } finally {
      if (mountedRef.current) setSavingSettings(false);
    }
  };

  const handleMountPack = async () => {
    if (!mountPath.trim() || mounting) return;
    setMountError(null);
    setMounting(true);
    try {
      const mounted = await studioApi.mountPack(mountPath);
      if (!mountedRef.current) return;
      setMountPath("");
      setShowMountModal(false);
      await loadWorkspace();
      if (mountedRef.current) {
        setActivePackId(mounted.summary.packId);
        setShellAnnouncement(
          t("app.mount_success", { packId: mounted.summary.packId }),
        );
      }
    } catch (err) {
      if (!mountedRef.current) return;
      setMountError({
        kind: "error",
        text: err instanceof Error ? err.message : String(err),
        error: err,
      });
      mountInputRef.current?.focus();
    } finally {
      if (mountedRef.current) setMounting(false);
    }
  };

  const modalOpen =
    showMountModal || showSettingsModal || showApiModal || studioModalOpen;

  return (
    <div className="app-shell">
      <a className="skip-link" href="#main-content">
        {t("app.skip_to_main")}
      </a>
      <div
        className="sr-only"
        role="status"
        aria-live="polite"
        aria-atomic="true"
      >
        {shellAnnouncement}
      </div>
      <header
        className="topbar"
        inert={modalOpen}
        aria-hidden={modalOpen || undefined}
      >
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">
            M
          </span>
          <span>{t("app.brand")}</span>
        </div>

        <nav aria-label={t("app.nav_landmark")}>
          <div
            className="nav-tabs"
            role="tablist"
            aria-label={t("app.nav_tablist")}
            onKeyDown={(e) => {
              const idx = TAB_ORDER.indexOf(tab);
              let nextIdx = -1;
              if (e.key === "ArrowRight")
                nextIdx = (idx + 1) % TAB_ORDER.length;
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
                ["doctor", t("app.tab.doctor")],
                ["packs", t("app.tab.packs")],
                ["studio", t("app.tab.studio")],
                ["nakama", t("app.tab.nakama")],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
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
          </div>
        </nav>

        <div className="topbar-right">
          <div className="pack-picker">
            <select
              aria-label={t("app.active_pack_label")}
              disabled={workspaceLoading && packs.length === 0}
              value={activePackId ?? ""}
              onChange={(e) => setActivePackId(e.target.value || null)}
            >
              {packs.length === 0 && (
                <option value="">
                  {workspaceLoading
                    ? t("app.loading_packs")
                    : t("app.no_packs")}
                </option>
              )}
              {packs.map((p) => (
                <option key={p.packId} value={p.packId}>
                  {t("app.pack_option", {
                    packId: p.packId,
                    count: p.cardCount,
                    source: p.source,
                  })}
                </option>
              ))}
            </select>
            <button
              ref={mountBtnRef}
              type="button"
              className="sm"
              onClick={() => {
                setMountError(null);
                setShowMountModal(true);
              }}
            >
              {t("app.mount_button")}
            </button>
          </div>

          <select
            aria-label={t("app.locale_label")}
            className="locale-select"
            value={locale}
            onChange={(e) => setLocale(e.target.value as "en" | "ja" | "zh")}
          >
            {SUPPORTED_UI_LOCALES.map((item) => (
              <option key={item.code} value={item.code}>
                {item.label}
              </option>
            ))}
          </select>

          <button
            ref={apiBtnRef}
            type="button"
            className="sm"
            onClick={() => setShowApiModal(true)}
          >
            {t("app.openapi_button")}
          </button>

          <button
            ref={settingsBtnRef}
            type="button"
            className="sm"
            onClick={openSettings}
          >
            {t("app.settings_button")}
          </button>

          <button
            type="button"
            className={`pill ${nakamaStatus?.online ? "ok" : "error"}`}
            onClick={() => setTab("nakama")}
            aria-label={t("app.nakama_pill_aria", {
              state: nakamaStatus?.online
                ? t("common.online")
                : t("common.offline"),
            })}
            title={t("app.tab.nakama")}
          >
            <span className="dot" aria-hidden="true" />
            {t("app.nakama_pill", {
              state: nakamaStatus?.online
                ? t("common.online")
                : t("common.offline"),
            })}
          </button>
        </div>
      </header>

      <main
        id="main-content"
        className="main-content"
        tabIndex={-1}
        inert={modalOpen}
        aria-hidden={modalOpen || undefined}
      >
        <h1 className="sr-only">{t("app.brand")}</h1>
        {workspaceError && (
          <ErrorBanner
            banner={workspaceError}
            onDismiss={() => setWorkspaceError(null)}
            onRetry={() => void loadWorkspace()}
            onOpenSettings={openSettings}
          />
        )}
        <StudioErrorBoundary resetKey={`${tab}:${activePackId ?? ""}`}>
          <div
            role="tabpanel"
            id={`studio-tabpanel-${tab}`}
            aria-labelledby={`studio-tab-${tab}`}
            tabIndex={-1}
          >
            <Suspense
              fallback={
                <div className="panel muted" role="status" aria-live="polite">
                  {t("common.loading")}
                </div>
              }
            >
              {tab === "doctor" && (
                <DoctorTab
                  activePackId={activePackId}
                  onPacksChanged={() => void loadWorkspace()}
                  onOpenSettings={openSettings}
                  onOpenApiExplorer={() => setShowApiModal(true)}
                  onWritableSettingsChange={setSettingsWritable}
                />
              )}
              {tab === "packs" && (
                <PacksTab
                  key={activePackId ?? "__none__"}
                  packs={packs}
                  activePackId={activePackId}
                  onSelectPack={(id) => setActivePackId(id)}
                  onRefreshPacks={() => void loadWorkspace()}
                  onOpenSettings={openSettings}
                />
              )}
              {tab === "studio" && (
                <CardStudioTab
                  key={activePackId ?? "__none__"}
                  onPacksChanged={() => void loadWorkspace()}
                  packId={activePackId}
                  settings={settings}
                  onOpenSettings={openSettings}
                  onModalOpenChange={setStudioModalOpen}
                  onAnnounce={setShellAnnouncement}
                />
              )}
              {tab === "nakama" && (
                <NakamaOpsTab
                  onStatusUpdated={(s) => setNakamaStatus(s)}
                  onOpenSettings={openSettings}
                />
              )}
            </Suspense>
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
            ref={mountDialogRef}
            className="modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="mount-modal-title"
            tabIndex={-1}
            onClick={(e) => e.stopPropagation()}
          >
            <form
              className="stack"
              onSubmit={(e) => {
                e.preventDefault();
                void handleMountPack();
              }}
            >
              <div className="row-between">
                <h2 id="mount-modal-title" className="panel-title">
                  {t("app.mount_modal.title")}
                </h2>
                <button
                  type="button"
                  className="sm ghost"
                  aria-disabled={mounting}
                  onClick={() => {
                    if (!mounting) setShowMountModal(false);
                  }}
                >
                  {t("common.close")}
                </button>
              </div>
              <div className="muted">{t("app.mount_modal.desc")}</div>
              {mountError && (
                <ErrorBanner
                  banner={mountError}
                  onDismiss={() => {
                    setMountError(null);
                    mountInputRef.current?.focus();
                  }}
                />
              )}
              <div className="field">
                <label htmlFor="mount-pack-path">
                  {t("app.mount_modal.path_label")}
                </label>
                <input
                  ref={mountInputRef}
                  id="mount-pack-path"
                  type="text"
                  readOnly={mounting}
                  placeholder={t("app.mount_modal.path_placeholder")}
                  value={mountPath}
                  onChange={(e) => setMountPath(e.target.value)}
                />
              </div>
              <div className="row-between">
                <button
                  type="button"
                  aria-disabled={mounting}
                  onClick={() => {
                    if (!mounting) setShowMountModal(false);
                  }}
                >
                  {t("common.cancel")}
                </button>
                <button
                  type="submit"
                  className="primary"
                  aria-disabled={mounting || !mountPath.trim()}
                >
                  {mounting
                    ? t("app.mount_modal.submitting")
                    : t("app.mount_modal.submit")}
                </button>
              </div>
            </form>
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
            ref={settingsDialogRef}
            className="modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="settings-modal-title"
            tabIndex={-1}
            onClick={(e) => e.stopPropagation()}
          >
            <form
              className="stack"
              onSubmit={(e) => {
                e.preventDefault();
                void handleSaveSettings();
              }}
            >
              <div className="row-between">
                <h2 id="settings-modal-title" className="panel-title">
                  {t("app.settings_modal.title")}
                </h2>
                <button
                  type="button"
                  className="sm ghost"
                  aria-disabled={savingSettings}
                  onClick={() => {
                    if (!savingSettings) closeSettings();
                  }}
                >
                  {t("common.close")}
                </button>
              </div>
              {settingsMsg && (
                <ErrorBanner
                  banner={settingsMsg}
                  onDismiss={() => {
                    setSettingsMsg(null);
                    settingsInputRef.current?.focus();
                  }}
                />
              )}

              <div className="grid-2">
                <div className="field">
                  <label htmlFor="settings-ui-locale">
                    {t("app.locale_label")}
                  </label>
                  <select
                    id="settings-ui-locale"
                    value={locale}
                    onChange={(e) =>
                      setLocale(e.target.value as "en" | "ja" | "zh")
                    }
                  >
                    {SUPPORTED_UI_LOCALES.map((item) => (
                      <option key={item.code} value={item.code}>
                        {item.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="settings-ui-theme">
                    {t("app.settings_modal.theme_label")}
                  </label>
                  <select
                    id="settings-ui-theme"
                    value={theme}
                    onChange={(e) => changeTheme(e.target.value as UiTheme)}
                  >
                    <option value="default">
                      {t("app.settings_modal.theme_default")}
                    </option>
                    <option value="high-contrast">
                      {t("app.settings_modal.theme_high_contrast")}
                    </option>
                  </select>
                </div>
              </div>

              <div className="field">
                <label htmlFor="settings-godot-dir">
                  {t("app.settings_modal.godot_dir")}
                </label>
                <input
                  ref={settingsInputRef}
                  id="settings-godot-dir"
                  type="text"
                  value={godotAssetDir}
                  onChange={(e) => setGodotAssetDir(e.target.value)}
                />
              </div>

              {(settings?.nakama.fromEnv?.httpUrl ||
                settings?.nakama.fromEnv?.consoleUrl ||
                settings?.nakama.fromEnv?.serverKey) && (
                <div
                  id="settings-nakama-env-hint"
                  className="banner info"
                  role="status"
                  style={{ fontSize: 12 }}
                >
                  {t("app.settings_modal.nakama_env_hint")}
                </div>
              )}

              {settingsWritable === false && (
                <div
                  id="settings-readonly-hint"
                  className="banner warn"
                  role="alert"
                  style={{ fontSize: 12 }}
                >
                  {t("app.settings_modal.readonly_hint")}
                </div>
              )}

              <div className="grid-2">
                <div className="field">
                  <label htmlFor="settings-nakama-url">
                    {t("app.settings_modal.nakama_url")}
                  </label>
                  <input
                    id="settings-nakama-url"
                    type="text"
                    disabled={Boolean(settings?.nakama.fromEnv?.httpUrl)}
                    aria-describedby={
                      settings?.nakama.fromEnv?.httpUrl
                        ? "settings-nakama-env-hint"
                        : undefined
                    }
                    value={nakamaUrl}
                    onChange={(e) => setNakamaUrl(e.target.value)}
                  />
                </div>
                <div className="field">
                  <label htmlFor="settings-nakama-console">
                    {t("app.settings_modal.nakama_console")}
                  </label>
                  <input
                    id="settings-nakama-console"
                    type="text"
                    disabled={Boolean(settings?.nakama.fromEnv?.consoleUrl)}
                    aria-describedby={
                      settings?.nakama.fromEnv?.consoleUrl
                        ? "settings-nakama-env-hint"
                        : undefined
                    }
                    value={nakamaConsoleUrl}
                    onChange={(e) => setNakamaConsoleUrl(e.target.value)}
                  />
                </div>
              </div>

              <div className="field">
                <label htmlFor="settings-nakama-key">
                  {t("app.settings_modal.nakama_key")}
                </label>
                <input
                  id="settings-nakama-key"
                  type="password"
                  placeholder={
                    settings?.nakama.hasServerKey
                      ? t("app.settings_modal.key_saved")
                      : t("app.settings_modal.key_empty")
                  }
                  disabled={
                    clearServerKey ||
                    Boolean(settings?.nakama.fromEnv?.serverKey)
                  }
                  aria-describedby={
                    settings?.nakama.fromEnv?.serverKey
                      ? "settings-nakama-env-hint"
                      : undefined
                  }
                  value={nakamaServerKey}
                  onChange={(e) => setNakamaServerKey(e.target.value)}
                />
                <label className="row" style={{ gap: 6 }}>
                  <input
                    id="settings-nakama-clear"
                    type="checkbox"
                    disabled={Boolean(settings?.nakama.fromEnv?.serverKey)}
                    aria-describedby={
                      settings?.nakama.fromEnv?.serverKey
                        ? "settings-nakama-env-hint"
                        : undefined
                    }
                    checked={clearServerKey}
                    onChange={(e) => setClearServerKey(e.target.checked)}
                  />
                  {t("app.settings_modal.clear_key")}
                </label>
              </div>

              <hr
                style={{ border: "none", borderTop: "1px solid var(--border)" }}
              />

              <div className="row-between">
                <strong>{t("app.settings_modal.llm_section")}</strong>
                <span
                  className={`pill ${settings?.llm.hasEffectiveApiKey ? "ok" : "warn"}`}
                >
                  {settings?.llm.hasEffectiveApiKey
                    ? t("app.settings_modal.llm_active")
                    : t("app.settings_modal.llm_missing")}
                </span>
              </div>

              <div className="grid-2">
                <div className="field">
                  <label htmlFor="settings-llm-provider">
                    {t("app.settings_modal.llm_provider")}
                  </label>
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
                  <label htmlFor="settings-llm-model">
                    {t("app.settings_modal.llm_model")}
                  </label>
                  <input
                    id="settings-llm-model"
                    type="text"
                    value={llmModel}
                    onChange={(e) => setLlmModel(e.target.value)}
                  />
                </div>
              </div>

              <div className="field">
                <label htmlFor="settings-llm-base-url">
                  {t("app.settings_modal.llm_base_url")}
                </label>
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
                    {t("app.settings_modal.llm_key_env")}
                  </label>
                  <input
                    id="settings-llm-key-env"
                    type="text"
                    placeholder="OPENAI_API_KEY"
                    value={llmApiKeyEnv}
                    onChange={(e) => setLlmApiKeyEnv(e.target.value)}
                  />
                  {settings?.llm.hasLocalApiKey && (
                    <label className="row" style={{ gap: 6 }}>
                      <input
                        type="checkbox"
                        checked={clearLocalApiKey}
                        onChange={(e) => setClearLocalApiKey(e.target.checked)}
                      />
                      {t("app.settings_modal.clear_llm_key")}
                    </label>
                  )}
                </div>
                <div className="field">
                  <label htmlFor="settings-llm-api-key">
                    {t("app.settings_modal.llm_api_key")}
                  </label>
                  <input
                    id="settings-llm-api-key"
                    type="password"
                    placeholder={
                      settings?.llm.hasLocalApiKey
                        ? t("app.settings_modal.key_saved")
                        : t("app.settings_modal.key_empty")
                    }
                    disabled={clearLocalApiKey}
                    value={llmApiKey}
                    onChange={(e) => setLlmApiKey(e.target.value)}
                  />
                </div>
              </div>

              <div className="row-between">
                <button
                  type="button"
                  aria-disabled={savingSettings}
                  onClick={() => {
                    if (!savingSettings) closeSettings();
                  }}
                >
                  {t("common.close")}
                </button>
                <button
                  type="submit"
                  className="primary"
                  aria-disabled={savingSettings}
                >
                  {savingSettings
                    ? t("app.settings_modal.saving")
                    : t("app.settings_modal.save")}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      <Suspense fallback={null}>
        <OpenApiExplorerModal
          open={showApiModal}
          onClose={() => setShowApiModal(false)}
          fallbackFocusRef={apiBtnRef}
          onOpenSettings={openSettings}
        />
      </Suspense>
    </div>
  );
}
