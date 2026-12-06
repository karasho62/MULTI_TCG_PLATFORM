/**
 * External Game Pack Builder:
 * Validates manifest/board/cards/locales, compiles pack TS entry into a slim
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
import { checkEngineCompat, SDK_API_VERSION } from "./index.js";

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

export async function buildGamePack(
  opts: BuildPackOptions,
): Promise<BuiltPackSummary> {
  const { packDir, outDir } = opts;
  const manifestPath = path.join(packDir, "manifest.json");
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`Missing manifest.json in ${packDir}`);
  }
  const manifest = JSON.parse(
    fs.readFileSync(manifestPath, "utf8"),
  ) as PackManifest;

  if (manifest.schema !== PACK_MANIFEST_SCHEMA || !manifest.packId) {
    throw new Error(`Invalid pack manifest schema in ${manifestPath}`);
  }
  const compat = checkEngineCompat(manifest.engineCompat);
  if (!compat.ok) {
    throw new Error(
      `Incompatible pack ${manifest.packId}: ${compat.errors.join(" ")}`,
    );
  }

  const boardPath = path.join(packDir, manifest.boardFile);
  const board = JSON.parse(
    fs.readFileSync(boardPath, "utf8"),
  ) as BoardTopologySpec;

  const mergedCards: Record<string, CardMetadata> = {};
  for (const relCardFile of manifest.cardFiles) {
    const full = path.join(packDir, relCardFile);
    const raw = JSON.parse(fs.readFileSync(full, "utf8")) as
      CardMetadata[] | { cards: CardMetadata[] };
    const list = Array.isArray(raw) ? raw : raw.cards;
    for (const card of list) {
      mergedCards[card.cardId] = card;
    }
  }

  const catalog: CardCatalog = {
    packId: manifest.packId,
    packVersion: manifest.packVersion,
    cards: mergedCards,
  };

  // Bundle pack TS rules -> IIFE -> ES5 CommonJS export (imports @tcg/platform-kernel & @tcg/sdk from injected `sdk` arg!)
  const entryPath = path.join(packDir, manifest.rulesEntry);
  const bundled = await esbuild.build({
    entryPoints: [entryPath],
    bundle: true,
    write: false,
    format: "cjs",
    platform: "browser",
    target: "es2015",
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
              contents:
                "module.exports = Object.assign({}, sdk.rng, sdk.continuous, sdk.scheduler, sdk.continuation, { fx: sdk.fx, SDK_API_VERSION: sdk.SDK_API_VERSION, isValidSemver: sdk.isValidSemver, compareSemver: sdk.compareSemver, checkEngineCompat: sdk.checkEngineCompat }, sdk.resourceShieldKit, sdk.stackKit);",
              loader: "js",
            };
          });
        },
      },
    ],
  });

  const es2015Code = bundled.outputFiles[0]!.text;
  const transpiled = ts.transpileModule(es2015Code, {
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
