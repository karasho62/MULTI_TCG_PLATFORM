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
    expectZeroSkipped: false,
    maxBackupAgeHours: null,
    backupDir: "backups",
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
    else if (arg === "--max-backup-age-hours") {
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
    opts.maxBackupAgeHours !== null &&
    (!Number.isFinite(opts.maxBackupAgeHours) || opts.maxBackupAgeHours <= 0)
  ) {
    throw new Error("--max-backup-age-hours must be a positive number > 0");
  }
  return opts;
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
  return parseEnvFileText(fs.readFileSync(resolved, "utf8"));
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

export async function verifyStudioEndpoint(studioUrl, timeoutMs = 10_000) {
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
    if (!expectJson) return { status: res.status, text };
    try {
      return { status: res.status, json: JSON.parse(text) };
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

  const healthRes = await fetchChecked("/api/health", true);
  if (
    healthRes.json?.ok !== true ||
    healthRes.json?.service !== "multi-tcg-pack-studio"
  ) {
    throw new Error(
      `Studio GET /api/health returned unexpected payload at ${base}`,
    );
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

  return {
    ok: true,
    studioUrl: base,
    service: healthRes.json.service,
    nakamaOnline: true,
    packCount: Array.isArray(nakamaRes.json?.packs)
      ? nakamaRes.json.packs.length
      : null,
  };
}

export async function verifyNakamaHealth(env = process.env, options = {}) {
  const config = resolveSmokeConfig(env);
  const expectPacks = options.expectPacks ?? null;
  const expectZeroSkipped = options.expectZeroSkipped === true;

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
  const minPacks = expectPacks ?? 1;
  if (typeof packCount !== "number" || packCount < minPacks) {
    throw new Error(
      `Nakama tcg_health expected at least ${minPacks} pack(s), got ${String(packCount)}`,
    );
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

  return {
    ok: true,
    httpBase: config.httpBase,
    packCount,
    skippedPackCount: typeof skipped === "number" ? skipped : null,
    packs: Array.isArray(health.value.packs) ? health.value.packs : [],
  };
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
    if (options.healthOnly) {
      nakamaHealth = await verifyNakamaHealth(mergedEnv, {
        expectPacks: options.expectPacks ?? null,
        expectZeroSkipped: options.expectZeroSkipped === true,
      });
    } else {
      try {
        await runNakamaSmoke(mergedEnv);
        nakamaSmoke = { ok: true };
      } finally {
        closeActiveSockets();
      }
      if (options.expectPacks !== null && options.expectPacks !== undefined) {
        nakamaHealth = await verifyNakamaHealth(mergedEnv, {
          expectPacks: options.expectPacks,
          expectZeroSkipped: options.expectZeroSkipped === true,
        });
      } else if (options.expectZeroSkipped === true) {
        nakamaHealth = await verifyNakamaHealth(mergedEnv, {
          expectZeroSkipped: true,
        });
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
    studio = await verifyStudioEndpoint(rawStudioUrl, studioTimeoutMs);
  }

  let backupHealth = null;
  if (
    options.maxBackupAgeHours !== null &&
    options.maxBackupAgeHours !== undefined
  ) {
    const { verifyBackupHealth } = await import("./nas-backup.mjs");
    backupHealth = verifyBackupHealth({
      root,
      backupDir: options.backupDir || "backups",
      maxAgeHours: options.maxBackupAgeHours,
      ...(options.nowFn ? { nowFn: options.nowFn } : {}),
    });
  }

  if (!envResult && !nakamaSmoke && !nakamaHealth && !studio && !backupHealth) {
    throw new Error(
      "Nothing selected to verify: enable Nakama smoke/health, set STUDIO_URL, pass --max-backup-age-hours, or pass --env-file / --require-non-default-env",
    );
  }

  return {
    ok: true,
    envChecked: envResult,
    nakamaSmoke,
    nakamaHealth,
    studio,
    backupHealth,
  };
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

async function main() {
  let opts;
  try {
    opts = parseVerifyArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`VERIFY_DEPLOY_CLI_ERROR: ${err?.message || err}`);
    process.exit(2);
  }
  if (opts.help) {
    console.log(
      "Usage: node scripts/verify-deploy.mjs [--env-file <path>] [--require-non-default-env] [--health-only] [--expect-packs <n>] [--expect-zero-skipped] [--max-backup-age-hours <n>] [--backup-dir <dir>] [--skip-nakama-smoke] [--skip-studio] [--json] [--help]\n" +
        "Validates non-default NAS secrets, checks Nakama health/pack counts or runs scripts/nakama-smoke.mjs, checks backup freshness, and probes STUDIO_URL when set.",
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
    console.error(`VERIFY_DEPLOY_FAILED: ${err?.message || err}`);
    process.exitCode = 1;
  }
}

if (isMain) {
  main().catch((err) => {
    console.error(`VERIFY_DEPLOY_FAILED: ${err?.message || err}`);
    process.exitCode = 1;
  });
}
