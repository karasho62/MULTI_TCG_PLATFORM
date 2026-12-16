import {
  MAX_LEDGER_RECORDS,
  AuthorityOwner,
  type ReplayActionRecord,
} from "./authority.js";
import { canonicalJson, isDeepStrictEqual, clone } from "./facilities.js";
import type { GameModule } from "./game-module.js";
import type { MatchEvent, RecipientProjection } from "./topology.js";
import {
  fail,
  ok,
  type CardCatalog,
  type FormatPolicy,
  type GameOverSummary,
  type MatchSeed,
  type Outcome,
  type SeatViewer,
} from "./types.js";

export type ReplayRecord = {
  schema: "tcg-replay-1";
  replayId: string;
  packId: string;
  packVersion: string;
  formatId: string;
  recordedAtMs: number;
  seed: MatchSeed;
  actions: ReplayActionRecord[];
  gameOver: GameOverSummary | null;
};

export type ReplayFrame = {
  stepIndex: number;
  totalSteps: number;
  action: ReplayActionRecord | null;
  projection: RecipientProjection;
};

/**
 * Reconstructs every step of a saved ReplayRecord deterministically so clients
 * (such as Godot's Visual Replay Player) can scrub forward and rewind cleanly.
 */
export function buildReplayTimeline<TState, TIntent>(params: {
  replay: ReplayRecord;
  module: GameModule<TState, TIntent>;
  format: FormatPolicy;
  catalog: CardCatalog;
  viewer: SeatViewer;
  redactForViewer?: boolean;
}): Outcome<ReplayFrame[]> {
  const { replay, module, format, catalog, viewer } = params;
  if (
    replay.packId !== module.packId ||
    replay.packVersion !== module.packVersion ||
    replay.formatId !== format.formatId
  )
    return fail("REPLAY_MISMATCH", "Replay pack or format mismatch");
  const membership = replay.seed.seats.map((s) => ({
    userId: `replay-seat-${s.seatIndex}`,
    seatIndex: s.seatIndex,
  }));
  const created = AuthorityOwner.create({
    module,
    seed: replay.seed,
    format,
    catalog,
    membership,
    maxLedgerRecords: Math.max(MAX_LEDGER_RECORDS, replay.actions.length + 16),
  });
  if (!created.ok) return created;

  const owner = created.value;
  const totalSteps = replay.actions.length;
  function project() {
    const projection = owner.project(viewer);
    if (params.redactForViewer !== false)
      projection.recentEvents = projection.recentEvents.filter(
        visibleTo(projection, viewer),
      );
    return projection;
  }
  const frames: ReplayFrame[] = [
    {
      stepIndex: 0,
      totalSteps,
      action: null,
      projection: project(),
    },
  ];

  for (let i = 0; i < replay.actions.length; i++) {
    const act = replay.actions[i]!;
    let events: ReplayActionRecord["events"];
    if (act.terminate) {
      if (owner.getGameOver() || act.seatIndex !== -1)
        return fail("REPLAY_DIVERGENCE", "Invalid termination");
      events = [owner.forceTerminal(act.terminate, act.timestampMs)];
    } else {
      let seat;
      for (const member of membership)
        if (member.seatIndex === act.seatIndex) seat = member;
      if (!seat) {
        return fail(
          "REPLAY_DIVERGENCE",
          `Missing seat ${act.seatIndex} at step ${i}`,
        );
      }
      const env: {
        protocolVersion: "tcg-platform-v1";
        matchId: string;
        requestId: string;
        expectedRevision: number;
        concede?: boolean;
        intent?: Record<string, unknown>;
      } = {
        protocolVersion: "tcg-platform-v1",
        matchId: replay.seed.matchId,
        requestId: `replay-step-${i + 1}`,
        expectedRevision: owner.getRevision(),
      };
      if (act.concede === true) env.concede = true;
      if (act.intent) env.intent = clone(act.intent);

      const dispatched = owner.dispatch(seat.userId, env, act.timestampMs);
      if (dispatched.receipt.result !== "accepted") {
        return fail(
          "REPLAY_DIVERGENCE",
          `Step ${i + 1} rejected: ${dispatched.receipt.code}`,
        );
      }
      events = dispatched.events;
    }
    if (
      owner.getRevision() !== act.revision ||
      canonicalJson(events) !== canonicalJson(act.events)
    )
      return fail(
        "REPLAY_DIVERGENCE",
        `Revision or events differ at step ${i + 1}`,
      );
    const projection = project();
    frames.push({
      stepIndex: i + 1,
      totalSteps,
      action:
        params.redactForViewer === false
          ? clone(act)
          : redact(act, projection, viewer),
      projection,
    });
  }

  if (!isDeepStrictEqual(owner.getGameOver(), replay.gameOver))
    return fail("REPLAY_DIVERGENCE", "Final outcome differs");
  return ok(frames);
}

function redact(
  record: ReplayActionRecord,
  projection: RecipientProjection,
  viewer: SeatViewer,
) {
  const action = clone(record);
  const team =
    viewer.kind === "seat" ? teamId(projection, viewer.seatIndex) : undefined;
  action.events = action.events.filter(visibleTo(projection, viewer));
  if (
    action.intent &&
    !(
      viewer.kind === "seat" &&
      (viewer.seatIndex === action.seatIndex ||
        (team !== undefined && team === teamId(projection, action.seatIndex)))
    )
  ) {
    if (typeof action.intent.kind === "string")
      action.intent = { kind: action.intent.kind };
    else delete action.intent;
  }
  return action;
}
function teamId(projection: RecipientProjection, index: number) {
  for (const team of projection.teams ?? [])
    if (team.seats.indexOf(index) >= 0) return team.teamId;
  for (const seat of projection.seats)
    if (seat.seatIndex === index) return seat.teamId;
  return undefined;
}
function visibleTo(projection: RecipientProjection, viewer: SeatViewer) {
  const team =
    viewer.kind === "seat" ? teamId(projection, viewer.seatIndex) : undefined;
  return ({ visibility: v }: MatchEvent) => {
    if (!v || v.kind === "public") return true;
    if (viewer.kind !== "seat") return false;
    return v.kind === "seat"
      ? v.seatIndex === viewer.seatIndex
      : v.kind === "team" && team !== undefined && v.teamId === team;
  };
}
