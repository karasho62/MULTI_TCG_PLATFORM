import {
  AuthorityOwner,
  createRejectedReceipt,
  isPlainObject,
  isSafeNonNegativeInt,
  LifecycleClockManager,
  chooseDefaultBotAction,
  PLATFORM_PROTOCOL_VERSION,
  type AuthorityErrorCode,
  type ClockFacts,
  type DeckSubmission,
  type MatchSeed,
  type ReplayRecord,
} from "@tcg/platform-kernel";
import { isFiniteNumber, logStructured } from "./log-utils.js";
import { getFormatOrThrow, loadPack } from "./pack-registry.js";
import { saveMatchReplay } from "./replay-service.js";
import { reportTeamSeriesBoardResult, type RoomMode } from "./room-service.js";

/**
 * Authoritative Match Opcodes:
 * 1 = Client -> Server: Intent envelope (WireIntentEnvelope)
 * 2 = Server -> Client: Receipt (AuthorityReceipt)
 * 3 = Server -> Client: Per-viewer RecipientProjection (hidden info filtered)
 * 4 = Server -> Client: Lifecycle & Clock snapshot (ClockSnapshot)
 * 5 = Client -> Server: Sync / Hotseat seat-view switch ({ hotseatViewSeat?: number })
 * 6 = Server -> Client: Match Finished & Replay saved notification
 */
export const OP_INTENT = 1;
export const OP_RECEIPT = 2;
export const OP_PROJECTION = 3;
export const OP_CLOCKS = 4;
export const OP_SYNC = 5;
export const OP_REPLAY_READY = 6;

export const MAX_MATCH_MESSAGE_BYTES = 64 * 1024;
export const DEFAULT_WAITING_TIMEOUT_MS = 120_000;
export const DEFAULT_EMPTY_ABANDON_TIMEOUT_MS = 300_000;
export const DEFAULT_CLOSING_EMPTY_TICKS = 300;
export const DEFAULT_CLOSING_MAX_TICKS = 600;
export const DEFAULT_MAX_MATCH_LIFETIME_MS = 4 * 3600_000;
export const MIN_CLOCK_BUDGET_MS = 10_000;
export const MAX_CLOCK_BUDGET_MS = 600_000;
export const MAX_TURN_ACTION_BONUS_MS = 60_000;
export const PENDING_JOIN_TTL_MS = 30_000;
export const MAX_FINALIZE_RETRIES = 3;
export const MAX_SERIES_REPORT_RETRIES = 10;
export const DEFAULT_MAX_SPECTATORS = 32;
export const MAX_PENDING_JOIN_ROLES = 64;
export const MAX_SYNC_PER_SEC = 5;
export const MATCH_LOOP_HISTOGRAM_BOUNDS_SEC = [
  0.001, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 1,
] as const;

function positive(value: unknown, fallback: number) {
  return isFiniteNumber(value) ? Math.max(1, Math.floor(value)) : fallback;
}

function clampClockBudget(value: unknown, fallback: number): number {
  if (!isFiniteNumber(value)) return fallback;
  return Math.min(
    MAX_CLOCK_BUDGET_MS,
    Math.max(MIN_CLOCK_BUDGET_MS, Math.floor(value)),
  );
}

function clampTurnActionBonusMs(value: unknown, turnBudgetMs: number): number {
  if (!isFiniteNumber(value)) return 0;
  return Math.min(
    turnBudgetMs,
    Math.min(MAX_TURN_ACTION_BONUS_MS, Math.max(0, Math.floor(value))),
  );
}

type InitSeatParam = {
  seatIndex: number;
  teamId?: string;
  userId: string;
  displayName: string;
  isBot: boolean;
  deck: DeckSubmission;
};

type MatchRuntimeClosure = {
  matchId: string;
  packId: string;
  formatId: string;
  roomCode: string;
  roomMode: RoomMode;
  hostUserId: string;
  seriesCode: string;
  boardIndex: number;
  botSeats: number[];
  timedOutSeats: number[];
  eliminatedSeats: Record<number, boolean>;
  authority: AuthorityOwner<unknown, unknown>;
  clocks: LifecycleClockManager;
  presences: Record<string, nkruntime.Presence>;
  spectatorSessionIds: Record<string, boolean>;
  cacheTopologySessions: Record<string, boolean>;
  topologyDeliveredSessions: Record<string, boolean>;
  syncBuckets: Record<
    string,
    { windowStartMs: number; count: number; warnedWindow?: boolean }
  >;
  lastClockFacts: {
    revision: number;
    terminal: boolean;
    facts: ClockFacts;
  } | null;
  maxSpectators: number;
  seatByIndex: Record<number, MatchSeed["seats"][number]>;
  hotseatViewSeat: number;
  botCooldownTicks: number;
  botConsecutiveRejects: number;
  botStepCounter: number;
  lastBotIdleRevision: number;
  allowSpectators: boolean;
  authorizedSpectatorUserIds: Record<string, boolean>;
  pendingJoinRoles: Record<
    string,
    { role: "seat" | "spectator"; expiresAtMs: number; cacheTopology?: boolean }
  >;
  createdAtMs: number;
  lastProgressMs: number;
  emptySinceMs: number | null;
  waitingTimeoutMs: number;
  emptyAbandonTimeoutMs: number;
  maxMatchLifetimeMs: number;
  turnActionBonusMs: number;
  closingMaxTicks: number;
  cachedTopologyRef?: unknown;
  cachedTopologyJson?: string;
  replaySaved: boolean;
  replaySaveFailed: boolean;
  replaySaveAttempts: number;
  replayId: string | null;
  terminalAtMs: number | null;
  completionRecorded: boolean;
  seriesReported: boolean;
  seriesReportAttempts: number;
  seriesReportCooldownTicks: number;
  seriesReportExhausted: boolean;
  replayReadySent: boolean;
  closingTicks: number;
  lastClockBroadcastMs: number;
};

// Each Nakama authoritative match runs in its own isolated Goja VM; store the
// mutable owner cleanly in a closure map keyed by ctx.matchId so Go<->JS state
// exchange stays tiny.
const closures = Object.create(null) as Record<string, MatchRuntimeClosure>;
let syncRateLimitedCount = 0;
let matchesInitializedCount = 0;
let matchesCompletedCount = 0;
let matchLoopCount = 0;
let matchLoopTotalMs = 0;
let matchLoopMaxMs = 0;
let waitingTimeoutForfeitsCount = 0;
let emptyAbandonedClosesCount = 0;
let watchdogTerminationsCount = 0;
let replaySaveFailuresCount = 0;
let seriesReportFailuresCount = 0;
let seriesReportExhaustedCount = 0;
const matchLoopBucketCounts: number[] = MATCH_LOOP_HISTOGRAM_BOUNDS_SEC.map(
  () => 0,
);

export function getMatchRuntimeMetrics(): {
  activeMatches: number;
  syncRateLimited: number;
  matchesInitialized: number;
  matchesCompleted: number;
  matchLoopCount: number;
  matchLoopTotalMs: number;
  matchLoopMaxMs: number;
  waitingTimeoutForfeits: number;
  emptyAbandonedCloses: number;
  watchdogTerminations: number;
  replaySaveFailures: number;
  seriesReportFailures: number;
  seriesReportExhausted: number;
  matchLoopDurationBuckets: {
    boundsSec: readonly number[];
    cumulativeCounts: readonly number[];
    count: number;
    sumSec: number;
  };
} {
  return {
    activeMatches: Object.keys(closures).length,
    syncRateLimited: syncRateLimitedCount,
    matchesInitialized: matchesInitializedCount,
    matchesCompleted: matchesCompletedCount,
    matchLoopCount,
    matchLoopTotalMs,
    matchLoopMaxMs,
    waitingTimeoutForfeits: waitingTimeoutForfeitsCount,
    emptyAbandonedCloses: emptyAbandonedClosesCount,
    watchdogTerminations: watchdogTerminationsCount,
    replaySaveFailures: replaySaveFailuresCount,
    seriesReportFailures: seriesReportFailuresCount,
    seriesReportExhausted: seriesReportExhaustedCount,
    matchLoopDurationBuckets: {
      boundsSec: [...MATCH_LOOP_HISTOGRAM_BOUNDS_SEC],
      cumulativeCounts: matchLoopBucketCounts.slice(),
      count: matchLoopCount,
      sumSec: Number((matchLoopTotalMs / 1000).toFixed(3)),
    },
  };
}

export function resetMatchRuntimeMetricsForTests(): void {
  syncRateLimitedCount = 0;
  matchesInitializedCount = 0;
  matchesCompletedCount = 0;
  matchLoopCount = 0;
  matchLoopTotalMs = 0;
  matchLoopMaxMs = 0;
  waitingTimeoutForfeitsCount = 0;
  emptyAbandonedClosesCount = 0;
  watchdogTerminationsCount = 0;
  replaySaveFailuresCount = 0;
  seriesReportFailuresCount = 0;
  seriesReportExhaustedCount = 0;
  for (let i = 0; i < matchLoopBucketCounts.length; i++) {
    matchLoopBucketCounts[i] = 0;
  }
}

function matchIdOf(ctx: nkruntime.Context): string {
  if (!ctx.matchId) throw new Error("MISSING_MATCH_ID");
  return ctx.matchId;
}

function getCachedClockFacts(closure: MatchRuntimeClosure): ClockFacts {
  const revision = closure.authority.getRevision();
  const terminal = closure.authority.getGameOver() !== null;
  const cached = closure.lastClockFacts;
  if (cached && cached.revision === revision && cached.terminal === terminal) {
    return cached.facts;
  }
  const facts = closure.authority.getClockFacts();
  closure.lastClockFacts = { revision, terminal, facts };
  return facts;
}

function buildClockJson(
  closure: MatchRuntimeClosure,
  nowMs: number,
  logger: nkruntime.Logger,
  useCachedFacts = false,
): string | null {
  try {
    const facts = useCachedFacts
      ? getCachedClockFacts(closure)
      : closure.authority.getClockFacts();
    return JSON.stringify(closure.clocks.snapshot(facts, nowMs));
  } catch (error) {
    logger.error("Clock snapshot failed: %s", String(error));
    return null;
  }
}

function resolveViewerForPresence(
  closure: MatchRuntimeClosure,
  p: nkruntime.Presence,
) {
  if (closure.spectatorSessionIds[p.sessionId]) {
    return { kind: "spectator" as const };
  }
  if (
    closure.roomMode === "hotseat" &&
    p.userId === closure.hostUserId &&
    isSafeNonNegativeInt(closure.hotseatViewSeat) &&
    Boolean(closure.seatByIndex[closure.hotseatViewSeat])
  ) {
    return { kind: "seat" as const, seatIndex: closure.hotseatViewSeat };
  }
  const seat = closure.authority.getSeatForUser(p.userId);
  return seat !== null
    ? { kind: "seat" as const, seatIndex: seat }
    : { kind: "spectator" as const };
}

function serializeProjection(
  closure: MatchRuntimeClosure,
  proj: ReturnType<AuthorityOwner<unknown, unknown>["project"]>,
): string {
  if (proj.topology === undefined) {
    return JSON.stringify(proj);
  }
  if (closure.cachedTopologyRef !== proj.topology) {
    closure.cachedTopologyRef = proj.topology;
    closure.cachedTopologyJson = JSON.stringify(proj.topology);
  }
  const baseJson = JSON.stringify({ ...proj, topology: undefined });
  if (baseJson.length >= 2 && baseJson[baseJson.length - 1] === "}") {
    const prefix = baseJson === "{}" ? "{" : `${baseJson.slice(0, -1)},`;
    return `${prefix}"topology":${closure.cachedTopologyJson}}`;
  }
  return JSON.stringify(proj);
}

function sendProjectionTo(
  closure: MatchRuntimeClosure,
  dispatcher: nkruntime.MatchDispatcher,
  p: nkruntime.Presence,
  nowMs: number,
  logger: nkruntime.Logger,
  clockJson?: string | null,
  omitTopology?: boolean,
) {
  try {
    const shouldOmit =
      omitTopology !== undefined
        ? omitTopology
        : Boolean(
            closure.cacheTopologySessions[p.sessionId] &&
            closure.topologyDeliveredSessions[p.sessionId],
          );
    const proj = closure.authority.project(
      resolveViewerForPresence(closure, p),
      shouldOmit
        ? { skipClone: true, omitTopology: true }
        : { skipClone: true },
    );
    dispatcher.broadcastMessage(
      OP_PROJECTION,
      serializeProjection(closure, proj),
      [p],
      null,
      true,
    );
    if (!shouldOmit && closure.cacheTopologySessions[p.sessionId]) {
      closure.topologyDeliveredSessions[p.sessionId] = true;
    }
    if (clockJson !== undefined) {
      if (clockJson !== null)
        dispatcher.broadcastMessage(OP_CLOCKS, clockJson, [p], null, true);
    } else {
      sendClocks(closure, dispatcher, nowMs, logger, [p]);
    }
  } catch (error) {
    logger.error("Projection failed: %s", String(error));
  }
}

function sendClocks(
  closure: MatchRuntimeClosure,
  dispatcher: nkruntime.MatchDispatcher,
  nowMs: number,
  logger: nkruntime.Logger,
  targets: nkruntime.Presence[] | null,
) {
  const clockJson = buildClockJson(closure, nowMs, logger);
  if (clockJson !== null) {
    dispatcher.broadcastMessage(OP_CLOCKS, clockJson, targets, null, true);
  }
}

function broadcastProjections(
  closure: MatchRuntimeClosure,
  dispatcher: nkruntime.MatchDispatcher,
  nowMs: number,
  logger: nkruntime.Logger,
) {
  const sids = Object.keys(closure.presences);
  if (!sids.length) return;
  const clockJson = buildClockJson(closure, nowMs, logger);
  let spectatorFullJson: string | undefined;
  let spectatorOmitJson: string | undefined;
  const seatJsonCache: Record<string, string> = Object.create(null);
  for (const sid of sids) {
    const p = closure.presences[sid]!;
    const shouldOmit = Boolean(
      closure.cacheTopologySessions[sid] &&
      closure.topologyDeliveredSessions[sid],
    );
    if (!closure.spectatorSessionIds[sid]) {
      const viewer = resolveViewerForPresence(closure, p);
      if (viewer.kind === "seat") {
        const cacheKey = `${viewer.seatIndex}:${shouldOmit ? 1 : 0}`;
        let json = seatJsonCache[cacheKey];
        try {
          if (json === undefined) {
            const proj = closure.authority.project(
              viewer,
              shouldOmit
                ? { skipClone: true, omitTopology: true }
                : { skipClone: true },
            );
            json = serializeProjection(closure, proj);
            seatJsonCache[cacheKey] = json;
          }
          dispatcher.broadcastMessage(OP_PROJECTION, json, [p], null, true);
          if (!shouldOmit && closure.cacheTopologySessions[sid]) {
            closure.topologyDeliveredSessions[sid] = true;
          }
          if (clockJson !== null) {
            dispatcher.broadcastMessage(OP_CLOCKS, clockJson, [p], null, true);
          }
        } catch (error) {
          logger.error("Projection failed: %s", String(error));
        }
      } else {
        sendProjectionTo(closure, dispatcher, p, nowMs, logger, clockJson);
      }
      continue;
    }
    try {
      let json = shouldOmit ? spectatorOmitJson : spectatorFullJson;
      if (json === undefined) {
        const proj = closure.authority.project(
          { kind: "spectator" },
          shouldOmit
            ? { skipClone: true, omitTopology: true }
            : { skipClone: true },
        );
        json = serializeProjection(closure, proj);
        if (shouldOmit) spectatorOmitJson = json;
        else spectatorFullJson = json;
      }
      dispatcher.broadcastMessage(OP_PROJECTION, json, [p], null, true);
      if (!shouldOmit && closure.cacheTopologySessions[sid]) {
        closure.topologyDeliveredSessions[sid] = true;
      }
      if (clockJson !== null) {
        dispatcher.broadcastMessage(OP_CLOCKS, clockJson, [p], null, true);
      }
    } catch (error) {
      logStructured(logger, "error", "spectator_projection_failed", {
        matchId: closure.matchId,
        sessionId: sid,
        error: String(error),
      });
    }
  }
}

function refreshEliminatedSeats(
  closure: MatchRuntimeClosure,
  facts: ReturnType<AuthorityOwner["getClockFacts"]>,
  nowMs: number,
  logger: nkruntime.Logger,
) {
  if (
    closure.authority.getGameOver() ||
    closure.authority.seed.seats.length <= 2 ||
    closure.authority.format.teams?.length
  )
    return;
  const elim = (facts as { eliminatedSeats?: number[] }).eliminatedSeats;
  if (Array.isArray(elim)) {
    for (const seatIndex of elim) {
      if (!closure.eliminatedSeats[seatIndex]) {
        closure.eliminatedSeats[seatIndex] = true;
        closure.clocks.markConnected(seatIndex, nowMs);
      }
    }
    return;
  }
  try {
    const seats = closure.authority.project(
      { kind: "spectator" },
      { skipLegalActions: true, skipClone: true },
    ).seats;
    for (const s of seats) {
      if (s.eliminated && !closure.eliminatedSeats[s.seatIndex]) {
        closure.eliminatedSeats[s.seatIndex] = true;
        closure.clocks.markConnected(s.seatIndex, nowMs);
      }
    }
  } catch (error) {
    logger.error("Eliminated seat sync failed: %s", String(error));
  }
}

function syncClocks(
  closure: MatchRuntimeClosure,
  nowMs: number,
  logger: nkruntime.Logger,
) {
  try {
    const facts = closure.authority.getClockFacts();
    if (closure.clocks.getPhase() === "waiting_for_players") {
      if (!closure.clocks.areAllSeatsConnected()) return;
      closure.clocks.setPhase("playing", nowMs);
      closure.botCooldownTicks = 4;
    }
    refreshEliminatedSeats(closure, facts, nowMs, logger);
    closure.clocks.syncFacts(facts, nowMs);
  } catch (error) {
    logger.error("Clock sync failed: %s", String(error));
  }
}

function attemptReportSeriesBoard(
  closure: MatchRuntimeClosure,
  nk: nkruntime.Nakama,
  gameOver: NonNullable<
    ReturnType<AuthorityOwner<unknown, unknown>["getGameOver"]>
  >,
  logger: nkruntime.Logger,
  failEventName: string,
): boolean {
  try {
    reportTeamSeriesBoardResult(
      nk,
      closure.seriesCode,
      closure.boardIndex,
      gameOver,
      closure.matchId,
      logger,
      { suppressFailureLog: true },
    );
    closure.seriesReported = true;
    return true;
  } catch (error) {
    seriesReportFailuresCount++;
    logStructured(logger, "error", failEventName, {
      matchId: closure.matchId,
      seriesCode: closure.seriesCode,
      boardIndex: closure.boardIndex,
      attempt: closure.seriesReportAttempts,
      error: String(error),
    });
    return false;
  }
}

function logSeriesBoardAbandonedIfNeeded(
  closure: MatchRuntimeClosure,
  logger: nkruntime.Logger | undefined,
  phase: string,
): void {
  if (
    !closure.seriesCode ||
    closure.boardIndex < 0 ||
    closure.authority.getGameOver()
  ) {
    return;
  }
  logStructured(logger, "warn", "series_board_abandoned", {
    phase,
    matchId: closure.matchId,
    seriesCode: closure.seriesCode,
    boardIndex: closure.boardIndex,
  });
}

function flushPendingSeriesReport(
  closure: MatchRuntimeClosure,
  nk: nkruntime.Nakama,
  logger: nkruntime.Logger,
): void {
  if (!closure.seriesCode || closure.boardIndex < 0 || closure.seriesReported)
    return;
  const gameOver = closure.authority.getGameOver();
  if (!gameOver) return;
  attemptReportSeriesBoard(
    closure,
    nk,
    gameOver,
    logger,
    "series_report_flush_failed",
  );
}

function trySavePendingMatchReplay(
  closure: MatchRuntimeClosure,
  nk: nkruntime.Nakama,
  logger: nkruntime.Logger,
): string | null {
  const gameOver = closure.authority.getGameOver();
  if (!gameOver) return null;
  closure.terminalAtMs ??= Date.now();
  const replayId =
    (closure.replayId ??= `rep-${closure.matchId.split(".")[0]}-${closure.terminalAtMs}`);
  if (
    !closure.replaySaved &&
    !closure.replaySaveFailed &&
    closure.replaySaveAttempts < MAX_FINALIZE_RETRIES
  ) {
    closure.replaySaveAttempts++;
    try {
      const replay: ReplayRecord = {
        schema: "tcg-replay-1",
        replayId,
        packId: closure.packId,
        packVersion: closure.authority.packVersion,
        formatId: closure.formatId,
        recordedAtMs: closure.terminalAtMs,
        seed: closure.authority.seed,
        actions: closure.authority.getActionLog(),
        gameOver,
      };
      const participants = closure.authority
        .getAllMembers()
        .map((m) => m.userId);
      saveMatchReplay(nk, replay, participants, { requireTerminal: true });
      closure.replaySaved = true;
    } catch (error) {
      replaySaveFailuresCount++;
      logStructured(logger, "error", "replay_save_failed", {
        matchId: closure.matchId,
        replayId,
        attempt: closure.replaySaveAttempts,
        error: String(error),
      });
      closure.replaySaveFailed =
        (error instanceof Error && error.message === "REPLAY_TOO_LARGE") ||
        closure.replaySaveAttempts >= MAX_FINALIZE_RETRIES;
    }
  }
  return replayId;
}

function finalizeMatchIfTerminal(
  closure: MatchRuntimeClosure,
  nk: nkruntime.Nakama,
  dispatcher: nkruntime.MatchDispatcher,
  nowMs: number,
  logger: nkruntime.Logger,
): void {
  const gameOver = closure.authority.getGameOver();
  if (!gameOver) return;
  if (!closure.completionRecorded) {
    closure.completionRecorded = true;
    matchesCompletedCount++;
  }
  if (closure.clocks.getPhase() !== "closing")
    closure.clocks.setPhase("closing", nowMs);
  closure.terminalAtMs ??= nowMs;
  const replayId = trySavePendingMatchReplay(closure, nk, logger);
  if (
    closure.seriesCode &&
    closure.boardIndex >= 0 &&
    !closure.seriesReported &&
    closure.seriesReportAttempts < MAX_SERIES_REPORT_RETRIES
  ) {
    if (closure.seriesReportCooldownTicks > 0) {
      closure.seriesReportCooldownTicks--;
    } else {
      closure.seriesReportAttempts++;
      if (
        !attemptReportSeriesBoard(
          closure,
          nk,
          gameOver,
          logger,
          "series_report_failed",
        )
      ) {
        closure.seriesReportCooldownTicks =
          closure.seriesReportAttempts <= 1
            ? 0
            : Math.min(20, 2 * (closure.seriesReportAttempts - 1));
        if (
          closure.seriesReportAttempts >= MAX_SERIES_REPORT_RETRIES &&
          !closure.seriesReportExhausted
        ) {
          closure.seriesReportExhausted = true;
          seriesReportExhaustedCount++;
          logStructured(logger, "error", "series_report_exhausted", {
            matchId: closure.matchId,
            seriesCode: closure.seriesCode,
            boardIndex: closure.boardIndex,
            attempts: closure.seriesReportAttempts,
          });
        }
      }
    }
  }
  if (
    closure.replayReadySent ||
    (!closure.replaySaved && !closure.replaySaveFailed)
  )
    return;
  closure.replayReadySent = true;

  dispatcher.broadcastMessage(
    OP_REPLAY_READY,
    JSON.stringify({
      replayId: closure.replaySaved ? replayId : null,
      gameOver,
      seriesCode: closure.seriesCode || null,
    }),
    null,
    null,
    true,
  );
}

export const matchInit: nkruntime.MatchInitFunction = (
  ctx,
  _logger,
  nk,
  params = {},
) => {
  const safeParams = params ?? {};
  const packId = String(safeParams.packId ?? "demo-elements");
  const formatId = String(safeParams.formatId ?? "demo-1v1");
  const roomCode = String(safeParams.roomCode ?? "");
  const roomMode = (safeParams.roomMode as RoomMode) ?? "multiplayer";
  const hostUserId = String(safeParams.hostUserId ?? "");
  const seriesCode = String(safeParams.seriesCode ?? "");
  const boardIndex =
    typeof safeParams.boardIndex === "number" ? safeParams.boardIndex : -1;
  const randomSeed = String(safeParams.randomSeed ?? nk.uuidv4());
  const seatParams = (safeParams.seats as InitSeatParam[]) ?? [];

  const pack = loadPack(nk, packId);
  const { format, effectiveCatalog } = getFormatOrThrow(pack, formatId);

  const matchId = matchIdOf(ctx);
  const seed: MatchSeed = {
    matchId,
    packId: pack.manifest.packId,
    packVersion: pack.manifest.packVersion,
    formatId: format.formatId,
    randomSeed,
    seats: seatParams.map((s) => ({
      seatIndex: s.seatIndex,
      playerId: s.userId,
      displayName: s.displayName,
      ...(s.teamId ? { teamId: s.teamId } : {}),
      deck: s.deck,
    })),
  };

  const seenMembershipUsers: Record<string, boolean> = Object.create(null);
  const membership = seatParams
    .filter((s) => {
      if (roomMode !== "hotseat") return true;
      if (seenMembershipUsers[s.userId]) return false;
      seenMembershipUsers[s.userId] = true;
      return true;
    })
    .map((s) => ({
      userId: s.userId,
      seatIndex: s.seatIndex,
    }));

  const created = AuthorityOwner.create({
    module: pack.module,
    seed,
    format,
    catalog: effectiveCatalog,
    catalogAlreadyOverridden: true,
    membership,
    ...(roomMode === "hotseat" ? { hotseatOwnerUserId: hostUserId } : {}),
  });
  if (!created.ok) {
    throw new Error(
      `MATCH_INIT_FAILED:${created.errors.map((e) => e.code + ":" + e.message).join(";")}`,
    );
  }

  const nowMs = Date.now();
  const turnBudgetMs = clampClockBudget(safeParams.turnBudgetMs, 120_000);
  const clocks = new LifecycleClockManager(
    seatParams.map((s) => s.seatIndex),
    nowMs,
    {
      turnBudgetMs,
      decisionBudgetMs: clampClockBudget(safeParams.decisionBudgetMs, 120_000),
      reconnectBudgetMs: clampClockBudget(
        safeParams.reconnectBudgetMs,
        120_000,
      ),
    },
  );
  const botSeats = seatParams.filter((s) => s.isBot).map((s) => s.seatIndex);
  for (const bSeat of botSeats) clocks.markConnected(bSeat, nowMs);

  const authorizedSpectatorUserIds: Record<string, boolean> =
    Object.create(null);
  const ids = safeParams.authorizedSpectatorUserIds;
  if (Array.isArray(ids))
    for (const id of ids)
      if (typeof id === "string") authorizedSpectatorUserIds[id] = true;
  if (hostUserId) authorizedSpectatorUserIds[hostUserId] = true;
  for (const seat of seatParams)
    if (!seat.isBot && seat.userId.indexOf("hotseat-seat-") !== 0)
      authorizedSpectatorUserIds[seat.userId] = true;
  const seatByIndex: Record<number, MatchSeed["seats"][number]> =
    Object.create(null);
  for (const s of created.value.seed.seats) {
    if (isSafeNonNegativeInt(s.seatIndex)) {
      seatByIndex[s.seatIndex] = s;
    }
  }
  const waitingTimeoutMs = positive(
    safeParams.waitingTimeoutMs,
    DEFAULT_WAITING_TIMEOUT_MS,
  );
  const rawEmptyAbandonTimeoutMs = positive(
    safeParams.emptyAbandonTimeoutMs,
    DEFAULT_EMPTY_ABANDON_TIMEOUT_MS,
  );
  const isSeriesBoard = Boolean(seriesCode) && boardIndex >= 0;
  closures[matchId] = {
    allowSpectators: safeParams.allowSpectators === true,
    authorizedSpectatorUserIds,
    pendingJoinRoles: Object.create(null),
    createdAtMs: nowMs,
    lastProgressMs: nowMs,
    emptySinceMs: nowMs,
    waitingTimeoutMs,
    // Series sub-matches must settle waiting-timeout forfeits before empty abandon closes with null gameOver.
    emptyAbandonTimeoutMs: isSeriesBoard
      ? Math.max(rawEmptyAbandonTimeoutMs, waitingTimeoutMs)
      : rawEmptyAbandonTimeoutMs,
    maxMatchLifetimeMs: positive(
      safeParams.maxMatchLifetimeMs,
      DEFAULT_MAX_MATCH_LIFETIME_MS,
    ),
    turnActionBonusMs: clampTurnActionBonusMs(
      safeParams.turnActionBonusMs,
      turnBudgetMs,
    ),
    closingMaxTicks: positive(
      safeParams.closingMaxTicks,
      DEFAULT_CLOSING_MAX_TICKS,
    ),
    replaySaveFailed: false,
    replaySaveAttempts: 0,
    replayId: null,
    terminalAtMs: null,
    completionRecorded: false,
    seriesReported: false,
    seriesReportAttempts: 0,
    seriesReportCooldownTicks: 0,
    seriesReportExhausted: false,
    replayReadySent: false,
    matchId,
    packId,
    formatId,
    roomCode,
    roomMode,
    hostUserId,
    seriesCode,
    boardIndex,
    botSeats,
    timedOutSeats: [],
    eliminatedSeats: Object.create(null),
    authority: created.value,
    clocks,
    presences: Object.create(null),
    spectatorSessionIds: Object.create(null),
    cacheTopologySessions: Object.create(null),
    topologyDeliveredSessions: Object.create(null),
    syncBuckets: Object.create(null),
    lastClockFacts: null,
    maxSpectators: positive(safeParams.maxSpectators, DEFAULT_MAX_SPECTATORS),
    seatByIndex,
    hotseatViewSeat: seatParams[0]?.seatIndex ?? 0,
    botCooldownTicks: 0,
    botConsecutiveRejects: 0,
    botStepCounter: 0,
    lastBotIdleRevision: -1,
    replaySaved: false,
    closingTicks: 0,
    lastClockBroadcastMs: nowMs,
  };
  matchesInitializedCount++;

  return {
    state: { matchId, packId, formatId, roomCode },
    tickRate: 10,
    label: JSON.stringify({ packId, formatId, roomMode }),
  };
};

export type NakamaMatchJoinRejectCode =
  | "MATCH_GONE"
  | "MATCH_CLOSING"
  | "SPECTATORS_NOT_ALLOWED"
  | "SPECTATOR_CAPACITY_REACHED"
  | "NOT_MEMBER";

function rejectJoin(
  state: nkruntime.MatchState,
  rejectMessage: NakamaMatchJoinRejectCode,
) {
  return { state, accept: false, rejectMessage };
}

export const matchJoinAttempt: nkruntime.MatchJoinAttemptFunction = (
  ctx,
  _logger,
  _nk,
  _dispatcher,
  _tick,
  state,
  presence,
  metadata,
) => {
  const closure = closures[matchIdOf(ctx)];
  if (!closure) return rejectJoin(state, "MATCH_GONE");

  const nowMs = Date.now();
  for (const sid of Object.keys(closure.pendingJoinRoles))
    if (closure.pendingJoinRoles[sid]!.expiresAtMs <= nowMs)
      delete closure.pendingJoinRoles[sid];
  if (
    closure.clocks.getPhase() === "closing" ||
    closure.authority.getGameOver()
  ) {
    delete closure.pendingJoinRoles[presence.sessionId];
    return rejectJoin(state, "MATCH_CLOSING");
  }
  const spectate = metadata?.spectator === "true";
  const seated = closure.authority.getSeatForUser(presence.userId) !== null;
  const host = presence.userId === closure.hostUserId;
  if (spectate) {
    if (
      !closure.allowSpectators &&
      !closure.authorizedSpectatorUserIds[presence.userId] &&
      !seated &&
      !host
    ) {
      delete closure.pendingJoinRoles[presence.sessionId];
      return rejectJoin(state, "SPECTATORS_NOT_ALLOWED");
    }
    let activeAndPendingSpectators = Object.keys(
      closure.spectatorSessionIds,
    ).length;
    for (const sid of Object.keys(closure.pendingJoinRoles)) {
      if (
        sid !== presence.sessionId &&
        closure.pendingJoinRoles[sid]!.role === "spectator" &&
        !closure.spectatorSessionIds[sid]
      ) {
        activeAndPendingSpectators++;
      }
    }
    if (activeAndPendingSpectators >= closure.maxSpectators) {
      delete closure.pendingJoinRoles[presence.sessionId];
      return rejectJoin(state, "SPECTATOR_CAPACITY_REACHED");
    }
  } else if (!seated && !(closure.roomMode === "hotseat" && host)) {
    delete closure.pendingJoinRoles[presence.sessionId];
    return rejectJoin(state, "NOT_MEMBER");
  }
  const pendingIds = Object.keys(closure.pendingJoinRoles);
  if (
    !closure.pendingJoinRoles[presence.sessionId] &&
    pendingIds.length >= MAX_PENDING_JOIN_ROLES
  ) {
    let oldestSid: string | null = null;
    let oldestExpiry = Infinity;
    for (const sid of pendingIds) {
      const entry = closure.pendingJoinRoles[sid]!;
      if (entry.expiresAtMs < oldestExpiry) {
        oldestExpiry = entry.expiresAtMs;
        oldestSid = sid;
      }
    }
    if (oldestSid !== null) delete closure.pendingJoinRoles[oldestSid];
  }
  closure.pendingJoinRoles[presence.sessionId] = {
    role: spectate ? "spectator" : "seat",
    expiresAtMs: nowMs + PENDING_JOIN_TTL_MS,
    cacheTopology: metadata?.cacheTopology === "true",
  };
  return { state, accept: true };
};

export const matchJoin: nkruntime.MatchJoinFunction = (
  ctx,
  logger,
  _nk,
  dispatcher,
  _tick,
  state,
  presences,
) => {
  const closure = closures[matchIdOf(ctx)];
  if (!closure) return { state };
  const nowMs = Date.now();

  let seatJoined = false;
  let hadNewSeatPresence = false;
  for (const p of presences) {
    const pending = closure.pendingJoinRoles[p.sessionId];
    delete closure.pendingJoinRoles[p.sessionId];
    const seat = closure.authority.getSeatForUser(p.userId);
    const isHotseatOwner =
      closure.roomMode === "hotseat" && p.userId === closure.hostUserId;
    const joiningAsSpectator =
      pending?.role === "spectator" || (!isHotseatOwner && seat === null);
    const alreadyHadConnectedSeat =
      !joiningAsSpectator &&
      Object.keys(closure.presences).some(
        (sid) =>
          sid !== p.sessionId &&
          !closure.spectatorSessionIds[sid] &&
          closure.presences[sid]!.userId === p.userId,
      );
    closure.presences[p.sessionId] = p;
    if (pending?.cacheTopology) {
      closure.cacheTopologySessions[p.sessionId] = true;
    } else {
      delete closure.cacheTopologySessions[p.sessionId];
    }
    delete closure.topologyDeliveredSessions[p.sessionId];
    if (joiningAsSpectator) {
      closure.spectatorSessionIds[p.sessionId] = true;
      continue;
    }
    delete closure.spectatorSessionIds[p.sessionId];
    seatJoined = true;
    if (!alreadyHadConnectedSeat) hadNewSeatPresence = true;
    if (isHotseatOwner) {
      for (const s of closure.authority.seed.seats) {
        closure.clocks.markConnected(s.seatIndex, nowMs);
      }
    } else if (seat !== null) {
      closure.clocks.markConnected(seat, nowMs);
    }
  }
  if (seatJoined) {
    closure.emptySinceMs = null;
    closure.lastProgressMs = nowMs;
  }
  if (seatJoined) {
    const prevPhase = closure.clocks.getPhase();
    syncClocks(closure, nowMs, logger);
    if (prevPhase !== closure.clocks.getPhase() || hadNewSeatPresence) {
      broadcastProjections(closure, dispatcher, nowMs, logger);
    } else {
      const clockJson = buildClockJson(closure, nowMs, logger);
      for (const p of presences)
        sendProjectionTo(closure, dispatcher, p, nowMs, logger, null);
      if (clockJson !== null)
        dispatcher.broadcastMessage(OP_CLOCKS, clockJson, null, null, true);
    }
  } else {
    const clockJson =
      presences.length > 1 ? buildClockJson(closure, nowMs, logger) : undefined;
    for (const p of presences)
      sendProjectionTo(closure, dispatcher, p, nowMs, logger, clockJson);
  }
  return { state };
};

export const matchLeave: nkruntime.MatchLeaveFunction = (
  ctx,
  logger,
  _nk,
  dispatcher,
  _tick,
  state,
  presences,
) => {
  const closure = closures[matchIdOf(ctx)];
  if (!closure) return { state };
  const nowMs = Date.now();

  let seatLeft = false;
  let seatClockOnly = false;
  for (const p of presences) {
    const wasPresent = Boolean(closure.presences[p.sessionId]);
    const wasSpectator = closure.spectatorSessionIds[p.sessionId];
    delete closure.pendingJoinRoles[p.sessionId];
    delete closure.presences[p.sessionId];
    delete closure.spectatorSessionIds[p.sessionId];
    delete closure.cacheTopologySessions[p.sessionId];
    delete closure.topologyDeliveredSessions[p.sessionId];
    delete closure.syncBuckets[p.sessionId];
    if (!wasPresent || wasSpectator) continue;
    const stillConnected = Object.keys(closure.presences).some(
      (sid) =>
        !closure.spectatorSessionIds[sid] &&
        closure.presences[sid]!.userId === p.userId,
    );
    if (!stillConnected) seatLeft = true;
    else seatClockOnly = true;
    const seat = closure.authority.getSeatForUser(p.userId);
    if (seat !== null && closure.roomMode === "multiplayer") {
      // Eliminated FFA seats no longer owe a reconnect.
      if (
        !stillConnected &&
        closure.timedOutSeats.indexOf(seat) < 0 &&
        !closure.eliminatedSeats[seat]
      ) {
        closure.clocks.markDisconnected(seat, nowMs);
      }
    }
  }

  const hasNonSpectator = Object.keys(closure.presences).some(
    (sid) => !closure.spectatorSessionIds[sid],
  );
  if (!Object.keys(closure.presences).length || !hasNonSpectator) {
    closure.emptySinceMs ??= nowMs;
  }
  if (seatLeft) broadcastProjections(closure, dispatcher, nowMs, logger);
  else if (seatClockOnly) sendClocks(closure, dispatcher, nowMs, logger, null);
  return { state };
};

function closeMatch(
  closure: MatchRuntimeClosure,
  dispatcher: nkruntime.MatchDispatcher,
  nk?: nkruntime.Nakama,
  logger?: nkruntime.Logger,
) {
  logSeriesBoardAbandonedIfNeeded(closure, logger, "close_match");
  if (nk && logger) flushPendingSeriesReport(closure, nk, logger);
  const remaining = Object.keys(closure.presences).map(
    (id) => closure.presences[id]!,
  );
  delete closures[closure.matchId];
  if (remaining.length) dispatcher.matchKick(remaining);
  return null;
}

function advanceClocks(
  closure: MatchRuntimeClosure,
  nowMs: number,
  logger: nkruntime.Logger,
) {
  const { authority, clocks } = closure;
  const expiries = clocks.tick(authority.getClockFacts(), nowMs);
  if (!expiries.length) return false;
  const reason = `clock_timeout:${expiries[0]!.kind}`;
  const losingSeats = expiries.map((e) => e.seatIndex);
  const teams = authority.format.teams;
  if (teams?.length) {
    const losers = teams.filter((t) =>
      t.seats.some((i) => losingSeats.indexOf(i) >= 0),
    );
    const winners = teams.filter((t) => losers.indexOf(t) < 0);
    const seats = (group: typeof teams) =>
      group.reduce<number[]>((all, t) => all.concat(t.seats), []);
    authority.forceTerminal(
      {
        reason,
        winningSeats: seats(winners),
        losingSeats: seats(losers),
        ...(winners.length === 1 ? { winningTeamId: winners[0]!.teamId } : {}),
      },
      nowMs,
    );
    return true;
  }
  const all = authority.seed.seats;
  if (all.length > 2) {
    let failed = false;
    for (const { seatIndex } of expiries) {
      if (authority.getGameOver()) break;
      if (closure.eliminatedSeats[seatIndex]) {
        clocks.markConnected(seatIndex, nowMs);
        continue;
      }
      const seatSeed = isSafeNonNegativeInt(seatIndex)
        ? closure.seatByIndex[seatIndex]
        : undefined;
      if (!seatSeed) {
        failed = true;
        break;
      }
      try {
        const out = authority.dispatch(
          seatSeed.playerId,
          {
            protocolVersion: PLATFORM_PROTOCOL_VERSION,
            matchId: closure.matchId,
            requestId: `timeout-elim-${seatIndex}-${nowMs}`,
            expectedRevision: authority.getRevision(),
            concede: true,
          },
          nowMs,
        );
        if (out.receipt.result !== "accepted") {
          failed = true;
          break;
        }
        closure.timedOutSeats.push(seatIndex);
        closure.eliminatedSeats[seatIndex] = true;
        clocks.markConnected(seatIndex, nowMs);
        syncClocks(closure, nowMs, logger);
      } catch (error) {
        logger.error("Timeout concession failed: %s", String(error));
        failed = true;
        break;
      }
    }
    if (!failed || authority.getGameOver()) return true;
  }
  for (const seat of closure.timedOutSeats)
    if (losingSeats.indexOf(seat) < 0) losingSeats.push(seat);
  for (const key of Object.keys(closure.eliminatedSeats)) {
    const seat = Number(key);
    if (losingSeats.indexOf(seat) < 0) losingSeats.push(seat);
  }
  authority.forceTerminal(
    {
      reason,
      losingSeats,
      winningSeats: all
        .map((s) => s.seatIndex)
        .filter((i) => losingSeats.indexOf(i) < 0),
    },
    nowMs,
  );
  return true;
}

function handleWaitingTimeout(
  closure: MatchRuntimeClosure,
  nowMs: number,
): boolean {
  const connectedHumanSeats: number[] = [];
  const seenSeats = Object.create(null) as Record<number, boolean>;
  for (const sid of Object.keys(closure.presences)) {
    if (closure.spectatorSessionIds[sid]) continue;
    const p = closure.presences[sid];
    if (!p) continue;
    const seat = closure.authority.getSeatForUser(p.userId);
    if (
      seat !== null &&
      closure.botSeats.indexOf(seat) < 0 &&
      !seenSeats[seat]
    ) {
      seenSeats[seat] = true;
      connectedHumanSeats.push(seat);
    }
  }
  connectedHumanSeats.sort((a, b) => a - b);

  const isSeriesBoard = Boolean(closure.seriesCode) && closure.boardIndex >= 0;
  const allSeats = closure.authority.seed.seats.map((s) => s.seatIndex);
  const shouldForfeit =
    isSeriesBoard ||
    (closure.roomMode !== "hotseat" &&
      allSeats.length > 2 &&
      connectedHumanSeats.length > 0);
  if (!shouldForfeit) {
    return false;
  }

  const teams = closure.authority.format.teams;
  let winningSeats: number[] = [];
  let losingSeats: number[] = allSeats.slice();
  let winningTeamId: string | undefined;

  if (teams?.length) {
    const completeTeams =
      connectedHumanSeats.length > 0
        ? teams.filter((t) =>
            t.seats
              .filter((s) => closure.botSeats.indexOf(s) < 0)
              .every((s) => connectedHumanSeats.indexOf(s) >= 0),
          )
        : [];
    if (completeTeams.length === 1) {
      const winner = completeTeams[0]!;
      winningSeats = winner.seats.slice();
      losingSeats = allSeats.filter((s) => winningSeats.indexOf(s) < 0);
      winningTeamId = winner.teamId;
    }
  } else if (connectedHumanSeats.length === 1) {
    const winnerSeat = connectedHumanSeats[0]!;
    winningSeats = [winnerSeat];
    losingSeats = allSeats.filter((s) => s !== winnerSeat);
  }

  closure.authority.forceTerminal(
    {
      reason: "waiting_timeout_forfeit",
      winningSeats,
      losingSeats,
      ...(winningTeamId ? { winningTeamId } : {}),
    },
    nowMs,
  );
  waitingTimeoutForfeitsCount++;
  return true;
}

export const matchLoop: nkruntime.MatchLoopFunction = (
  ctx,
  logger,
  nk,
  dispatcher,
  tick,
  state,
  messages,
) => {
  const loopStartMs = Date.now();
  try {
    return runMatchLoopBody(
      ctx,
      logger,
      nk,
      dispatcher,
      tick,
      state,
      messages,
      loopStartMs,
    );
  } finally {
    const elapsed = Math.max(0, Date.now() - loopStartMs);
    const elapsedSec = elapsed / 1000;
    matchLoopCount++;
    matchLoopTotalMs += elapsed;
    if (elapsed > matchLoopMaxMs) matchLoopMaxMs = elapsed;
    for (let i = 0; i < MATCH_LOOP_HISTOGRAM_BOUNDS_SEC.length; i++) {
      if (elapsedSec <= MATCH_LOOP_HISTOGRAM_BOUNDS_SEC[i]!) {
        matchLoopBucketCounts[i] = (matchLoopBucketCounts[i] ?? 0) + 1;
      }
    }
  }
};

function runMatchLoopBody(
  ctx: nkruntime.Context,
  logger: nkruntime.Logger,
  nk: nkruntime.Nakama,
  dispatcher: nkruntime.MatchDispatcher,
  _tick: number,
  state: nkruntime.MatchState,
  messages: nkruntime.MatchMessage[],
  nowMs: number,
): { state: nkruntime.MatchState } | null {
  const closure = closures[matchIdOf(ctx)];
  if (!closure) return null;
  let stateChanged = false;

  if (
    closure.clocks.getPhase() === "waiting_for_players" &&
    nowMs - closure.createdAtMs >= closure.waitingTimeoutMs
  ) {
    if (!handleWaitingTimeout(closure, nowMs)) {
      return closeMatch(closure, dispatcher, nk, logger);
    }
    stateChanged = true;
  }
  if (
    !closure.authority.getGameOver() &&
    nowMs - closure.createdAtMs >= closure.maxMatchLifetimeMs
  ) {
    watchdogTerminationsCount++;
    logStructured(logger, "warn", "match_watchdog_terminated", {
      matchId: closure.matchId,
      maxMatchLifetimeMs: closure.maxMatchLifetimeMs,
    });
    const seats = closure.authority.seed.seats.map((s) => s.seatIndex);
    closure.authority.forceTerminal(
      {
        reason: "watchdog_max_lifetime",
        winningSeats: [],
        losingSeats: seats,
      },
      nowMs,
    );
    finalizeMatchIfTerminal(closure, nk, dispatcher, nowMs, logger);
    return closeMatch(closure, dispatcher, nk, logger);
  }
  if (
    !closure.authority.getGameOver() &&
    closure.emptySinceMs !== null &&
    nowMs - closure.emptySinceMs >= closure.emptyAbandonTimeoutMs &&
    (closure.roomMode !== "multiplayer" ||
      nowMs - closure.lastProgressMs >= closure.emptyAbandonTimeoutMs)
  ) {
    emptyAbandonedClosesCount++;
    return closeMatch(closure, dispatcher, nk, logger);
  }
  for (const msg of messages) {
    if (msg.opCode !== OP_SYNC && msg.opCode !== OP_INTENT) continue;
    const sender = msg.sender;
    if (!sender) continue;
    const isSpectator = closure.spectatorSessionIds[sender.sessionId] === true;
    const reject = (code: AuthorityErrorCode, message: string) =>
      dispatcher.broadcastMessage(
        OP_RECEIPT,
        JSON.stringify(
          createRejectedReceipt({
            code,
            matchId: closure.matchId,
            message,
            serverRevision: closure.authority.getRevision(),
          }),
        ),
        [sender],
        null,
        true,
      );
    if (closure.presences[sender.sessionId]?.userId !== sender.userId) {
      if (msg.opCode === OP_INTENT)
        reject("NOT_MEMBER", "Session is not connected");
      continue;
    }
    if (msg.opCode === OP_INTENT) {
      if (isSpectator) {
        reject("NOT_MEMBER", "Spectators cannot submit gameplay intents");
        continue;
      }
      if (closure.clocks.getPhase() !== "playing") {
        reject("INVALID_REQUEST", "Match is not in playing phase");
        continue;
      }
    }
    if (msg.data?.byteLength > MAX_MATCH_MESSAGE_BYTES) {
      if (msg.opCode === OP_INTENT) reject("INPUT_LIMIT", "Payload too large");
      continue;
    }
    if (msg.opCode === OP_SYNC) {
      let seatViewChanged = false;
      let omitTopology: boolean | undefined;
      let sinceRevision: number | undefined;
      try {
        const raw = msg.data?.byteLength ? nk.binaryToString(msg.data) : "";
        const parsed: unknown = raw ? JSON.parse(raw) : {};
        if (isPlainObject(parsed)) {
          if (
            closure.roomMode === "hotseat" &&
            !isSpectator &&
            sender.userId === closure.hostUserId
          ) {
            const seat = parsed.hotseatViewSeat;
            if (isSafeNonNegativeInt(seat) && closure.seatByIndex[seat]) {
              if (closure.hotseatViewSeat !== seat) {
                closure.hotseatViewSeat = seat;
                seatViewChanged = true;
              }
            }
          }
          if (typeof parsed.omitTopology === "boolean")
            omitTopology = parsed.omitTopology;
          if (
            typeof parsed.sinceRevision === "number" &&
            isSafeNonNegativeInt(parsed.sinceRevision)
          ) {
            sinceRevision = parsed.sinceRevision;
          }
        }
      } catch {
        /* Sync bodies are optional. */
      }
      if (
        sinceRevision !== undefined &&
        sinceRevision === closure.authority.getRevision() &&
        !seatViewChanged &&
        omitTopology !== false
      ) {
        sendClocks(closure, dispatcher, nowMs, logger, [sender]);
      } else {
        const isFirstCachedColdResync =
          Boolean(closure.cacheTopologySessions[sender.sessionId]) &&
          omitTopology === false &&
          !closure.topologyDeliveredSessions[sender.sessionId];
        let allowed = seatViewChanged || isFirstCachedColdResync;
        if (!allowed) {
          let bucket = closure.syncBuckets[sender.sessionId];
          if (!bucket || nowMs - bucket.windowStartMs >= 1000) {
            bucket = { windowStartMs: nowMs, count: 1 };
            closure.syncBuckets[sender.sessionId] = bucket;
            allowed = true;
          } else if (bucket.count < MAX_SYNC_PER_SEC) {
            bucket.count++;
            allowed = true;
          } else {
            syncRateLimitedCount++;
            if (!bucket.warnedWindow) {
              bucket.warnedWindow = true;
              logStructured(logger, "warn", "sync_rate_limited", {
                matchId: closure.matchId,
                sessionId: sender.sessionId,
                maxPerSec: MAX_SYNC_PER_SEC,
              });
            }
          }
        }
        if (allowed) {
          sendProjectionTo(
            closure,
            dispatcher,
            sender,
            nowMs,
            logger,
            undefined,
            omitTopology,
          );
        }
      }
      continue;
    }
    let raw: string;
    try {
      raw = nk.binaryToString(msg.data);
    } catch {
      reject("INVALID_JSON", "Invalid UTF-8 payload");
      continue;
    }
    const prevTurn = closure.authority.getClockFacts().turnNumber;
    const actorSeat = closure.authority.getSeatForUser(sender.userId);
    let out;
    try {
      out = closure.authority.dispatch(sender.userId, raw, nowMs);
    } catch (error) {
      logger.error("Dispatch failed: %s", String(error));
      reject("MODULE_INTERNAL_ERROR", "Internal rule evaluation error");
      continue;
    }
    dispatcher.broadcastMessage(
      OP_RECEIPT,
      JSON.stringify(out.receipt),
      [sender],
      null,
      true,
    );
    if (out.changed) {
      stateChanged = true;
      closure.lastProgressMs = nowMs;
      syncClocks(closure, nowMs, logger);
      if (closure.turnActionBonusMs > 0 && actorSeat !== null) {
        const nextFacts = closure.authority.getClockFacts();
        if (
          !nextFacts.terminal &&
          nextFacts.turnNumber === prevTurn &&
          nextFacts.turnClockRunning &&
          nextFacts.turnOwnerSeats.indexOf(actorSeat) >= 0
        ) {
          closure.clocks.extendTurnBudget(actorSeat, closure.turnActionBonusMs);
        }
      }
      closure.botCooldownTicks = 4;
      closure.botConsecutiveRejects = 0;
    }
  }
  try {
    // Practice Bot driver (plays cleanly through the exact same AuthorityOwner!)
    const hasConnectedHuman =
      closure.roomMode !== "bot" ||
      Object.keys(closure.presences).some(
        (sid) => !closure.spectatorSessionIds[sid],
      );
    if (
      closure.clocks.getPhase() === "playing" &&
      closure.botSeats.length > 0 &&
      hasConnectedHuman &&
      !closure.authority.getGameOver()
    ) {
      if (closure.botCooldownTicks > 0) {
        closure.botCooldownTicks--;
      } else {
        const currentRev = closure.authority.getRevision();
        if (closure.lastBotIdleRevision !== currentRev) {
          let botRejected = false;
          for (const botSeat of closure.botSeats) {
            if (closure.eliminatedSeats[botSeat]) continue;
            const proj = closure.authority.project(
              {
                kind: "seat",
                seatIndex: botSeat,
              },
              { skipClone: true },
            );
            if (!proj.legalActions) continue;
            if (
              !proj.legalActions.prompt &&
              proj.legalActions.actions.length === 0
            ) {
              continue;
            }
            const decision = chooseDefaultBotAction(
              proj,
              proj.legalActions,
              `${closure.matchId}:bot:${closure.botStepCounter++}`,
            );
            if (!decision) continue;
            const botSeatSeed = isSafeNonNegativeInt(botSeat)
              ? closure.seatByIndex[botSeat]
              : undefined;
            if (!botSeatSeed) continue;
            const out = closure.authority.dispatch(
              botSeatSeed.playerId,
              {
                protocolVersion: PLATFORM_PROTOCOL_VERSION,
                matchId: closure.matchId,
                requestId: `bot-req-${closure.botStepCounter}`,
                expectedRevision: currentRev,
                intent: decision.intent,
              },
              nowMs,
            );
            if (out.changed) {
              stateChanged = true;
              closure.lastProgressMs = nowMs;
              syncClocks(closure, nowMs, logger);
              closure.botCooldownTicks = 4;
              closure.botConsecutiveRejects = 0;
              closure.lastBotIdleRevision = -1;
              break;
            }
            botRejected = true;
            logger.warn(
              "Bot dispatch rejected in match %s seat %d (consecutive=%d, reason=%s, code=%s)",
              closure.matchId,
              botSeat,
              closure.botConsecutiveRejects + 1,
              decision.reason,
              out.receipt.result === "rejected"
                ? out.receipt.code
                : "UNCHANGED",
            );
          }
          if (!stateChanged && botRejected) {
            closure.botConsecutiveRejects++;
            closure.botCooldownTicks = Math.min(
              50,
              5 * closure.botConsecutiveRejects,
            );
          } else if (!stateChanged && !botRejected) {
            closure.lastBotIdleRevision = currentRev;
          }
        }
      }
    }
  } catch (error) {
    closure.botConsecutiveRejects++;
    closure.botCooldownTicks = Math.min(50, 5 * closure.botConsecutiveRejects);
    logger.error("Bot failed: %s", String(error));
  }
  if (closure.roomMode === "multiplayer" && !closure.authority.getGameOver()) {
    try {
      if (advanceClocks(closure, nowMs, logger)) stateChanged = true;
    } catch (error) {
      logger.error("Clock tick failed: %s", String(error));
    }
  }
  if (
    closure.authority.getGameOver() &&
    closure.clocks.getPhase() !== "closing"
  ) {
    closure.clocks.setPhase("closing", nowMs);
  }
  if (stateChanged) {
    broadcastProjections(closure, dispatcher, nowMs, logger);
    closure.lastClockBroadcastMs = nowMs;
  } else if (nowMs - closure.lastClockBroadcastMs >= 2000) {
    const useCached =
      closure.authority.getGameOver() !== null ||
      closure.clocks.getPhase() !== "playing";
    const clockJson = buildClockJson(closure, nowMs, logger, useCached);
    if (clockJson !== null) {
      dispatcher.broadcastMessage(OP_CLOCKS, clockJson, null, null, true);
    }
    closure.lastClockBroadcastMs = nowMs;
  }
  finalizeMatchIfTerminal(closure, nk, dispatcher, nowMs, logger);
  if (closure.clocks.getPhase() === "closing") {
    closure.closingTicks++;
    const pendingSeriesRetries =
      Boolean(closure.seriesCode) &&
      closure.boardIndex >= 0 &&
      !closure.seriesReported &&
      closure.seriesReportAttempts < MAX_SERIES_REPORT_RETRIES;
    if (
      (!pendingSeriesRetries &&
        closure.closingTicks > DEFAULT_CLOSING_EMPTY_TICKS &&
        !Object.keys(closure.presences).length) ||
      closure.closingTicks > closure.closingMaxTicks
    )
      return closeMatch(closure, dispatcher, nk, logger);
  }
  return { state };
}

export const matchTerminate: nkruntime.MatchTerminateFunction = (
  ctx,
  logger,
  nk,
  _dispatcher,
  _tick,
  state,
) => {
  if (ctx.matchId) {
    const closure = closures[ctx.matchId];
    if (closure) {
      if (closure.authority.getGameOver()) {
        if (!closure.completionRecorded) {
          closure.completionRecorded = true;
          matchesCompletedCount++;
        }
        closure.terminalAtMs ??= Date.now();
        trySavePendingMatchReplay(closure, nk, logger);
      }
      logSeriesBoardAbandonedIfNeeded(closure, logger, "match_terminate");
      flushPendingSeriesReport(closure, nk, logger);
    }
    delete closures[ctx.matchId];
  }
  return { state };
};

export const matchSignal: nkruntime.MatchSignalFunction = (
  ctx,
  _logger,
  _nk,
  dispatcher,
  _tick,
  state,
  data,
) => {
  const closure = closures[matchIdOf(ctx)];
  if (
    closure &&
    data === "abort_unjoined" &&
    closure.clocks.getPhase() === "waiting_for_players" &&
    Object.keys(closure.presences).length === 0
  ) {
    closeMatch(closure, dispatcher);
    return null;
  }
  return {
    state,
    data: JSON.stringify({
      revision: closure ? closure.authority.getRevision() : -1,
      gameOver: closure ? closure.authority.getGameOver() : null,
    }),
  };
};
