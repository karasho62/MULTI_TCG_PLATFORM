import {
  applyFormatOverrides,
  type BoardTopologySpec,
  type CardCatalog,
  type FormatPolicy,
  type GameModule,
  type PackManifest,
} from "@tcg/platform-kernel";
import { createRuntimeSdk } from "@tcg/sdk";

export type PackIndexEntry = {
  packId: string;
  packVersion: string;
  manifestPath: string;
  rulesPath: string;
};

export type LoadedPack = {
  manifest: PackManifest;
  board: BoardTopologySpec;
  catalog: CardCatalog;
  module: GameModule<unknown, unknown>;
  clientPackJson: string;
};

const packCache: Record<string, LoadedPack> = {};
const runtimeSdk = createRuntimeSdk();

export function clearPackCacheForTests(): void {
  const keys = Object.keys(packCache);
  for (let i = 0; i < keys.length; i++) {
    delete packCache[keys[i]!];
  }
}

export function readPackIndex(nk: nkruntime.Nakama): PackIndexEntry[] {
  const raw = nk.fileRead("packs/index.json");
  const parsed = JSON.parse(raw) as { packs?: PackIndexEntry[] };
  return Array.isArray(parsed.packs) ? parsed.packs : [];
}

export function loadPack(nk: nkruntime.Nakama, packId: string): LoadedPack {
  const cached = packCache[packId];
  if (cached) return cached;

  const entries = readPackIndex(nk);
  const entry = entries.find((e) => e.packId === packId);
  if (!entry) {
    throw new Error(`PACK_NOT_FOUND:${packId}`);
  }

  const baseDir = `packs/${packId}`;
  const manifest = JSON.parse(
    nk.fileRead(`${baseDir}/manifest.json`),
  ) as PackManifest;
  const board = JSON.parse(
    nk.fileRead(`${baseDir}/board.json`),
  ) as BoardTopologySpec;
  const catalog = JSON.parse(
    nk.fileRead(`${baseDir}/catalog.json`),
  ) as CardCatalog;
  const clientPackJson = nk.fileRead(`${baseDir}/client-pack.json`);
  const rulesSource = nk.fileRead(entry.rulesPath);

  const mod: { exports: unknown } = { exports: {} };
  const loader = new Function("exports", "module", "sdk", rulesSource);
  loader(mod.exports, mod, runtimeSdk);

  const exported = mod.exports as {
    default?: GameModule<unknown, unknown>;
  } & GameModule<unknown, unknown>;
  const gameModule = exported.default ?? exported;
  if (!gameModule || typeof gameModule.createInitialState !== "function") {
    throw new Error(`INVALID_PACK_MODULE:${packId}`);
  }

  const loaded: LoadedPack = {
    manifest,
    board,
    catalog,
    module: gameModule,
    clientPackJson,
  };
  packCache[packId] = loaded;
  return loaded;
}

export function getFormatOrThrow(
  pack: LoadedPack,
  formatId: string,
): { format: FormatPolicy; effectiveCatalog: CardCatalog } {
  const format = pack.manifest.formats.find((f) => f.formatId === formatId);
  if (!format) {
    throw new Error(`FORMAT_NOT_FOUND:${pack.manifest.packId}:${formatId}`);
  }
  return {
    format,
    effectiveCatalog: applyFormatOverrides(pack.catalog, format.overrides),
  };
}

export function listInstalledPacksSummary(nk: nkruntime.Nakama) {
  const entries = readPackIndex(nk);
  return entries.map((e) => {
    const manifest = JSON.parse(nk.fileRead(e.manifestPath)) as PackManifest;
    return {
      packId: manifest.packId,
      packVersion: manifest.packVersion,
      name: manifest.name,
      description: manifest.description ?? null,
      locales: manifest.locales,
      defaultLocale: manifest.defaultLocale,
      formats: manifest.formats.map((f) => ({
        formatId: f.formatId,
        name: f.name,
        seatCount: f.seatCount,
        minSeats: f.minSeats ?? f.seatCount,
        turnSchedule: f.turnSchedule,
        roomKind: f.roomKind,
        parallelBoards: f.parallelBoards ?? 1,
        teams: f.teams ?? [],
      })),
      presets: manifest.presets.map((p) => ({
        id: p.id,
        name: p.name,
        colors: p.colors,
        formatIds: p.formatIds,
      })),
    };
  });
}
