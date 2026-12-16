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
> & { hasServerKey: boolean };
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
  error?: string;
};

export type LlmGenerateResult = {
  packId: string;
  provider: LlmProviderKind;
  model: string;
  dryRun: boolean;
  outcomes: LlmCardGenerationOutcome[];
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
};

export type DoctorReport = {
  generatedAt: string;
  platformRoot: string;
  protocolVersion: string;
  sdkApiVersion: string;
  checks: DoctorCheckItem[];
  stagedPacks: Array<{
    packId: string;
    packVersion: string;
    manifestPath: string;
    rulesPath: string;
  }>;
  packs: DoctorPackCheck[];
};

export type JobStatus = "running" | "succeeded" | "failed";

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
  error?: string;
};

// --- API Error Envelope ---

export type ApiErrorBody = {
  error: {
    code: string;
    message: string;
    details?: Array<{ field?: string; message: string; code?: string }>;
  };
};

// Re-export commonly needed format type for frontend
export type { FormatPolicy };
