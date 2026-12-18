import { validateSeatRing } from "./seat-ring.js";
import { canonicalJson, clone, utf8ByteLength } from "./facilities.js";
import {
  hasOwn,
  isIdentifier,
  isPlainObject,
  isSafeNonNegativeInt,
} from "./json.js";
import {
  PLATFORM_PROTOCOL_VERSION,
  type ClockFacts,
  type DispatchContext,
  type GameModule,
} from "./game-module.js";
import {
  PROJECTION_SCHEMA,
  type MatchEvent,
  type RecipientProjection,
} from "./topology.js";
import {
  applyFormatOverrides,
  fail,
  ok,
  type CardCatalog,
  type DiagnosticError,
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
  | "MODULE_INTERNAL_ERROR"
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
      serverRevision?: number;
      details?: DiagnosticError[];
    };

export function createRejectedReceipt(params: {
  code: AuthorityErrorCode;
  matchId?: string;
  requestId?: string;
  message?: string;
  serverRevision?: number;
  details?: DiagnosticError[];
}): Extract<AuthorityReceipt, { result: "rejected" }> {
  const receipt: Extract<AuthorityReceipt, { result: "rejected" }> = {
    protocolVersion: PLATFORM_PROTOCOL_VERSION,
    result: "rejected",
    code: params.code,
  };
  if (params.matchId !== undefined) receipt.matchId = params.matchId;
  if (params.requestId !== undefined) receipt.requestId = params.requestId;
  if (params.message !== undefined) receipt.message = params.message;
  if (params.serverRevision !== undefined) {
    receipt.serverRevision = params.serverRevision;
  }
  if (params.details !== undefined) {
    receipt.details = clone(params.details);
  }
  return receipt;
}

export type SeatMembership = {
  userId: string;
  seatIndex: number;
};

export type AuthorityConfig<TState, TIntent> = {
  module: GameModule<TState, TIntent>;
  seed: MatchSeed;
  format: FormatPolicy;
  catalog: CardCatalog;
  catalogAlreadyOverridden?: boolean;
  membership: SeatMembership[];
  /** Hotseat mode lets a single user act for any seat via envelope.actingSeat. */
  maxLedgerRecords?: number;
  maxLedgerBytes?: number;
  hotseatOwnerUserId?: string;
  replayMode?: boolean;
  /** Opt-in fast path when the module guarantees it never mutates input state/intent. */
  trustedPureModule?: boolean;
};

export type AuthorityCheckpoint<TState = unknown> = {
  revision: number;
  eventSeq: number;
  gameOver: GameOverSummary | null;
  state: TState;
};

export function formatDiagnosticErrors(
  errors: readonly { code: string; message: string }[],
): string {
  return errors.map((e) => `${e.code}: ${e.message}`).join("; ");
}

export function visibleTo(
  seatTeamMap: Record<number, string | undefined>,
  viewer: SeatViewer,
  resolvedTeam?: string,
) {
  const team =
    resolvedTeam !== undefined
      ? resolvedTeam
      : viewer.kind === "seat"
        ? seatTeamMap[viewer.seatIndex]
        : undefined;
  return ({ visibility: v }: MatchEvent) => {
    if (!v || v.kind === "public") return true;
    if (viewer.kind !== "seat") return false;
    return v.kind === "seat"
      ? v.seatIndex === viewer.seatIndex
      : v.kind === "team" && team !== undefined && v.teamId === team;
  };
}

export const STANDARD_PROJECTION_KEYS: Record<string, true> = {
  protocolVersion: true,
  schema: true,
  topologyOmitted: true,
  matchId: true,
  packId: true,
  packVersion: true,
  formatId: true,
  revision: true,
  turnNumber: true,
  phase: true,
  viewer: true,
  seats: true,
  teams: true,
  turn: true,
  topology: true,
  zones: true,
  combat: true,
  trackPositions: true,
  recentEvents: true,
  legalActions: true,
  gameOver: true,
};

function copyProjectionOmitTopology(
  raw: RecipientProjection,
  skipClone: boolean,
): RecipientProjection {
  const out: Record<string, unknown> = {
    protocolVersion: raw.protocolVersion,
    matchId: raw.matchId,
    packId: raw.packId,
    packVersion: raw.packVersion,
    formatId: raw.formatId,
    revision: raw.revision,
    turnNumber: raw.turnNumber,
    phase: raw.phase,
    viewer: skipClone ? raw.viewer : clone(raw.viewer),
    seats: skipClone ? raw.seats : clone(raw.seats),
    turn: skipClone ? raw.turn : clone(raw.turn),
    zones: skipClone ? raw.zones : clone(raw.zones),
    combat: skipClone ? raw.combat : clone(raw.combat),
    recentEvents: skipClone ? raw.recentEvents : clone(raw.recentEvents),
    legalActions: skipClone ? raw.legalActions : clone(raw.legalActions),
    gameOver: skipClone ? raw.gameOver : clone(raw.gameOver),
  };
  if (raw.teams !== undefined) {
    out.teams = skipClone ? raw.teams : clone(raw.teams);
  }
  if (raw.trackPositions !== undefined) {
    out.trackPositions = skipClone
      ? raw.trackPositions
      : clone(raw.trackPositions);
  }
  const rawRec = raw as unknown as Record<string, unknown>;
  for (const k in rawRec) {
    if (!hasOwn(rawRec, k) || hasOwn(STANDARD_PROJECTION_KEYS, k)) continue;
    const v = skipClone ? rawRec[k] : clone(rawRec[k]);
    if (k === "__proto__") {
      Object.defineProperty(out, k, {
        value: v,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    } else {
      out[k] = v;
    }
  }
  return out as unknown as RecipientProjection;
}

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
  private readonly seatSet: Record<number, true> = Object.create(null);
  private readonly seatTeamMap: Record<number, string | undefined> =
    Object.create(null);
  private readonly seatByUserId: Record<string, number> = Object.create(null);
  private readonly hotseatOwnerUserId: string | undefined;
  private readonly replayMode: boolean;
  private readonly trustedPureModule: boolean;
  private state: TState;
  private revision = 0;
  private eventSeq = 0;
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
    for (let i = 0; i < this.seed.seats.length; i++) {
      const s = this.seed.seats[i]!;
      this.seatSet[s.seatIndex] = true;
      if (s.teamId !== undefined) this.seatTeamMap[s.seatIndex] = s.teamId;
    }
    if (this.format.teams) {
      for (let i = 0; i < this.format.teams.length; i++) {
        const t = this.format.teams[i]!;
        for (let j = 0; j < t.seats.length; j++) {
          this.seatTeamMap[t.seats[j]!] = t.teamId;
        }
      }
    }
    this.module = config.module;
    this.membership = clone(config.membership);
    for (let i = 0; i < this.membership.length; i++) {
      const m = this.membership[i]!;
      this.seatByUserId[m.userId] = m.seatIndex;
    }
    this.hotseatOwnerUserId = config.hotseatOwnerUserId;
    this.replayMode = config.replayMode === true;
    this.trustedPureModule = config.trustedPureModule === true;
    this.state = initialState;
  }

  private static validateConfig<TState, TIntent>(
    config: AuthorityConfig<TState, TIntent>,
  ): Outcome<CardCatalog> {
    if (
      config.seed.packId !== config.module.packId ||
      config.seed.packVersion !== config.module.packVersion
    ) {
      return fail(
        "INVALID_REQUEST",
        "Seed packId/packVersion does not match module",
      );
    }
    if (config.seed.formatId !== config.format.formatId) {
      return fail("INVALID_REQUEST", "Seed formatId does not match format");
    }
    const ring = validateSeatRing(config.seed.seats, config.format.teams);
    if (!ring.ok) return ring;
    if (
      isSafeNonNegativeInt(config.format.seatCount) &&
      config.format.seatCount > 0
    ) {
      const minSeats =
        config.format.minSeats !== undefined
          ? config.format.minSeats
          : config.format.seatCount;
      if (
        !isSafeNonNegativeInt(minSeats) ||
        minSeats > config.format.seatCount ||
        config.seed.seats.length < minSeats ||
        config.seed.seats.length > config.format.seatCount
      ) {
        return fail(
          "INVALID_REQUEST",
          `Seed seats (${config.seed.seats.length}) outside format bounds [${minSeats}..${config.format.seatCount}]`,
        );
      }
    }
    const seatSet: Record<number, boolean> = Object.create(null);
    for (let i = 0; i < config.seed.seats.length; i++) {
      seatSet[config.seed.seats[i]!.seatIndex] = true;
    }
    const seenUsers: Record<string, boolean> = Object.create(null);
    for (let i = 0; i < config.membership.length; i++) {
      const m = config.membership[i]!;
      const isHotseatOwner =
        config.hotseatOwnerUserId !== undefined &&
        m.userId === config.hotseatOwnerUserId;
      if (
        !isIdentifier(m.userId) ||
        seenUsers[m.userId] ||
        (!isHotseatOwner && !seatSet[m.seatIndex])
      ) {
        return fail(
          "INVALID_REQUEST",
          "Invalid, duplicate, or out-of-ring membership entry",
        );
      }
      seenUsers[m.userId] = true;
    }
    const effectiveCatalog = config.catalogAlreadyOverridden
      ? config.catalog
      : applyFormatOverrides(config.catalog, config.format.overrides);
    return ok(effectiveCatalog);
  }

  static create<TState, TIntent>(
    config: AuthorityConfig<TState, TIntent>,
  ): Outcome<AuthorityOwner<TState, TIntent>> {
    const validated = AuthorityOwner.validateConfig(config);
    if (!validated.ok) return validated;
    const effectiveCatalog = validated.value;
    const created = config.module.createInitialState(
      config.seed,
      config.format,
      effectiveCatalog,
    );
    if (!created.ok) return created;
    return ok(new AuthorityOwner(config, effectiveCatalog, created.value));
  }

  static restoreFromCheckpoint<TState, TIntent>(
    config: AuthorityConfig<TState, TIntent>,
    checkpoint: AuthorityCheckpoint<TState>,
  ): Outcome<AuthorityOwner<TState, TIntent>> {
    if (
      !isPlainObject(checkpoint) ||
      !isSafeNonNegativeInt(checkpoint.revision) ||
      !isSafeNonNegativeInt(checkpoint.eventSeq) ||
      checkpoint.state === undefined ||
      (checkpoint.gameOver !== null &&
        (!isPlainObject(checkpoint.gameOver) ||
          typeof checkpoint.gameOver.reason !== "string" ||
          !Array.isArray(checkpoint.gameOver.winningSeats) ||
          !Array.isArray(checkpoint.gameOver.losingSeats)))
    ) {
      return fail("INVALID_REQUEST", "Invalid authority checkpoint");
    }
    const validated = AuthorityOwner.validateConfig(config);
    if (!validated.ok) return validated;
    const initialState = config.trustedPureModule
      ? checkpoint.state
      : clone(checkpoint.state);
    const owner = new AuthorityOwner(config, validated.value, initialState);
    owner.revision = checkpoint.revision;
    owner.eventSeq = checkpoint.eventSeq;
    owner.gameOver = checkpoint.gameOver ? clone(checkpoint.gameOver) : null;
    return ok(owner);
  }

  exportCheckpoint(): AuthorityCheckpoint<TState> {
    return {
      revision: this.revision,
      eventSeq: this.eventSeq,
      gameOver: this.gameOver ? clone(this.gameOver) : null,
      state: clone(this.state),
    };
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
    if (!this.gameOver) return facts;
    const out: ClockFacts = {
      terminal: true,
      turnNumber: facts.turnNumber,
      turnOwnerSeats: facts.turnOwnerSeats,
      decisionSeats: [],
      turnClockRunning: false,
      decisionClockRunning: false,
    };
    if (facts.decisionId !== undefined) out.decisionId = facts.decisionId;
    if (facts.eliminatedSeats !== undefined) {
      out.eliminatedSeats = facts.eliminatedSeats;
    }
    return out;
  }

  private hasSeat(seatIndex: unknown): seatIndex is number {
    return isSafeNonNegativeInt(seatIndex) && this.seatSet[seatIndex] === true;
  }

  getSeatForUser(userId: string): number | null {
    const seatIndex = this.seatByUserId[userId];
    return seatIndex !== undefined ? seatIndex : null;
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

  project(
    viewer: SeatViewer,
    opts?: {
      skipLegalActions?: boolean;
      omitTopology?: boolean;
      skipClone?: boolean;
      redactForViewer?: boolean;
      markTopologyOmitted?: boolean;
    },
  ): RecipientProjection {
    const skipLegalActions = opts?.skipLegalActions === true;
    const omitTopology = opts?.omitTopology === true;
    const skipClone = opts?.skipClone === true;
    const redactForViewer = opts?.redactForViewer !== false;
    const markTopologyOmitted = opts?.markTopologyOmitted === true;
    const ctx = this.ctx();
    if (skipLegalActions) ctx.skipLegalActions = true;
    const raw = this.module.projectForSeat(this.state, viewer, ctx);
    let proj: RecipientProjection;
    if (omitTopology) {
      proj = copyProjectionOmitTopology(raw, skipClone);
    } else if (skipClone) {
      proj = { ...raw };
      if ("topologyOmitted" in proj) {
        delete (proj as Record<string, unknown>).topologyOmitted;
      }
    } else {
      proj = clone(raw);
      if ("topologyOmitted" in proj) {
        delete (proj as Record<string, unknown>).topologyOmitted;
      }
    }
    if (this.gameOver) {
      if (!proj.gameOver) proj.phase = "terminal";
      proj.gameOver = this.getGameOver();
      proj.legalActions = null;
      if (proj.turn) {
        const nextTurn: RecipientProjection["turn"] = {
          activeSeats: proj.turn.activeSeats,
          turnDirection: proj.turn.turnDirection,
          prioritySeats: [],
        };
        if (proj.turn.activeTeamId !== undefined) {
          nextTurn.activeTeamId = proj.turn.activeTeamId;
        }
        proj.turn = nextTurn;
      }
    } else if (
      skipLegalActions ||
      (redactForViewer && viewer.kind === "spectator")
    ) {
      proj.legalActions = null;
    } else if (proj.legalActions) {
      if (skipClone) {
        const la = proj.legalActions;
        proj.legalActions = {
          seatIndex: la.seatIndex,
          revision: this.revision,
          actions: la.actions,
          prompt: la.prompt,
          canConcede: la.canConcede,
        };
      } else {
        proj.legalActions.revision = this.revision;
      }
    }
    if (
      redactForViewer &&
      Array.isArray(proj.recentEvents) &&
      proj.recentEvents.length > 0
    ) {
      const visible = visibleTo(this.seatTeamMap, viewer);
      const rawEvents = proj.recentEvents;
      let filtered: MatchEvent[] | null = null;
      for (let i = 0; i < rawEvents.length; i++) {
        const ev = rawEvents[i]!;
        if (visible(ev)) {
          if (filtered) filtered.push(ev);
        } else if (!filtered) {
          filtered = rawEvents.slice(0, i);
        }
      }
      if (filtered) proj.recentEvents = filtered;
    }
    proj.protocolVersion = PLATFORM_PROTOCOL_VERSION;
    proj.schema = PROJECTION_SCHEMA;
    if (omitTopology && markTopologyOmitted) {
      proj.topologyOmitted = true;
    }
    proj.matchId = this.matchId;
    proj.packId = this.packId;
    proj.packVersion = this.packVersion;
    proj.formatId = this.format.formatId;
    proj.revision = this.revision;
    return proj;
  }

  projectForUser(
    userId: string,
    hotseatViewSeat?: number,
    opts?: {
      skipLegalActions?: boolean;
      omitTopology?: boolean;
      skipClone?: boolean;
      redactForViewer?: boolean;
      markTopologyOmitted?: boolean;
    },
  ): RecipientProjection {
    if (
      this.hotseatOwnerUserId &&
      userId === this.hotseatOwnerUserId &&
      hotseatViewSeat !== undefined &&
      this.hasSeat(hotseatViewSeat)
    ) {
      return this.project({ kind: "seat", seatIndex: hotseatViewSeat }, opts);
    }
    const seat = this.getSeatForUser(userId);
    if (seat !== null)
      return this.project({ kind: "seat", seatIndex: seat }, opts);
    return this.project({ kind: "spectator" }, opts);
  }

  /** Force a terminal outcome from server lifecycle clocks (e.g. timeout forfeit). */
  forceTerminal(summary: GameOverSummary, nowMs = Date.now()): MatchEvent {
    if (this.gameOver) {
      const last = this.actionLog[this.actionLog.length - 1];
      if (last?.terminate) return clone(last.events[0]!);
      return {
        seq: this.eventSeq,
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
    this.eventSeq++;
    const ev: MatchEvent = {
      seq: this.eventSeq,
      kind: "match_terminated",
      payload: { ...clone(summary), timestampMs: nowMs },
      visibility: { kind: "public" },
    };
    if (!this.replayMode) {
      this.allEvents.push(ev);
      this.actionLog.push({
        revision: this.revision,
        seatIndex: -1,
        terminate: clone(summary),
        events: [clone(ev)],
        timestampMs: nowMs,
      });
    }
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
      if (!this.hasSeat(seatIndex)) return unchanged(reject("INVALID_REQUEST"));
    } else if (
      seatIndex !== null &&
      env.actingSeat !== undefined &&
      env.actingSeat !== seatIndex
    ) {
      return unchanged(
        reject("INVALID_REQUEST", "actingSeat does not match assigned seat"),
      );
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
      const state = this.trustedPureModule ? this.state : clone(this.state);
      const useModuleConcede = Boolean(env.concede && this.module.concede);
      const result = useModuleConcede
        ? this.module.concede!(state, seatIndex, this.ctx(nowMs))
        : this.module.dispatch(
            state,
            seatIndex,
            (this.trustedPureModule
              ? (env.intent ?? { kind: "concede" })
              : clone(env.intent ?? { kind: "concede" })) as TIntent,
            this.ctx(nowMs),
          );
      if (!result.ok)
        return cacheRejection(
          "RULE_REJECTED",
          formatDiagnosticErrors(result.errors),
        );

      const revision = this.revision + 1;
      const baseSeq = this.eventSeq;
      const receipt: AuthorityReceipt = {
        protocolVersion,
        matchId,
        requestId,
        result: "accepted",
        revision,
      };
      const rawEvents = result.value.events;
      const events: MatchEvent[] = new Array(rawEvents.length);
      for (let i = 0; i < rawEvents.length; i++) {
        const ev = clone(rawEvents[i]!);
        ev.seq = baseSeq + i + 1;
        events[i] = ev;
      }
      const gameOver = clone(result.value.gameOver ?? null);
      if (!this.record(ledgers.accepted, requestId, canonical, receipt))
        return unchanged(reject("ADMISSION_CAPACITY_REACHED"));
      this.ledgers[userId] = ledgers;
      this.state = result.value.state;
      this.revision = revision;
      this.eventSeq = baseSeq + events.length;
      this.gameOver = gameOver;
      if (!this.replayMode) {
        const action: ReplayActionRecord = {
          revision,
          seatIndex,
          events,
          timestampMs: nowMs,
        };
        if (env.concede) action.concede = true;
        if (env.intent && !useModuleConcede) action.intent = clone(env.intent);
        for (let i = 0; i < events.length; i++) this.allEvents.push(events[i]!);
        this.actionLog.push(action);
      }
      return {
        receipt,
        replayed: false,
        changed: true,
        events: this.replayMode
          ? events
          : events.length === 0
            ? []
            : clone(events),
        gameOver: this.replayMode
          ? gameOver
          : gameOver
            ? clone(gameOver)
            : null,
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

  /**
   * Trusted replay fast-path: bypasses wire JSON validation, canonicalJson,
   * utf8ByteLength, idempotency ledgers, and redundant outer intent cloning
   * while preserving exact state isolation, revision increments, and seq numbering.
   */
  dispatchReplayStep(step: {
    seatIndex: number;
    concede?: boolean;
    intent?: Record<string, unknown>;
    timestampMs?: number;
  }): Outcome<{
    revision: number;
    events: MatchEvent[];
    gameOver: GameOverSummary | null;
  }> {
    if (this.busy) return fail("BUSY", "Authority is busy");
    if (!this.hasSeat(step.seatIndex)) {
      return fail("INVALID_REQUEST", `Invalid seat ${step.seatIndex}`);
    }
    if (step.intent !== undefined && !isPlainObject(step.intent)) {
      return fail("INVALID_REQUEST", "Replay step intent must be an object");
    }
    if (!step.concede && !isPlainObject(step.intent)) {
      return fail(
        "INVALID_REQUEST",
        "Replay step requires an intent object or concede",
      );
    }
    if (this.gameOver) {
      return fail("TERMINAL_STATE", "Match is already terminal");
    }
    const nowMs = step.timestampMs ?? Date.now();
    this.busy = true;
    try {
      // Isolate even a module that mutates its input before rejection or failure.
      const state = this.trustedPureModule ? this.state : clone(this.state);
      const useModuleConcede = Boolean(step.concede && this.module.concede);
      const result = useModuleConcede
        ? this.module.concede!(state, step.seatIndex, this.ctx(nowMs))
        : this.module.dispatch(
            state,
            step.seatIndex,
            (this.trustedPureModule
              ? (step.intent ?? { kind: "concede" })
              : clone(step.intent ?? { kind: "concede" })) as TIntent,
            this.ctx(nowMs),
          );
      if (!result.ok) {
        return fail("RULE_REJECTED", formatDiagnosticErrors(result.errors));
      }
      const revision = this.revision + 1;
      const baseSeq = this.eventSeq;
      const rawEvents = result.value.events;
      const events: MatchEvent[] = new Array(rawEvents.length);
      for (let i = 0; i < rawEvents.length; i++) {
        const ev =
          this.trustedPureModule && this.replayMode
            ? { ...rawEvents[i]!, seq: baseSeq + i + 1 }
            : clone(rawEvents[i]!);
        ev.seq = baseSeq + i + 1;
        events[i] = ev;
      }
      const gameOver = clone(result.value.gameOver ?? null);
      this.state = result.value.state;
      this.revision = revision;
      this.eventSeq = baseSeq + events.length;
      this.gameOver = gameOver;
      if (!this.replayMode) {
        for (let i = 0; i < events.length; i++) this.allEvents.push(events[i]!);
        const action: ReplayActionRecord = {
          revision,
          seatIndex: step.seatIndex,
          events,
          timestampMs: nowMs,
        };
        if (step.concede) action.concede = true;
        if (step.intent && !useModuleConcede)
          action.intent = clone(step.intent);
        this.actionLog.push(action);
      }
      return ok({
        revision,
        events: this.replayMode ? events : clone(events),
        gameOver: this.replayMode ? gameOver : clone(gameOver),
      });
    } catch {
      return fail("RULE_REJECTED", "Game module failed to process the request");
    } finally {
      this.busy = false;
    }
  }
}
