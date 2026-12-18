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
  closed?: boolean;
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
    closed: order.length === 0,
  };
}

function isClosed(window: PriorityWindowState): boolean {
  const passes = Math.max(0, truncInt(window.consecutivePasses));
  return (
    window.closed === true ||
    window.order.length === 0 ||
    passes >= window.order.length
  );
}

function truncInt(n: number): number {
  if (typeof n !== "number" || !isFinite(n)) return 0;
  return n < 0 ? Math.ceil(n) : Math.floor(n);
}

export function currentPrioritySeat(
  window: PriorityWindowState,
): number | null {
  if (isClosed(window)) return null;
  const len = window.order.length;
  const idx = ((truncInt(window.currentIndex) % len) + len) % len;
  return window.order[idx] ?? null;
}

/**
 * Returns how many consecutive passes remain before an open priority window
 * closes, or `0` when the window is already closed.
 */
export function remainingPriorityPasses(window: PriorityWindowState): number {
  if (isClosed(window)) return 0;
  const passes = Math.max(0, truncInt(window.consecutivePasses));
  return Math.max(0, window.order.length - passes);
}

export function recordPriorityPass(window: PriorityWindowState): {
  closed: boolean;
  nextSeat: number | null;
} {
  if (!isClosed(window)) {
    const passes = Math.max(0, truncInt(window.consecutivePasses));
    window.consecutivePasses = Math.min(window.order.length, passes + 1);
  }
  if (isClosed(window)) {
    window.closed = true;
    return { closed: true, nextSeat: null };
  }
  const len = window.order.length;
  const curIdx = ((truncInt(window.currentIndex) % len) + len) % len;
  window.currentIndex = (curIdx + 1) % len;
  return { closed: false, nextSeat: currentPrioritySeat(window) };
}

export function recordPriorityAction(window: PriorityWindowState): {
  nextSeat: number | null;
} {
  if (isClosed(window)) {
    window.closed = true;
    return { nextSeat: null };
  }
  const len = window.order.length;
  const curIdx = ((truncInt(window.currentIndex) % len) + len) % len;
  window.consecutivePasses = 0;
  window.currentIndex = (curIdx + 1) % len;
  return { nextSeat: currentPrioritySeat(window) };
}

/**
 * Removes an eliminated seat from an active priority window, preserving the current
 * holder (or advancing to the next remaining seat if the current holder left) and
 * closing the window if no active seats remain or every remaining seat has passed.
 */
export function removePrioritySeat(
  window: PriorityWindowState,
  seatIndex: number,
): { closed: boolean; nextSeat: number | null } {
  if (isClosed(window)) {
    window.closed = true;
    return { closed: true, nextSeat: null };
  }
  if (
    typeof seatIndex !== "number" ||
    !isFinite(seatIndex) ||
    Math.floor(seatIndex) !== seatIndex ||
    seatIndex < 0
  ) {
    return { closed: false, nextSeat: currentPrioritySeat(window) };
  }
  let idx = window.order.indexOf(seatIndex);
  if (idx < 0) {
    return { closed: false, nextSeat: currentPrioritySeat(window) };
  }
  while (idx >= 0) {
    const oldLen = window.order.length;
    const curIdx = ((truncInt(window.currentIndex) % oldLen) + oldLen) % oldLen;
    const backDist = (curIdx - idx + oldLen) % oldLen;
    let passes = Math.max(
      0,
      Math.min(oldLen, truncInt(window.consecutivePasses)),
    );
    if (backDist >= 1 && backDist <= passes) {
      passes = Math.max(0, passes - 1);
    }
    window.order.splice(idx, 1);
    window.consecutivePasses = Math.min(window.order.length, passes);
    if (window.order.length === 0) {
      window.currentIndex = 0;
      window.closed = true;
      return { closed: true, nextSeat: null };
    }
    if (idx < curIdx) {
      window.currentIndex = curIdx - 1;
    } else if (idx === curIdx) {
      window.currentIndex = curIdx % window.order.length;
    } else {
      window.currentIndex = curIdx;
    }
    idx = window.order.indexOf(seatIndex);
  }
  if (isClosed(window)) {
    window.closed = true;
    return { closed: true, nextSeat: null };
  }
  return { closed: false, nextSeat: currentPrioritySeat(window) };
}
