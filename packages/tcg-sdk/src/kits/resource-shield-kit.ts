import {
  isEntityRef,
  sameEntityRef,
  type EntityRef,
} from "@tcg/platform-kernel";

/**
 * Opt-in mechanics helpers for separate-resource-deck & shield/life-stack card games.
 */

export type ResourceUnit = {
  ref: EntityRef;
  active: boolean;
  consumable: boolean; // e.g. EX Resource consumed on spend vs normal resource rested
};

/**
 * Smart Auto-Pay suggestion: prefers resting normal active resources first,
 * spending consumable/EX resources only when needed (unless `preferConsumable` is set).
 */
export function suggestResourcePayment(
  resources: readonly ResourceUnit[],
  cost: number,
  preferConsumable = false,
): EntityRef[] | null {
  if (
    typeof cost !== "number" ||
    !isFinite(cost) ||
    Math.floor(cost) !== cost ||
    cost < 0
  )
    return null;
  if (cost === 0) return [];
  const active = resources.filter((r) => r.active);
  if (active.length < cost) return null;
  const sorted = active.slice().sort((a, b) => {
    if (a.consumable === b.consumable) return 0;
    return preferConsumable ? (a.consumable ? -1 : 1) : a.consumable ? 1 : -1;
  });
  return sorted.slice(0, cost).map((r) => ({ ...r.ref }));
}

export function validateResourcePayment(
  resources: readonly ResourceUnit[],
  chosenRefs: readonly EntityRef[],
  cost: number,
): boolean {
  if (chosenRefs.length !== cost) return false;
  const seen: Record<string, boolean> = Object.create(null);
  for (let i = 0; i < chosenRefs.length; i++) {
    const ref = chosenRefs[i]!;
    if (!isEntityRef(ref)) return false;
    const key = `${ref.entityId}@${ref.generation}`;
    if (seen[key]) return false;
    seen[key] = true;
    if (!resources.some((r) => r.active && sameEntityRef(r.ref, ref)))
      return false;
  }
  return true;
}

/**
 * Interleaves cards 1-by-1 from each teammate's deck into a shared team shield/life stack.
 */
export function buildInterleavedTeamStack<T>(
  memberDecks: T[][],
  cardsPerMember: number,
): T[] {
  const stack: T[] = [];
  for (let round = 0; round < cardsPerMember; round++) {
    for (let m = 0; m < memberDecks.length; m++) {
      const card = memberDecks[m]!.shift();
      if (card !== undefined) stack.push(card);
    }
  }
  return stack;
}
