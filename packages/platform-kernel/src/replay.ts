import {
  MAX_LEDGER_RECORDS,
  AuthorityOwner,
  type AuthorityCheckpoint,
  type AuthorityConfig,
  type ReplayActionRecord,
} from "./authority.js";
import {
  canonicalJson,
  clone,
  isDeepStrictEqual,
  sha256,
} from "./facilities.js";
import { isPlainObject } from "./json.js";
import type { GameModule } from "./game-module.js";
import type {
  BoardTopologySpec,
  MatchEvent,
  RecipientProjection,
} from "./topology.js";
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

export type ReplayCheckpoint = {
  readonly replayId: string;
  readonly completedActions: number;
  readonly revision: number;
};

type InternalReplayCheckpoint = {
  replayId: string;
  packId: string;
  packVersion: string;
  formatId: string;
  seed: MatchSeed;
  overrides: FormatPolicy["overrides"];
  catalogAlreadyOverridden: boolean;
  actionsPrefixDigest: string;
  completedActions: number;
  authority: AuthorityCheckpoint;
};

const ACTION_DIGEST_CACHE =
  typeof WeakMap === "function"
    ? new WeakMap<ReplayActionRecord, string>()
    : null;

function digestReplayAction(action: ReplayActionRecord): string {
  if (ACTION_DIGEST_CACHE) {
    const cached = ACTION_DIGEST_CACHE.get(action);
    if (cached !== undefined) return cached;
  }
  const d = sha256(canonicalJson(action));
  if (ACTION_DIGEST_CACHE) ACTION_DIGEST_CACHE.set(action, d);
  return d;
}

function computeActionsPrefixDigest(
  actions: readonly ReplayActionRecord[],
  count: number,
): string {
  if (count <= 0) return "0:";
  const hashes: string[] = new Array(count);
  for (let i = 0; i < count; i++) {
    hashes[i] = digestReplayAction(actions[i]!);
  }
  return sha256(`${count}:${hashes.join(",")}`);
}

const CHECKPOINT_STORE =
  typeof WeakMap === "function"
    ? new WeakMap<ReplayCheckpoint, InternalReplayCheckpoint>()
    : null;

/** Explicitly drops cached checkpoint state once a caller finishes chunked replay. */
export function disposeReplayCheckpoint(
  checkpoint: ReplayCheckpoint | undefined,
): boolean {
  if (!checkpoint || !CHECKPOINT_STORE) return false;
  return CHECKPOINT_STORE.delete(checkpoint);
}

export type ReplayTimelineChunk = {
  totalFrames: number;
  startStep: number;
  nextStartStep: number;
  truncated: boolean;
  topology?: BoardTopologySpec;
  checkpoint?: ReplayCheckpoint;
  frames: ReplayFrame[];
};

export type BuildReplayTimelineParams<TState, TIntent> = {
  replay: ReplayRecord;
  module: GameModule<TState, TIntent>;
  format: FormatPolicy;
  catalog: CardCatalog;
  catalogAlreadyOverridden?: boolean;
  viewer: SeatViewer;
  redactForViewer?: boolean;
};

export type BuildReplayTimelineChunkParams<TState, TIntent> =
  BuildReplayTimelineParams<TState, TIntent> & {
    startStep?: number;
    maxFrames?: number;
    maxBuildMs?: number;
    includeLegalActions?: boolean;
    omitFrameTopology?: boolean;
    checkpoint?: ReplayCheckpoint;
    trustedPureModule?: boolean;
  };

/**
 * Reconstructs every step of a saved ReplayRecord deterministically so clients
 * (such as Godot's Visual Replay Player) can scrub forward and rewind cleanly.
 */
export function buildReplayTimeline<TState, TIntent>(
  params: BuildReplayTimelineParams<TState, TIntent>,
): Outcome<ReplayFrame[]> {
  const chunk = buildReplayTimelineChunk({
    ...params,
    startStep: 0,
    includeLegalActions: true,
    omitFrameTopology: false,
  });
  if (!chunk.ok) return chunk;
  return ok(chunk.value.frames);
}

/**
 * Reconstructs a bounded slice of ReplayFrames using trusted replay mode,
 * skipping projection on skipped prefix steps and optionally omitting
 * legalActions or repeating per-frame board topology.
 */
export function buildReplayTimelineChunk<TState, TIntent>(
  params: BuildReplayTimelineChunkParams<TState, TIntent>,
): Outcome<ReplayTimelineChunk> {
  const { replay, module, format, catalog, viewer } = params;
  if (
    !isPlainObject(replay) ||
    !Array.isArray(replay.actions) ||
    !isPlainObject(replay.seed) ||
    !Array.isArray(replay.seed.seats)
  ) {
    return fail("INVALID_REPLAY_PARAMS", "Malformed replay record");
  }
  if (
    replay.packId !== module.packId ||
    replay.packVersion !== module.packVersion ||
    replay.formatId !== format.formatId
  )
    return fail("REPLAY_MISMATCH", "Replay pack or format mismatch");
  if (replay.seed.randomSeed === "[REDACTED]") {
    return fail(
      "INVALID_REPLAY_PARAMS",
      "Replay seed is redacted and cannot be simulated",
    );
  }

  const startStep = params.startStep ?? 0;
  if (!Number.isInteger(startStep) || startStep < 0) {
    return fail(
      "INVALID_REPLAY_PARAMS",
      "startStep must be a non-negative integer",
    );
  }
  if (
    params.maxFrames !== undefined &&
    (!Number.isInteger(params.maxFrames) || params.maxFrames < 1)
  ) {
    return fail(
      "INVALID_REPLAY_PARAMS",
      "maxFrames must be a positive integer",
    );
  }
  if (
    params.maxBuildMs !== undefined &&
    (typeof params.maxBuildMs !== "number" ||
      !Number.isFinite(params.maxBuildMs) ||
      params.maxBuildMs < 0)
  ) {
    return fail(
      "INVALID_REPLAY_PARAMS",
      "maxBuildMs must be a non-negative number",
    );
  }

  const maxFrames = params.maxFrames ?? Number.POSITIVE_INFINITY;
  const maxBuildMs = params.maxBuildMs ?? Number.POSITIVE_INFINITY;
  const includeLegalActions = params.includeLegalActions === true;
  const omitFrameTopology = params.omitFrameTopology === true;
  const redactForViewer = params.redactForViewer !== false;

  const totalSteps = replay.actions.length;
  const totalFrames = totalSteps + 1;
  if (startStep >= totalFrames) {
    return ok({
      totalFrames,
      startStep,
      nextStartStep: startStep,
      truncated: false,
      frames: [],
    });
  }

  const membership = replay.seed.seats.map((s) => ({
    userId: `replay-seat-${s.seatIndex}`,
    seatIndex: s.seatIndex,
  }));
  const seatSet: Record<number, boolean> = Object.create(null);
  for (const s of replay.seed.seats) seatSet[s.seatIndex] = true;

  const authConfig: AuthorityConfig<TState, TIntent> = {
    module,
    seed: replay.seed,
    format,
    catalog,
    ...(params.catalogAlreadyOverridden
      ? { catalogAlreadyOverridden: true }
      : {}),
    ...(params.trustedPureModule ? { trustedPureModule: true } : {}),
    membership,
    maxLedgerRecords: Math.max(MAX_LEDGER_RECORDS, replay.actions.length + 16),
    replayMode: true,
  };

  let resumeActionIndex = 0;
  let owner: AuthorityOwner<TState, TIntent> | null = null;
  const rawCheckpoint = params.checkpoint;
  const internalCheckpoint =
    rawCheckpoint && CHECKPOINT_STORE
      ? CHECKPOINT_STORE.get(rawCheckpoint)
      : undefined;
  const catalogAlreadyOverridden = params.catalogAlreadyOverridden === true;
  if (
    internalCheckpoint &&
    internalCheckpoint.replayId === replay.replayId &&
    internalCheckpoint.packId === module.packId &&
    internalCheckpoint.packVersion === module.packVersion &&
    internalCheckpoint.formatId === format.formatId &&
    internalCheckpoint.catalogAlreadyOverridden === catalogAlreadyOverridden &&
    internalCheckpoint.completedActions >= 0 &&
    internalCheckpoint.completedActions <= totalSteps &&
    (startStep === 0
      ? internalCheckpoint.completedActions === 0
      : internalCheckpoint.completedActions <= startStep) &&
    isDeepStrictEqual(internalCheckpoint.seed, replay.seed) &&
    isDeepStrictEqual(internalCheckpoint.overrides, format.overrides) &&
    replay.actions.length >= internalCheckpoint.completedActions &&
    internalCheckpoint.actionsPrefixDigest ===
      computeActionsPrefixDigest(
        replay.actions,
        internalCheckpoint.completedActions,
      )
  ) {
    const restored = AuthorityOwner.restoreFromCheckpoint(
      authConfig,
      internalCheckpoint.authority as AuthorityCheckpoint<TState>,
    );
    if (restored.ok) {
      owner = restored.value;
      resumeActionIndex = internalCheckpoint.completedActions;
    }
  }
  if (!owner) {
    const created = AuthorityOwner.create(authConfig);
    if (!created.ok) return created;
    owner = created.value;
  }

  const startedAt = Date.now();
  let chunkTopology: BoardTopologySpec | undefined;
  const frames: ReplayFrame[] = [];
  const skipProjClone = params.trustedPureModule === true;

  function makeCheckpoint(
    completedActions: number,
  ): ReplayCheckpoint | undefined {
    if (!CHECKPOINT_STORE) return undefined;
    const token: ReplayCheckpoint = {
      replayId: replay.replayId,
      completedActions,
      revision: owner!.getRevision(),
    };
    CHECKPOINT_STORE.set(token, {
      replayId: replay.replayId,
      packId: module.packId,
      packVersion: module.packVersion,
      formatId: format.formatId,
      seed: clone(replay.seed),
      overrides: clone(format.overrides),
      catalogAlreadyOverridden,
      actionsPrefixDigest: computeActionsPrefixDigest(
        replay.actions,
        completedActions,
      ),
      completedActions,
      authority: owner!.exportCheckpoint(),
    });
    return token;
  }

  function projectFrame(): {
    projection: RecipientProjection;
    seatTeamMap: Record<number, string | undefined>;
  } {
    const canOmitTopology = omitFrameTopology && chunkTopology !== undefined;
    const projection = owner!.project(viewer, {
      skipLegalActions: !includeLegalActions,
      omitTopology: canOmitTopology,
      skipClone: skipProjClone,
    });
    const seatTeamMap = buildSeatTeamMap(projection);
    if (redactForViewer && projection.recentEvents.length > 0) {
      projection.recentEvents = projection.recentEvents.filter(
        visibleTo(seatTeamMap, viewer),
      );
    }
    if (omitFrameTopology) {
      if (chunkTopology === undefined) {
        chunkTopology = projection.topology;
      }
      delete (projection as { topology?: BoardTopologySpec }).topology;
    }
    return { projection, seatTeamMap };
  }

  if (startStep === 0) {
    frames.push({
      stepIndex: 0,
      totalSteps,
      action: null,
      projection: projectFrame().projection,
    });
    if (totalSteps === 0) {
      if (!isDeepStrictEqual(owner.getGameOver(), replay.gameOver))
        return fail("REPLAY_DIVERGENCE", "Final outcome differs");
      return ok({
        totalFrames,
        startStep,
        nextStartStep: 1,
        truncated: false,
        ...(omitFrameTopology && chunkTopology
          ? { topology: chunkTopology }
          : {}),
        frames,
      });
    }
    if (frames.length >= maxFrames || Date.now() - startedAt >= maxBuildMs) {
      const checkpoint = makeCheckpoint(0);
      return ok({
        totalFrames,
        startStep,
        nextStartStep: 1,
        truncated: true,
        ...(omitFrameTopology && chunkTopology
          ? { topology: chunkTopology }
          : {}),
        ...(checkpoint ? { checkpoint } : {}),
        frames,
      });
    }
  }

  for (let i = resumeActionIndex; i < totalSteps; i++) {
    const act = replay.actions[i];
    if (!isPlainObject(act)) {
      return fail("REPLAY_DIVERGENCE", `Malformed action record at step ${i}`);
    }
    let events: ReplayActionRecord["events"];
    if (act.terminate) {
      if (owner.getGameOver() || act.seatIndex !== -1)
        return fail("REPLAY_DIVERGENCE", "Invalid termination");
      events = [owner.forceTerminal(act.terminate, act.timestampMs)];
    } else {
      if (!seatSet[act.seatIndex]) {
        return fail(
          "REPLAY_DIVERGENCE",
          `Missing seat ${act.seatIndex} at step ${i}`,
        );
      }
      const dispatched = owner.dispatchReplayStep({
        seatIndex: act.seatIndex,
        ...(act.concede !== undefined ? { concede: act.concede } : {}),
        ...(act.intent !== undefined ? { intent: act.intent } : {}),
        timestampMs: act.timestampMs,
      });
      if (!dispatched.ok) {
        return fail(
          "REPLAY_DIVERGENCE",
          `Step ${i + 1} rejected: ${dispatched.errors[0]?.code ?? "RULE_REJECTED"}`,
        );
      }
      events = dispatched.value.events;
    }
    if (
      owner.getRevision() !== act.revision ||
      !isDeepStrictEqual(events, act.events)
    )
      return fail(
        "REPLAY_DIVERGENCE",
        `Revision or events differ at step ${i + 1}`,
      );

    const stepIndex = i + 1;
    if (stepIndex >= startStep) {
      const { projection, seatTeamMap } = projectFrame();
      frames.push({
        stepIndex,
        totalSteps,
        action:
          params.redactForViewer === false
            ? clone(act)
            : redact(act, seatTeamMap, viewer),
        projection,
      });
      const nextStartStep = stepIndex + 1;
      if (nextStartStep === totalFrames) {
        if (!isDeepStrictEqual(owner.getGameOver(), replay.gameOver))
          return fail("REPLAY_DIVERGENCE", "Final outcome differs");
        return ok({
          totalFrames,
          startStep,
          nextStartStep,
          truncated: false,
          ...(omitFrameTopology && chunkTopology
            ? { topology: chunkTopology }
            : {}),
          frames,
        });
      }
      if (frames.length >= maxFrames || Date.now() - startedAt >= maxBuildMs) {
        const checkpoint = makeCheckpoint(i + 1);
        return ok({
          totalFrames,
          startStep,
          nextStartStep,
          truncated: true,
          ...(omitFrameTopology && chunkTopology
            ? { topology: chunkTopology }
            : {}),
          ...(checkpoint ? { checkpoint } : {}),
          frames,
        });
      }
    }
  }

  if (!isDeepStrictEqual(owner.getGameOver(), replay.gameOver))
    return fail("REPLAY_DIVERGENCE", "Final outcome differs");
  return ok({
    totalFrames,
    startStep,
    nextStartStep: totalFrames,
    truncated: false,
    ...(omitFrameTopology && chunkTopology ? { topology: chunkTopology } : {}),
    frames,
  });
}

function buildSeatTeamMap(
  projection: RecipientProjection,
): Record<number, string | undefined> {
  const map: Record<number, string | undefined> = Object.create(null);
  for (const seat of projection.seats) {
    map[seat.seatIndex] = seat.teamId;
  }
  for (const team of projection.teams ?? []) {
    for (const s of team.seats) {
      map[s] = team.teamId;
    }
  }
  return map;
}

function redact(
  record: ReplayActionRecord,
  seatTeamMap: Record<number, string | undefined>,
  viewer: SeatViewer,
): ReplayActionRecord {
  const viewerTeam =
    viewer.kind === "seat" ? seatTeamMap[viewer.seatIndex] : undefined;
  const visible = visibleTo(seatTeamMap, viewer, viewerTeam);
  const events: MatchEvent[] = [];
  for (let i = 0; i < record.events.length; i++) {
    const ev = record.events[i]!;
    if (visible(ev)) events.push(clone(ev));
  }
  const canSeeIntent =
    viewer.kind === "seat" &&
    (viewer.seatIndex === record.seatIndex ||
      (viewerTeam !== undefined &&
        viewerTeam === seatTeamMap[record.seatIndex]));
  let intent: Record<string, unknown> | undefined;
  if (record.intent) {
    if (canSeeIntent) {
      intent = clone(record.intent);
    } else if (typeof record.intent.kind === "string") {
      intent = { kind: record.intent.kind };
    }
  }
  return {
    revision: record.revision,
    seatIndex: record.seatIndex,
    ...(record.terminate !== undefined
      ? { terminate: clone(record.terminate) }
      : {}),
    ...(record.concede !== undefined ? { concede: record.concede } : {}),
    ...(intent !== undefined ? { intent } : {}),
    events,
    timestampMs: record.timestampMs,
  };
}
function visibleTo(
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
