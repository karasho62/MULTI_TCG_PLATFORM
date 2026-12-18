#!/usr/bin/env node
/**
 * Builds the slim IP-free Nakama 3.34 Goja ES5 runtime bundle (`dist/index.js`).
 * Asserts strict ES5 AST validity via acorn and enforces a < 1.5 MB size budget.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import esbuild from "esbuild";
import ts from "typescript";
import * as acorn from "acorn";
import { parseAndValidateEs5 } from "@tcg/sdk/es5-ast-guard";

const DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ENTRY = path.join(DIR, "src", "index.ts");
const OUT_DIR = path.join(DIR, "dist");
const OUT_FILE = path.join(OUT_DIR, "index.js");

const bundled = await esbuild.build({
  entryPoints: [ENTRY],
  bundle: true,
  write: false,
  format: "iife",
  globalName: "TcgPlatformHost",
  platform: "browser",
  target: "es2018",
});

const transpiled = ts.transpileModule(bundled.outputFiles[0].text, {
  compilerOptions: {
    target: ts.ScriptTarget.ES5,
    module: ts.ModuleKind.None,
    downlevelIteration: true,
  },
}).outputText;

const minified = await esbuild.transform(transpiled, {
  minify: true,
  target: "es5",
  loader: "js",
});

// Unminified top-level Goja global declarations required by Nakama's AST callback extractor
const globalWrapper = `
var rpcHealth = function(ctx, logger, nk, payload) { return TcgPlatformHost.rpcHealth(ctx, logger, nk, payload); };
var rpcMetrics = function(ctx, logger, nk, payload) { return TcgPlatformHost.rpcMetrics(ctx, logger, nk, payload); };
var rpcOpsPruneRooms = function(ctx, logger, nk, payload) { return TcgPlatformHost.rpcOpsPruneRooms(ctx, logger, nk, payload); };
var rpcOpsPruneReplays = function(ctx, logger, nk, payload) { return TcgPlatformHost.rpcOpsPruneReplays(ctx, logger, nk, payload); };
var rpcListPacks = function(ctx, logger, nk, payload) { return TcgPlatformHost.rpcListPacks(ctx, logger, nk, payload); };
var rpcGetPack = function(ctx, logger, nk, payload) { return TcgPlatformHost.rpcGetPack(ctx, logger, nk, payload); };
var rpcRoomCreate = function(ctx, logger, nk, payload) { return TcgPlatformHost.rpcRoomCreate(ctx, logger, nk, payload); };
var rpcRoomJoin = function(ctx, logger, nk, payload) { return TcgPlatformHost.rpcRoomJoin(ctx, logger, nk, payload); };
var rpcRoomStatus = function(ctx, logger, nk, payload) { return TcgPlatformHost.rpcRoomStatus(ctx, logger, nk, payload); };
var rpcRoomRematch = function(ctx, logger, nk, payload) { return TcgPlatformHost.rpcRoomRematch(ctx, logger, nk, payload); };
var rpcSeriesCreate = function(ctx, logger, nk, payload) { return TcgPlatformHost.rpcSeriesCreate(ctx, logger, nk, payload); };
var rpcSeriesJoin = function(ctx, logger, nk, payload) { return TcgPlatformHost.rpcSeriesJoin(ctx, logger, nk, payload); };
var rpcSeriesStatus = function(ctx, logger, nk, payload) { return TcgPlatformHost.rpcSeriesStatus(ctx, logger, nk, payload); };
var rpcSeriesRecover = function(ctx, logger, nk, payload) { return TcgPlatformHost.rpcSeriesRecover(ctx, logger, nk, payload); };
var rpcDeckSave = function(ctx, logger, nk, payload) { return TcgPlatformHost.rpcDeckSave(ctx, logger, nk, payload); };
var rpcDeckList = function(ctx, logger, nk, payload) { return TcgPlatformHost.rpcDeckList(ctx, logger, nk, payload); };
var rpcDeckDelete = function(ctx, logger, nk, payload) { return TcgPlatformHost.rpcDeckDelete(ctx, logger, nk, payload); };
var rpcReplayList = function(ctx, logger, nk, payload) { return TcgPlatformHost.rpcReplayList(ctx, logger, nk, payload); };
var rpcReplayDelete = function(ctx, logger, nk, payload) { return TcgPlatformHost.rpcReplayDelete(ctx, logger, nk, payload); };
var rpcReplayGet = function(ctx, logger, nk, payload) { return TcgPlatformHost.rpcReplayGet(ctx, logger, nk, payload); };
var rpcReplayFrames = function(ctx, logger, nk, payload) { return TcgPlatformHost.rpcReplayFrames(ctx, logger, nk, payload); };
var matchmakerMatched = function(ctx, logger, nk, matches) { return TcgPlatformHost.matchmakerMatched(ctx, logger, nk, matches); };

var matchInit = function(ctx, logger, nk, params) { return TcgPlatformHost.authoritativeMatchHandler.matchInit(ctx, logger, nk, params); };
var matchJoinAttempt = function(ctx, logger, nk, dispatcher, tick, state, presence, metadata) { return TcgPlatformHost.authoritativeMatchHandler.matchJoinAttempt(ctx, logger, nk, dispatcher, tick, state, presence, metadata); };
var matchJoin = function(ctx, logger, nk, dispatcher, tick, state, presences) { return TcgPlatformHost.authoritativeMatchHandler.matchJoin(ctx, logger, nk, dispatcher, tick, state, presences); };
var matchLeave = function(ctx, logger, nk, dispatcher, tick, state, presences) { return TcgPlatformHost.authoritativeMatchHandler.matchLeave(ctx, logger, nk, dispatcher, tick, state, presences); };
var matchLoop = function(ctx, logger, nk, dispatcher, tick, state, messages) { return TcgPlatformHost.authoritativeMatchHandler.matchLoop(ctx, logger, nk, dispatcher, tick, state, messages); };
var matchTerminate = function(ctx, logger, nk, dispatcher, tick, state, graceSeconds) { return TcgPlatformHost.authoritativeMatchHandler.matchTerminate(ctx, logger, nk, dispatcher, tick, state, graceSeconds); };
var matchSignal = function(ctx, logger, nk, dispatcher, tick, state, data) { return TcgPlatformHost.authoritativeMatchHandler.matchSignal(ctx, logger, nk, dispatcher, tick, state, data); };

var InitModule = function(ctx, logger, nk, initializer) {
  initializer.registerRpc("tcg_health", rpcHealth);
  initializer.registerRpc("tcg_metrics", rpcMetrics);
  initializer.registerRpc("tcg_ops_prune_rooms", rpcOpsPruneRooms);
  initializer.registerRpc("tcg_ops_prune_replays", rpcOpsPruneReplays);
  initializer.registerRpc("tcg_list_packs", rpcListPacks);
  initializer.registerRpc("tcg_get_pack", rpcGetPack);
  initializer.registerRpc("tcg_room_create", rpcRoomCreate);
  initializer.registerRpc("tcg_room_join", rpcRoomJoin);
  initializer.registerRpc("tcg_room_status", rpcRoomStatus);
  initializer.registerRpc("tcg_room_rematch", rpcRoomRematch);
  initializer.registerRpc("tcg_series_create", rpcSeriesCreate);
  initializer.registerRpc("tcg_series_join", rpcSeriesJoin);
  initializer.registerRpc("tcg_series_status", rpcSeriesStatus);
  initializer.registerRpc("tcg_series_recover", rpcSeriesRecover);
  initializer.registerRpc("tcg_deck_save", rpcDeckSave);
  initializer.registerRpc("tcg_deck_list", rpcDeckList);
  initializer.registerRpc("tcg_deck_delete", rpcDeckDelete);
  initializer.registerRpc("tcg_replay_list", rpcReplayList);
  initializer.registerRpc("tcg_replay_delete", rpcReplayDelete);
  initializer.registerRpc("tcg_replay_get", rpcReplayGet);
  initializer.registerRpc("tcg_replay_frames", rpcReplayFrames);
  initializer.registerMatchmakerMatched(matchmakerMatched);
  initializer.registerMatch("tcg_authoritative_match", {
    matchInit: matchInit,
    matchJoinAttempt: matchJoinAttempt,
    matchJoin: matchJoin,
    matchLeave: matchLeave,
    matchLoop: matchLoop,
    matchTerminate: matchTerminate,
    matchSignal: matchSignal
  });
};
`;

const finalBundle = minified.code + "\n" + globalWrapper;
parseAndValidateEs5(finalBundle, acorn.parse, {
  label: "Nakama bundle dist/index.js",
});

const bytes = Buffer.byteLength(finalBundle, "utf8");
if (bytes >= 1572864) {
  throw new Error(`Nakama bundle exceeded 1.5 MB budget: ${bytes} bytes`);
}

fs.mkdirSync(OUT_DIR, { recursive: true });
fs.chmodSync(OUT_DIR, 0o755);
fs.writeFileSync(OUT_FILE, finalBundle);
fs.chmodSync(OUT_FILE, 0o644);
console.log(
  `Built nakama-server/dist/index.js: ${(bytes / 1024).toFixed(1)} KB (ES5 verified)`,
);
