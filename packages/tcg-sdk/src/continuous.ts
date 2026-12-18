import type { EntityRef } from "@tcg/platform-kernel";

export type ModifierExpiry =
  | { kind: "turn"; turnNumber: number }
  | { kind: "combat"; combatId: string }
  | { kind: "permanent" }
  | { kind: "while_source_exists"; sourceRef: EntityRef };

export type StatModifier = {
  id: string;
  targetRef: EntityRef;
  stat: string;
  delta: number;
  sourceRef: EntityRef;
  abilityId: string;
  expiry: ModifierExpiry;
};

export type KeywordGrant = {
  id: string;
  targetRef: EntityRef;
  keyword: string;
  value?: number;
  sourceRef: EntityRef;
  abilityId: string;
  expiry: ModifierExpiry;
};

export type ContinuousContribution = {
  statDeltas?: Record<string, number>;
  keywords?: { keyword: string; value?: number }[];
  costDelta?: number;
};

export type ContinuousLayerEntry = {
  id: string;
  layer: number;
  timestamp?: number;
  order?: number;
};

/**
 * Deterministic total ordering for continuous effect layers:
 * primary by `layer` ASC, then `timestamp` ASC (default 0), `order` ASC (default 0), and `id` ASC.
 */
export function sortContinuousLayers<T extends ContinuousLayerEntry>(
  entries: readonly T[],
): T[] {
  return entries.slice().sort((a, b) => {
    const layerA =
      typeof a.layer === "number" && isFinite(a.layer) ? a.layer : 0;
    const layerB =
      typeof b.layer === "number" && isFinite(b.layer) ? b.layer : 0;
    if (layerA !== layerB) return layerA < layerB ? -1 : 1;
    const tsA =
      typeof a.timestamp === "number" && isFinite(a.timestamp)
        ? a.timestamp
        : 0;
    const tsB =
      typeof b.timestamp === "number" && isFinite(b.timestamp)
        ? b.timestamp
        : 0;
    if (tsA !== tsB) return tsA < tsB ? -1 : 1;
    const ordA = typeof a.order === "number" && isFinite(a.order) ? a.order : 0;
    const ordB = typeof b.order === "number" && isFinite(b.order) ? b.order : 0;
    if (ordA !== ordB) return ordA < ordB ? -1 : 1;
    if (a.id === b.id) return 0;
    return a.id < b.id ? -1 : 1;
  });
}

/**
 * Idempotently inserts or replaces a modifier/grant by `id` without duplicating entries.
 */
export function upsertModifier<T extends { id: string }>(
  items: readonly T[],
  modifier: T,
): T[] {
  const out = items.slice();
  for (let i = 0; i < out.length; i++) {
    if (out[i]!.id === modifier.id) {
      out[i] = modifier;
      return out;
    }
  }
  out.push(modifier);
  return out;
}

/**
 * Idempotently inserts or replaces a batch of modifiers/grants by `id` in a single O(N + K) pass.
 * When `updates` contains multiple entries with the same `id`, the last update wins.
 */
export function upsertModifiersBatch<T extends { id: string }>(
  items: readonly T[],
  updates: readonly T[],
): T[] {
  if (updates.length === 0) return items.slice();
  const updateIndexById: Record<string, number> = Object.create(null);
  const dedupedUpdates: T[] = [];
  for (let i = 0; i < updates.length; i++) {
    const mod = updates[i]!;
    const prevIdx = updateIndexById[mod.id];
    if (prevIdx !== undefined) {
      dedupedUpdates[prevIdx] = mod;
    } else {
      updateIndexById[mod.id] = dedupedUpdates.length;
      dedupedUpdates.push(mod);
    }
  }
  const out: T[] = [];
  const replaced: Record<string, boolean> = Object.create(null);
  for (let i = 0; i < items.length; i++) {
    const item = items[i]!;
    const uIdx = updateIndexById[item.id];
    if (uIdx !== undefined) {
      out.push(dedupedUpdates[uIdx]!);
      replaced[item.id] = true;
    } else {
      out.push(item);
    }
  }
  for (let i = 0; i < dedupedUpdates.length; i++) {
    const mod = dedupedUpdates[i]!;
    if (!replaced[mod.id]) {
      out.push(mod);
    }
  }
  return out;
}

/**
 * Single-pass O(N + R) combined prune for turn expiry, combat expiry, and removed entities.
 */
export function pruneModifiersBatch<
  T extends { targetRef: EntityRef; expiry: ModifierExpiry },
>(
  items: readonly T[],
  opts: {
    endingTurnNumber?: number;
    endingCombatId?: string;
    removedRefs?: readonly EntityRef[];
  },
): T[] {
  const hasTurn =
    typeof opts.endingTurnNumber === "number" &&
    isFinite(opts.endingTurnNumber);
  const endingTurn = hasTurn ? opts.endingTurnNumber! : 0;
  const hasCombat = typeof opts.endingCombatId === "string";
  const endingCombat = opts.endingCombatId ?? "";
  let removedSet: Record<string, boolean> | null = null;
  if (opts.removedRefs && opts.removedRefs.length > 0) {
    removedSet = Object.create(null);
    for (let i = 0; i < opts.removedRefs.length; i++) {
      const r = opts.removedRefs[i]!;
      removedSet![`${r.entityId}\0${r.generation}`] = true;
    }
  }
  if (!hasTurn && !hasCombat && !removedSet) {
    return items.slice();
  }
  const out: T[] = [];
  for (let i = 0; i < items.length; i++) {
    const item = items[i]!;
    if (
      hasTurn &&
      item.expiry.kind === "turn" &&
      typeof item.expiry.turnNumber === "number" &&
      isFinite(item.expiry.turnNumber) &&
      item.expiry.turnNumber <= endingTurn
    ) {
      continue;
    }
    if (
      hasCombat &&
      item.expiry.kind === "combat" &&
      item.expiry.combatId === endingCombat
    ) {
      continue;
    }
    if (removedSet) {
      const targetKey = `${item.targetRef.entityId}\0${item.targetRef.generation}`;
      if (removedSet[targetKey]) continue;
      if (item.expiry.kind === "while_source_exists") {
        const srcKey = `${item.expiry.sourceRef.entityId}\0${item.expiry.sourceRef.generation}`;
        if (removedSet[srcKey]) continue;
      }
    }
    out.push(item);
  }
  return out;
}

export type ContinuousModifierIndex = {
  statSumsByEntity: Record<string, Record<string, number>>;
  keywordsByEntity: Record<string, { keyword: string; value?: number }[]>;
};

/**
 * Pre-indexes modifiers and keyword grants by `entityId@generation` in O(N)
 * for O(1) per-entity queries across large boards.
 */
export function buildContinuousIndex(
  modifiers: readonly StatModifier[],
  grants: readonly KeywordGrant[] = [],
): ContinuousModifierIndex {
  const statSumsByEntity: Record<
    string,
    Record<string, number>
  > = Object.create(null);
  const keywordsByEntity: Record<
    string,
    { keyword: string; value?: number }[]
  > = Object.create(null);

  for (let i = 0; i < modifiers.length; i++) {
    const m = modifiers[i]!;
    if (typeof m.delta !== "number" || !isFinite(m.delta)) continue;
    const entityKey = `${m.targetRef.entityId}\0${m.targetRef.generation}`;
    let stats = statSumsByEntity[entityKey];
    if (!stats) {
      stats = Object.create(null) as Record<string, number>;
      statSumsByEntity[entityKey] = stats;
    }
    stats[m.stat] = (stats[m.stat] ?? 0) + m.delta;
  }

  const seenGrantIdsByEntity: Record<
    string,
    Record<string, boolean>
  > = Object.create(null);
  for (let i = 0; i < grants.length; i++) {
    const g = grants[i]!;
    const entityKey = `${g.targetRef.entityId}\0${g.targetRef.generation}`;
    if (g.id) {
      let seen = seenGrantIdsByEntity[entityKey];
      if (!seen) {
        seen = Object.create(null) as Record<string, boolean>;
        seenGrantIdsByEntity[entityKey] = seen;
      }
      if (seen[g.id]) continue;
      seen[g.id] = true;
    }
    let list = keywordsByEntity[entityKey];
    if (!list) {
      list = [];
      keywordsByEntity[entityKey] = list;
    }
    const hasVal = typeof g.value === "number" && isFinite(g.value);
    list.push(
      hasVal ? { keyword: g.keyword, value: g.value! } : { keyword: g.keyword },
    );
  }

  return { statSumsByEntity, keywordsByEntity };
}

export function getIndexedStatModifier(
  index: ContinuousModifierIndex,
  targetRef: EntityRef,
  stat: string,
): number {
  const stats =
    index.statSumsByEntity[`${targetRef.entityId}\0${targetRef.generation}`];
  return stats ? (stats[stat] ?? 0) : 0;
}

export function getIndexedGrantedKeywords(
  index: ContinuousModifierIndex,
  targetRef: EntityRef,
): { keyword: string; value?: number }[] {
  const list =
    index.keywordsByEntity[`${targetRef.entityId}\0${targetRef.generation}`];
  if (!list || list.length === 0) return [];
  const out: { keyword: string; value?: number }[] = new Array(list.length);
  for (let i = 0; i < list.length; i++) {
    const g = list[i]!;
    out[i] =
      g.value !== undefined
        ? { keyword: g.keyword, value: g.value }
        : { keyword: g.keyword };
  }
  return out;
}

/**
 * Idempotently removes a modifier/grant by `id`.
 */
export function removeModifierById<T extends { id: string }>(
  items: readonly T[],
  id: string,
): T[] {
  const out: T[] = [];
  for (let i = 0; i < items.length; i++) {
    const item = items[i]!;
    if (item.id !== id) out.push(item);
  }
  return out;
}

/**
 * Idempotently removes all modifiers/grants originating from `sourceRef` (entityId + generation).
 */
export function removeModifiersBySource<T extends { sourceRef: EntityRef }>(
  items: readonly T[],
  sourceRef: EntityRef,
): T[] {
  const out: T[] = [];
  for (let i = 0; i < items.length; i++) {
    const item = items[i]!;
    if (
      item.sourceRef.entityId === sourceRef.entityId &&
      item.sourceRef.generation === sourceRef.generation
    ) {
      continue;
    }
    out.push(item);
  }
  return out;
}

/**
 * Aggregates multiple ContinuousContribution layers into combined statDeltas,
 * deduplicated keyword grants, and costDelta.
 */
function assignStatDelta(
  target: Record<string, number>,
  stat: string,
  value: number,
): void {
  if (stat === "__proto__") {
    Object.defineProperty(target, stat, {
      value,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  } else {
    target[stat] = value;
  }
}

export function mergeContinuousContributions(
  contributions: readonly ContinuousContribution[],
): {
  statDeltas: Record<string, number>;
  keywords: { keyword: string; value?: number }[];
  costDelta: number;
} {
  if (contributions.length === 0) {
    return { statDeltas: {}, keywords: [], costDelta: 0 };
  }
  if (contributions.length === 1) {
    const c = contributions[0]!;
    const statDeltas: Record<string, number> = {};
    if (c.statDeltas) {
      for (const stat in c.statDeltas) {
        if (!Object.prototype.hasOwnProperty.call(c.statDeltas, stat)) continue;
        const delta = c.statDeltas[stat];
        if (typeof delta === "number" && isFinite(delta)) {
          assignStatDelta(statDeltas, stat, delta);
        }
      }
    }
    const keywords: { keyword: string; value?: number }[] = [];
    if (c.keywords && c.keywords.length > 0) {
      if (c.keywords.length === 1) {
        const kw: { keyword: string; value?: number } = c.keywords[0]!;
        keywords.push(
          typeof kw.value === "number" && isFinite(kw.value)
            ? { keyword: kw.keyword, value: kw.value }
            : { keyword: kw.keyword },
        );
      } else {
        const seenKeywords: Record<string, boolean> = Object.create(null);
        for (let j = 0; j < c.keywords.length; j++) {
          const kw: { keyword: string; value?: number } = c.keywords[j]!;
          const hasVal: boolean =
            typeof kw.value === "number" && isFinite(kw.value);
          const key = hasVal ? `${kw.keyword}\0${kw.value}` : kw.keyword;
          if (seenKeywords[key]) continue;
          seenKeywords[key] = true;
          keywords.push(
            hasVal
              ? { keyword: kw.keyword, value: kw.value! }
              : { keyword: kw.keyword },
          );
        }
      }
    }
    const rawCost = c.costDelta;
    const costDelta =
      typeof rawCost === "number" && isFinite(rawCost)
        ? rawCost === 0
          ? 0
          : rawCost
        : 0;
    return { statDeltas, keywords, costDelta };
  }

  const statDeltas: Record<string, number> = {};
  const keywords: { keyword: string; value?: number }[] = [];
  const seenKeywords: Record<string, boolean> = Object.create(null);
  let costDelta = 0;

  for (let i = 0; i < contributions.length; i++) {
    const c = contributions[i]!;
    if (c.statDeltas) {
      for (const stat in c.statDeltas) {
        if (!Object.prototype.hasOwnProperty.call(c.statDeltas, stat)) continue;
        const delta = c.statDeltas[stat];
        if (typeof delta === "number" && isFinite(delta)) {
          const prev = Object.prototype.hasOwnProperty.call(statDeltas, stat)
            ? statDeltas[stat]!
            : 0;
          const nextDelta = prev + delta;
          if (isFinite(nextDelta)) {
            assignStatDelta(statDeltas, stat, nextDelta);
          }
        }
      }
    }
    if (c.keywords) {
      for (let j = 0; j < c.keywords.length; j++) {
        const kw: { keyword: string; value?: number } = c.keywords[j]!;
        const hasVal: boolean =
          typeof kw.value === "number" && isFinite(kw.value);
        const key = hasVal ? `${kw.keyword}\0${kw.value}` : kw.keyword;
        if (seenKeywords[key]) continue;
        seenKeywords[key] = true;
        keywords.push(
          hasVal
            ? { keyword: kw.keyword, value: kw.value! }
            : { keyword: kw.keyword },
        );
      }
    }
    if (typeof c.costDelta === "number" && isFinite(c.costDelta)) {
      const nextCost = costDelta + c.costDelta;
      if (isFinite(nextCost)) {
        costDelta = nextCost === 0 ? 0 : nextCost;
      }
    }
  }

  return { statDeltas, keywords, costDelta };
}

export function sumStatModifiers(
  modifiers: readonly StatModifier[],
  targetRef: EntityRef,
  stat: string,
): number {
  let total = 0;
  for (let i = 0; i < modifiers.length; i++) {
    const m = modifiers[i]!;
    if (
      m.stat === stat &&
      m.targetRef.entityId === targetRef.entityId &&
      m.targetRef.generation === targetRef.generation &&
      typeof m.delta === "number" &&
      isFinite(m.delta)
    ) {
      const nextTotal = total + m.delta;
      if (isFinite(nextTotal)) total = nextTotal;
    }
  }
  return total;
}

export function collectGrantedKeywords(
  grants: readonly KeywordGrant[],
  targetRef: EntityRef,
): { keyword: string; value?: number }[] {
  const out: { keyword: string; value?: number }[] = [];
  const seenIds: Record<string, boolean> = Object.create(null);
  for (let i = 0; i < grants.length; i++) {
    const g = grants[i]!;
    if (
      g.targetRef.entityId === targetRef.entityId &&
      g.targetRef.generation === targetRef.generation
    ) {
      if (g.id) {
        if (seenIds[g.id]) continue;
        seenIds[g.id] = true;
      }
      const hasVal = typeof g.value === "number" && isFinite(g.value);
      out.push(
        hasVal
          ? { keyword: g.keyword, value: g.value! }
          : { keyword: g.keyword },
      );
    }
  }
  return out;
}

export function pruneModifiersByTurn<T extends { expiry: ModifierExpiry }>(
  items: readonly T[],
  endingTurnNumber: number,
): T[] {
  if (typeof endingTurnNumber !== "number" || !isFinite(endingTurnNumber)) {
    return items.slice();
  }
  const out: T[] = [];
  for (let i = 0; i < items.length; i++) {
    const item = items[i]!;
    if (
      item.expiry.kind === "turn" &&
      typeof item.expiry.turnNumber === "number" &&
      isFinite(item.expiry.turnNumber) &&
      item.expiry.turnNumber <= endingTurnNumber
    ) {
      continue;
    }
    out.push(item);
  }
  return out;
}

export function pruneModifiersByCombat<T extends { expiry: ModifierExpiry }>(
  items: readonly T[],
  endingCombatId: string,
): T[] {
  const out: T[] = [];
  for (let i = 0; i < items.length; i++) {
    const item = items[i]!;
    if (
      item.expiry.kind !== "combat" ||
      item.expiry.combatId !== endingCombatId
    ) {
      out.push(item);
    }
  }
  return out;
}

export function pruneModifiersByRemovedEntity<
  T extends { targetRef: EntityRef; expiry: ModifierExpiry },
>(items: readonly T[], removedRef: EntityRef): T[] {
  const out: T[] = [];
  for (let i = 0; i < items.length; i++) {
    const item = items[i]!;
    if (
      item.targetRef.entityId === removedRef.entityId &&
      item.targetRef.generation === removedRef.generation
    ) {
      continue;
    }
    if (
      item.expiry.kind === "while_source_exists" &&
      item.expiry.sourceRef.entityId === removedRef.entityId &&
      item.expiry.sourceRef.generation === removedRef.generation
    ) {
      continue;
    }
    out.push(item);
  }
  return out;
}
