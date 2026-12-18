import {
  isIdentifier,
  isPlainObject,
  isSafeNonNegativeInt,
  type DeckSubmission,
  type DiagnosticError,
} from "@tcg/platform-kernel";
import { getFormatOrThrow, loadPack } from "./pack-registry.js";

const DECK_COLLECTION = "tcg_decks";
const DECK_PACKS_COLLECTION = "tcg_deck_packs";
const DECK_PACKS_KEY = "packs";
export const MAX_USER_DECKS_PER_PACK = 500;

function packDeckCollection(packId: string): string {
  return `${DECK_COLLECTION}__${packId}`;
}

function ensureUserDeckPack(
  nk: nkruntime.Nakama,
  userId: string,
  packId: string,
): void {
  for (let attempt = 0; attempt < 4; attempt++) {
    const row = nk.storageRead([
      { collection: DECK_PACKS_COLLECTION, key: DECK_PACKS_KEY, userId },
    ])[0];
    const existing = isPlainObject(row?.value)
      ? (row.value as { packIds?: unknown }).packIds
      : undefined;
    const rawPackIds: string[] = Array.isArray(existing)
      ? existing.filter((id): id is string => typeof id === "string" && !!id)
      : [];
    const seenIds: Record<string, boolean> = Object.create(null);
    const deduped: string[] = [];
    for (let i = 0; i < rawPackIds.length; i++) {
      const id = rawPackIds[i]!;
      if (!seenIds[id]) {
        seenIds[id] = true;
        deduped.push(id);
      }
    }
    const sortedClean = deduped.slice().sort();
    const alreadyNormalized =
      seenIds[packId] === true &&
      rawPackIds.length === sortedClean.length &&
      rawPackIds.every((id, idx) => id === sortedClean[idx]);
    if (alreadyNormalized) return;
    if (!seenIds[packId]) {
      sortedClean.push(packId);
      sortedClean.sort();
    }
    const packIds = sortedClean;
    try {
      nk.storageWrite([
        {
          collection: DECK_PACKS_COLLECTION,
          key: DECK_PACKS_KEY,
          userId,
          value: { packIds },
          version: row ? row.version : "*",
          permissionRead: 1,
          permissionWrite: 0,
        },
      ]);
      return;
    } catch (error) {
      if (attempt === 3 || !/version check failed/i.test(String(error))) {
        throw error;
      }
    }
  }
}

function readUserDeckPacks(nk: nkruntime.Nakama, userId: string): string[] {
  const row = nk.storageRead([
    { collection: DECK_PACKS_COLLECTION, key: DECK_PACKS_KEY, userId },
  ])[0];
  const raw = isPlainObject(row?.value)
    ? (row.value as { packIds?: unknown }).packIds
    : undefined;
  return Array.isArray(raw)
    ? raw.filter((id): id is string => typeof id === "string" && !!id)
    : [];
}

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
  const hasExplicitDeckId = input.deckId !== undefined && input.deckId !== "";
  if (
    hasExplicitDeckId &&
    (typeof input.deckId !== "string" ||
      !input.deckId.trim() ||
      input.deckId !== input.deckId.trim() ||
      /\s|[\u0000-\u001f\u007f]/.test(input.deckId) ||
      !isIdentifier(input.deckId, 80))
  ) {
    throw new Error("INVALID_DECK_ID");
  }
  const pack = loadPack(nk, input.packId);
  const { format, effectiveCatalog } = getFormatOrThrow(pack, input.formatId);
  const deckId = hasExplicitDeckId
    ? input.deckId!
    : `deck-${nk.uuidv4().slice(0, 12)}`;
  const cleanName = typeof input.name === "string" ? input.name.trim() : "";
  const check = pack.module.validateDeck(input.deck, format, effectiveCatalog);
  const record: StoredDeck = {
    deckId,
    packId: input.packId,
    formatId: input.formatId,
    name: (cleanName || "Untitled Deck").slice(0, 80),
    deck: input.deck,
    legal: check.ok,
    validationErrors: check.ok ? [] : check.errors,
    updatedAtMs: Date.now(),
  };
  const collection = packDeckCollection(input.packId);
  let isNewDeck = true;
  let writeVersion = input.expectedVersion;
  let legacyToDelete: { version: string; key: string } | null = null;
  if (input.expectedVersion !== undefined) {
    const current = nk.storageRead([
      { collection, key: deckId, userId },
      {
        collection: DECK_COLLECTION,
        key: `${input.packId}__${deckId}`,
        userId,
      },
    ]);
    const partitionedRow = current.find((r) => r.collection === collection);
    const legacyRow = current.find((r) => r.collection === DECK_COLLECTION);
    if (partitionedRow || legacyRow) isNewDeck = false;
    if (!partitionedRow && legacyRow) {
      if (legacyRow.version !== input.expectedVersion) {
        throw new Error("Storage write rejected: version check failed");
      }
      writeVersion = "*";
      legacyToDelete = { version: legacyRow.version, key: legacyRow.key };
    }
  } else if (hasExplicitDeckId) {
    const existing = nk.storageRead([
      { collection, key: deckId, userId },
      {
        collection: DECK_COLLECTION,
        key: `${input.packId}__${deckId}`,
        userId,
      },
    ]);
    if (existing.length > 0) {
      isNewDeck = false;
    } else {
      writeVersion = "*";
    }
  }
  if (isNewDeck) {
    let deckCount = 0;
    let cursor: string | undefined;
    for (let page = 0; page < 10; page++) {
      const prev = cursor;
      const list = nk.storageList(userId, collection, 100, cursor);
      deckCount += (list.objects ?? []).length;
      if (deckCount >= MAX_USER_DECKS_PER_PACK) {
        throw new Error("DECK_LIMIT_REACHED");
      }
      cursor = list.cursor;
      if (!cursor || cursor === prev) break;
    }
  }
  const acks = nk.storageWrite([
    {
      collection,
      key: deckId,
      userId,
      value: record,
      ...(writeVersion ? { version: writeVersion } : {}),
      permissionRead: 1,
      permissionWrite: 0,
    },
  ]);
  if (legacyToDelete) {
    nk.storageDelete([
      {
        collection: DECK_COLLECTION,
        key: legacyToDelete.key,
        userId,
        version: legacyToDelete.version,
      },
    ]);
  }
  ensureUserDeckPack(nk, userId, input.packId);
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

function scanCollectionDecks(
  nk: nkruntime.Nakama,
  userId: string,
  collection: string,
  safeLimit: number,
  cursor: string | undefined,
  packIdFilter?: string,
  maxPages = 1,
): { decks: StoredDeck[]; cursor?: string } {
  let nextCursor = cursor;
  const items: StoredDeck[] = [];
  for (let i = 0; i < maxPages; i++) {
    const prevCursor = nextCursor;
    const result = nk.storageList(userId, collection, safeLimit, nextCursor);
    for (const obj of result.objects ?? []) {
      if (!isPlainObject(obj?.value)) continue;
      const val = obj.value as StoredDeck;
      if (typeof val.deckId !== "string" || typeof val.packId !== "string")
        continue;
      if (!packIdFilter || val.packId === packIdFilter)
        items.push({ ...val, version: obj.version });
    }
    nextCursor = result.cursor;
    if (nextCursor === prevCursor) {
      nextCursor = undefined;
      break;
    }
    if (!nextCursor || items.length >= safeLimit) break;
  }
  return { decks: items, ...(nextCursor ? { cursor: nextCursor } : {}) };
}

export function listUserDecksPage(
  nk: nkruntime.Nakama,
  userId: string,
  options: { packId?: string; limit?: number; cursor?: string } = {},
): { decks: StoredDeck[]; cursor?: string } {
  const { packId, limit = 100 } = options;
  const safeLimit = Math.max(1, Math.min(100, Math.floor(limit))) || 100;
  if (packId) {
    const legacyPrefix = "legacy:";
    if (options.cursor?.indexOf(legacyPrefix) === 0) {
      const legacyCursor = options.cursor.slice(legacyPrefix.length);
      const legacy = scanCollectionDecks(
        nk,
        userId,
        DECK_COLLECTION,
        safeLimit,
        legacyCursor || undefined,
        packId,
        100,
      );
      legacy.decks.sort((a, b) => (b.updatedAtMs || 0) - (a.updatedAtMs || 0));
      return {
        decks: legacy.decks,
        ...(legacy.cursor ? { cursor: `${legacyPrefix}${legacy.cursor}` } : {}),
      };
    }
    const part = scanCollectionDecks(
      nk,
      userId,
      packDeckCollection(packId),
      safeLimit,
      options.cursor,
      packId,
      1,
    );
    if (part.decks.length > 0 || part.cursor || options.cursor !== undefined) {
      part.decks.sort((a, b) => (b.updatedAtMs || 0) - (a.updatedAtMs || 0));
      return part;
    }
    const legacy = scanCollectionDecks(
      nk,
      userId,
      DECK_COLLECTION,
      safeLimit,
      undefined,
      packId,
      100,
    );
    legacy.decks.sort((a, b) => (b.updatedAtMs || 0) - (a.updatedAtMs || 0));
    return {
      decks: legacy.decks,
      ...(legacy.cursor ? { cursor: `${legacyPrefix}${legacy.cursor}` } : {}),
    };
  }

  const packIds = readUserDeckPacks(nk, userId);
  const sources = packIds.map(packDeckCollection);
  sources.push(DECK_COLLECTION);

  let sourceIdx = 0;
  let rawCursor: string | undefined;
  if (options.cursor && options.cursor.indexOf("p:") === 0) {
    const rest = options.cursor.slice(2);
    const sep = rest.indexOf(":");
    const parsedIdx = sep >= 0 ? Number(rest.slice(0, sep)) : Number(rest);
    if (isSafeNonNegativeInt(parsedIdx)) {
      sourceIdx = parsedIdx;
      rawCursor = sep >= 0 ? rest.slice(sep + 1) || undefined : undefined;
    }
  } else {
    rawCursor = options.cursor;
  }

  const items: StoredDeck[] = [];
  let nextCursor: string | undefined;
  while (sourceIdx < sources.length && items.length < safeLimit) {
    const batch = scanCollectionDecks(
      nk,
      userId,
      sources[sourceIdx]!,
      safeLimit - items.length,
      rawCursor,
      undefined,
      1,
    );
    items.push(...batch.decks);
    if (batch.cursor) {
      if (items.length >= safeLimit) {
        nextCursor = `p:${sourceIdx}:${batch.cursor}`;
        break;
      }
      rawCursor = batch.cursor;
      continue;
    }
    sourceIdx++;
    rawCursor = undefined;
  }
  items.sort((a, b) => (b.updatedAtMs || 0) - (a.updatedAtMs || 0));
  return { decks: items, ...(nextCursor ? { cursor: nextCursor } : {}) };
}

function pruneUserDeckPackIfEmpty(
  nk: nkruntime.Nakama,
  userId: string,
  packId: string,
): void {
  const partCol = packDeckCollection(packId);
  for (let attempt = 0; attempt < 4; attempt++) {
    if ((nk.storageList(userId, partCol, 1).objects?.length ?? 0) > 0) return;
    const row = nk.storageRead([
      { collection: DECK_PACKS_COLLECTION, key: DECK_PACKS_KEY, userId },
    ])[0];
    if (!row) return;
    const existing = isPlainObject(row.value)
      ? (row.value as { packIds?: unknown }).packIds
      : undefined;
    const packIds: string[] = Array.isArray(existing)
      ? existing.filter((id): id is string => typeof id === "string" && !!id)
      : [];
    const nextPackIds = packIds.filter((id) => id !== packId);
    if (nextPackIds.length === packIds.length) return;
    try {
      if (nextPackIds.length === 0) {
        nk.storageDelete([
          {
            collection: DECK_PACKS_COLLECTION,
            key: DECK_PACKS_KEY,
            userId,
            version: row.version,
          },
        ]);
      } else {
        nk.storageWrite([
          {
            collection: DECK_PACKS_COLLECTION,
            key: DECK_PACKS_KEY,
            userId,
            value: { packIds: nextPackIds },
            version: row.version,
            permissionRead: 1,
            permissionWrite: 0,
          },
        ]);
      }
      return;
    } catch (error) {
      if (attempt === 3 || !/version check failed/i.test(String(error))) {
        throw error;
      }
    }
  }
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
  const partKey = {
    collection: packDeckCollection(packId),
    key: deckId,
    userId,
  };
  const legacyKey = {
    collection: DECK_COLLECTION,
    key: `${packId}__${deckId}`,
    userId,
  };
  const rows = nk.storageRead([partKey, legacyKey]);
  const partRow = rows.find((r) => r.collection === partKey.collection);
  const legacyRow = rows.find((r) => r.collection === DECK_COLLECTION);
  const existing = partRow ?? legacyRow;
  if (!existing) return { deleted: false };
  if (expectedVersion !== undefined && existing.version !== expectedVersion)
    throw new Error("VERSION_CONFLICT");
  const deletes: nkruntime.StorageDeleteRequest[] = [
    {
      collection: existing.collection,
      key: existing.key,
      userId,
      ...(expectedVersion ? { version: expectedVersion } : {}),
    },
  ];
  if (partRow && legacyRow && expectedVersion === undefined) {
    deletes.push({
      collection: legacyRow.collection,
      key: legacyRow.key,
      userId,
    });
  }
  nk.storageDelete(deletes);
  if (partRow) {
    try {
      pruneUserDeckPackIfEmpty(nk, userId, packId);
    } catch {
      /* Pack index pruning is best-effort after durable deck deletion. */
    }
  }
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
  } else if (selection.deckId !== undefined) {
    if (!isIdentifier(selection.deckId, 80)) {
      throw new Error("INVALID_DECK_ID");
    }
    const partCol = packDeckCollection(packId);
    const rows = nk.storageRead([
      {
        collection: partCol,
        key: selection.deckId,
        userId,
      },
      {
        collection: DECK_COLLECTION,
        key: `${packId}__${selection.deckId}`,
        userId,
      },
    ]);
    const row =
      rows.find((r) => r.collection === partCol) ??
      rows.find((r) => r.collection === DECK_COLLECTION);
    const stored = row?.value as StoredDeck | undefined;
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
