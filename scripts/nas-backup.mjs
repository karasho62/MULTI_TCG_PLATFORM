#!/usr/bin/env node
/**
 * Automated Postgres backup, SHA-256 verification, restore, listing, and pruning
 * for Nakama Docker NAS deployments (`nakama_data` Postgres database).
 */
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);

const DEFAULT_COMPOSE_FILES = ["docker-compose.yml", "docker-compose.nas.yml"];
const BACKUP_FILE_RE = /^[A-Za-z0-9._-]+\.dump$/;
const SHA256_LINE_RE = /^([a-f0-9]{64})(?:\s+\*?(.+))?$/i;

function assertSafePathNoSymlinks(targetPath, rootDir) {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedTarget = path.resolve(resolvedRoot, targetPath);
  if (
    resolvedTarget !== resolvedRoot &&
    !resolvedTarget.startsWith(resolvedRoot + path.sep)
  ) {
    throw new Error(
      `Path escapes workspace boundary (${resolvedRoot}): ${resolvedTarget}`,
    );
  }
  const rel = path.relative(resolvedRoot, resolvedTarget);
  if (!rel) return resolvedTarget;
  let cur = resolvedRoot;
  for (const part of rel.split(path.sep)) {
    cur = path.join(cur, part);
    const stat = fs.lstatSync(cur, { throwIfNoEntry: false });
    if (stat?.isSymbolicLink()) {
      throw new Error(`Symlink is not allowed in backup path: ${cur}`);
    }
  }
  return resolvedTarget;
}

function assertSafeDumpTarget(filePath, rootDir) {
  const resolved = path.resolve(rootDir, filePath);
  const base = path.basename(resolved);
  if (!BACKUP_FILE_RE.test(base)) {
    throw new Error(`Invalid backup filename "${base}": expected *.dump`);
  }
  const parentStat = fs.lstatSync(path.dirname(resolved), {
    throwIfNoEntry: false,
  });
  if (parentStat?.isSymbolicLink()) {
    throw new Error(
      `Backup parent directory must not be a symlink: ${path.dirname(resolved)}`,
    );
  }
  const stat = fs.lstatSync(resolved, { throwIfNoEntry: false });
  if (stat?.isSymbolicLink()) {
    throw new Error(`Backup file must not be a symlink: ${resolved}`);
  }
  return resolved;
}

function wrapPermissionError(err, targetPath) {
  if (err?.code === "EACCES" || err?.code === "EPERM") {
    const uid =
      typeof process.getuid === "function" ? process.getuid() : "unknown";
    return new Error(
      `Permission denied accessing ${targetPath} as uid=${uid} (verify HOST_UID/HOST_GID matches 0700/0600 backup owner)`,
      { cause: err },
    );
  }
  return err;
}

function sha256File(filePath) {
  const hash = crypto.createHash("sha256");
  let fd;
  try {
    fd = fs.openSync(filePath, "r");
  } catch (err) {
    throw wrapPermissionError(err, filePath);
  }
  const buf = Buffer.allocUnsafe(64 * 1024);
  try {
    let bytesRead = 0;
    while ((bytesRead = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
      hash.update(buf.subarray(0, bytesRead));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest("hex");
}

function formatTimestamp(date) {
  const pad = (n, len = 2) => String(n).padStart(len, "0");
  return (
    `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}-` +
    `${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}-` +
    `${pad(date.getUTCMilliseconds(), 3)}`
  );
}

function defaultExec(cmd, args, options = {}) {
  return spawnSync(cmd, args, {
    encoding: "utf8",
    ...options,
  });
}

function buildComposeBaseArgs(options = {}) {
  const args = ["compose"];
  if (options.project) {
    args.push("-p", options.project);
  }
  if (options.envFile) {
    args.push("--env-file", options.envFile);
  }
  const composeFiles =
    Array.isArray(options.composeFiles) && options.composeFiles.length > 0
      ? options.composeFiles
      : DEFAULT_COMPOSE_FILES;
  for (const file of composeFiles) {
    args.push("-f", file);
  }
  return args;
}

function readNamedValue(argv, idx, flag) {
  const val = argv[idx + 1];
  if (!val || val.startsWith("-")) {
    throw new Error(`Missing value for ${flag}`);
  }
  return val;
}

export function parseBackupArgs(argv) {
  const opts = {
    help: false,
    json: false,
    subcommand: null,
    backupDir: "backups",
    project: null,
    envFile: null,
    composeFiles: [],
    file: null,
    keep: 7,
    maxAgeHours: 24,
    verifySha256: true,
    skipVerify: false,
    expectPacks: null,
  };
  const positionals = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") opts.help = true;
    else if (arg === "--json") opts.json = true;
    else if (arg === "--skip-verify") opts.skipVerify = true;
    else if (arg === "--no-verify-sha256") opts.verifySha256 = false;
    else if (arg === "--max-age-hours") {
      opts.maxAgeHours = Number(readNamedValue(argv, i++, arg));
    } else if (arg.startsWith("--max-age-hours=")) {
      opts.maxAgeHours = Number(arg.slice(16));
    } else if (arg === "--backup-dir") {
      opts.backupDir = readNamedValue(argv, i++, arg);
    } else if (arg.startsWith("--backup-dir=")) {
      opts.backupDir = arg.slice(13);
      if (!opts.backupDir) throw new Error("Missing value for --backup-dir");
    } else if (arg === "--env-file") {
      opts.envFile = readNamedValue(argv, i++, arg);
    } else if (arg.startsWith("--env-file=")) {
      opts.envFile = arg.slice(11);
      if (!opts.envFile) throw new Error("Missing value for --env-file");
    } else if (arg === "--project" || arg === "-p") {
      opts.project = readNamedValue(argv, i++, arg);
    } else if (arg.startsWith("--project=")) {
      opts.project = arg.slice(10);
      if (!opts.project) throw new Error("Missing value for --project");
    } else if (arg === "--compose-file" || arg === "-f") {
      opts.composeFiles.push(readNamedValue(argv, i++, arg));
    } else if (arg.startsWith("--compose-file=")) {
      const val = arg.slice(15);
      if (!val) throw new Error("Missing value for --compose-file");
      opts.composeFiles.push(val);
    } else if (arg === "--file") {
      opts.file = readNamedValue(argv, i++, arg);
    } else if (arg.startsWith("--file=")) {
      opts.file = arg.slice(7);
      if (!opts.file) throw new Error("Missing value for --file");
    } else if (arg === "--keep") {
      opts.keep = Number(readNamedValue(argv, i++, arg));
    } else if (arg.startsWith("--keep=")) {
      opts.keep = Number(arg.slice(7));
    } else if (arg === "--expect-packs") {
      opts.expectPacks = Number(readNamedValue(argv, i++, arg));
    } else if (arg.startsWith("--expect-packs=")) {
      opts.expectPacks = Number(arg.slice(15));
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown argument: ${arg}`);
    } else {
      positionals.push(arg);
    }
  }
  if (!opts.help) {
    if (positionals.length === 0) {
      throw new Error(
        "Missing subcommand: expected backup, restore, list, prune, or verify",
      );
    }
    const sub = positionals[0];
    if (!["backup", "restore", "list", "prune", "verify"].includes(sub)) {
      throw new Error(`Unknown subcommand "${sub}"`);
    }
    opts.subcommand = sub;
    if (sub === "restore" && !opts.file && positionals[1]) {
      opts.file = positionals[1];
    } else if (positionals.length > 1) {
      throw new Error(`Unexpected positional argument "${positionals[1]}"`);
    }
    if (!Number.isSafeInteger(opts.keep) || opts.keep < 1) {
      throw new Error("--keep must be a positive integer >= 1");
    }
    if (!Number.isFinite(opts.maxAgeHours) || opts.maxAgeHours <= 0) {
      throw new Error("--max-age-hours must be a positive number > 0");
    }
    if (
      opts.expectPacks !== null &&
      (!Number.isSafeInteger(opts.expectPacks) || opts.expectPacks < 1)
    ) {
      throw new Error("--expect-packs must be a positive integer >= 1");
    }
  }
  return opts;
}

export function verifyBackupChecksum(dumpPath, rootDir = DEFAULT_ROOT) {
  const resolvedDump = assertSafeDumpTarget(dumpPath, rootDir);
  const dumpStat = fs.lstatSync(resolvedDump, { throwIfNoEntry: false });
  if (!dumpStat || !dumpStat.isFile()) {
    throw new Error(`Backup dump not found: ${resolvedDump}`);
  }
  const shaPath = `${resolvedDump}.sha256`;
  const shaStat = fs.lstatSync(shaPath, { throwIfNoEntry: false });
  if (shaStat?.isSymbolicLink()) {
    throw new Error(`Checksum file must not be a symlink: ${shaPath}`);
  }
  if (!shaStat || !shaStat.isFile()) {
    throw new Error(`Missing checksum file: ${shaPath}`);
  }
  let raw;
  try {
    raw = fs.readFileSync(shaPath, "utf8").trim();
  } catch (err) {
    throw wrapPermissionError(err, shaPath);
  }
  const match = raw.match(SHA256_LINE_RE);
  if (!match) {
    throw new Error(`Malformed SHA-256 checksum file: ${shaPath}`);
  }
  const expected = match[1].toLowerCase();
  const actual = sha256File(resolvedDump);
  if (actual !== expected) {
    throw new Error(
      `SHA-256 mismatch for ${path.basename(resolvedDump)}: expected ${expected}, got ${actual}`,
    );
  }
  return { dumpPath: resolvedDump, shaPath, sha256: actual };
}

export function listBackups(options = {}) {
  const root = path.resolve(options.root || DEFAULT_ROOT);
  const backupDir = assertSafePathNoSymlinks(
    options.backupDir || "backups",
    root,
  );
  const dirStat = fs.lstatSync(backupDir, { throwIfNoEntry: false });
  if (!dirStat) return { backupDir, backups: [] };
  if (!dirStat.isDirectory()) {
    throw new Error(`Backup path is not a directory: ${backupDir}`);
  }
  let entries;
  try {
    entries = fs
      .readdirSync(backupDir)
      .filter((name) => !name.startsWith(".") && BACKUP_FILE_RE.test(name));
  } catch (err) {
    throw wrapPermissionError(err, backupDir);
  }
  const backups = [];
  for (const name of entries) {
    const abs = path.join(backupDir, name);
    const stat = fs.lstatSync(abs, { throwIfNoEntry: false });
    if (!stat || stat.isSymbolicLink() || !stat.isFile()) continue;
    const shaStat = fs.lstatSync(`${abs}.sha256`, { throwIfNoEntry: false });
    backups.push({
      name,
      path: abs,
      sizeBytes: stat.size,
      mtimeMs: stat.mtimeMs,
      mtimeIso: new Date(stat.mtimeMs).toISOString(),
      hasSha256: Boolean(
        shaStat && !shaStat.isSymbolicLink() && shaStat.isFile(),
      ),
    });
  }
  backups.sort((a, b) => b.mtimeMs - a.mtimeMs || b.name.localeCompare(a.name));
  return { backupDir, backups };
}

export function verifyBackupHealth(options = {}) {
  const root = path.resolve(options.root || DEFAULT_ROOT);
  const maxAgeHours = options.maxAgeHours ?? 24;
  if (!Number.isFinite(maxAgeHours) || maxAgeHours <= 0) {
    throw new Error("--max-age-hours must be a positive number > 0");
  }
  const verifySha256 = options.verifySha256 !== false;
  const nowMs = (options.nowFn ? options.nowFn() : new Date()).getTime();
  const { backupDir, backups } = listBackups({ ...options, root });
  if (backups.length === 0) {
    throw new Error(`No backups found in ${backupDir}`);
  }
  const latest = backups[0];
  if (latest.sizeBytes <= 0) {
    throw new Error(`Latest backup ${latest.name} is empty (0 bytes)`);
  }
  if (!latest.hasSha256) {
    throw new Error(`Latest backup ${latest.name} is missing .sha256 checksum`);
  }
  const ageHours = Math.max(0, nowMs - latest.mtimeMs) / 3_600_000;
  if (ageHours > maxAgeHours) {
    throw new Error(
      `Latest backup ${latest.name} is stale (${ageHours.toFixed(2)}h old > ${maxAgeHours}h max)`,
    );
  }
  let sha256 = null;
  if (verifySha256) {
    sha256 = verifyBackupChecksum(latest.path, root).sha256;
  }
  return {
    schema: "tcg-ops-report-1",
    ok: true,
    backupDir,
    latest: latest.name,
    sizeBytes: latest.sizeBytes,
    ageHours: Number(ageHours.toFixed(3)),
    maxAgeHours,
    sha256Verified: verifySha256,
    ...(sha256 ? { sha256 } : {}),
  };
}

export function pruneBackups(options = {}) {
  const keep = options.keep ?? 7;
  if (!Number.isSafeInteger(keep) || keep < 1) {
    throw new Error("--keep must be a positive integer >= 1");
  }
  const { backupDir, backups } = listBackups(options);
  const toDelete = backups.slice(keep);
  const removed = [];
  for (const entry of toDelete) {
    fs.rmSync(entry.path, { force: true });
    fs.rmSync(`${entry.path}.sha256`, { force: true });
    removed.push(entry.name);
  }
  return {
    schema: "tcg-ops-report-1",
    ok: true,
    backupDir,
    kept: backups.slice(0, keep).map((b) => b.name),
    removed,
  };
}

export function runBackup(options = {}) {
  const root = path.resolve(options.root || DEFAULT_ROOT);
  const execFn = options.execFn || defaultExec;
  const now = options.nowFn ? options.nowFn() : new Date();
  const backupDir = assertSafePathNoSymlinks(
    options.backupDir || "backups",
    root,
  );
  fs.mkdirSync(backupDir, { recursive: true, mode: 0o700 });
  fs.chmodSync(backupDir, 0o700);

  const fileName = `nakama-backup-${formatTimestamp(now)}.dump`;
  const dumpPath = path.join(backupDir, fileName);
  const tmpPath = path.join(backupDir, `.${fileName}.tmp`);
  const shaPath = `${dumpPath}.sha256`;

  const composeArgs = [
    ...buildComposeBaseArgs(options),
    "exec",
    "-T",
    "postgres",
    "pg_dump",
    "-U",
    "postgres",
    "-d",
    "nakama",
    "--format=custom",
    "--compress=9",
  ];

  const fd = fs.openSync(tmpPath, "w", 0o600);
  let res;
  try {
    res = execFn("docker", composeArgs, {
      cwd: root,
      stdio: ["ignore", fd, "pipe"],
    });
  } finally {
    fs.closeSync(fd);
  }
  if (res.status !== 0) {
    fs.rmSync(tmpPath, { force: true });
    throw new Error(
      `pg_dump failed (exit ${res.status}): ${(res.stderr || "").trim()}`,
    );
  }
  fs.chmodSync(tmpPath, 0o600);
  const digest = sha256File(tmpPath);
  if (fs.lstatSync(tmpPath).size === 0) {
    fs.rmSync(tmpPath, { force: true });
    throw new Error("pg_dump produced an empty backup archive");
  }
  fs.renameSync(tmpPath, dumpPath);
  fs.chmodSync(dumpPath, 0o600);
  fs.writeFileSync(shaPath, `${digest}  ${fileName}\n`, { mode: 0o600 });
  fs.chmodSync(shaPath, 0o600);

  return {
    schema: "tcg-ops-report-1",
    ok: true,
    dumpPath,
    shaPath,
    sha256: digest,
    sizeBytes: fs.statSync(dumpPath).size,
  };
}

function isTransientRestoreVerifyError(err) {
  const msg = String(err?.message || err);
  return /request failed|timed out|ECONNREFUSED|ECONNRESET|socket hang up|HTTP 502|HTTP 503|HTTP 504|\(502\)|\(503\)|\(504\)|fetch failed/i.test(
    msg,
  );
}

export async function runRestore(options = {}) {
  const root = path.resolve(options.root || DEFAULT_ROOT);
  const execFn = options.execFn || defaultExec;
  if (!options.file) {
    throw new Error("Missing backup file: pass --file <path-to-.dump>");
  }
  const verified = verifyBackupChecksum(options.file, root);
  const baseArgs = buildComposeBaseArgs(options);

  const stopRes = execFn("docker", [...baseArgs, "stop", "nakama"], {
    cwd: root,
  });
  if (stopRes.status !== 0) {
    throw new Error(
      `Failed to stop nakama before restore (exit ${stopRes.status}): ${(stopRes.stderr || "").trim()}`,
    );
  }

  let restoreError = null;
  try {
    const fd = fs.openSync(verified.dumpPath, "r");
    let restoreRes;
    try {
      restoreRes = execFn(
        "docker",
        [
          ...baseArgs,
          "exec",
          "-T",
          "postgres",
          "pg_restore",
          "-U",
          "postgres",
          "-d",
          "nakama",
          "--clean",
          "--if-exists",
          "--no-owner",
        ],
        {
          cwd: root,
          stdio: [fd, "pipe", "pipe"],
        },
      );
    } finally {
      fs.closeSync(fd);
    }
    if (restoreRes.status !== 0) {
      throw new Error(
        `pg_restore failed (exit ${restoreRes.status}): ${(restoreRes.stderr || "").trim()}`,
      );
    }
  } catch (err) {
    restoreError = err;
  } finally {
    const startRes = execFn("docker", [...baseArgs, "start", "nakama"], {
      cwd: root,
    });
    if (startRes.status !== 0) {
      const startMsg = `Failed to restart nakama after restore (exit ${startRes.status}): ${(startRes.stderr || "").trim()}`;
      restoreError = restoreError
        ? new Error(`${restoreError.message}; ${startMsg}`, {
            cause: restoreError,
          })
        : new Error(startMsg);
    }
  }
  if (restoreError) {
    throw restoreError;
  }

  let verifyReport = null;
  if (!options.skipVerify) {
    const verifyFn =
      options.verifyFn ||
      (async (verifyOpts) => {
        const { runVerifyDeploy } = await import("./verify-deploy.mjs");
        return runVerifyDeploy(verifyOpts);
      });
    const maxAttempts = options.verifyRetryAttempts ?? 15;
    const retryDelayMs = options.verifyRetryDelayMs ?? 2_000;
    const verifyOpts = {
      root,
      envFile: options.envFile,
      healthOnly: true,
      expectPacks: options.expectPacks,
      expectZeroSkipped: true,
    };
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        verifyReport = await verifyFn(verifyOpts);
        break;
      } catch (err) {
        if (!isTransientRestoreVerifyError(err) || attempt === maxAttempts) {
          throw err;
        }
        if (retryDelayMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
        }
      }
    }
  }

  return {
    schema: "tcg-ops-report-1",
    ok: true,
    restored: verified.dumpPath,
    sha256: verified.sha256,
    verified: Boolean(verifyReport),
    verifyReport,
  };
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

function emitBackupJsonError(jsonEnabled, code, err) {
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
    opts = parseBackupArgs(rawArgv);
  } catch (err) {
    emitBackupJsonError(wantJson, "NAS_BACKUP_CLI_ERROR", err);
    process.exit(2);
  }
  if (opts.help) {
    console.log(
      "Usage: node scripts/nas-backup.mjs <backup|restore|list|prune|verify> [options]\n" +
        "  backup [--backup-dir backups] [--project <name>] [--env-file .env.nas] [-f compose.yml ...]\n" +
        "  restore --file <dump> [--project <name>] [--env-file .env.nas] [-f compose.yml ...] [--expect-packs <n>] [--skip-verify]\n" +
        "  list [--backup-dir backups] [--json]\n" +
        "  prune [--keep 7] [--backup-dir backups] [--json]\n" +
        "  verify [--backup-dir backups] [--max-age-hours 24] [--no-verify-sha256] [--json]",
    );
    process.exit(0);
  }
  try {
    let result;
    if (opts.subcommand === "backup") {
      result = runBackup(opts);
    } else if (opts.subcommand === "restore") {
      result = await runRestore(opts);
    } else if (opts.subcommand === "list") {
      result = { schema: "tcg-ops-report-1", ok: true, ...listBackups(opts) };
    } else if (opts.subcommand === "verify") {
      result = verifyBackupHealth(opts);
    } else {
      result = pruneBackups(opts);
    }
    if (opts.json) {
      console.log(JSON.stringify(result, null, 2));
    } else if (opts.subcommand === "backup") {
      console.log(
        `✔ Backup created: ${result.dumpPath} (${result.sizeBytes} bytes, sha256=${result.sha256.slice(0, 12)}...)`,
      );
    } else if (opts.subcommand === "restore") {
      console.log(
        `✔ Restored ${result.restored} (sha256 verified, verified=${result.verified})`,
      );
    } else if (opts.subcommand === "list") {
      if (result.backups.length === 0) {
        console.log(`No backups found in ${result.backupDir}`);
      } else {
        for (const item of result.backups) {
          console.log(
            `${item.name}  ${item.sizeBytes} B  ${item.mtimeIso}  sha256=${item.hasSha256}`,
          );
        }
      }
    } else if (opts.subcommand === "verify") {
      console.log(
        `✔ Backup healthy: ${result.latest} (${result.sizeBytes} B, age=${result.ageHours}h <= ${result.maxAgeHours}h, sha256Verified=${result.sha256Verified})`,
      );
    } else {
      console.log(
        `✔ Pruned ${result.removed.length} backup(s); kept ${result.kept.length}`,
      );
    }
  } catch (err) {
    emitBackupJsonError(opts.json, "NAS_BACKUP_FAILED", err);
    process.exitCode = 1;
  }
}

if (isMain) {
  main().catch((err) => {
    console.error(`NAS_BACKUP_FAILED: ${err?.message || err}`);
    process.exitCode = 1;
  });
}
