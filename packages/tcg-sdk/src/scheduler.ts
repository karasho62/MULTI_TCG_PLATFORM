import type {
  EntityRef,
  TurnDirection,
  SeatStatus,
} from "@tcg/platform-kernel";
import { orderedPriorityRing } from "@tcg/platform-kernel";

/**
 * Generalized nested LIFO trigger scheduler supporting N seats, configurable
 * priority tiers (e.g. ["burst", "ordinary"]), active-seat priority, controller
 * tie-break ordering pauses, and child-batch preemption.
 */

export type TriggerItem = {
  id: string;
  batchId: string;
  dedupKey: string;
  tier: string;
  controllerSeat: number;
  sourceRef: EntityRef;
  cardId: string;
  abilityId: string;
  payload: Record<string, unknown>;
  status: "waiting" | "running" | "resolved" | "cancelled";
};

export type TriggerFrame = {
  batchId: string;
  waitingIds: string[];
  runningId: string | null;
};

export type TriggerOrderPrompt = {
  promptId: string;
  batchId?: string;
  seatIndex: number;
  triggerIds: string[];
};

export type TriggerQueueState = {
  tiers: string[];
  nextId: number;
  items: TriggerItem[];
  frames: TriggerFrame[];
  pendingOrder: TriggerOrderPrompt | null;
};

export function createTriggerQueue(
  tiers: string[] = ["burst", "ordinary"],
): TriggerQueueState {
  if (!Array.isArray(tiers) || tiers.length === 0) {
    throw new TypeError("Invalid trigger tiers: expected non-empty array");
  }
  const seenTiers: Record<string, boolean> = Object.create(null);
  const outTiers: string[] = [];
  for (let i = 0; i < tiers.length; i++) {
    const t = tiers[i];
    if (typeof t !== "string" || t.length === 0) {
      throw new TypeError(`Invalid trigger tier at index ${i}`);
    }
    if (seenTiers[t]) {
      throw new Error(`Duplicate trigger tier '${t}'`);
    }
    seenTiers[t] = true;
    outTiers.push(t);
  }
  return {
    tiers: outTiers,
    nextId: 1,
    items: [],
    frames: [],
    pendingOrder: null,
  };
}

type QueueByIdCache = {
  itemsRef: TriggerItem[];
  len: number;
  nextId: number;
  first: TriggerItem | undefined;
  last: TriggerItem | undefined;
  byId: Map<string, TriggerItem> | Record<string, TriggerItem>;
};

const HAS_MAP = typeof Map === "function";
const triggerQueueCache =
  typeof WeakMap === "function"
    ? new WeakMap<TriggerQueueState, QueueByIdCache>()
    : null;

function buildById(
  items: TriggerItem[],
): Map<string, TriggerItem> | Record<string, TriggerItem> {
  const len = items.length;
  if (HAS_MAP) {
    const map = new Map<string, TriggerItem>();
    for (let i = 0; i < len; i++) {
      const item = items[i]!;
      map.set(item.id, item);
    }
    return map;
  }
  const byId: Record<string, TriggerItem> = Object.create(null);
  for (let i = 0; i < len; i++) {
    const item = items[i]!;
    byId[item.id] = item;
  }
  return byId;
}

function getById(
  byId: Map<string, TriggerItem> | Record<string, TriggerItem>,
  id: string,
): TriggerItem | undefined {
  return HAS_MAP
    ? (byId as Map<string, TriggerItem>).get(id)
    : (byId as Record<string, TriggerItem>)[id];
}

function getByIdMap(
  queue: TriggerQueueState,
): Map<string, TriggerItem> | Record<string, TriggerItem> {
  const items = queue.items;
  const len = items.length;
  const nextId = queue.nextId;
  const first = len > 0 ? items[0] : undefined;
  const last = len > 0 ? items[len - 1] : undefined;
  if (triggerQueueCache) {
    const cached = triggerQueueCache.get(queue);
    if (
      cached &&
      cached.itemsRef === items &&
      cached.len === len &&
      cached.nextId === nextId &&
      cached.first === first &&
      cached.last === last
    ) {
      return cached.byId;
    }
  }
  const byId = buildById(items);
  if (triggerQueueCache) {
    triggerQueueCache.set(queue, {
      itemsRef: items,
      len,
      nextId,
      first,
      last,
      byId,
    });
  }
  return byId;
}

function invalidateByIdCache(queue: TriggerQueueState): void {
  if (triggerQueueCache) triggerQueueCache.delete(queue);
}

function copyShallowRecord(
  raw: Record<string, unknown> | undefined,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!raw) return out;
  for (const k in raw) {
    if (!Object.prototype.hasOwnProperty.call(raw, k)) continue;
    if (k === "__proto__") {
      Object.defineProperty(out, k, {
        value: raw[k],
        enumerable: true,
        writable: true,
        configurable: true,
      });
    } else {
      out[k] = raw[k];
    }
  }
  return out;
}

export function enqueueTriggerBatch(
  queue: TriggerQueueState,
  batchId: string,
  observations: {
    dedupKey: string;
    tier: string;
    controllerSeat: number;
    sourceRef: EntityRef;
    cardId: string;
    abilityId: string;
    payload?: Record<string, unknown>;
  }[],
): TriggerItem[] {
  if (!Array.isArray(observations)) {
    throw new TypeError("Invalid trigger observations: expected array");
  }
  if (typeof batchId !== "string" || batchId.length === 0) {
    throw new TypeError("Invalid trigger batchId");
  }
  for (let i = 0; i < queue.frames.length; i++) {
    if (queue.frames[i]!.batchId === batchId) {
      throw new Error(`Trigger batch '${batchId}' is already active`);
    }
  }
  if (observations.length === 0) return [];
  const seenKeys: Record<string, boolean> = Object.create(null);
  const added: TriggerItem[] = [];
  const waitingIds: string[] = [];
  for (let i = 0; i < observations.length; i++) {
    const obs = observations[i]!;
    if (seenKeys[obs.dedupKey]) continue;
    seenKeys[obs.dedupKey] = true;
    const itemId = `trig-${queue.nextId++}`;
    const item: TriggerItem = {
      id: itemId,
      batchId,
      dedupKey: obs.dedupKey,
      tier: obs.tier,
      controllerSeat: obs.controllerSeat,
      sourceRef: {
        entityId: obs.sourceRef.entityId,
        generation: obs.sourceRef.generation,
      },
      cardId: obs.cardId,
      abilityId: obs.abilityId,
      payload: copyShallowRecord(obs.payload),
      status: "waiting",
    };
    queue.items.push(item);
    added.push(item);
    waitingIds.push(itemId);
  }
  if (added.length > 0) {
    queue.pendingOrder = null;
    queue.frames.push({
      batchId,
      waitingIds,
      runningId: null,
    });
  }
  return added;
}

function pruneTerminalItems(queue: TriggerQueueState): void {
  const len = queue.items.length;
  if (len === 0) return;
  if (queue.frames.length === 0) {
    let hasActive = false;
    for (let i = 0; i < len; i++) {
      const st = queue.items[i]!.status;
      if (st === "waiting" || st === "running") {
        hasActive = true;
        break;
      }
    }
    if (!hasActive) {
      queue.items = [];
      invalidateByIdCache(queue);
      return;
    }
    const kept: TriggerItem[] = [];
    for (let i = 0; i < len; i++) {
      const item = queue.items[i]!;
      if (item.status !== "resolved" && item.status !== "cancelled") {
        kept.push(item);
      }
    }
    queue.items = kept;
    invalidateByIdCache(queue);
    return;
  }
  const activeBatches: Record<string, boolean> = Object.create(null);
  for (let i = 0; i < queue.frames.length; i++) {
    activeBatches[queue.frames[i]!.batchId] = true;
  }
  const kept: TriggerItem[] = [];
  for (let i = 0; i < len; i++) {
    const item = queue.items[i]!;
    if (
      (item.status !== "resolved" && item.status !== "cancelled") ||
      activeBatches[item.batchId] === true
    ) {
      kept.push(item);
    }
  }
  queue.items = kept;
  invalidateByIdCache(queue);
}

function lookup(queue: TriggerQueueState, id: string) {
  if (triggerQueueCache) {
    return getById(getByIdMap(queue), id) ?? null;
  }
  for (let i = 0; i < queue.items.length; i++) {
    const item = queue.items[i]!;
    if (item.id === id) return item;
  }
  return null;
}
export function getRunningTrigger(
  queue: TriggerQueueState,
): TriggerItem | null {
  const top = queue.frames[queue.frames.length - 1];
  if (!top || !top.runningId) return null;
  return lookup(queue, top.runningId);
}

export function completeRunningTrigger(queue: TriggerQueueState): void {
  const top = queue.frames[queue.frames.length - 1];
  if (!top || !top.runningId) return;
  const item = lookup(queue, top.runningId);
  if (item && item.status === "running") item.status = "resolved";
  top.runningId = null;
  let popped = false;
  while (queue.frames.length > 0) {
    const f = queue.frames[queue.frames.length - 1]!;
    if (f.runningId !== null || f.waitingIds.length > 0) break;
    queue.frames.pop();
    popped = true;
  }
  if (popped) pruneTerminalItems(queue);
}

/**
 * Cancels a waiting or running trigger by id, updating active frames and
 * clearing any stale pendingOrder tie-break prompt.
 */
export function cancelTrigger(
  queue: TriggerQueueState,
  triggerId: string,
): boolean {
  const item = lookup(queue, triggerId);
  if (!item || item.status === "resolved" || item.status === "cancelled") {
    return false;
  }
  item.status = "cancelled";
  if (
    queue.pendingOrder &&
    queue.pendingOrder.triggerIds.indexOf(triggerId) >= 0
  ) {
    queue.pendingOrder = null;
  }
  for (let i = 0; i < queue.frames.length; i++) {
    const f = queue.frames[i]!;
    if (f.runningId === triggerId) f.runningId = null;
    if (f.waitingIds.indexOf(triggerId) >= 0) {
      const nextWaiting: string[] = [];
      for (let j = 0; j < f.waitingIds.length; j++) {
        const wid = f.waitingIds[j]!;
        if (wid !== triggerId) nextWaiting.push(wid);
      }
      f.waitingIds = nextWaiting;
    }
  }
  let popped = false;
  while (queue.frames.length > 0) {
    const f = queue.frames[queue.frames.length - 1]!;
    if (f.runningId !== null || f.waitingIds.length > 0) break;
    queue.frames.pop();
    popped = true;
  }
  if (popped) pruneTerminalItems(queue);
  return true;
}

export function settleTriggerQueue(
  queue: TriggerQueueState,
  seats: readonly SeatStatus[],
  activeSeat: number,
  direction: TurnDirection = "clockwise",
): TriggerItem | null {
  if (queue.frames.length === 0) {
    queue.pendingOrder = null;
    pruneTerminalItems(queue);
    return null;
  }

  const byId = getByIdMap(queue);
  const tiers = queue.tiers;
  const fallbackRank = tiers.length;
  const useTierMap = fallbackRank > 4;
  let tierRankMap: Record<string, number> | null = null;
  if (useTierMap) {
    tierRankMap = Object.create(null);
    for (let i = 0; i < fallbackRank; i++) {
      tierRankMap![tiers[i]!] = i;
    }
  }
  let cachedRing: number[] | null = null;
  let ringPosBySeat: Record<number, number> | null = null;
  let ringLen = 0;

  while (queue.frames.length > 0) {
    const top = queue.frames[queue.frames.length - 1]!;
    if (!top.runningId && top.waitingIds.length === 0) {
      queue.frames.pop();
      pruneTerminalItems(queue);
      continue;
    }
    if (top.runningId) {
      const running = getById(byId, top.runningId);
      if (running && running.status === "running") {
        return running;
      }
      // Recover cleanly if the running item disappeared or was cancelled/resolved externally.
      top.runningId = null;
    }

    if (!cachedRing) {
      cachedRing = orderedPriorityRing(seats, activeSeat, direction, true);
      if (cachedRing.length === 0) {
        let firstAliveSeat: number | undefined;
        for (let sIdx = 0; sIdx < seats.length; sIdx++) {
          const seat = seats[sIdx]!;
          if (!seat.eliminated) {
            firstAliveSeat = seat.seatIndex;
            break;
          }
        }
        if (firstAliveSeat !== undefined) {
          cachedRing = orderedPriorityRing(
            seats,
            firstAliveSeat,
            direction,
            true,
          );
        }
      }
      ringLen = cachedRing.length;
      if (ringLen > 8) {
        ringPosBySeat = Object.create(null);
        for (let i = 0; i < ringLen; i++) {
          ringPosBySeat![cachedRing[i]!] = i;
        }
      }
    }

    // Single pass over waitingIds tracking best (tierRank, ringPos) without per-seat dictionaries.
    let bestRank = fallbackRank + 1;
    let bestTier = "";
    let bestRingPos = ringLen + 1;
    let waitingCount = 0;
    let staleCount = 0;
    let candidates: TriggerItem[] = [];
    let hasEliminatedAtBestRank = false;

    for (let i = 0; i < top.waitingIds.length; i++) {
      const t = getById(byId, top.waitingIds[i]!);
      if (!t || t.status !== "waiting") {
        staleCount++;
        continue;
      }
      waitingCount++;
      let r: number;
      if (tierRankMap) {
        r = tierRankMap[t.tier] ?? fallbackRank;
      } else {
        const idx = tiers.indexOf(t.tier);
        r = idx >= 0 ? idx : fallbackRank;
      }
      const ringPos = ringPosBySeat
        ? ringPosBySeat[t.controllerSeat]
        : cachedRing.indexOf(t.controllerSeat);
      const effRingPos =
        ringPos !== undefined && ringPos >= 0 ? ringPos : ringLen + 1;
      const inRing = ringPos !== undefined && ringPos >= 0;

      if (r < bestRank) {
        bestRank = r;
        bestTier = t.tier;
        bestRingPos = effRingPos;
        hasEliminatedAtBestRank = !inRing;
        candidates = inRing ? [t] : [];
      } else if (
        r === bestRank &&
        (bestRank < fallbackRank || t.tier === bestTier)
      ) {
        if (!inRing) {
          hasEliminatedAtBestRank = true;
        } else if (effRingPos < bestRingPos) {
          bestRingPos = effRingPos;
          candidates = [t];
        } else if (effRingPos === bestRingPos) {
          candidates.push(t);
        }
      }
    }

    if (waitingCount === 0) {
      queue.frames.pop();
      pruneTerminalItems(queue);
      continue;
    }

    if (staleCount > 0 && staleCount * 2 >= top.waitingIds.length) {
      const compacted: string[] = [];
      for (let i = 0; i < top.waitingIds.length; i++) {
        const id = top.waitingIds[i]!;
        const t = getById(byId, id);
        if (t && t.status === "waiting") compacted.push(id);
      }
      top.waitingIds = compacted;
    }

    if (candidates.length === 0 && hasEliminatedAtBestRank) {
      const nextWaiting: string[] = [];
      for (let i = 0; i < top.waitingIds.length; i++) {
        const id = top.waitingIds[i]!;
        const t = getById(byId, id);
        if (!t || t.status !== "waiting") continue;
        let r: number;
        if (tierRankMap) {
          r = tierRankMap[t.tier] ?? fallbackRank;
        } else {
          const idx = tiers.indexOf(t.tier);
          r = idx >= 0 ? idx : fallbackRank;
        }
        if (
          r === bestRank &&
          (bestRank < fallbackRank || t.tier === bestTier)
        ) {
          t.status = "cancelled";
        } else {
          nextWaiting.push(id);
        }
      }
      top.waitingIds = nextWaiting;
      queue.pendingOrder = null;
      continue;
    }

    if (candidates.length === 1) {
      const chosen = candidates[0]!;
      const pos = top.waitingIds.indexOf(chosen.id);
      if (pos >= 0) top.waitingIds.splice(pos, 1);
      top.runningId = chosen.id;
      chosen.status = "running";
      queue.pendingOrder = null;
      return chosen;
    }

    const chosenSeat = cachedRing[bestRingPos]!;
    const pending = queue.pendingOrder;
    if (
      pending &&
      pending.batchId === top.batchId &&
      pending.seatIndex === chosenSeat &&
      pending.triggerIds.length === candidates.length
    ) {
      let samePending = true;
      for (let i = 0; i < candidates.length; i++) {
        if (pending.triggerIds[i] !== candidates[i]!.id) {
          samePending = false;
          break;
        }
      }
      if (samePending) return null;
    }
    const triggerIds = new Array<string>(candidates.length);
    for (let i = 0; i < candidates.length; i++) {
      triggerIds[i] = candidates[i]!.id;
    }
    queue.pendingOrder = {
      batchId: top.batchId,
      promptId: `order-${queue.nextId++}`,
      seatIndex: chosenSeat,
      triggerIds,
    };
    return null;
  }
  queue.pendingOrder = null;
  pruneTerminalItems(queue);
  return null;
}

export function chooseTriggerOrder(
  queue: TriggerQueueState,
  triggerId: string,
): TriggerItem | null {
  if (!queue.pendingOrder) return null;
  if (queue.pendingOrder.triggerIds.indexOf(triggerId) < 0) return null;
  const top = queue.frames[queue.frames.length - 1];
  if (
    !top ||
    top.runningId !== null ||
    (queue.pendingOrder.batchId !== undefined &&
      queue.pendingOrder.batchId !== top.batchId)
  )
    return null;
  const pos = top.waitingIds.indexOf(triggerId);
  if (pos < 0) return null;
  const chosen = lookup(queue, triggerId);
  if (
    !chosen ||
    chosen.status !== "waiting" ||
    chosen.batchId !== top.batchId ||
    chosen.controllerSeat !== queue.pendingOrder.seatIndex
  )
    return null;
  top.waitingIds.splice(pos, 1);
  top.runningId = chosen.id;
  chosen.status = "running";
  queue.pendingOrder = null;
  return chosen;
}
