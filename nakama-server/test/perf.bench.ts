import {
  AuthorityOwner,
  PLATFORM_PROTOCOL_VERSION,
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
import {
  OP_INTENT,
  matchInit,
  matchJoin,
  matchLoop,
  matchTerminate,
} from "../src/match-handler.js";
import {
  clearPackCacheForTests,
  getFormatOrThrow,
  loadPack,
} from "../src/pack-registry.js";
import {
  buildMatchReplayFrames,
  clearReplayCheckpointCacheForTests,
  getRedactedMatchReplay,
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

async function main() {
  const h2k = createMockNakama({ includeDemoElements: false });
  const { deck: deck2k } = register2kSyntheticPack(h2k, "syn-2k", 2000);
  const preloadedB4b = loadPack(h2k.nk, "syn-2k");
  const preloadedB4bFmt = getFormatOrThrow(preloadedB4b, "syn-1v1");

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
  const readyB5cMatches = [0, 1, 2, 3].map((idx) =>
    createInitializedB5cMatch(idx),
  );
  const usedB5cMatches: ReturnType<typeof createInitializedB5cMatch>[] = [];
  let nextB5cIdx = 4;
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
        const m =
          readyB5cMatches.shift() ?? createInitializedB5cMatch(nextB5cIdx++);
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
        for (const m of [...usedB5cMatches, ...readyB5cMatches]) {
          matchTerminate(m.ctx, m.logger, hDemo.nk, m.d, 99, m.init.state, 0);
        }
        usedB5cMatches.length = 0;
        readyB5cMatches.length = 0;
      },
    },
    {
      id: "B5d",
      name: "listUserDecksPage(packId) under 200 mixed-pack decks",
      softWarnMs: 2,
      hardFailMs: 10,
      fn: () => {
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
  ];

  await runPerfSuite("nakama-server", cases);
}

await main();
