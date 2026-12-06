import {
  AuthorityOwner,
  LifecycleClockManager,
  chooseDefaultBotAction,
  PLATFORM_PROTOCOL_VERSION,
  type DeckSubmission,
  type MatchSeed,
  type ReplayRecord,
} from "@tcg/platform-kernel";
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
  authority: AuthorityOwner<unknown, unknown>;
  clocks: LifecycleClockManager;
  presences: Record<string, nkruntime.Presence>;
  spectatorSessionIds: Record<string, boolean>;
  hotseatViewSeat: number;
  botCooldownTicks: number;
  botStepCounter: number;
  replaySaved: boolean;
  closingTicks: number;
  lastClockBroadcastMs: number;
};

// Each Nakama authoritative match runs in its own isolated Goja VM; store the
// mutable owner cleanly in a closure map keyed by ctx.matchId so Go<->JS state
// exchange stays tiny.
const closures: Record<string, MatchRuntimeClosure> = {};

function matchIdOf(ctx: nkruntime.Context): string {
  if (!ctx.matchId) throw new Error("MISSING_MATCH_ID");
  return ctx.matchId;
}

function broadcastProjections(
  closure: MatchRuntimeClosure,
  dispatcher: nkruntime.MatchDispatcher,
  nowMs: number,
): void {
  const clockJson = JSON.stringify(
    closure.clocks.snapshot(closure.authority.getClockFacts(), nowMs),
  );
  const sids = Object.keys(closure.presences);
  for (let i = 0; i < sids.length; i++) {
    const sid = sids[i]!;
    const p = closure.presences[sid]!;
    const isSpectator = closure.spectatorSessionIds[sid] === true;
    const proj = isSpectator
      ? closure.authority.project({ kind: "spectator" })
      : closure.authority.projectForUser(
          p.userId,
          closure.roomMode === "hotseat" ? closure.hotseatViewSeat : undefined,
        );
    dispatcher.broadcastMessage(
      OP_PROJECTION,
      JSON.stringify(proj),
      [p],
      null,
      true,
    );
    dispatcher.broadcastMessage(OP_CLOCKS, clockJson, [p], null, true);
  }
}

function finalizeMatchIfTerminal(
  closure: MatchRuntimeClosure,
  nk: nkruntime.Nakama,
  dispatcher: nkruntime.MatchDispatcher,
  nowMs: number,
): void {
  const gameOver = closure.authority.getGameOver();
  if (!gameOver || closure.replaySaved) return;
  closure.replaySaved = true;
  closure.clocks.setPhase("closing", nowMs);

  const replayId = `rep-${closure.matchId.split(".")[0]}-${nowMs}`;
  const replay: ReplayRecord = {
    schema: "tcg-replay-1",
    replayId,
    packId: closure.packId,
    packVersion: closure.authority.packVersion,
    formatId: closure.formatId,
    recordedAtMs: nowMs,
    seed: closure.authority.seed,
    actions: closure.authority.getActionLog(),
    gameOver,
  };
  const participants = closure.authority.getAllMembers().map((m) => m.userId);
  saveMatchReplay(nk, replay, participants);

  if (closure.seriesCode && closure.boardIndex >= 0) {
    reportTeamSeriesBoardResult(
      nk,
      closure.seriesCode,
      closure.boardIndex,
      gameOver,
    );
  }

  dispatcher.broadcastMessage(
    OP_REPLAY_READY,
    JSON.stringify({
      replayId,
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
  params,
) => {
  const packId = String(params.packId ?? "demo-elements");
  const formatId = String(params.formatId ?? "demo-1v1");
  const roomCode = String(params.roomCode ?? "");
  const roomMode = (params.roomMode as RoomMode) ?? "multiplayer";
  const hostUserId = String(params.hostUserId ?? "");
  const seriesCode = String(params.seriesCode ?? "");
  const boardIndex =
    typeof params.boardIndex === "number" ? params.boardIndex : -1;
  const randomSeed = String(params.randomSeed ?? nk.uuidv4());
  const seatParams = (params.seats as InitSeatParam[]) ?? [];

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

  const membership = seatParams.map((s) => ({
    userId: s.userId,
    seatIndex: s.seatIndex,
  }));

  const created = AuthorityOwner.create({
    module: pack.module,
    seed,
    format,
    catalog: effectiveCatalog,
    membership,
    ...(roomMode === "hotseat" ? { hotseatOwnerUserId: hostUserId } : {}),
  });
  if (!created.ok) {
    throw new Error(
      `MATCH_INIT_FAILED:${created.errors.map((e) => e.code + ":" + e.message).join(";")}`,
    );
  }

  const nowMs = Date.now();
  const clocks = new LifecycleClockManager(seatParams.length, nowMs);
  const botSeats = seatParams.filter((s) => s.isBot).map((s) => s.seatIndex);
  for (const bSeat of botSeats) clocks.markConnected(bSeat, nowMs);

  closures[matchId] = {
    matchId,
    packId,
    formatId,
    roomCode,
    roomMode,
    hostUserId,
    seriesCode,
    boardIndex,
    botSeats,
    authority: created.value,
    clocks,
    presences: {},
    spectatorSessionIds: {},
    hotseatViewSeat: 0,
    botCooldownTicks: 0,
    botStepCounter: 0,
    replaySaved: false,
    closingTicks: 0,
    lastClockBroadcastMs: nowMs,
  };

  return {
    state: { matchId, packId, formatId, roomCode },
    tickRate: 10,
    label: JSON.stringify({ packId, formatId, roomCode, roomMode, seriesCode }),
  };
};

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
  if (!closure) return { state, accept: false, rejectMessage: "MATCH_GONE" };

  const wantsSpectate = metadata && metadata.spectator === "true";
  if (wantsSpectate) return { state, accept: true };

  const isMember =
    closure.authority.getSeatForUser(presence.userId) !== null ||
    (closure.roomMode === "hotseat" && presence.userId === closure.hostUserId);
  if (!isMember) {
    return { state, accept: false, rejectMessage: "NOT_MEMBER" };
  }
  return { state, accept: true };
};

export const matchJoin: nkruntime.MatchJoinFunction = (
  ctx,
  _logger,
  _nk,
  dispatcher,
  _tick,
  state,
  presences,
) => {
  const closure = closures[matchIdOf(ctx)];
  if (!closure) return { state };
  const nowMs = Date.now();

  for (const p of presences) {
    closure.presences[p.sessionId] = p;
    const seat = closure.authority.getSeatForUser(p.userId);
    const isHotseatOwner =
      closure.roomMode === "hotseat" && p.userId === closure.hostUserId;
    if (isHotseatOwner) {
      for (let i = 0; i < closure.authority.seed.seats.length; i++) {
        closure.clocks.markConnected(i, nowMs);
      }
    } else if (seat !== null) {
      closure.clocks.markConnected(seat, nowMs);
    } else {
      closure.spectatorSessionIds[p.sessionId] = true;
    }
  }

  // Transition to playing once all human seats are connected (or immediately in hotseat/bot)
  const snap = closure.clocks.snapshot(
    closure.authority.getClockFacts(),
    nowMs,
  );
  if (
    closure.clocks.getPhase() === "waiting_for_players" &&
    snap.seats.every((s: { connected: boolean }) => s.connected)
  ) {
    closure.clocks.setPhase("playing", nowMs);
    closure.clocks.syncFacts(closure.authority.getClockFacts(), nowMs);
  }

  broadcastProjections(closure, dispatcher, nowMs);
  return { state };
};

export const matchLeave: nkruntime.MatchLeaveFunction = (
  ctx,
  _logger,
  _nk,
  dispatcher,
  _tick,
  state,
  presences,
) => {
  const closure = closures[matchIdOf(ctx)];
  if (!closure) return { state };
  const nowMs = Date.now();

  for (const p of presences) {
    delete closure.presences[p.sessionId];
    delete closure.spectatorSessionIds[p.sessionId];
    const seat = closure.authority.getSeatForUser(p.userId);
    if (seat !== null && closure.roomMode === "multiplayer") {
      const stillConnected = Object.keys(closure.presences).some(
        (sid) => closure.presences[sid]!.userId === p.userId,
      );
      if (!stillConnected) {
        closure.clocks.markDisconnected(seat, nowMs);
      }
    }
  }

  broadcastProjections(closure, dispatcher, nowMs);
  return { state };
};

export const matchLoop: nkruntime.MatchLoopFunction = (
  ctx,
  _logger,
  nk,
  dispatcher,
  _tick,
  state,
  messages,
) => {
  const closure = closures[matchIdOf(ctx)];
  if (!closure) return null;
  const nowMs = Date.now();
  let stateChanged = false;

  for (const msg of messages) {
    const sender = msg.sender;
    const isSpectator = closure.spectatorSessionIds[sender.sessionId] === true;
    const raw = nk.binaryToString(msg.data);

    if (msg.opCode === OP_SYNC) {
      try {
        const parsed = raw
          ? (JSON.parse(raw) as { hotseatViewSeat?: number })
          : {};
        if (
          closure.roomMode === "hotseat" &&
          sender.userId === closure.hostUserId &&
          typeof parsed.hotseatViewSeat === "number"
        ) {
          closure.hotseatViewSeat = parsed.hotseatViewSeat;
        }
      } catch {
        // Ignore malformed optional sync body
      }
      const proj = isSpectator
        ? closure.authority.project({ kind: "spectator" })
        : closure.authority.projectForUser(
            sender.userId,
            closure.roomMode === "hotseat"
              ? closure.hotseatViewSeat
              : undefined,
          );
      dispatcher.broadcastMessage(
        OP_PROJECTION,
        JSON.stringify(proj),
        [sender],
        null,
        true,
      );
      dispatcher.broadcastMessage(
        OP_CLOCKS,
        JSON.stringify(
          closure.clocks.snapshot(closure.authority.getClockFacts(), nowMs),
        ),
        [sender],
        null,
        true,
      );
      continue;
    }

    if (msg.opCode === OP_INTENT) {
      if (isSpectator) {
        dispatcher.broadcastMessage(
          OP_RECEIPT,
          JSON.stringify({
            protocolVersion: PLATFORM_PROTOCOL_VERSION,
            matchId: closure.matchId,
            result: "rejected",
            code: "NOT_MEMBER",
            message: "Spectators cannot submit gameplay intents",
          }),
          [sender],
          null,
          true,
        );
        continue;
      }

      const out = closure.authority.dispatch(sender.userId, raw, nowMs);
      dispatcher.broadcastMessage(
        OP_RECEIPT,
        JSON.stringify(out.receipt),
        [sender],
        null,
        true,
      );
      if (out.changed) {
        stateChanged = true;
        closure.clocks.syncFacts(closure.authority.getClockFacts(), nowMs);
        closure.botCooldownTicks = 4; // 400ms natural pacing before bot responds
      }
    }
  }

  // Practice Bot driver (plays cleanly through the exact same AuthorityOwner!)
  if (
    closure.clocks.getPhase() === "playing" &&
    closure.botSeats.length > 0 &&
    !closure.authority.getGameOver()
  ) {
    if (closure.botCooldownTicks > 0) {
      closure.botCooldownTicks--;
    } else {
      for (const botSeat of closure.botSeats) {
        const proj = closure.authority.project({
          kind: "seat",
          seatIndex: botSeat,
        });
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
        const botUser = closure.authority.seed.seats[botSeat]!.playerId;
        const out = closure.authority.dispatch(
          botUser,
          {
            protocolVersion: PLATFORM_PROTOCOL_VERSION,
            matchId: closure.matchId,
            requestId: `bot-req-${closure.botStepCounter}`,
            expectedRevision: closure.authority.getRevision(),
            intent: decision.intent,
          },
          nowMs,
        );
        if (out.changed) {
          stateChanged = true;
          closure.clocks.syncFacts(closure.authority.getClockFacts(), nowMs);
          closure.botCooldownTicks = 4;
          break;
        }
      }
    }
  }

  // Advance clocks & check expiries (multiplayer mode)
  if (closure.roomMode === "multiplayer" && !closure.authority.getGameOver()) {
    const expiries = closure.clocks.tick(
      closure.authority.getClockFacts(),
      nowMs,
    );
    if (expiries.length > 0) {
      const losingSeats = expiries.map(
        (e: { seatIndex: number }) => e.seatIndex,
      );
      const allSeats = closure.authority.seed.seats.map(
        (s: { seatIndex: number }) => s.seatIndex,
      );
      const winningSeats = allSeats.filter(
        (s: number) => losingSeats.indexOf(s) < 0,
      );
      closure.authority.forceTerminal(
        {
          reason: `clock_timeout:${expiries[0]!.kind}`,
          winningSeats,
          losingSeats,
        },
        nowMs,
      );
      stateChanged = true;
    }
  }

  if (stateChanged) {
    finalizeMatchIfTerminal(closure, nk, dispatcher, nowMs);
    broadcastProjections(closure, dispatcher, nowMs);
    closure.lastClockBroadcastMs = nowMs;
  } else if (nowMs - closure.lastClockBroadcastMs >= 2000) {
    // Periodic clock sync every 2s
    const snap = JSON.stringify(
      closure.clocks.snapshot(closure.authority.getClockFacts(), nowMs),
    );
    dispatcher.broadcastMessage(OP_CLOCKS, snap, null, null, true);
    closure.lastClockBroadcastMs = nowMs;
  }

  if (closure.clocks.getPhase() === "closing") {
    closure.closingTicks++;
    if (
      closure.closingTicks > 300 &&
      Object.keys(closure.presences).length === 0
    ) {
      delete closures[matchIdOf(ctx)];
      return null;
    }
  }

  return { state };
};

export const matchTerminate: nkruntime.MatchTerminateFunction = (
  ctx,
  _logger,
  _nk,
  _dispatcher,
  _tick,
  state,
) => {
  if (ctx.matchId) delete closures[ctx.matchId];
  return { state };
};

export const matchSignal: nkruntime.MatchSignalFunction = (
  ctx,
  _logger,
  _nk,
  _dispatcher,
  _tick,
  state,
) => {
  const closure = closures[matchIdOf(ctx)];
  return {
    state,
    data: JSON.stringify({
      revision: closure ? closure.authority.getRevision() : -1,
      gameOver: closure ? closure.authority.getGameOver() : null,
    }),
  };
};
