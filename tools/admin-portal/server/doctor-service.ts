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

function fileDigestsMatch(pathA: string, pathB: string): boolean {
  try {
    const statA = fs.statSync(pathA);
    const statB = fs.statSync(pathB);
    if (!statA.isFile() || !statB.isFile() || statA.size !== statB.size) {
      return false;
    }
    const shaA = crypto
      .createHash("sha256")
      .update(fs.readFileSync(pathA))
      .digest("hex");
    const shaB = crypto
      .createHash("sha256")
      .update(fs.readFileSync(pathB))
      .digest("hex");
    return shaA === shaB;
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
} {
  try {
    if (!VALID_PACK_ID_RE.test(packId)) throw new Error("Invalid packId");
    const root = resolveInsideDir(platformRoot, ".local-packs");
    const dir = resolveInsideDir(root, packId);
    const stagedManifestPath = resolveInsideDir(dir, "manifest.json");
    const stagedRulesPath = resolveInsideDir(dir, "rules.es5.js");
    if (!fs.existsSync(stagedManifestPath)) {
      return {
        stagingStatus: "unstaged",
        stagingDetails: hasDist
          ? "Built dist/ is not staged in .local-packs/; run stage:packs"
          : "Not staged in .local-packs/ (run pack:build then stage:packs)",
      };
    }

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
        stagingDetails: "Staged manifest.json is unreadable",
      };
    }

    if (!stagedVersion || stagedVersion !== manifestVersion) {
      return {
        stagingStatus: "stale",
        stagedVersion,
        stagingDetails: `Staged v${stagedVersion} differs from source v${manifestVersion}`,
      };
    }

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
        } else {
          const distSha256 = getDistContentSha256(packDir);
          const stagedSha256 = getDirectoryContentSha256(dir);
          matches =
            distSha256 !== null &&
            stagedSha256 !== null &&
            distSha256 === stagedMeta.contentSha256 &&
            stagedSha256 === stagedMeta.contentSha256;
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
          stagingDetails:
            "Built dist/ differs from .local-packs/; re-run stage:packs",
        };
      }
    }
    return {
      stagingStatus: "fresh",
      ...(stagedVersion ? { stagedVersion } : {}),
    };
  } catch (err) {
    return {
      stagingStatus: "stale",
      stagingDetails: err instanceof Error ? err.message : String(err),
    };
  }
}

export type DoctorRuntimeContext = {
  getActiveSseStreams?: () => number;
  getJobStats?: () => { activeJobs: number; historyJobs: number };
};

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
  const npmCheckPromise: Promise<DoctorCheckItem> = runSubprocess(
    "npm",
    ["--version"],
    {
      cwd: registry.platformRoot,
      timeoutMs: 5000,
    },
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
    const probe = await probeGodotBinary(registry.platformRoot);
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

  // 8. Staged .local-packs/index.json + staleness summary
  let stagedPacks: DoctorReport["stagedPacks"] = [];
  const staleStagedPacks = packs.filter((p) => p.stagingStatus === "stale");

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
    stagedPacks = stagedIndex.packs;
    const hasStale = staleStagedPacks.length > 0;
    const summaryNames =
      stagedPacks.map((p) => `${p.packId}@${p.packVersion}`).join(", ") ||
      "Empty index.json";
    checks.push({
      id: "staged-packs",
      label: "Staged Nakama Packs",
      status: stagedPacks.length === 0 || hasStale ? "warn" : "ok",
      value: hasStale
        ? `${stagedPacks.length} staged (${staleStagedPacks.length} stale)`
        : `${stagedPacks.length} pack(s) staged`,
      details: hasStale
        ? `Stale: ${staleStagedPacks.map((p) => p.packId).join(", ")} — re-run stage:packs. Current: ${summaryNames}`
        : summaryNames,
    });
  }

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
    cacheCounts: {
      cardFiles: packCaches.cardFiles,
      catalogIndexes: packCaches.catalogIndexes,
      authoringStores: authoringCaches.authoringStores,
    },
    llmStats: getLlmRuntimeStats(),
  };
  const insecureNonLoopback =
    nonLoopbackBind && !Boolean(process.env.STUDIO_ALLOWED_HOSTS?.trim());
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
    details: `${writablePacksCount} writable / ${readOnlyPacksCount} read-only pack(s); settings ${writableSettings ? "writable" : "read-only"}.`,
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
