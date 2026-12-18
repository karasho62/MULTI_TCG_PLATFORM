#!/usr/bin/env node
/**
 * Post-deploy and pre-boot verification script for live Nakama + optional
 * containerized Pack Studio deployments. Strictly IP-free and zero-secret.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  authDevice,
  closeActiveSockets,
  main as runNakamaSmoke,
  normalizeNakamaHttpUrl,
  resolvePositiveTimeoutMs,
  resolveSmokeConfig,
  rpc,
  withStartupRetry,
} from "./nakama-smoke.mjs";

const DEFAULT_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);

const REQUIRED_NAS_KEYS = [
  "POSTGRES_PASSWORD",
  "NAKAMA_BIND_HOST",
  "NAKAMA_SERVER_KEY",
  "NAKAMA_SESSION_ENCRYPTION_KEY",
  "NAKAMA_SESSION_REFRESH_KEY",
  "NAKAMA_CONSOLE_USER",
  "NAKAMA_CONSOLE_PASSWORD",
  "NAKAMA_CONSOLE_SIGNING_KEY",
  "NAKAMA_HTTP_KEY",
];

const DEV_DEFAULT_SECRETS = new Set([
  "localdb",
  "defaultkey",
  "defaultencryptionkey",
  "defaultrefreshencryptionkey",
  "defaultsigningkey",
  "defaulthttpkey",
  "password",
  "admin",
]);

const PLACEHOLDER_PREFIX_RE = /^(?:REPLACE_WITH_|CHANGE_ME_|YOUR_)/i;
const UNSAFE_URI_PASSWORD_RE = /[@:/?#%\s]/;

export function parseVerifyArgs(argv) {
  const opts = {
    help: false,
    json: false,
    envFile: null,
    requireNonDefaultEnv: false,
    skipNakamaSmoke: false,
    healthOnly: false,
    expectPacks: null,
    expectPackIds: null,
    expectZeroSkipped: false,
    maxReplaySaveFailures: null,
    maxSeriesReportFailures: null,
    expectStudioStagedPacks: null,
    checkMetrics: false,
    nakamaPromUrl: null,
    maxBackupAgeHours: null,
    backupDir: null,
    skipStudio: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") opts.help = true;
    else if (arg === "--json") opts.json = true;
    else if (arg === "--require-non-default-env")
      opts.requireNonDefaultEnv = true;
    else if (arg === "--skip-nakama-smoke") opts.skipNakamaSmoke = true;
    else if (arg === "--health-only") opts.healthOnly = true;
    else if (arg === "--expect-zero-skipped") opts.expectZeroSkipped = true;
    else if (arg === "--check-metrics") opts.checkMetrics = true;
    else if (arg === "--expect-pack-ids") {
      const val = argv[++i];
      if (!val || val.startsWith("-")) {
        throw new Error("Missing value for --expect-pack-ids");
      }
      opts.expectPackIds = parsePackIdsCsv(val);
    } else if (arg.startsWith("--expect-pack-ids=")) {
      const val = arg.slice(18);
      if (!val) throw new Error("Missing value for --expect-pack-ids");
      opts.expectPackIds = parsePackIdsCsv(val);
    } else if (arg === "--max-replay-save-failures") {
      const val = argv[++i];
      if (!val || val.startsWith("-")) {
        throw new Error("Missing value for --max-replay-save-failures");
      }
      opts.maxReplaySaveFailures = Number(val);
    } else if (arg.startsWith("--max-replay-save-failures=")) {
      const val = arg.slice(27);
      if (!val) throw new Error("Missing value for --max-replay-save-failures");
      opts.maxReplaySaveFailures = Number(val);
    } else if (arg === "--max-series-report-failures") {
      const val = argv[++i];
      if (!val || val.startsWith("-")) {
        throw new Error("Missing value for --max-series-report-failures");
      }
      opts.maxSeriesReportFailures = Number(val);
    } else if (arg.startsWith("--max-series-report-failures=")) {
      const val = arg.slice(29);
      if (!val)
        throw new Error("Missing value for --max-series-report-failures");
      opts.maxSeriesReportFailures = Number(val);
    } else if (arg === "--expect-studio-staged-packs") {
      const val = argv[++i];
      if (!val || val.startsWith("-")) {
        throw new Error("Missing value for --expect-studio-staged-packs");
      }
      opts.expectStudioStagedPacks = Number(val);
    } else if (arg.startsWith("--expect-studio-staged-packs=")) {
      const val = arg.slice(29);
      if (!val) {
        throw new Error("Missing value for --expect-studio-staged-packs");
      }
      opts.expectStudioStagedPacks = Number(val);
    } else if (arg === "--max-backup-age-hours") {
      const val = argv[++i];
      if (!val || val.startsWith("-")) {
        throw new Error("Missing value for --max-backup-age-hours");
      }
      opts.maxBackupAgeHours = Number(val);
    } else if (arg.startsWith("--max-backup-age-hours=")) {
      const val = arg.slice(23);
      if (!val) throw new Error("Missing value for --max-backup-age-hours");
      opts.maxBackupAgeHours = Number(val);
    } else if (arg === "--backup-dir") {
      const val = argv[++i];
      if (!val || val.startsWith("-")) {
        throw new Error("Missing value for --backup-dir");
      }
      opts.backupDir = val;
    } else if (arg.startsWith("--backup-dir=")) {
      const val = arg.slice(13);
      if (!val) throw new Error("Missing value for --backup-dir");
      opts.backupDir = val;
    } else if (arg === "--expect-packs") {
      const val = argv[++i];
      if (!val || val.startsWith("-")) {
        throw new Error("Missing value for --expect-packs");
      }
      opts.expectPacks = Number(val);
    } else if (arg.startsWith("--expect-packs=")) {
      const val = arg.slice(15);
      if (!val) throw new Error("Missing value for --expect-packs");
      opts.expectPacks = Number(val);
    } else if (arg === "--skip-studio") opts.skipStudio = true;
    else if (arg === "--env-file") {
      const val = argv[++i];
      if (!val || val.startsWith("-")) {
        throw new Error("Missing value for --env-file");
      }
      opts.envFile = val;
    } else if (arg.startsWith("--env-file=")) {
      const val = arg.slice(11);
      if (!val) throw new Error("Missing value for --env-file");
      opts.envFile = val;
    } else if (arg === "--nakama-prom-url") {
      const val = argv[++i];
      if (!val || val.startsWith("-")) {
        throw new Error("Missing value for --nakama-prom-url");
      }
      opts.nakamaPromUrl = normalizeNakamaHttpUrl(val, "--nakama-prom-url");
    } else if (arg.startsWith("--nakama-prom-url=")) {
      const val = arg.slice(18);
      if (!val) throw new Error("Missing value for --nakama-prom-url");
      opts.nakamaPromUrl = normalizeNakamaHttpUrl(val, "--nakama-prom-url");
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  if (
    opts.expectPacks !== null &&
    (!Number.isSafeInteger(opts.expectPacks) || opts.expectPacks < 1)
  ) {
    throw new Error("--expect-packs must be a positive integer >= 1");
  }
  if (
    opts.maxReplaySaveFailures !== null &&
    (!Number.isSafeInteger(opts.maxReplaySaveFailures) ||
      opts.maxReplaySaveFailures < 0)
  ) {
    throw new Error(
      "--max-replay-save-failures must be a non-negative integer >= 0",
    );
  }
  if (
    opts.maxSeriesReportFailures !== null &&
    (!Number.isSafeInteger(opts.maxSeriesReportFailures) ||
      opts.maxSeriesReportFailures < 0)
  ) {
    throw new Error(
      "--max-series-report-failures must be a non-negative integer >= 0",
    );
  }
  if (
    opts.expectStudioStagedPacks !== null &&
    (!Number.isSafeInteger(opts.expectStudioStagedPacks) ||
      opts.expectStudioStagedPacks < 0)
  ) {
    throw new Error(
      "--expect-studio-staged-packs must be a non-negative integer >= 0",
    );
  }
  if (
    opts.maxBackupAgeHours !== null &&
    (!Number.isFinite(opts.maxBackupAgeHours) || opts.maxBackupAgeHours <= 0)
  ) {
    throw new Error("--max-backup-age-hours must be a positive number > 0");
  }
  return opts;
}

function parsePackIdsCsv(raw) {
  const parts = String(raw)
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (parts.length === 0) {
    throw new Error("--expect-pack-ids must include at least one packId");
  }
  const seen = new Set();
  const out = [];
  for (const id of parts) {
    if (!/^[A-Za-z0-9._-]+$/.test(id)) {
      throw new Error(`Invalid packId in --expect-pack-ids: "${id}"`);
    }
    if (!seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

export function parseEnvFileText(content) {
  const parsed = {};
  for (const rawLine of String(content).split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) {
      throw new Error("Invalid env file line: expected KEY=VALUE");
    }
    const key = line.slice(0, eq).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
      throw new Error(`Invalid env variable name "${key}"`);
    }
    let val = line.slice(eq + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"') && val.length >= 2) ||
      (val.startsWith("'") && val.endsWith("'") && val.length >= 2)
    ) {
      val = val.slice(1, -1);
    }
    parsed[key] = val;
  }
  return parsed;
}

export function loadEnvFileSafe(envFilePath, root = DEFAULT_ROOT) {
  const resolved = path.resolve(root, envFilePath);
  const stat = fs.lstatSync(resolved, { throwIfNoEntry: false });
  if (!stat) {
    throw new Error(`Env file not found: ${resolved}`);
  }
  if (stat.isSymbolicLink()) {
    throw new Error(`Env file must not be a symlink: ${resolved}`);
  }
  if (!stat.isFile()) {
    throw new Error(`Env file must be a regular file: ${resolved}`);
  }
  try {
    return parseEnvFileText(fs.readFileSync(resolved, "utf8"));
  } catch (err) {
    if (err?.code === "EACCES" || err?.code === "EPERM") {
      const uid =
        typeof process.getuid === "function" ? process.getuid() : "unknown";
      throw new Error(
        `Permission denied reading ${resolved} as uid=${uid} (verify HOST_UID/HOST_GID matches 0600 file owner)`,
        { cause: err },
      );
    }
    throw err;
  }
}

export function validateNasEnv(env) {
  const errors = [];
  for (const key of REQUIRED_NAS_KEYS) {
    const val = typeof env[key] === "string" ? env[key].trim() : "";
    if (!val) {
      errors.push(`Missing required NAS variable ${key}`);
      continue;
    }
    if (key !== "NAKAMA_BIND_HOST") {
      if (DEV_DEFAULT_SECRETS.has(val.toLowerCase())) {
        errors.push(`Variable ${key} must not use a dev-default credential`);
      } else if (PLACEHOLDER_PREFIX_RE.test(val)) {
        errors.push(`Variable ${key} still contains a template placeholder`);
      }
    }
  }
  const pgPass =
    typeof env.POSTGRES_PASSWORD === "string"
      ? env.POSTGRES_PASSWORD.trim()
      : "";
  if (pgPass && UNSAFE_URI_PASSWORD_RE.test(pgPass)) {
    errors.push(
      "POSTGRES_PASSWORD contains URL-reserved or whitespace characters (@:/?#% or spaces) unsafe for Compose DB URI interpolation",
    );
  }
  if (errors.length > 0) {
    throw new Error(`NAS env validation failed: ${errors.join("; ")}`);
  }
  return { ok: true, checkedKeys: REQUIRED_NAS_KEYS.length };
}

export async function verifyStudioEndpoint(
  studioUrl,
  timeoutMs = 10_000,
  options = {},
) {
  const base = normalizeNakamaHttpUrl(studioUrl, "STUDIO_URL");

  async function fetchChecked(urlPath, expectJson = false) {
    let res;
    try {
      res = await fetch(`${base}${urlPath}`, {
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      if (err?.name === "TimeoutError") {
        throw new Error(
          `Studio request ${urlPath} timed out after ${timeoutMs}ms at ${base}`,
          { cause: err },
        );
      }
      throw new Error(
        `Studio request ${urlPath} failed at ${base} (${err?.message || err})`,
        { cause: err },
      );
    }
    const text = await res.text();
    if (res.status !== 200) {
      throw new Error(
        `Studio ${urlPath} returned HTTP ${res.status} at ${base}: ${text.slice(0, 200)}`,
      );
    }
    if (!expectJson) return { status: res.status, text, headers: res.headers };
    try {
      return {
        status: res.status,
        json: JSON.parse(text),
        headers: res.headers,
      };
    } catch (err) {
      throw new Error(`Studio ${urlPath} returned invalid JSON at ${base}`, {
        cause: err,
      });
    }
  }

  const rootRes = await fetchChecked("/", false);
  if (!/<(?:!doctype\s+html|html)\b/i.test(rootRes.text)) {
    throw new Error(`Studio GET / at ${base} did not return HTML UI`);
  }

  const expectStagedPacks = options.expectStudioStagedPacks ?? null;
  const healthPath =
    expectStagedPacks !== null ? "/api/health?detail=1" : "/api/health";
  const healthRes = await fetchChecked(healthPath, true);
  if (
    healthRes.json?.ok !== true ||
    healthRes.json?.service !== "multi-tcg-pack-studio"
  ) {
    throw new Error(
      `Studio GET ${healthPath} returned unexpected payload at ${base}`,
    );
  }
  const stagedPacksCount =
    typeof healthRes.json?.stagedPacksCount === "number"
      ? healthRes.json.stagedPacksCount
      : null;
  if (expectStagedPacks !== null) {
    if (stagedPacksCount === null || stagedPacksCount < expectStagedPacks) {
      throw new Error(
        `Studio GET /api/health?detail=1 reported stagedPacksCount=${String(stagedPacksCount)}; expected >= ${expectStagedPacks}`,
      );
    }
  }

  const nakamaRes = await fetchChecked("/api/nakama/status", true);
  if (nakamaRes.json?.online !== true) {
    const reason =
      typeof nakamaRes.json?.error === "string" && nakamaRes.json.error.trim()
        ? `: ${nakamaRes.json.error.trim()}`
        : "";
    throw new Error(
      `Studio GET /api/nakama/status reported Nakama offline at ${base}${reason}`,
    );
  }

  let metricsChecked = false;
  if (options.checkMetrics === true) {
    const metricsRes = await fetchChecked("/api/nakama/metrics", false);
    const contentType = String(
      metricsRes.headers.get("content-type") || "",
    ).toLowerCase();
    if (!contentType.includes("text/plain")) {
      throw new Error(
        `Studio GET /api/nakama/metrics returned unexpected Content-Type "${contentType}" at ${base}`,
      );
    }
    if (!metricsRes.text.includes("# TYPE tcg_active_matches gauge")) {
      throw new Error(
        `Studio GET /api/nakama/metrics missing expected Prometheus metric "# TYPE tcg_active_matches gauge" at ${base}`,
      );
    }
    if (
      typeof options.redactCheckSecret === "string" &&
      options.redactCheckSecret.length >= 6 &&
      metricsRes.text.includes(options.redactCheckSecret)
    ) {
      throw new Error(
        `Studio GET /api/nakama/metrics reflected a secret credential at ${base}`,
      );
    }
    metricsChecked = true;
  }

  return {
    ok: true,
    studioUrl: base,
    service: healthRes.json.service,
    nakamaOnline: true,
    packCount: Array.isArray(nakamaRes.json?.packs)
      ? nakamaRes.json.packs.length
      : null,
    stagedPacksCount,
    metricsChecked,
  };
}

export async function verifyNakamaHealth(env = process.env, options = {}) {
  const config = resolveSmokeConfig(env);
  const expectPacks = options.expectPacks ?? null;
  const expectPackIds = Array.isArray(options.expectPackIds)
    ? options.expectPackIds
    : null;
  const expectZeroSkipped = options.expectZeroSkipped === true;
  const maxReplaySaveFailures = options.maxReplaySaveFailures ?? null;
  const maxSeriesReportFailures = options.maxSeriesReportFailures ?? null;
  const checkMetrics = options.checkMetrics === true;

  const token = await withStartupRetry(
    () => authDevice("verify-deploy-health-probe", config),
    "authDevice(health-probe)",
  );
  const health = await withStartupRetry(
    () => rpc(token, "tcg_health", {}, config),
    "tcg_health",
  );
  if (!health || health.ok !== true || !health.value) {
    throw new Error(
      `Nakama tcg_health returned non-ok payload at ${config.httpBase}`,
    );
  }
  const packCount = health.value.packCount;
  const minPacks = expectPacks ?? (expectPackIds ? expectPackIds.length : 1);
  if (typeof packCount !== "number" || packCount < minPacks) {
    throw new Error(
      `Nakama tcg_health expected at least ${minPacks} pack(s), got ${String(packCount)}`,
    );
  }
  const packs = Array.isArray(health.value.packs) ? health.value.packs : [];
  if (expectPackIds && expectPackIds.length > 0) {
    const loadedIds = new Set();
    for (const entry of packs) {
      const rawId =
        typeof entry === "string"
          ? entry
          : typeof entry?.packId === "string"
            ? entry.packId
            : "";
      if (!rawId) continue;
      loadedIds.add(rawId);
      const atIdx = rawId.indexOf("@");
      if (atIdx > 0) loadedIds.add(rawId.slice(0, atIdx));
    }
    const missingPackIds = expectPackIds.filter((id) => !loadedIds.has(id));
    if (missingPackIds.length > 0) {
      throw new Error(
        `Nakama tcg_health missing expected pack(s): ${missingPackIds.join(", ")}`,
      );
    }
  }
  const skipped = health.value.skippedPackCount;
  if (typeof skipped === "number") {
    if (skipped !== 0) {
      throw new Error(
        `Nakama tcg_health reported ${skipped} skipped pack(s); expected 0`,
      );
    }
  } else if (expectZeroSkipped) {
    throw new Error(
      "Nakama tcg_health omitted numeric skippedPackCount while --expect-zero-skipped was requested",
    );
  }

  const metricsObj =
    health.value.metrics && typeof health.value.metrics === "object"
      ? health.value.metrics
      : null;
  if (maxReplaySaveFailures !== null) {
    const val = metricsObj?.replaySaveFailures;
    if (typeof val !== "number" || val > maxReplaySaveFailures) {
      throw new Error(
        `Nakama tcg_health.metrics.replaySaveFailures=${String(val)} exceeded max ${maxReplaySaveFailures}`,
      );
    }
  }
  if (maxSeriesReportFailures !== null) {
    const val = metricsObj?.seriesReportFailures;
    if (typeof val !== "number" || val > maxSeriesReportFailures) {
      throw new Error(
        `Nakama tcg_health.metrics.seriesReportFailures=${String(val)} exceeded max ${maxSeriesReportFailures}`,
      );
    }
  }

  let metricsChecked = false;
  if (checkMetrics) {
    const res = await fetch(`${config.httpBase}/v2/rpc/tcg_metrics`, {
      signal: AbortSignal.timeout(config.httpTimeoutMs),
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify("{}"),
    });
    const raw = await res.text();
    if (res.status !== 200) {
      throw new Error(
        `Nakama tcg_metrics RPC HTTP ${res.status} at ${config.httpBase}: ${raw}`,
      );
    }
    let promText = raw;
    try {
      const parsed = JSON.parse(raw);
      if (typeof parsed?.payload === "string") promText = parsed.payload;
    } catch {
      /* raw Prometheus text */
    }
    if (!promText.includes("# TYPE tcg_active_matches gauge")) {
      throw new Error(
        `Nakama tcg_metrics at ${config.httpBase} missing "# TYPE tcg_active_matches gauge"`,
      );
    }
    metricsChecked = true;
  }

  return {
    ok: true,
    httpBase: config.httpBase,
    packCount,
    skippedPackCount: typeof skipped === "number" ? skipped : null,
    packs,
    ...(expectPackIds ? { expectedPackIds: expectPackIds } : {}),
    metricsChecked,
  };
}

export async function verifyNakamaPromEndpoint(
  promUrl,
  timeoutMs = 10_000,
  redactSecret = null,
) {
  const url = normalizeNakamaHttpUrl(promUrl, "--nakama-prom-url");
  let res;
  try {
    res = await fetch(url, {
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    if (err?.name === "TimeoutError") {
      throw new Error(
        `Nakama Prometheus request timed out after ${timeoutMs}ms at ${url}`,
        { cause: err },
      );
    }
    throw new Error(
      `Nakama Prometheus request failed at ${url} (${err?.message || err})`,
      { cause: err },
    );
  }
  const text = await res.text();
  if (res.status !== 200) {
    throw new Error(
      `Nakama Prometheus endpoint returned HTTP ${res.status} at ${url}: ${text.slice(0, 200)}`,
    );
  }
  if (!text.includes("process_resident_memory_bytes")) {
    throw new Error(
      `Nakama Prometheus endpoint missing "process_resident_memory_bytes" at ${url}`,
    );
  }
  if (
    typeof redactSecret === "string" &&
    redactSecret.length >= 6 &&
    text.includes(redactSecret)
  ) {
    throw new Error(
      `Nakama Prometheus endpoint reflected a secret credential at ${url}`,
    );
  }
  return { ok: true, promUrl: url };
}

export function deriveNakamaHttpUrlFromBindEnv(env = {}) {
  const explicit =
    typeof env.NAKAMA_HTTP_URL === "string" ? env.NAKAMA_HTTP_URL.trim() : "";
  if (explicit) return explicit;
  const rawHost =
    typeof env.NAKAMA_BIND_HOST === "string" ? env.NAKAMA_BIND_HOST.trim() : "";
  if (!rawHost) return undefined;
  let host = rawHost;
  if (host === "0.0.0.0" || host === "::" || host === "[::]") {
    host = "127.0.0.1";
  } else if (host.includes(":") && !host.startsWith("[")) {
    host = `[${host}]`;
  }
  const rawPort =
    typeof env.NAKAMA_HTTP_PORT === "string" && env.NAKAMA_HTTP_PORT.trim()
      ? env.NAKAMA_HTTP_PORT.trim()
      : "7350";
  const port = Number(rawPort);
  if (
    !/^\d+$/.test(rawPort) ||
    !Number.isSafeInteger(port) ||
    port < 1 ||
    port > 65535
  ) {
    throw new Error(
      `Invalid NAKAMA_HTTP_PORT "${rawPort}": expected integer port 1..65535`,
    );
  }
  return `http://${host}:${port}`;
}

export async function runVerifyDeploy(options = {}) {
  const root = path.resolve(options.root || DEFAULT_ROOT);
  const baseEnv = options.env || process.env;
  const fileEnv = options.envFile ? loadEnvFileSafe(options.envFile, root) : {};
  const mergedEnv = { ...fileEnv };
  for (const [k, v] of Object.entries(baseEnv)) {
    if (v === undefined || v === null) continue;
    // Do not let empty Compose `${VAR:-}` placeholders erase values loaded from `--env-file`.
    if (
      String(v).length === 0 &&
      typeof mergedEnv[k] === "string" &&
      mergedEnv[k].length > 0
    ) {
      continue;
    }
    mergedEnv[k] = v;
  }
  if (
    typeof mergedEnv.NAKAMA_HTTP_URL !== "string" ||
    !mergedEnv.NAKAMA_HTTP_URL.trim()
  ) {
    const derivedHttpUrl = deriveNakamaHttpUrlFromBindEnv(mergedEnv);
    if (derivedHttpUrl) {
      mergedEnv.NAKAMA_HTTP_URL = derivedHttpUrl;
    }
  }

  const shouldCheckEnv =
    Boolean(options.envFile) || options.requireNonDefaultEnv === true;
  const envResult = shouldCheckEnv ? validateNasEnv(mergedEnv) : null;

  let nakamaSmoke = null;
  let nakamaHealth = null;
  if (!options.skipNakamaSmoke) {
    const healthOpts = {
      expectPacks: options.expectPacks ?? null,
      expectPackIds: options.expectPackIds ?? null,
      expectZeroSkipped: options.expectZeroSkipped === true,
      maxReplaySaveFailures: options.maxReplaySaveFailures ?? null,
      maxSeriesReportFailures: options.maxSeriesReportFailures ?? null,
      checkMetrics: options.checkMetrics === true,
    };
    if (options.healthOnly) {
      nakamaHealth = await verifyNakamaHealth(mergedEnv, healthOpts);
    } else {
      try {
        await runNakamaSmoke(mergedEnv);
        nakamaSmoke = { ok: true };
      } finally {
        closeActiveSockets();
      }
      if (options.expectPacks !== null && options.expectPacks !== undefined) {
        nakamaHealth = await verifyNakamaHealth(mergedEnv, healthOpts);
      } else if (
        options.expectZeroSkipped === true ||
        (options.expectPackIds && options.expectPackIds.length > 0) ||
        (options.maxReplaySaveFailures !== null &&
          options.maxReplaySaveFailures !== undefined) ||
        (options.maxSeriesReportFailures !== null &&
          options.maxSeriesReportFailures !== undefined) ||
        options.checkMetrics === true
      ) {
        nakamaHealth = await verifyNakamaHealth(mergedEnv, healthOpts);
      }
    }
  }

  let studio = null;
  const rawStudioUrl =
    typeof mergedEnv.STUDIO_URL === "string" ? mergedEnv.STUDIO_URL.trim() : "";
  if (rawStudioUrl && !options.skipStudio) {
    const studioTimeoutMs = resolvePositiveTimeoutMs(
      mergedEnv.STUDIO_TIMEOUT_MS ?? mergedEnv.NAKAMA_HTTP_TIMEOUT_MS,
      10_000,
      "STUDIO_TIMEOUT_MS",
    );
    studio = await verifyStudioEndpoint(rawStudioUrl, studioTimeoutMs, {
      expectStudioStagedPacks: options.expectStudioStagedPacks ?? null,
      checkMetrics: options.checkMetrics === true,
      redactCheckSecret: mergedEnv.NAKAMA_SERVER_KEY,
    });
  }

  let nakamaProm = null;
  const rawPromUrl =
    typeof options.nakamaPromUrl === "string" && options.nakamaPromUrl.trim()
      ? options.nakamaPromUrl.trim()
      : typeof mergedEnv.NAKAMA_PROM_URL === "string" &&
          mergedEnv.NAKAMA_PROM_URL.trim()
        ? mergedEnv.NAKAMA_PROM_URL.trim()
        : null;
  if (rawPromUrl) {
    const promTimeoutMs = resolvePositiveTimeoutMs(
      mergedEnv.NAKAMA_HTTP_TIMEOUT_MS,
      10_000,
      "NAKAMA_HTTP_TIMEOUT_MS",
    );
    nakamaProm = await verifyNakamaPromEndpoint(
      rawPromUrl,
      promTimeoutMs,
      mergedEnv.NAKAMA_SERVER_KEY,
    );
  }

  let backupHealth = null;
  if (
    options.maxBackupAgeHours !== null &&
    options.maxBackupAgeHours !== undefined
  ) {
    const { verifyBackupHealth } = await import("./nas-backup.mjs");
    const envBackupDir =
      typeof mergedEnv.NAS_BACKUP_DIR === "string" &&
      mergedEnv.NAS_BACKUP_DIR.trim()
        ? mergedEnv.NAS_BACKUP_DIR.trim()
        : null;
    backupHealth = verifyBackupHealth({
      root,
      backupDir: options.backupDir || envBackupDir || "backups",
      maxAgeHours: options.maxBackupAgeHours,
      ...(options.nowFn ? { nowFn: options.nowFn } : {}),
    });
  }

  if (
    !envResult &&
    !nakamaSmoke &&
    !nakamaHealth &&
    !nakamaProm &&
    !studio &&
    !backupHealth
  ) {
    throw new Error(
      "Nothing selected to verify: enable Nakama smoke/health, pass --nakama-prom-url, set STUDIO_URL, pass --max-backup-age-hours, or pass --env-file / --require-non-default-env",
    );
  }

  return {
    schema: "tcg-ops-report-1",
    ok: true,
    envChecked: envResult,
    nakamaSmoke,
    nakamaHealth,
    nakamaProm,
    studio,
    backupHealth,
  };
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

function emitVerifyJsonError(jsonEnabled, code, err) {
  const message = String(err?.message || err);
  console.error(`${code}: ${message}`);
  if (jsonEnabled) {
    console.log(
      JSON.stringify({
        schema: "tcg-ops-report-1",
        ok: false,
        code,
        error: message,
      }),
    );
  }
}

async function main() {
  const rawArgv = process.argv.slice(2);
  const wantJson = rawArgv.includes("--json");
  let opts;
  try {
    opts = parseVerifyArgs(rawArgv);
  } catch (err) {
    emitVerifyJsonError(wantJson, "VERIFY_DEPLOY_CLI_ERROR", err);
    process.exit(2);
  }
  if (opts.help) {
    console.log(
      "Usage: node scripts/verify-deploy.mjs [--env-file <path>] [--require-non-default-env] [--health-only] [--expect-packs <n>] [--expect-pack-ids <csv>] [--expect-zero-skipped] [--check-metrics] [--nakama-prom-url <url>] [--max-replay-save-failures <n>] [--max-series-report-failures <n>] [--expect-studio-staged-packs <n>] [--max-backup-age-hours <n>] [--backup-dir <dir>] [--skip-nakama-smoke] [--skip-studio] [--json] [--help]\n" +
        "Validates non-default NAS secrets, checks Nakama health/pack IDs/metrics or runs scripts/nakama-smoke.mjs, probes Prometheus metrics, checks backup freshness, and probes STUDIO_URL when set.",
    );
    process.exit(0);
  }
  try {
    const report = await runVerifyDeploy(opts);
    if (opts.json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      if (report.envChecked) {
        console.log(
          `✔ NAS env validated (${report.envChecked.checkedKeys} required vars non-default)`,
        );
      }
      if (report.nakamaSmoke) {
        console.log("✔ Live Nakama smoke suite passed");
      }
      if (report.nakamaHealth) {
        console.log(
          `✔ Nakama tcg_health verified (packs=${report.nakamaHealth.packCount}, skipped=${report.nakamaHealth.skippedPackCount ?? "n/a"})`,
        );
      }
      if (report.nakamaProm) {
        console.log(
          `✔ Nakama Prometheus verified at ${report.nakamaProm.promUrl}`,
        );
      }
      if (report.studio) {
        console.log(
          `✔ Pack Studio verified at ${report.studio.studioUrl} (nakamaOnline=true)`,
        );
      }
      if (report.backupHealth) {
        console.log(
          `✔ Backup verified: ${report.backupHealth.latest} (age=${report.backupHealth.ageHours}h <= ${report.backupHealth.maxAgeHours}h)`,
        );
      }
    }
  } catch (err) {
    emitVerifyJsonError(opts.json, "VERIFY_DEPLOY_FAILED", err);
    process.exitCode = 1;
  }
}

if (isMain) {
  main().catch((err) => {
    console.error(`VERIFY_DEPLOY_FAILED: ${err?.message || err}`);
    process.exitCode = 1;
  });
}
