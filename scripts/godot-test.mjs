#!/usr/bin/env node
import { runGodotScript } from "./godot-runner.mjs";

runGodotScript({
  scriptResPath: "res://tests/run_all.gd",
  expectedBanner: "=== ALL GODOT CLIENT TESTS PASSED ===",
  suiteName: "Godot headless test suite",
});
