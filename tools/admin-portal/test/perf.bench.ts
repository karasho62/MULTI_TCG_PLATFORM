import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  CardMetadata,
  DeckSubmission,
  PackManifest,
} from "@tcg/platform-kernel";
import {
  parseBenchCliOptions,
  runPerfSuite,
  type BenchCaseSpec,
} from "../../../packages/platform-kernel/test/perf-harness.js";
import {
  compilePackCards,
  exportAgentBatch,
  getDraftCardViewsPaged,
  importAgentBatch,
  upsertCardDraft,
} from "../server/authoring-service.js";
import {
  computeCardSourceDigest,
  computeDistFreshness,
  filterPackCardLazyEntries,
  findPackCardMetadata,
  getPackDetail,
  loadPackCardLazyEntries,
  readPackManifest,
  updatePackCard,
  validateDeckForPack,
} from "../server/pack-service.js";
import type { AuthoringStore, DiscoveredPack } from "../server/studio-types.js";
import { WorkspaceRegistry } from "../server/workspace-registry.js";

function buildSyntheticStressPack(options: {
  dir: string;
  packId: string;
  cardCount: number;
  filesCount: number;
  withDrafts: boolean;
}): {
  pack: DiscoveredPack;
  manifest: PackManifest;
  cardIds: string[];
  legalDeck: DeckSubmission;
} {
  fs.mkdirSync(path.join(options.dir, "cards"), { recursive: true });
  fs.mkdirSync(path.join(options.dir, "src"), { recursive: true });
  fs.mkdirSync(path.join(options.dir, "authoring"), { recursive: true });

  const perFile = Math.ceil(options.cardCount / options.filesCount);
  const cardFiles: string[] = [];
  const cardIds: string[] = [];
  const colors = ["red", "blue", "green", "amber"];
  const cardTypes = ["unit", "command", "resource"];

  const drafts: AuthoringStore["drafts"] = {};

  for (let f = 0; f < options.filesCount; f++) {
    const startIdx = f * perFile;
    if (startIdx >= options.cardCount) break;
    const endIdx = Math.min(options.cardCount, startIdx + perFile);
    const relFile = `cards/set-${f}.json`;
    cardFiles.push(relFile);

    const fileCards: CardMetadata[] = [];
    for (let i = startIdx; i < endIdx; i++) {
      const cardId = `SYN-${String(i).padStart(5, "0")}`;
      const setId = `S${f}`;
      const color = colors[i % colors.length]!;
      const cardType = cardTypes[i % cardTypes.length]!;
      const card: CardMetadata = {
        cardId,
        setId,
        name: { en: `Synthetic Unit ${i}`, ja: `合成カード ${i}` },
        cardType,
        colors: [color],
        cost: i % 6,
        stats: { attack: (i % 5) + 1, defense: (i % 4) + 1 },
        traits: [`Trait${i % 12}`],
        keywords: i % 3 === 0 ? ["Swift"] : [],
        text: {
          en: `Synthetic benchmark ability marker-${i % 97}: draw 1 card.`,
        },
        artKey: cardId,
      };
      fileCards.push(card);
      cardIds.push(cardId);

      if (options.withDrafts) {
        drafts[cardId] = {
          cardId,
          setId,
          status: i % 5 === 0 ? "verified" : "draft",
          engineMode: "declarative",
          sourceDigest: computeCardSourceDigest(card),
          declarativeSpec: { trigger: "onPlay", draw: 1 },
          scriptSnippet: "",
          unparsedClauses: [],
          manualOverrides: { lockedFields: [] },
          pendingProposals: [],
        };
      }
    }

    fs.writeFileSync(
      path.join(options.dir, relFile),
      JSON.stringify(fileCards),
    );
  }

  const legalDeck: DeckSubmission = {
    sections: {
      main: cardIds
        .slice(0, 10)
        .flatMap((cardId) => [cardId, cardId, cardId, cardId]),
    },
  };

  const manifest: PackManifest = {
    schema: "tcg-pack-manifest-1",
    packId: options.packId,
    packVersion: "0.1.0",
    engineCompat: {
      protocolVersion: "tcg-platform-v1",
      minSdkVersion: "0.1.0",
    },
    name: { en: `Benchmark Pack (${options.packId})` },
    locales: ["en", "ja"],
    defaultLocale: "en",
    rulesEntry: "src/rules.ts",
    boardFile: "board.json",
    cardFiles,
    formats: [
      {
        formatId: "standard",
        name: { en: "Standard" },
        seatCount: 2,
        turnSchedule: "alternating_seat",
        roomKind: "single_table",
        deckRules: {
          sections: [
            {
              sectionId: "main",
              label: { en: "Main Deck" },
              minCards: 40,
              maxCards: 60,
              maxCopiesPerCard: 4,
              allowedCardTypes: ["unit", "command", "resource"],
            },
          ],
        },
        banlist: {},
      },
    ],
    presets: [
      {
        id: "preset-bench",
        name: { en: "Bench Preset" },
        colors: ["red"],
        formatIds: ["standard"],
        deck: legalDeck,
      },
    ],
  };

  fs.writeFileSync(
    path.join(options.dir, "manifest.json"),
    JSON.stringify(manifest),
  );
  fs.writeFileSync(
    path.join(options.dir, "board.json"),
    JSON.stringify({
      layoutMode: "1v1",
      cardZones: [],
    }),
  );
  fs.writeFileSync(
    path.join(options.dir, "src", "rules.ts"),
    "export const rules = {};\n",
  );
  fs.writeFileSync(
    path.join(options.dir, "studio.config.json"),
    JSON.stringify({
      schema: "tcg-pack-studio-1",
      packId: options.packId,
    }),
  );

  if (options.withDrafts) {
    const store: AuthoringStore = {
      schema: "tcg-authoring-drafts-1",
      packId: options.packId,
      updatedAt: "2026-01-01T00:00:00.000Z",
      revision: 1,
      drafts,
    };
    fs.writeFileSync(
      path.join(options.dir, "authoring", "drafts.json"),
      JSON.stringify(store),
    );
  }

  const pack: DiscoveredPack = {
    packId: options.packId,
    source: "mounted",
    packDir: options.dir,
    manifestPath: path.join(options.dir, "manifest.json"),
    studioConfig: {
      schema: "tcg-pack-studio-1",
      packId: options.packId,
    },
  };

  return { pack, manifest, cardIds, legalDeck };
}

async function main() {
  const opts = parseBenchCliOptions();
  if (opts.skip) {
    await runPerfSuite("admin-portal", []);
    return;
  }

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "tcg-studio-bench-"));
  try {
    const registry = new WorkspaceRegistry({
      platformRoot: tmpRoot,
      externalPacksRoot: path.join(tmpRoot, "external"),
      settingsFile: path.join(tmpRoot, ".studio.bench.json"),
    });

    type StressFixture = ReturnType<typeof buildSyntheticStressPack>;
    let stress20kCache: StressFixture | undefined;
    let coldCopiesCache: DiscoveredPack[] | undefined;
    let stalePrepared = false;
    let stress2kCache: StressFixture | undefined;

    const getStress20k = (): StressFixture => {
      if (!stress20kCache) {
        stress20kCache = buildSyntheticStressPack({
          dir: path.join(tmpRoot, "pack-20k"),
          packId: "bench-20k",
          cardCount: 20_000,
          filesCount: 10,
          withDrafts: true,
        });
      }
      return stress20kCache;
    };

    const getColdCopies = (): DiscoveredPack[] => {
      if (!coldCopiesCache) {
        const s20k = getStress20k();
        coldCopiesCache = [];
        for (let i = 0; i < 4; i++) {
          const cDir = path.join(tmpRoot, `pack-20k-cold-${i}`);
          fs.cpSync(s20k.pack.packDir, cDir, { recursive: true });
          coldCopiesCache.push({
            ...s20k.pack,
            packDir: cDir,
            manifestPath: path.join(cDir, "manifest.json"),
          });
        }
      }
      return coldCopiesCache;
    };

    const getStress2k = (): StressFixture => {
      if (!stress2kCache) {
        stress2kCache = buildSyntheticStressPack({
          dir: path.join(tmpRoot, "pack-2k"),
          packId: "bench-2k",
          cardCount: 2_000,
          filesCount: 4,
          withDrafts: false,
        });
      }
      return stress2kCache;
    };

    let coldCopyIdx = 0;
    let upsertCounter = 0;
    const searchTargets = [
      "marker-13",
      "marker-42",
      "marker-77",
      "synthetic unit 19999",
      "syn-05000",
      "syn-12345",
      "syn-19000",
      "marker-0",
      "marker-96",
      "syn-00001",
    ];
    const lookupIds = [
      "SYN-00001",
      "SYN-02500",
      "SYN-05000",
      "SYN-07500",
      "SYN-10000",
      "SYN-12500",
      "SYN-15000",
      "SYN-17500",
      "SYN-19000",
      "SYN-19999",
    ];

    const cases: BenchCaseSpec[] = [
      {
        id: "B3a-cold-index",
        name: "20k-card cold lazy card index load",
        softWarnMs: 200,
        hardFailMs: 400,
        warmupRuns: 1,
        samples: 3,
        fn: () => {
          const copies = getColdCopies();
          loadPackCardLazyEntries(copies[coldCopyIdx++ % copies.length]!);
        },
      },
      {
        id: "B3a-search-and-lookup",
        name: "20k-card 10x search + 10x findPackCardMetadata",
        softWarnMs: 8,
        hardFailMs: 15,
        warmupRuns: 2,
        samples: 5,
        fn: () => {
          const s20k = getStress20k();
          for (const q of searchTargets) {
            filterPackCardLazyEntries(s20k.pack, { q });
          }
          for (const id of lookupIds) {
            findPackCardMetadata(s20k.pack, s20k.manifest, id);
          }
        },
      },
      {
        id: "B3b-upsert-draft",
        name: "20k-draft single-card upsertCardDraft",
        softWarnMs: 20,
        hardFailMs: 50,
        warmupRuns: 2,
        samples: 5,
        fn: async () => {
          const s20k = getStress20k();
          const cardId = s20k.cardIds[upsertCounter++ % 100]!;
          await upsertCardDraft(s20k.pack, cardId, {
            status: "verified",
            scriptSnippet: `export const card_${upsertCounter} = true;`,
          });
        },
      },
      {
        id: "B3b-compile-20k",
        name: "20k-draft fallback compilePackCards",
        softWarnMs: 300,
        hardFailMs: 600,
        warmupRuns: 1,
        samples: 3,
        fn: async () => {
          const s20k = getStress20k();
          await compilePackCards(s20k.pack, registry, {});
        },
      },
      {
        id: "B3b-stale-filter-20k",
        name: "20k-draft warm flag=stale filter",
        softWarnMs: 15,
        hardFailMs: 40,
        warmupRuns: 2,
        samples: 10,
        fn: async () => {
          const s20k = getStress20k();
          if (!stalePrepared) {
            for (let sIdx = 0; sIdx < 20; sIdx++) {
              await updatePackCard(s20k.pack, s20k.cardIds[sIdx]!, { cost: 9 });
            }
            stalePrepared = true;
          }
          const res = getDraftCardViewsPaged(s20k.pack, {
            flag: "stale",
            offset: 0,
            limit: 50,
          });
          if (res.filteredTotal < 20) {
            throw new Error(
              `Expected >= 20 stale cards, got ${res.filteredTotal}`,
            );
          }
        },
      },
      {
        id: "B3b-import-batch-small-on-20k",
        name: "20k-pack targeted 2-card importAgentBatch",
        softWarnMs: 25,
        hardFailMs: 60,
        warmupRuns: 2,
        samples: 5,
        fn: async () => {
          const s20k = getStress20k();
          const smallImportItems = s20k.cardIds.slice(0, 2).map((cardId) => ({
            cardId,
            engineMode: "declarative" as const,
            status: "needs_review" as const,
            declarativeSpec: { trigger: "onPlay", bench: true },
          }));
          await importAgentBatch(s20k.pack, { items: smallImportItems });
        },
      },
      {
        id: "B3b-export-batch-20k",
        name: "20k-pack >500-item compact exportAgentBatch",
        softWarnMs: 120,
        hardFailMs: 300,
        warmupRuns: 1,
        samples: 3,
        fn: () => {
          const s20k = getStress20k();
          exportAgentBatch(s20k.pack, {
            cardIds: s20k.cardIds.slice(0, 1000),
          });
        },
      },
      {
        id: "B4c-pack-detail",
        name: "2k-card warm getPackDetail",
        softWarnMs: 2,
        hardFailMs: 5,
        warmupRuns: 3,
        samples: 10,
        fn: () => {
          getPackDetail(getStress2k().pack, registry);
        },
      },
      {
        id: "B4c-dist-freshness-warm",
        name: "2k-card warm computeDistFreshness",
        softWarnMs: 2,
        hardFailMs: 5,
        warmupRuns: 3,
        samples: 20,
        fn: () => {
          const s2k = getStress2k();
          computeDistFreshness(s2k.pack, readPackManifest(s2k.pack));
        },
      },
      {
        id: "B4c-validate-deck-100x",
        name: "2k-card 100x validateDeckForPack",
        softWarnMs: 20,
        hardFailMs: 40,
        warmupRuns: 2,
        samples: 5,
        fn: () => {
          const s2k = getStress2k();
          for (let i = 0; i < 100; i++) {
            validateDeckForPack(s2k.pack, "standard", s2k.legalDeck);
          }
        },
      },
    ];

    await runPerfSuite("admin-portal", cases);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

await main();
