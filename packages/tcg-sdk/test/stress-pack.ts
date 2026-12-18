import fs from "node:fs";
import path from "node:path";
import type {
  BoardTopologySpec,
  CardMetadata,
  PackManifest,
} from "@tcg/platform-kernel";
import { PLATFORM_PROTOCOL_VERSION } from "@tcg/platform-kernel";
import { SDK_API_VERSION } from "../src/index.js";

export type StressPackOptions = {
  packDir: string;
  packId?: string;
  cardCount?: number;
  shardCount?: number;
  overrideCount?: number;
  banlistCount?: number;
  writeRules?: boolean;
};

export type GeneratedStressPack = {
  packDir: string;
  packId: string;
  cardCount: number;
  cardFiles: string[];
  manifest: PackManifest;
  board: BoardTopologySpec;
  cards: CardMetadata[];
};

const CARD_TYPES = ["creature", "relic", "spell", "bastion"] as const;
const COLORS = ["crimson", "ivory", "azure", "emerald", "colorless"] as const;
const TRAITS = ["Vanguard", "Arcane", "Bastion", "Swift"] as const;
const KEYWORDS: readonly (readonly string[])[] = [
  ["Guard"],
  ["FirstStrike"],
  ["Repair 1"],
  ["Burst"],
  [],
];

/**
 * Deterministically generates a 100% IP-free synthetic pack (e.g. 2,000 or 20,000 cards)
 * for pack-builder, Nakama pack-load, and Pack Studio catalog benchmarks.
 */
export function generateSyntheticStressPack(
  opts: StressPackOptions,
): GeneratedStressPack {
  const packDir = path.resolve(opts.packDir);
  const packId = opts.packId ?? "stress-pack";
  const cardCount = opts.cardCount ?? 2000;
  const shardCount = Math.max(1, Math.min(cardCount, opts.shardCount ?? 10));
  const overrideCount = Math.min(cardCount, opts.overrideCount ?? 100);
  const banlistCount = Math.min(cardCount, opts.banlistCount ?? 20);

  fs.mkdirSync(path.join(packDir, "cards"), { recursive: true });

  const cards: CardMetadata[] = new Array(cardCount);
  const shards: CardMetadata[][] = Array.from({ length: shardCount }, () => []);

  for (let i = 0; i < cardCount; i++) {
    const num = String(i + 1).padStart(5, "0");
    const shardIdx = i % shardCount;
    const cardType = CARD_TYPES[i % CARD_TYPES.length]!;
    const color = COLORS[i % COLORS.length]!;
    const trait = TRAITS[i % TRAITS.length]!;
    const kw = KEYWORDS[i % KEYWORDS.length]!;
    const card: CardMetadata = {
      cardId: `SYN-${num}`,
      setId: `SET-${shardIdx}`,
      cardType,
      name: {
        en: `Synthetic Card ${num}`,
        ja: `合成カード${num}`,
        zh: `合成卡牌${num}`,
      },
      colors: [color],
      cost: i % 7,
      level: (i % 5) + 1,
      stats:
        cardType === "creature"
          ? { ap: (i % 6) + 1, hp: (i % 5) + 2 }
          : cardType === "bastion"
            ? { ap: 0, hp: 5 }
            : {},
      traits: [trait],
      keywords: kw.slice(),
      text: {
        en: `Synthetic rules text #${num} (${trait}).`,
      },
    };
    cards[i] = card;
    shards[shardIdx]!.push(card);
  }

  const cardFiles: string[] = [];
  for (let s = 0; s < shardCount; s++) {
    const rel = `cards/set-${s}.json`;
    cardFiles.push(rel);
    fs.writeFileSync(
      path.join(packDir, rel),
      JSON.stringify({ cards: shards[s] }),
    );
  }

  const overrides: NonNullable<PackManifest["formats"][number]["overrides"]> =
    {};
  for (let i = 0; i < overrideCount; i++) {
    const card = cards[i]!;
    overrides[card.cardId] = {
      cost: ((card.cost ?? 1) + 1) % 7,
      stats: { ap: 4 },
    };
  }

  const banlist: Record<string, number> = {};
  for (let i = 0; i < banlistCount; i++) {
    const card = cards[cardCount - 1 - i]!;
    banlist[card.cardId] = i % 3;
  }

  const presetMainA = Array.from(
    { length: 20 },
    (_, i) => cards[i % Math.min(8, cardCount)]!.cardId,
  );
  const presetMainB = Array.from(
    { length: 20 },
    (_, i) => cards[(i + 4) % Math.min(12, cardCount)]!.cardId,
  );

  const deckRules: PackManifest["formats"][number]["deckRules"] = {
    sections: [
      {
        sectionId: "main",
        label: { en: "Main Deck", ja: "メイン", zh: "主卡组" },
        minCards: 20,
        maxCards: 60,
        maxCopiesPerCard: 4,
        allowedCardTypes: ["creature", "relic", "spell", "bastion"],
      },
    ],
    minColors: 1,
    maxColors: 5,
  };

  const manifest: PackManifest = {
    schema: "tcg-pack-manifest-1",
    packId,
    packVersion: "1.0.0",
    engineCompat: {
      protocolVersion: PLATFORM_PROTOCOL_VERSION,
      minSdkVersion: SDK_API_VERSION,
    },
    name: {
      en: `Synthetic Stress Pack (${cardCount})`,
      ja: `合成ストレステスト (${cardCount})`,
      zh: `合成压力测试包 (${cardCount})`,
    },
    locales: ["en", "ja", "zh"],
    defaultLocale: "en",
    cardFiles,
    boardFile: "board.json",
    rulesEntry: "rules.ts",
    assetNamespace: packId,
    formats: [
      {
        formatId: "stress-1v1",
        name: { en: "Stress 1v1", ja: "ストレス 1v1", zh: "压力 1v1" },
        seatCount: 2,
        turnSchedule: "alternating_seat",
        roomKind: "single_table",
        deckRules,
        banlist,
        overrides,
      },
      {
        formatId: "stress-ffa",
        name: { en: "Stress FFA", ja: "ストレス FFA", zh: "压力 FFA" },
        seatCount: 4,
        minSeats: 3,
        turnSchedule: "alternating_seat",
        roomKind: "single_table",
        deckRules,
        banlist: {},
      },
    ],
    presets: [
      {
        id: "stress-alpha",
        name: { en: "Alpha", ja: "アルファ", zh: "阿尔法" },
        colors: ["crimson", "ivory"],
        formatIds: ["stress-1v1", "stress-ffa"],
        deck: { sections: { main: presetMainA } },
      },
      {
        id: "stress-beta",
        name: { en: "Beta", ja: "ベータ", zh: "贝塔" },
        colors: ["azure", "emerald"],
        formatIds: ["stress-1v1", "stress-ffa"],
        deck: { sections: { main: presetMainB } },
      },
    ],
  };

  const board: BoardTopologySpec = {
    layoutMode: "1v1",
    cardZones: [
      {
        zoneId: "hand",
        label: { en: "Hand", ja: "手札", zh: "手牌" },
        owner: "seat",
        visibility: "owner_only",
        kind: "fan",
        anchor: "hand",
      },
      {
        zoneId: "battlefield",
        label: { en: "Battlefield", ja: "戦場", zh: "战场" },
        owner: "team",
        visibility: "public",
        kind: "row",
        anchor: "front_row",
        maxSlots: 6,
      },
      {
        zoneId: "deck",
        label: { en: "Deck", ja: "デッキ", zh: "牌库" },
        owner: "seat",
        visibility: "hidden",
        kind: "pile",
        anchor: "deck",
        ordered: true,
      },
      {
        zoneId: "grave",
        label: { en: "Discard", ja: "トラッシュ", zh: "弃牌区" },
        owner: "seat",
        visibility: "public",
        kind: "pile",
        anchor: "trash",
      },
    ],
  };

  fs.writeFileSync(
    path.join(packDir, "manifest.json"),
    JSON.stringify(manifest),
  );
  fs.writeFileSync(path.join(packDir, "board.json"), JSON.stringify(board));
  if (opts.writeRules !== false) {
    fs.writeFileSync(
      path.join(packDir, "rules.ts"),
      `import { SDK_API_VERSION } from "@tcg/sdk";
export default {
  packId: ${JSON.stringify(packId)},
  packVersion: "1.0.0",
  sdkApiVersion: SDK_API_VERSION,
  boardTopology: { layoutMode: "1v1", cardZones: [] },
  validateDeck() { return { ok: true, value: true }; },
  createInitialState() { return { ok: true, value: {} }; },
  dispatch(state) { return { ok: true, value: { state, events: [], gameOver: null } }; },
  projectForSeat() { return {}; },
  queryLegalActions() { return { seatIndex: 0, revision: 0, actions: [], prompt: null, canConcede: false }; },
  extractClockFacts() { return { terminal: false, turnNumber: 1, turnOwnerSeats: [0], decisionSeats: [], turnClockRunning: true, decisionClockRunning: false }; }
};
`,
    );
  }

  return {
    packDir,
    packId,
    cardCount,
    cardFiles,
    manifest,
    board,
    cards,
  };
}
