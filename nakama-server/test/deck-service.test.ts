import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import type {
  BoardTopologySpec,
  CardCatalog,
  DeckSubmission,
  PackManifest,
} from "@tcg/platform-kernel";
import {
  MAX_USER_DECKS_PER_PACK,
  deleteUserDeck,
  listUserDecks,
  listUserDecksPage,
  resolveDeckSelection,
  saveUserDeck,
} from "../src/deck-service.js";
import { clearPackCacheForTests, loadPack } from "../src/pack-registry.js";
import { createMockNakama, type MockNakamaHarness } from "./mock-nakama.js";

function getPresetDecks(harness: MockNakamaHarness): {
  ember: DeckSubmission;
  tide: DeckSubmission;
} {
  const pack = loadPack(harness.nk, "demo-elements");
  const ember = pack.manifest.presets.find(
    (p) => p.id === "demo-ember-aegis",
  )!.deck;
  const tide = pack.manifest.presets.find(
    (p) => p.id === "demo-tide-gale",
  )!.deck;
  return { ember, tide };
}

function registerSecondaryPack(
  harness: MockNakamaHarness,
  options: { packId: string; withPreset: boolean },
): void {
  const catalog: CardCatalog = {
    packId: options.packId,
    packVersion: "0.1.0",
    cards: {
      "ALT-1": {
        cardId: "ALT-1",
        setId: "A",
        name: { en: "Spark" },
        cardType: "unit",
        colors: ["red"],
        cost: 1,
        stats: { ap: 1, hp: 1 },
        traits: [],
        keywords: [],
      },
    },
  };
  const manifest: PackManifest = {
    schema: "tcg-pack-manifest-1",
    packId: options.packId,
    packVersion: "0.1.0",
    engineCompat: {
      protocolVersion: "tcg-platform-v1",
      minSdkVersion: "1.0.0",
    },
    name: { en: "Secondary Pack" },
    locales: ["en"],
    defaultLocale: "en",
    cardFiles: ["cards.json"],
    boardFile: "board.json",
    rulesEntry: "src/index.ts",
    assetNamespace: options.packId,
    formats: [
      {
        formatId: "alt-1v1",
        name: { en: "Alt 1v1" },
        seatCount: 2,
        turnSchedule: "alternating_seat",
        roomKind: "single_table",
        deckRules: {
          sections: [
            {
              sectionId: "main",
              label: { en: "Main" },
              minCards: 1,
              maxCards: 10,
              maxCopiesPerCard: 4,
              allowedCardTypes: ["unit"],
            },
          ],
        },
        banlist: {},
      },
    ],
    presets: options.withPreset
      ? [
          {
            id: "alt-preset",
            name: { en: "Alt Preset" },
            colors: ["red"],
            formatIds: ["alt-1v1"],
            deck: { sections: { main: ["ALT-1"] } },
          },
        ]
      : [],
  };
  const board: BoardTopologySpec = { layoutMode: "1v1", cardZones: [] };
  const rulesSource = `
    exports.default = {
      packId: ${JSON.stringify(options.packId)},
      packVersion: "0.1.0",
      boardTopology: { layoutMode: "1v1", cardZones: [] },
      validateDeck: function(deck, format, cat) {
        return sdk.kernel.validateDeckAgainstFormat(deck, format, cat);
      },
      createInitialState: function() { return sdk.kernel.ok({}); },
      dispatch: function(state) { return sdk.kernel.ok({ state: state, events: [], gameOver: null }); },
      projectForSeat: function() { return {}; },
      queryLegalActions: function() { return null; },
      extractClockFacts: function() {
        return { terminal: false, turnNumber: 1, turnOwnerSeats: [0], decisionSeats: [], turnClockRunning: true, decisionClockRunning: false };
      }
    };
  `;
  harness.registerVirtualPack({ manifest, board, catalog, rulesSource });
}

describe("deck-service", () => {
  afterEach(() => {
    clearPackCacheForTests();
  });

  it("saveUserDeck persists valid deck with custom deckId and illegal draft retaining validationErrors", () => {
    const harness = createMockNakama();
    const { ember } = getPresetDecks(harness);

    const valid = saveUserDeck(harness.nk, "user-1", {
      deckId: "my-ember-list",
      packId: "demo-elements",
      formatId: "demo-1v1",
      name: "Ember Main",
      deck: ember,
    });
    assert.equal(valid.deckId, "my-ember-list");
    assert.equal(valid.packId, "demo-elements");
    assert.equal(valid.formatId, "demo-1v1");
    assert.equal(valid.name, "Ember Main");
    assert.equal(valid.legal, true);
    assert.deepEqual(valid.validationErrors, []);

    const draft = saveUserDeck(harness.nk, "user-1", {
      packId: "demo-elements",
      formatId: "demo-1v1",
      name: "",
      deck: { sections: { main: ["EL-001", "EL-001"] } },
    });
    assert.match(draft.deckId, /^deck-[0-9a-f-]{12}$/);
    assert.equal(draft.name, "Untitled Deck");
    assert.equal(draft.legal, false);
    assert.ok(draft.validationErrors.length > 0);
    assert.equal(draft.validationErrors[0]?.code, "SECTION_SIZE_INVALID");

    // Malformed non-empty deckId (>80 code points / whitespace) rejects with INVALID_DECK_ID, while empty deckId allocates UUID and name truncates to 80 chars
    const longId = "x".repeat(85);
    for (const badId of [longId, "   ", "bad deck!"]) {
      assert.throws(
        () =>
          saveUserDeck(harness.nk, "user-1", {
            deckId: badId,
            packId: "demo-elements",
            formatId: "demo-1v1",
            name: "Should Fail",
            deck: ember,
          }),
        /INVALID_DECK_ID/,
      );
    }
    const longName = "N".repeat(100);
    const emptyIdAuto = saveUserDeck(harness.nk, "user-1", {
      deckId: "",
      packId: "demo-elements",
      formatId: "demo-1v1",
      name: longName,
      deck: ember,
    });
    assert.match(emptyIdAuto.deckId, /^deck-/);
    assert.equal(emptyIdAuto.name.length, 80);
  });

  it("listUserDecks filters by packId, isolates users, and sorts by updatedAtMs descending", () => {
    const harness = createMockNakama();
    registerSecondaryPack(harness, { packId: "alt-pack", withPreset: true });
    const { ember, tide } = getPresetDecks(harness);

    const originalNow = Date.now;
    try {
      Date.now = () => 1_000;
      saveUserDeck(harness.nk, "user-a", {
        deckId: "oldest",
        packId: "demo-elements",
        formatId: "demo-1v1",
        name: "Oldest",
        deck: ember,
      });

      Date.now = () => 3_000;
      saveUserDeck(harness.nk, "user-a", {
        deckId: "newest",
        packId: "demo-elements",
        formatId: "demo-1v1",
        name: "Newest",
        deck: tide,
      });

      Date.now = () => 2_000;
      saveUserDeck(harness.nk, "user-a", {
        deckId: "middle-alt",
        packId: "alt-pack",
        formatId: "alt-1v1",
        name: "Middle Alt",
        deck: { sections: { main: ["ALT-1"] } },
      });

      Date.now = () => 4_000;
      saveUserDeck(harness.nk, "user-b", {
        deckId: "other-user-deck",
        packId: "demo-elements",
        formatId: "demo-1v1",
        name: "Other User",
        deck: ember,
      });
    } finally {
      Date.now = originalNow;
    }

    const allUserA = listUserDecks(harness.nk, "user-a");
    assert.deepEqual(
      allUserA.map((d) => d.deckId),
      ["newest", "middle-alt", "oldest"],
    );

    const onlyDemoUserA = listUserDecks(harness.nk, "user-a", "demo-elements");
    assert.deepEqual(
      onlyDemoUserA.map((d) => d.deckId),
      ["newest", "oldest"],
    );

    const onlyAltUserA = listUserDecks(harness.nk, "user-a", "alt-pack");
    assert.deepEqual(
      onlyAltUserA.map((d) => d.deckId),
      ["middle-alt"],
    );
  });

  it("deleteUserDeck removes only the targeted deck", () => {
    const harness = createMockNakama();
    const { ember, tide } = getPresetDecks(harness);

    saveUserDeck(harness.nk, "user-1", {
      deckId: "keep-me",
      packId: "demo-elements",
      formatId: "demo-1v1",
      name: "Keep",
      deck: ember,
    });
    saveUserDeck(harness.nk, "user-1", {
      deckId: "drop-me",
      packId: "demo-elements",
      formatId: "demo-1v1",
      name: "Drop",
      deck: tide,
    });

    const del = deleteUserDeck(
      harness.nk,
      "user-1",
      "demo-elements",
      "drop-me",
    );
    assert.deepEqual(del, { deleted: true });

    const remaining = listUserDecks(harness.nk, "user-1", "demo-elements");
    assert.deepEqual(
      remaining.map((d) => d.deckId),
      ["keep-me"],
    );
  });

  it("resolveDeckSelection obeys precedence: inline deck > stored deckId > presetId > fallback preset", () => {
    const harness = createMockNakama();
    const { ember, tide } = getPresetDecks(harness);

    // Build a distinct legal inline deck (valid 20-card crimson/ivory deck with different copy counts)
    const inlineDeck: DeckSubmission = {
      name: "Inline Custom",
      sections: {
        main: [
          "EL-001",
          "EL-001",
          "EL-001",
          "EL-002",
          "EL-002",
          "EL-002",
          "EL-002",
          "EL-003",
          "EL-003",
          "EL-003",
          "EL-004",
          "EL-004",
          "EL-004",
          "EL-009",
          "EL-009",
          "EL-009",
          "EL-010",
          "EL-010",
          "EL-013",
          "EL-015",
        ],
      },
    };

    saveUserDeck(harness.nk, "user-1", {
      deckId: "stored-tide",
      packId: "demo-elements",
      formatId: "demo-1v1",
      name: "Stored Tide",
      deck: tide,
    });

    // 1. Inline beats stored deckId and presetId
    const fromInline = resolveDeckSelection(
      harness.nk,
      "user-1",
      "demo-elements",
      "demo-1v1",
      {
        deck: inlineDeck,
        deckId: "stored-tide",
        presetId: "demo-ember-aegis",
      },
    );
    assert.deepEqual(fromInline, inlineDeck);

    // 2. Stored deckId beats presetId
    const fromStored = resolveDeckSelection(
      harness.nk,
      "user-1",
      "demo-elements",
      "demo-1v1",
      {
        deckId: "stored-tide",
        presetId: "demo-ember-aegis",
      },
    );
    assert.deepEqual(fromStored, tide);

    // 3. Explicit presetId beats default fallback first preset
    const fromPreset = resolveDeckSelection(
      harness.nk,
      "user-1",
      "demo-elements",
      "demo-1v1",
      { presetId: "demo-tide-gale" },
    );
    assert.deepEqual(fromPreset, tide);

    // 4. Empty selection falls back to first preset (demo-ember-aegis)
    const fromFallback = resolveDeckSelection(
      harness.nk,
      "user-1",
      "demo-elements",
      "demo-1v1",
      {},
    );
    assert.deepEqual(fromFallback, ember);
  });

  it("resolveDeckSelection rejects missing deckId, missing presetId, empty presets fallback, and illegal decks", () => {
    const harness = createMockNakama();
    registerSecondaryPack(harness, {
      packId: "no-presets-pack",
      withPreset: false,
    });

    assert.throws(
      () =>
        resolveDeckSelection(
          harness.nk,
          "user-1",
          "demo-elements",
          "demo-1v1",
          {
            deckId: "ghost-deck",
          },
        ),
      /DECK_NOT_FOUND:ghost-deck/,
    );

    // Cross-user isolation: user-2 cannot resolve user-1's stored deckId
    const { ember } = getPresetDecks(harness);
    saveUserDeck(harness.nk, "user-1", {
      deckId: "private-user1-deck",
      packId: "demo-elements",
      formatId: "demo-1v1",
      name: "Private",
      deck: ember,
    });
    assert.throws(
      () =>
        resolveDeckSelection(
          harness.nk,
          "user-2",
          "demo-elements",
          "demo-1v1",
          {
            deckId: "private-user1-deck",
          },
        ),
      /DECK_NOT_FOUND:private-user1-deck/,
    );

    assert.throws(
      () =>
        resolveDeckSelection(
          harness.nk,
          "user-1",
          "demo-elements",
          "demo-1v1",
          {
            presetId: "unknown-preset",
          },
        ),
      /PRESET_NOT_FOUND/,
    );

    assert.throws(
      () =>
        resolveDeckSelection(
          harness.nk,
          "user-1",
          "no-presets-pack",
          "alt-1v1",
          {},
        ),
      /PRESET_NOT_FOUND/,
    );

    // Inline illegal deck rejected
    assert.throws(
      () =>
        resolveDeckSelection(
          harness.nk,
          "user-1",
          "demo-elements",
          "demo-1v1",
          {
            deck: { sections: { main: ["EL-001"] } },
          },
        ),
      /INVALID_DECK:SECTION_SIZE_INVALID/,
    );

    // Stored illegal draft deck also rejected on resolution
    saveUserDeck(harness.nk, "user-1", {
      deckId: "illegal-draft",
      packId: "demo-elements",
      formatId: "demo-1v1",
      name: "Draft",
      deck: { sections: { main: ["EL-001", "EL-001"] } },
    });
    assert.throws(
      () =>
        resolveDeckSelection(
          harness.nk,
          "user-1",
          "demo-elements",
          "demo-1v1",
          {
            deckId: "illegal-draft",
          },
        ),
      /INVALID_DECK:SECTION_SIZE_INVALID/,
    );
  });
});

describe("deck versions and paging", () => {
  afterEach(() => clearPackCacheForTests());
  it("pages unique generated IDs and guards stale saves and deletes", () => {
    const h = createMockNakama();
    const input = {
      packId: "demo-elements",
      formatId: "demo-1v1",
      deck: getPresetDecks(h).ember,
    };
    for (let i = 0; i < 105; i++) saveUserDeck(h.nk, "u", input);
    const all = listUserDecks(h.nk, "u");
    assert.equal(new Set(all.map((d) => d.deckId)).size, 105);
    const first = listUserDecksPage(h.nk, "u");
    assert.ok(first.cursor);
    assert.equal(
      listUserDecksPage(h.nk, "u", { cursor: first.cursor }).decks.length,
      5,
    );
    const { deckId, version } = all[0]!;
    assert.ok(version);
    const updated = saveUserDeck(h.nk, "u", {
      ...input,
      deckId,
      expectedVersion: version,
      name: "New",
    });
    assert.ok(updated.version && updated.version !== version);
    assert.throws(
      () =>
        saveUserDeck(h.nk, "u", { ...input, deckId, expectedVersion: version }),
      /version check failed/,
    );
    assert.throws(
      () => deleteUserDeck(h.nk, "u", input.packId, deckId, version),
      /VERSION_CONFLICT/,
    );
    assert.ok(
      deleteUserDeck(h.nk, "u", input.packId, deckId, updated.version).deleted,
    );
    assert.equal(
      deleteUserDeck(h.nk, "u", input.packId, deckId).deleted,
      false,
    );
    assert.throws(
      () => deleteUserDeck(h.nk, "u", input.packId, ""),
      /INVALID_DECK_ID/,
    );
    assert.throws(
      () => deleteUserDeck(h.nk, "u", input.packId, deckId, ""),
      /INVALID_VERSION/,
    );
  });
  it("validates runtime payloads and skips incompatible presets", () => {
    const h = createMockNakama();
    const { ember, tide } = getPresetDecks(h);
    const input = {
      packId: "demo-elements",
      formatId: "demo-1v1",
      deck: ember,
    };
    for (const bad of [
      { packId: "" },
      { formatId: " " },
      { deck: [] },
      { name: 3 },
    ])
      assert.throws(
        () => saveUserDeck(h.nk, "u", { ...input, ...bad } as typeof input),
        /INVALID_/,
      );
    const presets = loadPack(h.nk, input.packId).manifest.presets;
    presets[0]!.formatIds = ["other"];
    presets[1]!.formatIds = [];
    assert.deepEqual(
      resolveDeckSelection(h.nk, "u", input.packId, input.formatId, {}),
      tide,
    );
  });
  it("rejects entire stale batches and invalid UTF-8", () => {
    const { nk } = createMockNakama();
    const key = { collection: "c", userId: "u", key: "a" };
    nk.storageWrite([{ ...key, value: { x: 1 } }]);
    assert.throws(
      () =>
        nk.storageWrite([
          { ...key, key: "b", value: {} },
          { ...key, value: {}, version: "*" },
        ]),
      /version check/,
    );
    assert.equal(nk.storageList("u", "c").objects?.length, 1);
    assert.throws(
      () => nk.storageDelete([key, { ...key, key: "b", version: "old" }]),
      /version check/,
    );
    assert.equal(nk.storageRead([key]).length, 1);
    assert.throws(
      () => nk.binaryToString(new Uint8Array([255]).buffer),
      /UTF-8/,
    );
    assert.throws(() => nk.binaryToString(null as never), /ArrayBuffer/);
  });

  it("advances past non-matching packId pages in listUserDecksPage instead of returning an empty cursor page", () => {
    const h = createMockNakama();
    registerSecondaryPack(h, { packId: "aaa-other", withPreset: true });
    const { ember } = getPresetDecks(h);

    for (let i = 0; i < 12; i++) {
      saveUserDeck(h.nk, "u", {
        deckId: `other-${String(i).padStart(2, "0")}`,
        packId: "aaa-other",
        formatId: "alt-1v1",
        deck: { sections: { main: ["ALT-1"] } },
      });
    }
    saveUserDeck(h.nk, "u", {
      deckId: "demo-target",
      packId: "demo-elements",
      formatId: "demo-1v1",
      deck: ember,
    });

    const page = listUserDecksPage(h.nk, "u", {
      packId: "demo-elements",
      limit: 5,
    });
    assert.equal(page.decks.length, 1);
    assert.equal(page.decks[0]?.deckId, "demo-target");
    assert.equal(page.cursor, undefined);
  });

  it("scans past >200 non-matching decks at limit=10 without returning empty cursor pages", () => {
    const h = createMockNakama();
    registerSecondaryPack(h, { packId: "aaa-bulk", withPreset: true });
    const { ember } = getPresetDecks(h);

    for (let i = 0; i < 250; i++) {
      saveUserDeck(h.nk, "u-bulk", {
        deckId: `bulk-${String(i).padStart(3, "0")}`,
        packId: "aaa-bulk",
        formatId: "alt-1v1",
        deck: { sections: { main: ["ALT-1"] } },
      });
    }
    saveUserDeck(h.nk, "u-bulk", {
      deckId: "tail-demo",
      packId: "demo-elements",
      formatId: "demo-1v1",
      deck: ember,
    });

    const page = listUserDecksPage(h.nk, "u-bulk", {
      packId: "demo-elements",
      limit: 10,
    });
    assert.equal(page.decks.length, 1);
    assert.equal(page.decks[0]?.deckId, "tail-demo");
    assert.equal(page.cursor, undefined);

    const missing = listUserDecksPage(h.nk, "u-bulk", {
      packId: "nonexistent-pack",
      limit: 10,
    });
    assert.equal(missing.decks.length, 0);
    assert.equal(missing.cursor, undefined);
  });

  it("rejects non-object inline decks in resolveDeckSelection", () => {
    const h = createMockNakama();
    for (const bad of [null, "not-a-deck", 123, []]) {
      assert.throws(
        () =>
          resolveDeckSelection(h.nk, "u1", "demo-elements", "demo-1v1", {
            deck: bad as unknown as DeckSubmission,
          }),
        /INVALID_DECK/,
      );
    }
  });

  it("ignores corrupted non-object deck rows and stops on stuck identical cursors", () => {
    const h = createMockNakama();
    const { ember } = getPresetDecks(h);
    saveUserDeck(h.nk, "u-corrupt", {
      deckId: "good-deck",
      packId: "demo-elements",
      formatId: "demo-1v1",
      deck: ember,
    });
    h.storage.set("u-corrupt::tcg_decks::bad-null", {
      collection: "tcg_decks",
      key: "bad-null",
      userId: "u-corrupt",
      value: null as unknown as Record<string, unknown>,
      version: "v-null",
      permissionRead: 1,
      permissionWrite: 0,
      createTime: 0,
      updateTime: 0,
    });
    h.storage.set("u-corrupt::tcg_decks::bad-str", {
      collection: "tcg_decks",
      key: "bad-str",
      userId: "u-corrupt",
      value: "corrupted" as unknown as Record<string, unknown>,
      version: "v-str",
      permissionRead: 1,
      permissionWrite: 0,
      createTime: 0,
      updateTime: 0,
    });

    const filtered = listUserDecksPage(h.nk, "u-corrupt", {
      packId: "demo-elements",
    });
    assert.deepEqual(
      filtered.decks.map((d) => d.deckId),
      ["good-deck"],
    );
    const unfiltered = listUserDecksPage(h.nk, "u-corrupt");
    assert.deepEqual(
      unfiltered.decks.map((d) => d.deckId),
      ["good-deck"],
    );

    let listCalls = 0;
    const origList = h.nk.storageList;
    h.nk.storageList = () => {
      listCalls++;
      return { objects: [], cursor: "stuck-cursor" };
    };
    const stuck = listUserDecksPage(h.nk, "u-corrupt", {
      packId: "demo-elements",
      cursor: "stuck-cursor",
    });
    assert.equal(stuck.decks.length, 0);
    assert.equal(stuck.cursor, undefined);
    assert.equal(listCalls, 1);
    h.nk.storageList = origList;

    // Corrupted stored deck missing `deck` object fails closed as DECK_NOT_FOUND
    h.storage.set("u-corrupt::tcg_decks::demo-elements__broken-deck", {
      collection: "tcg_decks",
      key: "demo-elements__broken-deck",
      userId: "u-corrupt",
      value: { deckId: "broken-deck", packId: "demo-elements" } as Record<
        string,
        unknown
      >,
      version: "v-broken",
      permissionRead: 1,
      permissionWrite: 0,
      createTime: 0,
      updateTime: 0,
    });
    assert.throws(
      () =>
        resolveDeckSelection(h.nk, "u-corrupt", "demo-elements", "demo-1v1", {
          deckId: "broken-deck",
        }),
      /DECK_NOT_FOUND:broken-deck/,
    );

    // Filtered listUserDecksPage gathers full page instead of stopping at first partial match
    registerSecondaryPack(h, { packId: "aaa-mix", withPreset: true });
    for (let i = 0; i < 4; i++) {
      saveUserDeck(h.nk, "u-mix", {
        deckId: `a-${i}`,
        packId: "aaa-mix",
        formatId: "alt-1v1",
        deck: { sections: { main: ["ALT-1"] } },
      });
    }
    for (let i = 0; i < 5; i++) {
      saveUserDeck(h.nk, "u-mix", {
        deckId: `d-${i}`,
        packId: "demo-elements",
        formatId: "demo-1v1",
        deck: ember,
      });
    }
    const mixPage = listUserDecksPage(h.nk, "u-mix", {
      packId: "demo-elements",
      limit: 5,
    });
    assert.equal(mixPage.decks.length, 5);
    assert.equal(mixPage.cursor, undefined);

    // Filtered listUserDecksPage executes <=1 storageList call with 190 other-pack decks
    registerSecondaryPack(h, { packId: "other-bulk", withPreset: true });
    for (let i = 0; i < 190; i++) {
      saveUserDeck(h.nk, "u-perf", {
        deckId: `ob-${i}`,
        packId: "other-bulk",
        formatId: "alt-1v1",
        deck: { sections: { main: ["ALT-1"] } },
      });
    }
    for (let i = 0; i < 10; i++) {
      saveUserDeck(h.nk, "u-perf", {
        deckId: `de-${i}`,
        packId: "demo-elements",
        formatId: "demo-1v1",
        deck: ember,
      });
    }
    let perfListCalls = 0;
    const realList = h.nk.storageList;
    h.nk.storageList = (...args) => {
      perfListCalls++;
      return realList(...args);
    };
    const perfPage = listUserDecksPage(h.nk, "u-perf", {
      packId: "demo-elements",
      limit: 50,
    });
    h.nk.storageList = realList;
    assert.equal(perfPage.decks.length, 10);
    assert.equal(perfListCalls, 1);

    // Legacy tcg_decks rows remain readable, deletable, and CAS-migratable via expectedVersion
    const legAck = h.nk.storageWrite([
      {
        collection: "tcg_decks",
        key: "demo-elements__leg-1",
        userId: "u-legacy",
        value: {
          deckId: "leg-1",
          packId: "demo-elements",
          formatId: "demo-1v1",
          name: "Legacy",
          deck: ember,
          legal: true,
          validationErrors: [],
          updatedAtMs: 500,
        },
        permissionRead: 1,
        permissionWrite: 0,
      },
    ])[0]!;
    assert.deepEqual(
      resolveDeckSelection(h.nk, "u-legacy", "demo-elements", "demo-1v1", {
        deckId: "leg-1",
      }),
      ember,
    );
    const legList = listUserDecksPage(h.nk, "u-legacy", {
      packId: "demo-elements",
    });
    assert.deepEqual(
      legList.decks.map((d) => d.deckId),
      ["leg-1"],
    );
    assert.throws(
      () =>
        saveUserDeck(h.nk, "u-legacy", {
          deckId: "leg-1",
          packId: "demo-elements",
          formatId: "demo-1v1",
          deck: ember,
          expectedVersion: "wrong-ver",
        }),
      /version check failed/,
    );
    const migrated = saveUserDeck(h.nk, "u-legacy", {
      deckId: "leg-1",
      packId: "demo-elements",
      formatId: "demo-1v1",
      name: "Migrated",
      deck: ember,
      expectedVersion: legAck.version,
    });
    assert.equal(migrated.name, "Migrated");
    assert.equal(
      h.storage.has("u-legacy::tcg_decks::demo-elements__leg-1"),
      false,
    );
    assert.equal(
      deleteUserDeck(
        h.nk,
        "u-legacy",
        "demo-elements",
        "leg-1",
        migrated.version,
      ).deleted,
      true,
    );
  });

  it("enforces MAX_USER_DECKS_PER_PACK on new inserts and rejects invalid deckIds in resolveDeckSelection", () => {
    const h = createMockNakama();
    const { ember } = getPresetDecks(h);

    for (const badId of ["", "a".repeat(81), 123 as unknown as string]) {
      assert.throws(
        () =>
          resolveDeckSelection(h.nk, "u-cap", "demo-elements", "demo-1v1", {
            deckId: badId,
          }),
        /INVALID_DECK_ID/,
      );
    }

    // Seed MAX_USER_DECKS_PER_PACK stored decks for u-cap/demo-elements
    for (let i = 0; i < MAX_USER_DECKS_PER_PACK; i++) {
      const deckId = `d-${String(i).padStart(4, "0")}`;
      h.storage.set(`u-cap::tcg_decks__demo-elements::${deckId}`, {
        collection: "tcg_decks__demo-elements",
        key: deckId,
        userId: "u-cap",
        value: {
          deckId,
          packId: "demo-elements",
          formatId: "demo-1v1",
          name: deckId,
          deck: ember,
          legal: true,
          validationErrors: [],
          updatedAtMs: 1000 + i,
        },
        version: `v-${i}`,
        permissionRead: 1,
        permissionWrite: 0,
        createTime: 0,
        updateTime: 0,
      });
    }

    // Inserting a 501st deck fails with DECK_LIMIT_REACHED
    assert.throws(
      () =>
        saveUserDeck(h.nk, "u-cap", {
          deckId: "overflow-deck",
          packId: "demo-elements",
          formatId: "demo-1v1",
          deck: ember,
        }),
      /DECK_LIMIT_REACHED/,
    );

    // Updating an existing deck at the cap succeeds
    const updated = saveUserDeck(h.nk, "u-cap", {
      deckId: "d-0000",
      packId: "demo-elements",
      formatId: "demo-1v1",
      name: "Updated At Cap",
      deck: ember,
    });
    assert.equal(updated.name, "Updated At Cap");

    // Malformed string cursors and cross-user deckId + expectedVersion stay safe & isolated
    for (const badCursor of ["p:NaN:x", "p:-1:x", "p:999:x", "legacy:"]) {
      assert.doesNotThrow(() =>
        listUserDecksPage(h.nk, "u-cap", { cursor: badCursor, limit: 10 }),
      );
      assert.doesNotThrow(() =>
        listUserDecksPage(h.nk, "u-cap", {
          packId: "demo-elements",
          cursor: badCursor,
          limit: 10,
        }),
      );
    }
    assert.equal(
      listUserDecksPage(h.nk, "u-cap", { cursor: "p:999:x", limit: 10 }).decks
        .length,
      0,
    );

    const userADeck = saveUserDeck(h.nk, "u-iso-a", {
      deckId: "shared-deck-id",
      packId: "demo-elements",
      formatId: "demo-1v1",
      name: "Owner A",
      deck: ember,
    });
    // Cross-user save with user A's expectedVersion fails CAS; saving without version stays isolated in user B's namespace
    assert.throws(
      () =>
        saveUserDeck(h.nk, "u-iso-b", {
          deckId: "shared-deck-id",
          packId: "demo-elements",
          formatId: "demo-1v1",
          name: "Hijack B",
          expectedVersion: userADeck.version!,
          deck: ember,
        }),
      /version check failed/,
    );
    const userBDeck = saveUserDeck(h.nk, "u-iso-b", {
      deckId: "shared-deck-id",
      packId: "demo-elements",
      formatId: "demo-1v1",
      name: "Owner B",
      deck: ember,
    });
    assert.equal(userBDeck.name, "Owner B");
    assert.equal(
      listUserDecksPage(h.nk, "u-iso-a", { packId: "demo-elements" }).decks[0]
        ?.name,
      "Owner A",
    );
  });

  it("deleteUserDeck prunes empty tcg_deck_packs entries cleanly via CAS", () => {
    const h = createMockNakama();
    const { ember } = getPresetDecks(h);

    saveUserDeck(h.nk, "u-prune", {
      deckId: "d1",
      packId: "demo-elements",
      formatId: "demo-1v1",
      name: "D1",
      deck: ember,
    });
    saveUserDeck(h.nk, "u-prune", {
      deckId: "d2",
      packId: "demo-elements",
      formatId: "demo-1v1",
      name: "D2",
      deck: ember,
    });

    assert.equal(
      h.nk.storageRead([
        { collection: "tcg_deck_packs", key: "packs", userId: "u-prune" },
      ]).length,
      1,
    );

    assert.deepEqual(deleteUserDeck(h.nk, "u-prune", "demo-elements", "d1"), {
      deleted: true,
    });
    // Still has d2, so tcg_deck_packs keeps demo-elements
    assert.deepEqual(
      (
        h.nk.storageRead([
          { collection: "tcg_deck_packs", key: "packs", userId: "u-prune" },
        ])[0]?.value as { packIds?: string[] }
      )?.packIds,
      ["demo-elements"],
    );

    assert.deepEqual(deleteUserDeck(h.nk, "u-prune", "demo-elements", "d2"), {
      deleted: true,
    });
    // Now empty -> tcg_deck_packs row deleted completely
    assert.equal(
      h.nk.storageRead([
        { collection: "tcg_deck_packs", key: "packs", userId: "u-prune" },
      ]).length,
      0,
    );
  });

  it("enforces Wave 15 whitespace name normalization, explicit-ID version:* create guard, and sorted packIds", () => {
    const h = createMockNakama();
    const { ember } = getPresetDecks(h);

    // Whitespace-only name normalizes cleanly to Untitled Deck
    const wsSaved = saveUserDeck(h.nk, "u-w15", {
      packId: "demo-elements",
      formatId: "demo-1v1",
      deckId: "d-ws-trim",
      name: "    ",
      deck: ember,
    });
    assert.equal(wsSaved.name, "Untitled Deck");

    // Existing explicit-ID overwrite without expectedVersion keeps working cleanly
    const overwritten = saveUserDeck(h.nk, "u-w15", {
      packId: "demo-elements",
      formatId: "demo-1v1",
      deckId: "d-ws-trim",
      name: "  Trimmed Title  ",
      deck: ember,
    });
    assert.equal(overwritten.name, "Trimmed Title");

    // Concurrent explicit-ID NEW create passes version: "*" (if-none-match)
    let observedCreateVersion: string | undefined;
    const origWrite = h.nk.storageWrite;
    h.nk.storageWrite = (reqs) => {
      if (reqs[0]?.collection === "tcg_decks__demo-elements") {
        observedCreateVersion = reqs[0].version;
      }
      return origWrite(reqs);
    };
    saveUserDeck(h.nk, "u-w15", {
      packId: "demo-elements",
      formatId: "demo-1v1",
      deckId: "d-explicit-new",
      name: "New Explicit",
      deck: ember,
    });
    h.nk.storageWrite = origWrite;
    assert.equal(observedCreateVersion, "*");

    // ensureUserDeckPack sorts & deduplicates legacy duplicate packIds
    h.nk.storageWrite([
      {
        collection: "tcg_deck_packs",
        key: "packs",
        userId: "u-w15-dup",
        value: { packIds: ["z-pack", "demo-elements", "z-pack", "a-pack"] },
      },
    ]);
    saveUserDeck(h.nk, "u-w15-dup", {
      packId: "demo-elements",
      formatId: "demo-1v1",
      deckId: "d-dup-clean",
      name: "Dedup",
      deck: ember,
    });
    const packIdxRow = h.nk.storageRead([
      { collection: "tcg_deck_packs", key: "packs", userId: "u-w15-dup" },
    ])[0]?.value as { packIds?: string[] } | undefined;
    assert.deepEqual(packIdxRow?.packIds, [
      "a-pack",
      "demo-elements",
      "z-pack",
    ]);
  });
});
