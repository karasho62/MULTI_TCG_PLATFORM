import type {
  EntityRef,
  GameOverSummary,
  LocalizedText,
  SeatStatus,
  TeamConfig,
  TurnOwnership,
} from "./types.js";

export type ZoneOwnerScope = "seat" | "team" | "shared";
export type ZoneVisibility = "public" | "team" | "owner_only" | "hidden";
export type ZoneKind = "pile" | "fan" | "row" | "grid" | "slot" | "stack";

export type ZoneAnchor =
  | "hand"
  | "front_row"
  | "back_row"
  | "resource_row"
  | "deck"
  | "resource_deck"
  | "trash"
  | "removal"
  | "shields"
  | "base"
  | "leader"
  | "equipment"
  | "arsenal"
  | "shared_center"
  | "combat_chain";

export type ZoneSpec = {
  zoneId: string;
  label: LocalizedText;
  owner: ZoneOwnerScope;
  visibility: ZoneVisibility;
  kind: ZoneKind;
  anchor: ZoneAnchor;
  maxSlots?: number;
  rowIndex?: number;
  ordered?: boolean;
};

/** Optional reserved surface contracts for hex-grid wargames & tracked/dice games. */
export type HexTerrainCell = {
  q: number;
  r: number;
  terrain: string;
  elevation?: number;
  blocksMovement?: boolean;
  blocksLos?: boolean;
  objectiveId?: string;
};

export type HexMapSurfaceSpec = {
  mapId: string;
  radius?: number;
  width?: number;
  height?: number;
  cells: HexTerrainCell[];
};

export type TrackSurfaceSpec = {
  trackId: string;
  label: LocalizedText;
  min: number;
  max: number;
  looping: boolean;
};

export type DicePoolSpec = {
  poolId: string;
  label: LocalizedText;
  allowedSides: number[];
};

export type BoardLayoutMode =
  "1v1" | "team_2v2" | "ffa_ring" | "hex_wargame" | "custom";

export type BoardTopologySpec = {
  schema?: string;
  layoutMode: BoardLayoutMode;
  cardZones: ZoneSpec[];
  hexMap?: HexMapSurfaceSpec;
  tracks?: TrackSurfaceSpec[];
  dicePool?: DicePoolSpec;
};

export type BadgeView = {
  id: string;
  label: LocalizedText | string;
  tone: "neutral" | "accent" | "warning" | "danger" | "link" | "shield";
};

export type EntityView = {
  ref: EntityRef;
  entityKind: "card" | "token" | "dice" | "miniature" | "marker";
  cardId?: string;
  ownerSeat: number;
  controllerSeat: number;
  teamId?: string;
  zoneId: string;
  slotIndex?: number;
  hexCoord?: { q: number; r: number };
  orientation?: "active" | "rested" | "face_down";
  stats: Record<string, number | string>;
  baseStats?: Record<string, number | string>;
  counters: Record<string, number>;
  badges: BadgeView[];
  attachments: EntityView[];
  diceFace?: { sides: number; value: number };
  hidden?: boolean;
};

export type ZoneStateView = {
  zoneId: string;
  ownerScope: ZoneOwnerScope;
  ownerSeat?: number;
  teamId?: string;
  visibility: ZoneVisibility;
  count: number;
  entities: EntityView[];
};

export type CombatSnapshotView = {
  combatId: string;
  stage: string;
  attackerRef: EntityRef;
  defender:
    | { kind: "entity"; ref: EntityRef }
    | { kind: "seat"; seatIndex: number }
    | { kind: "team"; teamId: string };
  blockedByRef?: EntityRef;
};

export type MatchEvent = {
  seq: number;
  kind: string;
  actorSeat?: number;
  payload: Record<string, unknown>;
  /** Viewer visibility: omitted/public = everyone, seat = that seat only, team = that team. */
  visibility?:
    | { kind: "public" }
    | { kind: "seat"; seatIndex: number }
    | { kind: "team"; teamId: string };
};

export type LegalAction =
  | {
      kind: "play_or_act";
      actionId: string;
      intentKind: string;
      label: LocalizedText;
      sourceRef?: EntityRef;
      targetZoneId?: string;
      validTargetRefs?: EntityRef[];
      validTargetSeats?: number[];
      validTargetTeams?: string[];
      requiresCost?: {
        amount: number;
        poolRefs: EntityRef[];
        suggestedRefs: EntityRef[];
        allowManualOverride: boolean;
      };
      payload?: Record<string, unknown>;
    }
  | {
      kind: "pass_or_advance";
      actionId: string;
      intentKind: string;
      label: LocalizedText;
      phaseTransitionHint?: string;
      payload?: Record<string, unknown>;
    };

export type PromptOption = {
  id: string;
  label: LocalizedText;
  description?: LocalizedText;
  previewRef?: EntityRef;
  payload?: Record<string, unknown>;
};

export type PromptCandidateMeta = {
  cardId?: string;
  zoneId?: string;
  ownerSeat?: number;
  orientation?: "active" | "rested" | "face_down";
  stats?: Record<string, number | string>;
  label?: LocalizedText | string;
};

export type PromptSpec =
  | {
      kind: "select_entities";
      promptId: string;
      seatIndex: number;
      label: LocalizedText;
      min: number;
      max: number;
      ordered: boolean;
      candidateRefs: EntityRef[];
      candidateMeta?: Record<string, PromptCandidateMeta>;
      cancelable: boolean;
    }
  | {
      kind: "choose_option";
      promptId: string;
      seatIndex: number;
      label: LocalizedText;
      options: PromptOption[];
      cancelable: boolean;
    }
  | {
      kind: "pay_cost";
      promptId: string;
      seatIndex: number;
      label: LocalizedText;
      amount: number;
      poolRefs: EntityRef[];
      suggestedRefs: EntityRef[];
      allowManualOverride: boolean;
      candidateMeta?: Record<string, PromptCandidateMeta>;
      cancelable: boolean;
    };

export type LegalActionSet = {
  seatIndex: number;
  revision: number;
  actions: LegalAction[];
  prompt: PromptSpec | null;
  canConcede: boolean;
};

export const PROJECTION_SCHEMA = "tcg-projection-1" as const;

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

export type ReplayActionRecord = {
  revision: number;
  seatIndex: number;
  terminate?: GameOverSummary;
  concede?: boolean;
  intent?: Record<string, unknown>;
  events: MatchEvent[];
  timestampMs: number;
};

export type RecipientProjection = {
  protocolVersion: string;
  schema?: typeof PROJECTION_SCHEMA;
  topologyOmitted?: boolean;
  matchId: string;
  packId: string;
  packVersion: string;
  formatId: string;
  revision: number;
  turnNumber: number;
  phase: string;
  viewer: { kind: "seat"; seatIndex: number } | { kind: "spectator" };
  seats: SeatStatus[];
  teams?: TeamConfig[];
  turn: TurnOwnership;
  topology: BoardTopologySpec;
  zones: ZoneStateView[];
  combat: CombatSnapshotView | null;
  trackPositions?: Record<string, Record<string, number>>;
  recentEvents: MatchEvent[];
  legalActions: LegalActionSet | null;
  gameOver: GameOverSummary | null;
};
