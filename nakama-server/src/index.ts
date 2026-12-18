import {
  isPlainObject,
  PLATFORM_PROTOCOL_VERSION,
  utf8ByteLength,
  type AuthorityErrorCode,
  type DeckSubmission,
  type ReplayErrorCode,
  type SeatViewer,
} from "@tcg/platform-kernel";
import { SDK_API_VERSION } from "@tcg/sdk";

export type NakamaRpcErrorCode =
  | "UNAUTHENTICATED"
  | "FORBIDDEN"
  | "INTERNAL_ERROR"
  | "VERSION_CONFLICT"
  | "INVALID_JSON"
  | "INVALID_PAYLOAD"
  | "INVALID_PACK_ID"
  | "INVALID_FORMAT_ID"
  | "INVALID_PRESET_ID"
  | "INVALID_DECK_ID"
  | "INVALID_DECK"
  | "INVALID_DECK_NAME"
  | "INVALID_SLEEVE_ID"
  | "INVALID_PLAYMAT_ID"
  | "INVALID_RESOURCE_SKIN_ID"
  | "INVALID_ALLOW_SPECTATORS"
  | "INVALID_LIMIT"
  | "INVALID_CURSOR"
  | "INVALID_ROOM_CURSOR"
  | "INVALID_SERIES_CURSOR"
  | "INVALID_FINISHED_TTL_MS"
  | "INVALID_ABANDONED_TTL_MS"
  | "INVALID_MAX_AGE_MS"
  | "INVALID_MAX_DELETES"
  | "INVALID_MAX_SCAN_PAGES"
  | "INVALID_ROOM_MODE"
  | "INVALID_SEAT_COUNT"
  | "INVALID_BOT_PRESET_ID"
  | "INVALID_SEAT_INDEX"
  | "INVALID_ROOM_CODE"
  | "INVALID_BOARD_COUNT"
  | "INVALID_TEAM"
  | "INVALID_BOARD_INDEX"
  | "INVALID_SERIES_CODE"
  | "INVALID_NAME"
  | "INVALID_EXPECTED_VERSION"
  | "INVALID_VERSION"
  | "INVALID_REPLAY_ID"
  | "INVALID_REPLAY_IDS"
  | "INVALID_OUTCOME"
  | "INVALID_SINCE_MS"
  | "INVALID_UNTIL_MS"
  | "INVALID_REPLAY"
  | "INVALID_VIEWER_KIND"
  | "INVALID_VIEWER_SEAT"
  | "INVALID_START_STEP"
  | "INVALID_MAX_FRAMES"
  | "INVALID_MAX_BUILD_MS"
  | "INVALID_MAX_RESPONSE_BYTES"
  | "INVALID_INCLUDE_LEGAL_ACTIONS"
  | "INVALID_COMPACT_TOPOLOGY"
  | "INVALID_DELTA_ENCODE"
  | "INVALID_SEAT_USERS"
  | "INVALID_FORMAT_KIND"
  | "INVALID_PACK_PATH"
  | "INVALID_PACK_MANIFEST"
  | "INVALID_PACK_BOARD"
  | "INVALID_PACK_CATALOG"
  | "INVALID_PACK_CLIENT"
  | "INVALID_PACK_MODULE"
  | "INVALID_PACK_INDEX"
  | "PACK_NOT_FOUND"
  | "PACK_VERSION_MISMATCH"
  | "INCOMPATIBLE_PACK"
  | "FORMAT_NOT_FOUND"
  | "DECK_NOT_FOUND"
  | "DECK_LIMIT_REACHED"
  | "PRESET_NOT_FOUND"
  | "ROOM_NOT_FOUND"
  | "ROOM_ALREADY_STARTED"
  | "ROOM_NOT_READY"
  | "ROOM_LAUNCH_CHANGED"
  | "NOT_ROOM_MEMBER"
  | "REMATCH_IN_PROGRESS"
  | "MATCH_STILL_ACTIVE"
  | "SERIES_NOT_FOUND"
  | "SERIES_ALREADY_STARTED"
  | "BOARD_ALREADY_LAUNCHED"
  | "NOT_SERIES_MEMBER"
  | "SEAT_UNAVAILABLE"
  | "ALREADY_SEATED"
  | "REPLAY_NOT_FOUND"
  | "REPLAY_TOO_LARGE"
  | "REPLAY_BUILD_FAILED"
  | "REPLAY_INCOMPLETE"
  | "MATCH_INIT_FAILED"
  | ReplayErrorCode;

export type NakamaMatchErrorCode =
  | "MISSING_MATCH_ID"
  | "MATCH_GONE"
  | "MATCH_CLOSING"
  | "SPECTATORS_NOT_ALLOWED"
  | "SPECTATOR_CAPACITY_REACHED"
  | AuthorityErrorCode;

export type NakamaErrorCode = NakamaRpcErrorCode | NakamaMatchErrorCode;
import {
  deleteUserDeck,
  listUserDecks,
  listUserDecksPage,
  resolveDeckSelection,
  saveUserDeck,
} from "./deck-service.js";
import {
  getMatchRuntimeMetrics,
  matchInit,
  matchJoin,
  matchJoinAttempt,
  matchLeave,
  matchLoop,
  matchSignal,
  matchTerminate,
} from "./match-handler.js";
import { isFiniteNumber, logStructured } from "./log-utils.js";
import {
  getClientPackRpcResponse,
  getFormatOrThrow,
  getPackCacheStats,
  listInstalledPacksReport,
  listInstalledPacksSummary,
  loadPack,
} from "./pack-registry.js";
import {
  buildMatchReplayFrames,
  deleteMatchReplay,
  deleteMatchReplaysBatch,
  getRedactedMatchReplay,
  getReplayCheckpointCacheStats,
  getReplayServiceMetrics,
  listUserReplaysPage,
  MAX_OPS_PRUNE_REPLAY_DELETES,
  MAX_REPLAY_BATCH_DELETE,
  MAX_REPLAY_FRAME_RESPONSE_BYTES,
  MAX_REPLAY_FRAMES_PER_CHUNK,
  pruneOrphanAndExpiredReplays,
  type ReplayOutcome,
} from "./replay-service.js";
import {
  createPrivateRoom,
  createTeamSeries,
  getPrivateRoomForViewer,
  getRoomServiceMetrics,
  MAX_OPS_PRUNE_DELETES,
  pruneStaleRoomsAndSeries,
  redactPrivateRoomForViewer,
  getTeamSeriesForViewer,
  redactTeamSeriesForViewer,
  joinPrivateRoom,
  joinTeamSeries,
  recoverTeamSeries,
  rematchPrivateRoom,
} from "./room-service.js";

function requireUserId(ctx: nkruntime.Context): string {
  if (!ctx.userId) throw new Error("UNAUTHENTICATED");
  return ctx.userId;
}

export const MAX_RPC_PAYLOAD_BYTES = 256 * 1024;

function parseJsonPayload(payload: string): Record<string, unknown> {
  if (!payload || payload.trim() === "") return {};
  if (utf8ByteLength(payload) > MAX_RPC_PAYLOAD_BYTES) {
    throw new Error("INVALID_PAYLOAD");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(payload);
  } catch {
    throw new Error("INVALID_JSON");
  }
  if (!isPlainObject(parsed)) throw new Error("INVALID_PAYLOAD");
  return parsed;
}

type Body = Record<string, unknown>;
function invalid(key: string): never {
  throw new Error("INVALID_" + key.replace(/([A-Z])/g, "_$1").toUpperCase());
}

const MAX_RPC_STR_LEN = 256;

function requireString(body: Body, key: string, maxLen = MAX_RPC_STR_LEN) {
  const value = body[key];
  if (typeof value !== "string" || !value.trim() || value.length > maxLen)
    invalid(key);
  return value;
}

function requireTrimmedIdentifier(
  body: Body,
  key: string,
  maxLen = MAX_RPC_STR_LEN,
) {
  const value = requireString(body, key, maxLen);
  if (value !== value.trim()) invalid(key);
  return value;
}

function optionalString(body: Body, key: string, maxLen = MAX_RPC_STR_LEN) {
  return body[key] === undefined ? undefined : requireString(body, key, maxLen);
}

function optionalTrimmedIdentifier(
  body: Body,
  key: string,
  maxLen = MAX_RPC_STR_LEN,
) {
  return body[key] === undefined
    ? undefined
    : requireTrimmedIdentifier(body, key, maxLen);
}

function optionalDeckText(body: Body, key: string) {
  const value = body[key];
  if (value !== undefined && typeof value !== "string") invalid(key);
  return value;
}

function optionalBoolean(body: Body, key: string) {
  const value = body[key];
  if (value !== undefined && typeof value !== "boolean") invalid(key);
  return value;
}

const MAX_DECK_SECTIONS = 16;
const MAX_SECTION_CARDS = 250;
const MAX_CARD_ID_LEN = 80;
const MAX_ALT_ARTS = 200;

function optionalInteger(body: Body, key: string, min = 0, max?: number) {
  const value = body[key];
  if (
    value !== undefined &&
    (!isFiniteNumber(value) ||
      Math.floor(value) !== value ||
      value < min ||
      (max !== undefined && value > max))
  )
    invalid(key);
  return value;
}

function optionalDeck(body: Body): DeckSubmission | undefined {
  const deck = body.deck;
  if (deck === undefined) return;
  if (!isPlainObject(deck) || !isPlainObject(deck.sections)) invalid("deck");
  const sectionKeys = Object.keys(deck.sections);
  if (sectionKeys.length > MAX_DECK_SECTIONS) invalid("deck");
  for (const key of sectionKeys) {
    if (key.length === 0 || key.length > 64) invalid("deck");
    const cards = deck.sections[key];
    if (
      !Array.isArray(cards) ||
      cards.length > MAX_SECTION_CARDS ||
      !cards.every(
        (c) =>
          typeof c === "string" && c.length > 0 && c.length <= MAX_CARD_ID_LEN,
      )
    )
      invalid("deck");
  }
  const innerDeckId = optionalDeckText(deck, "deckId");
  if (innerDeckId !== undefined && innerDeckId.length > 80) invalid("deck");
  const innerName = optionalDeckText(deck, "name");
  if (innerName !== undefined && innerName.length > 160) invalid("deck");
  const cosmetics = deck.cosmetics;
  if (cosmetics !== undefined) {
    if (!isPlainObject(cosmetics)) invalid("deck");
    for (const key of ["sleeveId", "playmatId", "resourceSkinId"]) {
      const val = optionalDeckText(cosmetics, key);
      if (val !== undefined && val.length > 80) invalid("deck");
    }
    const arts = cosmetics.altArts;
    if (arts !== undefined) {
      if (!isPlainObject(arts)) invalid("deck");
      const artKeys = Object.keys(arts);
      if (
        artKeys.length > MAX_ALT_ARTS ||
        artKeys.some(
          (k) =>
            k.length === 0 ||
            k.length > 80 ||
            typeof arts[k] !== "string" ||
            (arts[k] as string).length > 160,
        )
      )
        invalid("deck");
    }
  }
  return deck as DeckSubmission;
}

function selection(body: Body) {
  const presetId = optionalTrimmedIdentifier(body, "presetId"),
    deckId = optionalTrimmedIdentifier(body, "deckId"),
    deck = optionalDeck(body);
  return {
    ...(presetId ? { presetId } : {}),
    ...(deckId ? { deckId } : {}),
    ...(deck ? { deck } : {}),
  };
}

function creation(body: Body) {
  const allowSpectators = optionalBoolean(body, "allowSpectators");
  return {
    packId: requireTrimmedIdentifier(body, "packId"),
    formatId: requireTrimmedIdentifier(body, "formatId"),
    ...(allowSpectators !== undefined ? { allowSpectators } : {}),
    ...selection(body),
  };
}

function pagination(body: Body) {
  const limit = optionalInteger(body, "limit", 1, 100),
    cursor = optionalString(body, "cursor", 512);
  return { ...(limit ? { limit } : {}), ...(cursor ? { cursor } : {}) };
}

function rpcOk(value: unknown): string {
  return JSON.stringify({ ok: true, value });
}

const VERSION_CONFLICT_CODE: NakamaRpcErrorCode = "VERSION_CONFLICT";
const INTERNAL_ERROR_CODE: NakamaRpcErrorCode = "INTERNAL_ERROR";

let rpcClientErrors = 0;
let rpcInternalErrors = 0;

export function resetRpcErrorMetricsForTests(): void {
  rpcClientErrors = 0;
  rpcInternalErrors = 0;
}

function rpcErr(
  error: unknown,
  logger?: nkruntime.Logger,
  rpcName?: string,
  userId?: string,
): string {
  const message = error instanceof Error ? error.message : String(error);
  if (/version check failed/i.test(message)) {
    rpcClientErrors++;
    return JSON.stringify({ ok: false, error: VERSION_CONFLICT_CODE });
  }
  const code = message.split(":")[0]!;
  if (
    /^(?:(?:INVALID|ROOM|SERIES|REPLAY)_[A-Z0-9_]+|UNAUTHENTICATED|FORBIDDEN|PACK_NOT_FOUND|PACK_VERSION_MISMATCH|INCOMPATIBLE_PACK|FORMAT_NOT_FOUND|DECK_NOT_FOUND|DECK_LIMIT_REACHED|PRESET_NOT_FOUND|SEAT_UNAVAILABLE|ALREADY_SEATED|BOARD_ALREADY_LAUNCHED|NOT_ROOM_MEMBER|NOT_SERIES_MEMBER|MATCH_STILL_ACTIVE|REMATCH_IN_PROGRESS|MATCH_INIT_FAILED|VERSION_CONFLICT|INPUT_LIMIT|MODULE_INTERNAL_ERROR)$/.test(
      code,
    )
  ) {
    rpcClientErrors++;
    return JSON.stringify({ ok: false, error: message });
  }
  rpcInternalErrors++;
  logger?.error(
    "rpc_internal_error %s: %s",
    JSON.stringify({
      ...(rpcName ? { rpcName } : {}),
      ...(userId ? { userId } : {}),
    }),
    message,
  );
  return JSON.stringify({ ok: false, error: INTERNAL_ERROR_CODE });
}

function publicRpc(
  handler: (
    nk: nkruntime.Nakama,
    payload: string,
    logger: nkruntime.Logger,
  ) => string,
  rpcName: string,
): nkruntime.RpcFunction {
  return (ctx, logger, nk, payload) => {
    try {
      return handler(nk, payload, logger);
    } catch (error) {
      return rpcErr(error, logger, rpcName, ctx.userId);
    }
  };
}

const MAX_PACK_METRIC_LABELS = 64;

function collectHealthSnapshot(
  nk: nkruntime.Nakama,
  logger?: nkruntime.Logger,
) {
  const report = listInstalledPacksReport(nk, logger);
  const packStats = getPackCacheStats();
  const cpStats = getReplayCheckpointCacheStats();
  const matchMetrics = getMatchRuntimeMetrics();
  const roomMetrics = getRoomServiceMetrics();
  const replayMetrics = getReplayServiceMetrics();
  const packsMap: Record<
    string,
    { loaded: boolean; loadCount: number; contentSha256?: string }
  > = Object.create(null);
  for (const pid of Object.keys(packStats.packs)) {
    packsMap[pid] = packStats.packs[pid]!;
  }
  for (let i = 0; i < report.packs.length; i++) {
    const pid = report.packs[i]!.packId;
    if (!packsMap[pid]) {
      packsMap[pid] = { loaded: false, loadCount: 0 };
    }
  }
  return {
    service: "multi-tcg-platform",
    protocolVersion: PLATFORM_PROTOCOL_VERSION,
    sdkApiVersion: SDK_API_VERSION,
    packCount: report.packs.length,
    skippedPackCount: report.skippedCount,
    packs: report.packs.map((p) => `${p.packId}@${p.packVersion}`),
    caches: {
      packCacheCount: packStats.count,
      packCacheMax: packStats.max,
      packCacheEvictions: packStats.evictions,
      packClientBytes: packStats.clientPackBytes,
      checkpointCacheCount: cpStats.count,
      checkpointCacheMax: cpStats.max,
      checkpointCacheHits: cpStats.hits,
      checkpointCacheMisses: cpStats.misses,
      checkpointCacheEvictions: cpStats.evictions,
    },
    metrics: {
      activeMatches: matchMetrics.activeMatches,
      syncRateLimited: matchMetrics.syncRateLimited,
      matchesInitialized: matchMetrics.matchesInitialized,
      matchesCompleted: matchMetrics.matchesCompleted,
      matchLoopCount: matchMetrics.matchLoopCount,
      matchLoopTotalMs: matchMetrics.matchLoopTotalMs,
      matchLoopMaxMs: matchMetrics.matchLoopMaxMs,
      matchLoopDurationBuckets: matchMetrics.matchLoopDurationBuckets,
      waitingTimeoutForfeits: matchMetrics.waitingTimeoutForfeits,
      emptyAbandonedCloses: matchMetrics.emptyAbandonedCloses,
      watchdogTerminations: matchMetrics.watchdogTerminations,
      replaySaveFailures: matchMetrics.replaySaveFailures,
      replayTooLargeRejections: replayMetrics.replayTooLargeRejections,
      seriesReportFailures: matchMetrics.seriesReportFailures,
      seriesReportExhausted: matchMetrics.seriesReportExhausted,
      casRetries: roomMetrics.casRetries,
      casExhaustions: roomMetrics.casExhaustions,
      staleLaunchRecoveries: roomMetrics.staleLaunchRecoveries,
      seriesRestartRecoveries: roomMetrics.seriesRestartRecoveries,
      opsRoomsPruned: roomMetrics.opsRoomsPruned,
      opsSeriesPruned: roomMetrics.opsSeriesPruned,
      opsReplaysPrunedOrphans: replayMetrics.opsReplaysPrunedOrphans,
      opsReplaysPrunedExpired: replayMetrics.opsReplaysPrunedExpired,
      opsReplayPruneCasSkips: replayMetrics.opsReplayPruneCasSkips,
      packCacheHits: packStats.hits,
      packCacheMisses: packStats.misses,
      packHotReloads: packStats.hotReloads,
      packReloadFailures: packStats.reloadFailures,
      packs: packsMap,
    },
  };
}

export function escapePromLabelValue(value: string): string {
  return value
    .replace(/\r/g, "")
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\n/g, "\\n");
}

export function formatPrometheusMetrics(
  nk: nkruntime.Nakama,
  logger?: nkruntime.Logger,
): string {
  const snap = collectHealthSnapshot(nk, logger);
  const m = snap.metrics;
  const c = snap.caches;
  const hist = m.matchLoopDurationBuckets;
  const roomMetrics = getRoomServiceMetrics();
  const replayMetrics = getReplayServiceMetrics();
  const lines: string[] = [
    "# TYPE tcg_active_matches gauge",
    `tcg_active_matches ${m.activeMatches}`,
    "# TYPE tcg_matches_initialized_total counter",
    `tcg_matches_initialized_total ${m.matchesInitialized}`,
    "# TYPE tcg_matches_completed_total counter",
    `tcg_matches_completed_total ${m.matchesCompleted}`,
    "# TYPE tcg_match_loop_max_ms gauge",
    `tcg_match_loop_max_ms ${m.matchLoopMaxMs}`,
    "# TYPE tcg_sync_rate_limited_total counter",
    `tcg_sync_rate_limited_total ${m.syncRateLimited}`,
    "# TYPE tcg_waiting_timeout_forfeits_total counter",
    `tcg_waiting_timeout_forfeits_total ${m.waitingTimeoutForfeits}`,
    "# TYPE tcg_empty_abandoned_closes_total counter",
    `tcg_empty_abandoned_closes_total ${m.emptyAbandonedCloses}`,
    "# TYPE tcg_watchdog_terminations_total counter",
    `tcg_watchdog_terminations_total ${m.watchdogTerminations}`,
    "# TYPE tcg_replay_save_failures_total counter",
    `tcg_replay_save_failures_total ${m.replaySaveFailures}`,
    "# TYPE tcg_replay_too_large_rejections_total counter",
    `tcg_replay_too_large_rejections_total ${m.replayTooLargeRejections}`,
    "# TYPE tcg_series_report_failures_total counter",
    `tcg_series_report_failures_total ${m.seriesReportFailures}`,
    "# TYPE tcg_series_report_exhausted_total counter",
    `tcg_series_report_exhausted_total ${m.seriesReportExhausted}`,
    "# TYPE tcg_cas_retries_total counter",
    `tcg_cas_retries_total ${m.casRetries}`,
    "# TYPE tcg_cas_exhaustions_total counter",
    `tcg_cas_exhaustions_total ${m.casExhaustions}`,
    "# TYPE tcg_rpc_errors_total counter",
    `tcg_rpc_errors_total{kind="client"} ${rpcClientErrors}`,
    `tcg_rpc_errors_total{kind="internal"} ${rpcInternalErrors}`,
    "# TYPE tcg_stale_launch_recoveries_total counter",
    `tcg_stale_launch_recoveries_total ${m.staleLaunchRecoveries}`,
    "# TYPE tcg_series_restart_recoveries_total counter",
    `tcg_series_restart_recoveries_total ${m.seriesRestartRecoveries}`,
    "# TYPE tcg_ops_rooms_pruned_total counter",
    `tcg_ops_rooms_pruned_total ${m.opsRoomsPruned}`,
    "# TYPE tcg_ops_series_pruned_total counter",
    `tcg_ops_series_pruned_total ${m.opsSeriesPruned}`,
    "# TYPE tcg_ops_replays_pruned_total counter",
    `tcg_ops_replays_pruned_total{kind="orphan"} ${m.opsReplaysPrunedOrphans}`,
    `tcg_ops_replays_pruned_total{kind="expired"} ${m.opsReplaysPrunedExpired}`,
    "# TYPE tcg_ops_prune_calls_total counter",
    `tcg_ops_prune_calls_total{op="rooms"} ${roomMetrics.opsRoomPruneCalls}`,
    `tcg_ops_prune_calls_total{op="replays"} ${replayMetrics.opsReplayPruneCalls}`,
    "# TYPE tcg_ops_prune_cas_conflicts_total counter",
    `tcg_ops_prune_cas_conflicts_total ${roomMetrics.opsRoomPruneCasSkips + replayMetrics.opsReplayPruneCasSkips}`,
    "# TYPE tcg_pack_cache_entries gauge",
    `tcg_pack_cache_entries ${c.packCacheCount}`,
    "# TYPE tcg_pack_cache_max gauge",
    `tcg_pack_cache_max ${c.packCacheMax}`,
    "# TYPE tcg_pack_cache_hits_total counter",
    `tcg_pack_cache_hits_total ${m.packCacheHits}`,
    "# TYPE tcg_pack_cache_misses_total counter",
    `tcg_pack_cache_misses_total ${m.packCacheMisses}`,
    "# TYPE tcg_pack_cache_evictions_total counter",
    `tcg_pack_cache_evictions_total ${c.packCacheEvictions}`,
    "# TYPE tcg_pack_client_bytes gauge",
    `tcg_pack_client_bytes ${c.packClientBytes}`,
    "# TYPE tcg_pack_hot_reloads_total counter",
    `tcg_pack_hot_reloads_total ${m.packHotReloads}`,
    "# TYPE tcg_pack_reload_failures_total counter",
    `tcg_pack_reload_failures_total ${m.packReloadFailures}`,
    "# TYPE tcg_checkpoint_cache_entries gauge",
    `tcg_checkpoint_cache_entries ${c.checkpointCacheCount}`,
    "# TYPE tcg_checkpoint_cache_max gauge",
    `tcg_checkpoint_cache_max ${c.checkpointCacheMax}`,
    "# TYPE tcg_checkpoint_cache_hits_total counter",
    `tcg_checkpoint_cache_hits_total ${c.checkpointCacheHits}`,
    "# TYPE tcg_checkpoint_cache_misses_total counter",
    `tcg_checkpoint_cache_misses_total ${c.checkpointCacheMisses}`,
    "# TYPE tcg_checkpoint_cache_evictions_total counter",
    `tcg_checkpoint_cache_evictions_total ${c.checkpointCacheEvictions}`,
    "# TYPE tcg_installed_packs gauge",
    `tcg_installed_packs ${snap.packCount}`,
    "# TYPE tcg_skipped_packs gauge",
    `tcg_skipped_packs ${snap.skippedPackCount}`,
    "# TYPE tcg_match_loop_duration_seconds histogram",
  ];
  for (let i = 0; i < hist.boundsSec.length; i++) {
    lines.push(
      `tcg_match_loop_duration_seconds_bucket{le="${hist.boundsSec[i]}"} ${hist.cumulativeCounts[i] ?? 0}`,
    );
  }
  lines.push(
    `tcg_match_loop_duration_seconds_bucket{le="+Inf"} ${hist.count}`,
    `tcg_match_loop_duration_seconds_sum ${hist.sumSec}`,
    `tcg_match_loop_duration_seconds_count ${hist.count}`,
  );
  const packIds = Object.keys(m.packs).sort();
  if (packIds.length > 0) {
    const directIds = packIds.slice(0, MAX_PACK_METRIC_LABELS);
    const overflowIds = packIds.slice(MAX_PACK_METRIC_LABELS);
    let otherLoaded = 0;
    let otherLoadCount = 0;
    for (let i = 0; i < overflowIds.length; i++) {
      const info = m.packs[overflowIds[i]!]!;
      if (info.loaded) otherLoaded++;
      otherLoadCount += info.loadCount;
    }
    lines.push("# TYPE tcg_pack_loaded gauge");
    for (let i = 0; i < directIds.length; i++) {
      const pid = directIds[i]!;
      const info = m.packs[pid]!;
      lines.push(
        `tcg_pack_loaded{pack_id="${escapePromLabelValue(pid)}"} ${info.loaded ? 1 : 0}`,
      );
    }
    if (overflowIds.length > 0) {
      lines.push(`tcg_pack_loaded{pack_id="__other__"} ${otherLoaded}`);
    }
    lines.push("# TYPE tcg_pack_load_count_total counter");
    for (let i = 0; i < directIds.length; i++) {
      const pid = directIds[i]!;
      const info = m.packs[pid]!;
      lines.push(
        `tcg_pack_load_count_total{pack_id="${escapePromLabelValue(pid)}"} ${info.loadCount}`,
      );
    }
    if (overflowIds.length > 0) {
      lines.push(
        `tcg_pack_load_count_total{pack_id="__other__"} ${otherLoadCount}`,
      );
    }
  }
  return lines.join("\n") + "\n";
}

export const rpcHealth: nkruntime.RpcFunction = publicRpc(
  (nk, _payload, logger) => rpcOk(collectHealthSnapshot(nk, logger)),
  "tcg_health",
);

export const rpcMetrics: nkruntime.RpcFunction = publicRpc(
  (nk, _payload, logger) => formatPrometheusMetrics(nk, logger),
  "tcg_metrics",
);

export const rpcOpsPruneRooms: nkruntime.RpcFunction = publicRpc(
  (nk, payload) => {
    const body = parseJsonPayload(payload);
    const finishedTtlMs = optionalInteger(body, "finishedTtlMs", 0);
    const abandonedTtlMs = optionalInteger(body, "abandonedTtlMs", 0);
    const maxDeletes = optionalInteger(
      body,
      "maxDeletes",
      1,
      MAX_OPS_PRUNE_DELETES,
    );
    const maxScanPages = optionalInteger(body, "maxScanPages", 1, 20);
    const roomCursor = optionalString(body, "roomCursor", 512);
    const seriesCursor = optionalString(body, "seriesCursor", 512);
    return rpcOk(
      pruneStaleRoomsAndSeries(nk, Date.now(), {
        ...(finishedTtlMs !== undefined ? { finishedTtlMs } : {}),
        ...(abandonedTtlMs !== undefined ? { abandonedTtlMs } : {}),
        ...(maxDeletes !== undefined ? { maxDeletes } : {}),
        ...(maxScanPages !== undefined ? { maxScanPages } : {}),
        ...(roomCursor ? { roomCursor } : {}),
        ...(seriesCursor ? { seriesCursor } : {}),
      }),
    );
  },
  "tcg_ops_prune_rooms",
);

export const rpcOpsPruneReplays: nkruntime.RpcFunction = publicRpc(
  (nk, payload) => {
    const body = parseJsonPayload(payload);
    const maxAgeMs = optionalInteger(body, "maxAgeMs", 0);
    const maxDeletes = optionalInteger(
      body,
      "maxDeletes",
      1,
      MAX_OPS_PRUNE_REPLAY_DELETES,
    );
    const maxScanPages = optionalInteger(body, "maxScanPages", 1, 20);
    const cursor = optionalString(body, "cursor", 512);
    return rpcOk(
      pruneOrphanAndExpiredReplays(nk, Date.now(), {
        ...(maxAgeMs !== undefined ? { maxAgeMs } : {}),
        ...(maxDeletes !== undefined ? { maxDeletes } : {}),
        ...(maxScanPages !== undefined ? { maxScanPages } : {}),
        ...(cursor ? { cursor } : {}),
      }),
    );
  },
  "tcg_ops_prune_replays",
);

export const rpcListPacks: nkruntime.RpcFunction = publicRpc(
  (nk, _payload, logger) =>
    rpcOk({ packs: listInstalledPacksSummary(nk, logger) }),
  "tcg_list_packs",
);

export const rpcGetPack: nkruntime.RpcFunction = publicRpc((nk, payload) => {
  const body = parseJsonPayload(payload);
  const packId = requireTrimmedIdentifier(body, "packId");
  const pack = loadPack(nk, packId);
  return getClientPackRpcResponse(pack);
}, "tcg_get_pack");

function authenticated(
  handler: (
    nk: nkruntime.Nakama,
    userId: string,
    body: Body,
    ctx: nkruntime.Context,
    logger: nkruntime.Logger,
  ) => unknown,
  rpcName?: string,
): nkruntime.RpcFunction {
  return (ctx, logger, nk, payload) => {
    try {
      return rpcOk(
        handler(nk, requireUserId(ctx), parseJsonPayload(payload), ctx, logger),
      );
    } catch (error) {
      return rpcErr(error, logger, rpcName, ctx.userId);
    }
  };
}
export const rpcRoomCreate = authenticated((nk, userId, body, ctx) => {
  const roomMode = optionalString(body, "roomMode");
  if (
    roomMode !== undefined &&
    roomMode !== "hotseat" &&
    roomMode !== "bot" &&
    roomMode !== "multiplayer"
  )
    invalid("roomMode");
  const seatCount = optionalInteger(body, "seatCount", 1),
    botPresetId = optionalTrimmedIdentifier(body, "botPresetId");
  const room = createPrivateRoom(nk, userId, ctx.username || "Player 1", {
    ...creation(body),
    ...(roomMode ? { roomMode } : {}),
    ...(seatCount ? { seatCount } : {}),
    ...(botPresetId ? { botPresetId } : {}),
  });
  return redactPrivateRoomForViewer(room, userId);
}, "tcg_room_create");

export const rpcRoomJoin = authenticated((nk, userId, body, ctx) => {
  const seatIndex = optionalInteger(body, "seatIndex");
  const room = joinPrivateRoom(nk, userId, ctx.username || "Player", {
    roomCode: requireTrimmedIdentifier(body, "roomCode"),
    ...(seatIndex !== undefined ? { seatIndex } : {}),
    ...selection(body),
  });
  return redactPrivateRoomForViewer(room, userId);
}, "tcg_room_join");

export const rpcRoomStatus = authenticated(
  (nk, userId, body) =>
    getPrivateRoomForViewer(
      nk,
      userId,
      requireTrimmedIdentifier(body, "roomCode"),
    ),
  "tcg_room_status",
);

export const rpcRoomRematch = authenticated(
  (nk, userId, body) =>
    redactPrivateRoomForViewer(
      rematchPrivateRoom(
        nk,
        userId,
        requireTrimmedIdentifier(body, "roomCode"),
      ),
      userId,
    ),
  "tcg_room_rematch",
);

export const rpcSeriesCreate = authenticated((nk, userId, body) => {
  const boardCount = optionalInteger(body, "boardCount", 1);
  return redactTeamSeriesForViewer(
    createTeamSeries(nk, userId, {
      ...creation(body),
      ...(boardCount ? { boardCount } : {}),
    }),
    userId,
  );
}, "tcg_series_create");

export const rpcSeriesJoin = authenticated((nk, userId, body) => {
  const team = body.team,
    boardIndex = optionalInteger(body, "boardIndex"),
    recover = optionalBoolean(body, "recover");
  if (team !== "A" && team !== "B") invalid("team");
  if (boardIndex === undefined) invalid("boardIndex");
  return redactTeamSeriesForViewer(
    joinTeamSeries(nk, userId, {
      seriesCode: requireTrimmedIdentifier(body, "seriesCode"),
      team,
      boardIndex,
      ...(recover !== undefined ? { recover } : {}),
      ...selection(body),
    }),
    userId,
  );
}, "tcg_series_join");

export const rpcSeriesStatus = authenticated(
  (nk, userId, body) =>
    getTeamSeriesForViewer(
      nk,
      userId,
      requireTrimmedIdentifier(body, "seriesCode"),
    ),
  "tcg_series_status",
);

export const rpcSeriesRecover = authenticated(
  (nk, userId, body, _ctx, logger) =>
    redactTeamSeriesForViewer(
      recoverTeamSeries(
        nk,
        userId,
        requireTrimmedIdentifier(body, "seriesCode"),
        logger,
      ),
      userId,
    ),
  "tcg_series_recover",
);

export const rpcDeckSave = authenticated((nk, userId, body) => {
  const deck = optionalDeck(body);
  if (!deck) invalid("deck");
  const name = optionalDeckText(body, "name"),
    deckId = optionalTrimmedIdentifier(body, "deckId"),
    expectedVersion = optionalString(body, "expectedVersion");
  return saveUserDeck(nk, userId, {
    packId: requireTrimmedIdentifier(body, "packId"),
    formatId: requireTrimmedIdentifier(body, "formatId"),
    deck,
    ...(name ? { name } : {}),
    ...(deckId ? { deckId } : {}),
    ...(expectedVersion ? { expectedVersion } : {}),
  });
}, "tcg_deck_save");

export const rpcDeckList = authenticated((nk, userId, body) => {
  const packId = optionalTrimmedIdentifier(body, "packId"),
    page = pagination(body);
  return page.limit || page.cursor
    ? listUserDecksPage(nk, userId, { ...page, ...(packId ? { packId } : {}) })
    : { decks: listUserDecks(nk, userId, packId) };
}, "tcg_deck_list");

export const rpcDeckDelete = authenticated(
  (nk, userId, body) =>
    deleteUserDeck(
      nk,
      userId,
      requireTrimmedIdentifier(body, "packId"),
      requireTrimmedIdentifier(body, "deckId"),
      optionalString(body, "expectedVersion"),
    ),
  "tcg_deck_delete",
);

export const rpcReplayList = authenticated((nk, userId, body) => {
  const packId = optionalTrimmedIdentifier(body, "packId");
  const formatId = optionalTrimmedIdentifier(body, "formatId");
  const outcomeRaw = optionalString(body, "outcome");
  if (
    outcomeRaw !== undefined &&
    outcomeRaw !== "win" &&
    outcomeRaw !== "loss" &&
    outcomeRaw !== "draw"
  ) {
    invalid("outcome");
  }
  const sinceMs = optionalInteger(body, "sinceMs", 0);
  const untilMs = optionalInteger(body, "untilMs", 0);
  if (sinceMs !== undefined && untilMs !== undefined && sinceMs > untilMs) {
    invalid("sinceMs");
  }
  return listUserReplaysPage(nk, userId, {
    ...pagination(body),
    ...(packId ? { packId } : {}),
    ...(formatId ? { formatId } : {}),
    ...(outcomeRaw ? { outcome: outcomeRaw as ReplayOutcome } : {}),
    ...(sinceMs !== undefined ? { sinceMs } : {}),
    ...(untilMs !== undefined ? { untilMs } : {}),
  });
}, "tcg_replay_list");

export const rpcReplayDelete = authenticated((nk, userId, body) => {
  if (body.replayIds !== undefined) {
    if (
      !Array.isArray(body.replayIds) ||
      body.replayIds.length === 0 ||
      body.replayIds.length > MAX_REPLAY_BATCH_DELETE
    ) {
      invalid("replayIds");
    }
    for (let i = 0; i < body.replayIds.length; i++) {
      const rid = body.replayIds[i];
      if (
        typeof rid !== "string" ||
        !rid.trim() ||
        rid.length > MAX_RPC_STR_LEN
      ) {
        invalid("replayIds");
      }
    }
    return deleteMatchReplaysBatch(nk, userId, body.replayIds as string[]);
  }
  return deleteMatchReplay(
    nk,
    userId,
    requireTrimmedIdentifier(body, "replayId"),
  );
}, "tcg_replay_delete");

function parseReplayViewer(body: Body): SeatViewer {
  const viewerKind = optionalTrimmedIdentifier(body, "viewerKind");
  const seat = optionalInteger(body, "viewerSeat", -1) ?? -1;
  if (
    viewerKind !== undefined &&
    viewerKind !== "spectator" &&
    viewerKind !== "seat"
  )
    invalid("viewerKind");
  if (viewerKind === "seat" && seat < 0) invalid("viewerSeat");
  return viewerKind === "spectator" || (viewerKind === undefined && seat < 0)
    ? { kind: "spectator" }
    : { kind: "seat", seatIndex: seat };
}

export const rpcReplayGet = authenticated((nk, userId, body) => {
  const requestedViewer =
    body.viewerKind !== undefined || body.viewerSeat !== undefined
      ? parseReplayViewer(body)
      : undefined;
  const replay = getRedactedMatchReplay(
    nk,
    userId,
    requireTrimmedIdentifier(body, "replayId"),
    requestedViewer,
  );
  if (!replay) throw new Error("REPLAY_NOT_FOUND");
  return replay;
}, "tcg_replay_get");

export const rpcReplayFrames = authenticated((nk, userId, body) => {
  const replayId = requireTrimmedIdentifier(body, "replayId"),
    viewer = parseReplayViewer(body),
    startStep = optionalInteger(body, "startStep", 0),
    maxFrames = optionalInteger(body, "maxFrames", 1),
    includeLegalActions = optionalBoolean(body, "includeLegalActions"),
    compactTopology = optionalBoolean(body, "compactTopology"),
    deltaEncode = optionalBoolean(body, "deltaEncode"),
    maxResponseBytes = optionalInteger(
      body,
      "maxResponseBytes",
      1024,
      MAX_REPLAY_FRAME_RESPONSE_BYTES,
    );
  if (maxFrames !== undefined && maxFrames > MAX_REPLAY_FRAMES_PER_CHUNK)
    invalid("maxFrames");
  return buildMatchReplayFrames(nk, userId, replayId, viewer, {
    ...(startStep !== undefined ? { startStep } : {}),
    ...(maxFrames !== undefined ? { maxFrames } : {}),
    ...(includeLegalActions !== undefined ? { includeLegalActions } : {}),
    ...(compactTopology !== undefined ? { compactTopology } : {}),
    ...(deltaEncode !== undefined ? { deltaEncode } : {}),
    ...(maxResponseBytes !== undefined ? { maxResponseBytes } : {}),
  });
}, "tcg_replay_frames");

export const matchmakerMatched: nkruntime.MatchmakerMatchedFunction = (
  _ctx,
  logger,
  nk,
  matches,
) => {
  let packId = "demo-elements";
  let formatId = "demo-1v1";
  try {
    if (!matches.length) invalid("seatCount");
    const firstProps = matches[0]?.properties ?? {};
    packId =
      firstProps.packId === undefined
        ? "demo-elements"
        : typeof firstProps.packId === "string" && firstProps.packId.trim()
          ? firstProps.packId
          : invalid("packId");
    formatId =
      firstProps.formatId === undefined
        ? "demo-1v1"
        : typeof firstProps.formatId === "string" && firstProps.formatId.trim()
          ? firstProps.formatId
          : invalid("formatId");
    const { format } = getFormatOrThrow(loadPack(nk, packId), formatId);
    if (format.roomKind === "team_series") invalid("formatId");
    if (
      matches.length < (format.minSeats ?? format.seatCount) ||
      matches.length > format.seatCount
    )
      invalid("seatCount");
    const seenUsers: Record<string, boolean> = Object.create(null);
    for (const { presence, properties } of matches) {
      if (!presence?.userId || seenUsers[presence.userId]) invalid("seatUsers");
      seenUsers[presence.userId] = true;
      if (properties?.packId !== undefined && properties.packId !== packId)
        invalid("packId");
      if (
        properties?.formatId !== undefined &&
        properties.formatId !== formatId
      )
        invalid("formatId");
    }
    const seats = matches.map((m, idx) => {
      const team = format.teams?.find((t) => t.seats.indexOf(idx) >= 0);
      const props = m.properties ?? {};
      if (
        props.presetId !== undefined &&
        (typeof props.presetId !== "string" || !props.presetId.trim())
      )
        invalid("presetId");
      if (
        props.deckId !== undefined &&
        (typeof props.deckId !== "string" || !props.deckId.trim())
      )
        invalid("deckId");
      const presetId = props.presetId;
      const deckId = props.deckId;
      const deck = resolveDeckSelection(
        nk,
        m.presence.userId,
        packId,
        formatId,
        {
          ...(presetId ? { presetId } : {}),
          ...(deckId ? { deckId } : {}),
        },
      );
      const cleanName =
        typeof m.presence.username === "string"
          ? m.presence.username
              .replace(/[\u0000-\u001f\u007f]/g, "")
              .trim()
              .slice(0, 64)
          : "";
      return {
        seatIndex: idx,
        ...(team ? { teamId: team.teamId } : {}),
        userId: m.presence.userId,
        displayName: cleanName || `Player ${idx + 1}`,
        isBot: false,
        deck,
      };
    });

    const entropy = nk.sha256Hash(
      `${nk.uuidv4()}:${nk.uuidv4()}:${Date.now()}`,
    );
    return nk.matchCreate("tcg_authoritative_match", {
      packId,
      formatId,
      roomCode: "",
      allowSpectators: false,
      roomMode: "multiplayer",
      hostUserId: seats[0]?.userId ?? "",
      randomSeed: entropy,
      seats,
    });
  } catch (error) {
    logStructured(logger, "error", "matchmaker_matched_failed", {
      packId,
      formatId,
      matchCount: Array.isArray(matches) ? matches.length : 0,
      error: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }
};

export const authoritativeMatchHandler = {
  matchInit,
  matchJoinAttempt,
  matchJoin,
  matchLeave,
  matchLoop,
  matchTerminate,
  matchSignal,
};
