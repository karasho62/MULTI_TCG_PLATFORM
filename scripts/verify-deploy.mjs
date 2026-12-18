#!/usr/bin/env node
/**
 * Post-deploy and pre-boot verification script for live Nakama + optional
 * containerized Pack Studio deployments. Strictly IP-free and zero-secret.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  closeActiveSockets,
  main as runNakamaSmoke,
  normalizeNakamaHttpUrl,
  resolvePositiveTimeoutMs,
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
    skipStudio: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") opts.help = true;
    else if (arg === "--json") opts.json = true;
    else if (arg === "--require-non-default-env")
      opts.requireNonDefaultEnv = true;
    else if (arg === "--skip-nakama-smoke") opts.skipNakamaSmoke = true;
    else if (arg === "--skip-studio") opts.skipStudio = true;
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

export async function runVerifyDeploy(options = {}) {
  const root = path.resolve(options.root || DEFAULT_ROOT);
  const baseEnv = options.env || process.env;
  const fileEnv = options.envFile ? loadEnvFileSafe(options.envFile, root) : {};
  const mergedEnv = { ...fileEnv, ...baseEnv };

  const shouldCheckEnv =
    Boolean(options.envFile) || options.requireNonDefaultEnv === true;
  const envResult = shouldCheckEnv ? validateNasEnv(mergedEnv) : null;

  let nakamaSmoke = null;
  if (!options.skipNakamaSmoke) {
    try {
      await runNakamaSmoke(mergedEnv);
      nakamaSmoke = { ok: true };
    } finally {
      closeActiveSockets();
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

  if (!envResult && !nakamaSmoke && !studio) {
    throw new Error(
      "Nothing selected to verify: enable Nakama smoke, set STUDIO_URL, or pass --env-file / --require-non-default-env",
    );
  }

  return {
    ok: true,
    envChecked: envResult,
    nakamaSmoke,
    studio,
  };
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  let opts;
  try {
    opts = parseVerifyArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`VERIFY_DEPLOY_CLI_ERROR: ${err?.message || err}`);
    process.exit(2);
  }
  if (opts.help) {
    console.log(
      "Usage: node scripts/verify-deploy.mjs [--env-file <path>] [--require-non-default-env] [--skip-nakama-smoke] [--skip-studio] [--json] [--help]\n" +
        "Validates non-default NAS secrets, runs scripts/nakama-smoke.mjs against NAKAMA_HTTP_URL, and probes STUDIO_URL when set.",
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
      if (report.studio) {
        console.log(
          `✔ Pack Studio verified at ${report.studio.studioUrl} (nakamaOnline=true)`,
        );
      }
    }
  } catch (err) {
    console.error(`VERIFY_DEPLOY_FAILED: ${err?.message || err}`);
    process.exitCode = 1;
  }
}
