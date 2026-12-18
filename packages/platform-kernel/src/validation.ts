import {
  decodeBoundedJson,
  validateBoundedJsonValue,
  hasOwn,
  MAX_INPUT_BYTES,
  isFiniteNumber,
  isIdentifier,
  isPlainObject,
  isSafeNonNegativeInt,
} from "./json.js";
import {
  fail,
  ok,
  type CardCatalog,
  type DeckSubmission,
  type DeckValidationErrorCode,
  type FormatPolicy,
  type Outcome,
} from "./types.js";
import { PLATFORM_PROTOCOL_VERSION } from "./game-module.js";

export type WireIntentEnvelope = {
  protocolVersion: typeof PLATFORM_PROTOCOL_VERSION;
  matchId: string;
  requestId: string;
  expectedRevision: number;
  actingSeat?: number;
  concede?: boolean;
  intent?: Record<string, unknown>;
};

export type ValidationErrorCode =
  | "INVALID_JSON"
  | "INPUT_LIMIT"
  | "INVALID_REQUEST"
  | "PROTOCOL_VERSION_MISMATCH";

export function parseWireIntentEnvelope(
  raw: string | unknown,
):
  | { ok: true; value: WireIntentEnvelope }
  | { ok: false; code: ValidationErrorCode; message: string } {
  let obj: unknown = raw;
  if (typeof raw === "string") {
    const decoded = decodeBoundedJson(raw);
    if (!decoded.ok) {
      return {
        ok: false,
        code: decoded.code,
        message: "Failed to decode JSON envelope",
      };
    }
    obj = decoded.value;
  } else {
    const res = validateBoundedJsonValue(
      raw,
      undefined,
      undefined,
      MAX_INPUT_BYTES,
    );
    if (!res.ok) {
      return {
        ok: false,
        code: res.code,
        message:
          res.code === "INPUT_LIMIT"
            ? "Envelope too large"
            : "Invalid JSON envelope",
      };
    }
  }
  if (!isPlainObject(obj)) {
    return {
      ok: false,
      code: "INVALID_REQUEST",
      message: "Envelope must be an object",
    };
  }
  if (obj.protocolVersion !== PLATFORM_PROTOCOL_VERSION) {
    return {
      ok: false,
      code: "PROTOCOL_VERSION_MISMATCH",
      message: `Expected protocolVersion ${PLATFORM_PROTOCOL_VERSION}`,
    };
  }
  if (!isIdentifier(obj.matchId) || !isIdentifier(obj.requestId)) {
    return {
      ok: false,
      code: "INVALID_REQUEST",
      message: "matchId and requestId must be valid identifiers",
    };
  }
  if (!isSafeNonNegativeInt(obj.expectedRevision)) {
    return {
      ok: false,
      code: "INVALID_REQUEST",
      message: "expectedRevision must be a non-negative integer",
    };
  }
  if (obj.actingSeat !== undefined && !isSafeNonNegativeInt(obj.actingSeat)) {
    return {
      ok: false,
      code: "INVALID_REQUEST",
      message: "actingSeat must be a non-negative integer",
    };
  }
  if (obj.concede !== undefined && typeof obj.concede !== "boolean") {
    return {
      ok: false,
      code: "INVALID_REQUEST",
      message: "concede must be a boolean",
    };
  }
  if (obj.intent !== undefined && !isPlainObject(obj.intent)) {
    return {
      ok: false,
      code: "INVALID_REQUEST",
      message: "intent must be an object",
    };
  }
  if (!obj.concede && !isPlainObject(obj.intent)) {
    return {
      ok: false,
      code: "INVALID_REQUEST",
      message: "intent object is required unless conceding",
    };
  }
  const envelope: WireIntentEnvelope = {
    protocolVersion: PLATFORM_PROTOCOL_VERSION,
    matchId: obj.matchId,
    requestId: obj.requestId,
    expectedRevision: obj.expectedRevision,
  };
  if (obj.actingSeat !== undefined) envelope.actingSeat = obj.actingSeat;
  if (obj.concede === true) envelope.concede = true;
  if (isPlainObject(obj.intent)) envelope.intent = obj.intent;
  return { ok: true, value: envelope };
}

/**
 * Standard format-driven deck validation: checks section sizes, allowed types,
 * max copies per card, format banlist overrides, and color constraints.
 */
export function validateDeckAgainstFormat(
  deck: DeckSubmission,
  format: FormatPolicy,
  catalog: CardCatalog,
): Outcome<true, DeckValidationErrorCode> {
  if (!isPlainObject(deck) || !isPlainObject(deck.sections)) {
    return fail("INVALID_DECK", "Deck must contain a sections map");
  }
  if (
    !isPlainObject(format) ||
    !isPlainObject(format.deckRules) ||
    !Array.isArray(format.deckRules.sections)
  ) {
    return fail("INVALID_DECK", "Format must specify valid deckRules");
  }
  if (!isPlainObject(catalog) || !isPlainObject(catalog.cards)) {
    return fail("INVALID_DECK", "Catalog must contain a cards map");
  }
  if (format.banlist !== undefined && !isPlainObject(format.banlist)) {
    return fail(
      "INVALID_DECK",
      `Format '${String(format.formatId ?? "")}' has invalid banlist`,
    );
  }
  const banlist = isPlainObject(format.banlist) ? format.banlist : undefined;
  const rules = format.deckRules;
  if (
    (rules.minColors !== undefined && !isSafeNonNegativeInt(rules.minColors)) ||
    (rules.maxColors !== undefined && !isSafeNonNegativeInt(rules.maxColors)) ||
    (rules.minColors !== undefined &&
      rules.maxColors !== undefined &&
      rules.minColors > rules.maxColors)
  ) {
    return fail(
      "COLOR_COUNT_INVALID",
      `Format color bounds invalid (${String(rules.minColors ?? 0)}..${String(rules.maxColors ?? "unbounded")})`,
    );
  }
  const globalColors: Record<string, true> = Object.create(null);
  let colorCount = 0;
  let colorSection = rules.sections[0]?.sectionId;
  for (let s = 0; s < rules.sections.length; s++) {
    if (rules.sections[s]!.sectionId === "main") {
      colorSection = "main";
      break;
    }
  }

  const knownSectionIds: Record<string, true> = Object.create(null);
  for (let i = 0; i < rules.sections.length; i++) {
    const spec = rules.sections[i];
    if (
      !isPlainObject(spec) ||
      typeof spec.sectionId !== "string" ||
      spec.sectionId.length === 0 ||
      !Array.isArray(spec.allowedCardTypes)
    ) {
      return fail(
        "INVALID_DECK",
        `Format section spec at index ${i} is malformed`,
      );
    }
    knownSectionIds[spec.sectionId] = true;
    const cards = hasOwn(deck.sections, spec.sectionId)
      ? deck.sections[spec.sectionId]
      : undefined;
    if (!Array.isArray(cards)) {
      return fail(
        "MISSING_SECTION",
        `Missing deck section '${spec.sectionId}'`,
        `/sections/${spec.sectionId}`,
      );
    }
    if (
      !isSafeNonNegativeInt(spec.minCards) ||
      !isSafeNonNegativeInt(spec.maxCards) ||
      spec.minCards > spec.maxCards
    ) {
      return fail(
        "SECTION_SIZE_INVALID",
        `Section '${spec.sectionId}' has invalid bounds ${String(spec.minCards)}..${String(spec.maxCards)}`,
        `/sections/${spec.sectionId}`,
      );
    }
    if (cards.length < spec.minCards || cards.length > spec.maxCards) {
      return fail(
        "SECTION_SIZE_INVALID",
        `Section '${spec.sectionId}' requires ${spec.minCards}..${spec.maxCards} cards, got ${cards.length}`,
        `/sections/${spec.sectionId}`,
      );
    }
    if (!isSafeNonNegativeInt(spec.maxCopiesPerCard)) {
      return fail(
        "INVALID_DECK",
        `Format section '${spec.sectionId}' has invalid maxCopiesPerCard`,
        `/sections/${spec.sectionId}`,
      );
    }
    const copies: Record<string, number> = Object.create(null);
    for (let j = 0; j < cards.length; j++) {
      const cardId = cards[j];
      if (!isIdentifier(cardId)) {
        return fail(
          "INVALID_CARD_ID",
          "Card ID must be a valid non-empty identifier",
          `/sections/${spec.sectionId}/${j}`,
        );
      }
      const meta = hasOwn(catalog.cards, cardId)
        ? catalog.cards[cardId]
        : undefined;
      if (!meta) {
        return fail(
          "UNKNOWN_CARD",
          `Unknown card '${cardId}' in catalog '${catalog.packId}'`,
          `/sections/${spec.sectionId}/${j}`,
        );
      }
      if (
        spec.allowedCardTypes.length > 0 &&
        spec.allowedCardTypes.indexOf(meta.cardType) < 0
      ) {
        return fail(
          "DISALLOWED_CARD_TYPE",
          `Card '${cardId}' of type '${meta.cardType}' is not allowed in '${spec.sectionId}'`,
          `/sections/${spec.sectionId}/${j}`,
        );
      }
      const nextCount = (copies[cardId] ?? 0) + 1;
      copies[cardId] = nextCount;
      const banLimit =
        banlist && hasOwn(banlist, cardId) ? banlist[cardId] : undefined;
      if (
        banLimit !== undefined &&
        (!isFiniteNumber(banLimit) ||
          Math.floor(banLimit) !== banLimit ||
          Math.abs(banLimit) > 9007199254740991)
      ) {
        return fail(
          "INVALID_DECK",
          `Format '${format.formatId}' has invalid banlist limit for '${cardId}'`,
          `/sections/${spec.sectionId}/${j}`,
        );
      }
      const maxAllowed =
        banLimit !== undefined
          ? Math.min(Math.floor(banLimit), spec.maxCopiesPerCard)
          : spec.maxCopiesPerCard;
      if (maxAllowed <= 0) {
        return fail(
          "BANNED_CARD",
          `Card '${cardId}' is banned in format '${format.formatId}'`,
          `/sections/${spec.sectionId}/${j}`,
        );
      }
      if (nextCount > maxAllowed) {
        return fail(
          "COPY_LIMIT_EXCEEDED",
          `Card '${cardId}' exceeds limit of ${maxAllowed} copies`,
          `/sections/${spec.sectionId}/${j}`,
        );
      }
      if (spec.sectionId === colorSection) {
        for (let c = 0; c < meta.colors.length; c++) {
          const color = meta.colors[c]!;
          if (color !== "colorless" && !globalColors[color]) {
            globalColors[color] = true;
            colorCount++;
          }
        }
      }
    }
  }

  for (const extraSection in deck.sections) {
    if (
      Object.prototype.hasOwnProperty.call(deck.sections, extraSection) &&
      !knownSectionIds[extraSection]
    ) {
      return fail(
        "INVALID_DECK",
        `Unknown deck section '${extraSection}'`,
        `/sections/${extraSection}`,
      );
    }
  }

  if (rules.minColors !== undefined && colorCount < rules.minColors) {
    return fail(
      "COLOR_COUNT_INVALID",
      `Deck uses ${colorCount} colors; minimum is ${rules.minColors}`,
    );
  }
  if (rules.maxColors !== undefined && colorCount > rules.maxColors) {
    return fail(
      "COLOR_COUNT_INVALID",
      `Deck uses ${colorCount} colors; maximum is ${rules.maxColors}`,
    );
  }
  return ok(true);
}
