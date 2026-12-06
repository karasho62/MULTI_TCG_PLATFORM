import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  PACK_MANIFEST_SCHEMA,
  applyFormatOverrides,
  validateDeckAgainstFormat,
  type BoardTopologySpec,
  type CardCatalog,
  type CardMetadata,
  type DeckSubmission,
  type FormatPolicy,
  type PackManifest,
  type PresetDeckSpec,
} from "@tcg/platform-kernel";
import { checkEngineCompat } from "@tcg/sdk";
import { StudioError, resolveInsideDir } from "./command-utils.js";
import type {
  CardRecordWithSource,
  DiscoveredPack,
  DistFreshness,
  PackDetail,
  PackSummary,
  PresetValidationResult,
} from "./studio-types.js";
import type { WorkspaceRegistry } from "./workspace-registry.js";

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }
  if (value !== null && typeof value === "object") {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const v = (value as Record<string, unknown>)[key];
      if (v !== undefined) {
        sorted[key] = canonicalize(v);
      }
    }
    return sorted;
  }
  return value;
}

/**
 * Deterministic SHA-256 digest of a card's printed metadata and localized text.
 * Used to detect stale authoring drafts when upstream card data changes.
 */
export function computeCardSourceDigest(card: CardMetadata): string {
  const printedFacts = {
    cardId: card.cardId,
    setId: card.setId,
    name: card.name,
    cardType: card.cardType,
    colors: card.colors,
    cost: card.cost ?? null,
    level: card.level ?? null,
    stats: card.stats,
    traits: card.traits,
    keywords: card.keywords,
    text: card.text ?? null,
    extra: card.extra ?? null,
  };
  const payload = JSON.stringify(canonicalize(printedFacts));
  return crypto.createHash("sha256").update(payload, "utf8").digest("hex");
}

export function readPackManifest(pack: DiscoveredPack): PackManifest {
  const raw = JSON.parse(
    fs.readFileSync(pack.manifestPath, "utf8"),
  ) as PackManifest;
  if (raw.schema !== PACK_MANIFEST_SCHEMA) {
    throw new StudioError(
      422,
      "INVALID_MANIFEST",
      `Unsupported manifest schema in ${pack.manifestPath}`,
    );
  }
  return raw;
}

export function readPackBoard(
  pack: DiscoveredPack,
  manifest: PackManifest,
): BoardTopologySpec {
  const boardPath = resolveInsideDir(pack.packDir, manifest.boardFile);
  if (!fs.existsSync(boardPath)) {
    throw new StudioError(
      404,
      "BOARD_NOT_FOUND",
      `Board file '${manifest.boardFile}' not found`,
    );
  }
  return JSON.parse(fs.readFileSync(boardPath, "utf8")) as BoardTopologySpec;
}

type CardFileEnvelope =
  | { shape: "array"; cards: CardMetadata[] }
  | { shape: "object"; raw: Record<string, unknown>; cards: CardMetadata[] };

function readCardFileEnvelope(filePath: string): CardFileEnvelope {
  const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as unknown;
  if (Array.isArray(parsed)) {
    return { shape: "array", cards: parsed as CardMetadata[] };
  }
  if (
    parsed !== null &&
    typeof parsed === "object" &&
    Array.isArray((parsed as { cards?: unknown }).cards)
  ) {
    const obj = parsed as Record<string, unknown>;
    return {
      shape: "object",
      raw: obj,
      cards: obj.cards as CardMetadata[],
    };
  }
  throw new StudioError(
    422,
    "INVALID_CARD_FILE",
    `Card file ${path.basename(filePath)} must be a CardMetadata[] or { cards: CardMetadata[] }`,
  );
}

export function loadPackCardRecords(
  pack: DiscoveredPack,
  manifest?: PackManifest,
): CardRecordWithSource[] {
  const m = manifest ?? readPackManifest(pack);
  const records: CardRecordWithSource[] = [];
  for (const relFile of m.cardFiles) {
    const full = resolveInsideDir(pack.packDir, relFile);
    if (!fs.existsSync(full)) continue;
    const envelope = readCardFileEnvelope(full);
    for (const card of envelope.cards) {
      records.push({
        card,
        cardFile: relFile,
        sourceDigest: computeCardSourceDigest(card),
      });
    }
  }
  return records;
}

export function buildCardCatalog(
  manifest: PackManifest,
  records: CardRecordWithSource[],
): CardCatalog {
  const cards: Record<string, CardMetadata> = {};
  for (const rec of records) {
    cards[rec.card.cardId] = rec.card;
  }
  return {
    packId: manifest.packId,
    packVersion: manifest.packVersion,
    cards,
  };
}

function getLatestMtimeMs(pathsToCheck: string[]): number {
  let latest = 0;
  for (const p of pathsToCheck) {
    try {
      const stat = fs.statSync(p);
      if (stat.mtimeMs > latest) latest = stat.mtimeMs;
    } catch {
      // ignore missing file
    }
  }
  return latest;
}

export function computeDistFreshness(
  pack: DiscoveredPack,
  manifest: PackManifest,
): { hasDist: boolean; distFreshness: DistFreshness } {
  const distManifest = path.join(pack.packDir, "dist", "manifest.json");
  const distRules = path.join(pack.packDir, "dist", "rules.es5.js");
  if (!fs.existsSync(distManifest) || !fs.existsSync(distRules)) {
    return { hasDist: false, distFreshness: "missing" };
  }
  const distTime = Math.min(
    fs.statSync(distManifest).mtimeMs,
    fs.statSync(distRules).mtimeMs,
  );
  const sourcePaths = [
    pack.manifestPath,
    resolveInsideDir(pack.packDir, manifest.boardFile),
    resolveInsideDir(pack.packDir, manifest.rulesEntry),
    ...manifest.cardFiles.map((f) => resolveInsideDir(pack.packDir, f)),
  ];
  const srcTime = getLatestMtimeMs(sourcePaths);
  return {
    hasDist: true,
    distFreshness: srcTime > distTime + 1000 ? "stale" : "fresh",
  };
}

export function buildPackSummary(pack: DiscoveredPack): PackSummary {
  const manifest = readPackManifest(pack);
  const records = loadPackCardRecords(pack, manifest);
  const compat = checkEngineCompat(manifest.engineCompat);
  const { hasDist, distFreshness } = computeDistFreshness(pack, manifest);
  const assetNamespace =
    pack.studioConfig?.assetNamespace ??
    manifest.assetNamespace ??
    manifest.packId;

  const summary: PackSummary = {
    packId: manifest.packId,
    packVersion: manifest.packVersion,
    name: manifest.name,
    source: pack.source,
    packDir: pack.packDir,
    cardCount: records.length,
    formatCount: manifest.formats.length,
    presetCount: manifest.presets.length,
    locales: manifest.locales,
    assetNamespace,
    compat,
    distFreshness,
    hasDist,
    studioConfig: pack.studioConfig,
  };
  if (manifest.description !== undefined) {
    summary.description = manifest.description;
  }
  return summary;
}

export function listPackSummaries(registry: WorkspaceRegistry): PackSummary[] {
  return registry.listDiscoveredPacks().map((pack) => buildPackSummary(pack));
}

export function validateAllPresets(
  manifest: PackManifest,
  catalog: CardCatalog,
): PresetValidationResult[] {
  const results: PresetValidationResult[] = [];
  const formatMap = new Map<string, FormatPolicy>();
  for (const fmt of manifest.formats) {
    formatMap.set(fmt.formatId, fmt);
  }

  for (const preset of manifest.presets) {
    const targetFormats =
      preset.formatIds.length > 0
        ? preset.formatIds
        : manifest.formats.map((f) => f.formatId);
    for (const formatId of targetFormats) {
      const format = formatMap.get(formatId);
      if (!format) {
        results.push({
          presetId: preset.id,
          formatId,
          legal: false,
          errors: [
            {
              code: "UNKNOWN_FORMAT",
              message: `Preset '${preset.id}' references missing format '${formatId}'`,
            },
          ],
        });
        continue;
      }
      const effectiveCatalog = applyFormatOverrides(catalog, format.overrides);
      const outcome = validateDeckAgainstFormat(
        preset.deck,
        format,
        effectiveCatalog,
      );
      results.push({
        presetId: preset.id,
        formatId,
        legal: outcome.ok,
        errors: outcome.ok ? [] : outcome.errors,
      });
    }
  }
  return results;
}

export function getPackDetail(pack: DiscoveredPack): PackDetail {
  const manifest = readPackManifest(pack);
  const board = readPackBoard(pack, manifest);
  const records = loadPackCardRecords(pack, manifest);
  const catalog = buildCardCatalog(manifest, records);
  const summary = buildPackSummary(pack);
  const presetValidations = validateAllPresets(manifest, catalog);

  const setIds = new Set<string>();
  const cardTypes = new Set<string>();
  const colors = new Set<string>();
  for (const { card } of records) {
    setIds.add(card.setId);
    cardTypes.add(card.cardType);
    for (const c of card.colors) colors.add(c);
  }

  return {
    summary,
    manifest,
    board,
    presetValidations,
    sets: Array.from(setIds).sort(),
    cardTypes: Array.from(cardTypes).sort(),
    colors: Array.from(colors).sort(),
  };
}

export function updatePackManifest(
  pack: DiscoveredPack,
  patch: {
    packVersion?: string;
    name?: PackManifest["name"];
    description?: PackManifest["description"];
    engineCompat?: PackManifest["engineCompat"];
    assetNamespace?: string;
    formats?: FormatPolicy[];
    presets?: PresetDeckSpec[];
  },
): PackDetail {
  const current = readPackManifest(pack);
  const next: PackManifest = {
    ...current,
  };

  if (
    typeof patch.packVersion === "string" &&
    patch.packVersion.trim() !== ""
  ) {
    next.packVersion = patch.packVersion.trim();
  }
  if (patch.name !== undefined) {
    if (!patch.name.en || typeof patch.name.en !== "string") {
      throw new StudioError(
        422,
        "VALIDATION_ERROR",
        "Manifest name.en is required",
      );
    }
    next.name = patch.name;
  }
  if (patch.description !== undefined) {
    next.description = patch.description;
  }
  if (patch.engineCompat !== undefined) {
    next.engineCompat = patch.engineCompat;
  }
  if (typeof patch.assetNamespace === "string") {
    const trimmed = patch.assetNamespace.trim();
    if (trimmed) next.assetNamespace = trimmed;
    else delete next.assetNamespace;
  }
  if (patch.formats !== undefined) {
    if (!Array.isArray(patch.formats)) {
      throw new StudioError(
        422,
        "VALIDATION_ERROR",
        "formats must be an array",
      );
    }
    const seenFormats = new Set<string>();
    for (const fmt of patch.formats) {
      if (!fmt || typeof fmt.formatId !== "string" || !fmt.formatId.trim()) {
        throw new StudioError(
          422,
          "VALIDATION_ERROR",
          "Every format must have a non-empty formatId",
        );
      }
      if (seenFormats.has(fmt.formatId)) {
        throw new StudioError(
          422,
          "DUPLICATE_FORMAT",
          `Duplicate formatId '${fmt.formatId}'`,
        );
      }
      seenFormats.add(fmt.formatId);
    }
    next.formats = patch.formats;
  }
  if (patch.presets !== undefined) {
    if (!Array.isArray(patch.presets)) {
      throw new StudioError(
        422,
        "VALIDATION_ERROR",
        "presets must be an array",
      );
    }
    const seenPresets = new Set<string>();
    for (const preset of patch.presets) {
      if (!preset || typeof preset.id !== "string" || !preset.id.trim()) {
        throw new StudioError(
          422,
          "VALIDATION_ERROR",
          "Every preset must have a non-empty id",
        );
      }
      if (seenPresets.has(preset.id)) {
        throw new StudioError(
          422,
          "DUPLICATE_PRESET",
          `Duplicate preset id '${preset.id}'`,
        );
      }
      seenPresets.add(preset.id);
    }
    next.presets = patch.presets;
  }

  fs.writeFileSync(
    pack.manifestPath,
    JSON.stringify(next, null, 2) + "\n",
    "utf8",
  );
  return getPackDetail(pack);
}

export function validateDeckForPack(
  pack: DiscoveredPack,
  formatId: string,
  deck: DeckSubmission,
): { legal: boolean; errors: PresetValidationResult["errors"] } {
  const manifest = readPackManifest(pack);
  const format = manifest.formats.find((f) => f.formatId === formatId);
  if (!format) {
    throw new StudioError(
      404,
      "FORMAT_NOT_FOUND",
      `Format '${formatId}' not found in pack '${pack.packId}'`,
    );
  }
  const records = loadPackCardRecords(pack, manifest);
  const catalog = buildCardCatalog(manifest, records);
  const effectiveCatalog = applyFormatOverrides(catalog, format.overrides);
  const outcome = validateDeckAgainstFormat(deck, format, effectiveCatalog);
  return {
    legal: outcome.ok,
    errors: outcome.ok ? [] : outcome.errors,
  };
}

export function updatePackCard(
  pack: DiscoveredPack,
  cardId: string,
  patch: Partial<Omit<CardMetadata, "cardId">>,
): CardRecordWithSource {
  const manifest = readPackManifest(pack);
  for (const relFile of manifest.cardFiles) {
    const full = resolveInsideDir(pack.packDir, relFile);
    if (!fs.existsSync(full)) continue;
    const envelope = readCardFileEnvelope(full);
    const idx = envelope.cards.findIndex((c) => c.cardId === cardId);
    if (idx < 0) continue;

    const current = envelope.cards[idx]!;
    const updated: CardMetadata = {
      ...current,
      ...(patch.setId !== undefined ? { setId: patch.setId } : {}),
      ...(patch.name !== undefined ? { name: patch.name } : {}),
      ...(patch.cardType !== undefined ? { cardType: patch.cardType } : {}),
      ...(patch.colors !== undefined ? { colors: patch.colors } : {}),
      ...(patch.cost !== undefined ? { cost: patch.cost } : {}),
      ...(patch.level !== undefined ? { level: patch.level } : {}),
      ...(patch.stats !== undefined ? { stats: patch.stats } : {}),
      ...(patch.traits !== undefined ? { traits: patch.traits } : {}),
      ...(patch.keywords !== undefined ? { keywords: patch.keywords } : {}),
      ...(patch.text !== undefined ? { text: patch.text } : {}),
      ...(patch.artKey !== undefined ? { artKey: patch.artKey } : {}),
      ...(patch.altArts !== undefined ? { altArts: patch.altArts } : {}),
      ...(patch.extra !== undefined ? { extra: patch.extra } : {}),
      cardId: current.cardId,
    };

    envelope.cards[idx] = updated;
    const serialized =
      envelope.shape === "array"
        ? JSON.stringify(envelope.cards, null, 2) + "\n"
        : JSON.stringify({ ...envelope.raw, cards: envelope.cards }, null, 2) +
          "\n";
    fs.writeFileSync(full, serialized, "utf8");

    return {
      card: updated,
      cardFile: relFile,
      sourceDigest: computeCardSourceDigest(updated),
    };
  }
  throw new StudioError(
    404,
    "CARD_NOT_FOUND",
    `Card '${cardId}' not found in pack '${pack.packId}'`,
  );
}

const IMAGE_EXTENSIONS: ReadonlyArray<{ ext: string; mime: string }> = [
  { ext: ".png", mime: "image/png" },
  { ext: ".webp", mime: "image/webp" },
  { ext: ".jpg", mime: "image/jpeg" },
  { ext: ".jpeg", mime: "image/jpeg" },
];

/**
 * Resolves a local card artwork image from the configured Godot user asset directory
 * (or optional pack-local assets directory), strictly guarding against path traversal.
 */
export function resolveCardArtFile(
  registry: WorkspaceRegistry,
  pack: DiscoveredPack,
  cardId: string,
): { filePath: string; mimeType: string } | null {
  if (
    !cardId ||
    cardId.includes("..") ||
    cardId.includes("/") ||
    cardId.includes("\\")
  ) {
    throw new StudioError(400, "INVALID_CARD_ID", "Invalid cardId parameter");
  }

  const manifest = readPackManifest(pack);
  const records = loadPackCardRecords(pack, manifest);
  const rec = records.find((r) => r.card.cardId === cardId);
  const artKey = rec?.card.artKey?.trim() || cardId;
  const setId = rec?.card.setId?.trim();

  const settings = registry.getSettings();
  const assetNamespace =
    pack.studioConfig?.godotAssetSubdir ??
    pack.studioConfig?.assetNamespace ??
    manifest.assetNamespace ??
    manifest.packId;

  const baseDir = path.resolve(settings.godotAssetDir);
  const namespaceDir = resolveInsideDir(baseDir, assetNamespace);

  const candidateBases: string[] = [];
  if (setId && !setId.includes("..") && !setId.includes("/")) {
    candidateBases.push(resolveInsideDir(namespaceDir, setId, artKey));
    if (artKey !== cardId) {
      candidateBases.push(resolveInsideDir(namespaceDir, setId, cardId));
    }
  }
  candidateBases.push(resolveInsideDir(namespaceDir, artKey));
  if (artKey !== cardId) {
    candidateBases.push(resolveInsideDir(namespaceDir, cardId));
  }

  // Also check nested relative artKey if it does not escape namespaceDir
  if (artKey.includes("/")) {
    try {
      const relResolved = resolveInsideDir(namespaceDir, artKey);
      candidateBases.unshift(relResolved);
    } catch {
      // ignore invalid artKey path
    }
  }

  // Optional pack-local assets directory
  const localAssetsDir = path.join(pack.packDir, "assets");
  if (fs.existsSync(localAssetsDir)) {
    try {
      if (setId) {
        candidateBases.push(resolveInsideDir(localAssetsDir, setId, artKey));
      }
      candidateBases.push(resolveInsideDir(localAssetsDir, artKey));
    } catch {
      // ignore
    }
  }

  for (const base of candidateBases) {
    // Check exact path first if artKey already includes an image extension
    const lower = base.toLowerCase();
    for (const item of IMAGE_EXTENSIONS) {
      if (lower.endsWith(item.ext) && fs.existsSync(base)) {
        return { filePath: base, mimeType: item.mime };
      }
    }
    for (const item of IMAGE_EXTENSIONS) {
      const full = `${base}${item.ext}`;
      if (fs.existsSync(full)) {
        return { filePath: full, mimeType: item.mime };
      }
    }
  }

  return null;
}
