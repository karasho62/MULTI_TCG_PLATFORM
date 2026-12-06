import type { ClockFacts } from "./game-module.js";

export const DEFAULT_TURN_BUDGET_MS = 120_000;
export const DEFAULT_DECISION_BUDGET_MS = 120_000;
export const DEFAULT_RECONNECT_BUDGET_MS = 120_000;
export const DEFAULT_ADMISSION_TIMEOUT_MS = 30_000;

export type RoomPhase =
  | "waiting_for_players"
  | "opening"
  | "playing"
  | "closing"
  | "closed";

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
  private lastTurnNumber = -1;
  private lastDecisionKey = "";
  private readonly seats: SeatClockState[];

  constructor(
    seatCount: number,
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
    for (let i = 0; i < seatCount; i++) {
      this.seats.push({
        seatIndex: i,
        connected: false,
        turnRemainingMs: this.budgets.turnBudgetMs,
        decisionRemainingMs: this.budgets.decisionBudgetMs,
        reconnectDeadlineMs: null,
      });
    }
  }

  setPhase(phase: RoomPhase, nowMs: number): void {
    this.phase = phase;
    this.lastTickMs = Math.max(this.lastTickMs, nowMs);
  }

  getPhase(): RoomPhase {
    return this.phase;
  }

  markConnected(seatIndex: number, nowMs: number): void {
    const s = this.seats[seatIndex];
    if (!s) return;
    s.connected = true;
    s.reconnectDeadlineMs = null;
    this.lastTickMs = Math.max(this.lastTickMs, nowMs);
  }

  markDisconnected(seatIndex: number, nowMs: number): void {
    const s = this.seats[seatIndex];
    if (!s) return;
    s.connected = false;
    if (this.phase === "playing" && s.reconnectDeadlineMs === null) {
      s.reconnectDeadlineMs = nowMs + this.budgets.reconnectBudgetMs;
    }
  }

  syncFacts(facts: ClockFacts, nowMs: number): void {
    if (facts.turnNumber !== this.lastTurnNumber) {
      this.lastTurnNumber = facts.turnNumber;
      for (const s of this.seats) {
        s.turnRemainingMs = this.budgets.turnBudgetMs;
      }
    }
    const decisionKey = `${facts.turnNumber}:${facts.decisionSeats.join(",")}`;
    if (decisionKey !== this.lastDecisionKey) {
      this.lastDecisionKey = decisionKey;
      for (const seatIdx of facts.decisionSeats) {
        const s = this.seats[seatIdx];
        if (s) s.decisionRemainingMs = this.budgets.decisionBudgetMs;
      }
    }
    this.lastTickMs = Math.max(this.lastTickMs, nowMs);
  }

  /**
   * Advances clocks by elapsed ms and returns any earliest-due expiries (supports simultaneous expiries).
   */
  tick(facts: ClockFacts, nowMs: number): ClockExpiry[] {
    const safeNow = Math.max(this.lastTickMs, nowMs);
    const delta = safeNow - this.lastTickMs;
    this.lastTickMs = safeNow;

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
        const s = this.seats[idx];
        if (!s) continue;
        s.decisionRemainingMs = Math.max(0, s.decisionRemainingMs - delta);
        if (s.decisionRemainingMs === 0) {
          expiries.push({
            kind: "decision",
            seatIndex: s.seatIndex,
            expiredAtMs: safeNow,
          });
        }
      }
    } else if (facts.turnClockRunning && facts.turnOwnerSeats.length > 0) {
      for (const idx of facts.turnOwnerSeats) {
        const s = this.seats[idx];
        if (!s) continue;
        s.turnRemainingMs = Math.max(0, s.turnRemainingMs - delta);
        if (s.turnRemainingMs === 0) {
          expiries.push({
            kind: "turn",
            seatIndex: s.seatIndex,
            expiredAtMs: safeNow,
          });
        }
      }
    }

    if (expiries.length <= 1) return expiries;
    const earliest = Math.min(...expiries.map((e) => e.expiredAtMs));
    return expiries.filter((e) => e.expiredAtMs === earliest);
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
