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
  return {
    tiers: tiers.slice(),
    nextId: 1,
    items: [],
    frames: [],
    pendingOrder: null,
  };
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
  if (observations.length === 0) return [];
  const seenKeys = new Set<string>();
  const added: TriggerItem[] = [];
  for (let i = 0; i < observations.length; i++) {
    const obs = observations[i]!;
    if (seenKeys.has(obs.dedupKey)) continue;
    seenKeys.add(obs.dedupKey);
    const item: TriggerItem = {
      id: `trig-${queue.nextId++}`,
      batchId,
      dedupKey: obs.dedupKey,
      tier: obs.tier,
      controllerSeat: obs.controllerSeat,
      sourceRef: { ...obs.sourceRef },
      cardId: obs.cardId,
      abilityId: obs.abilityId,
      payload: obs.payload ? { ...obs.payload } : {},
      status: "waiting",
    };
    queue.items.push(item);
    added.push(item);
  }
  if (added.length > 0) {
    queue.frames.push({
      batchId,
      waitingIds: added.map((t) => t.id),
      runningId: null,
    });
  }
  return added;
}

export function getRunningTrigger(
  queue: TriggerQueueState,
): TriggerItem | null {
  const top = queue.frames[queue.frames.length - 1];
  if (!top || !top.runningId) return null;
  return queue.items.find((t) => t.id === top.runningId) ?? null;
}

export function completeRunningTrigger(queue: TriggerQueueState): void {
  const top = queue.frames[queue.frames.length - 1];
  if (!top || !top.runningId) return;
  const item = queue.items.find((t) => t.id === top.runningId);
  if (item && item.status === "running") item.status = "resolved";
  top.runningId = null;
}

export function settleTriggerQueue(
  queue: TriggerQueueState,
  seats: readonly SeatStatus[],
  activeSeat: number,
  direction: TurnDirection = "clockwise",
): TriggerItem | null {
  while (queue.frames.length > 0) {
    const top = queue.frames[queue.frames.length - 1]!;
    if (!top.runningId && top.waitingIds.length === 0) {
      queue.frames.pop();
    } else {
      break;
    }
  }
  if (queue.frames.length === 0) {
    queue.pendingOrder = null;
    return null;
  }
  const top = queue.frames[queue.frames.length - 1]!;
  if (top.runningId) {
    return queue.items.find((t) => t.id === top.runningId) ?? null;
  }
  const waiting = top.waitingIds
    .map((id) => queue.items.find((t) => t.id === id))
    .filter((t): t is TriggerItem => t !== undefined && t.status === "waiting");

  if (waiting.length === 0) {
    top.waitingIds = [];
    return settleTriggerQueue(queue, seats, activeSeat, direction);
  }

  // Pick highest priority tier present
  let selectedTier = waiting[0]!.tier;
  for (let i = 0; i < queue.tiers.length; i++) {
    const tier = queue.tiers[i]!;
    if (waiting.some((w) => w.tier === tier)) {
      selectedTier = tier;
      break;
    }
  }
  const tierGroup = waiting.filter((w) => w.tier === selectedTier);

  // Pick earliest seat in priority ring starting from activeSeat
  const ring = orderedPriorityRing(seats, activeSeat, direction, true);
  let chosenSeat = tierGroup[0]!.controllerSeat;
  for (let i = 0; i < ring.length; i++) {
    const s = ring[i]!;
    if (tierGroup.some((w) => w.controllerSeat === s)) {
      chosenSeat = s;
      break;
    }
  }
  const candidates = tierGroup.filter((w) => w.controllerSeat === chosenSeat);
  if (candidates.length === 1) {
    const chosen = candidates[0]!;
    top.waitingIds = top.waitingIds.filter((id) => id !== chosen.id);
    top.runningId = chosen.id;
    chosen.status = "running";
    queue.pendingOrder = null;
    return chosen;
  }
  queue.pendingOrder = {
    promptId: `order-${queue.nextId++}`,
    seatIndex: chosenSeat,
    triggerIds: candidates.map((c) => c.id),
  };
  return null;
}

export function chooseTriggerOrder(
  queue: TriggerQueueState,
  triggerId: string,
): TriggerItem | null {
  if (!queue.pendingOrder) return null;
  if (queue.pendingOrder.triggerIds.indexOf(triggerId) < 0) return null;
  const top = queue.frames[queue.frames.length - 1];
  if (!top) return null;
  const chosen = queue.items.find((t) => t.id === triggerId);
  if (!chosen) return null;
  top.waitingIds = top.waitingIds.filter((id) => id !== chosen.id);
  top.runningId = chosen.id;
  chosen.status = "running";
  queue.pendingOrder = null;
  return chosen;
}
