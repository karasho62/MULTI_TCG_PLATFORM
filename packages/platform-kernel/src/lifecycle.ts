import type { ClockFacts } from "./game-module.js";
import { isFiniteNumber, isSafeNonNegativeInt } from "./json.js";

export const DEFAULT_TURN_BUDGET_MS = 120_000;
export const DEFAULT_DECISION_BUDGET_MS = 120_000;
export const DEFAULT_RECONNECT_BUDGET_MS = 120_000;
export const DEFAULT_ADMISSION_TIMEOUT_MS = 30_000;

function nonNegativeFinite(
  value: number | undefined,
  fallback: number,
): number {
  if (!isFiniteNumber(value)) return fallback;
  return Math.max(0, value);
}

function decisionKeyFor(facts: ClockFacts): string {
  return `${facts.turnNumber}:${facts.decisionClockRunning ? "1" : "0"}:${facts.decisionSeats.join(",")}:${facts.decisionId ?? ""}`;
}

function intArraysEqual(a: readonly number[], b: readonly number[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function factsEqual(a: ClockFacts, b: ClockFacts): boolean {
  return (
    a.terminal === b.terminal &&
    a.turnNumber === b.turnNumber &&
    a.turnClockRunning === b.turnClockRunning &&
    a.decisionClockRunning === b.decisionClockRunning &&
    a.decisionId === b.decisionId &&
    intArraysEqual(a.turnOwnerSeats, b.turnOwnerSeats) &&
    intArraysEqual(a.decisionSeats, b.decisionSeats)
  );
}

export type RoomPhase =
  "waiting_for_players" | "opening" | "playing" | "closing" | "closed";

export type SeatClockState = {
  seatIndex: number;
  connected: boolean;
  turnRemainingMs: number;
  decisionRemainingMs: number;
  reconnectDeadlineMs: number | null;
};

export type ClockBudgetConfig = {
  turnBudgetMs: number;
  decisionBudgetMs: number;
  reconnectBudgetMs: number;
};

export type ClockSnapshot = {
  phase: RoomPhase;
  serverNowMs: number;
  turnNumber: number;
  turnOwnerSeats: number[];
  decisionSeats: number[];
  turnClockRunning: boolean;
  decisionClockRunning: boolean;
  seats: SeatClockState[];
};

export type ClockExpiry = {
  kind: "disconnect" | "decision" | "turn";
  seatIndex: number;
  expiredAtMs: number;
};

export class LifecycleClockManager {
  private readonly budgets: ClockBudgetConfig;
  private phase: RoomPhase = "waiting_for_players";
  private lastTickMs: number;
  private lastFacts: ClockFacts | null = null;
  private readonly turnExpiredAtMs: Record<number, number | null> =
    Object.create(null);
  private readonly decisionExpiredAtMs: Record<number, number | null> =
    Object.create(null);
  private lastTurnNumber = -1;
  private lastDecisionKey = "";
  private readonly seats: SeatClockState[];
  private readonly seatByIndex: Record<number, SeatClockState> =
    Object.create(null);

  constructor(
    seatCountOrIndices: number | readonly number[],
    nowMs: number,
    budgets: Partial<ClockBudgetConfig> = {},
  ) {
    this.budgets = {
      turnBudgetMs: nonNegativeFinite(
        budgets.turnBudgetMs,
        DEFAULT_TURN_BUDGET_MS,
      ),
      decisionBudgetMs: nonNegativeFinite(
        budgets.decisionBudgetMs,
        DEFAULT_DECISION_BUDGET_MS,
      ),
      reconnectBudgetMs: nonNegativeFinite(
        budgets.reconnectBudgetMs,
        DEFAULT_RECONNECT_BUDGET_MS,
      ),
    };
    this.lastTickMs = isFiniteNumber(nowMs) ? nowMs : 0;
    this.seats = [];
    if (typeof seatCountOrIndices === "number") {
      const count = isFinite(seatCountOrIndices)
        ? Math.max(0, Math.floor(seatCountOrIndices))
        : 0;
      for (let i = 0; i < count; i++) {
        const seatState: SeatClockState = {
          seatIndex: i,
          connected: false,
          turnRemainingMs: this.budgets.turnBudgetMs,
          decisionRemainingMs: this.budgets.decisionBudgetMs,
          reconnectDeadlineMs: null,
        };
        this.seats.push(seatState);
        this.seatByIndex[i] = seatState;
      }
    } else {
      for (let i = 0; i < seatCountOrIndices.length; i++) {
        const seatIndex = seatCountOrIndices[i]!;
        if (!isSafeNonNegativeInt(seatIndex) || this.seatByIndex[seatIndex]) {
          continue;
        }
        const seatState: SeatClockState = {
          seatIndex,
          connected: false,
          turnRemainingMs: this.budgets.turnBudgetMs,
          decisionRemainingMs: this.budgets.decisionBudgetMs,
          reconnectDeadlineMs: null,
        };
        this.seats.push(seatState);
        this.seatByIndex[seatIndex] = seatState;
      }
    }
  }

  private findSeat(seatIndex: number): SeatClockState | undefined {
    return isSafeNonNegativeInt(seatIndex)
      ? this.seatByIndex[seatIndex]
      : undefined;
  }

  areAllSeatsConnected(): boolean {
    for (let i = 0; i < this.seats.length; i++) {
      if (!this.seats[i]!.connected) return false;
    }
    return true;
  }

  setPhase(phase: RoomPhase, nowMs: number): void {
    const safeNow = this.settleElapsed(this.lastFacts, nowMs);
    this.phase = phase;
    if (phase === "playing") {
      for (let i = 0; i < this.seats.length; i++) {
        const seat = this.seats[i]!;
        if (!seat.connected && seat.reconnectDeadlineMs === null) {
          seat.reconnectDeadlineMs = safeNow + this.budgets.reconnectBudgetMs;
        }
      }
    }
  }

  getPhase(): RoomPhase {
    return this.phase;
  }

  markConnected(seatIndex: number, nowMs: number): void {
    this.settleElapsed(this.lastFacts, nowMs);
    const s = this.findSeat(seatIndex);
    if (!s) return;
    s.connected = true;
    s.reconnectDeadlineMs = null;
  }

  markDisconnected(seatIndex: number, nowMs: number): void {
    const safeNow = this.settleElapsed(this.lastFacts, nowMs);
    const s = this.findSeat(seatIndex);
    if (!s) return;
    s.connected = false;
    if (this.phase === "playing" && s.reconnectDeadlineMs === null) {
      s.reconnectDeadlineMs = safeNow + this.budgets.reconnectBudgetMs;
    }
  }

  /**
   * Adds a bounded bonus to a seat's remaining turn budget, capped at `min(turnBudgetMs, maxMs)`.
   * Never modifies decision or reconnect budgets.
   */
  extendTurnBudget(seatIndex: number, bonusMs: number, maxMs?: number): number {
    const s = this.findSeat(seatIndex);
    if (!s) return 0;
    if (!isFiniteNumber(bonusMs) || bonusMs <= 0) {
      return s.turnRemainingMs;
    }
    const ceiling =
      maxMs !== undefined && isFiniteNumber(maxMs) && maxMs >= 0
        ? Math.min(this.budgets.turnBudgetMs, maxMs)
        : this.budgets.turnBudgetMs;
    const next = Math.min(ceiling, s.turnRemainingMs + bonusMs);
    if (next > s.turnRemainingMs) {
      s.turnRemainingMs = next;
      if (next > 0) {
        this.turnExpiredAtMs[s.seatIndex] = null;
      }
    }
    return s.turnRemainingMs;
  }

  syncFacts(facts: ClockFacts, nowMs: number): void {
    const safeNow = this.settleElapsed(this.lastFacts, nowMs);
    if (facts.turnNumber !== this.lastTurnNumber) {
      this.lastTurnNumber = facts.turnNumber;
      for (let i = 0; i < this.seats.length; i++) {
        const s = this.seats[i]!;
        s.turnRemainingMs = this.budgets.turnBudgetMs;
        this.turnExpiredAtMs[s.seatIndex] =
          this.budgets.turnBudgetMs === 0 ? safeNow : null;
      }
    }
    const decisionKey = decisionKeyFor(facts);
    if (decisionKey !== this.lastDecisionKey) {
      this.lastDecisionKey = decisionKey;
      for (let i = 0; i < facts.decisionSeats.length; i++) {
        const seatIdx = facts.decisionSeats[i]!;
        const s = this.findSeat(seatIdx);
        if (s) {
          s.decisionRemainingMs = this.budgets.decisionBudgetMs;
          this.decisionExpiredAtMs[seatIdx] =
            this.budgets.decisionBudgetMs === 0 ? safeNow : null;
        }
      }
    }
    this.saveFacts(facts);
  }
  private saveFacts(facts: ClockFacts) {
    if (this.lastFacts !== null && factsEqual(this.lastFacts, facts)) {
      return;
    }
    const saved: ClockFacts = {
      terminal: facts.terminal,
      turnNumber: facts.turnNumber,
      turnOwnerSeats: facts.turnOwnerSeats.slice(),
      decisionSeats: facts.decisionSeats.slice(),
      turnClockRunning: facts.turnClockRunning,
      decisionClockRunning: facts.decisionClockRunning,
    };
    if (facts.decisionId !== undefined) saved.decisionId = facts.decisionId;
    if (facts.eliminatedSeats !== undefined) {
      saved.eliminatedSeats = facts.eliminatedSeats.slice();
    }
    this.lastFacts = saved;
  }
  private settleElapsed(facts: ClockFacts | null, nowMs: number): number {
    const prev = this.lastTickMs;
    const safeNow = isFiniteNumber(nowMs) ? Math.max(prev, nowMs) : prev;
    const delta = safeNow - prev;
    this.lastTickMs = safeNow;
    if (delta > 0 && this.phase === "playing" && facts && !facts.terminal) {
      const decision =
        facts.decisionClockRunning && facts.decisionSeats.length > 0;
      const indices = decision
        ? facts.decisionSeats
        : facts.turnClockRunning
          ? facts.turnOwnerSeats
          : [];
      if (indices.length === 0) return safeNow;
      const field = decision ? "decisionRemainingMs" : "turnRemainingMs";
      const expired = decision
        ? this.decisionExpiredAtMs
        : this.turnExpiredAtMs;
      const seen: Record<number, boolean> | null =
        indices.length > 1 ? Object.create(null) : null;
      for (let i = 0; i < indices.length; i++) {
        const idx = indices[i]!;
        if (seen) {
          if (seen[idx]) continue;
          seen[idx] = true;
        }
        const seat = this.findSeat(idx);
        if (!seat) continue;
        if (seat[field] <= 0) {
          expired[idx] ??= prev;
          continue;
        }
        const remaining = seat[field];
        seat[field] = Math.max(0, remaining - delta);
        if (seat[field] === 0) expired[idx] = prev + remaining;
      }
    }
    return safeNow;
  }

  /**
   * Advances clocks by elapsed ms and returns any earliest-due expiries (supports simultaneous expiries).
   */
  tick(facts: ClockFacts, nowMs: number): ClockExpiry[] {
    const decisionKey = decisionKeyFor(facts);
    let safeNow: number;
    if (this.lastFacts === null) {
      this.lastTurnNumber = facts.turnNumber;
      this.lastDecisionKey = decisionKey;
      const startMs = this.lastTickMs;
      if (this.budgets.turnBudgetMs === 0) {
        for (let i = 0; i < this.seats.length; i++) {
          const s = this.seats[i]!;
          this.turnExpiredAtMs[s.seatIndex] ??= startMs;
        }
      }
      if (this.budgets.decisionBudgetMs === 0) {
        for (let i = 0; i < facts.decisionSeats.length; i++) {
          const idx = facts.decisionSeats[i]!;
          this.decisionExpiredAtMs[idx] ??= startMs;
        }
      }
      this.saveFacts(facts);
      safeNow = this.settleElapsed(facts, nowMs);
    } else if (
      facts.turnNumber !== this.lastTurnNumber ||
      decisionKey !== this.lastDecisionKey
    ) {
      this.syncFacts(facts, nowMs);
      safeNow = this.lastTickMs;
    } else {
      this.saveFacts(facts);
      safeNow = this.settleElapsed(facts, nowMs);
    }

    if (this.phase !== "playing" || facts.terminal) return [];

    const expiries: ClockExpiry[] = [];

    for (let i = 0; i < this.seats.length; i++) {
      const s = this.seats[i]!;
      if (!s.connected && s.reconnectDeadlineMs !== null) {
        if (safeNow >= s.reconnectDeadlineMs) {
          expiries.push({
            kind: "disconnect",
            seatIndex: s.seatIndex,
            expiredAtMs: s.reconnectDeadlineMs,
          });
        }
      }
    }

    if (facts.decisionClockRunning && facts.decisionSeats.length > 0) {
      const seen: Record<number, boolean> = Object.create(null);
      for (let i = 0; i < facts.decisionSeats.length; i++) {
        const idx = facts.decisionSeats[i]!;
        if (seen[idx]) continue;
        seen[idx] = true;
        const s = this.findSeat(idx);
        if (!s) continue;

        if (s.decisionRemainingMs <= 0) {
          const expiredAtMs = (this.decisionExpiredAtMs[idx] ??= safeNow);
          expiries.push({
            kind: "decision",
            seatIndex: s.seatIndex,
            expiredAtMs,
          });
        }
      }
    } else if (facts.turnClockRunning && facts.turnOwnerSeats.length > 0) {
      const seen: Record<number, boolean> = Object.create(null);
      for (let i = 0; i < facts.turnOwnerSeats.length; i++) {
        const idx = facts.turnOwnerSeats[i]!;
        if (seen[idx]) continue;
        seen[idx] = true;
        const s = this.findSeat(idx);
        if (!s) continue;

        if (s.turnRemainingMs <= 0) {
          const expiredAtMs = (this.turnExpiredAtMs[idx] ??= safeNow);
          expiries.push({
            kind: "turn",
            seatIndex: s.seatIndex,
            expiredAtMs,
          });
        }
      }
    }

    if (expiries.length <= 1) return expiries;
    let earliest = expiries[0]!.expiredAtMs;
    for (let i = 1; i < expiries.length; i++) {
      if (expiries[i]!.expiredAtMs < earliest) {
        earliest = expiries[i]!.expiredAtMs;
      }
    }
    const out: ClockExpiry[] = [];
    for (let i = 0; i < expiries.length; i++) {
      if (expiries[i]!.expiredAtMs === earliest) out.push(expiries[i]!);
    }
    return out;
  }

  snapshot(facts: ClockFacts, nowMs: number): ClockSnapshot {
    const safeNow = isFiniteNumber(nowMs)
      ? Math.max(this.lastTickMs, nowMs)
      : this.lastTickMs;
    const seats: SeatClockState[] = new Array(this.seats.length);
    for (let i = 0; i < this.seats.length; i++) {
      const s = this.seats[i]!;
      seats[i] = {
        seatIndex: s.seatIndex,
        connected: s.connected,
        turnRemainingMs: s.turnRemainingMs,
        decisionRemainingMs: s.decisionRemainingMs,
        reconnectDeadlineMs: s.reconnectDeadlineMs,
      };
    }
    return {
      phase: this.phase,
      serverNowMs: safeNow,
      turnNumber: facts.turnNumber,
      turnOwnerSeats: facts.turnOwnerSeats.slice(),
      decisionSeats: facts.decisionSeats.slice(),
      turnClockRunning: facts.turnClockRunning,
      decisionClockRunning: facts.decisionClockRunning,
      seats,
    };
  }
}
