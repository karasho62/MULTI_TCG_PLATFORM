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
    if (a.layer !== b.layer) return a.layer < b.layer ? -1 : 1;
    const tsA = a.timestamp ?? 0;
    const tsB = b.timestamp ?? 0;
    if (tsA !== tsB) return tsA < tsB ? -1 : 1;
    const ordA = a.order ?? 0;
    const ordB = b.order ?? 0;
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
export function mergeContinuousContributions(
  contributions: readonly ContinuousContribution[],
): {
  statDeltas: Record<string, number>;
  keywords: { keyword: string; value?: number }[];
  costDelta: number;
} {
  const statDeltasAcc: Record<string, number> = Object.create(null);
  const keywords: { keyword: string; value?: number }[] = [];
  const seenKeywords: Record<string, boolean> = Object.create(null);
  let costDelta = 0;

  for (let i = 0; i < contributions.length; i++) {
    const c = contributions[i]!;
    if (c.statDeltas) {
      const keys = Object.keys(c.statDeltas);
      for (let j = 0; j < keys.length; j++) {
        const stat = keys[j]!;
        const delta = c.statDeltas[stat];
        if (typeof delta === "number" && isFinite(delta)) {
          statDeltasAcc[stat] = (statDeltasAcc[stat] ?? 0) + delta;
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
      costDelta += c.costDelta;
    }
  }

  const statDeltas: Record<string, number> = {};
  const statKeys = Object.keys(statDeltasAcc);
  for (let i = 0; i < statKeys.length; i++) {
    const k = statKeys[i]!;
    const v = statDeltasAcc[k]!;
    if (k === "__proto__") {
      Object.defineProperty(statDeltas, k, {
        value: v,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    } else {
      statDeltas[k] = v;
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
      total += m.delta;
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
      out.push(
        g.value !== undefined
          ? { keyword: g.keyword, value: g.value }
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
