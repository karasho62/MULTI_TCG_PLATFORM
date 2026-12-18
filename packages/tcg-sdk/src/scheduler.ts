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
  const seenKeys: Record<string, boolean> = Object.create(null);
  const added: TriggerItem[] = [];
  for (let i = 0; i < observations.length; i++) {
    const obs = observations[i]!;
    if (seenKeys[obs.dedupKey]) continue;
    seenKeys[obs.dedupKey] = true;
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
    queue.pendingOrder = null;
    queue.frames.push({
      batchId,
      waitingIds: added.map((t) => t.id),
      runningId: null,
    });
  }
  return added;
}

function pruneTerminalItems(queue: TriggerQueueState): void {
  if (queue.items.length === 0) return;
  if (queue.frames.length === 0) {
    const hasActive = queue.items.some(
      (item) => item.status === "waiting" || item.status === "running",
    );
    queue.items = hasActive
      ? queue.items.filter(
          (item) => item.status !== "resolved" && item.status !== "cancelled",
        )
      : [];
    return;
  }
  const activeBatches: Record<string, boolean> = Object.create(null);
  for (let i = 0; i < queue.frames.length; i++) {
    activeBatches[queue.frames[i]!.batchId] = true;
  }
  queue.items = queue.items.filter(
    (item) =>
      (item.status !== "resolved" && item.status !== "cancelled") ||
      activeBatches[item.batchId] === true,
  );
}

function lookup(queue: TriggerQueueState, id: string) {
  for (const item of queue.items) if (item.id === id) return item;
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
      f.waitingIds = f.waitingIds.filter((id) => id !== triggerId);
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
  const byId: Record<string, TriggerItem> = Object.create(null);
  for (let i = 0; i < queue.items.length; i++) {
    const item = queue.items[i]!;
    byId[item.id] = item;
  }
  while (queue.frames.length > 0) {
    const top = queue.frames[queue.frames.length - 1]!;
    if (!top.runningId && top.waitingIds.length === 0) {
      queue.frames.pop();
      pruneTerminalItems(queue);
      continue;
    }
    if (top.runningId) {
      const running = byId[top.runningId];
      if (running && running.status === "running") {
        return running;
      }
      // Recover cleanly if the running item disappeared or was cancelled/resolved externally.
      top.runningId = null;
    }
    const waiting: TriggerItem[] = [];
    for (let i = 0; i < top.waitingIds.length; i++) {
      const t = byId[top.waitingIds[i]!];
      if (t && t.status === "waiting") waiting.push(t);
    }

    if (waiting.length === 0) {
      queue.frames.pop();
      pruneTerminalItems(queue);
      continue;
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
    let ring = orderedPriorityRing(seats, activeSeat, direction, true);
    if (ring.length === 0) {
      const firstAlive = seats.find((s) => !s.eliminated);
      if (firstAlive) {
        ring = orderedPriorityRing(
          seats,
          firstAlive.seatIndex,
          direction,
          true,
        );
      }
    }
    let chosenSeat: number | undefined;
    for (let i = 0; i < ring.length; i++) {
      const s = ring[i]!;
      if (tierGroup.some((w) => w.controllerSeat === s)) {
        chosenSeat = s;
        break;
      }
    }
    if (chosenSeat === undefined) {
      for (const item of tierGroup) item.status = "cancelled";
      top.waitingIds = waiting
        .filter((item) => item.status === "waiting")
        .map((item) => item.id);
      queue.pendingOrder = null;
      continue;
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
    const pending = queue.pendingOrder;
    if (
      pending &&
      pending.batchId === top.batchId &&
      pending.seatIndex === chosenSeat &&
      pending.triggerIds.length === candidates.length &&
      candidates.every((item, i) => pending.triggerIds[i] === item.id)
    )
      return null;
    queue.pendingOrder = {
      batchId: top.batchId,
      promptId: `order-${queue.nextId++}`,
      seatIndex: chosenSeat,
      triggerIds: candidates.map((c) => c.id),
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
      queue.pendingOrder.batchId !== top.batchId) ||
    top.waitingIds.indexOf(triggerId) < 0
  )
    return null;
  const chosen = lookup(queue, triggerId);
  if (
    !chosen ||
    chosen.status !== "waiting" ||
    chosen.batchId !== top.batchId ||
    chosen.controllerSeat !== queue.pendingOrder.seatIndex
  )
    return null;
  top.waitingIds = top.waitingIds.filter((id) => id !== chosen.id);
  top.runningId = chosen.id;
  chosen.status = "running";
  queue.pendingOrder = null;
  return chosen;
}
