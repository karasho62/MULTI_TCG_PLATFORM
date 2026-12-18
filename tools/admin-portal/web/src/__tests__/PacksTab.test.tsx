import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { PackDetail, PackSummary } from "../../../server/studio-types.js";
import { StudioApiError, studioApi } from "../api.js";
import { PacksTab } from "../components/PacksTab.js";
import { I18nProvider, UI_STRINGS } from "../i18n.js";

function makePackSummary(overrides: Partial<PackSummary> = {}): PackSummary {
  return {
    packId: "demo-elements",
    packVersion: "0.1.0",
    name: { en: "Demo Elements", ja: "デモ元素", zh: "演示元素" },
    source: "builtin",
    packDir: "/workspace/packs/demo-elements",
    cardCount: 16,
    formatCount: 1,
    presetCount: 2,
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
    writable: true,
    trust: {
      trusted: true,
      configDigest: "abc123",
    },
    studioConfig: null,
    ...overrides,
  };
}

function makePackDetail(summary: PackSummary): PackDetail {
  return {
    summary,
    manifest: {
      schema: "tcg-pack-manifest-1",
      packId: summary.packId,
      packVersion: summary.packVersion,
      name: summary.name,
      description: { en: "Demo pack" },
      defaultLocale: "en",
      locales: ["en", "ja", "zh"],
      engineCompat: { minSdkVersion: "0.1.0", protocolVersion: "1.0.0" },
      boardFile: "board.json",
      cardFiles: ["cards/core.json"],
      formats: [
        {
          formatId: "standard",
          name: { en: "Standard", ja: "スタンダード", zh: "标准赛制" },
          seatCount: 2,
          turnSchedule: "alternating_seat",
          roomKind: "single_table",
          banlist: {},
          deckRules: {
            sections: [
              {
                sectionId: "main",
                label: { en: "Main Deck" },
                minCards: 40,
                maxCards: 60,
                maxCopiesPerCard: 4,
                allowedCardTypes: ["unit"],
              },
            ],
          },
        },
      ],
      presets: [
        {
          id: "starter-a",
          name: { en: "Starter A", ja: "スターターA", zh: "入门 A" },
          colors: ["red"],
          formatIds: ["standard"],
          deck: { sections: { main: [] } },
        },
        {
          id: "starter-b",
          name: { en: "Starter B", ja: "スターターB", zh: "入门 B" },
          colors: ["red"],
          formatIds: ["standard"],
          deck: { sections: { main: [] } },
        },
      ],
      rulesEntry: "dist/index.js",
      assetNamespace: "demo_elements",
    },
    board: {
      schema: "tcg-board-1",
      layoutMode: "1v1",
      cardZones: [],
      tracks: [],
    },
    presetValidations: [
      { presetId: "starter-a", formatId: "standard", legal: true, errors: [] },
      { presetId: "starter-b", formatId: "standard", legal: true, errors: [] },
    ],
    sets: ["CORE"],
    cardTypes: ["unit"],
    colors: ["red"],
  };
}

describe("PacksTab accessibility, localization, and unmount recovery", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("renders localized names/aria-labels, scrolls preset rows on ArrowDown, and supports onTrustPack", async () => {
    const user = userEvent.setup();
    const pack = makePackSummary({
      trust: { trusted: false, configDigest: "x" },
    });
    const detail = makePackDetail(pack);

    vi.spyOn(studioApi, "getPackDetail").mockResolvedValue(detail);
    vi.spyOn(studioApi, "runDoctorTask").mockRejectedValueOnce(
      new StudioApiError({
        status: 403,
        code: "PACK_NOT_TRUSTED",
        message: "Untrusted",
      }),
    );
    const trustSpy = vi.spyOn(studioApi, "setPackTrust").mockResolvedValue({
      packId: "demo-elements",
      trust: { trusted: true, configDigest: "x" },
    });

    render(
      <I18nProvider initialLocale="ja">
        <PacksTab
          packs={[pack]}
          activePackId="demo-elements"
          onSelectPack={vi.fn()}
          onRefreshPacks={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(
      await screen.findByRole("heading", { name: /デモ元素/ }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "demo-elements をビルド" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "demo-elements をテスト" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("option", { name: "standard — スタンダード" }),
    ).toBeInTheDocument();

    // Subtab keyboard navigation -> Presets tab -> ArrowDown triggers scrollIntoView
    const formatsTab = screen.getByRole("tab", {
      name: /フォーマット/,
    });
    formatsTab.focus();
    fireEvent.keyDown(formatsTab, { key: "ArrowRight" });
    const presetTab = screen.getByRole("tab", { name: /プリセット/ });
    expect(presetTab).toHaveAttribute("aria-selected", "true");

    const row1 = await screen.findByRole("row", { name: /starter-a/ });
    row1.focus();
    const scrollSpy = vi.spyOn(HTMLElement.prototype, "scrollIntoView");
    fireEvent.keyDown(row1, { key: "ArrowDown" });
    expect(scrollSpy).toHaveBeenCalledWith({ block: "nearest" });
    expect(screen.getByRole("row", { name: /starter-b/ })).toHaveFocus();

    // Validate preset when server rejects with PACK_NOT_TRUSTED or format save fails -> ErrorBanner onTrustPack
    vi.spyOn(studioApi, "validateDeck").mockRejectedValueOnce(
      new StudioApiError({
        status: 403,
        code: "PACK_NOT_TRUSTED",
        message: "Not trusted",
      }),
    );
    await user.click(
      screen.getByRole("button", {
        name: UI_STRINGS["packs.presets.validate_btn"].ja,
      }),
    );
    const alert = await screen.findByRole("alert");
    await user.click(
      within(alert).getByRole("button", {
        name: UI_STRINGS["err.cta.trust_pack"].ja,
      }),
    );
    await waitFor(() => {
      expect(trustSpy).toHaveBeenCalledWith("demo-elements", true);
    });
  });

  it("announces pack unmount and moves focus cleanly to remaining pack row", async () => {
    const user = userEvent.setup();
    const builtin = makePackSummary({
      packId: "demo-elements",
      source: "builtin",
    });
    const mounted = makePackSummary({
      packId: "ext-pack",
      name: { en: "External Pack", ja: "外部パック", zh: "外部卡包" },
      source: "mounted",
      packDir: "/tmp/ext-pack",
    });

    vi.spyOn(studioApi, "getPackDetail").mockResolvedValue(
      makePackDetail(builtin),
    );
    const unmountSpy = vi
      .spyOn(studioApi, "unmountPack")
      .mockResolvedValue({ removed: true, packs: [builtin] });

    const onRefreshPacks = vi.fn();
    const { rerender } = render(
      <I18nProvider initialLocale="en">
        <PacksTab
          packs={[builtin, mounted]}
          activePackId="demo-elements"
          onSelectPack={vi.fn()}
          onRefreshPacks={onRefreshPacks}
        />
      </I18nProvider>,
    );

    await screen.findByRole("button", { name: "Unmount ext-pack" });
    await user.click(screen.getByRole("button", { name: "Unmount ext-pack" }));
    await waitFor(() => {
      expect(unmountSpy).toHaveBeenCalledWith("/tmp/ext-pack");
    });
    expect(onRefreshPacks).toHaveBeenCalledTimes(1);

    rerender(
      <I18nProvider initialLocale="en">
        <PacksTab
          packs={[builtin]}
          activePackId="demo-elements"
          onSelectPack={vi.fn()}
          onRefreshPacks={onRefreshPacks}
        />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(screen.getByRole("row", { name: /demo-elements/ })).toHaveFocus();
    });
  });
});
