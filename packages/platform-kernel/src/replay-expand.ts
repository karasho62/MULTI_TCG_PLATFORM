import { clone } from "./facilities.js";
import { hasOwn, isPlainObject } from "./json.js";
import {
  STANDARD_PROJECTION_KEYS,
  type BoardTopologySpec,
  type CombatSnapshotView,
  type LegalActionSet,
  type MatchEvent,
  type RecipientProjection,
  type ReplayActionRecord,
  type ZoneOwnerScope,
  type ZoneStateView,
} from "./topology.js";
import type {
  GameOverSummary,
  SeatStatus,
  TeamConfig,
  TurnOwnership,
} from "./types.js";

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

const VALID_ZONE_OWNER_SCOPES: Record<string, true> = {
  seat: true,
  team: true,
  shared: true,
};

const UNSAFE_OBJECT_KEYS = ["__proto__", "constructor", "prototype"];

/** Builds a collision-free compound key identifying a zone across owner scopes. */
export function zoneCompoundKey(z: {
  zoneId: string;
  ownerScope: ZoneOwnerScope;
  ownerSeat?: number;
  teamId?: string;
}): string {
  return `${z.zoneId}\0${z.ownerScope}\0${z.ownerSeat ?? ""}\0${z.teamId ?? ""}`;
}

function isValidZoneKeyLike(z: unknown): z is ReplayZoneKey {
  return (
    isPlainObject(z) &&
    typeof z.zoneId === "string" &&
    typeof z.ownerScope === "string" &&
    hasOwn(VALID_ZONE_OWNER_SCOPES, z.ownerScope)
  );
}

/**
 * Reconstructs full `ReplayFrame[]` from an anchor `ReplayTimelineChunk` and any `deltaFrames`.
 * Designed with zero Node.js dependencies so browser clients can import `@tcg/platform-kernel/replay`.
 */
export function expandReplayTimelineChunk(
  chunk: ReplayTimelineChunk,
): ReplayFrame[] {
  if (!isPlainObject(chunk)) {
    throw new TypeError("Invalid ReplayTimelineChunk: expected plain object");
  }
  if (!Array.isArray(chunk.frames)) {
    throw new TypeError("Invalid ReplayTimelineChunk: frames must be an array");
  }
  if (chunk.deltaFrames !== undefined && !Array.isArray(chunk.deltaFrames)) {
    throw new TypeError(
      "Invalid ReplayTimelineChunk: deltaFrames must be an array",
    );
  }
  if (chunk.frames.length === 0) {
    if (chunk.deltaFrames && chunk.deltaFrames.length > 0) {
      throw new TypeError(
        "Invalid ReplayTimelineChunk: deltaFrames requires anchor frame[0]",
      );
    }
    return [];
  }

  const out: ReplayFrame[] = [];
  for (let i = 0; i < chunk.frames.length; i++) {
    const f = chunk.frames[i];
    if (
      !isPlainObject(f) ||
      !isPlainObject(f.projection) ||
      !Array.isArray(f.projection.zones)
    ) {
      throw new TypeError(
        `Invalid ReplayTimelineChunk: anchor frame[${i}] must contain a projection object with zones`,
      );
    }
    let proj: RecipientProjection = clone(f.projection);
    if (!hasOwn(proj, "topology")) {
      if (chunk.topology === undefined) {
        throw new TypeError(
          "Invalid ReplayTimelineChunk: missing topology for anchor frame",
        );
      }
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
    const d = chunk.deltaFrames[i];
    if (!isPlainObject(d) || !Array.isArray(d.changedZones)) {
      throw new TypeError(
        `Invalid ReplayTimelineChunk: deltaFrames[${i}] must be an object with changedZones array`,
      );
    }
    const removed: Record<string, true> = Object.create(null);
    if (d.removedZones !== undefined) {
      if (!Array.isArray(d.removedZones)) {
        throw new TypeError(
          `Invalid ReplayTimelineChunk: deltaFrames[${i}].removedZones must be an array`,
        );
      }
      for (let r = 0; r < d.removedZones.length; r++) {
        const rz = d.removedZones[r];
        if (!isValidZoneKeyLike(rz)) {
          throw new TypeError(
            `Invalid ReplayTimelineChunk: malformed removedZones[${r}] in deltaFrames[${i}]`,
          );
        }
        removed[zoneCompoundKey(rz)] = true;
      }
    }
    const changedByKey: Record<string, ZoneStateView> = Object.create(null);
    const changedSeen: Record<string, true> = Object.create(null);
    for (let c = 0; c < d.changedZones.length; c++) {
      const z = d.changedZones[c];
      if (!isValidZoneKeyLike(z)) {
        throw new TypeError(
          `Invalid ReplayTimelineChunk: malformed changedZones[${c}] in deltaFrames[${i}]`,
        );
      }
      changedByKey[zoneCompoundKey(z)] = clone(z) as unknown as ZoneStateView;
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
    if (d.customFields !== undefined) {
      if (!isPlainObject(d.customFields)) {
        throw new TypeError(
          `Invalid ReplayTimelineChunk: deltaFrames[${i}].customFields must be a plain object`,
        );
      }
      const target = nextProj as unknown as Record<string, unknown>;
      for (const k in d.customFields) {
        if (
          !hasOwn(d.customFields, k) ||
          hasOwn(STANDARD_PROJECTION_KEYS, k) ||
          UNSAFE_OBJECT_KEYS.indexOf(k) >= 0
        ) {
          continue;
        }
        target[k] = clone(d.customFields[k]);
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
