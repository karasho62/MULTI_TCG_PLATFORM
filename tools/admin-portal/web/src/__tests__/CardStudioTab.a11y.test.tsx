import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type {
  DoctorReport,
  DraftCardView,
  NakamaStatusReport,
  PackAuditReport,
  PackDetail,
  PackSummary,
  PublicStudioSettings,
} from "../../../server/studio-types.js";
import { App } from "../App.js";
import { StudioApiError, studioApi } from "../api.js";
import {
  CardStudioTab,
  MAX_INBOX_UPLOAD_BYTES,
} from "../components/CardStudioTab.js";
import { I18nProvider, UI_STRINGS } from "../i18n.js";

function makePackSummary(overrides: Partial<PackSummary> = {}): PackSummary {
  return {
    packId: "demo-elements",
    packVersion: "0.1.0",
    name: { en: "Demo Elements", ja: "デモ元素", zh: "演示元素" },
    source: "builtin",
    packDir: "/workspace/packs/demo-elements",
    cardCount: 2,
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
    sets: ["SET01"],
    cardTypes: ["unit"],
    colors: ["red"],
  };
}

function makeCardView(
  cardId: string,
  overrides: Partial<DraftCardView> = {},
): DraftCardView {
  return {
    cardFile: "cards/core.json",
    currentDigest: "digest-" + cardId,
    staleDigest: false,
    card: {
      cardId,
      setId: "SET01",
      cardType: "unit",
      cost: 2,
      colors: ["red"],
      keywords: ["haste"],
      traits: ["elemental"],
      stats: { power: 3000 },
      name: {
        en: `${cardId} Flame`,
        zh: `${cardId} 炎`,
      },
      text: {
        en: "On Play: Draw 1 card.",
        zh: "登场时：抽1张牌。",
      },
    },
    draft: {
      cardId,
      setId: "SET01",
      sourceDigest: "digest-" + cardId,
      status: "needs_review",
      engineMode: "declarative",
      declarativeSpec: { triggers: [] },
      scriptSnippet: "",
      manualOverrides: { lockedFields: [] },
      pendingProposals: [
        {
          source: "compiler",
          createdAt: "2026-01-01T00:00:00Z",
          status: "draft",
          engineMode: "declarative",
        },
      ],
    },
    ...overrides,
  };
}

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

const SAMPLE_AUDIT: PackAuditReport = {
  packId: "demo-elements",
  packVersion: "0.1.0",
  source: "builtin",
  generatedAt: "2026-01-01T00:00:00Z",
  totalCards: 2,
  cardsBySet: { SET01: 2 },
  cardsByType: { unit: 2 },
  draftCounts: {
    unparsed: 0,
    draft: 1,
    needs_review: 1,
    verified: 0,
    blocked: 0,
  },
  staleDigestCards: [],
  pendingProposalCards: ["CARD-001"],
  illegalPresets: [],
  missingLocalization: { ja: 2, zh: 0 },
  hasCustomAuditCommand: false,
};

function stubStudioApis(summary: PackSummary, cards: DraftCardView[]) {
  const detail = makePackDetail(summary);
  vi.spyOn(studioApi, "listPacks").mockResolvedValue({ packs: [summary] });
  vi.spyOn(studioApi, "getSettings").mockResolvedValue(SAMPLE_SETTINGS);
  vi.spyOn(studioApi, "getNakamaStatus").mockResolvedValue({
    online: false,
    httpUrl: "http://127.0.0.1:7350",
    consoleUrl: "http://127.0.0.1:7351",
    checkedAt: "2026-01-01T00:00:00Z",
    packCount: 0,
    packRefs: [],
    packs: [],
  } satisfies NakamaStatusReport);
  vi.spyOn(studioApi, "getDoctor").mockResolvedValue({
    generatedAt: "2026-01-01T00:00:00Z",
    platformRoot: "/workspace",
    protocolVersion: "1.0.0",
    sdkApiVersion: "0.1.0",
    checks: [],
    stagedPacks: [],
    packs: [],
  } satisfies DoctorReport);
  vi.spyOn(studioApi, "getPackDetail").mockResolvedValue(detail);
  vi.spyOn(studioApi, "scanInbox").mockResolvedValue({
    packId: summary.packId,
    inboxDir: "/workspace/packs/demo-elements/inbox",
    files: [],
  });
  vi.spyOn(studioApi, "getPackAudit").mockResolvedValue({
    ...SAMPLE_AUDIT,
    totalCards: cards.length,
  });
  vi.spyOn(studioApi, "listAgentBatches").mockResolvedValue({
    batches: [
      {
        batchId: "batch-001",
        createdAt: "2026-01-01T00:00:00Z",
        cardCount: 1,
        jsonPath: "batches/batch-001.json",
      },
    ],
  });
  vi.spyOn(studioApi, "getDrafts").mockImplementation(
    async (_packId, queryOrSignal) => {
      const query =
        queryOrSignal && !(queryOrSignal instanceof AbortSignal)
          ? queryOrSignal
          : undefined;
      const offset = query?.offset ?? 0;
      const limit = query?.limit ?? 50;
      return {
        packId: summary.packId,
        store: {
          schema: "tcg-authoring-drafts-1",
          packId: summary.packId,
          revision: 1,
          updatedAt: "2026-01-01T00:00:00Z",
        },
        total: cards.length,
        filteredTotal: cards.length,
        offset,
        limit,
        facets: {
          sets: ["SET01"],
          types: ["unit"],
          colors: ["red"],
        },
        cards: cards.slice(offset, offset + limit),
      };
    },
  );
}

describe("CardStudioTab Accessibility & Wave 9 UX", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    window.sessionStorage?.clear();
  });

  // Ensure initial clean sessionStorage before CardStudioTab tests
  beforeEach(() => {
    window.sessionStorage?.clear();
  });

  it("portals studio modals outside inert main shell and restores focus cleanly", async () => {
    const user = userEvent.setup();
    const summary = makePackSummary({ writable: true });
    stubStudioApis(summary, [makeCardView("CARD-001")]);

    const importSpy = vi
      .spyOn(studioApi, "importAgentBatch")
      .mockRejectedValueOnce(
        new StudioApiError({
          status: 400,
          code: "INVALID_BATCH_PAYLOAD",
          message: "Bad JSON payload",
        }),
      );
    vi.spyOn(studioApi, "emitPackCode").mockResolvedValue({
      packId: "demo-elements",
      outputPath: "dist/generated-cards.ts",
      cardCount: 1,
      emittedCardIds: ["CARD-001"],
      skippedCardIds: [],
      preview: "export const CARD_001 = {};",
    });

    render(
      <I18nProvider initialLocale="en">
        <App />
      </I18nProvider>,
    );

    await user.click(
      await screen.findByRole("tab", {
        name: UI_STRINGS["app.tab.studio"].en,
      }),
    );

    const importTrigger = await screen.findByRole("button", {
      name: UI_STRINGS["studio.catalog.import_batch"].en,
    });
    importTrigger.focus();
    await user.click(importTrigger);

    const importDialog = await screen.findByRole("dialog");
    const headerEl = document.querySelector("header.topbar");
    const mainEl = document.querySelector("main#main-content");
    expect(importDialog.closest("main")).toBeNull();
    expect(document.body.contains(importDialog)).toBe(true);
    expect(headerEl).toHaveAttribute("inert");
    expect(mainEl).toHaveAttribute("inert");

    await act(async () => {
      await new Promise((r) => setTimeout(r, 25));
    });
    const batchSelect = within(importDialog).getByLabelText(
      UI_STRINGS["studio.import_modal.batch_label"].en,
    );
    expect(batchSelect).toHaveFocus();

    // ErrorBanner inside modal retains focus within dialog on Dismiss
    await user.selectOptions(batchSelect, "batch-001");
    await user.click(
      within(importDialog).getByRole("button", {
        name: UI_STRINGS["studio.import_modal.submit_btn"].en,
      }),
    );
    expect(importSpy).toHaveBeenCalledTimes(1);
    const modalAlert = await within(importDialog).findByRole("alert");
    expect(modalAlert).toHaveTextContent("[INVALID_BATCH_PAYLOAD]");
    await user.click(
      within(modalAlert).getByRole("button", {
        name: UI_STRINGS["common.dismiss"].en,
      }),
    );
    expect(batchSelect).toHaveFocus();

    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    expect(headerEl).not.toHaveAttribute("inert");
    expect(mainEl).not.toHaveAttribute("inert");
    expect(importTrigger).toHaveFocus();

    // Emit modal portal + focus restore
    const emitTrigger = screen.getByRole("button", {
      name: UI_STRINGS["studio.catalog.emit_code"].en,
    });
    emitTrigger.focus();
    await user.click(emitTrigger);

    const emitDialog = await screen.findByRole("dialog");
    expect(emitDialog.closest("main")).toBeNull();
    expect(headerEl).toHaveAttribute("inert");
    expect(mainEl).toHaveAttribute("inert");
    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    expect(emitTrigger).toHaveFocus();
  });

  it("disables mutating controls on read-only packs while still allowing LLM dry-run", async () => {
    const user = userEvent.setup();
    const summary = makePackSummary({ writable: false });
    stubStudioApis(summary, [makeCardView("CARD-001")]);

    const saveCardSpy = vi.spyOn(studioApi, "updateCard");
    const compileSpy = vi.spyOn(studioApi, "compileCards");
    const llmSpy = vi.spyOn(studioApi, "llmGenerate").mockResolvedValue({
      packId: "demo-elements",
      provider: "openai-compatible",
      model: "gpt-4o-mini",
      dryRun: true,
      outcomes: [{ cardId: "CARD-001", action: "preview" }],
    });

    render(
      <I18nProvider initialLocale="en">
        <CardStudioTab
          packId="demo-elements"
          settings={SAMPLE_SETTINGS}
          onOpenSettings={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(
      await screen.findByText(UI_STRINGS["studio.readonly_banner"].en),
    ).toBeInTheDocument();

    const saveTextBtn = screen.getByRole("button", { name: "Save Card Text" });
    const compileBtn = screen.getByRole("button", { name: "Compile Card" });
    const saveDraftBtn = screen.getByRole("button", { name: "Save Draft" });
    const acceptProposalBtn = screen.getByRole("button", {
      name: "Accept Proposal",
    });
    expect(saveTextBtn).toHaveAttribute("aria-disabled", "true");
    expect(compileBtn).toHaveAttribute("aria-disabled", "true");
    expect(saveDraftBtn).toHaveAttribute("aria-disabled", "true");
    expect(acceptProposalBtn).toHaveAttribute("aria-disabled", "true");

    await user.click(saveTextBtn);
    await user.click(compileBtn);
    expect(saveCardSpy).not.toHaveBeenCalled();
    expect(compileSpy).not.toHaveBeenCalled();

    const llmBtn = screen.getByRole("button", {
      name: UI_STRINGS["studio.catalog.llm_generate"].en,
    });
    expect(llmBtn).toHaveAttribute("aria-disabled", "true");

    await user.click(
      screen.getByLabelText(UI_STRINGS["studio.dry_run_label"].en),
    );
    expect(llmBtn).toHaveAttribute("aria-disabled", "false");
    await user.click(llmBtn);
    expect(llmSpy).toHaveBeenCalledWith("demo-elements", {
      cardIds: ["CARD-001"],
      dryRun: true,
    });
  });

  it("supports catalog search clear/Escape, row keyboard scrollIntoView, page jump validation, and reviewer radiogroup + lang attributes", async () => {
    const user = userEvent.setup();
    const summary = makePackSummary({ writable: true });
    const manyCards = Array.from({ length: 55 }, (_, i) =>
      makeCardView(`CARD-${String(i + 1).padStart(3, "0")}`),
    );
    stubStudioApis(summary, manyCards);

    render(
      <I18nProvider initialLocale="en">
        <CardStudioTab
          packId="demo-elements"
          settings={SAMPLE_SETTINGS}
          onOpenSettings={vi.fn()}
        />
      </I18nProvider>,
    );

    const searchInput = (await screen.findByLabelText(
      UI_STRINGS["studio.catalog.search_aria"].en,
    )) as HTMLInputElement;
    fireEvent.change(searchInput, { target: { value: "Flame" } });
    expect(searchInput.value).toBe("Flame");

    searchInput.focus();
    fireEvent.keyDown(searchInput, { key: "Escape" });
    expect(searchInput.value).toBe("");

    fireEvent.change(searchInput, { target: { value: "Unit" } });
    await user.click(
      screen.getByRole("button", {
        name: UI_STRINGS["studio.catalog.clear_search"].en,
      }),
    );
    expect(searchInput.value).toBe("");
    expect(searchInput).toHaveFocus();

    // Row keyboard navigation calls scrollIntoView
    const row1 = screen.getByRole("row", { name: /CARD-001/ });
    row1.focus();
    const scrollSpy = vi.spyOn(HTMLElement.prototype, "scrollIntoView");
    fireEvent.keyDown(row1, { key: "ArrowDown" });
    expect(scrollSpy).toHaveBeenCalledWith({ block: "nearest" });

    // Strict /^\d+$/ page jump
    const pageJumpInput = screen.getByLabelText(
      /Jump to page/i,
    ) as HTMLInputElement;
    fireEvent.change(pageJumpInput, { target: { value: "2" } });
    fireEvent.keyDown(pageJumpInput, { key: "Enter" });
    expect(
      await screen.findByRole("row", { name: /CARD-051/ }),
    ).toBeInTheDocument();

    fireEvent.change(pageJumpInput, { target: { value: "1a" } });
    fireEvent.keyDown(pageJumpInput, { key: "Enter" });
    expect(pageJumpInput.value).toBe("2");

    // CardReviewerPane radiogroup ArrowRight/Home + lang + apiUrl image src
    const artImg = screen.getByRole("img");
    expect(artImg).toHaveAttribute(
      "src",
      "/api/packs/demo-elements/art/CARD-001",
    );

    const radioGroup = screen.getByRole("radiogroup", {
      name: UI_STRINGS["studio.preview_locale_group"].en,
    });
    const enRadio = within(radioGroup).getByRole("radio", { name: "EN" });
    const jaRadio = within(radioGroup).getByRole("radio", { name: "日本語" });
    const zhRadio = within(radioGroup).getByRole("radio", { name: "中文" });
    expect(enRadio).toHaveAttribute("aria-checked", "true");

    enRadio.focus();
    fireEvent.keyDown(enRadio, { key: "ArrowRight" });
    expect(jaRadio).toHaveAttribute("aria-checked", "true");
    // CARD-001 has no Japanese translation, so fallback lang stays "en"
    expect(screen.getByText("CARD-001 Flame")).toHaveAttribute("lang", "en");

    fireEvent.keyDown(jaRadio, { key: "ArrowRight" });
    expect(zhRadio).toHaveAttribute("aria-checked", "true");
    expect(screen.getByText("CARD-001 炎")).toHaveAttribute("lang", "zh");
  }, 15_000);

  it("guards unsaved card edits with Stay/Discard alertdialog and renders localized zh reviewer labels", async () => {
    const user = userEvent.setup();
    const summary = makePackSummary({ writable: true });
    stubStudioApis(summary, [
      makeCardView("CARD-001"),
      makeCardView("CARD-002"),
    ]);

    render(
      <I18nProvider initialLocale="zh">
        <CardStudioTab
          packId="demo-elements"
          settings={SAMPLE_SETTINGS}
          onOpenSettings={vi.fn()}
        />
      </I18nProvider>,
    );

    const nameEnInput = (await screen.findByLabelText(
      UI_STRINGS["studio.reviewer.name_en"].zh,
    )) as HTMLInputElement;
    expect(
      screen.getByRole("button", {
        name: UI_STRINGS["studio.reviewer.save_draft"].zh,
      }),
    ).toBeInTheDocument();

    fireEvent.change(nameEnInput, { target: { value: "Edited Flame" } });
    expect(
      screen.getByText(UI_STRINGS["studio.reviewer.unsaved_badge"].zh),
    ).toBeInTheDocument();

    // Clicking row 2 while dirty opens inline alertdialog guard without discarding edit
    await user.click(screen.getByRole("row", { name: /CARD-002/ }));
    const dirtyDialog = screen.getByRole("alertdialog");
    expect(dirtyDialog).toHaveTextContent("CARD-001");
    expect(nameEnInput.value).toBe("Edited Flame");

    // Stay keeps edited value on CARD-001
    await user.click(
      within(dirtyDialog).getByRole("button", {
        name: UI_STRINGS["studio.dirty.stay_btn"].zh,
      }),
    );
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(nameEnInput.value).toBe("Edited Flame");

    // Discard & Switch loads CARD-002 cleanly
    await user.click(screen.getByRole("row", { name: /CARD-002/ }));
    const secondDialog = screen.getByRole("alertdialog");
    await user.click(
      within(secondDialog).getByRole("button", {
        name: UI_STRINGS["studio.dirty.discard_btn"].zh,
      }),
    );
    await waitFor(() => {
      expect(nameEnInput.value).toBe("CARD-002 Flame");
    });
  });

  it("persists catalog filters in sessionStorage, cancels multi-chunk Select filtered, and confirms >500 batch operations", async () => {
    const user = userEvent.setup();
    const summary = makePackSummary({ writable: true, cardCount: 600 });
    stubStudioApis(summary, [
      makeCardView("CARD-001"),
      makeCardView("CARD-002"),
    ]);

    const chunkCards = Array.from({ length: 500 }, (_, i) =>
      makeCardView(`CARD-${String(i + 1).padStart(4, "0")}`),
    );
    const extraCards = Array.from({ length: 100 }, (_, i) =>
      makeCardView(`CARD-${String(i + 501).padStart(4, "0")}`),
    );
    let rejectChunk2!: (err: unknown) => void;
    const getDraftsSpy = vi
      .spyOn(studioApi, "getDrafts")
      .mockImplementation((_packId, params, signal) => {
        const q = params && !("aborted" in params) ? params : undefined;
        if ((q?.limit ?? 50) === 500 && (q?.offset ?? 0) === 0) {
          return Promise.resolve({
            store: {
              schema: "tcg-authoring-drafts-1",
              packId: "demo-elements",
              updatedAt: "2026-01-01T00:00:00Z",
              revision: 1,
            },
            cards: chunkCards,
            total: 600,
            filteredTotal: 600,
          });
        }
        if ((q?.limit ?? 50) === 500 && (q?.offset ?? 0) === 500) {
          return new Promise((_res, rej) => {
            rejectChunk2 = rej;
            signal?.addEventListener("abort", () => {
              rej(new DOMException("Aborted", "AbortError"));
            });
          });
        }
        return Promise.resolve({
          store: {
            schema: "tcg-authoring-drafts-1",
            packId: "demo-elements",
            updatedAt: "2026-01-01T00:00:00Z",
            revision: 1,
          },
          cards: chunkCards.slice(0, 2),
          total: 600,
          filteredTotal: 600,
        });
      });

    const batchVerifySpy = vi
      .spyOn(studioApi, "batchVerifyDrafts")
      .mockResolvedValue({
        packId: "demo-elements",
        verified: [],
        rejected: [],
        revision: 2,
      });

    const { unmount } = render(
      <I18nProvider initialLocale="en">
        <CardStudioTab
          packId="demo-elements"
          settings={SAMPLE_SETTINGS}
          onOpenSettings={vi.fn()}
        />
      </I18nProvider>,
    );

    const statusFilter = (await screen.findByLabelText(
      UI_STRINGS["studio.catalog.filter_status"].en,
    )) as HTMLSelectElement;
    await user.selectOptions(statusFilter, "needs_review");
    await waitFor(() => {
      const saved = window.sessionStorage.getItem(
        "studio.catalog.filters.demo-elements",
      );
      expect(saved).toContain('"statusFilter":"needs_review"');
    });

    // Unmount and re-mount restores saved statusFilter
    unmount();
    render(
      <I18nProvider initialLocale="en">
        <CardStudioTab
          packId="demo-elements"
          settings={SAMPLE_SETTINGS}
          onOpenSettings={vi.fn()}
        />
      </I18nProvider>,
    );
    const restoredStatus = (await screen.findByLabelText(
      UI_STRINGS["studio.catalog.filter_status"].en,
    )) as HTMLSelectElement;
    expect(restoredStatus.value).toBe("needs_review");

    // Multi-chunk Select All Filtered shows progress + Cancel button
    await user.click(
      screen.getByRole("button", { name: /Select All Filtered \(600\)/ }),
    );
    expect(
      await screen.findByRole("button", {
        name: UI_STRINGS["studio.catalog.cancel_select"].en,
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        UI_STRINGS["studio.catalog.selecting_progress"].en
          .replace("{loaded}", "500")
          .replace("{total}", "600"),
      ),
    ).toBeInTheDocument();

    await user.click(
      screen.getByRole("button", {
        name: UI_STRINGS["studio.catalog.cancel_select"].en,
      }),
    );
    expect(
      screen.queryByRole("button", {
        name: UI_STRINGS["studio.catalog.cancel_select"].en,
      }),
    ).not.toBeInTheDocument();
    void rejectChunk2;

    // Now let chunk 2 resolve so 600 cards are selected -> Mark Verified requires >500 alertdialog confirmation
    getDraftsSpy.mockImplementation((_packId, params) => {
      const q = params && !("aborted" in params) ? params : undefined;
      if ((q?.limit ?? 50) === 500 && (q?.offset ?? 0) === 500) {
        return Promise.resolve({
          store: {
            schema: "tcg-authoring-drafts-1",
            packId: "demo-elements",
            updatedAt: "2026-01-01T00:00:00Z",
            revision: 1,
          },
          cards: extraCards,
          total: 600,
          filteredTotal: 600,
        });
      }
      if ((q?.limit ?? 50) === 500 && (q?.offset ?? 0) === 0) {
        return Promise.resolve({
          store: {
            schema: "tcg-authoring-drafts-1",
            packId: "demo-elements",
            updatedAt: "2026-01-01T00:00:00Z",
            revision: 1,
          },
          cards: chunkCards,
          total: 600,
          filteredTotal: 600,
        });
      }
      return Promise.resolve({
        store: {
          schema: "tcg-authoring-drafts-1",
          packId: "demo-elements",
          updatedAt: "2026-01-01T00:00:00Z",
          revision: 1,
        },
        cards: chunkCards.slice(0, 2),
        total: 600,
        filteredTotal: 600,
      });
    });

    await user.click(
      screen.getByRole("button", { name: /Select All Filtered \(600\)/ }),
    );
    await waitFor(() => {
      expect(screen.getByText(/600 selected/)).toBeInTheDocument();
    });

    await user.click(
      screen.getByRole("button", {
        name: UI_STRINGS["studio.catalog.mark_verified"].en,
      }),
    );
    const confirmAlert = screen.getByRole("alertdialog");
    expect(batchVerifySpy).not.toHaveBeenCalled();

    await user.click(
      within(confirmAlert).getByRole("button", {
        name: UI_STRINGS["studio.catalog.large_batch_proceed"].en.replace(
          "{count}",
          "600",
        ),
      }),
    );
    await waitFor(() => {
      expect(batchVerifySpy).toHaveBeenCalledTimes(1);
    });
    expect(batchVerifySpy.mock.calls[0]![1].cardIds).toHaveLength(600);
  });

  it("supports Review Unsaved Diff, Reset to Saved, Undo Reset, and IME-safe Ctrl/Cmd+S + Alt+Shift+R shortcuts", async () => {
    const user = userEvent.setup();
    const summary = makePackSummary({ writable: true });
    const initialView = makeCardView("CARD-001");
    stubStudioApis(summary, [initialView]);
    const updateCardSpy = vi.spyOn(studioApi, "updateCard").mockResolvedValue({
      card: {
        ...initialView.card,
        name: { ...initialView.card.name, en: "Updated Name" },
      },
      cardFile: initialView.cardFile,
      sourceDigest: "digest-updated",
    });
    const saveDraftSpy = vi
      .spyOn(studioApi, "saveDraft")
      .mockResolvedValue({ ...initialView.draft!, revision: 2 });

    render(
      <I18nProvider initialLocale="en">
        <CardStudioTab
          packId="demo-elements"
          settings={SAMPLE_SETTINGS}
          onOpenSettings={vi.fn()}
        />
      </I18nProvider>,
    );

    const nameEnInput = (await screen.findByLabelText(
      UI_STRINGS["studio.reviewer.name_en"].en,
    )) as HTMLInputElement;
    const notesInput = screen.getByLabelText(
      UI_STRINGS["studio.reviewer.review_notes"].en,
    ) as HTMLTextAreaElement;

    fireEvent.change(nameEnInput, { target: { value: "Updated Name" } });
    fireEvent.change(notesInput, { target: { value: "Timing verified" } });

    const diffBtn = screen.getByRole("button", {
      name: /Review Unsaved Diff \(2\)/,
    });
    await user.click(diffBtn);
    const diffRegion = screen.getByRole("region", {
      name: UI_STRINGS["studio.reviewer.diff_region_aria"].en,
    });
    expect(diffRegion).toHaveTextContent("Name (EN)");
    expect(diffRegion).toHaveTextContent("Updated Name");
    expect(diffRegion).toHaveTextContent("Timing verified");

    // IME composing Ctrl+S (keyCode 229 / Process) must NOT trigger save
    fireEvent.keyDown(nameEnInput, {
      key: "s",
      ctrlKey: true,
      keyCode: 229,
    });
    fireEvent.keyDown(nameEnInput, {
      key: "Process",
      ctrlKey: true,
    });
    expect(updateCardSpy).not.toHaveBeenCalled();
    expect(saveDraftSpy).not.toHaveBeenCalled();

    // Alt+Shift+R using e.code="KeyR" (even with macOS Option+Shift symbol key "‰") resets to saved
    fireEvent.keyDown(nameEnInput, {
      key: "‰",
      code: "KeyR",
      altKey: true,
      shiftKey: true,
    });
    expect(nameEnInput.value).toBe("CARD-001 Flame");
    expect(notesInput.value).toBe("");
    expect(
      screen.queryByText(UI_STRINGS["studio.reviewer.unsaved_badge"].en),
    ).not.toBeInTheDocument();

    // Undo Reset restores exact dirty edits
    const undoBtn = screen.getByRole("button", {
      name: UI_STRINGS["studio.reviewer.undo_reset_btn"].en,
    });
    await user.click(undoBtn);
    expect(nameEnInput.value).toBe("Updated Name");
    expect(notesInput.value).toBe("Timing verified");

    // Ctrl/Cmd+S saves localization + draft
    fireEvent.keyDown(notesInput, {
      key: "s",
      code: "KeyS",
      ctrlKey: true,
    });
    await waitFor(() => {
      expect(updateCardSpy).toHaveBeenCalledTimes(1);
      expect(saveDraftSpy).toHaveBeenCalledTimes(1);
    });
  });

  it("guards catalog search Escape and page-jump Enter during IME composition and localizes zh tooltips", async () => {
    const summary = makePackSummary({ writable: true });
    stubStudioApis(summary, [
      makeCardView("CARD-001"),
      makeCardView("CARD-002"),
    ]);
    const draftsSpy = vi.spyOn(studioApi, "getDrafts");

    render(
      <I18nProvider initialLocale="zh">
        <CardStudioTab
          packId="demo-elements"
          settings={SAMPLE_SETTINGS}
          onOpenSettings={vi.fn()}
        />
      </I18nProvider>,
    );

    const searchInput = (await screen.findByLabelText(
      UI_STRINGS["studio.catalog.search_aria"].zh,
    )) as HTMLInputElement;
    fireEvent.change(searchInput, { target: { value: "flame" } });
    fireEvent.keyDown(searchInput, { key: "Escape", keyCode: 229 });
    fireEvent.keyDown(searchInput, { key: "Process" });
    expect(searchInput.value).toBe("flame");

    fireEvent.keyDown(searchInput, { key: "Escape" });
    expect(searchInput.value).toBe("");

    const compileBtn = screen.getByRole("button", {
      name: UI_STRINGS["studio.catalog.compile_builtin"].zh.replace(
        "{count}",
        "1",
      ),
    });
    expect(compileBtn).toHaveAttribute(
      "title",
      UI_STRINGS["studio.catalog.tooltip.uses_builtin_compiler"].zh,
    );

    const callsBeforeJump = draftsSpy.mock.calls.length;
    const pageInput = screen.getByLabelText(
      UI_STRINGS["studio.catalog.page_jump_aria"].zh.replace("{total}", "1"),
    );
    fireEvent.keyDown(pageInput, { key: "Enter", keyCode: 229 });
    expect(draftsSpy).toHaveBeenCalledTimes(callsBeforeJump);
  });

  it("isolates catalog filters across packs, resets focus to search box, rejects empty import & oversized inbox files, and locks modal aria-busy", async () => {
    const user = userEvent.setup();
    window.sessionStorage.clear();
    const summaryA = makePackSummary({ packId: "pack-a", writable: true });
    const summaryB = makePackSummary({ packId: "pack-b", writable: true });
    const cardsA = [makeCardView("CARD-A1"), makeCardView("CARD-A2")];
    const cardsB = [makeCardView("CARD-B1")];
    stubStudioApis(summaryA, cardsA);
    vi.spyOn(studioApi, "getPackDetail").mockImplementation(async (id) =>
      makePackDetail(id === "pack-b" ? summaryB : summaryA),
    );
    vi.spyOn(studioApi, "getDrafts").mockImplementation(async (id) => ({
      store: {
        schema: "tcg-authoring-drafts-1",
        packId: id,
        packVersion: "0.1.0",
        updatedAt: "2026-01-01T00:00:00Z",
        revision: 1,
      },
      cards: id === "pack-b" ? cardsB : cardsA,
      total: id === "pack-b" ? 1 : 2,
      filteredTotal: id === "pack-b" ? 1 : 2,
    }));
    const uploadSpy = vi.spyOn(studioApi, "uploadInboxFile");

    let resolveImport!: () => void;
    const importSpy = vi
      .spyOn(studioApi, "importAgentBatch")
      .mockImplementation(
        () =>
          new Promise((resolve) => {
            resolveImport = () =>
              resolve({
                packId: "pack-b",
                applied: ["CARD-B1"],
                proposed: [],
                skipped: [],
              });
          }),
      );

    const { rerender } = render(
      <I18nProvider initialLocale="en">
        <CardStudioTab
          packId="pack-a"
          settings={SAMPLE_SETTINGS}
          onOpenSettings={vi.fn()}
        />
      </I18nProvider>,
    );

    const searchInput = (await screen.findByLabelText(
      UI_STRINGS["studio.catalog.search_aria"].en,
    )) as HTMLInputElement;

    // Dirty card localization edit triggers alertdialog on card switch (Stay keeps edit, Discard switches)
    const nameEnInput = screen.getByLabelText(
      UI_STRINGS["studio.reviewer.name_en"].en,
    ) as HTMLInputElement;
    await user.clear(nameEnInput);
    await user.type(nameEnInput, "Unsaved Draft");
    expect(
      await screen.findByText(UI_STRINGS["studio.reviewer.unsaved_badge"].en),
    ).toBeInTheDocument();
    await user.click(screen.getAllByText("CARD-A2")[0]!);
    const dirtyAlert = await screen.findByRole("alertdialog");
    await user.click(
      within(dirtyAlert).getByRole("button", {
        name: UI_STRINGS["studio.dirty.stay_btn"].en,
      }),
    );
    expect(nameEnInput.value).toContain("Unsaved Draft");

    await user.click(screen.getAllByText("CARD-A2")[0]!);
    await user.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", {
        name: UI_STRINGS["studio.dirty.discard_btn"].en,
      }),
    );

    fireEvent.change(searchInput, { target: { value: "pack-a-only" } });
    expect(
      window.sessionStorage.getItem("studio.catalog.filters.pack-a"),
    ).toContain("pack-a-only");

    // Re-render directly with pack-b (no unmount key): pack-a query must NOT leak into pack-b storage
    rerender(
      <I18nProvider initialLocale="en">
        <CardStudioTab
          packId="pack-b"
          settings={SAMPLE_SETTINGS}
          onOpenSettings={vi.fn()}
        />
      </I18nProvider>,
    );
    expect((await screen.findAllByText("CARD-B1")).length).toBeGreaterThan(0);
    expect(
      window.sessionStorage.getItem("studio.catalog.filters.pack-b") ?? "",
    ).not.toContain("pack-a-only");

    // Reset Filters restores focus cleanly to catalog search input
    fireEvent.change(searchInput, { target: { value: "temp-filter" } });
    const resetBtn = screen.getByRole("button", {
      name: UI_STRINGS["studio.catalog.reset"].en,
    });
    await user.click(resetBtn);
    expect(searchInput.value).toBe("");
    expect(searchInput).toHaveFocus();

    // Oversized inbox file pre-flight blocks read & POST upload cleanly
    const dropInput = screen.getByLabelText(
      UI_STRINGS["studio.inbox.upload_aria"].en,
    ) as HTMLInputElement;
    const hugeFile = new File(["x"], "huge-dump.json", {
      type: "application/json",
    });
    Object.defineProperty(hugeFile, "size", {
      value: MAX_INBOX_UPLOAD_BYTES + 1,
    });
    fireEvent.change(dropInput, { target: { files: [hugeFile] } });
    const sizeAlert = await screen.findByRole("alert");
    expect(sizeAlert).toHaveTextContent("[PAYLOAD_TOO_LARGE]");
    expect(uploadSpy).not.toHaveBeenCalled();

    // AgentBatchImportModal blocks empty items, shows aria-busy while importing, and restores focus on Escape
    const importBtn = screen.getByRole("button", {
      name: UI_STRINGS["studio.catalog.import_batch"].en,
    });
    await user.click(importBtn);
    const importDialog = await screen.findByRole("dialog", {
      name: UI_STRINGS["studio.import_modal.title"].en,
    });
    const jsonArea = within(importDialog).getByLabelText(
      UI_STRINGS["studio.import_modal.json_label"].en,
    );
    fireEvent.change(jsonArea, { target: { value: "{bad" } });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 300));
    });
    expect(jsonArea).toHaveAttribute("aria-invalid", "true");

    fireEvent.change(jsonArea, { target: { value: '{"items": []}' } });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 300));
    });
    await user.click(
      within(importDialog).getByRole("button", {
        name: UI_STRINGS["studio.import_modal.submit_btn"].en,
      }),
    );
    expect(importSpy).not.toHaveBeenCalled();

    fireEvent.change(jsonArea, {
      target: {
        value: '[{"cardId":"CARD-B1","engineMode":"declarative"}]',
      },
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 300));
    });
    await user.click(
      within(importDialog).getByRole("button", {
        name: UI_STRINGS["studio.import_modal.submit_btn"].en,
      }),
    );
    expect(importSpy).toHaveBeenCalledTimes(1);
    expect(importDialog).toHaveAttribute("aria-busy", "true");

    await act(async () => {
      resolveImport();
      await Promise.resolve();
    });
  });
});
