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
      m.targetRef.generation === targetRef.generation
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
  for (let i = 0; i < grants.length; i++) {
    const g = grants[i]!;
    if (
      g.targetRef.entityId === targetRef.entityId &&
      g.targetRef.generation === targetRef.generation
    ) {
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
  const out: T[] = [];
  for (let i = 0; i < items.length; i++) {
    const item = items[i]!;
    if (
      item.expiry.kind !== "turn" ||
      item.expiry.turnNumber > endingTurnNumber
    ) {
      out.push(item);
    }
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
