import { AuthorityOwner, type ReplayActionRecord } from "./authority.js";
import { clone } from "./facilities.js";
import type { GameModule } from "./game-module.js";
import type { RecipientProjection } from "./topology.js";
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
}): Outcome<ReplayFrame[]> {
  const { replay, module, format, catalog, viewer } = params;
  const membership = replay.seed.seats.map((s) => ({
    userId: s.playerId,
    seatIndex: s.seatIndex,
  }));
  const created = AuthorityOwner.create({
    module,
    seed: replay.seed,
    format,
    catalog,
    membership,
  });
  if (!created.ok) return created;

  const owner = created.value;
  const totalSteps = replay.actions.length;
  const frames: ReplayFrame[] = [
    {
      stepIndex: 0,
      totalSteps,
      action: null,
      projection: owner.project(viewer),
    },
  ];

  for (let i = 0; i < replay.actions.length; i++) {
    const act = replay.actions[i]!;
    const seat = replay.seed.seats[act.seatIndex];
    if (!seat) {
      return fail(
        "REPLAY_CORRUPT",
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

    const dispatched = owner.dispatch(seat.playerId, env, act.timestampMs);
    if (dispatched.receipt.result !== "accepted") {
      return fail(
        "REPLAY_DIVERGENCE",
        `Step ${i + 1} rejected: ${dispatched.receipt.code}`,
      );
    }
    frames.push({
      stepIndex: i + 1,
      totalSteps,
      action: clone(act),
      projection: owner.project(viewer),
    });
  }

  return ok(frames);
}
