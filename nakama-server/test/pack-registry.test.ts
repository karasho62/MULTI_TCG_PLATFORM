import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as acorn from "acorn";
import {
  PLATFORM_PROTOCOL_VERSION,
  type BoardTopologySpec,
  type CardCatalog,
  type PackManifest,
} from "@tcg/platform-kernel";
import { SDK_API_VERSION } from "@tcg/sdk";
import { parseAndValidateEs5 } from "@tcg/sdk/es5-ast-guard";
import {
  MAX_CACHED_PACKS,
  MAX_CLIENT_PACK_BYTES,
  clearPackCacheForTests,
  getClientPackRpcResponse,
  getFormatOrThrow,
  getPackCacheStats,
  listInstalledPacksReport,
  listInstalledPacksSummary,
  loadPack,
  readPackIndex,
  invalidatePackCache,
} from "../src/pack-registry.js";
import { createMockNakama, createMockLogger } from "./mock-nakama.js";

function makeVirtualPackFixture(overrides: {
  packId: string;
  description?: { en: string };
  formatOverrides?: PackManifest["formats"][number]["overrides"];
  rulesSource?: string;
}): {
  manifest: PackManifest;
  board: BoardTopologySpec;
  catalog: CardCatalog;
  rulesSource: string;
} {
  const catalog: CardCatalog = {
    packId: overrides.packId,
    packVersion: "1.2.3",
    cards: {
      "VP-001": {
        cardId: "VP-001",
        setId: "S1",
        name: { en: "Prism Striker" },
        cardType: "unit",
        colors: ["blue"],
        cost: 2,
        stats: { attack: 3, health: 4 },
        traits: ["construct"],
        keywords: [],
      },
    },
  };

  const format: PackManifest["formats"][number] = {
    formatId: "rebalanced-1v1",
    name: { en: "Rebalanced 1v1" },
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
    ...(overrides.formatOverrides
      ? { overrides: overrides.formatOverrides }
      : {}),
  };

  const manifest: PackManifest = {
    schema: "tcg-pack-manifest-1",
    packId: overrides.packId,
    packVersion: "1.2.3",
    engineCompat: {
      protocolVersion: "tcg-platform-v1",
      minSdkVersion: "1.0.0",
    },
    name: { en: "Virtual Test Pack" },
    ...(overrides.description ? { description: overrides.description } : {}),
    locales: ["en"],
    defaultLocale: "en",
    cardFiles: ["cards.json"],
    boardFile: "board.json",
    rulesEntry: "src/index.ts",
    assetNamespace: overrides.packId,
    formats: [format],
    presets: [
      {
        id: "vp-default",
        name: { en: "Default" },
        colors: ["blue"],
        formatIds: ["rebalanced-1v1"],
        deck: { sections: { main: ["VP-001"] } },
      },
    ],
  };

  const board: BoardTopologySpec = {
    layoutMode: "1v1",
    cardZones: [],
  };

  const rulesSource =
    overrides.rulesSource ??
    `
    exports.default = {
      packId: ${JSON.stringify(overrides.packId)},
      packVersion: "1.2.3",
      boardTopology: { layoutMode: "1v1", cardZones: [] },
      validateDeck: function(deck, format, cat) {
        return sdk.kernel.validateDeckAgainstFormat(deck, format, cat);
      },
      createInitialState: function() {
        return sdk.kernel.ok({
          sdkApiVersion: sdk.sdkApiVersion,
          hasSha256: typeof sdk.kernel.sha256 === "function"
        });
      },
      dispatch: function(state) {
        return sdk.kernel.ok({ state: state, events: [], gameOver: null });
      },
      projectForSeat: function() { return {}; },
      queryLegalActions: function() { return null; },
      extractClockFacts: function() {
        return {
          terminal: false,
          turnNumber: 1,
          turnOwnerSeats: [0],
          decisionSeats: [],
          turnClockRunning: true,
          decisionClockRunning: false
        };
      }
    };
    `;

  return { manifest, board, catalog, rulesSource };
}

describe("pack-registry", () => {
  afterEach(() => {
    clearPackCacheForTests();
  });

  it("readPackIndex returns installed pack entries and handles missing packs array", () => {
    const harness = createMockNakama();
    const entries = readPackIndex(harness.nk);
    assert.equal(entries.length, 1);
    assert.equal(entries[0]?.packId, "demo-elements");
    assert.equal(entries[0]?.manifestPath, "packs/demo-elements/manifest.json");
    assert.equal(entries[0]?.rulesPath, "packs/demo-elements/rules.es5.js");

    harness.setFile(
      "packs/index.json",
      JSON.stringify({ schema: "tcg-packs-index-1" }),
    );
    assert.deepEqual(readPackIndex(harness.nk), []);
  });

  it("loadPack evaluates real built ES5 demo-elements pack, caches hits, and reloads after clearPackCacheForTests", () => {
    const harness = createMockNakama();

    const first = loadPack(harness.nk, "demo-elements");
    assert.equal(first.manifest.packId, "demo-elements");
    assert.equal(first.module.packId, "demo-elements");
    assert.equal(typeof first.module.createInitialState, "function");
    assert.equal(typeof first.module.validateDeck, "function");
    assert.ok(Object.keys(first.catalog.cards).length >= 16);
    assert.equal(
      JSON.parse(first.clientPackJson).manifest.packId,
      "demo-elements",
    );

    const readsAfterFirstLoad = harness.fileReadCalls.length;
    assert.ok(readsAfterFirstLoad >= 6);

    const second = loadPack(harness.nk, "demo-elements");
    assert.strictEqual(second, first);
    assert.equal(harness.fileReadCalls.length, readsAfterFirstLoad);

    clearPackCacheForTests();
    const third = loadPack(harness.nk, "demo-elements");
    assert.notStrictEqual(third, first);
    assert.ok(harness.fileReadCalls.length > readsAfterFirstLoad);
  });

  it("loadPack throws PACK_NOT_FOUND for unknown packId", () => {
    const harness = createMockNakama();
    assert.throws(
      () => loadPack(harness.nk, "nonexistent-pack"),
      /PACK_NOT_FOUND:nonexistent-pack/,
    );
  });

  it("loadPack throws INVALID_PACK_MODULE when rules bundle lacks createInitialState", () => {
    const harness = createMockNakama({ includeDemoElements: false });
    const broken = makeVirtualPackFixture({
      packId: "broken-pack",
      rulesSource: "exports.default = { packId: 'broken-pack' };",
    });
    harness.registerVirtualPack(broken);

    assert.throws(
      () => loadPack(harness.nk, "broken-pack"),
      /INVALID_PACK_MODULE:broken-pack/,
    );
  });

  it("loadPack injects runtime sdk into evaluated ES5 module", () => {
    const harness = createMockNakama({ includeDemoElements: false });
    const fixture = makeVirtualPackFixture({ packId: "sdk-check-pack" });
    harness.registerVirtualPack(fixture);

    const loaded = loadPack(harness.nk, "sdk-check-pack");
    const { format, effectiveCatalog } = getFormatOrThrow(
      loaded,
      "rebalanced-1v1",
    );
    const created = loaded.module.createInitialState(
      {
        matchId: "m-sdk",
        packId: "sdk-check-pack",
        packVersion: "1.2.3",
        formatId: "rebalanced-1v1",
        randomSeed: "seed",
        seats: [],
      },
      format,
      effectiveCatalog,
    );
    assert.equal(created.ok, true);
    if (created.ok) {
      assert.deepEqual(created.value, {
        sdkApiVersion: "1.0.0",
        hasSha256: true,
      });
    }
  });

  it("getFormatOrThrow throws FORMAT_NOT_FOUND for unknown format and applies format.overrides without mutating base catalog", () => {
    const harness = createMockNakama({ includeDemoElements: false });
    const fixture = makeVirtualPackFixture({
      packId: "override-pack",
      formatOverrides: {
        "VP-001": {
          cost: 5,
          stats: { attack: 7 },
        },
      },
    });
    harness.registerVirtualPack(fixture);

    const loaded = loadPack(harness.nk, "override-pack");
    assert.throws(
      () => getFormatOrThrow(loaded, "missing-format"),
      /FORMAT_NOT_FOUND:override-pack:missing-format/,
    );

    const { format, effectiveCatalog } = getFormatOrThrow(
      loaded,
      "rebalanced-1v1",
    );
    assert.equal(format.formatId, "rebalanced-1v1");
    assert.equal(effectiveCatalog.cards["VP-001"]?.cost, 5);
    assert.equal(effectiveCatalog.cards["VP-001"]?.stats.attack, 7);
    assert.equal(effectiveCatalog.cards["VP-001"]?.stats.health, 4);

    // Original pack catalog remains untouched
    assert.equal(loaded.catalog.cards["VP-001"]?.cost, 2);
    assert.equal(loaded.catalog.cards["VP-001"]?.stats.attack, 3);
  });

  it("listInstalledPacksSummary normalizes format defaults and optional description", () => {
    const harness = createMockNakama();
    const minimal = makeVirtualPackFixture({ packId: "no-desc-pack" });
    harness.registerVirtualPack(minimal);

    const summaries = listInstalledPacksSummary(harness.nk);
    assert.equal(summaries.length, 2);

    const demo = summaries.find((s) => s.packId === "demo-elements");
    assert.ok(demo);
    assert.equal(demo.defaultLocale, "en");
    assert.deepEqual(demo.locales, ["en", "ja", "zh"]);
    assert.equal(demo.presets.length, 2);

    const f1v1 = demo.formats.find((f) => f.formatId === "demo-1v1");
    assert.ok(f1v1);
    assert.equal(f1v1.seatCount, 2);
    assert.equal(f1v1.minSeats, 2);
    assert.equal(f1v1.parallelBoards, 1);
    assert.deepEqual(f1v1.teams, []);

    const fFfa = demo.formats.find((f) => f.formatId === "demo-ffa");
    assert.ok(fFfa);
    assert.equal(fFfa.seatCount, 4);
    assert.equal(fFfa.minSeats, 3);

    const f2v2 = demo.formats.find((f) => f.formatId === "demo-2v2");
    assert.ok(f2v2);
    assert.equal(f2v2.teams.length, 2);

    const f3on3 = demo.formats.find((f) => f.formatId === "demo-3on3");
    assert.ok(f3on3);
    assert.equal(f3on3.parallelBoards, 3);

    const noDesc = summaries.find((s) => s.packId === "no-desc-pack");
    assert.ok(noDesc);
    assert.equal(noDesc.description, null);
  });
});

describe("pack boundaries", () => {
  afterEach(() => clearPackCacheForTests());
  it("isolates prototype keys and checks both cold and warm versions", () => {
    const h = createMockNakama();
    for (const id of [
      "toString",
      "constructor",
      "__proto__",
      "../x",
      "A",
      "x".repeat(65),
    ])
      assert.throws(() => loadPack(h.nk, id), /PACK_NOT_FOUND/);
    const id = "constructor";
    h.registerVirtualPack(makeVirtualPackFixture({ packId: id }));
    assert.throws(
      () => loadPack(h.nk, id, "old"),
      /PACK_VERSION_MISMATCH:constructor:old:1.2.3/,
    );
    const pack = loadPack(h.nk, id, "1.2.3");
    const reads = h.fileReadCalls.length;
    assert.throws(() => loadPack(h.nk, id, "old"), /PACK_VERSION_MISMATCH/);
    assert.equal(loadPack(h.nk, id), pack);
    assert.equal(h.fileReadCalls.length, reads);
    invalidatePackCache(id);
    assert.notEqual(loadPack(h.nk, id), pack);
  });
  it("rejects incomplete modules even with createInitialState", () => {
    const h = createMockNakama();
    const fixture = makeVirtualPackFixture({ packId: "partial" });
    h.registerVirtualPack({
      ...fixture,
      rulesSource: fixture.rulesSource.replace("extractClockFacts", "missing"),
    });
    assert.throws(() => loadPack(h.nk, "partial"), /INVALID_PACK_MODULE/);
  });
  it("rejects unsafe paths, incompatible engines and mismatched manifests while listing healthy peers", () => {
    const h = createMockNakama();
    const logger = createMockLogger();
    const fixture = makeVirtualPackFixture({ packId: "bad" });
    const entry = h.registerVirtualPack(fixture);
    const good = readPackIndex(h.nk)[0]!;
    for (const path of [
      "packs/bad/../other",
      "packs/bad/\\bad",
      "packs/bad/\0",
      "packs/other/a",
    ]) {
      for (const field of ["manifestPath", "rulesPath"]) {
        h.setFile(
          "packs/index.json",
          JSON.stringify({ packs: [{ ...entry, [field]: path }, good] }),
        );
        assert.throws(() => loadPack(h.nk, "bad"), /INVALID_PACK_PATH/);
        assert.deepEqual(
          listInstalledPacksSummary(h.nk, logger).map((p) => p.packId),
          ["demo-elements"],
        );
        assert.ok(!h.fileReadCalls.includes(path));
      }
    }
    h.registerVirtualPack(fixture);
    for (const override of [
      { packId: "other" },
      { packVersion: "wrong" },
      { engineCompat: { protocolVersion: "wrong", minSdkVersion: "1.0.0" } },
    ]) {
      h.setFile(
        entry.manifestPath,
        JSON.stringify({ ...fixture.manifest, ...override }),
      );
      assert.throws(
        () => loadPack(h.nk, "bad"),
        "engineCompat" in override
          ? /INCOMPATIBLE_PACK/
          : /INVALID_PACK_MANIFEST/,
      );
      assert.equal(listInstalledPacksSummary(h.nk, logger).length, 1);
    }
    h.setFile(entry.manifestPath, "{");
    assert.equal(listInstalledPacksSummary(h.nk, logger).length, 1);
    assert.equal(logger.entries.filter((e) => e.level === "warn").length, 12);
  });

  it("freezes runtimeSdk, rejects malformed manifest arrays / mismatched module packId, and deduplicates index entries", () => {
    const h = createMockNakama();
    const logger = createMockLogger();

    // Freeze test: mutating sdk inside pack does not pollute runtimeSdk
    const mutating = makeVirtualPackFixture({
      packId: "mutator",
      rulesSource: `
        try { sdk.sdkApiVersion = "9.9.9"; } catch (_) {}
        exports.default = {
          packId: "mutator",
          packVersion: "1.2.3",
          validateDeck: function() { return sdk.kernel.ok(true); },
          createInitialState: function() { return sdk.kernel.ok({ ver: sdk.sdkApiVersion }); },
          dispatch: function(s) { return sdk.kernel.ok({ state: s, events: [], gameOver: null }); },
          projectForSeat: function() { return {}; },
          queryLegalActions: function() { return null; },
          extractClockFacts: function() { return { terminal: false, turnNumber: 1, turnOwnerSeats: [0], decisionSeats: [], turnClockRunning: true, decisionClockRunning: false }; }
        };
      `,
    });
    h.registerVirtualPack(mutating);
    const loaded = loadPack(h.nk, "mutator");
    assert.deepEqual(JSON.parse(loaded.clientPackRpcResponse), {
      ok: true,
      value: JSON.parse(loaded.clientPackJson),
    });
    const initRes = loaded.module.createInitialState(
      {
        matchId: "m1",
        packId: "mutator",
        packVersion: "1.2.3",
        formatId: "rebalanced-1v1",
        randomSeed: "s",
        seats: [],
      },
      loaded.manifest.formats[0]!,
      loaded.catalog,
    );
    assert.equal(initRes.ok, true);
    if (initRes.ok) {
      assert.deepEqual(initRes.value, { ver: "1.0.0" });
    }

    // Mismatched module.packId rejected
    const mismatchMod = makeVirtualPackFixture({
      packId: "mismatch-mod",
      rulesSource: mutating.rulesSource.replace(
        'packId: "mutator"',
        'packId: "wrong-id"',
      ),
    });
    h.registerVirtualPack(mismatchMod);
    assert.throws(
      () => loadPack(h.nk, "mismatch-mod"),
      /INVALID_PACK_MODULE:mismatch-mod/,
    );

    // Non-array formats rejected
    const badManifest = makeVirtualPackFixture({ packId: "bad-arrays" });
    const badEntry = h.registerVirtualPack(badManifest);
    h.setFile(
      badEntry.manifestPath,
      JSON.stringify({ ...badManifest.manifest, formats: null }),
    );
    assert.throws(
      () => loadPack(h.nk, "bad-arrays"),
      /INVALID_PACK_MANIFEST:bad-arrays/,
    );

    // Duplicate index entries deduplicated in listInstalledPacksSummary
    const demo = readPackIndex(h.nk)[0]!;
    h.setFile("packs/index.json", JSON.stringify({ packs: [demo, demo] }));
    const summaries = listInstalledPacksSummary(h.nk, logger);
    assert.equal(summaries.length, 1);
    assert.ok(
      logger.entries.some(
        (e) => e.level === "warn" && e.format.includes("duplicate pack"),
      ),
    );
  });

  it("keeps scripts/stage-packs.mjs protocol and SDK versions synced with kernel and sdk", () => {
    const rootDir = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      "../..",
    );
    const stageScript = fs.readFileSync(
      path.join(rootDir, "scripts", "stage-packs.mjs"),
      "utf8",
    );
    const protoMatch = /const\s+PLATFORM_PROTOCOL_VERSION\s*=\s*"([^"]+)"/.exec(
      stageScript,
    );
    const sdkMatch = /const\s+SDK_API_VERSION\s*=\s*"([^"]+)"/.exec(
      stageScript,
    );
    assert.ok(
      protoMatch,
      "stage-packs.mjs must define PLATFORM_PROTOCOL_VERSION",
    );
    assert.ok(sdkMatch, "stage-packs.mjs must define SDK_API_VERSION");
    assert.equal(protoMatch[1], PLATFORM_PROTOCOL_VERSION);
    assert.equal(sdkMatch[1], SDK_API_VERSION);
  });

  it("handles null index payloads, validates board/catalog/client JSON shapes, and supports single-pack cache invalidation", () => {
    const h = createMockNakama();
    const logger = createMockLogger();

    // 1. Null/array index payloads do not throw; null entry inside packs is skipped
    h.setFile("packs/index.json", "null");
    assert.deepEqual(readPackIndex(h.nk), []);
    h.setFile("packs/index.json", "[]");
    assert.deepEqual(readPackIndex(h.nk), []);

    h.setFile(
      "packs/index.json",
      JSON.stringify({
        packs: [
          null,
          {
            packId: "demo-elements",
            packVersion: "1.0.0",
            manifestPath: "packs/demo-elements/manifest.json",
            rulesPath: "packs/demo-elements/rules.es5.js",
          },
        ],
      }),
    );
    const summaries = listInstalledPacksSummary(h.nk, logger);
    assert.equal(summaries.length, 1);
    assert.equal(summaries[0]?.packId, "demo-elements");

    // 2. loadPack validates board, catalog, and client-pack JSON shapes + catalog.packId
    const badBoard = makeVirtualPackFixture({ packId: "bad-board" });
    h.registerVirtualPack(badBoard);
    h.setFile("packs/bad-board/board.json", "[]");
    assert.throws(
      () => loadPack(h.nk, "bad-board"),
      /INVALID_PACK_BOARD:bad-board/,
    );

    const badCat = makeVirtualPackFixture({ packId: "bad-cat" });
    h.registerVirtualPack(badCat);
    h.setFile(
      "packs/bad-cat/catalog.json",
      JSON.stringify({ ...badCat.catalog, packId: "other-pack" }),
    );
    assert.throws(
      () => loadPack(h.nk, "bad-cat"),
      /INVALID_PACK_CATALOG:bad-cat/,
    );

    const badClient = makeVirtualPackFixture({ packId: "bad-client" });
    h.registerVirtualPack(badClient);
    h.setFile("packs/bad-client/client-pack.json", "null");
    assert.throws(
      () => loadPack(h.nk, "bad-client"),
      /INVALID_PACK_CLIENT:bad-client/,
    );

    // 3. Single-pack invalidatePackCache evicts only the targeted pack
    h.registerVirtualPack(makeVirtualPackFixture({ packId: "peer-a" }));
    h.registerVirtualPack(makeVirtualPackFixture({ packId: "peer-b" }));
    const a1 = loadPack(h.nk, "peer-a");
    const b1 = loadPack(h.nk, "peer-b");
    invalidatePackCache("peer-a");
    h.setFile("packs/peer-a/rules.es5.js", "this is invalid js {{{");
    assert.throws(() => loadPack(h.nk, "peer-a"));
    assert.equal(loadPack(h.nk, "peer-b"), b1);
    assert.notEqual(a1, b1);

    // 4. Lazy clientPackRpcResponse preserves exact JSON envelope on first RPC read
    const rpcJson = getClientPackRpcResponse(b1);
    assert.deepEqual(JSON.parse(rpcJson), {
      ok: true,
      value: JSON.parse(b1.clientPackJson),
    });
    assert.equal(b1.clientPackRpcResponse, rpcJson);
  });

  it("caches healthy pack summaries per nk instance, evicts LRU packs past MAX_CACHED_PACKS, and classifies corrupt pack JSON/modules", () => {
    const h1 = createMockNakama();
    const h2 = createMockNakama();
    const logger = createMockLogger();

    // 1. Summary caching (skippedCount === 0) isolated per nk + invalidatePackCache
    let reads1 = 0;
    const origRead1 = h1.nk.fileRead;
    h1.nk.fileRead = (p) => {
      reads1++;
      return origRead1(p);
    };
    const r1 = listInstalledPacksReport(h1.nk, logger);
    assert.equal(r1.skippedCount, 0);
    assert.ok(reads1 > 0);
    const readsAfterFirst = reads1;
    const r1Cached = listInstalledPacksReport(h1.nk, logger);
    // Only packs/index.json freshness check is read on summary cache hit (no manifest/board/catalog re-reads)
    assert.equal(reads1, readsAfterFirst + 1);
    assert.deepEqual(r1Cached, r1);

    // Different nk instance does not reuse h1's summary cache
    const r2 = listInstalledPacksSummary(h2.nk, logger);
    assert.equal(r2.length, r1.packs.length);
    invalidatePackCache();
    listInstalledPacksReport(h1.nk, logger);
    assert.ok(reads1 > readsAfterFirst + 2);

    // 2. MAX_CACHED_PACKS LRU eviction + active match rules function stays live
    clearPackCacheForTests();
    const hLru = createMockNakama({ includeDemoElements: false });
    const packIds: string[] = [];
    for (let i = 0; i < MAX_CACHED_PACKS + 2; i++) {
      const pid = `lru-pack-${i}`;
      packIds.push(pid);
      const fx = makeVirtualPackFixture({ packId: pid });
      hLru.registerVirtualPack(fx);
    }

    const loadedZero = loadPack(hLru.nk, packIds[0]!);
    for (let i = 1; i < packIds.length; i++) {
      loadPack(hLru.nk, packIds[i]!);
    }
    const stats = getPackCacheStats();
    assert.equal(stats.max, MAX_CACHED_PACKS);
    assert.equal(stats.count, MAX_CACHED_PACKS);
    assert.equal(stats.evictions, 2);

    // Touch pack-2 so it moves to MRU, then reload evicted pack-0 (evicts pack-3)
    const cachedTwo = loadPack(hLru.nk, packIds[2]!);
    loadPack(hLru.nk, packIds[0]!);
    assert.equal(loadPack(hLru.nk, packIds[2]!), cachedTwo);
    assert.equal(getPackCacheStats().evictions, 3);
    // Rules module captured prior to eviction still executes cleanly
    assert.equal(typeof loadedZero.module.createInitialState, "function");

    // 3. Corrupt JSON / rules classification
    hLru.setFile("packs/index.json", "{not-json");
    assert.throws(
      () => readPackIndex(hLru.nk),
      (e: Error) => e.message.startsWith("INVALID_PACK_INDEX"),
    );

    const hErr = createMockNakama({ includeDemoElements: false });
    const fxValid = makeVirtualPackFixture({ packId: "bad-sub" });
    hErr.registerVirtualPack(fxValid);

    hErr.setFile("packs/bad-sub/manifest.json", "{bad");
    assert.throws(
      () => loadPack(hErr.nk, "bad-sub"),
      (e: Error) => e.message.startsWith("INVALID_PACK_MANIFEST"),
    );

    hErr.setFile(
      "packs/bad-sub/manifest.json",
      JSON.stringify(fxValid.manifest),
    );
    hErr.setFile("packs/bad-sub/board.json", "{bad");
    assert.throws(
      () => loadPack(hErr.nk, "bad-sub"),
      (e: Error) => e.message.startsWith("INVALID_PACK_BOARD"),
    );

    hErr.setFile("packs/bad-sub/board.json", JSON.stringify(fxValid.board));
    hErr.setFile("packs/bad-sub/catalog.json", "{bad");
    assert.throws(
      () => loadPack(hErr.nk, "bad-sub"),
      (e: Error) => e.message.startsWith("INVALID_PACK_CATALOG"),
    );

    hErr.setFile("packs/bad-sub/catalog.json", JSON.stringify(fxValid.catalog));
    hErr.setFile("packs/bad-sub/rules.es5.js", "syntax error {{{");
    assert.throws(
      () => loadPack(hErr.nk, "bad-sub"),
      (e: Error) => e.message.startsWith("INVALID_PACK_MODULE"),
    );

    // 4. Eager format validation + per-manifest cache when skippedCount > 0 + version-aware reload + MAX_CLIENT_PACK_BYTES
    clearPackCacheForTests();
    const hMulti = createMockNakama({ includeDemoElements: false });
    const loggerMulti = createMockLogger();
    const pGood = makeVirtualPackFixture({ packId: "good-m" });
    const pBadFmt = makeVirtualPackFixture({ packId: "bad-fmt" });
    (pBadFmt.manifest.formats[0] as { seatCount: number }).seatCount = 0;
    hMulti.registerVirtualPack(pGood);
    hMulti.registerVirtualPack(pBadFmt);

    const rep1 = listInstalledPacksReport(hMulti.nk, loggerMulti);
    assert.equal(rep1.skippedCount, 1);
    assert.deepEqual(
      rep1.packs.map((p) => p.packId),
      ["good-m"],
    );
    const readsAfter1 = hMulti.fileReadCalls.length;
    const rep2 = listInstalledPacksReport(hMulti.nk, loggerMulti);
    assert.equal(rep2.skippedCount, 1);
    // Reads index.json + broken bad-fmt manifest only; healthy good-m stays cached in summaryCache
    assert.equal(hMulti.fileReadCalls.length - readsAfter1, 2);

    // Upgrade good-m from 1.2.3 -> 1.2.4 on disk; listInstalledPacksReport invalidates stale packCache
    const loadedV1 = loadPack(hMulti.nk, "good-m", "1.2.3");
    assert.equal(loadedV1.manifest.packVersion, "1.2.3");
    pGood.manifest.packVersion = "1.2.4";
    hMulti.registerVirtualPack(pGood);
    listInstalledPacksReport(hMulti.nk, loggerMulti);
    const loadedV2 = loadPack(hMulti.nk, "good-m", "1.2.4");
    assert.equal(loadedV2.manifest.packVersion, "1.2.4");

    // Reject oversized client-pack.json
    const hHuge = createMockNakama({ includeDemoElements: false });
    hHuge.registerVirtualPack(makeVirtualPackFixture({ packId: "huge-c" }));
    hHuge.setFile(
      "packs/huge-c/client-pack.json",
      `{"pad":"${"x".repeat(MAX_CLIENT_PACK_BYTES)}"}`,
    );
    assert.throws(
      () => loadPack(hHuge.nk, "huge-c"),
      (e: Error) => e.message.startsWith("INVALID_PACK_CLIENT"),
    );
  });

  it("hot-reloads same-version packs on contentSha256 change, tracks cache hits/misses, and validates ES5 bundle stdlib guard", () => {
    clearPackCacheForTests();
    const h = createMockNakama({ includeDemoElements: false });
    const logger = createMockLogger();

    const makeRules = (tag: string) =>
      `module.exports = {
        packId: "pack-hot",
        validateDeck: function() { return { ok: true, errors: [], warnings: [] }; },
        createInitialState: function() { return { hotTag: "${tag}" }; },
        dispatch: function(state) { return { nextState: state, events: [] }; },
        projectForSeat: function(state) { return { view: state }; },
        queryLegalActions: function() { return { prompt: null, actions: [] }; },
        extractClockFacts: function() { return { activeSeat: 0, clockRunning: false, turnNumber: 1, terminal: false }; }
      };`;

    const fxHot = makeVirtualPackFixture({
      packId: "pack-hot",
      rulesSource: makeRules("aaa"),
    });
    fxHot.manifest.packVersion = "1.0.0";
    fxHot.catalog.packVersion = "1.0.0";
    h.registerVirtualPack(fxHot);
    h.setFile(
      "packs/index.json",
      JSON.stringify({
        packs: [
          {
            packId: "pack-hot",
            packVersion: "1.0.0",
            manifestPath: "packs/pack-hot/manifest.json",
            rulesPath: "packs/pack-hot/rules.es5.js",
            contentSha256: "aaa",
          },
        ],
      }),
    );

    const vA = loadPack(h.nk, "pack-hot", "1.0.0");
    assert.deepEqual(
      vA.module.createInitialState(
        {
          matchId: "m-hot",
          packId: "pack-hot",
          packVersion: "1.0.0",
          formatId: "fmt-1v1",
          randomSeed: "s",
          seats: [],
        },
        fxHot.manifest.formats[0]!,
        fxHot.catalog,
      ),
      { hotTag: "aaa" },
    );
    let stats = getPackCacheStats();
    assert.equal(stats.misses, 1);
    assert.equal(stats.hits, 0);
    assert.equal(stats.hotReloads, 0);
    assert.equal(stats.reloadFailures, 0);
    assert.deepEqual(stats.packs["pack-hot"], {
      loaded: true,
      loadCount: 1,
      contentSha256: "aaa",
    });

    // Warm hit increments hits without reloading
    assert.equal(loadPack(h.nk, "pack-hot", "1.0.0"), vA);
    stats = getPackCacheStats();
    assert.equal(stats.hits, 1);
    assert.equal(stats.misses, 1);

    // Failed candidate hot-reload rolls back cleanly without evicting vA
    h.setFile("packs/pack-hot/rules.es5.js", "function broken( {");
    h.setFile(
      "packs/index.json",
      JSON.stringify({
        packs: [
          {
            packId: "pack-hot",
            packVersion: "1.0.0",
            manifestPath: "packs/pack-hot/manifest.json",
            rulesPath: "packs/pack-hot/rules.es5.js",
            contentSha256: "bad-sha",
          },
        ],
      }),
    );
    const failedReport = listInstalledPacksReport(h.nk, logger);
    assert.equal(failedReport.skippedCount, 1);
    assert.equal(getPackCacheStats().reloadFailures, 1);
    assert.equal(getPackCacheStats().packs["pack-hot"]?.loaded, true);
    assert.equal(getPackCacheStats().packs["pack-hot"]?.contentSha256, "aaa");
    assert.equal(loadPack(h.nk, "pack-hot", "1.0.0"), vA);
    assert.equal(
      logger.entries.some(
        (e) =>
          e.level === "warn" &&
          (e.format.includes("pack_hot_reload_rollback") ||
            e.args.some((a) => String(a).includes("pack_hot_reload_rollback"))),
      ),
      true,
    );

    // Restage same packVersion ("1.0.0") with valid updated rules and new contentSha256
    h.setFile("packs/pack-hot/rules.es5.js", makeRules("bbb"));
    h.setFile(
      "packs/index.json",
      JSON.stringify({
        packs: [
          {
            packId: "pack-hot",
            packVersion: "1.0.0",
            manifestPath: "packs/pack-hot/manifest.json",
            rulesPath: "packs/pack-hot/rules.es5.js",
            contentSha256: "bbb",
          },
        ],
      }),
    );

    const report = listInstalledPacksReport(h.nk, logger);
    assert.equal(report.packs.length, 1);
    assert.equal(getPackCacheStats().packs["pack-hot"]?.loaded, true);
    assert.equal(getPackCacheStats().hotReloads, 1);

    const vB = loadPack(h.nk, "pack-hot", "1.0.0");
    assert.notEqual(vB, vA);
    assert.deepEqual(
      vB.module.createInitialState(
        {
          matchId: "m-hot",
          packId: "pack-hot",
          packVersion: "1.0.0",
          formatId: "fmt-1v1",
          randomSeed: "s",
          seats: [],
        },
        fxHot.manifest.formats[0]!,
        fxHot.catalog,
      ),
      { hotTag: "bbb" },
    );
    stats = getPackCacheStats();
    assert.equal(stats.hits, 3);
    assert.equal(stats.hotReloads, 1);
    assert.deepEqual(stats.packs["pack-hot"], {
      loaded: true,
      loadCount: 2,
      contentSha256: "bbb",
    });

    // ES5 AST guard rejects forbidden ES6+ runtime calls and validates dist/index.js when built
    assert.throws(
      () =>
        parseAndValidateEs5("var x = Promise.resolve(1);", acorn.parse, {
          label: "Nakama bundle dist/index.js",
        }),
      /Promise/,
    );
    const distFile = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      "../dist/index.js",
    );
    if (fs.existsSync(distFile)) {
      const distCode = fs.readFileSync(distFile, "utf8");
      assert.doesNotThrow(() =>
        parseAndValidateEs5(distCode, acorn.parse, {
          label: "Nakama bundle dist/index.js",
        }),
      );
    }
  });

  it("config.yml enables graceful shutdown, prometheus port 9100, and VM pool docs", () => {
    const cfgPath = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      "../config.yml",
    );
    const raw = fs.readFileSync(cfgPath, "utf8");
    assert.match(raw, /^shutdown_grace_sec:\s*15\b/m);
    assert.equal(raw.match(/shutdown_grace_sec/g)?.length, 1);
    assert.match(raw, /^metrics:\s*$/m);
    assert.match(raw, /^  prometheus_port:\s*9100\b/m);
    assert.match(raw, /js_min_count/);
    assert.match(raw, /js_max_count/);
  });

  it("caches broken-pack summary reports cleanly, prunes uninstalled index state, and reports clientPackBytes", () => {
    clearPackCacheForTests();
    const h = createMockNakama({ includeDemoElements: false });
    const logger = createMockLogger();
    const goodFx = makeVirtualPackFixture({ packId: "vp-good" });
    const removableFx = makeVirtualPackFixture({ packId: "vp-removable" });
    const goodEntry = h.registerVirtualPack(goodFx);
    const removableEntry = h.registerVirtualPack(removableFx);
    const brokenEntry = {
      packId: "vp-broken",
      packVersion: "1.0.0",
      manifestPath: "packs/vp-broken/manifest.json",
      rulesPath: "packs/vp-broken/rules.es5.js",
    };
    h.setFile(brokenEntry.manifestPath, "{not-valid-json");
    h.setFile(
      "packs/index.json",
      JSON.stringify({ packs: [goodEntry, removableEntry, brokenEntry] }),
    );

    const r1 = listInstalledPacksReport(h.nk, logger);
    assert.equal(r1.packs.length, 2);
    assert.equal(r1.skippedCount, 1);

    // Cache hit with skippedCount > 0 must NOT re-read healthy manifests
    h.fileReadCalls.length = 0;
    const r2 = listInstalledPacksReport(h.nk, logger);
    assert.equal(r2.packs.length, 2);
    assert.equal(r2.skippedCount, 1);
    assert.equal(h.fileReadCalls.includes(goodEntry.manifestPath), false);
    assert.equal(h.fileReadCalls.includes(removableEntry.manifestPath), false);

    // Load both healthy packs, then remove vp-removable from packs/index.json
    loadPack(h.nk, "vp-good");
    loadPack(h.nk, "vp-removable");
    h.setFile(
      "packs/index.json",
      JSON.stringify({ packs: [goodEntry, brokenEntry] }),
    );
    const r3 = listInstalledPacksReport(h.nk, logger);
    assert.deepEqual(
      r3.packs.map((p) => p.packId),
      ["vp-good"],
    );

    const stats = getPackCacheStats();
    assert.ok(stats.clientPackBytes > 0);
    assert.equal(stats.packs["vp-removable"]?.loaded, true);
    assert.equal(stats.packs["vp-removable"]?.installed, false);
    assert.equal("installed" in stats.packs["vp-good"]!, false);
  });
});
