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
  type FormatPolicy,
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
  if (value.ja !== undefined && typeof value.ja !== "string") {
    throw new Error(`Invalid localized text for ${field}.ja: expected string`);
  }
  if (value.zh !== undefined && typeof value.zh !== "string") {
    throw new Error(`Invalid localized text for ${field}.zh: expected string`);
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

const ES6_FORBIDDEN_GLOBALS = new Set([
  "Set",
  "Map",
  "WeakMap",
  "WeakSet",
  "WeakRef",
  "FinalizationRegistry",
  "Promise",
  "Symbol",
  "Proxy",
  "Reflect",
  "BigInt",
  "Atomics",
  "SharedArrayBuffer",
  "ArrayBuffer",
  "DataView",
  "Int8Array",
  "Uint8Array",
  "Uint8ClampedArray",
  "Int16Array",
  "Uint16Array",
  "Int32Array",
  "Uint32Array",
  "Float32Array",
  "Float64Array",
  "BigInt64Array",
  "BigUint64Array",
  "globalThis",
  "window",
  "self",
  "global",
  "Intl",
  "AggregateError",
  "Iterator",
  "structuredClone",
  "queueMicrotask",
  "fetch",
  "URL",
  "URLSearchParams",
  "TextEncoder",
  "TextDecoder",
  "AbortController",
]);

const ES6_FORBIDDEN_STATIC_MEMBERS: Record<string, ReadonlySet<string>> = {
  Object: new Set([
    "assign",
    "entries",
    "values",
    "fromEntries",
    "is",
    "getOwnPropertyDescriptors",
    "getOwnPropertySymbols",
    "setPrototypeOf",
    "hasOwn",
    "groupBy",
  ]),
  Array: new Set(["from", "of", "fromAsync"]),
  Number: new Set([
    "isFinite",
    "isInteger",
    "isNaN",
    "isSafeInteger",
    "parseFloat",
    "parseInt",
    "EPSILON",
    "MAX_SAFE_INTEGER",
    "MIN_SAFE_INTEGER",
  ]),
  Math: new Set([
    "trunc",
    "sign",
    "clz32",
    "imul",
    "fround",
    "hypot",
    "cbrt",
    "expm1",
    "log1p",
    "log2",
    "log10",
    "sinh",
    "cosh",
    "tanh",
    "asinh",
    "acosh",
    "atanh",
  ]),
  String: new Set(["fromCodePoint", "raw"]),
};

const ES6_FORBIDDEN_INSTANCE_METHODS = new Set([
  "includes",
  "flat",
  "flatMap",
  "findLast",
  "findLastIndex",
  "toReversed",
  "toSorted",
  "toSpliced",
  "copyWithin",
  "repeat",
  "padStart",
  "padEnd",
  "trimStart",
  "trimEnd",
  "trimLeft",
  "trimRight",
  "replaceAll",
  "matchAll",
  "codePointAt",
  "normalize",
]);

const ES6_FORBIDDEN_PROTOTYPE_METHODS = new Set([
  ...ES6_FORBIDDEN_INSTANCE_METHODS,
  "at",
  "fill",
]);

const BUILTIN_PROTOTYPE_OWNERS = new Set([
  "Object",
  "Array",
  "String",
  "Number",
  "Boolean",
  "Date",
  "RegExp",
  "Function",
]);

const GLOBAL_HOST_ALIASES = new Set(["globalThis", "window", "self", "global"]);

function getStaticAliases(node: acorn.Node, scope: AstScope): string[] {
  const out: string[] = [];
  function pushUnique(name: string) {
    if (out.indexOf(name) < 0) out.push(name);
  }
  function walk(cur: acorn.Node): void {
    switch (cur.type) {
      case "Identifier": {
        const name = (cur as acorn.Identifier).name;
        if (!isShadowed(scope, name)) pushUnique(name);
        return;
      }
      case "SequenceExpression": {
        const exprs = (cur as acorn.SequenceExpression).expressions;
        if (exprs.length > 0) walk(exprs[exprs.length - 1]!);
        return;
      }
      case "ConditionalExpression": {
        const ce = cur as acorn.ConditionalExpression;
        walk(ce.consequent);
        walk(ce.alternate);
        return;
      }
      case "LogicalExpression": {
        const le = cur as acorn.LogicalExpression;
        walk(le.left);
        walk(le.right);
        return;
      }
      case "MemberExpression": {
        const mem = cur as acorn.MemberExpression;
        const prop = getMemberName(mem);
        if (!prop) return;
        const parents = getStaticAliases(mem.object, scope);
        for (const p of parents) {
          if (GLOBAL_HOST_ALIASES.has(p)) {
            pushUnique(prop);
            break;
          }
        }
        return;
      }
    }
  }
  walk(node);
  return out;
}

type GuardSetPair = {
  truthy: Set<string>;
  falsy: Set<string>;
};

type AstScope = {
  locals: Set<string>;
  constGuards: Map<string, GuardSetPair>;
  parent: AstScope | null;
};

function emptyGuardPair(): GuardSetPair {
  return { truthy: new Set(), falsy: new Set() };
}

function getMemberName(node: acorn.MemberExpression): string | null {
  if (!node.computed && node.property.type === "Identifier") {
    return (node.property as acorn.Identifier).name;
  }
  if (
    node.computed &&
    node.property.type === "Literal" &&
    typeof (node.property as acorn.Literal).value === "string"
  ) {
    return (node.property as acorn.Literal).value as string;
  }
  return null;
}

function isShadowed(scope: AstScope, name: string): boolean {
  let cur: AstScope | null = scope;
  while (cur) {
    if (cur.locals.has(name)) return true;
    cur = cur.parent;
  }
  return false;
}

function lookupConstGuard(
  scope: AstScope,
  name: string,
): GuardSetPair | undefined {
  let cur: AstScope | null = scope;
  while (cur) {
    const found = cur.constGuards.get(name);
    if (found) return found;
    if (cur.locals.has(name)) return undefined;
    cur = cur.parent;
  }
  return undefined;
}

function collectScopeDeclarations(
  statements: readonly acorn.Node[],
  locals: Set<string>,
  reassigned: Set<string>,
): void {
  function scan(node: acorn.Node | null | undefined, insideNestedFn: boolean) {
    if (!node || typeof node !== "object") return;
    switch (node.type) {
      case "FunctionDeclaration": {
        const fn = node as acorn.FunctionDeclaration;
        if (!insideNestedFn && fn.id) locals.add(fn.id.name);
        return;
      }
      case "FunctionExpression":
        return;
      case "VariableDeclaration": {
        const vd = node as acorn.VariableDeclaration;
        for (const decl of vd.declarations) {
          if (!insideNestedFn && decl.id.type === "Identifier") {
            locals.add((decl.id as acorn.Identifier).name);
          }
          if (decl.init) scan(decl.init, insideNestedFn);
        }
        return;
      }
      case "AssignmentExpression": {
        const ae = node as acorn.AssignmentExpression;
        if (ae.left.type === "Identifier") {
          reassigned.add((ae.left as acorn.Identifier).name);
        } else {
          scan(ae.left, insideNestedFn);
        }
        scan(ae.right, insideNestedFn);
        return;
      }
      case "UpdateExpression": {
        const ue = node as acorn.UpdateExpression;
        if (ue.argument.type === "Identifier") {
          reassigned.add((ue.argument as acorn.Identifier).name);
        } else {
          scan(ue.argument, insideNestedFn);
        }
        return;
      }
      default:
        break;
    }
    for (const key of Object.keys(node)) {
      if (key === "type" || key === "start" || key === "end" || key === "loc")
        continue;
      const val = (node as unknown as Record<string, unknown>)[key];
      if (Array.isArray(val)) {
        for (const item of val) {
          if (item && typeof item === "object" && "type" in item) {
            scan(item as acorn.Node, insideNestedFn);
          }
        }
      } else if (val && typeof val === "object" && "type" in val) {
        scan(val as acorn.Node, insideNestedFn);
      }
    }
  }
  for (const stmt of statements) scan(stmt, false);
}

function getGuardKeysForTarget(
  target: acorn.Node,
  scope: AstScope,
  allowBareGlobal: boolean,
): string[] {
  if (target.type === "Identifier") {
    const name = (target as acorn.Identifier).name;
    if (!allowBareGlobal || isShadowed(scope, name)) return [];
    return [`global:${name}`];
  }
  if (target.type === "MemberExpression") {
    const mem = target as acorn.MemberExpression;
    const prop = getMemberName(mem);
    if (!prop) return [];
    const keys: string[] = [];
    for (const objName of getStaticAliases(mem.object, scope)) {
      if (
        ES6_FORBIDDEN_STATIC_MEMBERS[objName] ||
        GLOBAL_HOST_ALIASES.has(objName)
      ) {
        keys.push(`member:${objName}.${prop}`);
      }
    }
    if (mem.object.type === "MemberExpression") {
      const inner = mem.object as acorn.MemberExpression;
      if (getMemberName(inner) === "prototype") {
        for (const owner of getStaticAliases(inner.object, scope)) {
          if (BUILTIN_PROTOTYPE_OWNERS.has(owner)) {
            keys.push(`proto:${owner}.${prop}`, `method:${prop}`);
          }
        }
      }
    }
    return keys.length > 0 ? keys : [`method:${prop}`];
  }
  return [];
}

function extractGuards(node: acorn.Node, scope: AstScope): GuardSetPair {
  if (node.type === "Identifier") {
    const bound = lookupConstGuard(scope, (node as acorn.Identifier).name);
    return bound
      ? { truthy: new Set(bound.truthy), falsy: new Set(bound.falsy) }
      : emptyGuardPair();
  }
  if (node.type === "MemberExpression") {
    const keys = getGuardKeysForTarget(node, scope, false);
    return { truthy: new Set(keys), falsy: new Set() };
  }
  if (node.type === "UnaryExpression") {
    const ue = node as acorn.UnaryExpression;
    if (ue.operator === "!") {
      const inner = extractGuards(ue.argument, scope);
      return { truthy: inner.falsy, falsy: inner.truthy };
    }
    return emptyGuardPair();
  }
  if (node.type === "BinaryExpression") {
    const be = node as acorn.BinaryExpression;
    if (
      be.operator !== "==" &&
      be.operator !== "===" &&
      be.operator !== "!=" &&
      be.operator !== "!=="
    ) {
      return emptyGuardPair();
    }
    let typeofArg: acorn.Node | null = null;
    let literalVal: unknown = undefined;
    if (
      be.left.type === "UnaryExpression" &&
      (be.left as acorn.UnaryExpression).operator === "typeof" &&
      be.right.type === "Literal"
    ) {
      typeofArg = (be.left as acorn.UnaryExpression).argument;
      literalVal = (be.right as acorn.Literal).value;
    } else if (
      be.right.type === "UnaryExpression" &&
      (be.right as acorn.UnaryExpression).operator === "typeof" &&
      be.left.type === "Literal"
    ) {
      typeofArg = (be.right as acorn.UnaryExpression).argument;
      literalVal = (be.left as acorn.Literal).value;
    }
    if (!typeofArg || typeof literalVal !== "string") return emptyGuardPair();
    const isEq = be.operator === "==" || be.operator === "===";
    const keys = getGuardKeysForTarget(typeofArg, scope, true);
    if (keys.length === 0) return emptyGuardPair();
    if (
      (isEq && literalVal === "function") ||
      (!isEq && literalVal === "undefined")
    ) {
      return { truthy: new Set(keys), falsy: new Set() };
    }
    if (
      (isEq && literalVal === "undefined") ||
      (!isEq && literalVal === "function")
    ) {
      return { truthy: new Set(), falsy: new Set(keys) };
    }
    return emptyGuardPair();
  }
  if (node.type === "LogicalExpression") {
    const le = node as acorn.LogicalExpression;
    const left = extractGuards(le.left, scope);
    const right = extractGuards(le.right, scope);
    if (le.operator === "&&") {
      return {
        truthy: new Set([...left.truthy, ...right.truthy]),
        falsy: new Set(),
      };
    }
    if (le.operator === "||") {
      return {
        truthy: new Set(),
        falsy: new Set([...left.falsy, ...right.falsy]),
      };
    }
  }
  return emptyGuardPair();
}

function statementAlwaysTerminates(
  stmt: acorn.Node | null | undefined,
): boolean {
  if (!stmt) return false;
  if (stmt.type === "ReturnStatement" || stmt.type === "ThrowStatement") {
    return true;
  }
  if (stmt.type === "BlockStatement") {
    const body = (stmt as acorn.BlockStatement).body;
    return body.some((s) => statementAlwaysTerminates(s));
  }
  if (stmt.type === "IfStatement") {
    const ifs = stmt as acorn.IfStatement;
    return (
      Boolean(ifs.alternate) &&
      statementAlwaysTerminates(ifs.consequent) &&
      statementAlwaysTerminates(ifs.alternate)
    );
  }
  return false;
}

function formatAstError(message: string, node: acorn.Node): Error {
  const loc = node.loc?.start
    ? ` (line ${node.loc.start.line}:${node.loc.start.column + 1})`
    : "";
  return new Error(
    `Pack rules.es5.js ${message}${loc}; incompatible with Nakama Goja ES5`,
  );
}

/**
 * Walks the compiled ES5 AST and rejects unguarded ES6+ runtime globals,
 * static methods, and prototype methods that fail under Nakama Goja ES5.
 */
export function validateEs5RuntimeStdlib(ast: acorn.Program): void {
  function createFunctionScope(
    statements: readonly acorn.Node[],
    extraParams: readonly string[],
    parent: AstScope | null,
  ): AstScope {
    const locals = new Set<string>(extraParams);
    const reassigned = new Set<string>();
    collectScopeDeclarations(statements, locals, reassigned);
    const constGuards = new Map<string, GuardSetPair>();
    const scope: AstScope = { locals, constGuards, parent };

    function collectConstGuards(list: readonly acorn.Node[]) {
      for (const s of list) {
        if (s.type !== "VariableDeclaration") continue;
        for (const decl of (s as acorn.VariableDeclaration).declarations) {
          if (
            decl.id.type === "Identifier" &&
            decl.init &&
            !reassigned.has((decl.id as acorn.Identifier).name)
          ) {
            const g = extractGuards(decl.init, scope);
            if (g.truthy.size > 0 || g.falsy.size > 0) {
              constGuards.set((decl.id as acorn.Identifier).name, g);
            }
          }
        }
      }
    }
    collectConstGuards(statements);
    return scope;
  }

  function unionGuards(
    base: ReadonlySet<string>,
    extra: ReadonlySet<string>,
  ): Set<string> {
    if (extra.size === 0) return new Set(base);
    return new Set([...base, ...extra]);
  }

  function checkMemberNode(
    mem: acorn.MemberExpression,
    scope: AstScope,
    guards: ReadonlySet<string>,
    isPredicate: boolean,
  ): void {
    const prop = getMemberName(mem);
    const aliases = getStaticAliases(mem.object, scope);
    if (!prop) {
      if (isPredicate) return;
      for (const objName of aliases) {
        if (
          ES6_FORBIDDEN_STATIC_MEMBERS[objName] ||
          GLOBAL_HOST_ALIASES.has(objName)
        ) {
          throw formatAstError(
            `uses dynamic property lookup on '${objName}' which bypasses ES5 stdlib checks`,
            mem,
          );
        }
      }
      if (mem.object.type === "MemberExpression") {
        const inner = mem.object as acorn.MemberExpression;
        if (getMemberName(inner) === "prototype") {
          for (const owner of getStaticAliases(inner.object, scope)) {
            if (BUILTIN_PROTOTYPE_OWNERS.has(owner)) {
              throw formatAstError(
                `uses dynamic property lookup on '${owner}.prototype' which bypasses ES5 stdlib checks`,
                mem,
              );
            }
          }
        }
      }
      return;
    }
    for (const objName of aliases) {
      const forbidden = ES6_FORBIDDEN_STATIC_MEMBERS[objName];
      if (
        forbidden?.has(prop) &&
        !isPredicate &&
        !guards.has(`member:${objName}.${prop}`)
      ) {
        throw formatAstError(
          `uses unguarded ES6+ API '${objName}.${prop}'`,
          mem,
        );
      }
      if (
        GLOBAL_HOST_ALIASES.has(objName) &&
        ES6_FORBIDDEN_GLOBALS.has(prop) &&
        !isPredicate &&
        !guards.has(`member:${objName}.${prop}`) &&
        !guards.has(`global:${prop}`)
      ) {
        throw formatAstError(
          `uses unguarded ES6+ API '${objName}.${prop}'`,
          mem,
        );
      }
    }
    if (mem.object.type === "MemberExpression") {
      const inner = mem.object as acorn.MemberExpression;
      if (getMemberName(inner) === "prototype") {
        for (const owner of getStaticAliases(inner.object, scope)) {
          if (
            BUILTIN_PROTOTYPE_OWNERS.has(owner) &&
            ES6_FORBIDDEN_PROTOTYPE_METHODS.has(prop) &&
            !isPredicate &&
            !guards.has(`proto:${owner}.${prop}`) &&
            !guards.has(`method:${prop}`)
          ) {
            throw formatAstError(
              `uses unguarded ES6+ API '${owner}.prototype.${prop}'`,
              mem,
            );
          }
        }
      }
    }
  }

  function visitExpr(
    node: acorn.Node,
    scope: AstScope,
    guards: ReadonlySet<string>,
    isPredicate: boolean,
  ): void {
    switch (node.type) {
      case "Identifier": {
        const name = (node as acorn.Identifier).name;
        if (
          !isShadowed(scope, name) &&
          ES6_FORBIDDEN_GLOBALS.has(name) &&
          !guards.has(`global:${name}`)
        ) {
          throw formatAstError(`uses unguarded ES6+ global '${name}'`, node);
        }
        return;
      }
      case "Literal":
      case "ThisExpression":
        return;
      case "ArrayExpression": {
        for (const el of (node as acorn.ArrayExpression).elements) {
          if (el) visitExpr(el, scope, guards, false);
        }
        return;
      }
      case "ObjectExpression": {
        for (const prop of (node as acorn.ObjectExpression).properties) {
          if (prop.type === "Property") {
            if (prop.computed) visitExpr(prop.key, scope, guards, false);
            visitExpr(prop.value, scope, guards, false);
          }
        }
        return;
      }
      case "FunctionExpression": {
        visitFunction(node as acorn.FunctionExpression, scope, guards);
        return;
      }
      case "SequenceExpression": {
        const exprs = (node as acorn.SequenceExpression).expressions;
        for (let i = 0; i < exprs.length; i++) {
          visitExpr(
            exprs[i]!,
            scope,
            guards,
            isPredicate && i === exprs.length - 1,
          );
        }
        return;
      }
      case "UnaryExpression": {
        const ue = node as acorn.UnaryExpression;
        if (ue.operator === "typeof") {
          if (ue.argument.type === "Identifier") return;
          if (ue.argument.type === "MemberExpression") {
            const mem = ue.argument as acorn.MemberExpression;
            visitExpr(mem.object, scope, guards, false);
            if (mem.computed) visitExpr(mem.property, scope, guards, false);
            return;
          }
          visitExpr(ue.argument, scope, guards, false);
          return;
        }
        if (ue.operator === "!") {
          visitExpr(ue.argument, scope, guards, true);
          return;
        }
        visitExpr(ue.argument, scope, guards, false);
        return;
      }
      case "BinaryExpression": {
        const be = node as acorn.BinaryExpression;
        visitExpr(be.left, scope, guards, false);
        visitExpr(be.right, scope, guards, false);
        return;
      }
      case "LogicalExpression": {
        const le = node as acorn.LogicalExpression;
        if (le.operator === "&&") {
          const leftPredicate =
            isPredicate || le.left.type === "MemberExpression";
          visitExpr(le.left, scope, guards, leftPredicate);
          const extracted = extractGuards(le.left, scope);
          visitExpr(
            le.right,
            scope,
            unionGuards(guards, extracted.truthy),
            isPredicate,
          );
          return;
        }
        if (le.operator === "||") {
          const leftPredicate =
            isPredicate || le.left.type === "MemberExpression";
          visitExpr(le.left, scope, guards, leftPredicate);
          const extracted = extractGuards(le.left, scope);
          visitExpr(
            le.right,
            scope,
            unionGuards(guards, extracted.falsy),
            isPredicate,
          );
          return;
        }
        visitExpr(le.left, scope, guards, false);
        visitExpr(le.right, scope, guards, false);
        return;
      }
      case "ConditionalExpression": {
        const ce = node as acorn.ConditionalExpression;
        visitExpr(ce.test, scope, guards, true);
        const extracted = extractGuards(ce.test, scope);
        visitExpr(
          ce.consequent,
          scope,
          unionGuards(guards, extracted.truthy),
          isPredicate,
        );
        visitExpr(
          ce.alternate,
          scope,
          unionGuards(guards, extracted.falsy),
          isPredicate,
        );
        return;
      }
      case "AssignmentExpression": {
        const ae = node as acorn.AssignmentExpression;
        if (ae.left.type === "Identifier") {
          visitExpr(ae.left, scope, guards, false);
        } else if (ae.left.type === "MemberExpression") {
          const mem = ae.left as acorn.MemberExpression;
          visitExpr(mem.object, scope, guards, false);
          if (mem.computed) visitExpr(mem.property, scope, guards, false);
          checkMemberNode(mem, scope, guards, false);
        }
        visitExpr(ae.right, scope, guards, false);
        return;
      }
      case "UpdateExpression": {
        const ue = node as acorn.UpdateExpression;
        if (ue.argument.type === "MemberExpression") {
          const mem = ue.argument as acorn.MemberExpression;
          visitExpr(mem.object, scope, guards, false);
          if (mem.computed) visitExpr(mem.property, scope, guards, false);
          checkMemberNode(mem, scope, guards, false);
        } else {
          visitExpr(ue.argument, scope, guards, false);
        }
        return;
      }
      case "MemberExpression": {
        const mem = node as acorn.MemberExpression;
        visitExpr(mem.object, scope, guards, false);
        if (mem.computed) visitExpr(mem.property, scope, guards, false);
        checkMemberNode(mem, scope, guards, isPredicate);
        return;
      }
      case "CallExpression":
      case "NewExpression": {
        const call = node as acorn.CallExpression | acorn.NewExpression;
        if (call.callee.type === "MemberExpression") {
          const mem = call.callee as acorn.MemberExpression;
          visitExpr(mem.object, scope, guards, false);
          if (mem.computed) visitExpr(mem.property, scope, guards, false);
          checkMemberNode(mem, scope, guards, false);
          const prop = getMemberName(mem);
          if (
            prop &&
            ES6_FORBIDDEN_INSTANCE_METHODS.has(prop) &&
            !guards.has(`method:${prop}`)
          ) {
            throw formatAstError(
              `uses unguarded ES6+ method '.${prop}()'`,
              call,
            );
          }
        } else {
          visitExpr(call.callee, scope, guards, false);
        }
        if (call.arguments.length >= 2) {
          const flagsArg = call.arguments[1]!;
          if (
            flagsArg.type === "Literal" &&
            typeof (flagsArg as acorn.Literal).value === "string"
          ) {
            const aliases = getStaticAliases(call.callee, scope);
            if (aliases.indexOf("RegExp") >= 0) {
              const flags = (flagsArg as acorn.Literal).value as string;
              if (/[^gim]/.test(flags)) {
                throw formatAstError(
                  `uses non-ES5 RegExp flags '${flags}'`,
                  call,
                );
              }
            }
          }
        }
        for (const arg of call.arguments) {
          visitExpr(arg, scope, guards, false);
        }
        return;
      }
      default:
        return;
    }
  }

  function visitFunction(
    fn: acorn.FunctionDeclaration | acorn.FunctionExpression,
    parentScope: AstScope,
    guards: ReadonlySet<string>,
  ): void {
    const params: string[] = [];
    for (const p of fn.params) {
      if (p.type === "Identifier") params.push((p as acorn.Identifier).name);
    }
    if (fn.type === "FunctionExpression" && fn.id) {
      params.push(fn.id.name);
    }
    const body = fn.body as acorn.BlockStatement;
    const fnScope = createFunctionScope(body.body, params, parentScope);
    visitStatements(body.body, fnScope, guards);
  }

  function visitStatements(
    statements: readonly acorn.Statement[],
    scope: AstScope,
    initialGuards: ReadonlySet<string>,
  ): void {
    let activeGuards = new Set(initialGuards);
    for (const stmt of statements) {
      visitStatement(stmt, scope, activeGuards);
      if (stmt.type === "IfStatement") {
        const ifs = stmt as acorn.IfStatement;
        const extracted = extractGuards(ifs.test, scope);
        if (!ifs.alternate && statementAlwaysTerminates(ifs.consequent)) {
          activeGuards = unionGuards(activeGuards, extracted.falsy);
        } else if (ifs.alternate && statementAlwaysTerminates(ifs.alternate)) {
          activeGuards = unionGuards(activeGuards, extracted.truthy);
        }
      }
    }
  }

  function visitStatement(
    stmt: acorn.Node,
    scope: AstScope,
    guards: ReadonlySet<string>,
  ): void {
    switch (stmt.type) {
      case "BlockStatement":
        visitStatements((stmt as acorn.BlockStatement).body, scope, guards);
        return;
      case "ExpressionStatement":
        visitExpr(
          (stmt as acorn.ExpressionStatement).expression,
          scope,
          guards,
          false,
        );
        return;
      case "VariableDeclaration": {
        for (const decl of (stmt as acorn.VariableDeclaration).declarations) {
          if (decl.init) visitExpr(decl.init, scope, guards, false);
        }
        return;
      }
      case "FunctionDeclaration":
        visitFunction(stmt as acorn.FunctionDeclaration, scope, guards);
        return;
      case "ReturnStatement": {
        const ret = stmt as acorn.ReturnStatement;
        if (ret.argument) visitExpr(ret.argument, scope, guards, false);
        return;
      }
      case "ThrowStatement":
        visitExpr(
          (stmt as acorn.ThrowStatement).argument,
          scope,
          guards,
          false,
        );
        return;
      case "IfStatement": {
        const ifs = stmt as acorn.IfStatement;
        visitExpr(ifs.test, scope, guards, true);
        const extracted = extractGuards(ifs.test, scope);
        visitStatement(
          ifs.consequent,
          scope,
          unionGuards(guards, extracted.truthy),
        );
        if (ifs.alternate) {
          visitStatement(
            ifs.alternate,
            scope,
            unionGuards(guards, extracted.falsy),
          );
        }
        return;
      }
      case "WhileStatement": {
        const ws = stmt as acorn.WhileStatement;
        visitExpr(ws.test, scope, guards, true);
        const extracted = extractGuards(ws.test, scope);
        visitStatement(ws.body, scope, unionGuards(guards, extracted.truthy));
        return;
      }
      case "DoWhileStatement": {
        const dw = stmt as acorn.DoWhileStatement;
        visitStatement(dw.body, scope, guards);
        visitExpr(dw.test, scope, guards, true);
        return;
      }
      case "ForStatement": {
        const fsNode = stmt as acorn.ForStatement;
        if (fsNode.init) {
          if (fsNode.init.type === "VariableDeclaration") {
            visitStatement(fsNode.init, scope, guards);
          } else {
            visitExpr(fsNode.init, scope, guards, false);
          }
        }
        let bodyGuards = guards;
        if (fsNode.test) {
          visitExpr(fsNode.test, scope, guards, true);
          bodyGuards = unionGuards(
            guards,
            extractGuards(fsNode.test, scope).truthy,
          );
        }
        if (fsNode.update) visitExpr(fsNode.update, scope, bodyGuards, false);
        visitStatement(fsNode.body, scope, bodyGuards);
        return;
      }
      case "ForInStatement": {
        const fi = stmt as acorn.ForInStatement;
        if (fi.left.type === "MemberExpression") {
          const mem = fi.left as acorn.MemberExpression;
          visitExpr(mem.object, scope, guards, false);
          if (mem.computed) visitExpr(mem.property, scope, guards, false);
        }
        visitExpr(fi.right, scope, guards, false);
        visitStatement(fi.body, scope, guards);
        return;
      }
      case "SwitchStatement": {
        const sw = stmt as acorn.SwitchStatement;
        visitExpr(sw.discriminant, scope, guards, false);
        for (const c of sw.cases) {
          if (c.test) visitExpr(c.test, scope, guards, false);
          visitStatements(c.consequent, scope, guards);
        }
        return;
      }
      case "TryStatement": {
        const tsNode = stmt as acorn.TryStatement;
        visitStatement(tsNode.block, scope, guards);
        if (tsNode.handler) {
          const catchLocals = new Set<string>();
          if (tsNode.handler.param?.type === "Identifier") {
            catchLocals.add((tsNode.handler.param as acorn.Identifier).name);
          }
          const catchScope: AstScope = {
            locals: catchLocals,
            constGuards: new Map(),
            parent: scope,
          };
          visitStatement(tsNode.handler.body, catchScope, guards);
        }
        if (tsNode.finalizer) {
          visitStatement(tsNode.finalizer, scope, guards);
        }
        return;
      }
      case "WithStatement": {
        const ws = stmt as acorn.WithStatement;
        visitExpr(ws.object, scope, guards, false);
        visitStatement(ws.body, scope, guards);
        return;
      }
      case "LabeledStatement":
        visitStatement((stmt as acorn.LabeledStatement).body, scope, guards);
        return;
      case "BreakStatement":
      case "ContinueStatement":
      case "EmptyStatement":
      case "DebuggerStatement":
        return;
      default:
        return;
    }
  }

  const programStatements = ast.body as acorn.Statement[];
  const rootScope = createFunctionScope(programStatements, [], null);
  visitStatements(programStatements, rootScope, new Set());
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
  if (
    !isPlainObject(manifestRaw) ||
    manifestRaw.schema !== PACK_MANIFEST_SCHEMA
  ) {
    throw new Error(`Invalid pack manifest schema in ${manifestPath}`);
  }
  const manifest = manifestRaw as unknown as PackManifest;
  if (
    typeof manifest.packId !== "string" ||
    !SAFE_IDENT_RE.test(manifest.packId)
  )
    throw new Error("Invalid packId");
  if (!isValidSemver(manifest.packVersion))
    throw new Error("Invalid packVersion");
  if (manifest.name !== undefined) {
    validateLocalizedText(manifest.name, "manifest.name");
  }
  if (manifest.description !== undefined) {
    validateLocalizedText(manifest.description, "manifest.description", true);
  }
  if (manifest.locales !== undefined) {
    if (!Array.isArray(manifest.locales) || manifest.locales.length === 0) {
      throw new Error("Invalid locales in manifest");
    }
    const seenLocales: Record<string, boolean> = Object.create(null);
    for (const loc of manifest.locales) {
      if (typeof loc !== "string" || VALID_LOCALES.indexOf(loc) < 0) {
        throw new Error(`Invalid locale '${String(loc)}' in manifest.locales`);
      }
      if (seenLocales[loc]) {
        throw new Error(`Duplicate locale '${loc}' in manifest.locales`);
      }
      seenLocales[loc] = true;
    }
  }
  if (manifest.defaultLocale !== undefined) {
    if (
      typeof manifest.defaultLocale !== "string" ||
      VALID_LOCALES.indexOf(manifest.defaultLocale) < 0
    ) {
      throw new Error(
        `Invalid defaultLocale '${String(manifest.defaultLocale)}' in manifest`,
      );
    }
    if (
      Array.isArray(manifest.locales) &&
      manifest.locales.indexOf(manifest.defaultLocale) < 0
    ) {
      throw new Error(
        `defaultLocale '${manifest.defaultLocale}' must be included in manifest.locales`,
      );
    }
  }
  if (manifest.assetNamespace !== undefined) {
    if (
      typeof manifest.assetNamespace !== "string" ||
      !SAFE_IDENT_RE.test(manifest.assetNamespace)
    ) {
      throw new Error("Invalid assetNamespace in manifest");
    }
  }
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
  let hasKnownFormatIds = false;
  for (let i = 0; i < manifest.formats.length; i++) {
    const fmt = manifest.formats[i];
    if (!isPlainObject(fmt)) {
      throw new Error(`Invalid format entry at index ${i}`);
    }
    const fmtTyped = fmt as unknown as Partial<FormatPolicy>;
    const formatLabel =
      typeof fmtTyped.formatId === "string" ? fmtTyped.formatId : "";
    if (!nonempty(fmtTyped.formatId)) {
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

  // Verify strict ES5 syntax parseability and stdlib safety for Nakama Goja
  const ast = acorn.parse(finalRules, {
    ecmaVersion: 5,
    sourceType: "script",
    locations: true,
  });
  validateEs5RuntimeStdlib(ast);

  checkExports(finalRules, manifest.packId);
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
