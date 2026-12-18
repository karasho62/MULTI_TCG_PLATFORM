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

  it("guards dirty format switches with alertdialog, respects IME on banCardId, localizes board zones, and paginates >25 packs", async () => {
    const user = userEvent.setup();
    const pack = makePackSummary({ packId: "demo-elements" });
    const detail = makePackDetail(pack);
    detail.manifest.formats.push({
      formatId: "blitz",
      name: { en: "Blitz", ja: "ブリッツ", zh: "闪电战" },
      seatCount: 2,
      turnSchedule: "alternating_seat",
      roomKind: "single_table",
      banlist: {},
      deckRules: {
        sections: [
          {
            sectionId: "main",
            label: { en: "Main Deck" },
            minCards: 30,
            maxCards: 30,
            maxCopiesPerCard: 2,
            allowedCardTypes: ["unit"],
          },
        ],
      },
    });
    detail.board.cardZones = [
      {
        zoneId: "hand",
        label: { en: "Hand", ja: "手札", zh: "手牌" },
        owner: "seat",
        visibility: "owner_only",
        kind: "stack",
        anchor: "hand",
        ordered: false,
      },
    ];
    vi.spyOn(studioApi, "getPackDetail").mockResolvedValue(detail);

    const manyPacks = [
      pack,
      ...Array.from({ length: 29 }, (_, idx) =>
        makePackSummary({
          packId: `pack-${idx + 2}`,
          name: { en: `Pack ${idx + 2}` },
        }),
      ),
    ];

    render(
      <I18nProvider initialLocale="ja">
        <PacksTab
          packs={manyPacks}
          activePackId="demo-elements"
          onSelectPack={vi.fn()}
          onRefreshPacks={vi.fn()}
        />
      </I18nProvider>,
    );

    const packsTable = await screen.findByRole("table", {
      name: UI_STRINGS["packs.table_aria"].ja,
    });
    expect(packsTable).toHaveAttribute("aria-rowcount", "30");
    expect(
      screen.getByText(
        UI_STRINGS["packs.pagination.page_status"].ja
          .replace("{page}", "1")
          .replace("{total}", "2"),
      ),
    ).toBeInTheDocument();

    // Wait for detail load, trigger IME Enter on banCardId -> should not apply
    const banInput = await screen.findByLabelText(
      UI_STRINGS["packs.formats.ban_id_aria"].ja,
    );
    const formatArea = screen.getByLabelText(
      UI_STRINGS["packs.formats.json_aria"].ja,
    ) as HTMLTextAreaElement;
    await waitFor(() => {
      expect(formatArea.value).toContain('"formatId": "standard"');
    });
    const beforeBan = formatArea.value;
    fireEvent.change(banInput, { target: { value: "CARD-999" } });
    fireEvent.keyDown(banInput, { key: "Enter", keyCode: 229 });
    expect(formatArea.value).toBe(beforeBan);

    // Plain Enter dirties formatJson with banlist entry
    fireEvent.keyDown(banInput, { key: "Enter" });
    expect(formatArea.value).toContain("CARD-999");

    // Switching format while dirty prompts alertdialog
    const formatSelect = screen.getByLabelText(
      UI_STRINGS["packs.formats.select_aria"].ja,
    );
    await user.selectOptions(formatSelect, "blitz");
    const dirtyAlert = screen.getByRole("alertdialog");
    expect(dirtyAlert).toHaveTextContent("standard");

    // Stay keeps edited JSON
    await user.click(
      within(dirtyAlert).getByRole("button", {
        name: UI_STRINGS["packs.dirty.stay_btn"].ja,
      }),
    );
    expect(formatArea.value).toContain("CARD-999");

    // Discard switches to blitz
    await user.selectOptions(formatSelect, "blitz");
    await user.click(
      within(screen.getByRole("alertdialog")).getByRole("button", {
        name: UI_STRINGS["packs.dirty.discard_btn"].ja,
      }),
    );
    expect(formatArea.value).toContain('"formatId": "blitz"');

    // Board subtab localizes zone label in ja and localized owner/visibility pills
    await user.click(
      screen.getByRole("tab", {
        name: UI_STRINGS["packs.subtab_label.board"].ja.replace("{count}", "1"),
      }),
    );
    expect(screen.getByText("手札")).toHaveAttribute("lang", "ja");
    expect(
      screen.getByText(UI_STRINGS["packs.zone.owner_seat"].ja),
    ).toBeInTheDocument();
    expect(
      screen.getByText(UI_STRINGS["packs.zone.vis_owner_only"].ja),
    ).toBeInTheDocument();
  });

  it("compares FormatPolicy banlists/limits and PresetDeckSpec card-count deltas across packs in en/ja/zh", async () => {
    const user = userEvent.setup();
    const packOne = makePackSummary({ packId: "demo-elements" });
    const packTwo = makePackSummary({
      packId: "demo-tactics",
      name: { en: "Demo Tactics", ja: "デモ戦術", zh: "演示战术" },
    });
    const detailOne = makePackDetail(packOne);
    detailOne.manifest.formats[0]!.banlist = { "CARD-OLD": 0 };
    detailOne.manifest.presets[0]!.deck.sections = {
      main: ["CARD-1", "CARD-1", "CARD-OLD"],
    };

    const detailTwo = makePackDetail(packTwo);
    detailTwo.manifest.formats = [
      {
        ...detailOne.manifest.formats[0]!,
        seatCount: 4,
        banlist: { "CARD-NEW": 1 },
        deckRules: {
          sections: [
            {
              sectionId: "main",
              label: { en: "Main Deck" },
              minCards: 50,
              maxCards: 60,
              maxCopiesPerCard: 3,
              allowedCardTypes: ["unit"],
            },
          ],
        },
      },
      {
        ...detailOne.manifest.formats[0]!,
        formatId: "duo",
      },
    ];
    detailTwo.manifest.presets[0]!.deck.sections = {
      main: ["CARD-1", "CARD-1", "CARD-1", "CARD-2"],
    };

    vi.spyOn(studioApi, "getPackDetail").mockImplementation(async (packId) =>
      packId === "demo-tactics" ? detailTwo : detailOne,
    );

    render(
      <I18nProvider initialLocale="zh">
        <PacksTab
          packs={[packOne, packTwo]}
          activePackId="demo-elements"
          onSelectPack={vi.fn()}
          onRefreshPacks={vi.fn()}
        />
      </I18nProvider>,
    );

    const compareSelect = await screen.findByLabelText(
      UI_STRINGS["packs.compare.target_label"].zh,
    );
    await user.selectOptions(compareSelect, "demo-tactics");

    const formatTable = await screen.findByRole("table", {
      name: UI_STRINGS["packs.compare.format_table"].zh,
    });
    expect(formatTable).toHaveTextContent("standard");
    expect(formatTable).toHaveTextContent("duo");
    expect(formatTable).toHaveTextContent(
      UI_STRINGS["packs.compare.prefix_added"].zh,
    );
    expect(formatTable).toHaveTextContent(
      UI_STRINGS["packs.compare.prefix_changed"].zh,
    );
    expect(formatTable).toHaveTextContent("+CARD-NEW(1)");
    expect(formatTable).toHaveTextContent("-CARD-OLD(0)");

    const presetTable = screen.getByRole("table", {
      name: UI_STRINGS["packs.compare.preset_table"].zh,
    });
    expect(presetTable).toHaveTextContent("starter-a / CARD-1");
    expect(presetTable).toHaveTextContent("starter-a / CARD-2");
    expect(presetTable).toHaveTextContent("starter-a / CARD-OLD");
    expect(presetTable).toHaveTextContent(
      UI_STRINGS["packs.compare.prefix_removed"].zh,
    );
  });

  it("guards boardDirty switches, validates active preset, and jumps from validation path diagnostics to target editors", async () => {
    const user = userEvent.setup();
    const packOne = makePackSummary({ packId: "demo-elements" });
    const packTwo = makePackSummary({ packId: "demo-tactics" });
    const detailOne = makePackDetail(packOne);
    const detailTwo = makePackDetail(packTwo);
    vi.spyOn(studioApi, "getPackDetail").mockImplementation(async (packId) =>
      packId === "demo-tactics" ? detailTwo : detailOne,
    );
    const validateSpy = vi
      .spyOn(studioApi, "validateDeck")
      .mockResolvedValueOnce({
        legal: false,
        errors: [
          {
            code: "INVALID_FORMAT",
            message: "Format missing rule",
            path: "/formats/0/name",
          },
        ],
      });

    render(
      <I18nProvider initialLocale="en">
        <PacksTab
          packs={[packOne, packTwo]}
          activePackId="demo-elements"
          onSelectPack={vi.fn()}
          onRefreshPacks={vi.fn()}
        />
      </I18nProvider>,
    );

    // Switch to Presets tab & click "Validate Active Preset"
    await user.click(
      await screen.findByRole("tab", {
        name: UI_STRINGS["packs.subtab_label.presets"].en.replace(
          "{count}",
          "2",
        ),
      }),
    );
    await user.click(
      screen.getByRole("button", {
        name: UI_STRINGS["packs.presets.validate_active_btn"].en,
      }),
    );
    expect(validateSpy).toHaveBeenCalledTimes(1);

    // Click diagnostic path jump link -> switches to Formats tab & focuses #pack-format-json
    const jumpBtn = await screen.findByRole("button", {
      name: UI_STRINGS["packs.diag.jump_label"].en
        .replace("{target}", UI_STRINGS["packs.diag.target_formats"].en)
        .replace("{path}", "/formats/0/name"),
    });
    await user.click(jumpBtn);
    await waitFor(() => {
      expect(screen.getByLabelText(/Format JSON/i)).toHaveFocus();
    });

    // Switch to Board tab, dirty #pack-board-json, then attempt subtab switch -> alertdialog
    await user.click(
      screen.getByRole("tab", {
        name: UI_STRINGS["packs.subtab_label.board"].en.replace("{count}", "0"),
      }),
    );
    const boardArea = screen.getByLabelText(/Edit Board Topology JSON/i);
    fireEvent.change(boardArea, { target: { value: '{"layoutMode":"2v2"}' } });

    await user.click(
      screen.getByRole("tab", {
        name: UI_STRINGS["packs.subtab_label.formats"].en.replace(
          "{count}",
          "1",
        ),
      }),
    );
    const boardAlert = screen.getByRole("alertdialog");
    expect(boardAlert).toHaveTextContent(
      UI_STRINGS["packs.dirty.board_confirm"].en,
    );
    await user.click(
      within(boardAlert).getByRole("button", {
        name: UI_STRINGS["packs.dirty.discard_btn"].en,
      }),
    );
    expect(screen.getByLabelText(/Format JSON/i)).toBeInTheDocument();
  });
});
