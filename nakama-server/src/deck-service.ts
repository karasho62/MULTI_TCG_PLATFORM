import {
  isIdentifier,
  isPlainObject,
  type DeckSubmission,
  type DiagnosticError,
} from "@tcg/platform-kernel";
import { getFormatOrThrow, loadPack } from "./pack-registry.js";

const DECK_COLLECTION = "tcg_decks";

export type StoredDeck = {
  deckId: string;
  packId: string;
  formatId: string;
  name: string;
  deck: DeckSubmission;
  legal: boolean;
  validationErrors: DiagnosticError[];
  updatedAtMs: number;
  version?: string;
};

export function saveUserDeck(
  nk: nkruntime.Nakama,
  userId: string,
  input: {
    deckId?: string;
    packId: string;
    formatId: string;
    name?: string;
    expectedVersion?: string;
    deck: DeckSubmission;
  },
): StoredDeck {
  if (typeof input?.packId !== "string" || !input.packId.trim())
    throw new Error("INVALID_PACK_ID");
  if (typeof input.formatId !== "string" || !input.formatId.trim())
    throw new Error("INVALID_FORMAT_ID");
  if (!isPlainObject(input.deck)) throw new Error("INVALID_DECK");
  if (input.name !== undefined && typeof input.name !== "string")
    throw new Error("INVALID_DECK_NAME");
  if (
    input.expectedVersion !== undefined &&
    (typeof input.expectedVersion !== "string" || !input.expectedVersion)
  )
    throw new Error("INVALID_VERSION");
  const pack = loadPack(nk, input.packId);
  const { format, effectiveCatalog } = getFormatOrThrow(pack, input.formatId);
  const deckId =
    input.deckId && isIdentifier(input.deckId, 80)
      ? input.deckId
      : `deck-${nk.uuidv4().slice(0, 12)}`;
  const check = pack.module.validateDeck(input.deck, format, effectiveCatalog);
  const record: StoredDeck = {
    deckId,
    packId: input.packId,
    formatId: input.formatId,
    name: (input.name || "Untitled Deck").slice(0, 80),
    deck: input.deck,
    legal: check.ok,
    validationErrors: check.ok ? [] : check.errors,
    updatedAtMs: Date.now(),
  };
  const acks = nk.storageWrite([
    {
      collection: DECK_COLLECTION,
      key: `${input.packId}__${deckId}`,
      userId,
      value: record,
      ...(input.expectedVersion ? { version: input.expectedVersion } : {}),
      permissionRead: 1,
      permissionWrite: 0,
    },
  ]);
  if (acks[0]) record.version = acks[0].version;
  return record;
}

export function listUserDecks(
  nk: nkruntime.Nakama,
  userId: string,
  packId?: string,
): StoredDeck[] {
  const decks: StoredDeck[] = [];
  let cursor: string | undefined;
  for (let i = 0; i < 20; i++) {
    const prevCursor = cursor;
    const page = listUserDecksPage(nk, userId, {
      ...(packId ? { packId } : {}),
      ...(cursor ? { cursor } : {}),
    });
    decks.push(...page.decks);
    cursor = page.cursor;
    if (!cursor || cursor === prevCursor) break;
  }
  return decks.sort((a, b) => (b.updatedAtMs || 0) - (a.updatedAtMs || 0));
}

export function listUserDecksPage(
  nk: nkruntime.Nakama,
  userId: string,
  options: { packId?: string; limit?: number; cursor?: string } = {},
): { decks: StoredDeck[]; cursor?: string } {
  const { packId, limit = 100 } = options;
  const safeLimit = Math.max(1, Math.min(100, Math.floor(limit))) || 100;
  let nextCursor = options.cursor;
  const items: StoredDeck[] = [];
  const maxPages = packId ? 100 : 1;
  for (let i = 0; i < maxPages; i++) {
    const prevCursor = nextCursor;
    const result = nk.storageList(
      userId,
      DECK_COLLECTION,
      safeLimit,
      nextCursor,
    );
    for (const obj of result.objects ?? []) {
      if (!isPlainObject(obj?.value)) continue;
      const val = obj.value as StoredDeck;
      if (!packId || val.packId === packId)
        items.push({ ...val, version: obj.version });
    }
    nextCursor = result.cursor;
    if (nextCursor === prevCursor) {
      nextCursor = undefined;
      break;
    }
    if (!nextCursor || items.length >= safeLimit) break;
  }
  items.sort((a, b) => (b.updatedAtMs || 0) - (a.updatedAtMs || 0));
  return { decks: items, ...(nextCursor ? { cursor: nextCursor } : {}) };
}

export function deleteUserDeck(
  nk: nkruntime.Nakama,
  userId: string,
  packId: string,
  deckId: string,
  expectedVersion?: string,
): { deleted: boolean } {
  if (!isIdentifier(packId, 64) || !isIdentifier(deckId, 80))
    throw new Error("INVALID_DECK_ID");
  if (
    expectedVersion !== undefined &&
    (typeof expectedVersion !== "string" || !expectedVersion)
  )
    throw new Error("INVALID_VERSION");
  const key = {
    collection: DECK_COLLECTION,
    key: `${packId}__${deckId}`,
    userId,
  };
  const existing = nk.storageRead([key])[0];
  if (!existing) return { deleted: false };
  if (expectedVersion !== undefined && existing.version !== expectedVersion)
    throw new Error("VERSION_CONFLICT");
  nk.storageDelete([
    { ...key, ...(expectedVersion ? { version: expectedVersion } : {}) },
  ]);
  return { deleted: true };
}

export function resolveDeckSelection(
  nk: nkruntime.Nakama,
  userId: string,
  packId: string,
  formatId: string,
  selection: { presetId?: string; deckId?: string; deck?: DeckSubmission },
): DeckSubmission {
  const pack = loadPack(nk, packId);
  const { format, effectiveCatalog } = getFormatOrThrow(pack, formatId);

  let chosen: DeckSubmission | null = null;
  if (selection.deck !== undefined) {
    if (!isPlainObject(selection.deck)) throw new Error("INVALID_DECK");
    chosen = selection.deck;
  } else if (selection.deckId) {
    const rows = nk.storageRead([
      {
        collection: DECK_COLLECTION,
        key: `${packId}__${selection.deckId}`,
        userId,
      },
    ]);
    const stored = rows[0]?.value as StoredDeck | undefined;
    if (!isPlainObject(stored) || !isPlainObject(stored.deck))
      throw new Error(`DECK_NOT_FOUND:${selection.deckId}`);
    chosen = stored.deck;
  } else {
    const preset = selection.presetId
      ? pack.manifest.presets.find((p) => p.id === selection.presetId)
      : (pack.manifest.presets.find(
          (p) => !p.formatIds?.length || p.formatIds.indexOf(formatId) >= 0,
        ) ?? pack.manifest.presets[0]);
    if (!preset) throw new Error("PRESET_NOT_FOUND");
    chosen = preset.deck;
  }

  const valid = pack.module.validateDeck(chosen, format, effectiveCatalog);
  if (!valid.ok) {
    throw new Error(
      `INVALID_DECK:${valid.errors.map((e) => e.code + ":" + e.message).join(";")}`,
    );
  }
  return chosen;
}
