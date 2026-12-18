import type {
  BoardTopologySpec,
  CardMetadata,
  DiagnosticError,
  FormatPolicy,
  PackManifest,
} from "@tcg/platform-kernel";
import type { CompatCheckResult } from "@tcg/sdk";

// --- Shared Pack Studio Plugin Contract ---

export type PackStudioPluginConfig = {
  schema: "tcg-pack-studio-1";
  packId: string;
  inboxDir?: string; // default "inbox"
  authoringDir?: string; // default "authoring"
  assetNamespace?: string;
  godotAssetSubdir?: string;
  commands?: {
    build?: string; // default "npm run build"
    test?: string; // default "npm test"
    typecheck?: string; // default "npm run typecheck"
    audit?: string; // e.g. "npm run audit"
  };
  hooks?: {
    fetch?: {
      command: string; // e.g. "node tools/fetch-cards.mjs"
      supportedSets?: string[];
      supportsWithArt?: boolean;
      supportsCheckUpdates?: boolean;
    };
    artExtract?: {
      command: string;
    };
    compile?: {
      command: string; // e.g. "npx tsx scripts/compile-cards.ts"
    };
  };
};

export type ReviewStatus =
  "unparsed" | "draft" | "needs_review" | "verified" | "blocked";

export type AuthoringProposal = {
  status?: ReviewStatus;
  engineMode?: AuthoringCardDraft["engineMode"];
  unparsedClauses?: string[];
  sourceDigest?: string;
  source: "compiler" | "llm" | "agent";
  createdAt: string;
  declarativeSpec?: Record<string, unknown> | null;
  scriptSnippet?: string;
  notes?: string;
};

export type AuthoringCardDraft = {
  cardId: string;
  setId: string;
  sourceDigest: string;
  status: ReviewStatus;
  engineMode: "declarative" | "script" | "hybrid";
  declarativeSpec?: Record<string, unknown> | null;
  scriptSnippet?: string;
  unparsedClauses?: string[];
  reviewNotes?: string;
  manualOverrides: {
    lockedFields: string[]; // e.g. ["declarativeSpec", "scriptSnippet", "status"]
    updatedAt?: string;
    updatedBy?: "human" | "agent" | "llm" | "compiler";
  };
  pendingProposals?: AuthoringProposal[];
  lastGeneratedBy?: "compiler" | "llm" | "agent" | "manual";
  lastGeneratedAt?: string;
};

export type AuthoringStore = {
  revision?: number;
  schema: "tcg-authoring-drafts-1";
  packId: string;
  updatedAt: string;
  drafts: Record<string, AuthoringCardDraft>;
};

// --- Studio Settings & Registry ---

export type LlmProviderKind = "openai-compatible" | "gemini" | "anthropic";

export type LlmProviderConfig = {
  provider: LlmProviderKind;
  baseUrl: string;
  model: string;
  apiKeyEnv?: string;
  apiKey?: string;
};

export type PublicLlmProviderConfig = {
  provider: LlmProviderKind;
  baseUrl: string;
  model: string;
  apiKeyEnv?: string;
  hasLocalApiKey: boolean;
  hasEffectiveApiKey: boolean;
};

export type NakamaConnectionConfig = {
  httpUrl: string;
  consoleUrl: string;
  serverKey: string;
};

export type StudioLocalSettings = {
  mountedPackPaths: string[];
  godotAssetDir: string;
  nakama: NakamaConnectionConfig;
  llm: LlmProviderConfig;
};

export type PublicNakamaConnectionConfig = Omit<
  NakamaConnectionConfig,
  "serverKey"
> & {
  hasServerKey: boolean;
  fromEnv?: {
    httpUrl: boolean;
    consoleUrl: boolean;
    serverKey: boolean;
  };
};
export type TrustedPackEntry = { configDigest: string; trustedAt: string };
export type PackTrustInfo = {
  trusted: boolean;
  configDigest: string;
  trustedAt?: string;
  reason?: string;
};
export type StudioConfigDiagnostic = {
  config: PackStudioPluginConfig | null;
  error?: string;
};
export type PublicStudioSettings = {
  mountedPackPaths: string[];
  godotAssetDir: string;
  nakama: PublicNakamaConnectionConfig;
  llm: PublicLlmProviderConfig;
};

export type PackSourceKind = "builtin" | "external" | "mounted";

export type DiscoveredPack = {
  studioConfigError?: string;
  configDigest?: string;
  packId: string;
  packDir: string;
  source: PackSourceKind;
  manifestPath: string;
  studioConfig: PackStudioPluginConfig | null;
};

export type DistFreshness = "fresh" | "stale" | "missing";

export type PackSummary = {
  trust: PackTrustInfo;
  studioConfigError?: string;
  loadError?: string;
  packId: string;
  packVersion: string;
  name: PackManifest["name"];
  description?: PackManifest["description"];
  source: PackSourceKind;
  packDir: string;
  cardCount: number;
  formatCount: number;
  presetCount: number;
  locales: PackManifest["locales"];
  assetNamespace: string;
  compat: CompatCheckResult;
  distFreshness: DistFreshness;
  hasDist: boolean;
  writable?: boolean;
  studioConfig: PackStudioPluginConfig | null;
};

export type PresetValidationResult = {
  presetId: string;
  formatId: string;
  legal: boolean;
  errors: DiagnosticError[];
};

export type CardRecordWithSource = {
  card: CardMetadata;
  cardFile: string;
  sourceDigest: string;
};

export type PackDetail = {
  summary: PackSummary;
  manifest: PackManifest;
  board: BoardTopologySpec;
  presetValidations: PresetValidationResult[];
  sets: string[];
  cardTypes: string[];
  colors: string[];
};

// --- Inbox, Authoring, Audit & Agent Collaboration ---

export type InboxFileEntry = {
  name: string;
  relativePath: string;
  sizeBytes: number;
  modifiedAt: string;
  ext: string;
  detectedCardCount?: number;
  detectedSets?: string[];
};

export type InboxScanResult = {
  packId: string;
  inboxDir: string;
  files: InboxFileEntry[];
};

export type DraftCardView = {
  card: CardMetadata;
  cardFile: string;
  currentDigest: string;
  staleDigest: boolean;
  draft: AuthoringCardDraft | null;
};

export type CompileOutcomeItem = {
  cardId: string;
  action: "updated" | "proposed" | "unchanged";
  reason?: string;
};

export type CompileResult = {
  packId: string;
  mode: "hook" | "fallback";
  command?: string;
  exitCode: number;
  stdout: string;
  stderr: string;
  results: CompileOutcomeItem[];
  updatedCount: number;
  proposedCount: number;
};

export type LlmCardGenerationOutcome = {
  cardId: string;
  action: "updated" | "proposed" | "preview" | "error";
  proposal?: AuthoringProposal;
  engineMode?: "declarative" | "script" | "hybrid";
  unparsedClauses?: string[];
  errorCode?: StudioErrorCode;
  error?: string;
};

export type LlmRetryStats = {
  attempts: number;
  retriedRequests: number;
  totalRetryDelayMs: number;
};

export type LlmTokenUsage = {
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  cachedInputTokens?: number;
  cacheWriteTokens?: number;
};

export type LlmGenerateResult = {
  packId: string;
  provider: LlmProviderKind;
  model: string;
  dryRun: boolean;
  outcomes: LlmCardGenerationOutcome[];
  retryStats?: LlmRetryStats;
  tokenUsage?: LlmTokenUsage;
  resolvedModels?: string[];
  summary?: {
    requested: number;
    succeeded: number;
    failed: number;
    stoppedByCircuit: boolean;
  };
};

export type AgentBatchCardItem = {
  cardId: string;
  setId: string;
  sourceDigest: string;
  card: CardMetadata;
  existingDraft: AuthoringCardDraft | null;
  lockedFields: string[];
};

export type AgentBatchBundle = {
  schema: "tcg-agent-batch-1";
  batchId: string;
  packId: string;
  packVersion: string;
  createdAt: string;
  instructions: string;
  items: AgentBatchCardItem[];
};

export type AgentBatchExportResult = {
  batchId: string;
  jsonPath: string;
  markdownPath: string;
  cardCount: number;
  bundle: AgentBatchBundle;
};

export type AgentBatchSummary = {
  batchId: string;
  jsonPath: string;
  markdownPath?: string;
  createdAt: string;
  cardCount: number;
};

export type AgentBatchImportEntry = {
  sourceDigest?: string;
  cardId: string;
  engineMode?: "declarative" | "script" | "hybrid";
  status?: ReviewStatus;
  declarativeSpec?: Record<string, unknown> | null;
  scriptSnippet?: string;
  unparsedClauses?: string[];
  notes?: string;
};

export type AgentBatchImportResult = {
  packId: string;
  applied: string[];
  proposed: string[];
  skipped: Array<{ cardId: string; reason: string }>;
};

export type CardTestResult = {
  packId: string;
  cardId: string;
  command: string;
  exitCode: number;
  passed: boolean;
  durationMs: number;
  stdout: string;
  stderr: string;
};

export type EmitPackCodeResult = {
  packId: string;
  outputPath: string;
  cardCount: number;
  emittedCardIds: string[];
  skippedCardIds: string[];
  preview: string;
};

export type PackAuditReport = {
  hasCustomAuditCommand: boolean;
  customAudit?: {
    command: string;
    ok: boolean;
    exitCode: number;
    timedOut: boolean;
    stderr: string;
    parsed?: unknown;
  };
  packId: string;
  packVersion: string;
  source: "custom_command" | "builtin";
  generatedAt: string;
  totalCards: number;
  cardsBySet: Record<string, number>;
  cardsByType: Record<string, number>;
  draftCounts: Record<ReviewStatus, number>;
  staleDigestCards: string[];
  pendingProposalCards: string[];
  missingLocalization: {
    ja: number;
    zh: number;
  };
  illegalPresets: PresetValidationResult[];
  rawOutput?: unknown;
};

// --- Upgrade Doctor & Job Runner ---

export type CheckSeverity = "ok" | "warn" | "error";

export type DoctorCheckItem = {
  id: string;
  label: string;
  status: CheckSeverity;
  value: string;
  details?: string;
};

export type StagingFreshness = "fresh" | "stale" | "unstaged";

export type DoctorPackCheck = {
  trust: PackTrustInfo;
  studioConfigError?: string;
  packId: string;
  packVersion: string;
  source: PackSourceKind;
  packDir: string;
  compat: CompatCheckResult;
  hasDist: boolean;
  distFreshness: DistFreshness;
  stagingStatus: StagingFreshness;
  stagedVersion?: string;
  stagingDetails?: string;
  distContentSha256?: string;
  stagedContentSha256?: string;
  orphan?: boolean;
  writable?: boolean;
};

export type StudioRuntimeMode = "workspace" | "container";

export type StudioCacheCounts = {
  cardFiles: number;
  catalogIndexes: number;
  authoringStores: number;
  cardFileBytes?: number;
  distCaches?: {
    distFreshness: number;
    distContentSha256: number;
    distStageSha256: number;
  };
};

export type StudioLlmStats = {
  llmRequests: number;
  llmRetries: number;
  llmRateLimited: number;
  llmCircuitOpen: number;
  llmTimeouts?: number;
  llmInvalidJson?: number;
  llmUpstreamErrors?: number;
};

export type StudioRuntimeInfo = {
  mode: StudioRuntimeMode;
  hasNpm: boolean;
  hasPackageJson: boolean;
  nonLoopbackBind: boolean;
  hasAllowedHosts: boolean;
  hasAllowedOrigins: boolean;
  writableSettings: boolean;
  writablePacksCount: number;
  readOnlyPacksCount: number;
  uptimeSec?: number;
  rssBytes?: number;
  activeSseStreams?: number;
  activeJobs?: number;
  historyJobs?: number;
  oldestRunningJobAgeMs?: number;
  packMutex?: {
    activeLocks: number;
    waitingCount: number;
  };
  truncatedJobs?: number;
  reapedOrphanJobs?: number;
  cacheCounts?: StudioCacheCounts;
  llmStats?: StudioLlmStats;
};

export type DoctorReport = {
  generatedAt: string;
  platformRoot: string;
  protocolVersion: string;
  sdkApiVersion: string;
  runtime?: StudioRuntimeInfo;
  checks: DoctorCheckItem[];
  stagedPacks: Array<{
    packId: string;
    packVersion: string;
    manifestPath: string;
    rulesPath: string;
    contentSha256?: string;
    distContentSha256?: string;
    stagedContentSha256?: string;
    orphan?: boolean;
  }>;
  packs: DoctorPackCheck[];
};

export type JobStatus = "running" | "succeeded" | "failed";
export type TerminalJobStatus = Exclude<JobStatus, "running">;

export type JobSseSnapshotData = {
  jobId: string;
  status: JobStatus;
  exitCode: number | null;
  output: string;
  offset: number;
  resumed: boolean;
};

export type JobSseChunkData = {
  chunk: string;
  offset: number;
};

export type JobSseDoneData = {
  status: TerminalJobStatus;
  exitCode: number;
  reason?: string;
};

export type JobSseShutdownData = {
  reason: string;
};

export type StudioJobSseEvent =
  | { id?: number; event: "snapshot"; data: JobSseSnapshotData }
  | { id?: number; event: "chunk"; data: JobSseChunkData }
  | { id?: number; event: "done"; data: JobSseDoneData }
  | { id?: number; event: "shutdown"; data: JobSseShutdownData };

export type JobRecord = {
  jobId: string;
  task: string;
  label: string;
  command: string;
  cwd: string;
  status: JobStatus;
  exitCode: number | null;
  startedAt: string;
  finishedAt?: string;
  output: string;
  outputOffset?: number;
  tailStartOffset?: number;
};

// --- Nakama Live Ops ---

export type NakamaPackSummary = {
  packId: string;
  packVersion: string;
  name?: { en: string; ja?: string; zh?: string };
  formats?: Array<{
    formatId: string;
    name?: { en: string; ja?: string; zh?: string };
    seatCount?: number;
    roomKind?: string;
    turnSchedule?: string;
  }>;
  presets?: Array<{
    id: string;
    name?: { en: string; ja?: string; zh?: string };
    formatIds?: string[];
  }>;
};

export type NakamaHealthCaches = {
  packCacheCount: number;
  packCacheMax: number;
  packCacheEvictions: number;
  checkpointCacheCount: number;
  checkpointCacheMax: number;
  checkpointCacheHits?: number;
  checkpointCacheMisses?: number;
  checkpointCacheEvictions?: number;
};

export type NakamaPackLoadMetrics = {
  loaded: boolean;
  loadCount: number;
  contentSha256?: string;
};

export type NakamaLoopLatencyHistogram = {
  boundsSec: readonly number[];
  cumulativeCounts: readonly number[];
  count: number;
  sumSec: number;
};

export type NakamaHealthMetrics = {
  activeMatches: number;
  syncRateLimited: number;
  matchesInitialized: number;
  matchesCompleted: number;
  matchLoopMaxMs: number;
  matchLoopCount?: number;
  matchLoopTotalMs?: number;
  matchLoopDurationBuckets?: NakamaLoopLatencyHistogram;
  waitingTimeoutForfeits: number;
  replaySaveFailures: number;
  seriesReportFailures: number;
  casRetries: number;
  staleLaunchRecoveries: number;
  seriesRestartRecoveries: number;
  emptyAbandonedCloses?: number;
  watchdogTerminations?: number;
  opsRoomsPruned?: number;
  opsSeriesPruned?: number;
  opsReplaysPrunedOrphans?: number;
  opsReplaysPrunedExpired?: number;
  opsReplayPruneCasSkips?: number;
  seriesReportExhausted?: number;
  packCacheHits: number;
  packCacheMisses: number;
  packHotReloads?: number;
  packReloadFailures?: number;
  packs: Record<string, NakamaPackLoadMetrics>;
};

export type NakamaReplayOutcome = "win" | "loss" | "draw";

export type NakamaReplayListFilters = {
  packId?: string;
  formatId?: string;
  outcome?: NakamaReplayOutcome;
  sinceMs?: number;
  untilMs?: number;
};

export type NakamaBatchDeleteResult = {
  deletedIds: string[];
  missingIds: string[];
};

export type NakamaReplayFramesOptions = {
  viewerKind?: "spectator" | "seat";
  viewerSeat?: number;
  startStep?: number;
  maxFrames?: number;
  includeLegalActions?: boolean;
  compactTopology?: boolean;
  deltaEncode?: boolean;
  maxResponseBytes?: number;
};

export type NakamaPruneRoomsOptions = {
  finishedTtlMs?: number;
  abandonedTtlMs?: number;
  maxDeletes?: number;
  roomCursor?: string;
  seriesCursor?: string;
};

export type NakamaPruneRoomsResult = {
  deletedRooms: number;
  deletedSeries: number;
  scanned: number;
  roomCursor?: string;
  seriesCursor?: string;
};

export type NakamaPruneReplaysOptions = {
  maxAgeMs?: number;
  maxDeletes?: number;
  maxScanPages?: number;
  cursor?: string;
};

export type NakamaPruneReplaysResult = {
  deletedReplays: number;
  orphanDeletes?: number;
  expiredDeletes?: number;
  scanned: number;
  cursor?: string;
};

export type NakamaStatusReport = {
  online: boolean;
  httpUrl: string;
  consoleUrl: string;
  checkedAt: string;
  service?: string;
  protocolVersion?: string;
  packCount: number;
  packRefs: string[];
  packs: NakamaPackSummary[];
  caches?: NakamaHealthCaches;
  metrics?: NakamaHealthMetrics;
  error?: string;
};

// --- API Error Envelope ---

export type StudioErrorCode =
  | "ART_NOT_FOUND"
  | "AUDIT_COMMAND_UNCONFIGURED"
  | "BATCH_NOT_FOUND"
  | "BOARD_NOT_FOUND"
  | "CARD_IDS_REQUIRED"
  | "CARD_NOT_FOUND"
  | "CSRF_ORIGIN_REJECTED"
  | "DUPLICATE_FORMAT"
  | "DUPLICATE_PRESET"
  | "DUPLICATE_ZONE_ID"
  | "EMPTY_BATCH"
  | "FORBIDDEN"
  | "FORMAT_NOT_FOUND"
  | "HOOK_OPTION_UNSUPPORTED"
  | "HOOK_UNCONFIGURED"
  | "INBOX_FILE_NOT_FOUND"
  | "INTERNAL_ERROR"
  | "INVALID_API_KEY_ENV"
  | "INVALID_AUTHORING_STORE"
  | "INVALID_BATCH_PAYLOAD"
  | "INVALID_BOARD"
  | "INVALID_CARD_FILE"
  | "INVALID_CARD_ID"
  | "INVALID_COMMAND"
  | "INVALID_COMPILER_OUTPUT"
  | "INVALID_CURSOR"
  | "INVALID_DELTA_ENCODE"
  | "INVALID_FILENAME"
  | "INVALID_HOST"
  | "INVALID_JSON"
  | "INVALID_JSON_OBJECT"
  | "INVALID_LIMIT"
  | "INVALID_MANIFEST"
  | "INVALID_MAX_AGE_MS"
  | "INVALID_MAX_DELETES"
  | "INVALID_MAX_FRAMES"
  | "INVALID_MAX_RESPONSE_BYTES"
  | "INVALID_MAX_SCAN_PAGES"
  | "INVALID_OUTCOME"
  | "INVALID_PACK_ID"
  | "INVALID_PACK_PATH"
  | "INVALID_PATH_ENCODING"
  | "INVALID_REPLAY_ID"
  | "INVALID_REPLAY_IDS"
  | "INVALID_ROOM_CODE"
  | "INVALID_SERIES_CODE"
  | "INVALID_SET_ID"
  | "INVALID_SINCE_MS"
  | "INVALID_START_STEP"
  | "INVALID_STUDIO_CONFIG"
  | "INVALID_TRUST"
  | "INVALID_UNTIL_MS"
  | "INVALID_URL"
  | "INVALID_VIEWER_KIND"
  | "INVALID_VIEWER_SEAT"
  | "JOB_CONCURRENCY_LIMIT"
  | "JOB_NOT_FOUND"
  | "LLM_ABORTED"
  | "LLM_CIRCUIT_OPEN"
  | "LLM_EMPTY_RESPONSE"
  | "LLM_INVALID_JSON"
  | "LLM_NETWORK_ERROR"
  | "LLM_NOT_CONFIGURED"
  | "LLM_RATE_LIMITED"
  | "LLM_TIMEOUT"
  | "LLM_UPSTREAM_ERROR"
  | "MANIFEST_NOT_FOUND"
  | "MISSING_CONTENT"
  | "NAKAMA_AUTH_FAILED"
  | "NAKAMA_AUTH_INVALID"
  | "NAKAMA_RPC_ERROR"
  | "NAKAMA_RPC_HTTP_ERROR"
  | "NAKAMA_RPC_MALFORMED"
  | "NAKAMA_TIMEOUT"
  | "NAKAMA_UNREACHABLE"
  | "NOT_FOUND"
  | "NO_EMITTABLE_DRAFTS"
  | "PACK_ID_REQUIRED"
  | "PACK_NOT_FOUND"
  | "PACK_NOT_TRUSTED"
  | "PATH_TRAVERSAL"
  | "PAYLOAD_TOO_LARGE"
  | "PROPOSAL_NOT_FOUND"
  | "RATE_LIMITED"
  | "READ_ONLY_PACK"
  | "REPLAY_BUILD_FAILED"
  | "REPLAY_NOT_FOUND"
  | "REPLAY_TOO_LARGE"
  | "REQUEST_ABORTED"
  | "REVISION_CONFLICT"
  | "SERIES_ALREADY_STARTED"
  | "SERIES_NOT_FOUND"
  | "SHUTDOWN"
  | "SSE_CLIENT_LIMIT"
  | "UNKNOWN_FORMAT"
  | "UNKNOWN_TASK"
  | "UNSAFE_COMMAND"
  | "UNSUPPORTED_AUTHORING_SCHEMA"
  | "UNSUPPORTED_MEDIA_TYPE"
  | "UNSUPPORTED_SET"
  | "UPLOAD_FAILED"
  | "UPSTREAM_READ_FAILED"
  | "UPSTREAM_TIMEOUT"
  | "UPSTREAM_TOO_LARGE"
  | "VALIDATION_ERROR"
  | "VERSION_CONFLICT";

export type ApiErrorBody = {
  error: {
    code: StudioErrorCode;
    message: string;
    details?: Array<{ field?: string; message: string; code?: string }>;
  };
};

// Re-export commonly needed format type for frontend
export type { FormatPolicy };
