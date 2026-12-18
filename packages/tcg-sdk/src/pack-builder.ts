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
  applyFormatOverrides,
  PACK_CATALOG_SCHEMA,
  PACK_MANIFEST_SCHEMA,
  PLATFORM_PROTOCOL_VERSION,
  type BoardTopologySpec,
  type CardCatalog,
  type CardMetadata,
  type FormatPolicy,
  type LocaleCode,
  type PackManifest,
} from "@tcg/platform-kernel";
import {
  createRuntimeSdk,
  isValidSemver,
  checkEngineCompat,
  SDK_API_VERSION,
} from "./index.js";
import {
  DEFAULT_CLIENT_PACK_WARN_BYTES,
  DEFAULT_RULES_BUNDLE_WARN_BYTES,
  parseAndValidateEs5,
} from "./es5-ast-guard.mjs";
export { PACK_CATALOG_SCHEMA } from "@tcg/platform-kernel";
export {
  collectEs5RuntimeStdlibIssues,
  DEFAULT_CLIENT_PACK_WARN_BYTES,
  DEFAULT_RULES_BUNDLE_WARN_BYTES,
  diagnoseEs5RuntimeStdlib,
  diagnoseEs5Source,
  ES5_PARSE_OPTIONS,
  extractAstSnippet,
  parseAndValidateEs5,
  validateEs5RuntimeStdlib,
  type CollectEs5RuntimeStdlibOptions,
  type DiagnoseEs5RuntimeStdlibResult,
  type DiagnoseEs5SourceResult,
  type Es5AstIssue,
  type Es5ParseFunction,
  type ValidateEs5RuntimeStdlibOptions,
} from "./es5-ast-guard.mjs";

export type BuildPackOptions = {
  packDir: string;
  outDir: string;
  onWarn?: (message: string) => void;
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

function resolveNearestRealPath(targetPath: string): string {
  const suffix: string[] = [];
  let cur = path.resolve(targetPath);
  for (;;) {
    const lst = fs.lstatSync(cur, { throwIfNoEntry: false });
    if (lst) {
      if (lst.isSymbolicLink() && !fs.existsSync(cur)) {
        throw new Error("Unsafe outDir");
      }
      const realBase = fs.realpathSync(cur);
      return suffix.length > 0 ? path.join(realBase, ...suffix) : realBase;
    }
    const parent = path.dirname(cur);
    if (parent === cur) return cur;
    suffix.unshift(path.basename(cur));
    cur = parent;
  }
}

function validateOutput(packDir: string, outDir: string) {
  if (
    outDir === path.parse(outDir).root ||
    outDir === packDir ||
    inside(outDir, packDir)
  )
    throw new Error("Unsafe outDir");
}

function validateOutputPath(
  rawPackDir: string,
  realPackDir: string,
  outDir: string,
) {
  validateOutput(rawPackDir, outDir);
  validateOutput(realPackDir, outDir);
  const resolvedOut = resolveNearestRealPath(outDir);
  validateOutput(rawPackDir, resolvedOut);
  validateOutput(realPackDir, resolvedOut);
}

const VALID_LOCALES = ["en", "ja", "zh"];
const VALID_LAYOUT_MODES = [
  "1v1",
  "team_2v2",
  "ffa_ring",
  "hex_wargame",
  "custom",
];
const VALID_ZONE_OWNERS = ["seat", "team", "shared"];
const VALID_ZONE_VISIBILITIES = ["public", "team", "owner_only", "hidden"];
const VALID_ZONE_KINDS = ["pile", "fan", "row", "grid", "slot", "stack"];
const VALID_TURN_SCHEDULES = [
  "alternating_seat",
  "simultaneous_team",
  "n_pattern_team",
];
const VALID_ROOM_KINDS = ["single_table", "team_series"];
const SAFE_IDENT_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const SAFE_CARD_OR_SET_IDENT_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;

function nonempty(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isStringArray(value: unknown): value is string[] {
  return (
    Array.isArray(value) && value.every((item) => typeof item === "string")
  );
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function isPositiveInt(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1;
}

function validateLocalizedText(
  value: unknown,
  field: string,
  allowEmptyEn = false,
): void {
  if (!isPlainObject(value) || typeof value.en !== "string") {
    throw new Error(
      `Invalid localized text for ${field}: expected { en: string }`,
    );
  }
  if (!allowEmptyEn && value.en.trim().length === 0) {
    throw new Error(
      `Invalid localized text for ${field}.en: expected non-empty string`,
    );
  }
  for (const loc of Object.keys(value)) {
    if (
      UNSAFE_JSON_PROTO_KEYS.has(loc) ||
      VALID_LOCALES.indexOf(loc) < 0 ||
      typeof value[loc] !== "string"
    ) {
      throw new Error(
        `Invalid localized text for ${field}.${loc}: expected string locale in ${VALID_LOCALES.join("/")}`,
      );
    }
  }
}

const UNSAFE_JSON_PROTO_KEYS = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

function assertNoUnsafeProtoKeys(rootValue: unknown, context: string): void {
  if (rootValue === null || typeof rootValue !== "object") return;
  const seen = new Set<object>();
  const stack: object[] = [rootValue];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    if (seen.has(cur)) continue;
    seen.add(cur);
    if (Array.isArray(cur)) {
      for (let i = 0; i < cur.length; i++) {
        const el = cur[i];
        if (el !== null && typeof el === "object") {
          stack.push(el);
        }
      }
      continue;
    }
    const keys = Object.getOwnPropertyNames(cur);
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i]!;
      if (UNSAFE_JSON_PROTO_KEYS.has(key)) {
        throw new Error(`Unsafe property key '${key}' in ${context}`);
      }
      const val = (cur as Record<string, unknown>)[key];
      if (val !== null && typeof val === "object") {
        stack.push(val);
      }
    }
  }
}

function validateStatsObject(value: unknown, context: string): void {
  if (!isPlainObject(value)) {
    throw new Error(`Invalid stats in ${context}: expected plain object`);
  }
  for (const key of Object.keys(value)) {
    const stat = value[key];
    if (
      typeof stat !== "string" &&
      (typeof stat !== "number" || !Number.isFinite(stat))
    ) {
      throw new Error(
        `Invalid stat '${key}' in ${context}: expected string or finite number`,
      );
    }
  }
}

function parseJsonFile(fullPath: string, label: string): unknown {
  const raw = fs.readFileSync(fullPath, "utf8");
  try {
    return JSON.parse(raw) as unknown;
  } catch (err) {
    throw new Error(
      `Invalid JSON in ${label}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

// Like the host, the builder executes trusted pack code.
function checkExports(
  code: string,
  packId: string,
  packVersion: string,
): Record<string, (...args: unknown[]) => unknown> {
  const mod: { exports: Record<string, unknown> } = { exports: {} };
  new Function("exports", "module", "sdk", code)(
    mod.exports,
    mod,
    createRuntimeSdk(),
  );
  const game = (mod.exports?.default ?? mod.exports) as Record<string, unknown>;
  if (game?.packId !== packId) throw new Error("GameModule packId mismatch");
  if (game.packVersion !== undefined && game.packVersion !== packVersion) {
    throw new Error(
      `GameModule packVersion mismatch (expected '${packVersion}', got '${String(game.packVersion)}')`,
    );
  }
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
  if (game.concede !== undefined && typeof game.concede !== "function") {
    throw new Error("Invalid GameModule concede handler");
  }
  return game as Record<string, (...args: unknown[]) => unknown>;
}

/**
 * Validates raw pack manifest JSON and fills additive default fields (`locales`,
 * `defaultLocale`, `presets`, `assetNamespace`) without mutating the input object.
 */
export function normalizePackManifest(
  manifestRaw: unknown,
  manifestLabel = "manifest.json",
): PackManifest {
  if (
    !isPlainObject(manifestRaw) ||
    manifestRaw.schema !== PACK_MANIFEST_SCHEMA
  ) {
    throw new Error(`Invalid pack manifest schema in ${manifestLabel}`);
  }
  const raw = manifestRaw as unknown as Partial<PackManifest>;
  if (typeof raw.packId !== "string" || !SAFE_IDENT_RE.test(raw.packId))
    throw new Error("Invalid packId");
  if (typeof raw.packVersion !== "string" || !isValidSemver(raw.packVersion))
    throw new Error("Invalid packVersion");
  if (raw.name !== undefined) {
    validateLocalizedText(raw.name, "manifest.name");
  }
  if (raw.description !== undefined) {
    validateLocalizedText(raw.description, "manifest.description", true);
  }
  let locales: LocaleCode[] = ["en"];
  if (raw.locales !== undefined) {
    if (!Array.isArray(raw.locales) || raw.locales.length === 0) {
      throw new Error("Invalid locales in manifest");
    }
    const seenLocales: Record<string, boolean> = Object.create(null);
    for (const loc of raw.locales) {
      if (typeof loc !== "string" || VALID_LOCALES.indexOf(loc) < 0) {
        throw new Error(`Invalid locale '${String(loc)}' in manifest.locales`);
      }
      if (seenLocales[loc]) {
        throw new Error(`Duplicate locale '${loc}' in manifest.locales`);
      }
      seenLocales[loc] = true;
    }
    locales = raw.locales.slice() as LocaleCode[];
  }
  let defaultLocale: LocaleCode = locales[0]!;
  if (raw.defaultLocale !== undefined) {
    if (
      typeof raw.defaultLocale !== "string" ||
      VALID_LOCALES.indexOf(raw.defaultLocale) < 0
    ) {
      throw new Error(
        `Invalid defaultLocale '${String(raw.defaultLocale)}' in manifest`,
      );
    }
    if (
      Array.isArray(raw.locales) &&
      raw.locales.indexOf(raw.defaultLocale) < 0
    ) {
      throw new Error(
        `defaultLocale '${raw.defaultLocale}' must be included in manifest.locales`,
      );
    }
    defaultLocale = raw.defaultLocale as LocaleCode;
  }
  let assetNamespace = raw.packId;
  if (raw.assetNamespace !== undefined) {
    if (
      typeof raw.assetNamespace !== "string" ||
      !SAFE_IDENT_RE.test(raw.assetNamespace)
    ) {
      throw new Error("Invalid assetNamespace in manifest");
    }
    assetNamespace = raw.assetNamespace;
  }
  if (!Array.isArray(raw.formats) || !raw.formats.length)
    throw new Error("Missing formats");
  if (!Array.isArray(raw.cardFiles) || !raw.cardFiles.length)
    throw new Error("Missing cardFiles");
  for (const relCardFile of raw.cardFiles) {
    if (!nonempty(relCardFile)) throw new Error("Invalid cardFiles entry");
  }
  if (!nonempty(raw.boardFile)) throw new Error("Missing boardFile");
  if (!nonempty(raw.rulesEntry)) throw new Error("Missing rulesEntry");
  const compat = checkEngineCompat(raw.engineCompat);
  if (!compat.ok) {
    throw new Error(
      `Incompatible pack ${raw.packId} (host protocol=${PLATFORM_PROTOCOL_VERSION}, sdk=${SDK_API_VERSION}): ${compat.errors.join(" ")}`,
    );
  }
  return {
    ...(raw as PackManifest),
    locales,
    defaultLocale,
    presets: raw.presets !== undefined ? raw.presets : [],
    assetNamespace,
  };
}

export async function buildGamePack(
  opts: BuildPackOptions,
): Promise<BuiltPackSummary> {
  const rawPackDir = path.resolve(opts.packDir);
  const packDir = fs.realpathSync(opts.packDir);
  const outDir = path.resolve(opts.outDir);
  validateOutputPath(rawPackDir, packDir, outDir);
  const manifestPath = path.join(packDir, "manifest.json");
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`Missing manifest.json in ${packDir}`);
  }
  const manifestRaw = parseJsonFile(
    packFile(packDir, "manifest.json"),
    "manifest.json",
  );
  const manifest = normalizePackManifest(manifestRaw, manifestPath);

  const boardPath = packFile(packDir, manifest.boardFile);
  const boardRaw = parseJsonFile(boardPath, manifest.boardFile);
  if (!isPlainObject(boardRaw) || !Array.isArray(boardRaw.cardZones))
    throw new Error("Invalid board.cardZones");
  const board = boardRaw as unknown as BoardTopologySpec;
  if (
    board.layoutMode !== undefined &&
    (typeof board.layoutMode !== "string" ||
      VALID_LAYOUT_MODES.indexOf(board.layoutMode) < 0)
  ) {
    throw new Error(`Invalid board.layoutMode: ${String(board.layoutMode)}`);
  }

  const seenZoneIds: Record<string, boolean> = Object.create(null);
  for (let i = 0; i < board.cardZones.length; i++) {
    const zone = board.cardZones[i];
    if (!isPlainObject(zone))
      throw new Error(`Invalid zone entry in board.cardZones at index ${i}`);
    if (!nonempty(zone.zoneId))
      throw new Error(`Invalid zoneId in board.cardZones at index ${i}`);
    if (seenZoneIds[zone.zoneId])
      throw new Error(`Duplicate zoneId: ${zone.zoneId}`);
    seenZoneIds[zone.zoneId] = true;
    if (zone.label !== undefined) {
      validateLocalizedText(zone.label, `board.cardZones[${i}].label`);
    }
    if (
      zone.owner !== undefined &&
      (typeof zone.owner !== "string" ||
        VALID_ZONE_OWNERS.indexOf(zone.owner) < 0)
    ) {
      throw new Error(
        `Invalid owner in board.cardZones[${i}] (${zone.zoneId})`,
      );
    }
    if (
      zone.visibility !== undefined &&
      (typeof zone.visibility !== "string" ||
        VALID_ZONE_VISIBILITIES.indexOf(zone.visibility) < 0)
    ) {
      throw new Error(
        `Invalid visibility in board.cardZones[${i}] (${zone.zoneId})`,
      );
    }
    if (
      zone.kind !== undefined &&
      (typeof zone.kind !== "string" || VALID_ZONE_KINDS.indexOf(zone.kind) < 0)
    ) {
      throw new Error(`Invalid kind in board.cardZones[${i}] (${zone.zoneId})`);
    }
    if (zone.anchor !== undefined && !nonempty(zone.anchor)) {
      throw new Error(
        `Invalid anchor in board.cardZones[${i}] (${zone.zoneId})`,
      );
    }
    if (zone.maxSlots !== undefined && !isNonNegativeInt(zone.maxSlots)) {
      throw new Error(
        `Invalid maxSlots in board.cardZones[${i}] (${zone.zoneId})`,
      );
    }
    if (zone.rowIndex !== undefined && !isNonNegativeInt(zone.rowIndex)) {
      throw new Error(
        `Invalid rowIndex in board.cardZones[${i}] (${zone.zoneId})`,
      );
    }
    if (zone.ordered !== undefined && typeof zone.ordered !== "boolean") {
      throw new Error(
        `Invalid ordered in board.cardZones[${i}] (${zone.zoneId})`,
      );
    }
  }
  if (board.tracks !== undefined) {
    if (!Array.isArray(board.tracks)) {
      throw new Error("Invalid board.tracks: expected array");
    }
    const seenTrackIds: Record<string, boolean> = Object.create(null);
    for (let i = 0; i < board.tracks.length; i++) {
      const tr = board.tracks[i];
      if (!isPlainObject(tr) || !nonempty(tr.trackId)) {
        throw new Error(`Invalid trackId in board.tracks at index ${i}`);
      }
      if (seenTrackIds[tr.trackId]) {
        throw new Error(`Duplicate trackId in board.tracks: ${tr.trackId}`);
      }
      seenTrackIds[tr.trackId] = true;
      validateLocalizedText(tr.label, `board.tracks[${i}].label`);
      if (
        typeof tr.min !== "number" ||
        !Number.isFinite(tr.min) ||
        typeof tr.max !== "number" ||
        !Number.isFinite(tr.max) ||
        tr.min > tr.max
      ) {
        throw new Error(`Invalid min/max bounds in board.tracks[${i}]`);
      }
      if (typeof tr.looping !== "boolean") {
        throw new Error(`Invalid looping flag in board.tracks[${i}]`);
      }
    }
  }
  if (board.dicePool !== undefined) {
    const dp = board.dicePool;
    if (!isPlainObject(dp) || !nonempty(dp.poolId)) {
      throw new Error("Invalid board.dicePool.poolId");
    }
    validateLocalizedText(dp.label, "board.dicePool.label");
    if (
      !Array.isArray(dp.allowedSides) ||
      dp.allowedSides.length === 0 ||
      !dp.allowedSides.every((s) => isPositiveInt(s))
    ) {
      throw new Error("Invalid board.dicePool.allowedSides");
    }
  }
  if (board.hexMap !== undefined) {
    const hm = board.hexMap;
    if (!isPlainObject(hm) || !nonempty(hm.mapId) || !Array.isArray(hm.cells)) {
      throw new Error("Invalid board.hexMap");
    }
    for (let i = 0; i < hm.cells.length; i++) {
      const cell = hm.cells[i];
      if (
        !isPlainObject(cell) ||
        typeof cell.q !== "number" ||
        !Number.isInteger(cell.q) ||
        typeof cell.r !== "number" ||
        !Number.isInteger(cell.r) ||
        !nonempty(cell.terrain)
      ) {
        throw new Error(`Invalid cell in board.hexMap.cells at index ${i}`);
      }
    }
  }

  const mergedCards: Record<string, CardMetadata> = Object.create(null);
  for (const relCardFile of manifest.cardFiles) {
    const full = packFile(packDir, relCardFile);
    const raw = parseJsonFile(full, relCardFile);
    const list = Array.isArray(raw)
      ? raw
      : isPlainObject(raw)
        ? raw.cards
        : undefined;
    if (!Array.isArray(list) || !list.length)
      throw new Error(`Missing cards in ${relCardFile}`);
    for (let i = 0; i < list.length; i++) {
      const cardRaw = list[i];
      if (
        !isPlainObject(cardRaw) ||
        !nonempty(cardRaw.cardId) ||
        !nonempty(cardRaw.setId) ||
        !nonempty(cardRaw.cardType) ||
        !isPlainObject(cardRaw.name) ||
        !nonempty(cardRaw.name.en)
      ) {
        throw new Error(
          `Invalid card metadata in ${relCardFile} at index ${i}${isPlainObject(cardRaw) && nonempty(cardRaw.cardId) ? ` (${cardRaw.cardId})` : ""}`,
        );
      }
      const cardId = cardRaw.cardId;
      if (
        UNSAFE_JSON_PROTO_KEYS.has(cardId) ||
        !SAFE_CARD_OR_SET_IDENT_RE.test(cardId)
      ) {
        throw new Error(`Invalid cardId '${cardId}' in ${relCardFile}`);
      }
      if (
        UNSAFE_JSON_PROTO_KEYS.has(cardRaw.setId) ||
        !SAFE_CARD_OR_SET_IDENT_RE.test(cardRaw.setId)
      ) {
        throw new Error(
          `Invalid setId '${cardRaw.setId}' for card '${cardId}' in ${relCardFile}`,
        );
      }
      assertNoUnsafeProtoKeys(
        cardRaw,
        `card '${cardId}' metadata in ${relCardFile}`,
      );
      if (cardRaw.extra !== undefined) {
        if (!isPlainObject(cardRaw.extra)) {
          throw new Error(
            `Invalid extra metadata for card '${cardId}' in ${relCardFile}: expected plain object`,
          );
        }
        assertNoUnsafeProtoKeys(
          cardRaw.extra,
          `card '${cardId}' extra in ${relCardFile}`,
        );
      }
      validateLocalizedText(cardRaw.name, `card '${cardId}' name`);
      if (cardRaw.text !== undefined) {
        validateLocalizedText(cardRaw.text, `card '${cardId}' text`, true);
      }
      for (const arrField of ["colors", "traits", "keywords"] as const) {
        if (
          cardRaw[arrField] !== undefined &&
          !isStringArray(cardRaw[arrField])
        ) {
          throw new Error(
            `Invalid ${arrField} for card '${cardId}' in ${relCardFile}`,
          );
        }
      }
      for (const numField of ["cost", "level"] as const) {
        const val = cardRaw[numField];
        if (
          val !== undefined &&
          (typeof val !== "number" || !Number.isFinite(val) || val < 0)
        ) {
          throw new Error(
            `Invalid ${numField} for card '${cardId}' in ${relCardFile}`,
          );
        }
      }
      if (cardRaw.stats !== undefined) {
        validateStatsObject(cardRaw.stats, `card '${cardId}'`);
      }
      if (mergedCards[cardId]) throw new Error(`Duplicate cardId: ${cardId}`);
      mergedCards[cardId] = cardRaw as unknown as CardMetadata;
    }
  }

  const seenFormatIds: Record<string, boolean> = Object.create(null);
  const formatsById: Record<string, FormatPolicy> = Object.create(null);
  let hasKnownFormatIds = false;
  for (let i = 0; i < manifest.formats.length; i++) {
    const fmt = manifest.formats[i];
    if (!isPlainObject(fmt)) {
      throw new Error(`Invalid format entry at index ${i}`);
    }
    const fmtTyped = fmt as unknown as Partial<FormatPolicy>;
    const formatLabel =
      typeof fmtTyped.formatId === "string" ? fmtTyped.formatId : "";
    if (
      !nonempty(fmtTyped.formatId) ||
      UNSAFE_JSON_PROTO_KEYS.has(fmtTyped.formatId) ||
      !SAFE_IDENT_RE.test(fmtTyped.formatId)
    ) {
      throw new Error(`Invalid or missing formatId at index ${i}`);
    }
    if (seenFormatIds[fmtTyped.formatId]) {
      throw new Error(`Duplicate formatId: ${fmtTyped.formatId}`);
    }
    seenFormatIds[fmtTyped.formatId] = true;
    hasKnownFormatIds = true;
    if (fmt.name !== undefined) {
      validateLocalizedText(fmt.name, `format '${formatLabel}' name`);
    }
    if (fmt.description !== undefined) {
      validateLocalizedText(
        fmt.description,
        `format '${formatLabel}' description`,
        true,
      );
    }
    if (fmt.seatCount !== undefined && !isPositiveInt(fmt.seatCount)) {
      throw new Error(`Invalid seatCount in format '${formatLabel}'`);
    }
    if (fmt.minSeats !== undefined) {
      if (
        !isPositiveInt(fmt.minSeats) ||
        (isPositiveInt(fmt.seatCount) && fmt.minSeats > fmt.seatCount)
      ) {
        throw new Error(`Invalid minSeats in format '${formatLabel}'`);
      }
    }
    if (
      fmt.turnSchedule !== undefined &&
      (typeof fmt.turnSchedule !== "string" ||
        VALID_TURN_SCHEDULES.indexOf(fmt.turnSchedule) < 0)
    ) {
      throw new Error(`Invalid turnSchedule in format '${formatLabel}'`);
    }
    if (
      fmt.roomKind !== undefined &&
      (typeof fmt.roomKind !== "string" ||
        VALID_ROOM_KINDS.indexOf(fmt.roomKind) < 0)
    ) {
      throw new Error(`Invalid roomKind in format '${formatLabel}'`);
    }
    if (
      fmt.parallelBoards !== undefined &&
      !isPositiveInt(fmt.parallelBoards)
    ) {
      throw new Error(`Invalid parallelBoards in format '${formatLabel}'`);
    }
    if (fmt.teams !== undefined) {
      if (!Array.isArray(fmt.teams)) {
        throw new Error(`Invalid teams in format '${formatLabel}'`);
      }
      const seenTeamIds: Record<string, boolean> = Object.create(null);
      const seenTeamSeats: Record<number, boolean> = Object.create(null);
      for (let ti = 0; ti < fmt.teams.length; ti++) {
        const team = fmt.teams[ti];
        if (!isPlainObject(team) || !nonempty(team.teamId)) {
          throw new Error(
            `Invalid teamId in format '${formatLabel}' at index ${ti}`,
          );
        }
        if (seenTeamIds[team.teamId]) {
          throw new Error(
            `Duplicate teamId '${team.teamId}' in format '${formatLabel}'`,
          );
        }
        seenTeamIds[team.teamId] = true;
        if (!Array.isArray(team.seats) || team.seats.length === 0) {
          throw new Error(
            `Invalid seats for team '${team.teamId}' in format '${formatLabel}'`,
          );
        }
        for (const sIdx of team.seats) {
          if (
            !isNonNegativeInt(sIdx) ||
            (isPositiveInt(fmt.seatCount) && sIdx >= fmt.seatCount) ||
            seenTeamSeats[sIdx]
          ) {
            throw new Error(
              `Invalid or duplicate team seat '${String(sIdx)}' in format '${formatLabel}'`,
            );
          }
          seenTeamSeats[sIdx] = true;
        }
        if (
          !isNonNegativeInt(team.leaderSeat) ||
          team.seats.indexOf(team.leaderSeat) < 0
        ) {
          throw new Error(
            `Invalid leaderSeat for team '${team.teamId}' in format '${formatLabel}'`,
          );
        }
      }
    }
    if (fmt.deckRules !== undefined) {
      const dr = fmt.deckRules;
      if (
        !isPlainObject(dr) ||
        !Array.isArray(dr.sections) ||
        dr.sections.length === 0
      ) {
        throw new Error(`Invalid deckRules in format '${formatLabel}'`);
      }
      const seenSections: Record<string, boolean> = Object.create(null);
      for (let si = 0; si < dr.sections.length; si++) {
        const sec = dr.sections[si];
        if (!isPlainObject(sec) || !nonempty(sec.sectionId)) {
          throw new Error(
            `Invalid deckRules.sections[${si}] in format '${formatLabel}'`,
          );
        }
        if (seenSections[sec.sectionId]) {
          throw new Error(
            `Duplicate deckRules sectionId '${sec.sectionId}' in format '${formatLabel}'`,
          );
        }
        seenSections[sec.sectionId] = true;
        if (sec.label !== undefined) {
          validateLocalizedText(
            sec.label,
            `format '${formatLabel}' section '${sec.sectionId}' label`,
          );
        }
        if (
          !isNonNegativeInt(sec.minCards) ||
          !isNonNegativeInt(sec.maxCards) ||
          sec.minCards > sec.maxCards ||
          !isNonNegativeInt(sec.maxCopiesPerCard) ||
          !isStringArray(sec.allowedCardTypes)
        ) {
          throw new Error(
            `Invalid bounds in deckRules section '${sec.sectionId}' in format '${formatLabel}'`,
          );
        }
      }
      if (dr.minColors !== undefined && !isNonNegativeInt(dr.minColors)) {
        throw new Error(
          `Invalid deckRules.minColors in format '${formatLabel}'`,
        );
      }
      if (
        dr.maxColors !== undefined &&
        (!isNonNegativeInt(dr.maxColors) ||
          (isNonNegativeInt(dr.minColors) && dr.minColors > dr.maxColors))
      ) {
        throw new Error(
          `Invalid deckRules.maxColors in format '${formatLabel}'`,
        );
      }
    }
    if (fmtTyped.banlist !== undefined) {
      if (!isPlainObject(fmtTyped.banlist)) {
        throw new Error(`Invalid banlist in format '${formatLabel}'`);
      }
      for (const cardId of Object.keys(fmtTyped.banlist)) {
        if (!mergedCards[cardId]) {
          throw new Error(
            `Unknown banlist card '${cardId}' in format '${formatLabel}'`,
          );
        }
        const limit = fmtTyped.banlist[cardId];
        if (!isNonNegativeInt(limit)) {
          throw new Error(
            `Invalid banlist limit for card '${cardId}' in format '${formatLabel}'`,
          );
        }
      }
    }
    if (fmtTyped.overrides !== undefined) {
      if (!isPlainObject(fmtTyped.overrides)) {
        throw new Error(`Invalid overrides in format '${formatLabel}'`);
      }
      for (const cardId of Object.keys(fmtTyped.overrides)) {
        if (!mergedCards[cardId]) {
          throw new Error(
            `Unknown override card '${cardId}' in format '${formatLabel}'`,
          );
        }
        const ov = (fmtTyped.overrides as Record<string, unknown>)[cardId];
        if (!isPlainObject(ov)) {
          throw new Error(
            `Invalid override payload for card '${cardId}' in format '${formatLabel}'`,
          );
        }
        assertNoUnsafeProtoKeys(
          ov,
          `override '${cardId}' in format '${formatLabel}'`,
        );
        if (ov.extra !== undefined && !isPlainObject(ov.extra)) {
          throw new Error(
            `Invalid override extra for card '${cardId}' in format '${formatLabel}': expected plain object`,
          );
        }
        if (
          ov.cost !== undefined &&
          (typeof ov.cost !== "number" ||
            !Number.isFinite(ov.cost) ||
            ov.cost < 0)
        ) {
          throw new Error(
            `Invalid override cost for card '${cardId}' in format '${formatLabel}'`,
          );
        }
        if (
          ov.level !== undefined &&
          (typeof ov.level !== "number" ||
            !Number.isFinite(ov.level) ||
            ov.level < 0)
        ) {
          throw new Error(
            `Invalid override level for card '${cardId}' in format '${formatLabel}'`,
          );
        }
        for (const arrField of ["colors", "traits", "keywords"] as const) {
          if (ov[arrField] !== undefined && !isStringArray(ov[arrField])) {
            throw new Error(
              `Invalid override ${arrField} for card '${cardId}' in format '${formatLabel}'`,
            );
          }
        }
        if (ov.stats !== undefined) {
          validateStatsObject(
            ov.stats,
            `override '${cardId}' in format '${formatLabel}'`,
          );
        }
        if (ov.text !== undefined) {
          validateLocalizedText(
            ov.text,
            `override '${cardId}' text in format '${formatLabel}'`,
            true,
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
      if (!isPlainObject(preset)) {
        throw new Error(`Invalid preset entry at index ${i}`);
      }
      if (!nonempty(preset.id)) {
        throw new Error(`Invalid or missing preset id at index ${i}`);
      }
      const presetLabel = preset.id;
      if (seenPresetIds[preset.id]) {
        throw new Error(`Duplicate preset id: ${preset.id}`);
      }
      seenPresetIds[preset.id] = true;
      if (preset.name !== undefined) {
        validateLocalizedText(preset.name, `preset '${presetLabel}' name`);
      }
      if (preset.description !== undefined) {
        validateLocalizedText(
          preset.description,
          `preset '${presetLabel}' description`,
          true,
        );
      }
      if (preset.colors !== undefined && !isStringArray(preset.colors)) {
        throw new Error(`Invalid colors in preset '${presetLabel}'`);
      }
      if (preset.formatIds !== undefined) {
        if (!isStringArray(preset.formatIds)) {
          throw new Error(`Invalid formatIds in preset '${presetLabel}'`);
        }
        if (hasKnownFormatIds) {
          for (const fid of preset.formatIds) {
            if (!seenFormatIds[fid]) {
              throw new Error(
                `Unknown formatId '${fid}' in preset '${presetLabel}'`,
              );
            }
          }
        }
      }
      if (preset.deck !== undefined) {
        if (
          !isPlainObject(preset.deck) ||
          !isPlainObject(preset.deck.sections)
        ) {
          throw new Error(`Invalid deck sections in preset '${presetLabel}'`);
        }
        const sections = preset.deck.sections;
        for (const sectionId of Object.keys(sections)) {
          const cardIds = sections[sectionId];
          if (!Array.isArray(cardIds)) {
            throw new Error(
              `Invalid section '${sectionId}' in preset '${presetLabel}'`,
            );
          }
          for (const cardId of cardIds) {
            if (typeof cardId !== "string" || !mergedCards[cardId]) {
              throw new Error(
                `Unknown preset card '${String(cardId)}' in preset '${presetLabel}'`,
              );
            }
          }
        }
      }
    }
  }

  const catalog: CardCatalog = {
    schema: PACK_CATALOG_SCHEMA,
    packId: manifest.packId,
    packVersion: manifest.packVersion,
    cards: mergedCards,
  };
  for (let i = 0; i < manifest.formats.length; i++) {
    const fmt = manifest.formats[i];
    if (fmt && typeof fmt.formatId === "string") {
      formatsById[fmt.formatId] = fmt;
    }
  }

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
          build.onResolve(
            { filter: /^@tcg\/platform-kernel(?:\/(?:facilities|replay))?$/ },
            () => ({
              path: "tcg-kernel",
              namespace: "injected-sdk",
            }),
          );
          build.onResolve(
            { filter: /^@tcg\/sdk\/(?:pack-builder|es5-ast-guard)$/ },
            (args) => ({
              errors: [
                {
                  text: `Pack rules cannot bundle build-time subpath '${args.path}'`,
                },
              ],
            }),
          );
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

  // Verify strict ES5 syntax parseability and stdlib safety for Nakama Goja
  parseAndValidateEs5(finalRules, acorn.parse);

  const compiledGame = checkExports(
    finalRules,
    manifest.packId,
    manifest.packVersion,
  );
  if (Array.isArray(manifest.presets)) {
    for (let i = 0; i < manifest.presets.length; i++) {
      const preset = manifest.presets[i]!;
      if (!preset.deck || !Array.isArray(preset.formatIds)) continue;
      for (let j = 0; j < preset.formatIds.length; j++) {
        const fid = preset.formatIds[j]!;
        const fmt = formatsById[fid];
        if (!fmt) continue;
        const patched = applyFormatOverrides(catalog, fmt.overrides);
        const res = compiledGame.validateDeck!(preset.deck, fmt, patched);
        if (res !== undefined && (!isPlainObject(res) || res.ok !== true)) {
          const rawErrs =
            isPlainObject(res) && Array.isArray(res.errors)
              ? (res.errors as unknown[])
              : null;
          const errs = rawErrs
            ? rawErrs
                .map((e: unknown) =>
                  isPlainObject(e)
                    ? `${String(e.code ?? "ERROR")}: ${String(e.message ?? "")}`
                    : String(e),
                )
                .join("; ")
            : "deck rejected";
          throw new Error(
            `Preset '${preset.id}' failed validateDeck for format '${fid}': ${errs}`,
          );
        }
      }
    }
  }
  // Resolve existing symlink aliases & ancestor symlinks before replacing output.
  validateOutputPath(rawPackDir, packDir, outDir);
  const existingOutStat = fs.lstatSync(outDir, { throwIfNoEntry: false });
  if (existingOutStat && existingOutStat.isDirectory()) {
    for (const entry of fs.readdirSync(outDir)) {
      fs.rmSync(path.join(outDir, entry), { recursive: true, force: true });
    }
  } else {
    fs.rmSync(outDir, { recursive: true, force: true });
    fs.mkdirSync(outDir, { recursive: true, mode: 0o755 });
  }
  fs.chmodSync(outDir, 0o755);

  const writeOutFile = (fileName: string, content: string) => {
    const filePath = path.join(outDir, fileName);
    fs.writeFileSync(filePath, content, { mode: 0o644 });
    fs.chmodSync(filePath, 0o644);
  };

  // Emit server-mounted pack files
  writeOutFile("manifest.json", JSON.stringify(manifest, null, 2) + "\n");
  writeOutFile("board.json", JSON.stringify(board, null, 2) + "\n");
  writeOutFile("catalog.json", JSON.stringify(catalog, null, 2) + "\n");
  writeOutFile("rules.es5.js", finalRules);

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
  const clientPackJson = JSON.stringify(clientPack) + "\n";
  writeOutFile("client-pack.json", clientPackJson);

  const rulesBytes = Buffer.byteLength(finalRules, "utf8");
  const clientPackBytes = Buffer.byteLength(clientPackJson, "utf8");
  const warn = opts.onWarn ?? console.warn;
  if (rulesBytes > DEFAULT_RULES_BUNDLE_WARN_BYTES) {
    warn(
      `[pack-builder] ${manifest.packId} rules.es5.js is ${rulesBytes} bytes (soft budget ${DEFAULT_RULES_BUNDLE_WARN_BYTES})`,
    );
  }
  if (clientPackBytes > DEFAULT_CLIENT_PACK_WARN_BYTES) {
    warn(
      `[pack-builder] ${manifest.packId} client-pack.json is ${clientPackBytes} bytes (soft budget ${DEFAULT_CLIENT_PACK_WARN_BYTES})`,
    );
  }

  return {
    packId: manifest.packId,
    packVersion: manifest.packVersion,
    protocolVersion: PLATFORM_PROTOCOL_VERSION,
    sdkApiVersion: SDK_API_VERSION,
    cardCount: Object.keys(mergedCards).length,
    rulesBytes,
    clientPackBytes,
  };
}
