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
  consumable: boolean; // e.g. consumable/token resource removed on spend vs normal resource rested
};

/**
 * Smart Auto-Pay suggestion: prefers resting normal active resources first,
 * spending consumable/token resources only when needed (unless `preferConsumable` is set).
 */
/**
 * Partitions active valid `ResourceUnit` references into deduplicated `normal`
 * and `consumable` pools preserving original order.
 */
export function partitionActiveResources(resources: readonly ResourceUnit[]): {
  normal: EntityRef[];
  consumable: EntityRef[];
} {
  const normal: EntityRef[] = [];
  const consumable: EntityRef[] = [];
  if (!Array.isArray(resources) || resources.length === 0) {
    return { normal, consumable };
  }
  const seen: Record<string, boolean> = Object.create(null);
  for (let i = 0; i < resources.length; i++) {
    const r = resources[i];
    if (!r || !r.active || !isEntityRef(r.ref)) continue;
    const key = `${r.ref.entityId}\0${r.ref.generation}`;
    if (seen[key]) continue;
    seen[key] = true;
    const copy: EntityRef = {
      entityId: r.ref.entityId,
      generation: r.ref.generation,
    };
    if (r.consumable) consumable.push(copy);
    else normal.push(copy);
  }
  return { normal, consumable };
}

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
  if (resources.length < cost) return null;
  if (cost === 1) {
    let secondaryHit: EntityRef | null = null;
    for (let i = 0; i < resources.length; i++) {
      const r = resources[i]!;
      if (!r.active || !isEntityRef(r.ref)) continue;
      if (r.consumable === preferConsumable) {
        return [{ entityId: r.ref.entityId, generation: r.ref.generation }];
      }
      if (!secondaryHit) secondaryHit = r.ref;
    }
    return secondaryHit
      ? [
          {
            entityId: secondaryHit.entityId,
            generation: secondaryHit.generation,
          },
        ]
      : null;
  }
  const { normal, consumable } = partitionActiveResources(resources);
  if (normal.length + consumable.length < cost) return null;
  const primary = preferConsumable ? consumable : normal;
  const secondary = preferConsumable ? normal : consumable;
  const out: EntityRef[] = new Array(cost);
  const pLen = Math.min(cost, primary.length);
  for (let i = 0; i < pLen; i++) {
    out[i] = primary[i]!;
  }
  for (let i = pLen; i < cost; i++) {
    out[i] = secondary[i - pLen]!;
  }
  return out;
}

export function validateResourcePayment(
  resources: readonly ResourceUnit[],
  chosenRefs: readonly EntityRef[],
  cost: number,
): boolean {
  if (
    typeof cost !== "number" ||
    !isFinite(cost) ||
    Math.floor(cost) !== cost ||
    cost < 0 ||
    !Array.isArray(chosenRefs) ||
    chosenRefs.length !== cost ||
    resources.length < cost
  )
    return false;
  if (cost === 0) return true;
  const useMap = typeof Map === "function";
  const seenMap = useMap && cost > 8 ? new Map<string, boolean>() : null;
  const seenObj: Record<string, boolean> | null =
    !seenMap && cost > 8 ? Object.create(null) : null;
  let activeMap: Map<string, boolean> | null = null;
  let activeObj: Record<string, boolean> | null = null;
  if (cost > 2 && resources.length > 8) {
    if (useMap) {
      activeMap = new Map<string, boolean>();
      for (let k = 0; k < resources.length; k++) {
        const r = resources[k]!;
        if (r.active && isEntityRef(r.ref)) {
          activeMap.set(`${r.ref.entityId}\0${r.ref.generation}`, true);
        }
      }
    } else {
      activeObj = Object.create(null);
      for (let k = 0; k < resources.length; k++) {
        const r = resources[k]!;
        if (r.active && isEntityRef(r.ref)) {
          activeObj![`${r.ref.entityId}\0${r.ref.generation}`] = true;
        }
      }
    }
  }
  for (let i = 0; i < cost; i++) {
    const ref = chosenRefs[i]!;
    if (!isEntityRef(ref)) return false;
    const key =
      seenMap || seenObj || activeMap || activeObj
        ? `${ref.entityId}\0${ref.generation}`
        : "";
    if (seenMap) {
      if (seenMap.has(key)) return false;
      seenMap.set(key, true);
    } else if (seenObj) {
      if (seenObj[key]) return false;
      seenObj[key] = true;
    } else {
      for (let j = 0; j < i; j++) {
        if (sameEntityRef(chosenRefs[j]!, ref)) return false;
      }
    }
    if (activeMap) {
      if (!activeMap.has(key)) return false;
    } else if (activeObj) {
      if (!activeObj[key]) return false;
    } else {
      let found = false;
      for (let k = 0; k < resources.length; k++) {
        const r = resources[k]!;
        if (r.active && sameEntityRef(r.ref, ref)) {
          found = true;
          break;
        }
      }
      if (!found) return false;
    }
  }
  return true;
}

/**
 * Atomically validates and consumes selected payment resources in place:
 * rests non-consumable resources and removes spent consumable resources.
 */
export function consumeResourcePayment(
  resources: ResourceUnit[],
  chosenRefs: readonly EntityRef[],
  cost?: number,
): boolean {
  const expectedCost = cost !== undefined ? cost : chosenRefs.length;
  if (!validateResourcePayment(resources, chosenRefs, expectedCost)) {
    return false;
  }
  if (expectedCost === 0) return true;
  for (let i = 0; i < expectedCost; i++) {
    const target = chosenRefs[i]!;
    for (let j = 0; j < resources.length; j++) {
      const unit = resources[j]!;
      if (unit.active && sameEntityRef(unit.ref, target)) {
        if (unit.consumable) {
          resources.splice(j, 1);
        } else {
          unit.active = false;
        }
        break;
      }
    }
  }
  return true;
}

/**
 * Interleaves cards 1-by-1 from each teammate's deck into a shared team shield/life stack,
 * consuming the dealt prefix from each member deck in a single splice per deck.
 */
export function buildInterleavedTeamStack<T>(
  memberDecks: T[][],
  cardsPerMember: number,
): T[] {
  const stack: T[] = [];
  if (
    typeof cardsPerMember !== "number" ||
    !isFinite(cardsPerMember) ||
    Math.floor(cardsPerMember) !== cardsPerMember ||
    cardsPerMember <= 0 ||
    memberDecks.length === 0
  ) {
    return stack;
  }
  let maxDeckLen = 0;
  const taken: number[] = [];
  for (let m = 0; m < memberDecks.length; m++) {
    taken.push(0);
    const len = memberDecks[m]!.length;
    if (len > maxDeckLen) maxDeckLen = len;
  }
  const rounds = Math.min(cardsPerMember, maxDeckLen);
  for (let round = 0; round < rounds; round++) {
    for (let m = 0; m < memberDecks.length; m++) {
      const deck = memberDecks[m]!;
      if (round < deck.length) {
        stack.push(deck[round]!);
        taken[m]!++;
      }
    }
  }
  for (let m = 0; m < memberDecks.length; m++) {
    const count = taken[m]!;
    if (count > 0) memberDecks[m]!.splice(0, count);
  }
  return stack;
}
