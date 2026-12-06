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

  for (const bin of candidates) {
    if (bin.includes("/") && !fs.existsSync(bin)) continue;
    const probe = spawnSync(bin, ["--version"], { encoding: "utf8" });
    if (probe.status === 0) {
      return { bin, version: probe.stdout.trim() };
    }
  }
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
spawnSync(
  found.bin,
  ["--headless", "--import", "--quit", "--path", GODOT_PROJECT],
  { stdio: "pipe", encoding: "utf8" },
);

const run = spawnSync(
  found.bin,
  [
    "--headless",
    "--path",
    GODOT_PROJECT,
    "--script",
    "res://tests/run_live_e2e.gd",
  ],
  { encoding: "utf8", timeout: 120000 },
);

process.stdout.write(run.stdout || "");
process.stderr.write(run.stderr || "");

const combined = `${run.stdout || ""}\n${run.stderr || ""}`;
if (
  run.status !== 0 ||
  combined.includes("SCRIPT ERROR:") ||
  combined.includes("Parse Error:")
) {
  console.error("Godot live E2E test suite failed.");
  process.exit(run.status || 1);
}
