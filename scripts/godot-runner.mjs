import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const GODOT_PROJECT = path.join(ROOT, "godot-client");

export function findGodotBinary() {
  const candidates = [
    process.env.GODOT_BIN,
    path.join(os.homedir(), ".local/bin/godot43"),
    "/Applications/Godot.app/Contents/MacOS/Godot",
    path.join(os.homedir(), "Applications/Godot.app/Contents/MacOS/Godot"),
    "godot4",
    "godot",
  ].filter(Boolean);

  const skipped = [];
  for (const bin of candidates) {
    if (bin.includes("/") || bin.includes("\\")) {
      const stat = fs.statSync(bin, { throwIfNoEntry: false });
      if (!stat) {
        if (bin === process.env.GODOT_BIN)
          console.warn(`GODOT_BIN path does not exist: ${bin}`);
        continue;
      }
      if (stat.isDirectory()) {
        if (bin === process.env.GODOT_BIN)
          console.warn(
            `GODOT_BIN points to a directory, expected executable binary: ${bin}`,
          );
        continue;
      }
    }
    const probe = spawnSync(bin, ["--version"], {
      encoding: "utf8",
      timeout: 10_000,
    });
    const version = probe.stdout?.trim() || "";
    if (!probe.error && probe.status === 0 && /^4\.3(?:\.|-|$)/.test(version))
      return { bin, version };
    if (!probe.error && probe.status === 0) skipped.push(`${bin} (${version})`);
    else if (bin === process.env.GODOT_BIN) {
      const detail =
        probe.error?.message || probe.signal || `exit ${probe.status}`;
      console.warn(`GODOT_BIN failed version check (${detail}): ${bin}`);
    }
  }
  if (skipped.length) {
    console.error("Skipped incompatible Godot versions:", skipped.join(", "));
  }
  return null;
}

const GODOT_WATCHED_EXTS = new Set([
  ".gd",
  ".tscn",
  ".tres",
  ".import",
  ".svg",
]);

function hasNewerProjectInput(dir, thresholdMs) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (hasNewerProjectInput(full, thresholdMs)) return true;
    } else if (entry.isFile()) {
      if (
        entry.name === "project.godot" ||
        GODOT_WATCHED_EXTS.has(path.extname(entry.name).toLowerCase())
      ) {
        if (fs.statSync(full).mtimeMs > thresholdMs) return true;
      }
    }
  }
  return false;
}

export function needsGodotImport(projectDir = GODOT_PROJECT) {
  if (process.env.GODOT_FORCE_IMPORT === "1") return true;
  const classCache = path.join(
    projectDir,
    ".godot",
    "global_script_class_cache.cfg",
  );
  const uidCache = path.join(projectDir, ".godot", "uid_cache.bin");
  const classStat = fs.statSync(classCache, { throwIfNoEntry: false });
  const uidStat = fs.statSync(uidCache, { throwIfNoEntry: false });
  if (!classStat || !uidStat) return true;
  const thresholdMs = Math.min(classStat.mtimeMs, uidStat.mtimeMs);
  return hasNewerProjectInput(projectDir, thresholdMs);
}

export function resolveNakamaHttpUrl(env = process.env) {
  const rawUrl =
    typeof env.NAKAMA_HTTP_URL === "string" ? env.NAKAMA_HTTP_URL.trim() : "";
  if (rawUrl) {
    let parsed;
    try {
      parsed = new URL(rawUrl);
    } catch (err) {
      throw new Error(`Invalid NAKAMA_HTTP_URL "${rawUrl}": ${err.message}`, {
        cause: err,
      });
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new Error(
        `Invalid NAKAMA_HTTP_URL protocol "${parsed.protocol}": expected http: or https:`,
      );
    }
    if (parsed.username || parsed.password) {
      throw new Error(
        "Invalid NAKAMA_HTTP_URL: embedded credentials are not allowed",
      );
    }
    if (parsed.search || parsed.hash) {
      throw new Error(
        `Invalid NAKAMA_HTTP_URL "${rawUrl}": query strings and hash fragments are not supported`,
      );
    }
    return `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}`;
  }
  if (
    env.NAKAMA_HTTP_PORT !== undefined &&
    String(env.NAKAMA_HTTP_PORT).trim() !== ""
  ) {
    const rawPort = String(env.NAKAMA_HTTP_PORT).trim();
    if (!/^\d+$/.test(rawPort)) {
      throw new Error(
        `Invalid NAKAMA_HTTP_PORT "${rawPort}": expected integer in 1..65535`,
      );
    }
    const port = Number(rawPort);
    if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
      throw new Error(
        `Invalid NAKAMA_HTTP_PORT "${rawPort}": port must be between 1 and 65535`,
      );
    }
    return `http://127.0.0.1:${port}`;
  }
  return null;
}

function validateSafeLogFilePath(rawPath) {
  const trimmed = typeof rawPath === "string" ? rawPath.trim() : "";
  if (!trimmed) return null;
  const resolved = path.resolve(trimmed);
  const existing = fs.lstatSync(resolved, { throwIfNoEntry: false });
  if (existing) {
    if (existing.isSymbolicLink()) {
      throw new Error(`GODOT_LOG_FILE must not be a symlink: ${resolved}`);
    }
    if (existing.isDirectory()) {
      throw new Error(`GODOT_LOG_FILE points to a directory: ${resolved}`);
    }
  }
  let dir = path.dirname(resolved);
  const root = path.parse(dir).root;
  while (dir && dir !== root) {
    const st = fs.lstatSync(dir, { throwIfNoEntry: false });
    if (st) {
      if (st.isSymbolicLink()) {
        throw new Error(
          `GODOT_LOG_FILE parent directory must not be a symlink: ${dir}`,
        );
      }
      if (!st.isDirectory()) {
        throw new Error(
          `GODOT_LOG_FILE parent path is not a directory: ${dir}`,
        );
      }
      break;
    }
    dir = path.dirname(dir);
  }
  return resolved;
}

export function runGodotScript({
  scriptResPath,
  expectedBanner,
  suiteName,
  timeoutMs = 120_000,
  projectDir = GODOT_PROJECT,
  env = process.env,
}) {
  if (
    typeof scriptResPath !== "string" ||
    !scriptResPath.startsWith("res://")
  ) {
    console.error(`Invalid Godot script path: ${String(scriptResPath)}`);
    process.exit(1);
  }
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    console.error(`Invalid Godot timeoutMs: ${String(timeoutMs)}`);
    process.exit(1);
  }
  if (!fs.existsSync(projectDir)) {
    console.error(`Godot project directory not found: ${projectDir}`);
    process.exit(1);
  }
  let nakamaUrl = null;
  let logFile = null;
  try {
    nakamaUrl = resolveNakamaHttpUrl(env);
    logFile = validateSafeLogFilePath(env.GODOT_LOG_FILE);
  } catch (err) {
    console.error(err?.message || String(err));
    process.exit(1);
  }
  const found = findGodotBinary();
  if (!found) {
    console.error(
      "Godot 4.3 binary not found. Set GODOT_BIN=/path/to/godot43 or install Godot 4.3.",
    );
    process.exit(1);
  }

  console.log(`Using Godot: ${found.bin} (${found.version})`);

  // Ensure class_name global script cache is imported when missing or stale.
  if (needsGodotImport(projectDir)) {
    const imp = spawnSync(
      found.bin,
      [
        "--headless",
        "--import",
        "--quit",
        "--path",
        projectDir,
        // Avoid macOS font lookup flooding the import pipe in headless environments.
        ...(process.platform === "darwin" ? ["--text-driver", "Dummy"] : []),
      ],
      {
        stdio: "pipe",
        encoding: "utf8",
        timeout: 60_000,
        maxBuffer: 10 * 1024 * 1024,
      },
    );
    if (imp.error || imp.status !== 0) {
      process.stdout.write(imp.stdout || "");
      process.stderr.write(imp.stderr || "");
      const reason =
        imp.error?.code === "ETIMEDOUT"
          ? "timed out after 60s"
          : imp.error?.message || imp.signal || imp.status;
      console.error(`Godot import failed (${reason}).`);
      process.exit(imp.status || 1);
    }
  } else {
    console.log("Skipping Godot --import (.godot cache is up to date)");
  }

  const childEnv = nakamaUrl ? { ...env, NAKAMA_HTTP_URL: nakamaUrl } : env;
  const run = spawnSync(
    found.bin,
    ["--headless", "--path", projectDir, "--script", scriptResPath],
    {
      encoding: "utf8",
      timeout: timeoutMs,
      maxBuffer: 10 * 1024 * 1024,
      env: childEnv,
    },
  );

  const stdoutText = run.stdout || "";
  const stderrText = run.stderr || "";
  process.stdout.write(stdoutText);
  process.stderr.write(stderrText);

  let execErrorLine = "";
  if (run.error || run.signal) {
    const reason =
      run.error?.code === "ETIMEDOUT"
        ? `timed out after ${Math.round(timeoutMs / 1000)}s`
        : run.error?.message || `terminated by signal ${run.signal}`;
    execErrorLine = `${suiteName} execution error: ${reason}`;
    console.error(execErrorLine);
  }
  if (logFile) {
    try {
      fs.mkdirSync(path.dirname(logFile), { recursive: true });
      const postStat = fs.lstatSync(logFile, { throwIfNoEntry: false });
      if (postStat?.isSymbolicLink() || postStat?.isDirectory()) {
        throw new Error(`Unsafe GODOT_LOG_FILE target: ${logFile}`);
      }
      const chunks = [];
      if (stdoutText) chunks.push(stdoutText);
      if (stderrText) chunks.push(stderrText);
      if (execErrorLine) chunks.push(execErrorLine + "\n");
      fs.writeFileSync(logFile, chunks.join(""), { encoding: "utf8" });
    } catch (err) {
      console.error(
        `Failed to write GODOT_LOG_FILE (${logFile}): ${err?.message || err}`,
      );
      process.exit(1);
    }
  }
  const combined = `${run.stdout || ""}\n${run.stderr || ""}`;
  const summaryMatch = combined.match(
    /Passed assertions:\s*(\d+),\s*Failed:\s*(\d+)/,
  );
  const passedCount = summaryMatch ? Number(summaryMatch[1]) : 0;
  const failedCount = summaryMatch ? Number(summaryMatch[2]) : -1;
  const hasBanner = !expectedBanner || combined.includes(expectedBanner);
  if (
    run.error ||
    run.signal ||
    run.status !== 0 ||
    combined.includes("SCRIPT ERROR:") ||
    combined.includes("Parse Error:") ||
    !summaryMatch ||
    passedCount <= 0 ||
    failedCount !== 0 ||
    !hasBanner
  ) {
    if (!summaryMatch) {
      console.error(`${suiteName} did not print an assertion summary line.`);
    } else if (failedCount !== 0 || passedCount <= 0) {
      console.error(
        `${suiteName} assertion summary invalid (passed=${passedCount}, failed=${failedCount}).`,
      );
    } else if (!hasBanner) {
      console.error(
        `${suiteName} missing expected completion banner: ${expectedBanner}`,
      );
    }
    console.error(`${suiteName} failed.`);
    process.exit(run.status || 1);
  }
}
