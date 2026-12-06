import {
  isIdentifier,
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
};

export function saveUserDeck(
  nk: nkruntime.Nakama,
  userId: string,
  input: {
    deckId?: string;
    packId: string;
    formatId: string;
    name: string;
    deck: DeckSubmission;
  },
): StoredDeck {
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
  nk.storageWrite([
    {
      collection: DECK_COLLECTION,
      key: `${input.packId}__${deckId}`,
      userId,
      value: record,
      permissionRead: 1,
      permissionWrite: 0,
    },
  ]);
  return record;
}

export function listUserDecks(
  nk: nkruntime.Nakama,
  userId: string,
  packId?: string,
): StoredDeck[] {
  const result = nk.storageList(userId, DECK_COLLECTION, 100);
  const items: StoredDeck[] = [];
  for (const obj of result.objects ?? []) {
    const val = obj.value as StoredDeck;
    if (!packId || val.packId === packId) items.push(val);
  }
  items.sort((a, b) => b.updatedAtMs - a.updatedAtMs);
  return items;
}

export function deleteUserDeck(
  nk: nkruntime.Nakama,
  userId: string,
  packId: string,
  deckId: string,
): { deleted: boolean } {
  nk.storageDelete([
    {
      collection: DECK_COLLECTION,
      key: `${packId}__${deckId}`,
      userId,
    },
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
  if (selection.deck) {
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
    if (!stored) throw new Error(`DECK_NOT_FOUND:${selection.deckId}`);
    chosen = stored.deck;
  } else {
    const preset = selection.presetId
      ? pack.manifest.presets.find((p) => p.id === selection.presetId)
      : pack.manifest.presets[0];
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
