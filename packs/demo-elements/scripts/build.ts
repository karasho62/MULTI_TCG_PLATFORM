import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildGamePack } from "@tcg/sdk/pack-builder";

const PACK_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const OUT_DIR = path.join(PACK_DIR, "dist");

const summary = await buildGamePack({ packDir: PACK_DIR, outDir: OUT_DIR });
console.log(
  `Built pack ${summary.packId}@${summary.packVersion}: ${summary.cardCount} cards, rules.es5.js = ${(summary.rulesBytes / 1024).toFixed(1)} KB, client-pack.json = ${(summary.clientPackBytes / 1024).toFixed(1)} KB`,
);
