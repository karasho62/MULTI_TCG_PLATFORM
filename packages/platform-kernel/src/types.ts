import {
  hasOwn,
  isPlainObject,
  isIdentifier,
  isSafeNonNegativeInt,
} from "./json.js";
import { clone, contentDigest } from "./facilities.js";
import type { AuthorityErrorCode } from "./authority.js";

export type DeckValidationErrorCode =
  | "INVALID_DECK"
  | "MISSING_SECTION"
  | "SECTION_SIZE_INVALID"
  | "INVALID_CARD_ID"
  | "UNKNOWN_CARD"
  | "DISALLOWED_CARD_TYPE"
  | "BANNED_CARD"
  | "COPY_LIMIT_EXCEEDED"
  | "COLOR_COUNT_INVALID";

export type ReplayErrorCode =
  "INVALID_REPLAY_PARAMS" | "REPLAY_MISMATCH" | "REPLAY_DIVERGENCE";

export type SeatRingErrorCode = "INVALID_SEAT_RING";

export type KernelErrorCode =
  | AuthorityErrorCode
  | DeckValidationErrorCode
  | ReplayErrorCode
  | SeatRingErrorCode;

export type DiagnosticError<TCode extends string = string> = {
  code: TCode;
  message: string;
  path?: string;
};

export type Outcome<T, TCode extends string = string> =
  { ok: true; value: T } | { ok: false; errors: DiagnosticError<TCode>[] };

export function ok<T, TCode extends string = string>(
  value: T,
): Outcome<T, TCode> {
  return { ok: true, value };
}

export function fail<TCode extends string = string>(
  code: TCode,
  message: string,
  path?: string,
): Outcome<never, TCode> {
  return {
    ok: false,
    errors:
      path !== undefined ? [{ code, message, path }] : [{ code, message }],
  };
}

/** Localization priority: English primary, Japanese secondary, Chinese tertiary. */
export type LocaleCode = "en" | "ja" | "zh";
export const LOCALE_PRIORITY: readonly LocaleCode[] = ["en", "ja", "zh"];

export type LocalizedText = {
  en: string;
  ja?: string;
  zh?: string;
};

export function resolveLocalizedText(
  text: LocalizedText | string,
  locale: LocaleCode = "en",
): string {
  if (typeof text === "string") return text;
  if (locale === "ja" && text.ja) return text.ja;
  if (locale === "zh" && text.zh) return text.zh;
  return text.en;
}

/** Zone-change incarnation identity: generation increments on every zone departure. */
export type EntityRef = {
  entityId: string;
  generation: number;
};

export function isEntityRef(value: unknown): value is EntityRef {
  return (
    isPlainObject(value) &&
    isIdentifier(value.entityId) &&
    isSafeNonNegativeInt(value.generation)
  );
}

export function sameEntityRef(a: EntityRef, b: EntityRef): boolean {
  return a.entityId === b.entityId && a.generation === b.generation;
}

export function nextGeneration(ref: EntityRef): EntityRef {
  return { entityId: ref.entityId, generation: ref.generation + 1 };
}

export type CardMetadata = {
  cardId: string;
  setId: string;
  name: LocalizedText;
  cardType: string;
  colors: string[];
  cost?: number;
  level?: number;
  stats: Record<string, number | string>;
  traits: string[];
  keywords: string[];
  text?: LocalizedText;
  artKey?: string;
  altArts?: string[];
  extra?: Record<string, unknown>;
};

/**
 * Canonical SHA-256 provenance digest of printed card facts.
 * Strips `extra.sourceDigest` so storing the digest inside `extra` is idempotent.
 */
export function computeCardSourceDigest(card: CardMetadata): string {
  const extra: Record<string, unknown> = {};
  if (card.extra) {
    for (const k in card.extra) {
      if (
        !Object.prototype.hasOwnProperty.call(card.extra, k) ||
        k === "sourceDigest"
      ) {
        continue;
      }
      const v = card.extra[k];
      if (k === "__proto__") {
        Object.defineProperty(extra, k, {
          value: v,
          enumerable: true,
          writable: true,
          configurable: true,
        });
      } else {
        extra[k] = v;
      }
    }
  }
  return contentDigest({
    cardId: card.cardId,
    setId: card.setId,
    name: card.name,
    cardType: card.cardType,
    colors: card.colors,
    cost: card.cost ?? null,
    level: card.level ?? null,
    stats: card.stats,
    traits: card.traits,
    keywords: card.keywords,
    text: card.text ?? null,
    extra,
  });
}

/** Batch rebalancing / custom format override (natively supports custom/hybrid formats). */
export type CardStatOverride = {
  cost?: number;
  level?: number;
  colors?: string[];
  stats?: Record<string, number | string>;
  traits?: string[];
  keywords?: string[];
  text?: LocalizedText;
  extra?: Record<string, unknown>;
};

export const PACK_CATALOG_SCHEMA = "tcg-card-catalog-1" as const;

export type CardCatalog = {
  schema?: typeof PACK_CATALOG_SCHEMA;
  packId: string;
  packVersion: string;
  cards: Record<string, CardMetadata>;
};

export function applyFormatOverrides(
  catalog: CardCatalog,
  overrides?: Record<string, CardStatOverride>,
): CardCatalog {
  if (!overrides) return catalog;
  const overrideIds = Object.keys(overrides);
  if (overrideIds.length === 0) return catalog;
  const cards: Record<string, CardMetadata> = { ...catalog.cards };
  let changed = false;
  for (let i = 0; i < overrideIds.length; i++) {
    const cardId = overrideIds[i]!;
    if (!hasOwn(cards, cardId)) continue;
    const orig = cards[cardId];
    const patch = overrides[cardId];
    if (!orig || !patch) continue;
    const base = clone(orig);
    changed = true;
    if (patch.cost !== undefined) base.cost = patch.cost;
    if (patch.level !== undefined) base.level = patch.level;
    if (patch.colors !== undefined) base.colors = clone(patch.colors);
    if (patch.traits !== undefined) base.traits = clone(patch.traits);
    if (patch.keywords !== undefined) base.keywords = clone(patch.keywords);
    if (patch.text !== undefined) base.text = clone(patch.text);
    if (patch.stats !== undefined) {
      base.stats = { ...base.stats, ...clone(patch.stats) };
    }
    if (patch.extra !== undefined) {
      const extra = clone(patch.extra);
      delete extra.sourceDigest;
      base.extra = { ...base.extra, ...extra };
    }
    cards[cardId] = base;
  }
  return changed
    ? { packId: catalog.packId, packVersion: catalog.packVersion, cards }
    : catalog;
}

export type DeckSectionSpec = {
  sectionId: string;
  label: LocalizedText;
  minCards: number;
  maxCards: number;
  maxCopiesPerCard: number;
  allowedCardTypes: string[];
};

export type DeckRulesSpec = {
  sections: DeckSectionSpec[];
  maxColors?: number;
  minColors?: number;
  customRuleHint?: LocalizedText;
};

export type DeckSubmission = {
  deckId?: string;
  name?: string;
  sections: Record<string, string[]>;
  cosmetics?: {
    sleeveId?: string;
    playmatId?: string;
    resourceSkinId?: string;
    altArts?: Record<string, string>;
  };
};

export type PresetDeckSpec = {
  id: string;
  name: LocalizedText;
  description?: LocalizedText;
  colors: string[];
  formatIds: string[];
  deck: DeckSubmission;
};

export type TeamConfig = {
  teamId: string;
  seats: number[];
  /** Rightmost / captain seat holding tie-break & phase advance confirmation. */
  leaderSeat: number;
};

export type TurnScheduleMode =
  | "alternating_seat" // 1v1, 3-4P FFA, directional multiplayer
  | "simultaneous_team" // 2v2 / 3v3 simultaneous team phases
  | "n_pattern_team"; // Cross-team alternating turns (A1 -> B1 -> A2 -> B2)

export type RoomKind = "single_table" | "team_series";

export type FormatPolicy = {
  formatId: string;
  name: LocalizedText;
  description?: LocalizedText;
  seatCount: number;
  minSeats?: number;
  teams?: TeamConfig[];
  turnSchedule: TurnScheduleMode;
  roomKind: RoomKind;
  /** Number of parallel 1v1 boards when roomKind === "team_series" (2 for 2on2, 3 for 3on3). */
  parallelBoards?: number;
  deckRules: DeckRulesSpec;
  params?: Record<string, number | string | boolean>;
  /** cardId -> max allowed copies (0 = banned). */
  banlist: Record<string, number>;
  overrides?: Record<string, CardStatOverride>;
};

export type SeatStatus = {
  seatIndex: number;
  playerId: string;
  displayName?: string;
  teamId?: string;
  eliminated: boolean;
};

export type TurnDirection = "clockwise" | "counterclockwise";

export type TurnOwnership = {
  activeSeats: number[];
  activeTeamId?: string;
  turnDirection: TurnDirection;
  prioritySeats: number[];
};

export type SeatSeed = {
  seatIndex: number;
  playerId: string;
  displayName?: string;
  teamId?: string;
  deck: DeckSubmission;
};

export type MatchSeed = {
  matchId: string;
  packId: string;
  packVersion: string;
  formatId: string;
  randomSeed: string;
  seats: SeatSeed[];
};

export type SeatViewer =
  { kind: "seat"; seatIndex: number } | { kind: "spectator" };

export type GameOverSummary = {
  reason: string;
  winningSeats: number[];
  winningTeamId?: string;
  losingSeats: number[];
};
