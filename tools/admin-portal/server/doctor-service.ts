import { VALID_PACK_ID_RE } from "./workspace-registry.js";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  PLATFORM_PROTOCOL_VERSION,
  type PackManifest,
} from "@tcg/platform-kernel";
import { checkEngineCompat, SDK_API_VERSION } from "@tcg/sdk";
import { getAuthoringCacheStats } from "./authoring-service.js";
import {
  isDirWritable,
  isPathWritableOrCreatable,
  packMutex,
  resolveInsideDir,
  JobManager,
  StudioError,
  parseCommandString,
  runSubprocess,
} from "./command-utils.js";
import { getLlmRuntimeStats } from "./llm-client.js";
import {
  computeDistFreshness,
  getDirectoryContentSha256,
  getDirectoryStageSha256,
  getDistContentSha256,
  getDistStageSha256,
  getPackCacheStats,
  readPackManifest,
} from "./pack-service.js";
import type {
  DoctorCheckItem,
  DoctorPackCheck,
  DoctorReport,
  JobRecord,
  StagingFreshness,
} from "./studio-types.js";
import type { WorkspaceRegistry } from "./workspace-registry.js";

const NAKAMA_BUNDLE_BUDGET_BYTES = 1_572_864; // 1.5 MB
const TOOLCHAIN_PROBE_TTL_MS = 60_000;
const MAX_PROBE_CACHE = 8;
const MAX_FILE_SHA256_CACHE = 64;
const DEFAULT_BACKUP_MAX_AGE_HOURS = 26;
const STALE_BACKUP_TMP_GRACE_MS = 15 * 60 * 1000;
const BACKUP_FILE_RE = /^[A-Za-z0-9._-]+\.dump$/i;
const SHA256_LINE_RE = /^([a-f0-9]{64})(?:\s+\*?(.+))?$/i;

const fileSha256Cache = new Map<string, { sig: string; sha256: string }>();

type NpmProbeResult = { exitCode: number; stdout: string; stderr: string };
const npmProbeCache = new Map<
  string,
  { checkedAtMs: number; value: NpmProbeResult }
>();
const godotProbeCache = new Map<
  string,
  { checkedAtMs: number; value: GodotProbeResult }
>();

function setProbeCacheLru<T>(
  cache: Map<string, T>,
  key: string,
  value: T,
): void {
  cache.delete(key);
  cache.set(key, value);
  while (cache.size > MAX_PROBE_CACHE) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

export function clearDoctorToolchainCacheForTests(): void {
  npmProbeCache.clear();
  godotProbeCache.clear();
  fileSha256Cache.clear();
}

export function getDoctorToolchainCacheSizesForTests(): {
  npm: number;
  godot: number;
} {
  return {
    npm: npmProbeCache.size,
    godot: godotProbeCache.size,
  };
}

function isSupportedGodotVersion(versionText: string): boolean {
  const version = /^(\d+)\.(\d+)/.exec(versionText);
  return Number(version?.[1]) === 4 && Number(version?.[2]) === 3;
}

function getGodotPathCandidates(): string[] {
  const candidates: string[] = [];
  if (process.env.GODOT_BIN && process.env.GODOT_BIN.trim() !== "") {
    candidates.push(process.env.GODOT_BIN.trim());
  }
  candidates.push(path.join(os.homedir(), ".local", "bin", "godot43"));
  candidates.push(
    path.join(
      os.homedir(),
      "Applications",
      "Godot.app",
      "Contents",
      "MacOS",
      "Godot",
    ),
  );
  candidates.push("/Applications/Godot.app/Contents/MacOS/Godot");
  return candidates;
}

function resolveGodotBinarySync(): string | null {
  for (const bin of [...getGodotPathCandidates(), "godot4", "godot"]) {
    if (bin.includes("\0")) continue;
    if ((bin.includes("/") || bin.includes("\\")) && !fs.existsSync(bin)) {
      continue;
    }
    const probe = spawnSync(bin, ["--version"], {
      encoding: "utf8",
      timeout: 5000,
    });
    const versionText = probe.stdout?.trim().split("\n")[0] || "";
    if (probe.status === 0 && isSupportedGodotVersion(versionText)) {
      return bin;
    }
  }
  return null;
}

type GodotProbeResult =
  | { kind: "ok"; bin: string; versionText: string }
  | { kind: "incompatible"; bin: string; versionText: string }
  | { kind: "missing" };

async function probeGodotBinary(cwd: string): Promise<GodotProbeResult> {
  const pathCandidates = getGodotPathCandidates();
  const resolvedBins: string[] = [];
  const seen = new Set<string>();
  const pushBin = (bin: string | null | undefined) => {
    const trimmed = bin?.trim();
    if (!trimmed || seen.has(trimmed)) return;
    seen.add(trimmed);
    resolvedBins.push(trimmed);
  };

  for (const candidate of pathCandidates) {
    if (candidate.includes("\0")) continue;
    if (
      (candidate.includes("/") || candidate.includes("\\")) &&
      fs.existsSync(candidate)
    ) {
      pushBin(candidate);
    } else if (!candidate.includes("/") && !candidate.includes("\\")) {
      const whichEnv = await runSubprocess("which", [candidate], {
        cwd,
        timeoutMs: 3000,
      });
      if (whichEnv.exitCode === 0) pushBin(whichEnv.stdout.split("\n")[0]);
    }
  }

  const [whichGodot4, whichGodot] = await Promise.all([
    runSubprocess("which", ["godot4"], { cwd, timeoutMs: 3000 }),
    runSubprocess("which", ["godot"], { cwd, timeoutMs: 3000 }),
  ]);
  if (whichGodot4.exitCode === 0) pushBin(whichGodot4.stdout.split("\n")[0]);
  if (whichGodot.exitCode === 0) pushBin(whichGodot.stdout.split("\n")[0]);

  let fallback: { bin: string; versionText: string } | null = null;
  for (const godotBin of resolvedBins) {
    const gVer = await runSubprocess(godotBin, ["--version"], {
      cwd,
      timeoutMs: 5000,
    });
    const versionText = gVer.stdout.trim().split("\n")[0] || "detected";
    if (gVer.exitCode === 0 && isSupportedGodotVersion(versionText)) {
      return { kind: "ok", bin: godotBin, versionText };
    }
    if (!fallback && gVer.exitCode === 0) {
      fallback = { bin: godotBin, versionText };
    }
  }

  if (fallback) {
    return {
      kind: "incompatible",
      bin: fallback.bin,
      versionText: fallback.versionText,
    };
  }
  return { kind: "missing" };
}

async function withProbeCache<T>(
  cache: Map<string, { checkedAtMs: number; value: T }>,
  key: string,
  probe: () => Promise<T>,
): Promise<T> {
  const now = Date.now();
  const cached = cache.get(key);
  if (cached && now - cached.checkedAtMs < TOOLCHAIN_PROBE_TTL_MS) {
    setProbeCacheLru(cache, key, cached);
    return cached.value;
  }
  const value = await probe();
  setProbeCacheLru(cache, key, { checkedAtMs: now, value });
  return value;
}

function probeNpmVersionCached(cwd: string): Promise<NpmProbeResult> {
  return withProbeCache(npmProbeCache, process.env.PATH ?? "", async () => {
    const res = await runSubprocess("npm", ["--version"], {
      cwd,
      timeoutMs: 5000,
    });
    return { exitCode: res.exitCode, stdout: res.stdout, stderr: res.stderr };
  });
}

function probeGodotBinaryCached(cwd: string): Promise<GodotProbeResult> {
  const key = `${process.env.GODOT_BIN ?? ""}\0${process.env.PATH ?? ""}\0${os.homedir()}`;
  return withProbeCache(godotProbeCache, key, () => probeGodotBinary(cwd));
}

type StagedPackEntry = DoctorReport["stagedPacks"][number];

type StagedIndexCache =
  | { exists: false }
  | {
      exists: true;
      ok: true;
      packs: StagedPackEntry[];
      byPackId: Map<string, StagedPackEntry>;
    }
  | { exists: true; ok: false; error: string };

const MAX_STAGED_INDEX_CACHE = 16;
const stagedIndexStatCache = new Map<
  string,
  { sig: string; data: StagedIndexCache }
>();

function readStagedIndexCache(platformRoot: string): StagedIndexCache {
  const indexPath = path.join(platformRoot, ".local-packs", "index.json");
  let stat: fs.Stats | undefined;
  try {
    stat = fs.statSync(indexPath, { throwIfNoEntry: false });
  } catch {
    stat = undefined;
  }
  if (!stat) {
    stagedIndexStatCache.delete(indexPath);
    return { exists: false };
  }
  const sig = `${stat.dev}:${stat.ino}:${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}`;
  const cached = stagedIndexStatCache.get(indexPath);
  if (cached && cached.sig === sig) {
    stagedIndexStatCache.delete(indexPath);
    stagedIndexStatCache.set(indexPath, cached);
    return cached.data;
  }

  let data: StagedIndexCache;
  try {
    const parsed = JSON.parse(
      fs.readFileSync(
        resolveInsideDir(platformRoot, ".local-packs", "index.json"),
        "utf8",
      ),
    ) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("Expected a JSON object in .local-packs/index.json");
    }
    const obj = parsed as {
      packs?: Array<{
        packId: string;
        packVersion: string;
        manifestPath: string;
        rulesPath: string;
        contentSha256?: unknown;
      }>;
    };
    const packs: StagedPackEntry[] = Array.isArray(obj.packs)
      ? obj.packs.map((p) => ({
          packId: p.packId,
          packVersion: p.packVersion,
          manifestPath: p.manifestPath,
          rulesPath: p.rulesPath,
          ...(typeof p.contentSha256 === "string" &&
          /^[a-f0-9]{64}$/i.test(p.contentSha256)
            ? { contentSha256: p.contentSha256.toLowerCase() }
            : {}),
        }))
      : [];
    data = {
      exists: true,
      ok: true,
      packs,
      byPackId: new Map(packs.map((p) => [p.packId, p])),
    };
  } catch (err) {
    data = {
      exists: true,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }

  stagedIndexStatCache.delete(indexPath);
  stagedIndexStatCache.set(indexPath, { sig, data });
  if (stagedIndexStatCache.size > MAX_STAGED_INDEX_CACHE) {
    const oldest = stagedIndexStatCache.keys().next().value;
    if (oldest !== undefined) stagedIndexStatCache.delete(oldest);
  }
  return data;
}

export function getHealthStagedCount(platformRoot: string): number {
  const staged = readStagedIndexCache(platformRoot);
  return staged.exists && staged.ok ? staged.packs.length : 0;
}

function cachedFileSha256(filePath: string, stat: fs.Stats): string {
  const key = path.resolve(filePath);
  const sig = `${stat.dev}:${stat.ino}:${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}`;
  const cached = fileSha256Cache.get(key);
  if (cached && cached.sig === sig) {
    fileSha256Cache.delete(key);
    fileSha256Cache.set(key, cached);
    return cached.sha256;
  }
  const sha256 = crypto
    .createHash("sha256")
    .update(fs.readFileSync(filePath))
    .digest("hex");
  fileSha256Cache.delete(key);
  fileSha256Cache.set(key, { sig, sha256 });
  if (fileSha256Cache.size > MAX_FILE_SHA256_CACHE) {
    const oldest = fileSha256Cache.keys().next().value;
    if (oldest !== undefined) fileSha256Cache.delete(oldest);
  }
  return sha256;
}

function fileDigestsMatch(pathA: string, pathB: string): boolean {
  try {
    const statA = fs.statSync(pathA);
    const statB = fs.statSync(pathB);
    if (!statA.isFile() || !statB.isFile() || statA.size !== statB.size) {
      return false;
    }
    return cachedFileSha256(pathA, statA) === cachedFileSha256(pathB, statB);
  } catch {
    return false;
  }
}

function inspectPackStaging(
  platformRoot: string,
  packDir: string,
  packId: string,
  manifestVersion: string,
  hasDist: boolean,
  stagedIndex: StagedIndexCache,
): {
  stagingStatus: StagingFreshness;
  stagedVersion?: string;
  stagingDetails?: string;
  distContentSha256?: string;
  stagedContentSha256?: string;
} {
  const distSha = hasDist
    ? (getDistStageSha256(packDir) ?? getDistContentSha256(packDir))
    : null;
  try {
    if (!VALID_PACK_ID_RE.test(packId)) throw new Error("Invalid packId");
    const root = resolveInsideDir(platformRoot, ".local-packs");
    const dir = resolveInsideDir(root, packId);
    const stagedManifestPath = resolveInsideDir(dir, "manifest.json");
    const stagedRulesPath = resolveInsideDir(dir, "rules.es5.js");
    if (!fs.existsSync(stagedManifestPath)) {
      return {
        stagingStatus: "unstaged",
        ...(distSha ? { distContentSha256: distSha } : {}),
        stagingDetails: hasDist
          ? "Built dist/ is not staged in .local-packs/; run stage:packs"
          : "Not staged in .local-packs/ (run pack:build then stage:packs)",
      };
    }

    const stagedSha =
      getDirectoryStageSha256(dir) ?? getDirectoryContentSha256(dir);

    if (!fs.statSync(stagedRulesPath, { throwIfNoEntry: false })?.isFile())
      throw new Error("Missing staged rules.es5.js in .local-packs/");
    if (!stagedIndex.exists) {
      throw new Error("Missing .local-packs/index.json");
    }
    if (!stagedIndex.ok) {
      throw new Error(stagedIndex.error);
    }
    const stagedMeta = stagedIndex.byPackId.get(packId);
    if (!stagedMeta) {
      throw new Error("Pack missing from .local-packs/index.json");
    }
    let stagedVersion = "";
    try {
      const stagedManifest = JSON.parse(
        fs.readFileSync(stagedManifestPath, "utf8"),
      ) as Partial<PackManifest>;
      if (stagedManifest.packId !== packId) throw new Error("Pack ID mismatch");
      stagedVersion =
        typeof stagedManifest.packVersion === "string"
          ? stagedManifest.packVersion
          : "";
    } catch {
      return {
        stagingStatus: "stale",
        ...(distSha ? { distContentSha256: distSha } : {}),
        ...(stagedSha ? { stagedContentSha256: stagedSha } : {}),
        stagingDetails: "Staged manifest.json is unreadable",
      };
    }

    if (!stagedVersion || stagedVersion !== manifestVersion) {
      return {
        stagingStatus: "stale",
        stagedVersion,
        ...(distSha ? { distContentSha256: distSha } : {}),
        ...(stagedSha ? { stagedContentSha256: stagedSha } : {}),
        stagingDetails: `Staged v${stagedVersion} differs from source v${manifestVersion}`,
      };
    }

    let resolvedDistSha = distSha;
    let resolvedStagedSha = stagedSha;
    if (hasDist) {
      let matches = false;
      if (stagedMeta.contentSha256) {
        const distStageSha = getDistStageSha256(packDir);
        const stagedStageSha = getDirectoryStageSha256(dir);
        if (
          distStageSha !== null &&
          stagedStageSha !== null &&
          distStageSha === stagedMeta.contentSha256 &&
          stagedStageSha === stagedMeta.contentSha256
        ) {
          matches = true;
          resolvedDistSha = distStageSha;
          resolvedStagedSha = stagedStageSha;
        } else {
          const distContentSha = getDistContentSha256(packDir);
          const stagedContentSha = getDirectoryContentSha256(dir);
          matches =
            distContentSha !== null &&
            stagedContentSha !== null &&
            distContentSha === stagedMeta.contentSha256 &&
            stagedContentSha === stagedMeta.contentSha256;
          if (matches) {
            resolvedDistSha = distContentSha;
            resolvedStagedSha = stagedContentSha;
          }
        }
      } else {
        matches = ["manifest.json", "rules.es5.js"].every((name) =>
          fileDigestsMatch(
            resolveInsideDir(packDir, "dist", name),
            resolveInsideDir(dir, name),
          ),
        );
      }
      if (!matches) {
        return {
          stagingStatus: "stale",
          ...(stagedVersion ? { stagedVersion } : {}),
          ...(resolvedDistSha ? { distContentSha256: resolvedDistSha } : {}),
          ...(resolvedStagedSha
            ? { stagedContentSha256: resolvedStagedSha }
            : {}),
          stagingDetails:
            "Built dist/ differs from .local-packs/; re-run stage:packs",
        };
      }
    }
    return {
      stagingStatus: "fresh",
      ...(stagedVersion ? { stagedVersion } : {}),
      ...(resolvedDistSha ? { distContentSha256: resolvedDistSha } : {}),
      ...(resolvedStagedSha ? { stagedContentSha256: resolvedStagedSha } : {}),
    };
  } catch (err) {
    return {
      stagingStatus: "stale",
      ...(distSha ? { distContentSha256: distSha } : {}),
      stagingDetails: err instanceof Error ? err.message : String(err),
    };
  }
}

export type DoctorRuntimeContext = {
  getActiveSseStreams?: () => number;
  getJobStats?: () => {
    activeJobs: number;
    historyJobs: number;
    oldestRunningJobAgeMs?: number;
    truncatedJobs?: number;
    reapedOrphanJobs?: number;
  };
};

function scanQuarantinedSettingsBackups(settingsFile: string): string[] {
  try {
    const dir = path.dirname(path.resolve(settingsFile));
    const base = path.basename(settingsFile);
    const prefix = `${base}.corrupt.`;
    return fs
      .readdirSync(dir)
      .filter((name) => name.startsWith(prefix) && name.endsWith(".bak"))
      .sort()
      .reverse();
  } catch {
    return [];
  }
}

function describeSettingsPermissionHint(settingsFile: string): string {
  try {
    let p = path.dirname(path.resolve(settingsFile));
    while (!fs.existsSync(p)) {
      const next = path.dirname(p);
      if (next === p) return "";
      p = next;
    }
    const st = fs.lstatSync(p);
    return ` (uid=${process.geteuid?.() ?? "?"} gid=${process.getegid?.() ?? "?"}, dir uid=${st.uid} gid=${st.gid})`;
  } catch {
    return "";
  }
}

function checkArchiveRetention(nowMs = Date.now()): DoctorCheckItem {
  const ret = (
    status: DoctorCheckItem["status"],
    value: string,
    details: string,
  ): DoctorCheckItem => ({
    id: "archive-retention",
    label: "Archive Retention",
    status,
    value,
    details,
  });
  const rawDir = process.env.STUDIO_BACKUPS_DIR?.trim();
  if (!rawDir) return ret("ok", "Not mounted", "STUDIO_BACKUPS_DIR unset");
  const maxAge = Number(process.env.STUDIO_BACKUP_MAX_AGE_HOURS?.trim());
  const maxH =
    Number.isFinite(maxAge) && maxAge > 0
      ? maxAge
      : DEFAULT_BACKUP_MAX_AGE_HOURS;
  const dir = path.resolve(rawDir);
  const dStat = fs.lstatSync(dir, { throwIfNoEntry: false });
  if (!dStat || dStat.isSymbolicLink() || !dStat.isDirectory()) {
    return ret("warn", !dStat ? "Directory missing" : "Invalid path", dir);
  }
  let entries: string[];
  try {
    entries = fs.readdirSync(dir);
  } catch (e) {
    const c = (e as NodeJS.ErrnoException | null)?.code;
    return ret(
      "warn",
      c === "EACCES" || c === "EPERM" ? "Permission denied" : "Unreadable",
      `uid=${process.geteuid?.() ?? "?"} dir uid=${dStat.uid} gid=${dStat.gid}`,
    );
  }
  const fileStat = (p: string) => {
    const s = fs.lstatSync(p, { throwIfNoEntry: false });
    return s && !s.isSymbolicLink() && s.isFile() ? s : null;
  };
  const dumps: Array<{ n: string; sz: number; mt: number; sha: boolean }> = [];
  const staleTmp: string[] = [];
  for (const n of entries) {
    const abs = path.join(dir, n);
    const st = fileStat(abs);
    if (!st) continue;
    if (
      n.toLowerCase().endsWith(".tmp") &&
      nowMs - st.mtimeMs > STALE_BACKUP_TMP_GRACE_MS
    ) {
      staleTmp.push(n);
      continue;
    }
    if (n.startsWith(".") || !BACKUP_FILE_RE.test(n)) continue;
    const shaSt = fileStat(`${abs}.sha256`);
    let sha = false;
    if (shaSt && shaSt.size > 0 && shaSt.size <= 512) {
      try {
        sha = SHA256_LINE_RE.test(
          fs.readFileSync(`${abs}.sha256`, "utf8").trim(),
        );
      } catch {}
    }
    dumps.push({ n, sz: st.size, mt: st.mtimeMs, sha });
  }
  dumps.sort((a, b) => b.mt - a.mt || b.n.localeCompare(a.n));
  if (!dumps.length)
    return ret(
      "warn",
      staleTmp.length ? "Incomplete backup" : "No archives",
      staleTmp[0] ?? "No *.dump",
    );
  const top = dumps[0]!;
  const ageH = Math.max(0, nowMs - top.mt) / 3_600_000;
  if (top.sz <= 0) return ret("warn", "Empty latest archive", top.n);
  if (!top.sha) return ret("warn", "Missing .sha256", top.n);
  if (ageH > maxH)
    return ret(
      "warn",
      `Stale (${ageH.toFixed(1)}h old)`,
      `${top.n} > ${maxH}h`,
    );
  if (staleTmp.length)
    return ret("warn", "Stale temp file(s)", staleTmp.slice(0, 3).join(", "));
  return ret(
    "ok",
    `${ageH.toFixed(1)}h old (${dumps.length})`,
    `${top.n} (${top.sz} B)`,
  );
}

export async function runDoctorReport(
  registry: WorkspaceRegistry,
  runtimeContext?: DoctorRuntimeContext,
): Promise<DoctorReport> {
  const checks: DoctorCheckItem[] = [];

  // 1. Node.js version
  const nodeMajor = Number.parseInt(
    process.version.replace(/^v/, "").split(".")[0] ?? "0",
    10,
  );
  checks.push({
    id: "node",
    label: "Node.js Runtime",
    status: nodeMajor >= 22 ? "ok" : nodeMajor >= 20 ? "warn" : "error",
    value: process.version,
    details:
      nodeMajor >= 22
        ? "Matches recommended Node.js 22+ runtime."
        : "Recommended Node.js 22+ for native fetch/WebSocket and test runner.",
  });

  const hasPackageJson = fs.existsSync(
    path.join(registry.platformRoot, "package.json"),
  );
  const isContainer =
    !hasPackageJson ||
    process.env.STUDIO_CONTAINER === "1" ||
    process.env.STUDIO_CONTAINER === "true";

  // 2-4. Run npm, docker, and godot environment probes in parallel
  const npmCheckPromise: Promise<DoctorCheckItem> = probeNpmVersionCached(
    registry.platformRoot,
  ).then((npmRes) => ({
    id: "npm",
    label: "npm CLI",
    status: npmRes.exitCode === 0 ? "ok" : isContainer ? "warn" : "error",
    value:
      npmRes.exitCode === 0
        ? `v${npmRes.stdout.trim()}`
        : isContainer
          ? "Unavailable (container mode)"
          : "Unavailable",
    ...(npmRes.exitCode !== 0 && isContainer
      ? {
          details:
            "npm CLI is absent in this container image; workspace CLI gates are disabled.",
        }
      : npmRes.exitCode !== 0 && npmRes.stderr
        ? { details: npmRes.stderr.trim() }
        : {}),
  }));

  const dockerCheckPromise: Promise<DoctorCheckItem> = (async () => {
    if (isContainer && !fs.existsSync("/var/run/docker.sock")) {
      return {
        id: "docker",
        label: "Docker & Nakama Stack",
        status: "ok",
        value: "Skipped (container mode)",
        details:
          "Docker runs on the host outside the Pack Studio container; inspect live Nakama via Nakama Ops.",
      };
    }
    const dockerVer = await runSubprocess("docker", ["--version"], {
      cwd: registry.platformRoot,
      timeoutMs: 5000,
    });
    if (dockerVer.exitCode !== 0) {
      return isContainer
        ? {
            id: "docker",
            label: "Docker & Nakama Stack",
            status: "ok",
            value: "Skipped (container mode)",
            details:
              "Docker runs on the host outside the Pack Studio container; inspect live Nakama via Nakama Ops.",
          }
        : {
            id: "docker",
            label: "Docker & Nakama Stack",
            status: "warn",
            value: "Docker CLI not found",
            details:
              "Install Docker Desktop/Engine to run local Nakama + PostgreSQL.",
          };
    }
    const psRes = await runSubprocess(
      "docker",
      ["ps", "--format", "{{.Names}}\t{{.Status}}"],
      {
        cwd: registry.platformRoot,
        timeoutMs: 5000,
      },
    );
    if (psRes.exitCode !== 0) {
      return {
        id: "docker",
        label: "Docker & Nakama Stack",
        status: "warn",
        value: "Daemon offline",
        details: `${dockerVer.stdout.trim()} — Docker daemon is not running.`,
      };
    }
    const runningLines = psRes.stdout
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
    const stackLines = runningLines.filter((line) => {
      const [name = "", status = ""] = line.split("\t");
      return (
        /nakama|postgres/i.test(name) &&
        /^Up\b/i.test(status) &&
        !/unhealthy|restarting/i.test(status)
      );
    });
    const names = stackLines.map((line) => line.split("\t")[0]!);
    const ready = names.some(
      (name, i) =>
        /nakama/i.test(name) &&
        names.some((other, j) => j !== i && /postgres/i.test(other)),
    );
    return {
      id: "docker",
      label: "Docker & Nakama Stack",
      status: ready ? "ok" : "warn",
      value:
        stackLines.length > 0
          ? `${stackLines.length} stack container(s) running`
          : "No Nakama/Postgres containers running",
      details:
        stackLines.length > 0
          ? stackLines.join("; ")
          : `${dockerVer.stdout.trim()} — Start with: docker compose up -d --wait`,
    };
  })();

  const godotCheckPromise: Promise<DoctorCheckItem> = (async () => {
    const probe = await probeGodotBinaryCached(registry.platformRoot);
    if (probe.kind === "ok") {
      return {
        id: "godot",
        label: "Godot Desktop Binary",
        status: "ok",
        value: probe.versionText,
        details: probe.bin,
      };
    }
    if (probe.kind === "incompatible") {
      return {
        id: "godot",
        label: "Godot Desktop Binary",
        status: "warn",
        value: probe.versionText,
        details: "Expected Godot 4.3.x at " + probe.bin,
      };
    }
    return isContainer
      ? {
          id: "godot",
          label: "Godot Desktop Binary",
          status: "ok",
          value: "Skipped (container mode)",
          details:
            "Godot desktop binary is omitted inside the headless container; headless Godot tests run on the host or CI.",
        }
      : {
          id: "godot",
          label: "Godot Desktop Binary",
          status: "warn",
          value: "Not detected",
          details:
            "Set GODOT_BIN, install Godot 4.3 at ~/.local/bin/godot43, or add godot4/godot to PATH to run headless client tests.",
        };
  })();

  const [npmCheck, dockerCheck, godotCheck] = await Promise.all([
    npmCheckPromise,
    dockerCheckPromise,
    godotCheckPromise,
  ]);
  checks.push(npmCheck, dockerCheck, godotCheck);

  // 5. Kernel Protocol & SDK API versions
  checks.push({
    id: "protocol",
    label: "Platform Protocol",
    status: "ok",
    value: PLATFORM_PROTOCOL_VERSION,
    details: "@tcg/platform-kernel authoritative wire protocol.",
  });
  checks.push({
    id: "sdk",
    label: "SDK API Version",
    status: "ok",
    value: SDK_API_VERSION,
    details: "@tcg/sdk runtime surface injected into Goja packs.",
  });

  // 6. Nakama ES5 bundle budget check
  const bundlePath = path.join(
    registry.platformRoot,
    "nakama-server",
    "dist",
    "index.js",
  );
  if (!fs.existsSync(bundlePath)) {
    checks.push({
      id: "nakama-bundle",
      label: "Nakama ES5 Bundle",
      status: "warn",
      value: "Not built",
      details: "Run build:server to compile nakama-server/dist/index.js.",
    });
  } else {
    const sizeBytes = fs.statSync(bundlePath).size;
    const kb = (sizeBytes / 1024).toFixed(1);
    const pct = ((sizeBytes / NAKAMA_BUNDLE_BUDGET_BYTES) * 100).toFixed(1);
    const withinBudget = sizeBytes < NAKAMA_BUNDLE_BUDGET_BYTES;
    checks.push({
      id: "nakama-bundle",
      label: "Nakama ES5 Bundle",
      status: withinBudget ? "ok" : "error",
      value: `${kb} KB (${pct}% of 1.5 MB budget)`,
      details: bundlePath,
    });
  }

  // 7. Engine compatibility & staging staleness across EVERY discovered pack
  // Wrapped per-pack in try/catch so one corrupt pack never crashes /api/doctor.
  const stagedIndex = readStagedIndexCache(registry.platformRoot);
  const packs: DoctorPackCheck[] = [];
  let writablePacksCount = 0;
  let readOnlyPacksCount = 0;
  for (const discovered of registry.listDiscoveredPacks()) {
    const writable = isDirWritable(discovered.packDir);
    if (writable) writablePacksCount++;
    else readOnlyPacksCount++;
    try {
      const manifest = readPackManifest(discovered);
      const compat = checkEngineCompat(manifest.engineCompat);
      if (discovered.studioConfigError)
        compat.warnings.push(discovered.studioConfigError);
      const { hasDist, distFreshness } = computeDistFreshness(
        discovered,
        manifest,
      );
      const staging = inspectPackStaging(
        registry.platformRoot,
        discovered.packDir,
        manifest.packId,
        manifest.packVersion,
        hasDist,
        stagedIndex,
      );
      packs.push({
        trust: registry.getPackTrustInfo(discovered),
        ...(discovered.studioConfigError
          ? { studioConfigError: discovered.studioConfigError }
          : {}),
        packId: manifest.packId,
        packVersion: manifest.packVersion,
        source: discovered.source,
        packDir: discovered.packDir,
        compat,
        hasDist,
        distFreshness,
        writable,
        stagingStatus: staging.stagingStatus,
        ...(staging.stagedVersion !== undefined
          ? { stagedVersion: staging.stagedVersion }
          : {}),
        ...(staging.stagingDetails !== undefined
          ? { stagingDetails: staging.stagingDetails }
          : {}),
        ...(staging.distContentSha256 !== undefined
          ? { distContentSha256: staging.distContentSha256 }
          : {}),
        ...(staging.stagedContentSha256 !== undefined
          ? { stagedContentSha256: staging.stagedContentSha256 }
          : {}),
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      packs.push({
        trust: registry.getPackTrustInfo(discovered),
        ...(discovered.studioConfigError
          ? { studioConfigError: discovered.studioConfigError }
          : {}),
        packId: discovered.packId,
        packVersion: "unknown",
        source: discovered.source,
        packDir: discovered.packDir,
        compat: {
          ok: false,
          protocolVersion: PLATFORM_PROTOCOL_VERSION,
          sdkApiVersion: SDK_API_VERSION,
          errors: [`Failed to inspect pack manifest: ${message}`],
          warnings: [],
        },
        hasDist: false,
        distFreshness: "missing",
        writable,
        stagingStatus: "unstaged",
      });
    }
  }

  // 8. Staged .local-packs/index.json + staleness/orphan summary
  let stagedPacks: DoctorReport["stagedPacks"] = [];
  const staleStagedPacks = packs.filter((p) => p.stagingStatus === "stale");
  const packById = new Map(packs.map((p) => [p.packId, p]));
  const localPacksRoot = path.join(registry.platformRoot, ".local-packs");

  if (!stagedIndex.exists) {
    checks.push({
      id: "staged-packs",
      label: "Staged Nakama Packs",
      status: "warn",
      value: "None staged",
      details: "Run stage:packs to populate .local-packs/index.json.",
    });
  } else if (!stagedIndex.ok) {
    checks.push({
      id: "staged-packs",
      label: "Staged Nakama Packs",
      status: "error",
      value: "Corrupt index.json",
      details: stagedIndex.error,
    });
  } else {
    const seenStagedIds = new Set<string>();
    stagedPacks = stagedIndex.packs.map((sp) => {
      seenStagedIds.add(sp.packId);
      const sourcePack = packById.get(sp.packId);
      let stagedContentSha256 = sourcePack?.stagedContentSha256;
      if (
        stagedContentSha256 === undefined &&
        VALID_PACK_ID_RE.test(sp.packId)
      ) {
        const dir = resolveInsideDir(localPacksRoot, sp.packId);
        if (fs.existsSync(path.join(dir, "manifest.json"))) {
          stagedContentSha256 =
            getDirectoryStageSha256(dir) ??
            getDirectoryContentSha256(dir) ??
            undefined;
        }
      }
      return {
        ...sp,
        ...(sourcePack?.distContentSha256 !== undefined
          ? { distContentSha256: sourcePack.distContentSha256 }
          : {}),
        ...(stagedContentSha256 !== undefined ? { stagedContentSha256 } : {}),
        ...(sourcePack ? {} : { orphan: true }),
      };
    });
    if (fs.existsSync(localPacksRoot)) {
      try {
        for (const entry of fs.readdirSync(localPacksRoot, {
          withFileTypes: true,
        })) {
          if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
          if (!VALID_PACK_ID_RE.test(entry.name)) continue;
          if (seenStagedIds.has(entry.name)) continue;
          const dir = resolveInsideDir(localPacksRoot, entry.name);
          const stagedManifestPath = resolveInsideDir(dir, "manifest.json");
          if (
            !fs.existsSync(stagedManifestPath) &&
            !fs.existsSync(resolveInsideDir(dir, "rules.es5.js"))
          ) {
            continue;
          }
          let stagedVersion = "unknown";
          try {
            const m = JSON.parse(
              fs.readFileSync(stagedManifestPath, "utf8"),
            ) as Partial<PackManifest>;
            if (typeof m.packVersion === "string" && m.packVersion) {
              stagedVersion = m.packVersion;
            }
          } catch {
            // Leave stagedVersion as "unknown"
          }
          const stagedContentSha256 =
            getDirectoryStageSha256(dir) ??
            getDirectoryContentSha256(dir) ??
            undefined;
          const sourcePack = packById.get(entry.name);
          stagedPacks.push({
            packId: entry.name,
            packVersion: stagedVersion,
            manifestPath: `packs/${entry.name}/manifest.json`,
            rulesPath: `packs/${entry.name}/rules.es5.js`,
            ...(sourcePack?.distContentSha256 !== undefined
              ? { distContentSha256: sourcePack.distContentSha256 }
              : {}),
            ...(stagedContentSha256 !== undefined
              ? { stagedContentSha256 }
              : {}),
            orphan: true,
          });
        }
      } catch {
        // Ignore directory listing failures
      }
    }
    const hasStale = staleStagedPacks.length > 0;
    const orphanCount = stagedPacks.filter((p) => p.orphan).length;
    const summaryNames =
      stagedPacks.map((p) => `${p.packId}@${p.packVersion}`).join(", ") ||
      "Empty index.json";
    checks.push({
      id: "staged-packs",
      label: "Staged Nakama Packs",
      status:
        stagedPacks.length === 0 || hasStale || orphanCount > 0 ? "warn" : "ok",
      value: hasStale
        ? `${stagedPacks.length} staged (${staleStagedPacks.length} stale)`
        : orphanCount > 0
          ? `${stagedPacks.length} staged (${orphanCount} orphan)`
          : `${stagedPacks.length} pack(s) staged`,
      details: hasStale
        ? `Stale: ${staleStagedPacks.map((p) => p.packId).join(", ")} — re-run stage:packs. Current: ${summaryNames}`
        : summaryNames,
    });
  }

  const recoveryWarning = registry.getSettingsRecoveryWarning();
  if (recoveryWarning) {
    checks.push({
      id: "settings-recovery",
      label: "Local Settings Recovery",
      status: "warn",
      value: "Quarantined",
      details: recoveryWarning,
    });
  } else {
    const quarantinedBackups = scanQuarantinedSettingsBackups(
      registry.settingsFile,
    );
    if (quarantinedBackups.length > 0) {
      checks.push({
        id: "settings-recovery",
        label: "Local Settings Recovery",
        status: "warn",
        value: "Quarantined",
        details: `Detected ${quarantinedBackups.length} quarantined settings backup(s) (${quarantinedBackups[0]}). Review and delete stale .bak files when no longer needed.`,
      });
    }
  }
  const dupPackWarnings = registry.getDuplicatePackShadowingWarnings();
  if (dupPackWarnings.length > 0) {
    checks.push({
      id: "duplicate-packs",
      label: "Duplicate Pack IDs",
      status: "warn",
      value: `${dupPackWarnings.length} shadowed`,
      details: dupPackWarnings
        .map(
          (w) =>
            `${w.packId} (active: ${w.activeDir}, shadowed: ${w.shadowedDir})`,
        )
        .join("; "),
    });
  }
  checks.push(checkArchiveRetention());

  const writableSettings = isPathWritableOrCreatable(registry.settingsFile);
  const bindHost = process.env.STUDIO_BIND_HOST?.trim().toLowerCase() ?? "";
  const nonLoopbackBind =
    bindHost !== "" &&
    !new Set(["127.0.0.1", "localhost", "::1", "[::1]"]).has(bindHost);
  const packCaches = getPackCacheStats();
  const authoringCaches = getAuthoringCacheStats();
  const jobStats = runtimeContext?.getJobStats?.() ?? {
    activeJobs: 0,
    historyJobs: 0,
  };
  const runtime = {
    mode: isContainer ? ("container" as const) : ("workspace" as const),
    hasNpm: npmCheck.status === "ok",
    hasPackageJson,
    nonLoopbackBind,
    hasAllowedHosts: Boolean(process.env.STUDIO_ALLOWED_HOSTS?.trim()),
    hasAllowedOrigins: Boolean(process.env.STUDIO_ALLOWED_ORIGINS?.trim()),
    writableSettings,
    writablePacksCount,
    readOnlyPacksCount,
    uptimeSec: Math.max(0, Math.floor(process.uptime())),
    rssBytes: Math.max(0, process.memoryUsage().rss),
    activeSseStreams: Math.max(
      0,
      Math.trunc(runtimeContext?.getActiveSseStreams?.() ?? 0),
    ),
    activeJobs: Math.max(0, Math.trunc(jobStats.activeJobs)),
    historyJobs: Math.max(0, Math.trunc(jobStats.historyJobs)),
    ...(jobStats.oldestRunningJobAgeMs !== undefined
      ? {
          oldestRunningJobAgeMs: Math.max(
            0,
            Math.trunc(jobStats.oldestRunningJobAgeMs),
          ),
        }
      : {}),
    packMutex: packMutex.getStats(),
    ...(jobStats.truncatedJobs !== undefined
      ? { truncatedJobs: Math.max(0, Math.trunc(jobStats.truncatedJobs)) }
      : {}),
    ...(jobStats.reapedOrphanJobs !== undefined
      ? { reapedOrphanJobs: Math.max(0, Math.trunc(jobStats.reapedOrphanJobs)) }
      : {}),
    cacheCounts: {
      cardFiles: packCaches.cardFiles,
      catalogIndexes: packCaches.catalogIndexes,
      authoringStores: authoringCaches.authoringStores,
      cardFileBytes: packCaches.cardFileBytes,
      distCaches: packCaches.distCaches,
    },
    llmStats: getLlmRuntimeStats(),
  };
  const insecureNonLoopback =
    nonLoopbackBind && !Boolean(process.env.STUDIO_ALLOWED_HOSTS?.trim());
  const settingsPermHint =
    isContainer && !writableSettings
      ? describeSettingsPermissionHint(registry.settingsFile)
      : "";
  checks.push({
    id: "studio-runtime",
    label: "Pack Studio Runtime",
    status:
      (!isContainer && readOnlyPacksCount > 0) ||
      !writableSettings ||
      insecureNonLoopback
        ? "warn"
        : "ok",
    value: isContainer
      ? "Container mode"
      : readOnlyPacksCount > 0
        ? `Workspace (${readOnlyPacksCount} read-only pack(s))`
        : "Workspace",
    details: `${writablePacksCount} writable / ${readOnlyPacksCount} read-only pack(s); settings ${writableSettings ? "writable" : "read-only"}${settingsPermHint}.`,
  });

  return {
    generatedAt: new Date().toISOString(),
    platformRoot: registry.platformRoot,
    protocolVersion: PLATFORM_PROTOCOL_VERSION,
    sdkApiVersion: SDK_API_VERSION,
    runtime,
    checks,
    stagedPacks,
    packs,
  };
}

export type PlatformDoctorTask =
  | "ci:fast"
  | "format:check"
  | "build:server"
  | "stage:packs"
  | "test:godot"
  | "test:nakama-smoke";

export type PackDoctorTask =
  "pack:typecheck" | "pack:test" | "pack:build" | "pack:audit";

export const PACK_TASK_NAMES: ReadonlyArray<PackDoctorTask> = [
  "pack:typecheck",
  "pack:test",
  "pack:build",
  "pack:audit",
];

const PLATFORM_TASK_SPECS: Record<
  PlatformDoctorTask,
  { label: string; executable: string; args: string[] }
> = {
  "ci:fast": {
    label: "Platform CI Fast Gate",
    executable: "npm",
    args: ["run", "ci:fast"],
  },
  "format:check": {
    label: "Prettier Format Check",
    executable: "npm",
    args: ["run", "format:check"],
  },
  "build:server": {
    label: "Build Nakama ES5 Server",
    executable: "npm",
    args: ["run", "build:server"],
  },
  "stage:packs": {
    label: "Stage All Built Packs to .local-packs",
    executable: "npm",
    args: ["run", "stage:packs"],
  },
  "test:godot": {
    label: "Godot 4.3 Headless Test Suite",
    executable: "npm",
    args: ["run", "test:godot"],
  },
  "test:nakama-smoke": {
    label: "Nakama Live Docker Smoke Test",
    executable: "npm",
    args: ["run", "test:nakama-smoke"],
  },
};

export const PLATFORM_TASK_NAMES = Object.keys(
  PLATFORM_TASK_SPECS,
) as ReadonlyArray<PlatformDoctorTask>;

export function runDoctorTask(
  registry: WorkspaceRegistry,
  jobManager: JobManager,
  task: string,
  packId?: string,
): JobRecord {
  if (Object.prototype.hasOwnProperty.call(PLATFORM_TASK_SPECS, task)) {
    if (!fs.existsSync(path.join(registry.platformRoot, "package.json"))) {
      throw new StudioError(
        409,
        "HOOK_UNCONFIGURED",
        `Task '${task}' requires a workspace checkout with package.json (unavailable in container runtime)`,
      );
    }
    const spec = PLATFORM_TASK_SPECS[task as PlatformDoctorTask];
    const env: NodeJS.ProcessEnv = {};

    if (task === "stage:packs") {
      const externalBuiltDists: string[] = [];
      for (const pack of registry.listDiscoveredPacks()) {
        if (pack.source === "builtin" && pack.packId === "demo-elements") {
          continue;
        }
        const distDir = path.join(pack.packDir, "dist");
        if (fs.existsSync(path.join(distDir, "manifest.json"))) {
          externalBuiltDists.push(distDir);
        }
      }
      if (externalBuiltDists.length > 0) {
        env.TCG_PACKS = externalBuiltDists.join(",");
      }
    }

    if (task === "test:godot") {
      const godotBin = resolveGodotBinarySync();
      if (godotBin) {
        env.GODOT_BIN = godotBin;
      }
    }

    if (task === "test:nakama-smoke") {
      const settings = registry.getSettings();
      env.NAKAMA_HTTP_URL = settings.nakama.httpUrl;
      env.NAKAMA_SERVER_KEY = settings.nakama.serverKey;
    }

    return jobManager.startJob({
      task,
      label: spec.label,
      executable: spec.executable,
      args: spec.args,
      cwd: registry.platformRoot,
      env,
    });
  }

  if (
    task === "pack:typecheck" ||
    task === "pack:test" ||
    task === "pack:build" ||
    task === "pack:audit"
  ) {
    const trimmedPackId = typeof packId === "string" ? packId.trim() : "";
    if (!trimmedPackId) {
      throw new StudioError(
        400,
        "PACK_ID_REQUIRED",
        `Task '${task}' requires a packId`,
      );
    }
    const pack = registry.getDiscoveredPack(trimmedPackId);
    registry.assertPackTrusted(pack, task);
    if (task === "pack:build" && !isDirWritable(pack.packDir)) {
      throw new StudioError(
        403,
        "READ_ONLY_PACK",
        `Pack '${pack.packId}' is mounted read-only and cannot be built`,
      );
    }
    const cmds = pack.studioConfig?.commands;
    let commandStr: string | undefined;
    if (task === "pack:typecheck") {
      commandStr = cmds?.typecheck ?? "npm run typecheck";
    } else if (task === "pack:test") {
      commandStr = cmds?.test ?? "npm test";
    } else if (task === "pack:build") {
      commandStr = cmds?.build ?? "npm run build";
    } else {
      commandStr = cmds?.audit;
      if (!commandStr) {
        throw new StudioError(
          400,
          "AUDIT_COMMAND_UNCONFIGURED",
          `Pack '${pack.packId}' does not define commands.audit in studio.config.json`,
        );
      }
    }

    const parsed = parseCommandString(commandStr);
    return jobManager.startJob({
      task,
      label: `${pack.packId} — ${task.replace("pack:", "")}`,
      executable: parsed.executable,
      args: parsed.args,
      cwd: pack.packDir,
    });
  }

  throw new StudioError(
    400,
    "UNKNOWN_TASK",
    `Task '${task}' is not in the whitelisted runner commands`,
  );
}
