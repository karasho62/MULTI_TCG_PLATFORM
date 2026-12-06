#!/usr/bin/env node
/**
 * Stages built packs (built-in demo-elements + optional external TCG_PACKS dirs)
 * into ./.local-packs/ with a generated index.json for Nakama nk.fileRead mounting.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(ROOT, ".local-packs");

function copyDir(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (entry.name === ".DS_Store") continue;
    const s = path.join(src, entry.name);
    const d = path.join(dst, entry.name);
    if (entry.isDirectory()) copyDir(s, d);
    else fs.copyFileSync(s, d);
  }
}

const sources = [];
const builtinDemo = path.join(ROOT, "packs", "demo-elements", "dist");
if (fs.existsSync(path.join(builtinDemo, "manifest.json"))) {
  sources.push(builtinDemo);
}

const extraEnv = process.env.TCG_PACKS || "";
for (const raw of extraEnv.split(",")) {
  const trimmed = raw.trim();
  if (!trimmed) continue;
  const resolved = path.resolve(ROOT, trimmed);
  if (!fs.existsSync(path.join(resolved, "manifest.json"))) {
    throw new Error(`External pack missing manifest.json: ${resolved}`);
  }
  sources.push(resolved);
}

// Preserve OUT directory inode so live Docker bind mounts stay valid across restaging
fs.mkdirSync(OUT, { recursive: true });
for (const entry of fs.readdirSync(OUT)) {
  fs.rmSync(path.join(OUT, entry), { recursive: true, force: true });
}

const index = { schema: "tcg-packs-index-1", packs: [] };
const seen = new Set();

for (const src of sources) {
  const manifest = JSON.parse(
    fs.readFileSync(path.join(src, "manifest.json"), "utf8"),
  );
  if (!manifest.packId || seen.has(manifest.packId)) {
    throw new Error(`Invalid or duplicate packId in ${src}`);
  }
  seen.add(manifest.packId);
  const dst = path.join(OUT, manifest.packId);
  copyDir(src, dst);
  index.packs.push({
    packId: manifest.packId,
    packVersion: manifest.packVersion,
    manifestPath: `packs/${manifest.packId}/manifest.json`,
    rulesPath: `packs/${manifest.packId}/rules.es5.js`,
  });
}

fs.writeFileSync(
  path.join(OUT, "index.json"),
  JSON.stringify(index, null, 2) + "\n",
);
console.log(
  `Staged ${index.packs.length} pack(s) into .local-packs/: ${index.packs.map((p) => p.packId).join(", ")}`,
);
