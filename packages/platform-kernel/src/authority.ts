import { validateSeatRing } from "./seat-ring.js";
import { canonicalJson, clone, utf8ByteLength } from "./facilities.js";
import {
  PLATFORM_PROTOCOL_VERSION,
  type ClockFacts,
  type DispatchContext,
  type GameModule,
} from "./game-module.js";
import type { MatchEvent, RecipientProjection } from "./topology.js";
import {
  applyFormatOverrides,
  fail,
  ok,
  type CardCatalog,
  type FormatPolicy,
  type GameOverSummary,
  type MatchSeed,
  type Outcome,
  type SeatViewer,
} from "./types.js";
import {
  parseWireIntentEnvelope,
  type WireIntentEnvelope,
} from "./validation.js";

export const MAX_LEDGER_RECORDS = 4096;
export const MAX_LEDGER_BYTES = 4 * 1024 * 1024;

export const MAX_REJECTED_LEDGER_RECORDS = 512;
export const MAX_REJECTED_LEDGER_BYTES = 512 * 1024;
export type AuthorityErrorCode =
  | "INVALID_JSON"
  | "INPUT_LIMIT"
  | "INVALID_REQUEST"
  | "PROTOCOL_VERSION_MISMATCH"
  | "NOT_MEMBER"
  | "WRONG_MATCH"
  | "STALE_REVISION"
  | "REQUEST_ID_REUSE"
  | "ADMISSION_CAPACITY_REACHED"
  | "TERMINAL_STATE"
  | "RULE_REJECTED"
  | "BUSY";

export type AuthorityReceipt =
  | {
      protocolVersion: typeof PLATFORM_PROTOCOL_VERSION;
      matchId: string;
      requestId: string;
      result: "accepted";
      revision: number;
    }
  | {
      protocolVersion: typeof PLATFORM_PROTOCOL_VERSION;
      matchId?: string;
      requestId?: string;
      result: "rejected";
      code: AuthorityErrorCode;
      message?: string;
    };

export type SeatMembership = {
  userId: string;
  seatIndex: number;
};

export type AuthorityConfig<TState, TIntent> = {
  module: GameModule<TState, TIntent>;
  seed: MatchSeed;
  format: FormatPolicy;
  catalog: CardCatalog;
  membership: SeatMembership[];
  /** Hotseat mode lets a single user act for any seat via envelope.actingSeat. */
  maxLedgerRecords?: number;
  maxLedgerBytes?: number;
  hotseatOwnerUserId?: string;
};

type LedgerEntry = {
  canonicalRequest: string;
  receipt: AuthorityReceipt;
  bytes: number;
};

type Ledger = {
  entries: Record<string, LedgerEntry>;
  ids: string[];
  bytes: number;
};
function emptyLedger(): Ledger {
  return { entries: Object.create(null), ids: [], bytes: 0 };
}

export type ReplayActionRecord = {
  revision: number;
  seatIndex: number;
  terminate?: GameOverSummary;
  concede?: boolean;
  intent?: Record<string, unknown>;
  events: MatchEvent[];
  timestampMs: number;
};

export type AuthorityDispatchOutput = {
  receipt: AuthorityReceipt;
  replayed: boolean;
  changed: boolean;
  events: MatchEvent[];
  gameOver: GameOverSummary | null;
};

export class AuthorityOwner<TState = unknown, TIntent = unknown> {
  readonly matchId: string;
  readonly packId: string;
  readonly packVersion: string;
  readonly format: FormatPolicy;
  readonly effectiveCatalog: CardCatalog;
  readonly seed: MatchSeed;
  private readonly module: GameModule<TState, TIntent>;
  private readonly membership: SeatMembership[];
  private readonly hotseatOwnerUserId: string | undefined;
  private state: TState;
  private revision = 0;
  private busy = false;
  private gameOver: GameOverSummary | null = null;
  private readonly allEvents: MatchEvent[] = [];
  private readonly actionLog: ReplayActionRecord[] = [];
  private readonly ledgers: Record<
    string,
    { accepted: Ledger; rejected: Ledger }
  > = Object.create(null);
  private readonly maxRecords: number;
  private readonly maxBytes: number;

  private constructor(
    config: AuthorityConfig<TState, TIntent>,
    effectiveCatalog: CardCatalog,
    initialState: TState,
  ) {
    this.maxRecords = config.maxLedgerRecords ?? MAX_LEDGER_RECORDS;
    this.maxBytes = config.maxLedgerBytes ?? MAX_LEDGER_BYTES;
    this.matchId = config.seed.matchId;
    this.packId = config.module.packId;
    this.packVersion = config.module.packVersion;
    this.format = clone(config.format);
    this.effectiveCatalog = effectiveCatalog;
    this.seed = clone(config.seed);
    this.module = config.module;
    this.membership = clone(config.membership);
    this.hotseatOwnerUserId = config.hotseatOwnerUserId;
    this.state = initialState;
  }

  static create<TState, TIntent>(
    config: AuthorityConfig<TState, TIntent>,
  ): Outcome<AuthorityOwner<TState, TIntent>> {
    const ring = validateSeatRing(config.seed.seats, config.format.teams);
    if (!ring.ok) return ring;
    const effectiveCatalog = applyFormatOverrides(
      config.catalog,
      config.format.overrides,
    );
    const created = config.module.createInitialState(
      config.seed,
      config.format,
      effectiveCatalog,
    );
    if (!created.ok) return created;
    return ok(new AuthorityOwner(config, effectiveCatalog, created.value));
  }

  private ctx(nowMs?: number): DispatchContext {
    const c: DispatchContext = {
      format: this.format,
      catalog: this.effectiveCatalog,
    };
    if (nowMs !== undefined) c.nowMs = nowMs;
    return c;
  }

  getRevision(): number {
    return this.revision;
  }

  getGameOver(): GameOverSummary | null {
    return this.gameOver ? clone(this.gameOver) : null;
  }

  getClockFacts(): ClockFacts {
    const facts = clone(this.module.extractClockFacts(this.state));
    return this.gameOver
      ? {
          ...facts,
          terminal: true,
          turnClockRunning: false,
          decisionClockRunning: false,
          decisionSeats: [],
        }
      : facts;
  }

  getSeatForUser(userId: string): number | null {
    for (const m of this.membership)
      if (m.userId === userId) return m.seatIndex;
    return null;
  }

  getAllMembers(): SeatMembership[] {
    return clone(this.membership);
  }

  getActionLog(): ReplayActionRecord[] {
    return clone(this.actionLog);
  }

  getAllEvents(): MatchEvent[] {
    return clone(this.allEvents);
  }

  project(viewer: SeatViewer): RecipientProjection {
    const proj = clone(
      this.module.projectForSeat(this.state, viewer, this.ctx()),
    );
    if (this.gameOver) {
      if (!proj.gameOver) proj.phase = "terminal";
      proj.gameOver = this.getGameOver();
      proj.legalActions = null;
    } else if (proj.legalActions) proj.legalActions.revision = this.revision;
    return {
      ...proj,
      protocolVersion: PLATFORM_PROTOCOL_VERSION,
      matchId: this.matchId,
      packId: this.packId,
      packVersion: this.packVersion,
      formatId: this.format.formatId,
      revision: this.revision,
    };
  }

  projectForUser(
    userId: string,
    hotseatViewSeat?: number,
  ): RecipientProjection {
    if (
      this.hotseatOwnerUserId &&
      userId === this.hotseatOwnerUserId &&
      hotseatViewSeat !== undefined &&
      this.seed.seats.some((s) => s.seatIndex === hotseatViewSeat)
    ) {
      return this.project({ kind: "seat", seatIndex: hotseatViewSeat });
    }
    const seat = this.getSeatForUser(userId);
    if (seat !== null) return this.project({ kind: "seat", seatIndex: seat });
    return this.project({ kind: "spectator" });
  }

  /** Force a terminal outcome from server lifecycle clocks (e.g. timeout forfeit). */
  forceTerminal(summary: GameOverSummary, nowMs = Date.now()): MatchEvent {
    if (this.gameOver) {
      const last = this.actionLog[this.actionLog.length - 1];
      if (last?.terminate) return clone(last.events[0]!);
      return {
        seq: this.allEvents.length,
        kind: "match_terminated",
        payload: {
          ...clone(this.gameOver),
          timestampMs: last?.timestampMs ?? nowMs,
        },
        visibility: { kind: "public" },
      };
    }
    this.gameOver = clone(summary);
    this.revision++;
    const ev: MatchEvent = {
      seq: this.allEvents.length + 1,
      kind: "match_terminated",
      payload: { ...clone(summary), timestampMs: nowMs },
      visibility: { kind: "public" },
    };
    this.allEvents.push(ev);
    this.actionLog.push({
      revision: this.revision,
      seatIndex: -1,
      terminate: clone(summary),
      events: [clone(ev)],
      timestampMs: nowMs,
    });
    return clone(ev);
  }

  private record(
    ledger: Ledger,
    id: string,
    canonicalRequest: string,
    receipt: AuthorityReceipt,
  ): boolean {
    const bytes =
      utf8ByteLength(id) +
      utf8ByteLength(canonicalRequest) +
      utf8ByteLength(JSON.stringify(receipt));
    if (receipt.result === "accepted") {
      if (
        ledger.ids.length >= this.maxRecords ||
        ledger.bytes + bytes > this.maxBytes
      )
        return false;
    } else {
      if (bytes > MAX_REJECTED_LEDGER_BYTES) return false;
      while (
        ledger.ids.length >= MAX_REJECTED_LEDGER_RECORDS ||
        ledger.bytes + bytes > MAX_REJECTED_LEDGER_BYTES
      ) {
        const oldest = ledger.ids.shift()!;
        ledger.bytes -= ledger.entries[oldest]!.bytes;
        delete ledger.entries[oldest];
      }
    }
    ledger.ids.push(id);
    ledger.entries[id] = { bytes, canonicalRequest, receipt: clone(receipt) };
    ledger.bytes += bytes;
    return true;
  }

  dispatch(
    userId: string,
    rawEnvelope: string | WireIntentEnvelope,
    nowMs = Date.now(),
  ): AuthorityDispatchOutput {
    const unchanged = (
      receipt: AuthorityReceipt,
      replayed = false,
    ): AuthorityDispatchOutput => ({
      receipt: clone(receipt),
      replayed,
      changed: false,
      events: [],
      gameOver: this.getGameOver(),
    });
    const protocolVersion = PLATFORM_PROTOCOL_VERSION;
    if (this.busy)
      return unchanged({ protocolVersion, result: "rejected", code: "BUSY" });
    const parsed = parseWireIntentEnvelope(rawEnvelope);
    if (!parsed.ok)
      return unchanged({
        protocolVersion,
        result: "rejected",
        code: parsed.code,
        message: parsed.message,
      });
    const env = parsed.value;
    const { requestId, matchId } = env;
    const reject = (
      code: AuthorityErrorCode,
      message?: string,
    ): AuthorityReceipt => ({
      protocolVersion,
      requestId,
      matchId,
      result: "rejected",
      code,
      ...(message === undefined ? {} : { message }),
    });
    if (matchId !== this.matchId) return unchanged(reject("WRONG_MATCH"));
    let seatIndex = this.getSeatForUser(userId);
    if (this.hotseatOwnerUserId && userId === this.hotseatOwnerUserId) {
      seatIndex = env.actingSeat ?? this.seed.seats[0]?.seatIndex ?? 0;
      if (!this.seed.seats.some((s) => s.seatIndex === seatIndex))
        return unchanged(reject("INVALID_REQUEST"));
    }
    if (seatIndex === null) return unchanged(reject("NOT_MEMBER"));
    const canonical = canonicalJson(env);
    const ledgers = this.ledgers[userId] ?? {
      accepted: emptyLedger(),
      rejected: emptyLedger(),
    };
    const existing =
      ledgers.accepted.entries[requestId] ??
      ledgers.rejected.entries[requestId];
    if (existing)
      return existing.canonicalRequest === canonical
        ? unchanged(existing.receipt, true)
        : unchanged(
            reject(
              "REQUEST_ID_REUSE",
              "requestId already used with a different payload",
            ),
          );
    const cacheRejection = (code: AuthorityErrorCode, message?: string) => {
      const receipt = reject(code, message);
      this.record(ledgers.rejected, requestId, canonical, receipt);
      this.ledgers[userId] = ledgers;
      return unchanged(receipt);
    };
    if (this.gameOver) return cacheRejection("TERMINAL_STATE");
    if (env.expectedRevision !== this.revision)
      return cacheRejection(
        "STALE_REVISION",
        `Expected revision ${this.revision}, got ${env.expectedRevision}`,
      );

    this.busy = true;
    try {
      // Isolate even a module that mutates its input before rejection or failure.
      const state = clone(this.state);
      const result =
        env.concede && this.module.concede
          ? this.module.concede(state, seatIndex, this.ctx(nowMs))
          : this.module.dispatch(
              state,
              seatIndex,
              clone(env.intent ?? { kind: "concede" }) as TIntent,
              this.ctx(nowMs),
            );
      if (!result.ok)
        return cacheRejection(
          "RULE_REJECTED",
          result.errors.map((e) => `${e.code}: ${e.message}`).join("; "),
        );

      const revision = this.revision + 1;
      const receipt: AuthorityReceipt = {
        protocolVersion,
        matchId,
        requestId,
        result: "accepted",
        revision,
      };
      const events = clone(result.value.events).map((ev, i) => ({
        ...ev,
        seq: this.allEvents.length + i + 1,
      }));
      const gameOver = clone(result.value.gameOver ?? null);
      const action: ReplayActionRecord = {
        revision,
        seatIndex,
        events,
        timestampMs: nowMs,
      };
      if (env.concede) action.concede = true;
      if (env.intent) action.intent = clone(env.intent);
      if (!this.record(ledgers.accepted, requestId, canonical, receipt))
        return unchanged(reject("ADMISSION_CAPACITY_REACHED"));
      this.ledgers[userId] = ledgers;
      this.state = result.value.state;
      this.revision = revision;
      this.gameOver = gameOver;
      for (const ev of events) this.allEvents.push(ev);
      this.actionLog.push(action);
      return {
        receipt,
        replayed: false,
        changed: true,
        events: clone(events),
        gameOver: this.getGameOver(),
      };
    } catch {
      return cacheRejection(
        "RULE_REJECTED",
        "Game module failed to process the request",
      );
    } finally {
      this.busy = false;
    }
  }
}
