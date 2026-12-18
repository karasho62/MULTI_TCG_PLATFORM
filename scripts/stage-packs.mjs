#!/usr/bin/env node
/**
 * Stages built packs (built-in demo-elements + optional external TCG_PACKS dirs)
 * into ./.local-packs/ with a generated index.json for Nakama nk.fileRead mounting.
 */
import * as acorn from "acorn";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_CLIENT_PACK_WARN_BYTES,
  DEFAULT_RULES_BUNDLE_WARN_BYTES,
  parseAndValidateEs5,
} from "@tcg/sdk/es5-ast-guard";

const DEFAULT_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);

export function parseStageArgs(argv) {
  const opts = {
    help: false,
    json: false,
    strictWarnings: false,
    skipDemo: false,
    outDir: null,
    scanDirs: [],
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") opts.help = true;
    else if (arg === "--json") opts.json = true;
    else if (arg === "--strict-warnings") opts.strictWarnings = true;
    else if (arg === "--skip-demo") opts.skipDemo = true;
    else if (arg === "--out") {
      const val = argv[++i];
      if (!val || val.startsWith("-")) {
        throw new Error("Missing value for --out");
      }
      opts.outDir = val;
    } else if (arg.startsWith("--out=")) {
      const val = arg.slice(6);
      if (!val) throw new Error("Missing value for --out");
      opts.outDir = val;
    } else if (arg === "--scan-dir") {
      const val = argv[++i];
      if (!val || val.startsWith("-")) {
        throw new Error("Missing value for --scan-dir");
      }
      opts.scanDirs.push(val);
    } else if (arg.startsWith("--scan-dir=")) {
      const val = arg.slice(11);
      if (!val) throw new Error("Missing value for --scan-dir");
      opts.scanDirs.push(val);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return opts;
}

const SAFE_PACK_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const REQUIRED_FILES = [
  "manifest.json",
  "board.json",
  "catalog.json",
  "client-pack.json",
  "rules.es5.js",
];

// Mirror packages/tcg-sdk/src/index.ts so Node can stage without a TypeScript loader.
const PLATFORM_PROTOCOL_VERSION = "tcg-platform-v1";
const SDK_API_VERSION = "1.0.0";
const SEMVER_RE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

function parseSemver(version) {
  if (typeof version !== "string") return null;
  const match = SEMVER_RE.exec(version);
  if (!match) return null;
  const pre = match[4];
  // Pack versions also exclude a standalone hyphen prerelease.
  if (pre === "-" || pre?.split(".").some((id) => /^0\d+$/.test(id)))
    return null;
  return match;
}
function isValidSemver(version) {
  return parseSemver(version) !== null;
}

function compareIdentifier(a, b) {
  if (a === b) return 0;
  const numericA = /^\d+$/.test(a),
    numericB = /^\d+$/.test(b);
  if (numericA !== numericB) return numericA ? -1 : 1;
  if (numericA) {
    // Equal-length large integers sort exactly as decimal strings.
    if (a.length !== b.length) return a.length < b.length ? -1 : 1;
    if (a.length < 16) return parseInt(a, 10) < parseInt(b, 10) ? -1 : 1;
  }
  return a < b ? -1 : 1;
}

function compareSemver(a, b) {
  const left = parseSemver(a),
    right = parseSemver(b);
  if (!left || !right) throw new RangeError("Malformed version");
  for (let i = 1; i <= 3; i++) {
    const diff = compareIdentifier(left[i], right[i]);
    if (diff) return diff;
  }
  if (left[4] === right[4]) return 0;
  if (!left[4]) return 1;
  if (!right[4]) return -1;
  const x = left[4].split("."),
    y = right[4].split(".");
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const diff = compareIdentifier(x[i], y[i]);
    if (diff) return diff;
  }
  return x.length < y.length ? -1 : 1;
}

function checkEngineCompat(
  compat,
  currentProtocol = PLATFORM_PROTOCOL_VERSION,
  currentSdk = SDK_API_VERSION,
) {
  const errors = [];
  const warnings = [];
  if (!compat) {
    errors.push("Missing engineCompat");
  } else {
    if (
      typeof compat.protocolVersion !== "string" ||
      !compat.protocolVersion.trim()
    )
      errors.push("Missing engineCompat.protocolVersion");
    else if (compat.protocolVersion !== currentProtocol) {
      errors.push(
        `Protocol mismatch: pack requires ${compat.protocolVersion}, host provides ${currentProtocol}.`,
      );
    }
    const minValid =
      typeof compat.minSdkVersion === "string" &&
      compat.minSdkVersion.trim().length > 0 &&
      isValidSemver(compat.minSdkVersion);
    if (
      typeof compat.minSdkVersion !== "string" ||
      !compat.minSdkVersion.trim()
    )
      errors.push("Missing engineCompat.minSdkVersion");
    else {
      if (!minValid) {
        errors.push(
          `Invalid minSdkVersion "${compat.minSdkVersion}": expected strict semver (e.g. "1.0.0").`,
        );
      } else if (!isValidSemver(currentSdk)) {
        errors.push("Invalid host SDK version");
      } else if (compareSemver(currentSdk, compat.minSdkVersion) < 0) {
        errors.push(
          `SDK version too old: pack requires >= ${compat.minSdkVersion}, host provides ${currentSdk}.`,
        );
      }
    }
    if (compat.maxSdkVersion !== undefined) {
      if (
        typeof compat.maxSdkVersion !== "string" ||
        !compat.maxSdkVersion.trim()
      ) {
        errors.push("Invalid engineCompat.maxSdkVersion");
      } else if (!isValidSemver(compat.maxSdkVersion)) {
        errors.push(
          `Invalid maxSdkVersion "${compat.maxSdkVersion}": expected strict semver (e.g. "1.0.0").`,
        );
      } else if (
        minValid &&
        compareSemver(compat.maxSdkVersion, compat.minSdkVersion) < 0
      ) {
        errors.push(
          `Invalid SDK bounds: maxSdkVersion "${compat.maxSdkVersion}" is lower than minSdkVersion "${compat.minSdkVersion}".`,
        );
      } else if (!isValidSemver(currentSdk)) {
        if (errors.indexOf("Invalid host SDK version") < 0) {
          errors.push("Invalid host SDK version");
        }
      } else if (compareSemver(currentSdk, compat.maxSdkVersion) > 0) {
        errors.push(
          `SDK version too new: pack supports <= ${compat.maxSdkVersion}, host provides ${currentSdk}.`,
        );
      }
    }
  }
  return {
    ok: errors.length === 0,
    protocolVersion: currentProtocol,
    sdkApiVersion: currentSdk,
    errors,
    warnings,
  };
}

// Apply identical checks during preflight, including subdirectories.
function walkDir(dir) {
  const stat = fs.lstatSync(dir);
  if (stat.isSymbolicLink())
    throw new Error(`Symlink not allowed in pack: ${dir}`);
  if (!stat.isDirectory()) throw new Error(`Expected pack directory: ${dir}`);
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isSymbolicLink())
      throw new Error(`Symlink not allowed in pack: ${full}`);
    if (!entry.isDirectory() && !entry.isFile())
      throw new Error(`Unsupported file type in pack: ${full}`);
    if (entry.name === ".DS_Store") continue;
    if (entry.name.startsWith("."))
      throw new Error(`Dotfile not allowed in pack: ${full}`);
    if (entry.isDirectory()) walkDir(full);
  }
}

export function parseBundleSizeThresholds(options = {}, env = process.env) {
  const resolveThreshold = (optVal, envName, fallback) => {
    if (optVal !== undefined && optVal !== null) {
      if (!Number.isSafeInteger(optVal) || optVal <= 0) {
        throw new Error(`Invalid bundle size warning threshold: ${optVal}`);
      }
      return optVal;
    }
    const rawEnv = env?.[envName];
    if (rawEnv !== undefined && String(rawEnv).trim() !== "") {
      const parsed = Number(String(rawEnv).trim());
      if (!Number.isSafeInteger(parsed) || parsed <= 0) {
        throw new Error(
          `Invalid ${envName} "${rawEnv}": expected positive integer bytes`,
        );
      }
      return parsed;
    }
    return fallback;
  };
  return {
    rulesWarnBytes: resolveThreshold(
      options.rulesWarnBytes,
      "TCG_RULES_BUNDLE_WARN_BYTES",
      DEFAULT_RULES_BUNDLE_WARN_BYTES,
    ),
    clientPackWarnBytes: resolveThreshold(
      options.clientPackWarnBytes,
      "TCG_CLIENT_PACK_WARN_BYTES",
      DEFAULT_CLIENT_PACK_WARN_BYTES,
    ),
  };
}

export function checkPackBundleSizes(src, packId, thresholds = {}) {
  const rulesWarnBytes =
    thresholds.rulesWarnBytes ?? DEFAULT_RULES_BUNDLE_WARN_BYTES;
  const clientPackWarnBytes =
    thresholds.clientPackWarnBytes ?? DEFAULT_CLIENT_PACK_WARN_BYTES;
  const rulesBytes = fs.statSync(path.join(src, "rules.es5.js")).size;
  const clientPackBytes = fs.statSync(path.join(src, "client-pack.json")).size;
  const warnings = [];
  if (rulesBytes > rulesWarnBytes) {
    warnings.push(
      `Pack "${packId}" rules.es5.js (${rulesBytes} bytes) exceeds soft warning threshold (${rulesWarnBytes} bytes)`,
    );
  }
  if (clientPackBytes > clientPackWarnBytes) {
    warnings.push(
      `Pack "${packId}" client-pack.json (${clientPackBytes} bytes) exceeds soft warning threshold (${clientPackWarnBytes} bytes)`,
    );
  }
  return { rulesBytes, clientPackBytes, warnings };
}

function copyRequiredPackFiles(src, dst) {
  fs.mkdirSync(dst, { mode: 0o755 });
  fs.chmodSync(dst, 0o755);
  for (const name of REQUIRED_FILES) {
    const srcFile = path.join(src, name);
    const dstFile = path.join(dst, name);
    fs.copyFileSync(srcFile, dstFile, fs.constants.COPYFILE_EXCL);
    fs.chmodSync(dstFile, 0o644);
  }
}

export function preflightDir(src) {
  walkDir(src);
  let manifest;
  let catalog;
  let board;
  let clientPack;
  for (const name of REQUIRED_FILES) {
    const file = path.join(src, name);
    if (!fs.lstatSync(file, { throwIfNoEntry: false })?.isFile())
      throw new Error(`Missing regular file: ${file}`);
    const data = fs.readFileSync(file, "utf8");
    try {
      if (name === "rules.es5.js")
        parseAndValidateEs5(data, acorn.parse, {
          label: `Pack ${path.basename(src)} rules.es5.js`,
        });
      else {
        const parsed = JSON.parse(data);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
          throw new Error("Expected JSON object");
        if (name === "manifest.json") manifest = parsed;
        if (name === "catalog.json") catalog = parsed;
        if (name === "board.json") board = parsed;
        if (name === "client-pack.json") clientPack = parsed;
      }
    } catch (err) {
      throw new Error(`Invalid ${file}: ${err.message}`, { cause: err });
    }
  }
  if (manifest?.schema !== "tcg-pack-manifest-1") {
    throw new Error(
      `Invalid manifest.json in ${src}: schema must be "tcg-pack-manifest-1"`,
    );
  }
  if (
    !Array.isArray(manifest?.formats) ||
    manifest.formats.length === 0 ||
    !Array.isArray(manifest?.presets)
  ) {
    throw new Error(
      `Invalid manifest.json in ${src}: formats (non-empty) and presets must be arrays`,
    );
  }
  if (!Array.isArray(board?.cardZones)) {
    throw new Error(`Invalid board.json in ${src}: cardZones must be an array`);
  }
  const seenZones = new Set();
  for (const zone of board.cardZones) {
    const zid = zone?.zoneId;
    if (typeof zid !== "string" || !zid.trim()) {
      throw new Error(
        `Invalid board.json in ${src}: every cardZone must define a non-empty zoneId`,
      );
    }
    if (seenZones.has(zid)) {
      throw new Error(
        `Invalid board.json in ${src}: duplicate cardZones zoneId "${zid}"`,
      );
    }
    seenZones.add(zid);
  }
  if (
    !clientPack?.manifest ||
    typeof clientPack.manifest !== "object" ||
    !clientPack?.board ||
    typeof clientPack.board !== "object" ||
    !clientPack?.catalog ||
    typeof clientPack.catalog !== "object"
  ) {
    throw new Error(
      `Invalid client-pack.json in ${src}: missing manifest, board, or catalog`,
    );
  }
  if (
    clientPack.manifest.packId !== undefined &&
    manifest.packId !== undefined &&
    clientPack.manifest.packId !== manifest.packId
  ) {
    throw new Error(
      `client-pack.json packId "${clientPack.manifest.packId}" does not match manifest.json packId "${manifest.packId}" in ${src}`,
    );
  }
  if (
    catalog?.packId !== undefined &&
    manifest?.packId !== undefined &&
    catalog.packId !== manifest.packId
  ) {
    throw new Error(
      `catalog.json packId "${catalog.packId}" does not match manifest.json packId "${manifest.packId}" in ${src}`,
    );
  }
  if (
    catalog?.packVersion !== undefined &&
    manifest?.packVersion !== undefined &&
    catalog.packVersion !== manifest.packVersion
  ) {
    throw new Error(
      `catalog.json packVersion "${catalog.packVersion}" does not match manifest.json packVersion "${manifest.packVersion}" in ${src}`,
    );
  }
  return manifest;
}

function resolveNearestRealPath(targetPath) {
  let current = path.resolve(targetPath);
  const tail = [];
  while (!fs.existsSync(current)) {
    const parent = path.dirname(current);
    if (parent === current) break;
    tail.unshift(path.basename(current));
    current = parent;
  }
  const realBase = fs.existsSync(current) ? fs.realpathSync(current) : current;
  return tail.length ? path.join(realBase, ...tail) : realBase;
}

function assertNoSymlinkInside(rootDir, targetPath) {
  if (fs.lstatSync(targetPath, { throwIfNoEntry: false })?.isSymbolicLink()) {
    throw new Error(`Symlink not allowed: ${targetPath}`);
  }
  const rel = path.relative(rootDir, targetPath);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return;
  let current = rootDir;
  for (const part of rel.split(path.sep)) {
    if (!part || part === ".") continue;
    current = path.join(current, part);
    if (fs.lstatSync(current, { throwIfNoEntry: false })?.isSymbolicLink()) {
      throw new Error(`Symlink not allowed: ${current}`);
    }
  }
}

export function discoverScanDirPacks(scanDir, root = DEFAULT_ROOT) {
  const resolvedScan = path.resolve(root, scanDir);
  assertNoSymlinkInside(root, resolvedScan);
  const scanStat = fs.lstatSync(resolvedScan, { throwIfNoEntry: false });
  if (!scanStat) {
    throw new Error(`Scan directory does not exist: ${resolvedScan}`);
  }
  if (scanStat.isSymbolicLink() || !scanStat.isDirectory()) {
    throw new Error(
      `Invalid scan directory (must be real dir): ${resolvedScan}`,
    );
  }
  const names = fs
    .readdirSync(resolvedScan)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const discovered = [];
  for (const name of names) {
    if (name.startsWith(".")) continue;
    const child = path.join(resolvedScan, name);
    const childStat = fs.lstatSync(child, { throwIfNoEntry: false });
    if (!childStat || childStat.isSymbolicLink() || !childStat.isDirectory()) {
      continue;
    }
    const distDir = path.join(child, "dist");
    const distStat = fs.lstatSync(distDir, { throwIfNoEntry: false });
    const distManifest = path.join(distDir, "manifest.json");
    const distManifestStat = fs.lstatSync(distManifest, {
      throwIfNoEntry: false,
    });
    if (
      distStat &&
      !distStat.isSymbolicLink() &&
      distStat.isDirectory() &&
      distManifestStat &&
      !distManifestStat.isSymbolicLink() &&
      distManifestStat.isFile()
    ) {
      discovered.push(distDir);
      continue;
    }
    const directManifest = path.join(child, "manifest.json");
    const directManifestStat = fs.lstatSync(directManifest, {
      throwIfNoEntry: false,
    });
    if (
      directManifestStat &&
      !directManifestStat.isSymbolicLink() &&
      directManifestStat.isFile()
    ) {
      discovered.push(child);
    }
  }
  return discovered;
}

export function computePackContentSha256(src) {
  const hash = crypto.createHash("sha256");
  for (const name of REQUIRED_FILES) {
    const file = path.join(src, name);
    const buf = fs.readFileSync(file);
    hash.update(`${name}\0${buf.length}\0`);
    hash.update(buf);
  }
  return hash.digest("hex");
}

export function stagePacks(options = {}) {
  const root = path.resolve(options.root || DEFAULT_ROOT);
  const outDir = path.resolve(root, options.outDir || ".local-packs");
  const skipDemo = options.skipDemo === true;
  const rawTcgPacks =
    options.tcgPacks !== undefined
      ? options.tcgPacks
      : process.env.TCG_PACKS || "";
  const rawScanDirs = Array.isArray(options.scanDirs)
    ? options.scanDirs
    : typeof options.scanDir === "string" && options.scanDir.trim()
      ? [options.scanDir]
      : String(process.env.TCG_PACKS_SCAN_DIR || "")
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);

  const candidates = [];
  if (!skipDemo) {
    const builtinDemo = path.join(root, "packs", "demo-elements", "dist");
    if (fs.lstatSync(builtinDemo, { throwIfNoEntry: false }))
      candidates.push({ src: builtinDemo, fromScanDir: false });
  }
  for (const raw of String(rawTcgPacks).split(",")) {
    if (raw.trim()) {
      candidates.push({
        src: path.resolve(root, raw.trim()),
        fromScanDir: false,
      });
    }
  }
  for (const scanDir of rawScanDirs) {
    for (const found of discoverScanDirPacks(scanDir, root)) {
      candidates.push({ src: found, fromScanDir: true });
    }
  }

  const seenRealPaths = new Set();
  const sources = [];
  for (const item of candidates) {
    if (!fs.lstatSync(item.src, { throwIfNoEntry: false }))
      throw new Error(`Pack source directory does not exist: ${item.src}`);
    const real = fs.realpathSync(item.src);
    if (seenRealPaths.has(real)) continue;
    seenRealPaths.add(real);
    sources.push(item);
  }
  if (!sources.length)
    throw new Error(
      "No built packs found to stage. Run 'npm run build:packs' first (or pass TCG_PACKS / --scan-dir).",
    );

  assertNoSymlinkInside(root, outDir);
  const outReal = resolveNearestRealPath(outDir);
  const seenDigestsById = new Map();
  const thresholds = parseBundleSizeThresholds(options);
  const warnings = [];
  const packs = [];
  for (const { src, fromScanDir } of sources) {
    if (!fs.lstatSync(src, { throwIfNoEntry: false }))
      throw new Error(`Pack source directory does not exist: ${src}`);
    const real = fs.realpathSync(src);
    if (
      real === outReal ||
      real.startsWith(outReal + path.sep) ||
      outReal.startsWith(real + path.sep)
    )
      throw new Error(`Pack source overlaps staging directory: ${src}`);
    const manifest = preflightDir(src);
    const { packId, packVersion, engineCompat } = manifest ?? {};
    if (typeof packId !== "string" || !SAFE_PACK_ID.test(packId))
      throw new Error(`Invalid packId "${String(packId)}" in ${src}`);
    const contentSha256 = computePackContentSha256(src);
    if (seenDigestsById.has(packId)) {
      if (fromScanDir && seenDigestsById.get(packId) === contentSha256) {
        continue;
      }
      throw new Error(`Duplicate packId "${packId}" in ${src}`);
    }
    seenDigestsById.set(packId, contentSha256);
    if (!isValidSemver(packVersion))
      throw new Error(
        `Invalid packVersion "${String(packVersion)}" in ${src}: expected strict semver`,
      );
    const dst = path.resolve(outDir, packId);
    if (!dst.startsWith(outDir + path.sep))
      throw new Error(`Unsafe pack destination: ${dst}`);
    const compat = checkEngineCompat(engineCompat);
    if (!compat.ok) throw new Error(`${src}: ${compat.errors.join("; ")}`);
    const sizeCheck = checkPackBundleSizes(src, packId, thresholds);
    warnings.push(...sizeCheck.warnings);
    packs.push({
      src,
      dst,
      packId,
      packVersion,
      contentSha256,
      rulesBytes: sizeCheck.rulesBytes,
      clientPackBytes: sizeCheck.clientPackBytes,
    });
  }

  // Preserve the bind-mounted directory inode and publish the index last.
  fs.mkdirSync(outDir, { recursive: true, mode: 0o755 });
  assertNoSymlinkInside(root, outDir);
  fs.chmodSync(outDir, 0o755);
  for (const entry of fs.readdirSync(outDir)) {
    fs.rmSync(path.join(outDir, entry), { recursive: true, force: true });
  }
  const index = { schema: "tcg-packs-index-1", packs: [] };
  for (const { src, dst, packId, packVersion, contentSha256 } of packs) {
    copyRequiredPackFiles(src, dst);
    index.packs.push({
      packId,
      packVersion,
      manifestPath: `packs/${packId}/manifest.json`,
      rulesPath: `packs/${packId}/rules.es5.js`,
      contentSha256,
    });
  }
  const tmp = path.join(outDir, ".index.json.tmp");
  try {
    fs.writeFileSync(tmp, JSON.stringify(index, null, 2) + "\n", {
      flag: "wx",
      mode: 0o644,
    });
    fs.chmodSync(tmp, 0o644);
    fs.renameSync(tmp, path.join(outDir, "index.json"));
  } finally {
    fs.rmSync(tmp, { force: true });
  }
  return {
    outDir,
    packs: packs.map((p) => ({
      packId: p.packId,
      packVersion: p.packVersion,
      rulesBytes: p.rulesBytes,
      clientPackBytes: p.clientPackBytes,
    })),
    index,
    warnings,
  };
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

function emitStageJsonError(jsonEnabled, code, err, extra = {}) {
  const message = String(err?.message || err);
  console.error(`${code}: ${message}`);
  if (jsonEnabled) {
    console.log(
      JSON.stringify(
        {
          schema: "tcg-ops-report-1",
          ok: false,
          code,
          error: message,
          ...extra,
        },
        null,
        2,
      ),
    );
  }
}

if (isMain) {
  const rawArgv = process.argv.slice(2);
  const wantJson = rawArgv.includes("--json");
  let opts;
  try {
    opts = parseStageArgs(rawArgv);
  } catch (err) {
    emitStageJsonError(wantJson, "STAGE_CLI_ERROR", err);
    process.exit(2);
  }
  if (opts.help) {
    console.log(
      "Usage: [TCG_PACKS=dir1,dir2] node scripts/stage-packs.mjs [--out <dir>] [--scan-dir <dir>] [--skip-demo] [--strict-warnings] [--json] [--help]\n" +
        "Stages built demo-elements plus optional external pack dist/ dirs (via TCG_PACKS or --scan-dir) into .local-packs/ (or --out).",
    );
    process.exit(0);
  }
  try {
    const result = stagePacks({
      outDir: opts.outDir,
      skipDemo: opts.skipDemo,
      scanDirs: opts.scanDirs.length > 0 ? opts.scanDirs : undefined,
    });
    const relOut = path.relative(DEFAULT_ROOT, result.outDir) || result.outDir;
    const warnings = result.warnings ?? [];
    if (opts.strictWarnings && warnings.length > 0) {
      emitStageJsonError(
        opts.json,
        "STAGE_STRICT_WARNINGS_FAILED",
        new Error(
          `Strict bundle warning gate failed (${warnings.length}): ${warnings.join("; ")}`,
        ),
        {
          outDir: relOut,
          packs: result.packs,
          warnings,
        },
      );
      process.exitCode = 1;
    } else if (opts.json) {
      console.log(
        JSON.stringify(
          {
            schema: "tcg-ops-report-1",
            ok: true,
            outDir: relOut,
            packs: result.packs,
            warnings,
          },
          null,
          2,
        ),
      );
    } else {
      for (const warning of warnings) {
        console.warn(`WARN: ${warning}`);
      }
      console.log(
        `Staged ${result.packs.length} pack(s) into ${relOut}/: ${result.packs.map((p) => p.packId).join(", ")}`,
      );
    }
  } catch (err) {
    emitStageJsonError(opts.json, "STAGE_PACKS_FAILED", err);
    process.exitCode = 1;
  }
}
