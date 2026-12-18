import type {
  CardCatalog,
  DeckSubmission,
  FormatPolicy,
  GameOverSummary,
  LocaleCode,
  LocalizedText,
  MatchSeed,
  Outcome,
  PresetDeckSpec,
  SeatViewer,
} from "./types.js";
import type {
  BoardTopologySpec,
  LegalActionSet,
  MatchEvent,
  RecipientProjection,
} from "./topology.js";

export const PLATFORM_PROTOCOL_VERSION = "tcg-platform-v1";
export const PACK_MANIFEST_SCHEMA = "tcg-pack-manifest-1";

export type EngineCompatSpec = {
  protocolVersion?: string;
  minSdkVersion?: string;
  maxSdkVersion?: string;
};

export type PackManifest = {
  schema: "tcg-pack-manifest-1";
  packId: string;
  packVersion: string;
  engineCompat?: EngineCompatSpec;
  name: LocalizedText;
  description?: LocalizedText;
  locales: LocaleCode[];
  defaultLocale: LocaleCode;
  formats: FormatPolicy[];
  presets: PresetDeckSpec[];
  cardFiles: string[];
  boardFile: string;
  rulesEntry: string;
  assetNamespace?: string;
};

export type ClockFacts = {
  terminal: boolean;
  turnNumber: number;
  turnOwnerSeats: number[];
  decisionId?: string;
  decisionSeats: number[];
  turnClockRunning: boolean;
  decisionClockRunning: boolean;
  eliminatedSeats?: number[];
};

export type DispatchContext = {
  format: FormatPolicy;
  catalog: CardCatalog;
  nowMs?: number;
  skipLegalActions?: boolean;
};

export type DispatchTransition<TState> = {
  state: TState;
  events: MatchEvent[];
  gameOver: GameOverSummary | null;
};

export interface GameModule<TState = unknown, TIntent = unknown> {
  readonly packId: string;
  readonly packVersion: string;
  readonly boardTopology: BoardTopologySpec;
  validateDeck(
    deck: DeckSubmission,
    format: FormatPolicy,
    catalog: CardCatalog,
  ): Outcome<true>;
  createInitialState(
    seed: MatchSeed,
    format: FormatPolicy,
    catalog: CardCatalog,
  ): Outcome<TState>;
  dispatch(
    state: TState,
    seatIndex: number,
    intent: TIntent,
    ctx: DispatchContext,
  ): Outcome<DispatchTransition<TState>>;
  projectForSeat(
    state: TState,
    viewer: SeatViewer,
    ctx: DispatchContext,
  ): RecipientProjection;
  queryLegalActions(
    state: TState,
    seatIndex: number,
    ctx: DispatchContext,
  ): LegalActionSet;
  extractClockFacts(state: TState): ClockFacts;
  concede?(
    state: TState,
    seatIndex: number,
    ctx: DispatchContext,
  ): Outcome<DispatchTransition<TState>>;
}
