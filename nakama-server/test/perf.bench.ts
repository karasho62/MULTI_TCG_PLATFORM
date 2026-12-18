import {
  AuthorityOwner,
  PLATFORM_PROTOCOL_VERSION,
  expandReplayTimelineChunk,
  type BoardTopologySpec,
  type CardCatalog,
  type PackManifest,
  type ReplayRecord,
} from "@tcg/platform-kernel";
import {
  runPerfSuite,
  type BenchCaseSpec,
} from "../../packages/platform-kernel/test/perf-harness.js";
import { listUserDecksPage, saveUserDeck } from "../src/deck-service.js";
import { formatPrometheusMetrics, rpcHealth } from "../src/index.js";
import {
  MAX_SYNC_PER_SEC,
  OP_INTENT,
  OP_PROJECTION,
  OP_SYNC,
  matchInit,
  matchJoin,
  matchJoinAttempt,
  matchLoop,
  matchTerminate,
} from "../src/match-handler.js";
import {
  MAX_CACHED_PACKS,
  clearPackCacheForTests,
  getFormatOrThrow,
  getPackCacheStats,
  listInstalledPacksReport,
  loadPack,
} from "../src/pack-registry.js";
import {
  buildMatchReplayFrames,
  clearReplayCheckpointCacheForTests,
  deleteMatchReplaysBatch,
  getRedactedMatchReplay,
  getReplayCheckpointCacheStats,
  listUserReplaysPage,
  pruneOrphanAndExpiredReplays,
  saveMatchReplay,
} from "../src/replay-service.js";
import {
  createMatchMessage,
  createMockContext,
  createMockDispatcher,
  createMockLogger,
  createMockNakama,
  createMockPresence,
} from "./mock-nakama.js";

function register2kSyntheticPack(
  h: ReturnType<typeof createMockNakama>,
  packId: string,
  cardCount = 2000,
) {
  const cards: CardCatalog["cards"] = {};
  const deckCards: string[] = [];
  const overrides: Record<string, { cost: number }> = {};
  for (let i = 0; i < cardCount; i++) {
    const id = `S-${String(i).padStart(4, "0")}`;
    cards[id] = {
      cardId: id,
      setId: `SET-${i % 10}`,
      name: { en: `Synthetic Unit ${i}` },
      cardType: "unit",
      colors: ["red"],
      cost: (i % 5) + 1,
      stats: { ap: 2, hp: 3 },
      traits: ["synthetic"],
      keywords: [],
    };
    if (i < 40) deckCards.push(id);
    if (i < 100) overrides[id] = { cost: 2 };
  }
  const deck = { sections: { main: deckCards } };
  const format: PackManifest["formats"][number] = {
    formatId: "syn-1v1",
    name: { en: "Syn 1v1" },
    seatCount: 2,
    turnSchedule: "alternating_seat",
    roomKind: "single_table",
    deckRules: {
      sections: [
        {
          sectionId: "main",
          label: { en: "Main" },
          minCards: 40,
          maxCards: 40,
          maxCopiesPerCard: 4,
          allowedCardTypes: ["unit"],
        },
      ],
    },
    banlist: {},
    overrides,
  };
  const manifest: PackManifest = {
    schema: "tcg-pack-manifest-1",
    packId,
    packVersion: "1.0.0",
    engineCompat: {
      protocolVersion: PLATFORM_PROTOCOL_VERSION,
      minSdkVersion: "1.0.0",
    },
    name: { en: "Synthetic 2k Pack" },
    locales: ["en"],
    defaultLocale: "en",
    cardFiles: ["cards.json"],
    boardFile: "board.json",
    rulesEntry: "rules.ts",
    formats: [format],
    presets: [
      {
        id: "syn-p",
        name: { en: "Syn Preset" },
        colors: ["red"],
        formatIds: ["syn-1v1"],
        deck,
      },
    ],
  };
  const board: BoardTopologySpec = { layoutMode: "1v1", cardZones: [] };
  const catalog: CardCatalog = { packId, packVersion: "1.0.0", cards };
  const rulesSource = `
    var k = sdk.kernel;
    exports.default = {
      packId: ${JSON.stringify(packId)},
      packVersion: "1.0.0",
      boardTopology: { layoutMode: "1v1", cardZones: [] },
      validateDeck: function(d, f, c) { return k.validateDeckAgainstFormat(d, f, c); },
      createInitialState: function() { return k.ok({ step: 0 }); },
      dispatch: function(s) { return k.ok({ state: { step: s.step + 1 }, events: [], gameOver: null }); },
      projectForSeat: function() { return {}; },
      queryLegalActions: function() { return null; },
      extractClockFacts: function() {
        return { terminal: false, turnNumber: 1, turnOwnerSeats: [0], decisionSeats: [], turnClockRunning: true, decisionClockRunning: false };
      }
    };
  `;
  h.registerVirtualPack({ manifest, board, catalog, rulesSource });
  return { deck };
}

function registerFast4pPack(h: ReturnType<typeof createMockNakama>) {
  const deck = { sections: { main: ["F4-1"] } };
  h.registerVirtualPack({
    manifest: {
      schema: "tcg-pack-manifest-1",
      packId: "fast-4p",
      packVersion: "1.0.0",
      engineCompat: {
        protocolVersion: PLATFORM_PROTOCOL_VERSION,
        minSdkVersion: "1.0.0",
      },
      name: { en: "Fast 4P" },
      locales: ["en"],
      defaultLocale: "en",
      formats: [
        {
          formatId: "ffa-4",
          name: { en: "FFA 4" },
          seatCount: 4,
          turnSchedule: "alternating_seat",
          roomKind: "single_table",
          deckRules: {
            sections: [
              {
                sectionId: "main",
                label: { en: "Main" },
                minCards: 1,
                maxCards: 4,
                maxCopiesPerCard: 4,
                allowedCardTypes: ["unit"],
              },
            ],
          },
          banlist: {},
        },
      ],
      presets: [
        {
          id: "p",
          name: { en: "P" },
          colors: ["red"],
          formatIds: ["ffa-4"],
          deck,
        },
      ],
      cardFiles: ["cards.json"],
      boardFile: "board.json",
      rulesEntry: "rules.ts",
    },
    board: { layoutMode: "ffa_ring", cardZones: [] },
    catalog: {
      packId: "fast-4p",
      packVersion: "1.0.0",
      cards: {
        "F4-1": {
          cardId: "F4-1",
          setId: "S1",
          name: { en: "Unit" },
          cardType: "unit",
          colors: ["red"],
          cost: 1,
          stats: { ap: 1, hp: 1 },
          traits: [],
          keywords: [],
        },
      },
    },
    rulesSource: `
      var k = sdk.kernel;
      exports.default = {
        packId: "fast-4p",
        packVersion: "1.0.0",
        boardTopology: { layoutMode: "ffa_ring", cardZones: [] },
        validateDeck: function() { return k.ok(true); },
        createInitialState: function() { return k.ok({ active: 0, step: 0 }); },
        dispatch: function(state, seat) {
          return k.ok({ state: { active: (seat + 1) % 4, step: state.step + 1 }, events: [], gameOver: null });
        },
        projectForSeat: function(state, viewer) {
          return {
            protocolVersion: k.PLATFORM_PROTOCOL_VERSION,
            matchId: "fast-500",
            packId: "fast-4p",
            packVersion: "1.0.0",
            formatId: "ffa-4",
            revision: state.step,
            turnNumber: Math.floor(state.step / 4) + 1,
            phase: "main",
            viewer: viewer,
            seats: [0, 1, 2, 3].map(function(i) { return { seatIndex: i, playerId: "u" + i, eliminated: false }; }),
            turn: { activeSeats: [state.active], turnDirection: "clockwise", prioritySeats: [state.active] },
            topology: { layoutMode: "ffa_ring", cardZones: [] },
            zones: [],
            combat: null,
            recentEvents: [],
            legalActions: null,
            gameOver: null
          };
        },
        queryLegalActions: function() { return null; },
        extractClockFacts: function(state) {
          return { terminal: false, turnNumber: Math.floor(state.step / 4) + 1, turnOwnerSeats: [state.active], decisionSeats: [], turnClockRunning: true, decisionClockRunning: false, eliminatedSeats: [] };
        }
      };
    `,
  });
  return { deck };
}

function lazy<T>(init: () => T): () => T {
  let computed = false;
  let value: T;
  return () => {
    if (!computed) {
      value = init();
      computed = true;
    }
    return value;
  };
}

function lazyBenchFn(factory: () => () => void): () => void {
  let inner: (() => void) | null = null;
  return () => {
    if (!inner) inner = factory();
    return inner();
  };
}

async function main() {
  const getB4b = lazy(() => {
    const h2k = createMockNakama({ includeDemoElements: false });
    const { deck: deck2k } = register2kSyntheticPack(h2k, "syn-2k", 2000);
    const preloadedB4b = loadPack(h2k.nk, "syn-2k");
    const preloadedB4bFmt = getFormatOrThrow(preloadedB4b, "syn-1v1");
    return { h2k, deck2k, preloadedB4b, preloadedB4bFmt };
  });

  const getReplay500 = lazy(() => {
    const hReplay = createMockNakama({ includeDemoElements: false });
    const { deck: fastDeck } = registerFast4pPack(hReplay);
    const fastPack = loadPack(hReplay.nk, "fast-4p");
    const fastFmt = getFormatOrThrow(fastPack, "ffa-4");
    const fastSeed = {
      matchId: "fast-500",
      packId: fastPack.manifest.packId,
      packVersion: fastPack.manifest.packVersion,
      formatId: fastFmt.format.formatId,
      randomSeed: "fast-500-seed",
      seats: [0, 1, 2, 3].map((i) => ({
        seatIndex: i,
        playerId: `u${i}`,
        displayName: `P${i}`,
        deck: fastDeck,
      })),
    };
    const authRes = AuthorityOwner.create({
      module: fastPack.module,
      seed: fastSeed,
      format: fastFmt.format,
      catalog: fastFmt.effectiveCatalog,
      catalogAlreadyOverridden: true,
      membership: [0, 1, 2, 3].map((i) => ({ userId: `u${i}`, seatIndex: i })),
    });
    if (!authRes.ok) throw new Error("fast-4p init failed");
    for (let s = 0; s < 500; s++) {
      authRes.value.dispatch(`u${s % 4}`, {
        protocolVersion: PLATFORM_PROTOCOL_VERSION,
        matchId: "fast-500",
        requestId: `fast-${s}`,
        expectedRevision: s,
        intent: { kind: "step" },
      });
    }
    const replay500: ReplayRecord = {
      schema: "tcg-replay-1",
      replayId: "rep-fast-500",
      packId: fastPack.manifest.packId,
      packVersion: fastPack.manifest.packVersion,
      formatId: fastFmt.format.formatId,
      recordedAtMs: 12_000,
      seed: fastSeed,
      actions: authRes.value.getActionLog(),
      gameOver: null,
    };
    saveMatchReplay(hReplay.nk, replay500, ["u0", "u1", "u2", "u3"]);
    return { hReplay, replay500 };
  });

  const getDemo = lazy(() => {
    const hDemo = createMockNakama();
    const demoPack = loadPack(hDemo.nk, "demo-elements");
    const ember = demoPack.manifest.presets[0]!.deck;
    const tide = demoPack.manifest.presets[1]!.deck;
    const createInitializedB5cMatch = (idx: number) => {
      const logger = createMockLogger();
      const d = createMockDispatcher();
      const matchId = `bench-ffa-${idx}.test`;
      const ctx = createMockContext({ matchId });
      const init = matchInit(ctx, logger, hDemo.nk, {
        packId: "demo-elements",
        formatId: "demo-ffa",
        roomCode: "BFFA",
        roomMode: "multiplayer",
        hostUserId: "u0",
        randomSeed: `bench-ffa-seed-${idx}`,
        seats: [0, 1, 2, 3].map((i) => ({
          seatIndex: i,
          userId: `u${i}`,
          displayName: `P${i}`,
          isBot: false,
          deck: i % 2 === 0 ? ember : tide,
        })),
      });
      const presences = [0, 1, 2, 3].map((i) =>
        createMockPresence(`u${i}`, { sessionId: `sb-${idx}-${i}` }),
      );
      matchJoin(ctx, logger, hDemo.nk, d, 1, init.state, presences);
      let rev = 0;
      const firstProj = JSON.parse(
        d.messages.find((m) => m.opCode === 3)!.rawData!,
      ) as {
        legalActions?: {
          prompt?: { promptId: string } | null;
        } | null;
      };
      if (firstProj.legalActions?.prompt) {
        matchLoop(ctx, logger, hDemo.nk, d, 2, init.state, [
          createMatchMessage(presences[0]!, OP_INTENT, {
            protocolVersion: PLATFORM_PROTOCOL_VERSION,
            matchId,
            requestId: `b-dir-${idx}`,
            expectedRevision: rev++,
            intent: {
              kind: "prompt_response",
              promptId: firstProj.legalActions.prompt.promptId,
              optionId: "clockwise",
            },
          }),
        ]);
      }
      return { ctx, logger, d, matchId, init, presences, rev };
    };
    return { hDemo, ember, tide, createInitializedB5cMatch };
  });

  type B5cMatch = ReturnType<
    ReturnType<typeof getDemo>["createInitializedB5cMatch"]
  >;
  const getB5cPool = lazy(() => {
    const { createInitializedB5cMatch } = getDemo();
    return [0, 1, 2, 3].map((idx) => createInitializedB5cMatch(idx));
  });
  const usedB5cMatches: B5cMatch[] = [];
  let b5cPoolActive = false;
  let nextB5cIdx = 4;

  const getDeckBench = lazy(() => {
    const { ember } = getDemo();
    const hDeck = createMockNakama();
    const hDeckAlt = register2kSyntheticPack(hDeck, "other-200", 40);
    for (let i = 0; i < 190; i++) {
      saveUserDeck(hDeck.nk, "u-bench", {
        deckId: `o-${i}`,
        packId: "other-200",
        formatId: "syn-1v1",
        deck: hDeckAlt.deck,
      });
    }
    for (let i = 0; i < 10; i++) {
      saveUserDeck(hDeck.nk, "u-bench", {
        deckId: `d-${i}`,
        packId: "demo-elements",
        formatId: "demo-1v1",
        deck: ember,
      });
    }
    return hDeck;
  });
  let deckListCalls = 0;

  const cases: BenchCaseSpec[] = [
    {
      id: "B4b",
      name: "2,000-card loadPack cold",
      softWarnMs: 30,
      hardFailMs: 60,
      warmupRuns: 1,
      samples: 3,
      fn: () => {
        const { h2k } = getB4b();
        clearPackCacheForTests();
        const loaded = loadPack(h2k.nk, "syn-2k");
        if (!loaded.manifest.formats.length) {
          throw new Error("Expected formats on loaded 2k pack");
        }
      },
    },
    {
      id: "B4b-warm",
      name: "2,000-card loadPack warm x1,000",
      softWarnMs: 2,
      hardFailMs: 5,
      warmupRuns: 2,
      samples: 5,
      fn: () => {
        const { h2k } = getB4b();
        for (let i = 0; i < 1000; i++) {
          loadPack(h2k.nk, "syn-2k");
        }
      },
    },
    {
      id: "B4b-validate",
      name: "2,000-card validateDeck x1,000",
      softWarnMs: 40,
      hardFailMs: 80,
      warmupRuns: 2,
      samples: 5,
      fn: () => {
        const { deck2k, preloadedB4b, preloadedB4bFmt } = getB4b();
        for (let i = 0; i < 1000; i++) {
          const out = preloadedB4b.module.validateDeck(
            deck2k,
            preloadedB4bFmt.format,
            preloadedB4bFmt.effectiveCatalog,
          );
          if (!out.ok) throw new Error("Expected valid 2k deck");
        }
      },
    },
    {
      id: "B5a",
      name: "500-step 4P getRedactedMatchReplay",
      softWarnMs: 2,
      hardFailMs: 4,
      fn: () => {
        const { hReplay } = getReplay500();
        const rep = getRedactedMatchReplay(hReplay.nk, "u0", "rep-fast-500");
        if (!rep || rep.seed.randomSeed !== "[REDACTED]") {
          throw new Error("Expected redacted replay");
        }
      },
    },
    {
      id: "B5b",
      name: "500-step 4P buildMatchReplayFrames (50-frame x11 chunks)",
      softWarnMs: 300,
      hardFailMs: 500,
      warmupRuns: 1,
      samples: 3,
      fn: () => {
        const { hReplay } = getReplay500();
        clearReplayCheckpointCacheForTests();
        let step = 0;
        let chunks = 0;
        while (true) {
          const res = buildMatchReplayFrames(
            hReplay.nk,
            "u0",
            "rep-fast-500",
            { kind: "seat", seatIndex: 0 },
            { startStep: step, maxFrames: 50, compactTopology: true },
          );
          chunks++;
          if (!res.truncated) break;
          step = res.nextStartStep;
        }
        if (chunks !== 11) {
          throw new Error(`Expected 11 chunks, got ${chunks}`);
        }
      },
    },
    {
      id: "B5c",
      name: "4P demo-ffa 60 active intents matchLoop",
      softWarnMs: 400,
      hardFailMs: 600,
      warmupRuns: 1,
      samples: 3,
      fn: () => {
        const { hDemo, createInitializedB5cMatch } = getDemo();
        const pool = getB5cPool();
        b5cPoolActive = true;
        const m = pool.shift() ?? createInitializedB5cMatch(nextB5cIdx++);
        usedB5cMatches.push(m);
        for (let step = 0; step < 60; step++) {
          m.d.clear();
          const seat = step % 4;
          matchLoop(m.ctx, m.logger, hDemo.nk, m.d, step + 3, m.init.state, [
            createMatchMessage(m.presences[seat]!, OP_INTENT, {
              protocolVersion: PLATFORM_PROTOCOL_VERSION,
              matchId: m.matchId,
              requestId: `b-step-${step}`,
              expectedRevision: m.rev++,
              intent: { kind: "end_turn" },
            }),
          ]);
        }
      },
      check: () => {
        if (!b5cPoolActive) return;
        const { hDemo } = getDemo();
        const pool = getB5cPool();
        for (const m of [...usedB5cMatches, ...pool]) {
          matchTerminate(m.ctx, m.logger, hDemo.nk, m.d, 99, m.init.state, 0);
        }
        usedB5cMatches.length = 0;
        pool.length = 0;
      },
    },
    {
      id: "B5d",
      name: "listUserDecksPage(packId) under 200 mixed-pack decks",
      softWarnMs: 2,
      hardFailMs: 10,
      fn: () => {
        const hDeck = getDeckBench();
        const origList = hDeck.nk.storageList;
        deckListCalls = 0;
        hDeck.nk.storageList = (...args) => {
          deckListCalls++;
          return origList(...args);
        };
        try {
          const page = listUserDecksPage(hDeck.nk, "u-bench", {
            packId: "demo-elements",
            limit: 50,
          });
          if (page.decks.length !== 10) {
            throw new Error(`Expected 10 decks, got ${page.decks.length}`);
          }
        } finally {
          hDeck.nk.storageList = origList;
        }
      },
      check: () => {
        if (deckListCalls > 1) {
          throw new Error(
            `Expected <= 1 storageList call, got ${deckListCalls}`,
          );
        }
        return { storageListCalls: deckListCalls };
      },
    },
    {
      id: "B5e",
      name: "4P + 32 spectators shared projection x20 ticks",
      softWarnMs: 80,
      hardFailMs: 400,
      warmupRuns: 1,
      samples: 5,
      fn: () => {
        const { hDemo, ember, tide } = getDemo();
        const logger = createMockLogger();
        const d = createMockDispatcher();
        const matchId = "bench-spec-32.test";
        const ctx = createMockContext({ matchId });
        const init = matchInit(ctx, logger, hDemo.nk, {
          packId: "demo-elements",
          formatId: "demo-ffa",
          roomCode: "BS32",
          roomMode: "multiplayer",
          allowSpectators: true,
          hostUserId: "u0",
          randomSeed: "bench-spec-32-seed",
          seats: [0, 1, 2, 3].map((i) => ({
            seatIndex: i,
            userId: `u${i}`,
            displayName: `P${i}`,
            isBot: false,
            deck: i % 2 === 0 ? ember : tide,
          })),
        });
        try {
          const players = [0, 1, 2, 3].map((i) =>
            createMockPresence(`u${i}`, { sessionId: `sp-p-${i}` }),
          );
          const spectators = Array.from({ length: 32 }, (_, i) => {
            const p = createMockPresence(`spec-${i}`, {
              sessionId: `sp-s-${i}`,
            });
            matchJoinAttempt(ctx, logger, hDemo.nk, d, 1, init.state, p, {
              spectator: "true",
            });
            return p;
          });
          matchJoin(ctx, logger, hDemo.nk, d, 1, init.state, [
            ...players,
            ...spectators,
          ]);
          const firstProj = JSON.parse(
            d.messages.find((m) => m.opCode === OP_PROJECTION)!.rawData!,
          ) as {
            legalActions?: { prompt?: { promptId: string } | null } | null;
          };
          let rev = 0;
          if (firstProj.legalActions?.prompt) {
            matchLoop(ctx, logger, hDemo.nk, d, 2, init.state, [
              createMatchMessage(players[0]!, OP_INTENT, {
                protocolVersion: PLATFORM_PROTOCOL_VERSION,
                matchId,
                requestId: "b5e-dir",
                expectedRevision: rev++,
                intent: {
                  kind: "prompt_response",
                  promptId: firstProj.legalActions.prompt.promptId,
                  optionId: "clockwise",
                },
              }),
            ]);
          }
          let lastTickFanout = 0;
          for (let tick = 0; tick < 20; tick++) {
            d.clear();
            matchLoop(ctx, logger, hDemo.nk, d, tick + 3, init.state, [
              createMatchMessage(players[tick % 4]!, OP_INTENT, {
                protocolVersion: PLATFORM_PROTOCOL_VERSION,
                matchId,
                requestId: `b5e-step-${tick}`,
                expectedRevision: rev++,
                intent: { kind: "end_turn" },
              }),
            ]);
            lastTickFanout = d.byOpCode(OP_PROJECTION).length;
          }
          if (lastTickFanout !== 36) {
            throw new Error(
              `Expected 36 OP_PROJECTION broadcasts across 4 seats + 32 spectators, got ${lastTickFanout}`,
            );
          }
        } finally {
          matchTerminate(ctx, logger, hDemo.nk, d, 99, init.state, 0);
        }
      },
    },
    {
      id: "B5f",
      name: "OP_SYNC flood throttle (200 bursts / 1s window)",
      softWarnMs: 10,
      hardFailMs: 50,
      warmupRuns: 2,
      samples: 8,
      fn: () => {
        const { hDemo, ember, tide } = getDemo();
        const logger = createMockLogger();
        const d = createMockDispatcher();
        const matchId = "bench-sync-flood.test";
        const ctx = createMockContext({ matchId });
        const init = matchInit(ctx, logger, hDemo.nk, {
          packId: "demo-elements",
          formatId: "demo-1v1",
          roomCode: "BSFL",
          roomMode: "multiplayer",
          hostUserId: "u0",
          randomSeed: "bench-sync-seed",
          seats: [
            {
              seatIndex: 0,
              userId: "u0",
              displayName: "P0",
              isBot: false,
              deck: ember,
            },
            {
              seatIndex: 1,
              userId: "u1",
              displayName: "P1",
              isBot: false,
              deck: tide,
            },
          ],
        });
        const origNow = Date.now;
        Date.now = () => 5_000_000;
        try {
          const p0 = createMockPresence("u0", { sessionId: "b5f-s0" });
          const p1 = createMockPresence("u1", { sessionId: "b5f-s1" });
          matchJoin(ctx, logger, hDemo.nk, d, 1, init.state, [p0, p1]);
          d.clear();
          const msgs = Array.from({ length: 200 }, () =>
            createMatchMessage(p0, OP_SYNC, {
              protocolVersion: PLATFORM_PROTOCOL_VERSION,
              matchId,
            }),
          );
          matchLoop(ctx, logger, hDemo.nk, d, 2, init.state, msgs);
          const emitted = d.byOpCode(OP_PROJECTION).length;
          if (emitted > MAX_SYNC_PER_SEC) {
            throw new Error(
              `Expected <= ${MAX_SYNC_PER_SEC} OP_PROJECTION emissions, got ${emitted}`,
            );
          }
        } finally {
          Date.now = origNow;
          matchTerminate(ctx, logger, hDemo.nk, d, 99, init.state, 0);
        }
      },
    },
    {
      id: "B5g",
      name: "Bounded packCache LRU across 16x 2,000-card packs",
      softWarnMs: 300,
      hardFailMs: 1200,
      warmupRuns: 1,
      samples: 3,
      fn: lazyBenchFn(() => {
        const h16 = createMockNakama();
        for (let i = 0; i < 16; i++) {
          register2kSyntheticPack(h16, `syn-2k-${i}`);
        }
        return () => {
          clearPackCacheForTests();
          for (let i = 0; i < 16; i++) {
            loadPack(h16.nk, `syn-2k-${i}`);
          }
          const st = getPackCacheStats();
          if (
            st.count > MAX_CACHED_PACKS ||
            st.evictions < 16 - MAX_CACHED_PACKS
          ) {
            throw new Error(
              `Unexpected packCache stats: ${JSON.stringify(st)}`,
            );
          }
        };
      }),
    },
    {
      id: "B5h",
      name: "4P duplicate-seat projection memo + uncached OP_SYNC flood",
      softWarnMs: 40,
      hardFailMs: 160,
      warmupRuns: 1,
      samples: 5,
      fn: () => {
        const { hDemo, ember, tide } = getDemo();
        const logger = createMockLogger();
        const d = createMockDispatcher();
        const matchId = "bench-dup-sync.test";
        const ctx = createMockContext({ matchId });
        const init = matchInit(ctx, logger, hDemo.nk, {
          packId: "demo-elements",
          formatId: "demo-ffa",
          roomCode: "BH5H",
          roomMode: "multiplayer",
          hostUserId: "u0",
          randomSeed: "b5h-seed",
          seats: [0, 1, 2, 3].map((i) => ({
            seatIndex: i,
            userId: `u${i}`,
            displayName: `P${i}`,
            isBot: false,
            deck: i % 2 === 0 ? ember : tide,
          })),
        });
        const origNow = Date.now;
        Date.now = () => 6_000_000;
        try {
          const primary = [0, 1, 2, 3].map((i) =>
            createMockPresence(`u${i}`, { sessionId: `b5h-a-${i}` }),
          );
          const dupes = [0, 1, 2, 3].map((i) =>
            createMockPresence(`u${i}`, { sessionId: `b5h-b-${i}` }),
          );
          matchJoin(ctx, logger, hDemo.nk, d, 1, init.state, [
            ...primary,
            ...dupes,
          ]);
          const firstProj = JSON.parse(
            d.messages.find((m) => m.opCode === OP_PROJECTION)!.rawData!,
          ) as {
            legalActions?: { prompt?: { promptId: string } | null } | null;
          };
          let rev = 0;
          if (firstProj.legalActions?.prompt) {
            matchLoop(ctx, logger, hDemo.nk, d, 2, init.state, [
              createMatchMessage(primary[0]!, OP_INTENT, {
                protocolVersion: PLATFORM_PROTOCOL_VERSION,
                matchId,
                requestId: "b5h-dir",
                expectedRevision: rev++,
                intent: {
                  kind: "prompt_response",
                  promptId: firstProj.legalActions.prompt.promptId,
                  optionId: "clockwise",
                },
              }),
            ]);
          }
          for (let tick = 0; tick < 20; tick++) {
            d.clear();
            matchLoop(ctx, logger, hDemo.nk, d, tick + 3, init.state, [
              createMatchMessage(primary[tick % 4]!, OP_INTENT, {
                protocolVersion: PLATFORM_PROTOCOL_VERSION,
                matchId,
                requestId: `b5h-t-${tick}`,
                expectedRevision: rev++,
                intent: { kind: "end_turn" },
              }),
            ]);
          }
          d.clear();
          const flood = Array.from({ length: 100 }, () =>
            createMatchMessage(dupes[0]!, OP_SYNC, {
              protocolVersion: PLATFORM_PROTOCOL_VERSION,
              matchId,
              omitTopology: false,
            }),
          );
          matchLoop(ctx, logger, hDemo.nk, d, 30, init.state, flood);
          if (d.byOpCode(OP_PROJECTION).length > MAX_SYNC_PER_SEC) {
            throw new Error("Uncached cold-resync OP_SYNC bypassed throttle");
          }
        } finally {
          Date.now = origNow;
          matchTerminate(ctx, logger, hDemo.nk, d, 99, init.state, 0);
        }
      },
    },
    {
      id: "B5i",
      name: "listUserReplaysPage(packId) under 90 mixed-pack replays",
      softWarnMs: 2,
      hardFailMs: 10,
      fn: lazyBenchFn(() => {
        const { replay500 } = getReplay500();
        const hMix = createMockNakama({ includeDemoElements: false });
        for (let i = 0; i < 90; i++) {
          const pid = i % 9 === 0 ? "target-pack" : `noise-pack-${i % 4}`;
          saveMatchReplay(
            hMix.nk,
            {
              ...replay500,
              replayId: `b5i-${i}`,
              packId: pid,
              recordedAtMs: 50_000 + i,
              actions: [],
              gameOver: { reason: "ko", winningSeats: [0], losingSeats: [1] },
            },
            ["u-rep"],
          );
        }
        return () => {
          const origList = hMix.nk.storageList;
          let calls = 0;
          hMix.nk.storageList = (...args) => {
            calls++;
            return origList(...args);
          };
          try {
            const page = listUserReplaysPage(hMix.nk, "u-rep", {
              packId: "target-pack",
              limit: 50,
            });
            if (page.replays.length !== 10 || calls > 2) {
              throw new Error(
                `Unexpected B5i result: len=${page.replays.length}, calls=${calls}`,
              );
            }
          } finally {
            hMix.nk.storageList = origList;
          }
        };
      }),
    },
    {
      id: "B5j",
      name: "listInstalledPacksReport (16 healthy + 1 invalid) x50",
      softWarnMs: 10,
      hardFailMs: 40,
      fn: lazyBenchFn(() => {
        const hMixed = createMockNakama({ includeDemoElements: false });
        for (let i = 0; i < 16; i++) {
          register2kSyntheticPack(hMixed, `m-pack-${i}`, 20);
        }
        const badEntry = {
          packId: "broken-pack",
          packVersion: "1.0.0",
          manifestPath: "packs/broken-pack/manifest.json",
          rulesPath: "packs/broken-pack/rules.es5.js",
        };
        const idx = JSON.parse(hMixed.nk.fileRead("packs/index.json")) as {
          packs: unknown[];
        };
        idx.packs.push(badEntry);
        hMixed.setFile("packs/index.json", JSON.stringify(idx));
        hMixed.setFile("packs/broken-pack/manifest.json", "{broken");
        const log = createMockLogger();
        return () => {
          for (let i = 0; i < 50; i++) {
            const rep = listInstalledPacksReport(hMixed.nk, log);
            if (rep.packs.length !== 16 || rep.skippedCount !== 1) {
              throw new Error(`Unexpected B5j report: ${JSON.stringify(rep)}`);
            }
          }
        };
      }),
    },
    {
      id: "B5k",
      name: "16 checkpointed replays saved, framed, and batch-deleted (checkpointCache sweep)",
      softWarnMs: 40,
      hardFailMs: 160,
      warmupRuns: 1,
      samples: 5,
      fn: lazyBenchFn(() => {
        const { replay500 } = getReplay500();
        const hDel = createMockNakama({ includeDemoElements: false });
        registerFast4pPack(hDel);
        const fastActions = replay500.actions.slice(0, 2);
        return () => {
          loadPack(hDel.nk, "fast-4p");
          clearReplayCheckpointCacheForTests();
          const ids: string[] = [];
          for (let i = 0; i < 16; i++) {
            const rid = `b5k-${i}`;
            ids.push(rid);
            saveMatchReplay(
              hDel.nk,
              {
                ...replay500,
                replayId: rid,
                actions: fastActions,
                recordedAtMs: 80_000 + i,
              },
              ["u-b5k"],
            );
            buildMatchReplayFrames(
              hDel.nk,
              "u-b5k",
              rid,
              { kind: "seat", seatIndex: 0 },
              { startStep: 1, maxFrames: 1 },
            );
          }
          const res = deleteMatchReplaysBatch(hDel.nk, "u-b5k", ids);
          if (res.deletedIds.length !== 16) {
            throw new Error(
              `Expected 16 deletedIds, got ${res.deletedIds.length}`,
            );
          }
        };
      }),
      check: () => {
        const st = getReplayCheckpointCacheStats();
        if (st.count !== 0) {
          throw new Error(
            `Expected checkpointCache count === 0 after delete sweep, got ${st.count}`,
          );
        }
        return { remainingCheckpoints: st.count };
      },
    },
    {
      id: "B5l",
      name: "listInstalledPacksReport (16 contentSha256-indexed packs) x50",
      softWarnMs: 5,
      hardFailMs: 25,
      fn: lazyBenchFn(() => {
        const hSha = createMockNakama({ includeDemoElements: false });
        for (let i = 0; i < 16; i++) {
          register2kSyntheticPack(hSha, `sha-pack-${i}`, 20);
        }
        const rawIdx = JSON.parse(hSha.nk.fileRead("packs/index.json")) as {
          packs: Array<Record<string, unknown>>;
        };
        const stamped = rawIdx.packs.map((e, i) => ({
          ...e,
          contentSha256: `sha256-pack-${i}`,
        }));
        hSha.setFile("packs/index.json", JSON.stringify({ packs: stamped }));
        const log = createMockLogger();
        return () => {
          for (let i = 0; i < 50; i++) {
            const rep = listInstalledPacksReport(hSha.nk, log);
            if (rep.packs.length !== 16 || rep.skippedCount !== 0) {
              throw new Error(`Unexpected B5l report: ${JSON.stringify(rep)}`);
            }
          }
        };
      }),
    },
    {
      id: "B5m",
      name: "rpcHealth telemetry serialization with 32 active matches",
      softWarnMs: 2,
      hardFailMs: 10,
      warmupRuns: 2,
      samples: 8,
      ...(() => {
        const logger = createMockLogger();
        const ctxHealth = createMockContext();
        const active: Array<{
          ctx: ReturnType<typeof createMockContext>;
          disp: ReturnType<typeof createMockDispatcher>;
          state: nkruntime.MatchState;
        }> = [];
        return {
          fn: () => {
            const { hDemo, ember, tide } = getDemo();
            if (active.length === 0) {
              for (let i = 0; i < 32; i++) {
                const matchId = `b5m-${i}.test`;
                const mCtx = createMockContext({ matchId });
                const disp = createMockDispatcher();
                const init = matchInit(mCtx, logger, hDemo.nk, {
                  packId: "demo-elements",
                  formatId: "demo-1v1",
                  roomCode: `BM${i}`,
                  roomMode: "multiplayer",
                  hostUserId: "u0",
                  randomSeed: `b5m-seed-${i}`,
                  seats: [
                    {
                      seatIndex: 0,
                      userId: "u0",
                      displayName: "P0",
                      isBot: false,
                      deck: ember,
                    },
                    {
                      seatIndex: 1,
                      userId: "u1",
                      displayName: "P1",
                      isBot: false,
                      deck: tide,
                    },
                  ],
                });
                active.push({ ctx: mCtx, disp, state: init.state });
              }
            }
            const raw = rpcHealth(ctxHealth, logger, hDemo.nk, "") as string;
            const parsed = JSON.parse(raw) as {
              ok: boolean;
              value?: { metrics?: { activeMatches?: number } };
            };
            if (
              !parsed.ok ||
              (parsed.value?.metrics?.activeMatches ?? 0) < 32
            ) {
              throw new Error(`Unexpected B5m rpcHealth: ${raw}`);
            }
          },
          check: () => {
            if (active.length === 0) return;
            const { hDemo } = getDemo();
            const count = active.length;
            while (active.length > 0) {
              const m = active.pop()!;
              matchTerminate(m.ctx, logger, hDemo.nk, m.disp, 1, m.state, 0);
            }
            return { activeMatchesCleared: count };
          },
        };
      })(),
    },
    {
      id: "B5n",
      name: "listUserReplaysPage(outcome+date) under 90 mixed-outcome replays",
      softWarnMs: 5,
      hardFailMs: 25,
      fn: lazyBenchFn(() => {
        const { replay500 } = getReplay500();
        const hOut = createMockNakama({ includeDemoElements: false });
        for (let i = 0; i < 90; i++) {
          const outcomeWin = i % 5 === 0;
          saveMatchReplay(
            hOut.nk,
            {
              ...replay500,
              replayId: `b5n-${i}`,
              recordedAtMs: 100_000 + i * 1_000,
              actions: [],
              gameOver: {
                reason: "ko",
                winningSeats: outcomeWin ? [0] : [1],
                losingSeats: outcomeWin ? [1] : [0],
              },
            },
            ["u0", "u1"],
          );
        }
        return () => {
          const origList = hOut.nk.storageList;
          const origRead = hOut.nk.storageRead;
          let listCalls = 0;
          let readCalls = 0;
          hOut.nk.storageList = (...args) => {
            listCalls++;
            return origList(...args);
          };
          hOut.nk.storageRead = (...args) => {
            readCalls++;
            return origRead(...args);
          };
          try {
            const page = listUserReplaysPage(hOut.nk, "u0", {
              outcome: "win",
              sinceMs: 140_000,
              untilMs: 189_000,
              limit: 50,
            });
            if (page.replays.length !== 10 || readCalls > 0 || listCalls > 3) {
              throw new Error(
                `Unexpected B5n result: len=${page.replays.length}, readCalls=${readCalls}, listCalls=${listCalls}`,
              );
            }
          } finally {
            hOut.nk.storageList = origList;
            hOut.nk.storageRead = origRead;
          }
        };
      }),
    },
    {
      id: "B5o",
      name: "formatPrometheusMetrics + cardinality cap (80 packs capped at 64 + histogram)",
      softWarnMs: 8,
      hardFailMs: 30,
      warmupRuns: 3,
      samples: 7,
      fn: lazyBenchFn(() => {
        const h80 = createMockNakama({ includeDemoElements: false });
        const logger = createMockLogger();
        const manifestEntries: Array<Record<string, unknown>> = [];
        const baseDeck = { name: "B", sections: { main: [] } };
        for (let i = 0; i < 80; i++) {
          const pid = `syn-card-${String(i).padStart(3, "0")}`;
          const mPath = `packs/${pid}/manifest.json`;
          h80.setFile(
            mPath,
            JSON.stringify({
              schema: "tcg-pack-manifest-1",
              packId: pid,
              packVersion: "1.0.0",
              engineCompat: {
                protocolVersion: PLATFORM_PROTOCOL_VERSION,
                minSdkVersion: "1.0.0",
              },
              name: { en: pid },
              locales: ["en"],
              defaultLocale: "en",
              formats: [
                {
                  formatId: "fmt-1v1",
                  name: { en: "1v1" },
                  seatCount: 2,
                  turnSchedule: "alternating",
                  roomKind: "single_table",
                  deckRules: {
                    sections: [{ id: "main", minCards: 0, maxCards: 60 }],
                  },
                },
              ],
              presets: [
                {
                  id: "p0",
                  name: { en: "P0" },
                  colors: [],
                  formatIds: ["fmt-1v1"],
                  deck: baseDeck,
                },
              ],
            }),
          );
          manifestEntries.push({
            packId: pid,
            packVersion: "1.0.0",
            manifestPath: mPath,
            rulesPath: `packs/${pid}/rules.es5.js`,
            contentSha256: `sha-${i}`,
          });
        }
        h80.setFile(
          "packs/index.json",
          JSON.stringify({ packs: manifestEntries }),
        );
        return () => {
          const text = formatPrometheusMetrics(h80.nk, logger);
          const loadedLines = text
            .split("\n")
            .filter((l) => l.startsWith("tcg_pack_loaded{"));
          if (
            loadedLines.length !== 65 ||
            !loadedLines.some((l) => l.includes('pack_id="__other__"')) ||
            !text.includes('tcg_match_loop_duration_seconds_bucket{le="+Inf"}')
          ) {
            throw new Error(
              `Unexpected B5o prometheus output (loadedLines=${loadedLines.length})`,
            );
          }
        };
      }),
    },
    {
      id: "B5p",
      name: "buildMatchReplayFrames(deltaEncode+compactTopology) 150-action 4P + expand parity",
      softWarnMs: 25,
      hardFailMs: 75,
      warmupRuns: 1,
      samples: 5,
      fn: lazyBenchFn(() => {
        const { replay500 } = getReplay500();
        const hB5p = createMockNakama({ includeDemoElements: false });
        registerFast4pPack(hB5p);
        loadPack(hB5p.nk, "fast-4p");
        saveMatchReplay(
          hB5p.nk,
          {
            ...replay500,
            replayId: "rep-b5p-150",
            actions: replay500.actions.slice(0, 150),
            gameOver: null,
          },
          ["u0", "u1", "u2", "u3"],
        );
        const fullChunk = buildMatchReplayFrames(
          hB5p.nk,
          "u0",
          "rep-b5p-150",
          { kind: "seat", seatIndex: 0 },
          {
            startStep: 0,
            maxFrames: 200,
            compactTopology: true,
            deltaEncode: false,
          },
        );
        const fullBytes = Buffer.byteLength(JSON.stringify(fullChunk), "utf8");
        return () => {
          clearReplayCheckpointCacheForTests();
          const deltaChunk = buildMatchReplayFrames(
            hB5p.nk,
            "u0",
            "rep-b5p-150",
            { kind: "seat", seatIndex: 0 },
            {
              startStep: 0,
              maxFrames: 200,
              compactTopology: true,
              deltaEncode: true,
            },
          );
          const expanded = expandReplayTimelineChunk(deltaChunk);
          const deltaBytes = Buffer.byteLength(
            JSON.stringify(deltaChunk),
            "utf8",
          );
          if (expanded.length !== 151 || deltaBytes >= fullBytes) {
            throw new Error(
              `Unexpected B5p result: expanded=${expanded.length}, deltaBytes=${deltaBytes}, fullBytes=${fullBytes}`,
            );
          }
        };
      }),
    },
    {
      id: "B5q",
      name: "pruneOrphanAndExpiredReplays 100-item CAS batch across 200 mixed rows",
      softWarnMs: 12,
      hardFailMs: 45,
      warmupRuns: 1,
      samples: 5,
      fn: lazyBenchFn(() => {
        const { replay500 } = getReplay500();
        const hPrune = createMockNakama({ includeDemoElements: false });
        const fakeNowMs = 1_000_000;
        const smallRep: ReplayRecord = {
          ...replay500,
          actions: [],
          recordedAtMs: fakeNowMs - 1_000,
          gameOver: null,
          seed: {
            ...replay500.seed,
            seats: [replay500.seed.seats[0]!],
          },
        };
        for (let i = 0; i < 100; i++) {
          saveMatchReplay(
            hPrune.nk,
            {
              ...smallRep,
              replayId: `b5q-live-${String(i).padStart(3, "0")}`,
            },
            ["u0"],
          );
        }
        for (let i = 0; i < 20; i++) {
          hPrune.nk.storageWrite([
            {
              collection: "tcg_replays",
              key: `b5q-mal-${i}`,
              userId: "00000000-0000-0000-0000-000000000000",
              value: { broken: true },
            },
          ]);
        }
        for (let i = 0; i < 20; i++) {
          saveMatchReplay(
            hPrune.nk,
            { ...smallRep, replayId: `b5q-hot-${i}` },
            ["hotseat-seat-0"],
          );
        }
        for (let i = 0; i < 20; i++) {
          hPrune.nk.storageWrite([
            {
              collection: "tcg_replays",
              key: `b5q-dang-${i}`,
              userId: "00000000-0000-0000-0000-000000000000",
              value: {
                summary: {
                  replayId: `b5q-dang-${i}`,
                  packId: smallRep.packId,
                  packVersion: smallRep.packVersion,
                  formatId: smallRep.formatId,
                  seatCount: 1,
                  recordedAtMs: 1_000,
                  actionCount: 0,
                  participants: ["u-missing"],
                  gameOver: null,
                },
                replay: { ...smallRep, replayId: `b5q-dang-${i}` },
              },
            },
          ]);
        }
        for (let i = 0; i < 40; i++) {
          saveMatchReplay(
            hPrune.nk,
            {
              ...smallRep,
              replayId: `b5q-exp-${i}`,
              recordedAtMs: 10_000,
              seed: {
                ...smallRep.seed,
                seats: [{ ...smallRep.seed.seats[0]!, playerId: "u1" }],
              },
            },
            ["u1"],
          );
        }
        const snapshot = Array.from(
          hPrune.storage.entries(),
          ([k, v]) => [k, { ...v }] as const,
        );
        return () => {
          hPrune.storage.clear();
          for (const [k, v] of snapshot) {
            hPrune.storage.set(k, { ...v });
          }
          const origRead = hPrune.nk.storageRead;
          let readBatches = 0;
          hPrune.nk.storageRead = (reqs) => {
            readBatches++;
            return origRead(reqs);
          };
          try {
            const res = pruneOrphanAndExpiredReplays(hPrune.nk, fakeNowMs, {
              maxAgeMs: 60_000,
              maxDeletes: 100,
              maxScanPages: 5,
            });
            if (
              res.deletedOrphans !== 60 ||
              res.deletedExpired !== 40 ||
              res.deletedReplays !== 100 ||
              readBatches > 4
            ) {
              throw new Error(
                `Unexpected B5q result: orphans=${res.deletedOrphans}, expired=${res.deletedExpired}, readBatches=${readBatches}`,
              );
            }
          } finally {
            hPrune.nk.storageRead = origRead;
          }
        };
      }),
    },
  ];

  await runPerfSuite("nakama-server", cases);
}

await main();
