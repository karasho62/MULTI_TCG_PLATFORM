import type { ClockFacts } from "./game-module.js";

export const DEFAULT_TURN_BUDGET_MS = 120_000;
export const DEFAULT_DECISION_BUDGET_MS = 120_000;
export const DEFAULT_RECONNECT_BUDGET_MS = 120_000;
export const DEFAULT_ADMISSION_TIMEOUT_MS = 30_000;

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

  constructor(
    seatCountOrIndices: number | readonly number[],
    nowMs: number,
    budgets: Partial<ClockBudgetConfig> = {},
  ) {
    this.budgets = {
      turnBudgetMs: budgets.turnBudgetMs ?? DEFAULT_TURN_BUDGET_MS,
      decisionBudgetMs: budgets.decisionBudgetMs ?? DEFAULT_DECISION_BUDGET_MS,
      reconnectBudgetMs:
        budgets.reconnectBudgetMs ?? DEFAULT_RECONNECT_BUDGET_MS,
    };
    this.lastTickMs = nowMs;
    this.seats = [];
    if (typeof seatCountOrIndices === "number") {
      for (let i = 0; i < seatCountOrIndices; i++) {
        this.seats.push({
          seatIndex: i,
          connected: false,
          turnRemainingMs: this.budgets.turnBudgetMs,
          decisionRemainingMs: this.budgets.decisionBudgetMs,
          reconnectDeadlineMs: null,
        });
      }
    } else {
      for (let i = 0; i < seatCountOrIndices.length; i++) {
        this.seats.push({
          seatIndex: seatCountOrIndices[i]!,
          connected: false,
          turnRemainingMs: this.budgets.turnBudgetMs,
          decisionRemainingMs: this.budgets.decisionBudgetMs,
          reconnectDeadlineMs: null,
        });
      }
    }
  }

  private findSeat(seatIndex: number): SeatClockState | undefined {
    const direct = this.seats[seatIndex];
    if (direct && direct.seatIndex === seatIndex) return direct;
    for (let i = 0; i < this.seats.length; i++) {
      if (this.seats[i]!.seatIndex === seatIndex) return this.seats[i];
    }
    return undefined;
  }

  setPhase(phase: RoomPhase, nowMs: number): void {
    const safeNow = this.settleElapsed(this.lastFacts, nowMs);
    this.phase = phase;
    if (phase === "playing")
      for (const seat of this.seats) {
        if (!seat.connected && seat.reconnectDeadlineMs === null)
          seat.reconnectDeadlineMs = safeNow + this.budgets.reconnectBudgetMs;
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

  syncFacts(facts: ClockFacts, nowMs: number): void {
    this.settleElapsed(this.lastFacts, nowMs);
    if (facts.turnNumber !== this.lastTurnNumber) {
      this.lastTurnNumber = facts.turnNumber;
      for (const s of this.seats) {
        s.turnRemainingMs = this.budgets.turnBudgetMs;
        this.turnExpiredAtMs[s.seatIndex] = null;
      }
    }
    const decisionKey = `${facts.turnNumber}:${facts.decisionClockRunning ? "1" : "0"}:${facts.decisionSeats.join(",")}:${facts.decisionId ?? ""}`;
    if (decisionKey !== this.lastDecisionKey) {
      this.lastDecisionKey = decisionKey;
      for (const seatIdx of facts.decisionSeats) {
        const s = this.findSeat(seatIdx);
        if (s) {
          s.decisionRemainingMs = this.budgets.decisionBudgetMs;
          this.decisionExpiredAtMs[seatIdx] = null;
        }
      }
    }
    this.saveFacts(facts);
  }
  private saveFacts(facts: ClockFacts) {
    this.lastFacts = {
      ...facts,
      decisionSeats: facts.decisionSeats.slice(),
      turnOwnerSeats: facts.turnOwnerSeats.slice(),
    };
  }
  private settleElapsed(facts: ClockFacts | null, nowMs: number): number {
    const prev = this.lastTickMs;
    const safeNow = Math.max(prev, nowMs);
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
      const field = decision ? "decisionRemainingMs" : "turnRemainingMs";
      const expired = decision
        ? this.decisionExpiredAtMs
        : this.turnExpiredAtMs;
      for (const idx of indices) {
        const seat = this.findSeat(idx);
        if (!seat || seat[field] <= 0) continue;
        const remaining = seat[field];
        seat[field] = Math.max(0, remaining - delta);
        if (!seat[field]) expired[idx] = prev + remaining;
      }
    }
    return safeNow;
  }

  /**
   * Advances clocks by elapsed ms and returns any earliest-due expiries (supports simultaneous expiries).
   */
  tick(facts: ClockFacts, nowMs: number): ClockExpiry[] {
    this.saveFacts(facts);
    const safeNow = this.settleElapsed(facts, nowMs);

    if (this.phase !== "playing" || facts.terminal) return [];

    const expiries: ClockExpiry[] = [];

    for (const s of this.seats) {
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
      for (const idx of facts.decisionSeats) {
        const s = this.findSeat(idx);
        if (!s) continue;

        if (s.decisionRemainingMs === 0) {
          expiries.push({
            kind: "decision",
            seatIndex: s.seatIndex,
            expiredAtMs: this.decisionExpiredAtMs[idx] ?? safeNow,
          });
        }
      }
    } else if (facts.turnClockRunning && facts.turnOwnerSeats.length > 0) {
      for (const idx of facts.turnOwnerSeats) {
        const s = this.findSeat(idx);
        if (!s) continue;

        if (s.turnRemainingMs === 0) {
          expiries.push({
            kind: "turn",
            seatIndex: s.seatIndex,
            expiredAtMs: this.turnExpiredAtMs[idx] ?? safeNow,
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
    return {
      phase: this.phase,
      serverNowMs: Math.max(this.lastTickMs, nowMs),
      turnNumber: facts.turnNumber,
      turnOwnerSeats: facts.turnOwnerSeats.slice(),
      decisionSeats: facts.decisionSeats.slice(),
      turnClockRunning: facts.turnClockRunning,
      decisionClockRunning: facts.decisionClockRunning,
      seats: this.seats.map((s) => ({ ...s })),
    };
  }
}
