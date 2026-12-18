import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type {
  DoctorReport,
  NakamaStatusReport,
  PackDetail,
  PackSummary,
  PublicStudioSettings,
} from "../../../server/studio-types.js";
import { App, StudioErrorBoundary } from "../App.js";
import { StudioApiError, studioApi } from "../api.js";
import { I18nProvider, UI_STRINGS } from "../i18n.js";

const SAMPLE_PACK: PackSummary = {
  packId: "demo-elements",
  packVersion: "0.1.0",
  name: { en: "Demo Elements", ja: "デモ元素", zh: "演示元素" },
  source: "builtin",
  packDir: "/workspace/packs/demo-elements",
  cardCount: 12,
  formatCount: 1,
  presetCount: 1,
  locales: ["en", "ja", "zh"],
  assetNamespace: "demo_elements",
  compat: {
    ok: true,
    protocolVersion: "1.0.0",
    sdkApiVersion: "0.1.0",
    errors: [],
    warnings: [],
  },
  distFreshness: "fresh",
  hasDist: true,
  trust: {
    trusted: true,
    configDigest: "abc123",
  },
  studioConfig: null,
};

const SAMPLE_SETTINGS: PublicStudioSettings = {
  mountedPackPaths: [],
  godotAssetDir: "/tmp/godot-assets",
  nakama: {
    httpUrl: "http://127.0.0.1:7350",
    consoleUrl: "http://127.0.0.1:7351",
    hasServerKey: false,
  },
  llm: {
    provider: "openai-compatible",
    baseUrl: "https://api.openai.com/v1",
    model: "gpt-4o-mini",
    apiKeyEnv: "OPENAI_API_KEY",
    hasLocalApiKey: false,
    hasEffectiveApiKey: false,
  },
};

const SAMPLE_NAKAMA: NakamaStatusReport = {
  online: true,
  httpUrl: "http://127.0.0.1:7350",
  consoleUrl: "http://127.0.0.1:7351",
  checkedAt: "2026-01-01T00:00:00Z",
  packCount: 1,
  packRefs: ["demo-elements@0.1.0"],
  packs: [],
};

const SAMPLE_DOCTOR: DoctorReport = {
  generatedAt: "2026-01-01T00:00:00Z",
  platformRoot: "/workspace",
  protocolVersion: "1.0.0",
  sdkApiVersion: "0.1.0",
  checks: [
    {
      id: "node",
      label: "Node.js",
      status: "ok",
      value: "v22",
    },
  ],
  stagedPacks: [],
  packs: [],
};

const SAMPLE_PACK_DETAIL: PackDetail = {
  summary: SAMPLE_PACK,
  manifest: {
    schema: "tcg-pack-manifest-1",
    packId: "demo-elements",
    packVersion: "0.1.0",
    name: { en: "Demo Elements", ja: "デモ元素", zh: "演示元素" },
    description: { en: "Demo pack" },
    defaultLocale: "en",
    locales: ["en", "ja", "zh"],
    engineCompat: { minSdkVersion: "0.1.0", protocolVersion: "1.0.0" },
    boardFile: "board.json",
    cardFiles: ["cards/core.json"],
    formats: [],
    presets: [],
    rulesEntry: "dist/index.js",
    assetNamespace: "demo_elements",
  },
  board: {
    schema: "tcg-board-1",
    layoutMode: "1v1",
    cardZones: [],
    tracks: [],
  },
  presetValidations: [],
  sets: ["CORE"],
  cardTypes: ["unit"],
  colors: ["red"],
};

function renderApp(initialLocale: "en" | "ja" | "zh" = "en") {
  return render(
    <I18nProvider initialLocale={initialLocale}>
      <App />
    </I18nProvider>,
  );
}

describe("App accessibility, landmarks, modals, and locale switching", () => {
  beforeEach(() => {
    window.sessionStorage?.clear();
    delete document.documentElement.dataset.theme;
    vi.spyOn(studioApi, "listPacks").mockResolvedValue({
      packs: [SAMPLE_PACK],
    });
    vi.spyOn(studioApi, "getSettings").mockResolvedValue(SAMPLE_SETTINGS);
    vi.spyOn(studioApi, "getNakamaStatus").mockResolvedValue(SAMPLE_NAKAMA);
    vi.spyOn(studioApi, "getDoctor").mockResolvedValue(SAMPLE_DOCTOR);
    vi.spyOn(studioApi, "listJobs").mockResolvedValue({ jobs: [] });
    vi.spyOn(studioApi, "getPackDetail").mockResolvedValue(SAMPLE_PACK_DETAIL);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    window.sessionStorage?.clear();
    delete document.documentElement.dataset.theme;
  });

  it("renders skip link, separated <nav> and tablist, sr-only h1, and focusable tabpanel", async () => {
    renderApp("en");

    await waitFor(() => {
      expect(studioApi.listPacks).toHaveBeenCalled();
    });

    const skipLink = screen.getByRole("link", {
      name: UI_STRINGS["app.skip_to_main"].en,
    });
    expect(skipLink).toHaveAttribute("href", "#main-content");

    const banner = screen.getByRole("banner");
    const nav = within(banner).getByRole("navigation", {
      name: UI_STRINGS["app.nav_landmark"].en,
    });
    const tablist = within(nav).getByRole("tablist", {
      name: UI_STRINGS["app.nav_tablist"].en,
    });
    expect(tablist).not.toBe(nav);

    const main = screen.getByRole("main");
    expect(main).toHaveAttribute("id", "main-content");
    expect(main).toHaveAttribute("tabindex", "-1");

    const h1 = within(main).getByRole("heading", { level: 1 });
    expect(h1).toHaveClass("sr-only");
    expect(h1).toHaveTextContent(UI_STRINGS["app.brand"].en);

    const tabpanel = within(main).getByRole("tabpanel");
    expect(tabpanel).toHaveAttribute("tabindex", "-1");
    expect(tabpanel).toHaveAttribute("aria-labelledby", "studio-tab-doctor");
  });

  it("supports roving keyboard navigation across studio tabs", async () => {
    const user = userEvent.setup();
    renderApp("en");

    const doctorTab = await screen.findByRole("tab", {
      name: UI_STRINGS["app.tab.doctor"].en,
    });
    const packsTab = screen.getByRole("tab", {
      name: UI_STRINGS["app.tab.packs"].en,
    });
    const nakamaTab = screen.getByRole("tab", {
      name: UI_STRINGS["app.tab.nakama"].en,
    });

    doctorTab.focus();
    expect(doctorTab).toHaveFocus();
    expect(doctorTab).toHaveAttribute("aria-selected", "true");

    await user.keyboard("{ArrowRight}");
    expect(packsTab).toHaveFocus();
    expect(packsTab).toHaveAttribute("aria-selected", "true");
    expect(
      screen.getByRole("tabpanel", { name: UI_STRINGS["app.tab.packs"].en }),
    ).toHaveAttribute("aria-labelledby", "studio-tab-packs");

    await user.keyboard("{End}");
    expect(nakamaTab).toHaveFocus();
    expect(nakamaTab).toHaveAttribute("aria-selected", "true");

    await user.keyboard("{Home}");
    expect(doctorTab).toHaveFocus();
    expect(doctorTab).toHaveAttribute("aria-selected", "true");
  });

  it("sets inert and aria-hidden on header/main while modal is open and restores focus on close", async () => {
    const user = userEvent.setup();
    renderApp("en");

    const mountBtn = await screen.findByRole("button", {
      name: UI_STRINGS["app.mount_button"].en,
    });
    mountBtn.focus();
    await user.click(mountBtn);

    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveAttribute("aria-modal", "true");
    const heading = within(dialog).getByRole("heading", { level: 2 });
    expect(heading).toHaveTextContent(UI_STRINGS["app.mount_modal.title"].en);
    expect(dialog).toHaveAttribute("aria-labelledby", heading.id);

    const headerEl = document.querySelector("header.topbar");
    const mainEl = document.querySelector("main#main-content");
    expect(headerEl).toHaveAttribute("inert");
    expect(headerEl).toHaveAttribute("aria-hidden", "true");
    expect(mainEl).toHaveAttribute("inert");
    expect(mainEl).toHaveAttribute("aria-hidden", "true");

    // Wait for requestAnimationFrame initial focus into mount path input
    await act(async () => {
      await new Promise((r) => setTimeout(r, 25));
    });
    expect(
      within(dialog).getByLabelText(
        UI_STRINGS["app.mount_modal.path_label"].en,
      ),
    ).toHaveFocus();

    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    expect(headerEl).not.toHaveAttribute("inert");
    expect(headerEl).not.toHaveAttribute("aria-hidden");
    expect(mainEl).not.toHaveAttribute("inert");
    expect(mainEl).not.toHaveAttribute("aria-hidden");
    expect(mountBtn).toHaveFocus();
  });

  it("switches UI language from topbar and settings modal across en/ja/zh", async () => {
    const user = userEvent.setup();
    renderApp("en");

    const topbarLocaleSelect = await screen.findByLabelText(
      UI_STRINGS["app.locale_label"].en,
    );
    await user.selectOptions(topbarLocaleSelect, "ja");

    expect(document.documentElement.lang).toBe("ja");
    expect(document.title).toBe(UI_STRINGS["app.title"].ja);
    expect(
      screen.getByRole("tab", { name: UI_STRINGS["app.tab.packs"].ja }),
    ).toBeInTheDocument();

    const settingsBtn = screen.getByRole("button", {
      name: UI_STRINGS["app.settings_button"].ja,
    });
    await user.click(settingsBtn);

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("heading", { level: 2 })).toHaveTextContent(
      UI_STRINGS["app.settings_modal.title"].ja,
    );

    const modalLocaleSelect = within(dialog).getByLabelText(
      UI_STRINGS["app.locale_label"].ja,
    );
    await user.selectOptions(modalLocaleSelect, "zh");

    expect(document.documentElement.lang).toBe("zh");
    expect(document.title).toBe(UI_STRINGS["app.title"].zh);
    expect(within(dialog).getByRole("heading", { level: 2 })).toHaveTextContent(
      UI_STRINGS["app.settings_modal.title"].zh,
    );
  });

  it("surfaces workspace fetch failures via unified ErrorBanner", async () => {
    vi.spyOn(studioApi, "listPacks").mockRejectedValueOnce(
      new StudioApiError({
        status: 503,
        code: "INTERNAL_ERROR",
        message: "Server unavailable",
      }),
    );

    renderApp("en");

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("[INTERNAL_ERROR]");
    expect(
      within(alert).getByRole("button", { name: "Retry" }),
    ).toBeInTheDocument();
  });

  it("renders localized StudioErrorBoundary fallback in ja and zh", () => {
    const consoleErr = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    try {
      function CrashChild(): never {
        throw new Error("render boom");
      }

      const { unmount } = render(
        <I18nProvider initialLocale="ja">
          <StudioErrorBoundary resetKey="tab-1">
            <CrashChild />
          </StudioErrorBoundary>
        </I18nProvider>,
      );

      const jaAlert = screen.getByRole("alert");
      expect(jaAlert).toHaveTextContent(UI_STRINGS["app.boundary_title"].ja);
      expect(jaAlert).toHaveTextContent(UI_STRINGS["app.boundary_message"].ja);
      expect(
        within(jaAlert).getByRole("button", {
          name: UI_STRINGS["app.boundary_reset"].ja,
        }),
      ).toBeInTheDocument();

      unmount();
      render(
        <I18nProvider initialLocale="zh">
          <StudioErrorBoundary resetKey="tab-2">
            <CrashChild />
          </StudioErrorBoundary>
        </I18nProvider>,
      );

      const zhAlert = screen.getByRole("alert");
      expect(zhAlert).toHaveTextContent(UI_STRINGS["app.boundary_title"].zh);
      expect(zhAlert).toHaveTextContent(UI_STRINGS["app.boundary_message"].zh);
      expect(
        within(zhAlert).getByRole("button", {
          name: UI_STRINGS["app.boundary_reset"].zh,
        }),
      ).toBeInTheDocument();
    } finally {
      consoleErr.mockRestore();
    }
  });

  it("hides decorative brand mark, guards settings double-submit, and restores focus on modal banner dismiss", async () => {
    const user = userEvent.setup();
    let resolveSave!: (value: PublicStudioSettings) => void;
    const updateSpy = vi
      .spyOn(studioApi, "updateSettings")
      .mockImplementationOnce(
        () =>
          new Promise<PublicStudioSettings>((res) => {
            resolveSave = res;
          }),
      )
      .mockRejectedValueOnce(
        new StudioApiError({
          status: 400,
          code: "INVALID_URL",
          message: "Bad endpoint URL",
        }),
      );

    renderApp("en");

    const brandMark = await screen.findByText("M");
    expect(brandMark).toHaveAttribute("aria-hidden", "true");

    await user.click(
      screen.getByRole("button", {
        name: UI_STRINGS["app.settings_button"].en,
      }),
    );
    const dialog = await screen.findByRole("dialog");
    const saveBtn = within(dialog).getByRole("button", {
      name: UI_STRINGS["app.settings_modal.save"].en,
    });

    // Double submit while saving triggers only 1 updateSettings call
    await user.click(saveBtn);
    await user.click(saveBtn);
    expect(updateSpy).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveSave(SAMPLE_SETTINGS);
      await Promise.resolve();
    });

    // Error on second save -> Dismiss restores focus to settings input
    await user.click(saveBtn);
    const modalAlert = await within(dialog).findByRole("alert");
    expect(modalAlert).toHaveTextContent("[INVALID_URL]");
    await user.click(
      within(modalAlert).getByRole("button", {
        name: UI_STRINGS["common.dismiss"].en,
      }),
    );
    expect(
      within(dialog).getByLabelText(
        UI_STRINGS["app.settings_modal.godot_dir"].en,
      ),
    ).toHaveFocus();
  });

  it("persists high-contrast theme and renders fromEnv Nakama fields read-only", async () => {
    const user = userEvent.setup();
    vi.spyOn(studioApi, "getSettings").mockResolvedValue({
      ...SAMPLE_SETTINGS,
      nakama: {
        ...SAMPLE_SETTINGS.nakama,
        fromEnv: {
          httpUrl: true,
          consoleUrl: false,
          serverKey: true,
        },
      },
    });
    const updateSpy = vi
      .spyOn(studioApi, "updateSettings")
      .mockResolvedValue(SAMPLE_SETTINGS);

    renderApp("en");

    // Persist selected tab across re-mount via sessionStorage
    const packsTab = await screen.findByRole("tab", {
      name: UI_STRINGS["app.tab.packs"].en,
    });
    await user.click(packsTab);
    expect(window.sessionStorage.getItem("studio.ui.tab")).toBe("packs");

    await user.click(
      screen.getByRole("button", {
        name: UI_STRINGS["app.settings_button"].en,
      }),
    );
    const dialog = await screen.findByRole("dialog");

    expect(
      within(dialog).getByText(
        UI_STRINGS["app.settings_modal.nakama_env_hint"].en,
      ),
    ).toHaveAttribute("id", "settings-nakama-env-hint");
    const nakamaUrlInput = within(dialog).getByLabelText(
      UI_STRINGS["app.settings_modal.nakama_url"].en,
    );
    expect(nakamaUrlInput).toBeDisabled();
    expect(nakamaUrlInput).toHaveAttribute(
      "aria-describedby",
      "settings-nakama-env-hint",
    );
    expect(
      within(dialog).getByLabelText(
        UI_STRINGS["app.settings_modal.nakama_console"].en,
      ),
    ).not.toBeDisabled();
    const nakamaKeyInput = within(dialog).getByLabelText(
      UI_STRINGS["app.settings_modal.nakama_key"].en,
    );
    expect(nakamaKeyInput).toBeDisabled();
    expect(nakamaKeyInput).toHaveAttribute(
      "aria-describedby",
      "settings-nakama-env-hint",
    );

    // Theme switch updates dataset.theme and localStorage
    const themeSelect = within(dialog).getByLabelText(
      UI_STRINGS["app.settings_modal.theme_label"].en,
    );
    await user.selectOptions(themeSelect, "high-contrast");
    expect(document.documentElement.dataset.theme).toBe("high-contrast");
    expect(window.localStorage.getItem("studio.ui.theme")).toBe(
      "high-contrast",
    );

    // Saving omits env-locked Nakama fields and announces saved status
    await user.click(
      within(dialog).getByRole("button", {
        name: UI_STRINGS["app.settings_modal.save"].en,
      }),
    );
    expect(updateSpy).toHaveBeenCalledTimes(1);
    const patchArg = updateSpy.mock.calls[0]![0] as {
      nakama?: Record<string, unknown>;
    };
    expect(patchArg.nakama).toEqual({
      consoleUrl: "http://127.0.0.1:7351",
    });
    expect(
      screen
        .getAllByRole("status")
        .some((el) =>
          el.textContent?.includes(UI_STRINGS["app.settings_modal.saved"].en),
        ),
    ).toBe(true);

    await user.keyboard("{Escape}");
    await user.click(
      screen.getByRole("button", {
        name: UI_STRINGS["app.mount_button"].en,
      }),
    );
    const mountDialog = await screen.findByRole("dialog");
    expect(
      within(mountDialog).getByLabelText(
        UI_STRINGS["app.mount_modal.path_label"].en,
      ),
    ).toHaveAttribute(
      "placeholder",
      UI_STRINGS["app.mount_modal.path_placeholder"].en,
    );
  });

  it("enforces high-contrast, prefers-contrast, and forced-colors focus parity in styles.css", () => {
    const css = readFileSync(
      path.resolve(import.meta.dirname, "../styles.css"),
      "utf8",
    );
    expect(css).toContain("@media (prefers-contrast: more)");
    expect(css).toContain(':root:not([data-theme="default"]) .pill.error');
    expect(css).toContain(
      ':root:not([data-theme="default"]) button.danger:disabled',
    );
    expect(css).toContain("@media (prefers-reduced-transparency: reduce)");
    expect(css).toContain(".dropzone:focus-within");
    expect(css).toContain("outline: 2px solid Highlight");
    expect(css).toContain('input[type="search"]');
    expect(css).toContain("input:disabled");
  });

  it("opens offline OpenApiExplorerModal (filters, GET-only guard, text/plain metrics probe, two-step Escape) and preserves Settings draft on error", async () => {
    const user = userEvent.setup();
    vi.spyOn(studioApi, "getDoctor").mockResolvedValue({
      ...SAMPLE_DOCTOR,
      runtime: {
        mode: "container",
        hasNpm: true,
        hasPackageJson: true,
        nonLoopbackBind: false,
        hasAllowedHosts: false,
        hasAllowedOrigins: false,
        writableSettings: false,
        writablePacksCount: 1,
        readOnlyPacksCount: 0,
      },
    });
    vi.spyOn(studioApi, "getOpenApiSpec").mockResolvedValue({
      openapi: "3.1.0",
      info: { title: "Pack Studio API", version: "1.0.0" },
      paths: {
        "/api/nakama/metrics": {
          get: {
            tags: ["Nakama"],
            summary: "Prometheus metrics",
            responses: { "200": { description: "OK" } },
          },
        },
        "/api/nakama/ops/prune-rooms": {
          post: {
            tags: ["Nakama"],
            summary: "Prune rooms",
            requestBody: {
              $ref: "#/components/schemas/PruneRoomsRequest",
            },
            responses: { "200": { description: "OK" } },
          },
        },
      },
      components: {
        schemas: {
          PruneRoomsRequest: { type: "object" },
        },
      },
    });
    const probeSpy = vi
      .spyOn(studioApi, "readOnlyGetPreview")
      .mockResolvedValue({
        status: 200,
        contentType: "text/plain; version=0.0.4",
        format: "text",
        data: "tcg_ops_prune_calls_total 3\n",
        rawText: "tcg_ops_prune_calls_total 3\n",
      });
    vi.spyOn(studioApi, "updateSettings").mockRejectedValueOnce(
      new StudioApiError({
        status: 500,
        code: "INTERNAL_ERROR",
        message: "EACCES: read-only directory",
      }),
    );

    renderApp("en");
    await waitFor(() => {
      expect(studioApi.listPacks).toHaveBeenCalled();
    });

    // Zero external CDN script/link tags
    expect(document.querySelectorAll('script[src^="http"]')).toHaveLength(0);
    expect(document.querySelectorAll('link[href^="http"]')).toHaveLength(0);

    const apiBtn = within(screen.getByRole("banner")).getByRole("button", {
      name: UI_STRINGS["app.openapi_button"].en,
    });
    await user.click(apiBtn);

    const apiDialog = await screen.findByRole("dialog", {
      name: UI_STRINGS["openapi.title"].en,
    });
    expect(document.querySelector("main#main-content")).toHaveAttribute(
      "inert",
    );

    const searchInput = within(apiDialog).getByLabelText(
      UI_STRINGS["openapi.search_label"].en,
    ) as HTMLInputElement;
    await user.type(searchInput, "metrics");
    expect(searchInput.value).toBe("metrics");

    await user.click(
      within(apiDialog).getByRole("button", {
        name: UI_STRINGS["openapi.probe_button"].en,
      }),
    );
    await waitFor(() => {
      expect(probeSpy).toHaveBeenCalledWith(
        "/api/nakama/metrics",
        expect.any(AbortSignal),
      );
    });
    expect(
      within(apiDialog).getByText(/tcg_ops_prune_calls_total 3/),
    ).toBeInTheDocument();

    // First Escape clears search box, keeping dialog open
    await user.keyboard("{Escape}");
    expect(searchInput.value).toBe("");
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    // Switch to POST route: no GET probe button and readOnlyGetPreview never called
    await user.click(
      within(apiDialog).getByRole("button", {
        name: "/api/nakama/ops/prune-rooms",
      }),
    );
    expect(
      within(apiDialog).queryByRole("button", {
        name: UI_STRINGS["openapi.probe_button"].en,
      }),
    ).not.toBeInTheDocument();
    expect(probeSpy).toHaveBeenCalledTimes(1);

    // Second Escape closes OpenAPI modal and restores focus to API Docs trigger
    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    expect(apiBtn).toHaveFocus();

    // Open Settings: writableSettings === false banner + unsaved draft preserved on EACCES
    await user.click(
      screen.getByRole("button", {
        name: UI_STRINGS["app.settings_button"].en,
      }),
    );
    const settingsDialog = await screen.findByRole("dialog", {
      name: UI_STRINGS["app.settings_modal.title"].en,
    });
    expect(
      within(settingsDialog).getByText(
        UI_STRINGS["app.settings_modal.readonly_hint"].en,
      ),
    ).toBeInTheDocument();

    const godotInput = within(settingsDialog).getByLabelText(
      UI_STRINGS["app.settings_modal.godot_dir"].en,
    ) as HTMLInputElement;
    await user.clear(godotInput);
    await user.type(godotInput, "/custom/unsaved-path");
    await user.click(
      within(settingsDialog).getByRole("button", {
        name: UI_STRINGS["app.settings_modal.save"].en,
      }),
    );
    await within(settingsDialog).findByText(/\[INTERNAL_ERROR\]/);
    expect(godotInput.value).toBe("/custom/unsaved-path");
  });
});
