/**
 * External Game Pack Builder:
 * Validates `manifest.json`, `board.json`, `cardFiles`, and `rulesEntry`, compiles pack TS entry into a slim
 * ES5 CommonJS bundle (`rules.es5.js`) consumable by Nakama Goja's `nk.fileRead`
 * loader, and emits a script-free `client-pack.json` for Godot clients.
 */
import fs from "node:fs";
import path from "node:path";
import esbuild from "esbuild";
import ts from "typescript";
import * as acorn from "acorn";
import {
  PACK_MANIFEST_SCHEMA,
  PLATFORM_PROTOCOL_VERSION,
  type BoardTopologySpec,
  type CardCatalog,
  type CardMetadata,
  type PackManifest,
} from "@tcg/platform-kernel";
import {
  createRuntimeSdk,
  isValidSemver,
  checkEngineCompat,
  SDK_API_VERSION,
} from "./index.js";

export type BuildPackOptions = {
  packDir: string;
  outDir: string;
};

export type BuiltPackSummary = {
  packId: string;
  packVersion: string;
  protocolVersion: string;
  sdkApiVersion: string;
  cardCount: number;
  rulesBytes: number;
  clientPackBytes: number;
};

function inside(parent: string, child: string): boolean {
  const relative = path.relative(parent, child);
  return (
    relative !== "" &&
    relative !== ".." &&
    !relative.startsWith(".." + path.sep) &&
    !path.isAbsolute(relative)
  );
}

function packFile(root: string, file: string): string {
  if (
    typeof file !== "string" ||
    path.isAbsolute(file) ||
    !inside(root, path.resolve(root, file))
  )
    throw new Error(`Invalid pack path: ${file}`);
  const real = fs.realpathSync(path.resolve(root, file));
  if (!inside(root, real) || !fs.statSync(real).isFile())
    throw new Error(`Invalid pack path: ${file}`);
  return real;
}

function validateOutput(packDir: string, outDir: string) {
  if (
    outDir === path.parse(outDir).root ||
    outDir === packDir ||
    inside(outDir, packDir)
  )
    throw new Error("Unsafe outDir");
}

function nonempty(value: unknown): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

// Like the host, the builder executes trusted pack code.
function checkExports(code: string, packId: string) {
  const mod: { exports: Record<string, unknown> } = { exports: {} };
  new Function("exports", "module", "sdk", code)(
    mod.exports,
    mod,
    createRuntimeSdk(),
  );
  const game = (mod.exports?.default ?? mod.exports) as Record<string, unknown>;
  if (game?.packId !== packId) throw new Error("GameModule packId mismatch");
  for (const method of [
    "validateDeck",
    "createInitialState",
    "dispatch",
    "projectForSeat",
    "queryLegalActions",
    "extractClockFacts",
  ]) {
    if (typeof game[method] !== "function")
      throw new Error(`Missing GameModule method: ${method}`);
  }
}

export async function buildGamePack(
  opts: BuildPackOptions,
): Promise<BuiltPackSummary> {
  const packDir = fs.realpathSync(opts.packDir);
  const outDir = path.resolve(opts.outDir);
  validateOutput(path.resolve(opts.packDir), outDir);
  validateOutput(packDir, outDir);
  const manifestPath = path.join(packDir, "manifest.json");
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`Missing manifest.json in ${packDir}`);
  }
  const manifest = JSON.parse(
    fs.readFileSync(packFile(packDir, "manifest.json"), "utf8"),
  ) as PackManifest;

  if (manifest?.schema !== PACK_MANIFEST_SCHEMA) {
    throw new Error(`Invalid pack manifest schema in ${manifestPath}`);
  }
  if (
    typeof manifest.packId !== "string" ||
    !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(manifest.packId)
  )
    throw new Error("Invalid packId");
  if (!isValidSemver(manifest.packVersion))
    throw new Error("Invalid packVersion");
  if (!Array.isArray(manifest.formats) || !manifest.formats.length)
    throw new Error("Missing formats");
  if (!Array.isArray(manifest.cardFiles) || !manifest.cardFiles.length)
    throw new Error("Missing cardFiles");
  for (const relCardFile of manifest.cardFiles) {
    if (!nonempty(relCardFile)) throw new Error("Invalid cardFiles entry");
  }
  if (!nonempty(manifest.boardFile)) throw new Error("Missing boardFile");
  if (!nonempty(manifest.rulesEntry)) throw new Error("Missing rulesEntry");
  const compat = checkEngineCompat(manifest.engineCompat);
  if (!compat.ok) {
    throw new Error(
      `Incompatible pack ${manifest.packId}: ${compat.errors.join(" ")}`,
    );
  }

  const boardPath = packFile(packDir, manifest.boardFile);
  const board = JSON.parse(
    fs.readFileSync(boardPath, "utf8"),
  ) as BoardTopologySpec;

  if (!Array.isArray(board?.cardZones))
    throw new Error("Invalid board.cardZones");
  const seenZoneIds: Record<string, boolean> = Object.create(null);
  for (let i = 0; i < board.cardZones.length; i++) {
    const zone = board.cardZones[i];
    if (!nonempty(zone?.zoneId))
      throw new Error(`Invalid zoneId in board.cardZones at index ${i}`);
    if (seenZoneIds[zone!.zoneId])
      throw new Error(`Duplicate zoneId: ${zone!.zoneId}`);
    seenZoneIds[zone!.zoneId] = true;
  }
  const mergedCards: Record<string, CardMetadata> = Object.create(null);
  for (const relCardFile of manifest.cardFiles) {
    const full = packFile(packDir, relCardFile);
    const raw = JSON.parse(fs.readFileSync(full, "utf8")) as
      CardMetadata[] | { cards: CardMetadata[] };
    const list = Array.isArray(raw) ? raw : raw?.cards;
    if (!Array.isArray(list) || !list.length)
      throw new Error(`Missing cards in ${relCardFile}`);
    for (let i = 0; i < list.length; i++) {
      const card = list[i];
      if (
        ![card?.cardId, card?.setId, card?.cardType, card?.name?.en].every(
          nonempty,
        )
      )
        throw new Error(
          `Invalid card metadata in ${relCardFile} at index ${i}${nonempty(card?.cardId) ? ` (${card!.cardId})` : ""}`,
        );
      if (mergedCards[card!.cardId])
        throw new Error(`Duplicate cardId: ${card!.cardId}`);
      mergedCards[card!.cardId] = card!;
    }
  }

  const seenFormatIds: Record<string, boolean> = Object.create(null);
  let hasKnownFormatIds = false;
  for (let i = 0; i < manifest.formats.length; i++) {
    const fmt = manifest.formats[i];
    if (!fmt || typeof fmt !== "object") {
      throw new Error(`Invalid format entry at index ${i}`);
    }
    const formatLabel = fmt.formatId ?? "";
    if (nonempty(fmt.formatId)) {
      if (seenFormatIds[fmt.formatId]) {
        throw new Error(`Duplicate formatId: ${fmt.formatId}`);
      }
      seenFormatIds[fmt.formatId] = true;
      hasKnownFormatIds = true;
    }
    if (fmt.banlist !== undefined) {
      if (
        !fmt.banlist ||
        typeof fmt.banlist !== "object" ||
        Array.isArray(fmt.banlist)
      ) {
        throw new Error(`Invalid banlist in format '${formatLabel}'`);
      }
      for (const cardId of Object.keys(fmt.banlist)) {
        if (!mergedCards[cardId]) {
          throw new Error(
            `Unknown banlist card '${cardId}' in format '${formatLabel}'`,
          );
        }
        const limit = fmt.banlist[cardId];
        if (
          typeof limit !== "number" ||
          !Number.isInteger(limit) ||
          limit < 0
        ) {
          throw new Error(
            `Invalid banlist limit for card '${cardId}' in format '${formatLabel}'`,
          );
        }
      }
    }
    if (fmt.overrides !== undefined) {
      if (
        !fmt.overrides ||
        typeof fmt.overrides !== "object" ||
        Array.isArray(fmt.overrides)
      ) {
        throw new Error(`Invalid overrides in format '${formatLabel}'`);
      }
      for (const cardId of Object.keys(fmt.overrides)) {
        if (!mergedCards[cardId]) {
          throw new Error(
            `Unknown override card '${cardId}' in format '${formatLabel}'`,
          );
        }
      }
    }
  }
  if (manifest.presets !== undefined && !Array.isArray(manifest.presets)) {
    throw new Error("Invalid presets in manifest");
  }
  if (Array.isArray(manifest.presets)) {
    const seenPresetIds: Record<string, boolean> = Object.create(null);
    for (let i = 0; i < manifest.presets.length; i++) {
      const preset = manifest.presets[i];
      if (!preset || typeof preset !== "object" || Array.isArray(preset)) {
        throw new Error(`Invalid preset entry at index ${i}`);
      }
      if (nonempty(preset?.id)) {
        if (seenPresetIds[preset.id]) {
          throw new Error(`Duplicate preset id: ${preset.id}`);
        }
        seenPresetIds[preset.id] = true;
      }
      if (hasKnownFormatIds && Array.isArray(preset?.formatIds)) {
        for (const fid of preset.formatIds) {
          if (typeof fid !== "string" || !seenFormatIds[fid]) {
            throw new Error(
              `Unknown formatId '${String(fid)}' in preset '${preset?.id ?? ""}'`,
            );
          }
        }
      }
      const sections = preset?.deck?.sections;
      if (!sections || typeof sections !== "object") continue;
      for (const sectionId of Object.keys(sections)) {
        const cardIds = sections[sectionId];
        if (!Array.isArray(cardIds)) continue;
        for (const cardId of cardIds) {
          if (typeof cardId !== "string" || !mergedCards[cardId]) {
            throw new Error(
              `Unknown preset card '${String(cardId)}' in preset '${preset.id ?? ""}'`,
            );
          }
        }
      }
    }
  }

  const catalog: CardCatalog = {
    packId: manifest.packId,
    packVersion: manifest.packVersion,
    cards: mergedCards,
  };

  // Bundle pack TS rules -> ES5 CommonJS export (imports @tcg/platform-kernel & @tcg/sdk from injected `sdk` arg!)
  const entryPath = packFile(packDir, manifest.rulesEntry);
  const bundled = await esbuild.build({
    entryPoints: [entryPath],
    bundle: true,
    write: false,
    format: "cjs",
    platform: "browser",
    target: "es2018",
    plugins: [
      {
        name: "inject-tcg-sdk",
        setup(build) {
          build.onResolve({ filter: /^@tcg\/platform-kernel$/ }, () => ({
            path: "tcg-kernel",
            namespace: "injected-sdk",
          }));
          build.onResolve({ filter: /^@tcg\/sdk$/ }, () => ({
            path: "tcg-sdk",
            namespace: "injected-sdk",
          }));
          build.onLoad({ filter: /.*/, namespace: "injected-sdk" }, (args) => {
            if (args.path === "tcg-kernel") {
              return { contents: "module.exports = sdk.kernel;", loader: "js" };
            }
            return {
              contents: `
                function merge() {
                  var result = {};
                  for (var i = 0; i < arguments.length; i++) {
                    var source = arguments[i];
                    for (var key in source) {
                      if (Object.prototype.hasOwnProperty.call(source, key)) {
                        result[key] = source[key];
                      }
                    }
                  }
                  return result;
                }
                module.exports = merge(
                  sdk.rng, sdk.continuous, sdk.scheduler, sdk.continuation,
                  {
                    fx: sdk.fx,
                    SDK_API_VERSION: sdk.SDK_API_VERSION,
                    isValidSemver: sdk.isValidSemver,
                    compareSemver: sdk.compareSemver,
                    checkEngineCompat: sdk.checkEngineCompat
                  },
                  sdk.resourceShieldKit, sdk.stackKit
                );
              `,
              loader: "js",
            };
          });
        },
      },
    ],
  });

  const bundledCode = bundled.outputFiles[0]!.text;
  const transpiled = ts.transpileModule(bundledCode, {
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
  const finalRules = minified.code;

  // Verify strict ES5 syntax parseability for Nakama Goja
  acorn.parse(finalRules, { ecmaVersion: 5, sourceType: "script" });

  checkExports(finalRules, manifest.packId);
  // Resolve existing symlink aliases before recursively replacing output.
  if (fs.existsSync(outDir)) validateOutput(packDir, fs.realpathSync(outDir));
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });

  // Emit server-mounted pack files
  fs.writeFileSync(
    path.join(outDir, "manifest.json"),
    JSON.stringify(manifest, null, 2) + "\n",
  );
  fs.writeFileSync(
    path.join(outDir, "board.json"),
    JSON.stringify(board, null, 2) + "\n",
  );
  fs.writeFileSync(
    path.join(outDir, "catalog.json"),
    JSON.stringify(catalog, null, 2) + "\n",
  );
  fs.writeFileSync(path.join(outDir, "rules.es5.js"), finalRules);

  // Emit script-free client presentation bundle for Godot
  const clientPack = {
    schema: "tcg-client-pack-1",
    protocolVersion: PLATFORM_PROTOCOL_VERSION,
    sdkApiVersion: SDK_API_VERSION,
    manifest: {
      packId: manifest.packId,
      packVersion: manifest.packVersion,
      ...(manifest.engineCompat ? { engineCompat: manifest.engineCompat } : {}),
      name: manifest.name,
      description: manifest.description,
      locales: manifest.locales,
      defaultLocale: manifest.defaultLocale,
      formats: manifest.formats,
      presets: manifest.presets,
      assetNamespace: manifest.assetNamespace ?? manifest.packId,
    },
    board,
    catalog,
  };
  const clientPackJson = JSON.stringify(clientPack, null, 2) + "\n";
  fs.writeFileSync(path.join(outDir, "client-pack.json"), clientPackJson);

  return {
    packId: manifest.packId,
    packVersion: manifest.packVersion,
    protocolVersion: PLATFORM_PROTOCOL_VERSION,
    sdkApiVersion: SDK_API_VERSION,
    cardCount: Object.keys(mergedCards).length,
    rulesBytes: Buffer.byteLength(finalRules, "utf8"),
    clientPackBytes: Buffer.byteLength(clientPackJson, "utf8"),
  };
}
