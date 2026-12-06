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
  hotseatOwnerUserId?: string;
};

type LedgerEntry = {
  canonicalRequest: string;
  receipt: AuthorityReceipt;
  bytes: number;
};

export type ReplayActionRecord = {
  revision: number;
  seatIndex: number;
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
  private readonly ledgers = new Map<
    string,
    { bytes: number; entries: Map<string, LedgerEntry> }
  >();

  private constructor(
    config: AuthorityConfig<TState, TIntent>,
    effectiveCatalog: CardCatalog,
    initialState: TState,
  ) {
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
    return this.module.extractClockFacts(this.state);
  }

  getSeatForUser(userId: string): number | null {
    const member = this.membership.find((m) => m.userId === userId);
    return member ? member.seatIndex : null;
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
    const proj = this.module.projectForSeat(this.state, viewer, this.ctx());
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
      hotseatViewSeat >= 0 &&
      hotseatViewSeat < this.seed.seats.length
    ) {
      return this.project({ kind: "seat", seatIndex: hotseatViewSeat });
    }
    const seat = this.getSeatForUser(userId);
    if (seat !== null) return this.project({ kind: "seat", seatIndex: seat });
    return this.project({ kind: "spectator" });
  }

  /** Force a terminal outcome from server lifecycle clocks (e.g. timeout forfeit). */
  forceTerminal(summary: GameOverSummary, nowMs = Date.now()): MatchEvent {
    this.gameOver = clone(summary);
    this.revision++;
    const ev: MatchEvent = {
      seq: this.allEvents.length + 1,
      kind: "match_terminated",
      payload: { ...summary, timestampMs: nowMs },
      visibility: { kind: "public" },
    };
    this.allEvents.push(ev);
    return ev;
  }

  private recordLedger(
    userId: string,
    requestId: string,
    canonicalRequest: string,
    receipt: AuthorityReceipt,
  ): Outcome<true> {
    let userLedger = this.ledgers.get(userId);
    if (!userLedger) {
      userLedger = { bytes: 0, entries: new Map() };
      this.ledgers.set(userId, userLedger);
    }
    const entryBytes =
      utf8ByteLength(requestId) +
      utf8ByteLength(canonicalRequest) +
      utf8ByteLength(JSON.stringify(receipt));
    if (
      userLedger.entries.size >= MAX_LEDGER_RECORDS ||
      userLedger.bytes + entryBytes > MAX_LEDGER_BYTES
    ) {
      return fail(
        "ADMISSION_CAPACITY_REACHED",
        "Idempotency ledger capacity exceeded",
      );
    }
    userLedger.bytes += entryBytes;
    userLedger.entries.set(requestId, {
      canonicalRequest,
      receipt,
      bytes: entryBytes,
    });
    return ok(true);
  }

  dispatch(
    userId: string,
    rawEnvelope: string | WireIntentEnvelope,
    nowMs = Date.now(),
  ): AuthorityDispatchOutput {
    if (this.busy) {
      return {
        receipt: {
          protocolVersion: PLATFORM_PROTOCOL_VERSION,
          result: "rejected",
          code: "BUSY",
        },
        replayed: false,
        changed: false,
        events: [],
        gameOver: this.gameOver,
      };
    }

    const parsed = parseWireIntentEnvelope(rawEnvelope);
    if (!parsed.ok) {
      return {
        receipt: {
          protocolVersion: PLATFORM_PROTOCOL_VERSION,
          result: "rejected",
          code: parsed.code,
          message: parsed.message,
        },
        replayed: false,
        changed: false,
        events: [],
        gameOver: this.gameOver,
      };
    }

    const env = parsed.value;
    if (env.matchId !== this.matchId) {
      return {
        receipt: {
          protocolVersion: PLATFORM_PROTOCOL_VERSION,
          matchId: env.matchId,
          requestId: env.requestId,
          result: "rejected",
          code: "WRONG_MATCH",
        },
        replayed: false,
        changed: false,
        events: [],
        gameOver: this.gameOver,
      };
    }

    let seatIndex: number | null = this.getSeatForUser(userId);
    if (this.hotseatOwnerUserId && userId === this.hotseatOwnerUserId) {
      const requested = env.actingSeat ?? 0;
      if (requested >= 0 && requested < this.seed.seats.length) {
        seatIndex = requested;
      }
    }
    if (seatIndex === null) {
      return {
        receipt: {
          protocolVersion: PLATFORM_PROTOCOL_VERSION,
          matchId: this.matchId,
          requestId: env.requestId,
          result: "rejected",
          code: "NOT_MEMBER",
        },
        replayed: false,
        changed: false,
        events: [],
        gameOver: this.gameOver,
      };
    }

    const canonicalReq = canonicalJson(env);
    const existing = this.ledgers.get(userId)?.entries.get(env.requestId);
    if (existing) {
      if (existing.canonicalRequest === canonicalReq) {
        return {
          receipt: clone(existing.receipt),
          replayed: true,
          changed: false,
          events: [],
          gameOver: this.gameOver,
        };
      }
      return {
        receipt: {
          protocolVersion: PLATFORM_PROTOCOL_VERSION,
          matchId: this.matchId,
          requestId: env.requestId,
          result: "rejected",
          code: "REQUEST_ID_REUSE",
          message: "requestId already used with a different payload",
        },
        replayed: false,
        changed: false,
        events: [],
        gameOver: this.gameOver,
      };
    }

    if (this.gameOver !== null) {
      const receipt: AuthorityReceipt = {
        protocolVersion: PLATFORM_PROTOCOL_VERSION,
        matchId: this.matchId,
        requestId: env.requestId,
        result: "rejected",
        code: "TERMINAL_STATE",
      };
      this.recordLedger(userId, env.requestId, canonicalReq, receipt);
      return {
        receipt,
        replayed: false,
        changed: false,
        events: [],
        gameOver: this.gameOver,
      };
    }

    if (env.expectedRevision !== this.revision) {
      const receipt: AuthorityReceipt = {
        protocolVersion: PLATFORM_PROTOCOL_VERSION,
        matchId: this.matchId,
        requestId: env.requestId,
        result: "rejected",
        code: "STALE_REVISION",
        message: `Expected revision ${this.revision}, got ${env.expectedRevision}`,
      };
      this.recordLedger(userId, env.requestId, canonicalReq, receipt);
      return {
        receipt,
        replayed: false,
        changed: false,
        events: [],
        gameOver: this.gameOver,
      };
    }

    this.busy = true;
    try {
      const result =
        env.concede === true && this.module.concede
          ? this.module.concede(this.state, seatIndex, this.ctx(nowMs))
          : this.module.dispatch(
              this.state,
              seatIndex,
              (env.intent ?? { kind: "concede" }) as TIntent,
              this.ctx(nowMs),
            );

      if (!result.ok) {
        const msg = result.errors
          .map((e) => `${e.code}: ${e.message}`)
          .join("; ");
        const receipt: AuthorityReceipt = {
          protocolVersion: PLATFORM_PROTOCOL_VERSION,
          matchId: this.matchId,
          requestId: env.requestId,
          result: "rejected",
          code: "RULE_REJECTED",
          message: msg,
        };
        this.recordLedger(userId, env.requestId, canonicalReq, receipt);
        return {
          receipt,
          replayed: false,
          changed: false,
          events: [],
          gameOver: this.gameOver,
        };
      }

      const nextEvents = result.value.events.map((ev, idx) => ({
        ...ev,
        seq: this.allEvents.length + idx + 1,
      }));
      this.state = result.value.state;
      this.revision++;
      for (let i = 0; i < nextEvents.length; i++) {
        this.allEvents.push(nextEvents[i]!);
      }
      if (result.value.gameOver) {
        this.gameOver = clone(result.value.gameOver);
      }
      const actionRec: ReplayActionRecord = {
        revision: this.revision,
        seatIndex,
        events: nextEvents,
        timestampMs: nowMs,
      };
      if (env.concede === true) actionRec.concede = true;
      if (env.intent) actionRec.intent = clone(env.intent);
      this.actionLog.push(actionRec);

      const receipt: AuthorityReceipt = {
        protocolVersion: PLATFORM_PROTOCOL_VERSION,
        matchId: this.matchId,
        requestId: env.requestId,
        result: "accepted",
        revision: this.revision,
      };
      const recorded = this.recordLedger(
        userId,
        env.requestId,
        canonicalReq,
        receipt,
      );
      if (!recorded.ok) {
        return {
          receipt: {
            protocolVersion: PLATFORM_PROTOCOL_VERSION,
            matchId: this.matchId,
            requestId: env.requestId,
            result: "rejected",
            code: "ADMISSION_CAPACITY_REACHED",
          },
          replayed: false,
          changed: true,
          events: nextEvents,
          gameOver: this.gameOver,
        };
      }
      return {
        receipt,
        replayed: false,
        changed: true,
        events: nextEvents,
        gameOver: this.gameOver,
      };
    } finally {
      this.busy = false;
    }
  }
}
