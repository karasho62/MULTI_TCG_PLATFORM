#!/usr/bin/env node
import { runGodotScript } from "./godot-runner.mjs";

const timeoutMs = Number(process.env.GODOT_TIMEOUT_MS) || 180_000;

runGodotScript({
  scriptResPath: "res://tests/run_live_e2e.gd",
  expectedBanner: "=== ALL LIVE GODOT E2E TESTS PASSED ===",
  suiteName: "Godot live E2E test suite",
  timeoutMs,
});
