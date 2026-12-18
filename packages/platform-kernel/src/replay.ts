import {
  MAX_LEDGER_RECORDS,
  STANDARD_PROJECTION_KEYS,
  AuthorityOwner,
  visibleTo,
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
import {
  hasOwn,
  isFiniteNumber,
  isIdentifier,
  isPlainObject,
  isSafeNonNegativeInt,
} from "./json.js";
import type { GameModule } from "./game-module.js";
import type {
  BoardTopologySpec,
  CombatSnapshotView,
  LegalActionSet,
  MatchEvent,
  RecipientProjection,
  ZoneOwnerScope,
  ZoneStateView,
} from "./topology.js";
import {
  fail,
  ok,
  type CardCatalog,
  type FormatPolicy,
  type GameOverSummary,
  type MatchSeed,
  type Outcome,
  type SeatSeed,
  type SeatStatus,
  type SeatViewer,
  type TeamConfig,
  type TurnOwnership,
} from "./types.js";

export const MAX_REPLAY_ACTIONS = 10_000;

export type ReplayRecord = {
  schema?: "tcg-replay-1";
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
  seedDigest: string;
  overridesDigest: string;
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

export type ReplayZoneKey = {
  zoneId: string;
  ownerScope: ZoneOwnerScope;
  ownerSeat?: number;
  teamId?: string;
};

export type ReplayFrameDelta = {
  stepIndex: number;
  totalSteps: number;
  action: ReplayActionRecord | null;
  revision: number;
  turnNumber: number;
  phase: string;
  seatsChanged?: SeatStatus[];
  teamsChanged?: TeamConfig[];
  turn: TurnOwnership;
  /** Zones replaced or added relative to the previous reconstructed frame in the chunk. */
  changedZones: ZoneStateView[];
  /** Compound zone keys removed relative to the previous reconstructed frame. */
  removedZones?: ReplayZoneKey[];
  combat: CombatSnapshotView | null;
  trackPositions?: Record<string, Record<string, number>>;
  recentEvents: MatchEvent[];
  legalActions: LegalActionSet | null;
  gameOver: GameOverSummary | null;
  /** Non-standard custom projection properties carried across deltas. */
  customFields?: Record<string, unknown>;
};

export type ReplayTimelineChunk = {
  totalFrames: number;
  startStep: number;
  nextStartStep: number;
  truncated: boolean;
  topology?: BoardTopologySpec;
  checkpoint?: ReplayCheckpoint;
  frames: ReplayFrame[];
  deltaFrames?: ReplayFrameDelta[];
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
    deltaEncode?: boolean;
    checkpoint?: ReplayCheckpoint;
    trustedPureModule?: boolean;
  };

function validateReplayRecordEnvelope(
  replay: ReplayRecord,
  allowRedactedSeed: boolean,
): Outcome<true> {
  if (
    !isPlainObject(replay) ||
    !Array.isArray(replay.actions) ||
    !isPlainObject(replay.seed) ||
    !Array.isArray(replay.seed.seats) ||
    replay.seed.seats.length === 0
  ) {
    return fail("INVALID_REPLAY_PARAMS", "Malformed replay record");
  }
  if (replay.schema !== undefined && replay.schema !== "tcg-replay-1") {
    return fail(
      "INVALID_REPLAY_PARAMS",
      `Unsupported replay schema '${String(replay.schema)}'`,
    );
  }
  if (
    !isIdentifier(replay.replayId) ||
    !isSafeNonNegativeInt(replay.recordedAtMs)
  ) {
    return fail(
      "INVALID_REPLAY_PARAMS",
      "ReplayRecord requires valid replayId and recordedAtMs",
    );
  }
  if (
    typeof replay.seed.randomSeed !== "string" ||
    (!allowRedactedSeed && replay.seed.randomSeed === "[REDACTED]")
  ) {
    return fail(
      "INVALID_REPLAY_PARAMS",
      "Replay seed is missing or redacted and cannot be simulated",
    );
  }
  if (replay.actions.length > MAX_REPLAY_ACTIONS) {
    return fail(
      "INVALID_REPLAY_PARAMS",
      `Replay actions (${replay.actions.length}) exceed MAX_REPLAY_ACTIONS (${MAX_REPLAY_ACTIONS})`,
    );
  }
  for (let i = 0; i < replay.seed.seats.length; i++) {
    const s = replay.seed.seats[i]!;
    if (
      !isPlainObject(s) ||
      !isSafeNonNegativeInt(s.seatIndex) ||
      !isIdentifier(s.playerId) ||
      !isPlainObject(s.deck)
    ) {
      return fail("INVALID_REPLAY_PARAMS", `Malformed SeatSeed at index ${i}`);
    }
  }
  return ok(true);
}

function zoneCompoundKey(z: {
  zoneId: string;
  ownerScope: ZoneOwnerScope;
  ownerSeat?: number;
  teamId?: string;
}): string {
  return `${z.zoneId}\0${z.ownerScope}\0${z.ownerSeat ?? ""}\0${z.teamId ?? ""}`;
}

function extractZoneKey(z: ZoneStateView): ReplayZoneKey {
  const key: ReplayZoneKey = {
    zoneId: z.zoneId,
    ownerScope: z.ownerScope,
  };
  if (z.ownerSeat !== undefined) key.ownerSeat = z.ownerSeat;
  if (z.teamId !== undefined) key.teamId = z.teamId;
  return key;
}

function buildProjectionDelta(
  prev: RecipientProjection,
  curr: RecipientProjection,
  stepIndex: number,
  totalSteps: number,
  action: ReplayActionRecord | null,
): ReplayFrameDelta {
  const prevMap: Record<string, ZoneStateView> = Object.create(null);
  const prevKeys: string[] = [];
  for (let i = 0; i < prev.zones.length; i++) {
    const z = prev.zones[i]!;
    const k = zoneCompoundKey(z);
    prevMap[k] = z;
    prevKeys.push(k);
  }
  const currSeen: Record<string, true> = Object.create(null);
  const changedZones: ZoneStateView[] = [];
  for (let i = 0; i < curr.zones.length; i++) {
    const z = curr.zones[i]!;
    const k = zoneCompoundKey(z);
    currSeen[k] = true;
    const prevZone = prevMap[k];
    if (!prevZone || canonicalJson(prevZone) !== canonicalJson(z)) {
      changedZones.push(z);
    }
  }
  const removedZones: ReplayZoneKey[] = [];
  for (let i = 0; i < prevKeys.length; i++) {
    const pk = prevKeys[i]!;
    if (!currSeen[pk]) {
      removedZones.push(extractZoneKey(prevMap[pk]!));
    }
  }
  const delta: ReplayFrameDelta = {
    stepIndex,
    totalSteps,
    action,
    revision: curr.revision,
    turnNumber: curr.turnNumber,
    phase: curr.phase,
    turn: curr.turn,
    changedZones,
    combat: curr.combat,
    recentEvents: curr.recentEvents,
    legalActions: curr.legalActions,
    gameOver: curr.gameOver,
  };
  if (canonicalJson(curr.seats) !== canonicalJson(prev.seats)) {
    delta.seatsChanged = curr.seats;
  }
  if (
    curr.teams !== undefined &&
    canonicalJson(curr.teams) !== canonicalJson(prev.teams)
  ) {
    delta.teamsChanged = curr.teams;
  }
  if (removedZones.length > 0) {
    delta.removedZones = removedZones;
  }
  if (curr.trackPositions !== undefined) {
    delta.trackPositions = curr.trackPositions;
  }
  const currRec = curr as unknown as Record<string, unknown>;
  let customFields: Record<string, unknown> | null = null;
  for (const k in currRec) {
    if (!hasOwn(currRec, k) || hasOwn(STANDARD_PROJECTION_KEYS, k)) continue;
    if (!customFields) customFields = {};
    if (k === "__proto__") {
      Object.defineProperty(customFields, k, {
        value: currRec[k],
        enumerable: true,
        writable: true,
        configurable: true,
      });
    } else {
      customFields[k] = currRec[k];
    }
  }
  if (customFields) {
    delta.customFields = customFields;
  }
  return delta;
}

/**
 * Reconstructs full `ReplayFrame[]` from an anchor `ReplayTimelineChunk` and any `deltaFrames`.
 */
export function expandReplayTimelineChunk(
  chunk: ReplayTimelineChunk,
): ReplayFrame[] {
  if (!Array.isArray(chunk.frames) || chunk.frames.length === 0) return [];
  const out: ReplayFrame[] = [];
  for (let i = 0; i < chunk.frames.length; i++) {
    const f = chunk.frames[i]!;
    let proj: RecipientProjection = clone(f.projection);
    if (!hasOwn(proj, "topology") && chunk.topology !== undefined) {
      const next: Record<string, unknown> = {
        ...proj,
        topology: clone(chunk.topology),
      };
      delete next.topologyOmitted;
      proj = next as unknown as RecipientProjection;
    }
    out.push({
      stepIndex: f.stepIndex,
      totalSteps: f.totalSteps,
      action: f.action ? clone(f.action) : null,
      projection: proj,
    });
  }
  if (!chunk.deltaFrames || chunk.deltaFrames.length === 0) return out;
  let prevProj = out[out.length - 1]!.projection;
  for (let i = 0; i < chunk.deltaFrames.length; i++) {
    const d = chunk.deltaFrames[i]!;
    const removed: Record<string, true> = Object.create(null);
    if (d.removedZones) {
      for (let r = 0; r < d.removedZones.length; r++) {
        removed[zoneCompoundKey(d.removedZones[r]!)] = true;
      }
    }
    const changedByKey: Record<string, ZoneStateView> = Object.create(null);
    const changedSeen: Record<string, true> = Object.create(null);
    for (let c = 0; c < d.changedZones.length; c++) {
      const z = d.changedZones[c]!;
      changedByKey[zoneCompoundKey(z)] = clone(z);
    }
    const zones: ZoneStateView[] = [];
    for (let z = 0; z < prevProj.zones.length; z++) {
      const existing = prevProj.zones[z]!;
      const k = zoneCompoundKey(existing);
      if (removed[k]) continue;
      if (changedByKey[k]) {
        zones.push(changedByKey[k]!);
        changedSeen[k] = true;
      } else {
        zones.push(clone(existing));
      }
    }
    for (let c = 0; c < d.changedZones.length; c++) {
      const k = zoneCompoundKey(d.changedZones[c]!);
      if (!changedSeen[k]) {
        zones.push(changedByKey[k]!);
        changedSeen[k] = true;
      }
    }
    const nextProj: RecipientProjection = {
      protocolVersion: prevProj.protocolVersion,
      matchId: prevProj.matchId,
      packId: prevProj.packId,
      packVersion: prevProj.packVersion,
      formatId: prevProj.formatId,
      revision: d.revision,
      turnNumber: d.turnNumber,
      phase: d.phase,
      viewer: clone(prevProj.viewer),
      seats: d.seatsChanged ? clone(d.seatsChanged) : clone(prevProj.seats),
      turn: clone(d.turn),
      topology: hasOwn(prevProj, "topology")
        ? clone(prevProj.topology)
        : clone(chunk.topology!),
      zones,
      combat: d.combat ? clone(d.combat) : null,
      recentEvents: clone(d.recentEvents),
      legalActions: d.legalActions ? clone(d.legalActions) : null,
      gameOver: d.gameOver ? clone(d.gameOver) : null,
    };
    if (prevProj.schema !== undefined) nextProj.schema = prevProj.schema;
    if (d.teamsChanged !== undefined) {
      nextProj.teams = clone(d.teamsChanged);
    } else if (prevProj.teams !== undefined) {
      nextProj.teams = clone(prevProj.teams);
    }
    if (d.trackPositions !== undefined) {
      nextProj.trackPositions = clone(d.trackPositions);
    }
    if (d.customFields) {
      const target = nextProj as unknown as Record<string, unknown>;
      for (const k in d.customFields) {
        if (!hasOwn(d.customFields, k) || hasOwn(STANDARD_PROJECTION_KEYS, k)) {
          continue;
        }
        const v = clone(d.customFields[k]);
        if (k === "__proto__") {
          Object.defineProperty(target, k, {
            value: v,
            enumerable: true,
            writable: true,
            configurable: true,
          });
        } else {
          target[k] = v;
        }
      }
    }
    prevProj = nextProj;
    out.push({
      stepIndex: d.stepIndex,
      totalSteps: d.totalSteps,
      action: d.action ? clone(d.action) : null,
      projection: nextProj,
    });
  }
  return out;
}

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
  const envelopeCheck = validateReplayRecordEnvelope(replay, false);
  if (!envelopeCheck.ok) return envelopeCheck;
  if (
    replay.packId !== module.packId ||
    replay.packVersion !== module.packVersion ||
    replay.formatId !== format.formatId
  )
    return fail("REPLAY_MISMATCH", "Replay pack or format mismatch");

  const startStep = params.startStep ?? 0;
  if (!isSafeNonNegativeInt(startStep)) {
    return fail(
      "INVALID_REPLAY_PARAMS",
      "startStep must be a non-negative integer",
    );
  }
  if (
    params.maxFrames !== undefined &&
    (!isSafeNonNegativeInt(params.maxFrames) || params.maxFrames < 1)
  ) {
    return fail(
      "INVALID_REPLAY_PARAMS",
      "maxFrames must be a positive integer",
    );
  }
  if (
    params.maxBuildMs !== undefined &&
    (!isFiniteNumber(params.maxBuildMs) || params.maxBuildMs < 0)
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
  const deltaEncode = params.deltaEncode === true;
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

  const membership: { userId: string; seatIndex: number }[] = new Array(
    replay.seed.seats.length,
  );
  const seatSet: Record<number, boolean> = Object.create(null);
  for (let i = 0; i < replay.seed.seats.length; i++) {
    const s = replay.seed.seats[i]!;
    membership[i] = {
      userId: `replay-seat-${s.seatIndex}`,
      seatIndex: s.seatIndex,
    };
    seatSet[s.seatIndex] = true;
  }

  const authConfig: AuthorityConfig<TState, TIntent> = {
    module,
    seed: replay.seed,
    format,
    catalog,
    membership,
    maxLedgerRecords: Math.max(MAX_LEDGER_RECORDS, replay.actions.length + 16),
    replayMode: true,
  };
  if (params.catalogAlreadyOverridden) {
    authConfig.catalogAlreadyOverridden = true;
  }
  if (params.trustedPureModule) {
    authConfig.trustedPureModule = true;
  }

  let cachedSeedDigest: string | undefined;
  let cachedOverridesDigest: string | undefined;
  function getSeedDigest(): string {
    if (cachedSeedDigest === undefined) {
      cachedSeedDigest = sha256(canonicalJson(replay.seed));
    }
    return cachedSeedDigest;
  }
  function getOverridesDigest(): string {
    if (cachedOverridesDigest === undefined) {
      cachedOverridesDigest =
        format.overrides !== undefined
          ? sha256(canonicalJson(format.overrides))
          : "";
    }
    return cachedOverridesDigest;
  }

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
    internalCheckpoint.seedDigest === getSeedDigest() &&
    internalCheckpoint.overridesDigest === getOverridesDigest() &&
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
  const deltaFrames: ReplayFrameDelta[] | undefined = deltaEncode
    ? []
    : undefined;
  let lastEmittedProj: RecipientProjection | null = null;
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
      seedDigest: getSeedDigest(),
      overridesDigest: getOverridesDigest(),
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

  function finishChunk(
    nextStartStep: number,
    truncated: boolean,
    checkpoint?: ReplayCheckpoint,
  ): Outcome<ReplayTimelineChunk> {
    if (
      !truncated &&
      !isDeepStrictEqual(owner!.getGameOver(), replay.gameOver)
    ) {
      return fail("REPLAY_DIVERGENCE", "Final outcome differs");
    }
    const chunk: ReplayTimelineChunk = {
      totalFrames,
      startStep,
      nextStartStep,
      truncated,
      frames,
    };
    if (deltaEncode && deltaFrames) chunk.deltaFrames = deltaFrames;
    if (omitFrameTopology && chunkTopology) chunk.topology = chunkTopology;
    if (checkpoint) chunk.checkpoint = checkpoint;
    return ok(chunk);
  }

  function emitYieldedFrame(
    stepIndex: number,
    action: ReplayActionRecord | null,
    projection: RecipientProjection,
  ): void {
    if (deltaEncode && frames.length > 0 && deltaFrames && lastEmittedProj) {
      deltaFrames.push(
        buildProjectionDelta(
          lastEmittedProj,
          projection,
          stepIndex,
          totalSteps,
          action,
        ),
      );
    } else {
      frames.push({
        stepIndex,
        totalSteps,
        action,
        projection,
      });
    }
    lastEmittedProj = projection;
  }

  function yieldedFrameCount(): number {
    return frames.length + (deltaFrames ? deltaFrames.length : 0);
  }

  function projectFrame(): {
    projection: RecipientProjection;
    seatTeamMap: Record<number, string | undefined>;
  } {
    const canOmitTopology = omitFrameTopology && chunkTopology !== undefined;
    let projection = owner!.project(viewer, {
      skipLegalActions: !includeLegalActions,
      omitTopology: canOmitTopology,
      skipClone: skipProjClone,
      redactForViewer,
    });
    const seatTeamMap = buildSeatTeamMap(projection);
    if (omitFrameTopology && chunkTopology === undefined) {
      chunkTopology = projection.topology;
      const omitted: Record<string, unknown> = {};
      const raw = projection as unknown as Record<string, unknown>;
      for (const k in raw) {
        if (k === "topology" || !hasOwn(raw, k)) continue;
        if (k === "__proto__") {
          Object.defineProperty(omitted, k, {
            value: raw[k],
            enumerable: true,
            writable: true,
            configurable: true,
          });
        } else {
          omitted[k] = raw[k];
        }
      }
      projection = omitted as unknown as RecipientProjection;
    }
    return { projection, seatTeamMap };
  }

  if (startStep === 0) {
    emitYieldedFrame(0, null, projectFrame().projection);
    if (totalSteps === 0) return finishChunk(1, false);
    if (
      yieldedFrameCount() >= maxFrames ||
      Date.now() - startedAt >= maxBuildMs
    ) {
      return finishChunk(1, true, makeCheckpoint(0));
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
      const stepParams: {
        seatIndex: number;
        concede?: boolean;
        intent?: Record<string, unknown>;
        timestampMs?: number;
      } = {
        seatIndex: act.seatIndex,
        timestampMs: act.timestampMs,
      };
      if (act.concede !== undefined) stepParams.concede = act.concede;
      if (act.intent !== undefined) stepParams.intent = act.intent;
      const dispatched = owner.dispatchReplayStep(stepParams);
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
      emitYieldedFrame(
        stepIndex,
        params.redactForViewer === false
          ? clone(act)
          : redact(act, seatTeamMap, viewer),
        projection,
      );
      const nextStartStep = stepIndex + 1;
      if (nextStartStep === totalFrames) {
        return finishChunk(nextStartStep, false);
      }
      if (
        yieldedFrameCount() >= maxFrames ||
        Date.now() - startedAt >= maxBuildMs
      ) {
        return finishChunk(nextStartStep, true, makeCheckpoint(i + 1));
      }
    }
  }

  return finishChunk(totalFrames, false);
}

function buildSeatTeamMap(
  projection: RecipientProjection,
): Record<number, string | undefined> {
  const map: Record<number, string | undefined> = Object.create(null);
  for (let i = 0; i < projection.seats.length; i++) {
    const seat = projection.seats[i]!;
    map[seat.seatIndex] = seat.teamId;
  }
  const teams = projection.teams;
  if (teams) {
    for (let i = 0; i < teams.length; i++) {
      const team = teams[i]!;
      for (let j = 0; j < team.seats.length; j++) {
        map[team.seats[j]!] = team.teamId;
      }
    }
  }
  return map;
}

/**
 * Redacts a persisted ReplayRecord for a specific viewer without instantiating
 * an AuthorityOwner or requiring deterministic seed/override simulation.
 */
export function redactReplayRecord(
  replay: ReplayRecord,
  viewer: SeatViewer = { kind: "spectator" },
  teams?: readonly TeamConfig[],
): ReplayRecord {
  const envelopeCheck = validateReplayRecordEnvelope(replay, true);
  if (!envelopeCheck.ok) {
    throw new TypeError(envelopeCheck.errors[0]!.message);
  }
  const rawSeats = replay.seed.seats;
  const seatTeamMap: Record<number, string | undefined> = Object.create(null);
  for (let i = 0; i < rawSeats.length; i++) {
    const s = rawSeats[i]!;
    seatTeamMap[s.seatIndex] = s.teamId;
  }
  if (teams) {
    for (let i = 0; i < teams.length; i++) {
      const team = teams[i]!;
      for (let j = 0; j < team.seats.length; j++) {
        seatTeamMap[team.seats[j]!] = team.teamId;
      }
    }
  }
  const viewerTeam =
    viewer.kind === "seat" ? (seatTeamMap[viewer.seatIndex] ?? null) : null;
  const seats: SeatSeed[] = new Array(rawSeats.length);
  for (let i = 0; i < rawSeats.length; i++) {
    const s = rawSeats[i]!;
    const seatTeam = s.teamId ?? seatTeamMap[s.seatIndex];
    const canSeeSeat =
      viewer.kind === "seat" &&
      (viewer.seatIndex === s.seatIndex ||
        (viewerTeam !== null && viewerTeam === seatTeam));
    const redactedSeat: SeatSeed = {
      seatIndex: s.seatIndex,
      playerId: s.playerId,
      deck: canSeeSeat ? clone(s.deck) : { sections: {} },
    };
    if (s.displayName !== undefined) redactedSeat.displayName = s.displayName;
    if (s.teamId !== undefined) redactedSeat.teamId = s.teamId;
    seats[i] = redactedSeat;
  }
  const actions: ReplayActionRecord[] = new Array(replay.actions.length);
  for (let i = 0; i < replay.actions.length; i++) {
    actions[i] = redact(replay.actions[i]!, seatTeamMap, viewer, viewerTeam);
  }
  return {
    schema: replay.schema ?? "tcg-replay-1",
    replayId: replay.replayId,
    packId: replay.packId,
    packVersion: replay.packVersion,
    formatId: replay.formatId,
    recordedAtMs: replay.recordedAtMs,
    seed: {
      matchId: replay.seed.matchId,
      packId: replay.seed.packId,
      packVersion: replay.seed.packVersion,
      formatId: replay.seed.formatId,
      randomSeed: "[REDACTED]",
      seats,
    },
    actions,
    gameOver: replay.gameOver ? clone(replay.gameOver) : null,
  };
}

function redact(
  record: ReplayActionRecord,
  seatTeamMap: Record<number, string | undefined>,
  viewer: SeatViewer,
  resolvedTeam?: string | null,
): ReplayActionRecord {
  const viewerTeam =
    resolvedTeam !== undefined
      ? (resolvedTeam ?? undefined)
      : viewer.kind === "seat"
        ? seatTeamMap[viewer.seatIndex]
        : undefined;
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
  const out: ReplayActionRecord = {
    revision: record.revision,
    seatIndex: record.seatIndex,
    events,
    timestampMs: record.timestampMs,
  };
  if (record.terminate !== undefined) out.terminate = clone(record.terminate);
  if (record.concede !== undefined) out.concede = record.concede;
  if (intent !== undefined) out.intent = intent;
  return out;
}
