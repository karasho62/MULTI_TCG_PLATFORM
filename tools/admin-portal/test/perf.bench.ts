import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import type {
  CardMetadata,
  DeckSubmission,
  PackManifest,
} from "@tcg/platform-kernel";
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

interface BenchCaseResult {
  id: string;
  description: string;
  samplesMs: number[];
  p50Ms: number;
  p95Ms: number;
  softWarnMs: number;
  hardFailMs: number;
  status: "pass" | "warn" | "fail";
}

function parseCliArgs(argv: string[]) {
  let skip =
    process.env.SKIP_PERF_BENCH === "1" ||
    process.env.SKIP_PERF_BENCH === "true";
  let json = false;
  let strict = false;
  for (const arg of argv) {
    if (arg === "--skip") skip = true;
    else if (arg === "--json") json = true;
    else if (arg === "--strict") strict = true;
  }
  const rawMult = Number(process.env.PERF_BUDGET_MULTIPLIER ?? "1");
  const multiplier = Number.isFinite(rawMult) && rawMult > 0 ? rawMult : 1;
  return { skip, json, strict, multiplier };
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(
    sorted.length - 1,
    Math.max(0, Math.floor((sorted.length - 1) * p)),
  );
  return sorted[idx]!;
}

async function measureBenchCase(options: {
  id: string;
  description: string;
  softWarnMs: number;
  hardFailMs: number;
  multiplier: number;
  strict: boolean;
  warmup: number;
  iterations: number;
  run: (iteration: number) => void | Promise<void>;
}): Promise<BenchCaseResult> {
  for (let w = 0; w < options.warmup; w++) {
    await options.run(w);
  }
  globalThis.gc?.();

  const samplesMs: number[] = [];
  for (let i = 0; i < options.iterations; i++) {
    const start = performance.now();
    await options.run(i);
    samplesMs.push(Number((performance.now() - start).toFixed(3)));
  }

  const sorted = samplesMs.slice().sort((a, b) => a - b);
  const p50Ms = percentile(sorted, 0.5);
  const p95Ms = percentile(sorted, 0.95);
  const warnLimit = options.softWarnMs * options.multiplier;
  const failLimit = options.hardFailMs * options.multiplier;

  let status: "pass" | "warn" | "fail" = "pass";
  if (p50Ms > failLimit || (options.strict && p50Ms > warnLimit)) {
    status = "fail";
  } else if (p50Ms > warnLimit) {
    status = "warn";
  }

  return {
    id: options.id,
    description: options.description,
    samplesMs,
    p50Ms,
    p95Ms,
    softWarnMs: options.softWarnMs,
    hardFailMs: options.hardFailMs,
    status,
  };
}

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
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.skip) {
    const skipped = { skipped: true, reason: "SKIP_PERF_BENCH/--skip" };
    console.log(
      opts.json ? JSON.stringify(skipped) : "[bench] skipped admin-portal",
    );
    return;
  }

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "tcg-studio-bench-"));
  const results: BenchCaseResult[] = [];

  try {
    const registry = new WorkspaceRegistry({
      platformRoot: tmpRoot,
      externalPacksRoot: path.join(tmpRoot, "external"),
      settingsFile: path.join(tmpRoot, ".studio.bench.json"),
    });

    // B3a + B3b: 20,000-card / 20,000-draft synthetic pack
    const dir20k = path.join(tmpRoot, "pack-20k");
    const stress20k = buildSyntheticStressPack({
      dir: dir20k,
      packId: "bench-20k",
      cardCount: 20_000,
      filesCount: 10,
      withDrafts: true,
    });

    // Measure B3a cold index on a fresh uncached pack directory per iteration
    let coldCopyIdx = 0;
    const coldCopies: DiscoveredPack[] = [];
    for (let i = 0; i < 4; i++) {
      const cDir = path.join(tmpRoot, `pack-20k-cold-${i}`);
      fs.cpSync(dir20k, cDir, { recursive: true });
      coldCopies.push({
        ...stress20k.pack,
        packDir: cDir,
        manifestPath: path.join(cDir, "manifest.json"),
      });
    }

    results.push(
      await measureBenchCase({
        id: "B3a-cold-index",
        description: "20k-card cold lazy card index load",
        softWarnMs: 200,
        hardFailMs: 400,
        multiplier: opts.multiplier,
        strict: opts.strict,
        warmup: 1,
        iterations: 3,
        run: () => {
          const target = coldCopies[coldCopyIdx++ % coldCopies.length]!;
          loadPackCardLazyEntries(target);
        },
      }),
    );

    // Warm search haystacks + O(1) lookup on 20k pack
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
    results.push(
      await measureBenchCase({
        id: "B3a-search-and-lookup",
        description: "20k-card 10x search + 10x findPackCardMetadata",
        softWarnMs: 8,
        hardFailMs: 15,
        multiplier: opts.multiplier,
        strict: opts.strict,
        warmup: 2,
        iterations: 5,
        run: () => {
          for (const q of searchTargets) {
            filterPackCardLazyEntries(stress20k.pack, { q });
          }
          for (const id of lookupIds) {
            findPackCardMetadata(stress20k.pack, stress20k.manifest, id);
          }
        },
      }),
    );

    // B3b single-card draft upsert on 20k-draft store
    let upsertCounter = 0;
    results.push(
      await measureBenchCase({
        id: "B3b-upsert-draft",
        description: "20k-draft single-card upsertCardDraft",
        softWarnMs: 20,
        hardFailMs: 50,
        multiplier: opts.multiplier,
        strict: opts.strict,
        warmup: 2,
        iterations: 5,
        run: async () => {
          const cardId = stress20k.cardIds[upsertCounter++ % 100]!;
          await upsertCardDraft(stress20k.pack, cardId, {
            status: "verified",
            scriptSnippet: `export const card_${upsertCounter} = true;`,
          });
        },
      }),
    );

    // B3b fallback compile across 20k drafts
    results.push(
      await measureBenchCase({
        id: "B3b-compile-20k",
        description: "20k-draft fallback compilePackCards",
        softWarnMs: 300,
        hardFailMs: 600,
        multiplier: opts.multiplier,
        strict: opts.strict,
        warmup: 1,
        iterations: 3,
        run: async () => {
          await compilePackCards(stress20k.pack, registry, {});
        },
      }),
    );

    // B3b warm flag=stale filter across 20k drafts (cached staleCardIds)
    for (let sIdx = 0; sIdx < 20; sIdx++) {
      await updatePackCard(stress20k.pack, stress20k.cardIds[sIdx]!, {
        cost: 9,
      });
    }
    results.push(
      await measureBenchCase({
        id: "B3b-stale-filter-20k",
        description: "20k-draft warm flag=stale filter",
        softWarnMs: 15,
        hardFailMs: 40,
        multiplier: opts.multiplier,
        strict: opts.strict,
        warmup: 2,
        iterations: 10,
        run: () => {
          const res = getDraftCardViewsPaged(stress20k.pack, {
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
      }),
    );

    const smallImportItems = stress20k.cardIds.slice(0, 2).map((cardId) => ({
      cardId,
      engineMode: "declarative" as const,
      status: "needs_review" as const,
      declarativeSpec: { trigger: "onPlay", bench: true },
    }));
    results.push(
      await measureBenchCase({
        id: "B3b-import-batch-small-on-20k",
        description: "20k-pack targeted 2-card importAgentBatch",
        softWarnMs: 25,
        hardFailMs: 60,
        multiplier: opts.multiplier,
        strict: opts.strict,
        warmup: 2,
        iterations: 5,
        run: async () => {
          await importAgentBatch(stress20k.pack, { items: smallImportItems });
        },
      }),
    );

    const exportSliceIds = stress20k.cardIds.slice(0, 1000);
    results.push(
      await measureBenchCase({
        id: "B3b-export-batch-20k",
        description: "20k-pack >500-item compact exportAgentBatch",
        softWarnMs: 120,
        hardFailMs: 300,
        multiplier: opts.multiplier,
        strict: opts.strict,
        warmup: 1,
        iterations: 3,
        run: () => {
          exportAgentBatch(stress20k.pack, { cardIds: exportSliceIds });
        },
      }),
    );

    // B4c: 2,000-card warm getPackDetail + 100x validateDeckForPack
    const dir2k = path.join(tmpRoot, "pack-2k");
    const stress2k = buildSyntheticStressPack({
      dir: dir2k,
      packId: "bench-2k",
      cardCount: 2_000,
      filesCount: 4,
      withDrafts: false,
    });

    results.push(
      await measureBenchCase({
        id: "B4c-pack-detail",
        description: "2k-card warm getPackDetail",
        softWarnMs: 2,
        hardFailMs: 5,
        multiplier: opts.multiplier,
        strict: opts.strict,
        warmup: 3,
        iterations: 10,
        run: () => {
          getPackDetail(stress2k.pack, registry);
        },
      }),
    );

    const manifest2k = readPackManifest(stress2k.pack);
    results.push(
      await measureBenchCase({
        id: "B4c-dist-freshness-warm",
        description: "2k-card warm computeDistFreshness",
        softWarnMs: 2,
        hardFailMs: 5,
        multiplier: opts.multiplier,
        strict: opts.strict,
        warmup: 3,
        iterations: 20,
        run: () => {
          computeDistFreshness(stress2k.pack, manifest2k);
        },
      }),
    );

    results.push(
      await measureBenchCase({
        id: "B4c-validate-deck-100x",
        description: "2k-card 100x validateDeckForPack",
        softWarnMs: 20,
        hardFailMs: 40,
        multiplier: opts.multiplier,
        strict: opts.strict,
        warmup: 2,
        iterations: 5,
        run: () => {
          for (let i = 0; i < 100; i++) {
            validateDeckForPack(stress2k.pack, "standard", stress2k.legalDeck);
          }
        },
      }),
    );

    const anyFail = results.some((r) => r.status === "fail");
    if (opts.json) {
      console.log(
        JSON.stringify(
          {
            workspace: "@tcg/admin-portal",
            multiplier: opts.multiplier,
            strict: opts.strict,
            results,
            ok: !anyFail,
          },
          null,
          2,
        ),
      );
    } else {
      console.log("\n[admin-portal perf.bench]");
      for (const r of results) {
        const tag = r.status.toUpperCase();
        console.log(
          `  ${tag} ${r.id}: p50=${r.p50Ms}ms p95=${r.p95Ms}ms (warn=${r.softWarnMs}ms fail=${r.hardFailMs}ms mult=${opts.multiplier}) - ${r.description}`,
        );
      }
    }

    if (anyFail) {
      process.exitCode = 1;
    }
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

await main();
