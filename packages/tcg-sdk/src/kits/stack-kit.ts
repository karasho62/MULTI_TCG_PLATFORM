import {
  orderedPriorityRing,
  type SeatStatus,
  type TurnDirection,
} from "@tcg/platform-kernel";

/**
 * Opt-in LIFO Chain/Stack & multi-seat Action Step priority tracker.
 * Supports 2-player, 2v2 team, and 3-4P Battle Royale / FFA priority rings.
 */

export type PriorityWindowState = {
  windowId: string;
  order: number[];
  currentIndex: number;
  consecutivePasses: number;
};

export function openPriorityWindow(params: {
  windowId: string;
  seats: readonly SeatStatus[];
  startSeat: number;
  direction?: TurnDirection;
  includeStart?: boolean;
}): PriorityWindowState {
  const order = orderedPriorityRing(
    params.seats,
    params.startSeat,
    params.direction ?? "clockwise",
    params.includeStart ?? false,
  );
  return {
    windowId: params.windowId,
    order,
    currentIndex: 0,
    consecutivePasses: 0,
  };
}

export function currentPrioritySeat(
  window: PriorityWindowState,
): number | null {
  if (window.order.length === 0) return null;
  return window.order[window.currentIndex % window.order.length] ?? null;
}

export function recordPriorityPass(window: PriorityWindowState): {
  closed: boolean;
  nextSeat: number | null;
} {
  window.consecutivePasses++;
  if (window.consecutivePasses >= window.order.length) {
    return { closed: true, nextSeat: null };
  }
  window.currentIndex = (window.currentIndex + 1) % window.order.length;
  return { closed: false, nextSeat: currentPrioritySeat(window) };
}

export function recordPriorityAction(window: PriorityWindowState): {
  nextSeat: number | null;
} {
  window.consecutivePasses = 0;
  window.currentIndex = (window.currentIndex + 1) % window.order.length;
  return { nextSeat: currentPrioritySeat(window) };
}
