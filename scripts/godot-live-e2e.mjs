#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const GODOT_PROJECT = path.join(ROOT, "godot-client");

function findGodotBinary() {
  const candidates = [
    process.env.GODOT_BIN,
    path.join(os.homedir(), ".local/bin/godot43"),
    "godot4",
    "godot",
  ].filter(Boolean);

  const skipped = [];
  for (const bin of candidates) {
    if (bin.includes("/") && !fs.existsSync(bin)) continue;
    const probe = spawnSync(bin, ["--version"], {
      encoding: "utf8",
      timeout: 10_000,
    });
    const version = probe.stdout?.trim() || "";
    if (probe.status === 0 && /^4\.3(?:\.|-|$)/.test(version))
      return { bin, version };
    if (probe.status === 0) skipped.push(bin + " (" + version + ")");
  }
  if (skipped.length)
    console.error("Skipped incompatible Godot versions:", skipped.join(", "));
  return null;
}

const found = findGodotBinary();
if (!found) {
  console.error(
    "Godot 4.3 binary not found. Set GODOT_BIN=/path/to/godot43 or install Godot 4.3.",
  );
  process.exit(1);
}

console.log(`Using Godot: ${found.bin} (${found.version})`);

// Ensure class_name global script cache is imported on fresh checkouts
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
  console.error(
    "Godot import failed:",
    imp.error?.message || imp.signal || imp.status,
  );
  process.exit(imp.status || 1);
}

const run = spawnSync(
  found.bin,
  [
    "--headless",
    "--path",
    GODOT_PROJECT,
    "--script",
    "res://tests/run_live_e2e.gd",
  ],
  { encoding: "utf8", timeout: 120_000 },
);

process.stdout.write(run.stdout || "");
process.stderr.write(run.stderr || "");

if (run.error) console.error(run.error.message);
const combined = `${run.stdout || ""}\n${run.stderr || ""}`;
if (
  run.error ||
  run.status !== 0 ||
  combined.includes("SCRIPT ERROR:") ||
  combined.includes("Parse Error:")
) {
  console.error("Godot live E2E test suite failed.");
  process.exit(run.status || 1);
}
