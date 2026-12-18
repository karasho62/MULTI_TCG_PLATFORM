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

export function runGodotScript({
  scriptResPath,
  expectedBanner,
  suiteName,
  timeoutMs = 120_000,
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
  if (!fs.existsSync(GODOT_PROJECT)) {
    console.error(`Godot project directory not found: ${GODOT_PROJECT}`);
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

  // Ensure class_name global script cache is imported on fresh checkouts.
  const imp = spawnSync(
    found.bin,
    [
      "--headless",
      "--import",
      "--quit",
      "--path",
      GODOT_PROJECT,
      // Avoid macOS font lookup flooding the import pipe in headless environments.
      ...(process.platform === "darwin" ? ["--text-driver", "Dummy"] : []),
    ],
    {
      stdio: "pipe",
      encoding: "utf8",
      timeout: 60_000,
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

  const run = spawnSync(
    found.bin,
    ["--headless", "--path", GODOT_PROJECT, "--script", scriptResPath],
    { encoding: "utf8", timeout: timeoutMs },
  );

  process.stdout.write(run.stdout || "");
  process.stderr.write(run.stderr || "");

  if (run.error || run.signal) {
    const reason =
      run.error?.code === "ETIMEDOUT"
        ? `timed out after ${Math.round(timeoutMs / 1000)}s`
        : run.error?.message || `terminated by signal ${run.signal}`;
    console.error(`${suiteName} execution error: ${reason}`);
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
