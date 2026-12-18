/**
 * Shared ES5 Goja runtime AST guard with zero external dependencies.
 * Consumed by TypeScript pack tooling (`pack-builder.ts`) and pure Node scripts
 * (`scripts/stage-packs.mjs`, `nakama-server/scripts/build.mjs`) without a TS loader.
 */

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

const ES6_FORBIDDEN_STATIC_MEMBERS = {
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

/** Default soft warning threshold for compiled Goja `rules.es5.js` bundles (512 KiB). */
export const DEFAULT_RULES_BUNDLE_WARN_BYTES = 512 * 1024;

/** Default soft warning threshold for compiled `client-pack.json` artifacts (8 MiB). */
export const DEFAULT_CLIENT_PACK_WARN_BYTES = 8 * 1024 * 1024;

const DEFAULT_SNIPPET_RADIUS = 36;
const MIN_SNIPPET_RADIUS = 8;
const MAX_SNIPPET_RADIUS = 120;

/**
 * Standard Acorn parser options for strict ES5 Goja runtime bundles.
 */
export const ES5_PARSE_OPTIONS = Object.freeze({
  ecmaVersion: 5,
  sourceType: "script",
  locations: true,
});

function getStaticAliases(node, scope) {
  const out = [];
  function pushUnique(name) {
    if (out.indexOf(name) < 0) out.push(name);
  }
  function walk(cur) {
    switch (cur.type) {
      case "Identifier": {
        const name = cur.name;
        if (!isShadowed(scope, name)) pushUnique(name);
        return;
      }
      case "SequenceExpression": {
        const exprs = cur.expressions;
        if (exprs.length > 0) walk(exprs[exprs.length - 1]);
        return;
      }
      case "ConditionalExpression": {
        walk(cur.consequent);
        walk(cur.alternate);
        return;
      }
      case "LogicalExpression": {
        walk(cur.left);
        walk(cur.right);
        return;
      }
      case "MemberExpression": {
        const prop = getMemberName(cur);
        if (!prop) return;
        const parents = getStaticAliases(cur.object, scope);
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

function emptyGuardPair() {
  return { truthy: new Set(), falsy: new Set() };
}

function getMemberName(node) {
  if (!node.computed && node.property.type === "Identifier") {
    return node.property.name;
  }
  if (
    node.computed &&
    node.property.type === "Literal" &&
    typeof node.property.value === "string"
  ) {
    return node.property.value;
  }
  return null;
}

function isShadowed(scope, name) {
  let cur = scope;
  while (cur) {
    if (cur.locals.has(name)) return true;
    cur = cur.parent;
  }
  return false;
}

function lookupConstGuard(scope, name) {
  let cur = scope;
  while (cur) {
    const found = cur.constGuards.get(name);
    if (found) return found;
    if (cur.locals.has(name)) return undefined;
    cur = cur.parent;
  }
  return undefined;
}

function collectScopeDeclarations(statements, locals, reassigned) {
  function scan(node, insideNestedFn) {
    if (!node || typeof node !== "object") return;
    switch (node.type) {
      case "FunctionDeclaration": {
        if (!insideNestedFn && node.id) locals.add(node.id.name);
        return;
      }
      case "FunctionExpression":
        return;
      case "VariableDeclaration": {
        for (const decl of node.declarations) {
          if (!insideNestedFn && decl.id.type === "Identifier") {
            locals.add(decl.id.name);
          }
          if (decl.init) scan(decl.init, insideNestedFn);
        }
        return;
      }
      case "AssignmentExpression": {
        if (node.left.type === "Identifier") {
          reassigned.add(node.left.name);
        } else {
          scan(node.left, insideNestedFn);
        }
        scan(node.right, insideNestedFn);
        return;
      }
      case "UpdateExpression": {
        if (node.argument.type === "Identifier") {
          reassigned.add(node.argument.name);
        } else {
          scan(node.argument, insideNestedFn);
        }
        return;
      }
      default:
        break;
    }
    for (const key in node) {
      if (
        !Object.prototype.hasOwnProperty.call(node, key) ||
        key === "type" ||
        key === "start" ||
        key === "end" ||
        key === "loc"
      )
        continue;
      const val = node[key];
      if (Array.isArray(val)) {
        for (const item of val) {
          if (item && typeof item === "object" && "type" in item) {
            scan(item, insideNestedFn);
          }
        }
      } else if (val && typeof val === "object" && "type" in val) {
        scan(val, insideNestedFn);
      }
    }
  }
  for (const stmt of statements) scan(stmt, false);
}

function getGuardKeysForTarget(target, scope, allowBareGlobal) {
  if (target.type === "Identifier") {
    const name = target.name;
    if (!allowBareGlobal || isShadowed(scope, name)) return [];
    return [`global:${name}`];
  }
  if (target.type === "MemberExpression") {
    const prop = getMemberName(target);
    if (!prop) return [];
    const keys = [];
    for (const objName of getStaticAliases(target.object, scope)) {
      if (
        ES6_FORBIDDEN_STATIC_MEMBERS[objName] ||
        GLOBAL_HOST_ALIASES.has(objName)
      ) {
        keys.push(`member:${objName}.${prop}`);
      }
    }
    if (target.object.type === "MemberExpression") {
      const inner = target.object;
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

function extractGuards(node, scope) {
  if (node.type === "Identifier") {
    const bound = lookupConstGuard(scope, node.name);
    return bound
      ? { truthy: new Set(bound.truthy), falsy: new Set(bound.falsy) }
      : emptyGuardPair();
  }
  if (node.type === "MemberExpression") {
    const keys = getGuardKeysForTarget(node, scope, false);
    return { truthy: new Set(keys), falsy: new Set() };
  }
  if (node.type === "UnaryExpression") {
    if (node.operator === "!") {
      const inner = extractGuards(node.argument, scope);
      return { truthy: inner.falsy, falsy: inner.truthy };
    }
    return emptyGuardPair();
  }
  if (node.type === "BinaryExpression") {
    if (
      node.operator !== "==" &&
      node.operator !== "===" &&
      node.operator !== "!=" &&
      node.operator !== "!=="
    ) {
      return emptyGuardPair();
    }
    let typeofArg = null;
    let literalVal = undefined;
    if (
      node.left.type === "UnaryExpression" &&
      node.left.operator === "typeof" &&
      node.right.type === "Literal"
    ) {
      typeofArg = node.left.argument;
      literalVal = node.right.value;
    } else if (
      node.right.type === "UnaryExpression" &&
      node.right.operator === "typeof" &&
      node.left.type === "Literal"
    ) {
      typeofArg = node.right.argument;
      literalVal = node.left.value;
    }
    if (!typeofArg || typeof literalVal !== "string") return emptyGuardPair();
    const isEq = node.operator === "==" || node.operator === "===";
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
    const left = extractGuards(node.left, scope);
    const right = extractGuards(node.right, scope);
    if (node.operator === "&&") {
      return {
        truthy: new Set([...left.truthy, ...right.truthy]),
        falsy: new Set(),
      };
    }
    if (node.operator === "||") {
      return {
        truthy: new Set(),
        falsy: new Set([...left.falsy, ...right.falsy]),
      };
    }
  }
  return emptyGuardPair();
}

function statementAlwaysTerminates(stmt) {
  if (!stmt) return false;
  if (stmt.type === "ReturnStatement" || stmt.type === "ThrowStatement") {
    return true;
  }
  if (stmt.type === "BlockStatement") {
    return stmt.body.some((s) => statementAlwaysTerminates(s));
  }
  if (stmt.type === "IfStatement") {
    return (
      Boolean(stmt.alternate) &&
      statementAlwaysTerminates(stmt.consequent) &&
      statementAlwaysTerminates(stmt.alternate)
    );
  }
  return false;
}

function sanitizeSnippetSlice(text) {
  return text.replace(/[\x00-\x1f\x7f]+/g, " ");
}

function isHighSurrogate(code) {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code) {
  return code >= 0xdc00 && code <= 0xdfff;
}

function snapLeftBound(source, idx, maxExclusive) {
  let out = idx;
  while (
    out > 0 &&
    out < maxExclusive &&
    isLowSurrogate(source.charCodeAt(out)) &&
    isHighSurrogate(source.charCodeAt(out - 1))
  ) {
    out++;
  }
  return out;
}

function snapRightBound(source, idx, minExclusive) {
  let out = idx;
  while (
    out > minExclusive &&
    out < source.length &&
    isHighSurrogate(source.charCodeAt(out - 1)) &&
    isLowSurrogate(source.charCodeAt(out))
  ) {
    out--;
  }
  return out;
}

/**
 * Extracts a single-line source diagnostic snippet highlighting `[node.start, node.end]`.
 *
 * @param {string | undefined} source
 * @param {{ start?: number; end?: number } | null | undefined} node
 * @param {number} [snippetRadius]
 * @returns {string | null}
 */
export function extractAstSnippet(source, node, snippetRadius) {
  if (
    typeof source !== "string" ||
    source.length === 0 ||
    !node ||
    typeof node.start !== "number" ||
    typeof node.end !== "number" ||
    !Number.isFinite(node.start) ||
    !Number.isFinite(node.end)
  ) {
    return null;
  }
  const start = snapLeftBound(
    source,
    Math.max(0, Math.min(source.length, Math.floor(node.start))),
    source.length,
  );
  const end = snapRightBound(
    source,
    Math.max(start, Math.min(source.length, Math.floor(node.end))),
    start,
  );
  if (end <= start) return null;

  const rawRadius =
    typeof snippetRadius === "number" && Number.isFinite(snippetRadius)
      ? Math.floor(snippetRadius)
      : DEFAULT_SNIPPET_RADIUS;
  const radius = Math.max(
    MIN_SNIPPET_RADIUS,
    Math.min(MAX_SNIPPET_RADIUS, rawRadius),
  );

  const sliceStart = snapLeftBound(source, Math.max(0, start - radius), start);
  const sliceEnd = snapRightBound(
    source,
    Math.min(source.length, end + radius),
    end,
  );
  const lead = sliceStart > 0 ? "..." : "";
  const trail = sliceEnd < source.length ? "..." : "";
  const before = sanitizeSnippetSlice(source.slice(sliceStart, start));
  const hitMax = radius * 2;
  let hit;
  if (end - start > hitMax) {
    const leftEnd = snapRightBound(
      source,
      Math.min(end, start + radius),
      start,
    );
    const rightStart = snapLeftBound(
      source,
      Math.max(start, end - Math.min(16, radius)),
      end,
    );
    hit = `${sanitizeSnippetSlice(source.slice(start, leftEnd))}...${sanitizeSnippetSlice(
      source.slice(rightStart, end),
    )}`;
  } else {
    hit = sanitizeSnippetSlice(source.slice(start, end));
  }
  const after = sanitizeSnippetSlice(source.slice(end, sliceEnd));
  return `${lead}${before}>>>${hit}<<<${after}${trail}`;
}

function buildAstDiagnostic(label, message, node, source, snippetRadius) {
  const line = node.loc?.start ? node.loc.start.line : undefined;
  const column = node.loc?.start ? node.loc.start.column + 1 : undefined;
  const loc = line !== undefined ? ` (line ${line}:${column})` : "";
  const snippet = extractAstSnippet(source, node, snippetRadius);
  const near = snippet ? `; near "${snippet}"` : "";
  const diagnostic = {
    ok: false,
    code: "ES5_STDLIB_FORBIDDEN",
    message: `${label} ${message}${loc}; incompatible with Nakama Goja ES5${near}`,
  };
  if (line !== undefined) diagnostic.line = line;
  if (column !== undefined) diagnostic.column = column;
  if (snippet !== null) diagnostic.snippet = snippet;
  return diagnostic;
}

class AstGuardLimitReached {}

const DEFAULT_MAX_AST_ISSUES = 20;

/**
 * Walks the compiled ES5 AST and collects up to `maxIssues` structured diagnostics
 * for unguarded ES6+ runtime globals, static methods, prototype/instance methods,
 * and non-ES5 RegExp flags.
 *
 * @param {import("acorn").Program} ast
 * @param {{ readonly label?: string; readonly source?: string; readonly snippetRadius?: number; readonly maxIssues?: number }} [options]
 * @returns {{ ok: false; code: "ES5_STDLIB_FORBIDDEN"; message: string; line?: number; column?: number; snippet?: string }[]}
 */
export function collectEs5RuntimeStdlibIssues(ast, options) {
  const label =
    options &&
    typeof options.label === "string" &&
    options.label.trim().length > 0
      ? options.label.trim()
      : "Pack rules.es5.js";
  const source =
    options && typeof options.source === "string" ? options.source : undefined;
  const snippetRadius = options?.snippetRadius;
  const rawMax = options?.maxIssues;
  const maxIssues =
    typeof rawMax === "number" && Number.isFinite(rawMax) && rawMax >= 1
      ? Math.floor(rawMax)
      : DEFAULT_MAX_AST_ISSUES;
  const issues = [];
  const reportViolation = (message, node) => {
    issues.push(
      buildAstDiagnostic(label, message, node, source, snippetRadius),
    );
    if (issues.length >= maxIssues) {
      throw new AstGuardLimitReached();
    }
  };

  function createFunctionScope(statements, extraParams, parent) {
    const locals = new Set(extraParams);
    const reassigned = new Set();
    collectScopeDeclarations(statements, locals, reassigned);
    const constGuards = new Map();
    const scope = { locals, constGuards, parent };

    for (const s of statements) {
      if (s.type !== "VariableDeclaration") continue;
      for (const decl of s.declarations) {
        if (
          decl.id.type === "Identifier" &&
          decl.init &&
          !reassigned.has(decl.id.name)
        ) {
          const g = extractGuards(decl.init, scope);
          if (g.truthy.size > 0 || g.falsy.size > 0) {
            constGuards.set(decl.id.name, g);
          }
        }
      }
    }
    return scope;
  }

  function unionGuards(base, extra) {
    if (extra.size === 0) return base;
    const next = new Set(base);
    for (const item of extra) next.add(item);
    return next;
  }

  function checkMemberNode(mem, scope, guards, isPredicate) {
    const prop = getMemberName(mem);
    const aliases = getStaticAliases(mem.object, scope);
    if (!prop) {
      if (isPredicate) return;
      for (const objName of aliases) {
        if (
          ES6_FORBIDDEN_STATIC_MEMBERS[objName] ||
          GLOBAL_HOST_ALIASES.has(objName)
        ) {
          reportViolation(
            `uses dynamic property lookup on '${objName}' which bypasses ES5 stdlib checks`,
            mem,
          );
        }
      }
      if (mem.object.type === "MemberExpression") {
        const inner = mem.object;
        if (getMemberName(inner) === "prototype") {
          for (const owner of getStaticAliases(inner.object, scope)) {
            if (BUILTIN_PROTOTYPE_OWNERS.has(owner)) {
              reportViolation(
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
        reportViolation(`uses unguarded ES6+ API '${objName}.${prop}'`, mem);
      }
      if (
        GLOBAL_HOST_ALIASES.has(objName) &&
        ES6_FORBIDDEN_GLOBALS.has(prop) &&
        !isPredicate &&
        !guards.has(`member:${objName}.${prop}`) &&
        !guards.has(`global:${prop}`)
      ) {
        reportViolation(`uses unguarded ES6+ API '${objName}.${prop}'`, mem);
      }
    }
    if (mem.object.type === "MemberExpression") {
      const inner = mem.object;
      if (getMemberName(inner) === "prototype") {
        for (const owner of getStaticAliases(inner.object, scope)) {
          if (
            BUILTIN_PROTOTYPE_OWNERS.has(owner) &&
            ES6_FORBIDDEN_PROTOTYPE_METHODS.has(prop) &&
            !isPredicate &&
            !guards.has(`proto:${owner}.${prop}`) &&
            !guards.has(`method:${prop}`)
          ) {
            reportViolation(
              `uses unguarded ES6+ API '${owner}.prototype.${prop}'`,
              mem,
            );
          }
        }
      }
    }
  }

  function visitExpr(node, scope, guards, isPredicate) {
    switch (node.type) {
      case "Identifier": {
        const name = node.name;
        if (
          !isShadowed(scope, name) &&
          ES6_FORBIDDEN_GLOBALS.has(name) &&
          !guards.has(`global:${name}`)
        ) {
          reportViolation(`uses unguarded ES6+ global '${name}'`, node);
        }
        return;
      }
      case "Literal":
      case "ThisExpression":
        return;
      case "ArrayExpression": {
        for (const el of node.elements) {
          if (el) visitExpr(el, scope, guards, false);
        }
        return;
      }
      case "ObjectExpression": {
        for (const prop of node.properties) {
          if (prop.type === "Property") {
            if (prop.computed) visitExpr(prop.key, scope, guards, false);
            visitExpr(prop.value, scope, guards, false);
          }
        }
        return;
      }
      case "FunctionExpression": {
        visitFunction(node, scope, guards);
        return;
      }
      case "SequenceExpression": {
        const exprs = node.expressions;
        for (let i = 0; i < exprs.length; i++) {
          visitExpr(
            exprs[i],
            scope,
            guards,
            isPredicate && i === exprs.length - 1,
          );
        }
        return;
      }
      case "UnaryExpression": {
        if (node.operator === "typeof") {
          if (node.argument.type === "Identifier") return;
          if (node.argument.type === "MemberExpression") {
            const mem = node.argument;
            visitExpr(mem.object, scope, guards, false);
            if (mem.computed) visitExpr(mem.property, scope, guards, false);
            return;
          }
          visitExpr(node.argument, scope, guards, false);
          return;
        }
        if (node.operator === "!") {
          visitExpr(node.argument, scope, guards, true);
          return;
        }
        visitExpr(node.argument, scope, guards, false);
        return;
      }
      case "BinaryExpression": {
        visitExpr(node.left, scope, guards, false);
        visitExpr(node.right, scope, guards, false);
        return;
      }
      case "LogicalExpression": {
        if (node.operator === "&&") {
          const leftPredicate =
            isPredicate || node.left.type === "MemberExpression";
          visitExpr(node.left, scope, guards, leftPredicate);
          const extracted = extractGuards(node.left, scope);
          visitExpr(
            node.right,
            scope,
            unionGuards(guards, extracted.truthy),
            isPredicate,
          );
          return;
        }
        if (node.operator === "||") {
          const leftPredicate =
            isPredicate || node.left.type === "MemberExpression";
          visitExpr(node.left, scope, guards, leftPredicate);
          const extracted = extractGuards(node.left, scope);
          visitExpr(
            node.right,
            scope,
            unionGuards(guards, extracted.falsy),
            isPredicate,
          );
          return;
        }
        visitExpr(node.left, scope, guards, false);
        visitExpr(node.right, scope, guards, false);
        return;
      }
      case "ConditionalExpression": {
        visitExpr(node.test, scope, guards, true);
        const extracted = extractGuards(node.test, scope);
        visitExpr(
          node.consequent,
          scope,
          unionGuards(guards, extracted.truthy),
          isPredicate,
        );
        visitExpr(
          node.alternate,
          scope,
          unionGuards(guards, extracted.falsy),
          isPredicate,
        );
        return;
      }
      case "AssignmentExpression": {
        if (node.left.type === "Identifier") {
          visitExpr(node.left, scope, guards, false);
        } else if (node.left.type === "MemberExpression") {
          const mem = node.left;
          visitExpr(mem.object, scope, guards, false);
          if (mem.computed) visitExpr(mem.property, scope, guards, false);
          checkMemberNode(mem, scope, guards, false);
        }
        visitExpr(node.right, scope, guards, false);
        return;
      }
      case "UpdateExpression": {
        if (node.argument.type === "MemberExpression") {
          const mem = node.argument;
          visitExpr(mem.object, scope, guards, false);
          if (mem.computed) visitExpr(mem.property, scope, guards, false);
          checkMemberNode(mem, scope, guards, false);
        } else {
          visitExpr(node.argument, scope, guards, false);
        }
        return;
      }
      case "MemberExpression": {
        visitExpr(node.object, scope, guards, false);
        if (node.computed) visitExpr(node.property, scope, guards, false);
        checkMemberNode(node, scope, guards, isPredicate);
        return;
      }
      case "CallExpression":
      case "NewExpression": {
        if (node.callee.type === "MemberExpression") {
          const mem = node.callee;
          visitExpr(mem.object, scope, guards, false);
          if (mem.computed) visitExpr(mem.property, scope, guards, false);
          checkMemberNode(mem, scope, guards, false);
          const prop = getMemberName(mem);
          if (
            prop &&
            ES6_FORBIDDEN_INSTANCE_METHODS.has(prop) &&
            !guards.has(`method:${prop}`)
          ) {
            reportViolation(`uses unguarded ES6+ method '.${prop}()'`, node);
          }
        } else {
          visitExpr(node.callee, scope, guards, false);
        }
        if (node.arguments.length >= 2) {
          const flagsArg = node.arguments[1];
          if (
            flagsArg.type === "Literal" &&
            typeof flagsArg.value === "string"
          ) {
            const aliases = getStaticAliases(node.callee, scope);
            if (aliases.indexOf("RegExp") >= 0) {
              const flags = flagsArg.value;
              if (/[^gim]/.test(flags)) {
                reportViolation(`uses non-ES5 RegExp flags '${flags}'`, node);
              }
            }
          }
        }
        for (const arg of node.arguments) {
          visitExpr(arg, scope, guards, false);
        }
        return;
      }
      default:
        return;
    }
  }

  function visitFunction(fn, parentScope, guards) {
    const params = [];
    for (const p of fn.params) {
      if (p.type === "Identifier") params.push(p.name);
    }
    if (fn.type === "FunctionExpression" && fn.id) {
      params.push(fn.id.name);
    }
    const body = fn.body;
    const fnScope = createFunctionScope(body.body, params, parentScope);
    visitStatements(body.body, fnScope, guards);
  }

  function visitStatements(statements, scope, initialGuards) {
    let activeGuards = initialGuards;
    for (const stmt of statements) {
      visitStatement(stmt, scope, activeGuards);
      if (stmt.type === "IfStatement") {
        const extracted = extractGuards(stmt.test, scope);
        if (!stmt.alternate && statementAlwaysTerminates(stmt.consequent)) {
          activeGuards = unionGuards(activeGuards, extracted.falsy);
        } else if (
          stmt.alternate &&
          statementAlwaysTerminates(stmt.alternate)
        ) {
          activeGuards = unionGuards(activeGuards, extracted.truthy);
        }
      }
    }
  }

  function visitStatement(stmt, scope, guards) {
    switch (stmt.type) {
      case "BlockStatement":
        visitStatements(stmt.body, scope, guards);
        return;
      case "ExpressionStatement":
        visitExpr(stmt.expression, scope, guards, false);
        return;
      case "VariableDeclaration": {
        for (const decl of stmt.declarations) {
          if (decl.init) visitExpr(decl.init, scope, guards, false);
        }
        return;
      }
      case "FunctionDeclaration":
        visitFunction(stmt, scope, guards);
        return;
      case "ReturnStatement": {
        if (stmt.argument) visitExpr(stmt.argument, scope, guards, false);
        return;
      }
      case "ThrowStatement":
        visitExpr(stmt.argument, scope, guards, false);
        return;
      case "IfStatement": {
        visitExpr(stmt.test, scope, guards, true);
        const extracted = extractGuards(stmt.test, scope);
        visitStatement(
          stmt.consequent,
          scope,
          unionGuards(guards, extracted.truthy),
        );
        if (stmt.alternate) {
          visitStatement(
            stmt.alternate,
            scope,
            unionGuards(guards, extracted.falsy),
          );
        }
        return;
      }
      case "WhileStatement": {
        visitExpr(stmt.test, scope, guards, true);
        const extracted = extractGuards(stmt.test, scope);
        visitStatement(stmt.body, scope, unionGuards(guards, extracted.truthy));
        return;
      }
      case "DoWhileStatement": {
        visitStatement(stmt.body, scope, guards);
        visitExpr(stmt.test, scope, guards, true);
        return;
      }
      case "ForStatement": {
        if (stmt.init) {
          if (stmt.init.type === "VariableDeclaration") {
            visitStatement(stmt.init, scope, guards);
          } else {
            visitExpr(stmt.init, scope, guards, false);
          }
        }
        let bodyGuards = guards;
        if (stmt.test) {
          visitExpr(stmt.test, scope, guards, true);
          bodyGuards = unionGuards(
            guards,
            extractGuards(stmt.test, scope).truthy,
          );
        }
        if (stmt.update) visitExpr(stmt.update, scope, bodyGuards, false);
        visitStatement(stmt.body, scope, bodyGuards);
        return;
      }
      case "ForInStatement": {
        if (stmt.left.type === "MemberExpression") {
          const mem = stmt.left;
          visitExpr(mem.object, scope, guards, false);
          if (mem.computed) visitExpr(mem.property, scope, guards, false);
        }
        visitExpr(stmt.right, scope, guards, false);
        visitStatement(stmt.body, scope, guards);
        return;
      }
      case "SwitchStatement": {
        visitExpr(stmt.discriminant, scope, guards, false);
        for (const c of stmt.cases) {
          if (c.test) visitExpr(c.test, scope, guards, false);
          visitStatements(c.consequent, scope, guards);
        }
        return;
      }
      case "TryStatement": {
        visitStatement(stmt.block, scope, guards);
        if (stmt.handler) {
          const catchLocals = new Set();
          if (stmt.handler.param?.type === "Identifier") {
            catchLocals.add(stmt.handler.param.name);
          }
          const catchScope = {
            locals: catchLocals,
            constGuards: new Map(),
            parent: scope,
          };
          visitStatement(stmt.handler.body, catchScope, guards);
        }
        if (stmt.finalizer) {
          visitStatement(stmt.finalizer, scope, guards);
        }
        return;
      }
      case "WithStatement": {
        visitExpr(stmt.object, scope, guards, false);
        visitStatement(stmt.body, scope, guards);
        return;
      }
      case "LabeledStatement":
        visitStatement(stmt.body, scope, guards);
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

  const programStatements = ast.body;
  const rootScope = createFunctionScope(programStatements, [], null);
  try {
    visitStatements(programStatements, rootScope, new Set());
  } catch (err) {
    if (!(err instanceof AstGuardLimitReached)) {
      throw err;
    }
  }
  return issues;
}

/**
 * Walks the compiled ES5 AST and returns a structured diagnostic result when
 * unguarded ES6+ runtime globals, static methods, prototype/instance methods,
 * or non-ES5 RegExp flags are found, without throwing on AST violations.
 *
 * @param {import("acorn").Program} ast
 * @param {{ readonly label?: string; readonly source?: string; readonly snippetRadius?: number }} [options]
 * @returns {{ ok: true } | { ok: false; code: "ES5_STDLIB_FORBIDDEN"; message: string; line?: number; column?: number; snippet?: string }}
 */
export function diagnoseEs5RuntimeStdlib(ast, options) {
  const issues = collectEs5RuntimeStdlibIssues(
    ast,
    options && typeof options === "object"
      ? {
          label: options.label,
          source: options.source,
          snippetRadius: options.snippetRadius,
          maxIssues: 1,
        }
      : { maxIssues: 1 },
  );
  return issues.length > 0 ? issues[0] : { ok: true };
}

/**
 * Parses ES5 script source and collects structured ES5 syntax or Goja runtime
 * stdlib diagnostics without throwing on invalid pack rules input.
 *
 * @param {string} code
 * @param {(code: string, options: typeof ES5_PARSE_OPTIONS) => import("acorn").Program} parseFn
 * @param {{ readonly label?: string; readonly source?: string; readonly snippetRadius?: number; readonly maxIssues?: number }} [options]
 * @returns {{ ok: true; issues: [] } | { ok: false; code: "ES5_SYNTAX_ERROR"; message: string; line?: number; column?: number; snippet?: string; issues: [] } | { ok: false; code: "ES5_STDLIB_FORBIDDEN"; message: string; line?: number; column?: number; snippet?: string; issues: { ok: false; code: "ES5_STDLIB_FORBIDDEN"; message: string; line?: number; column?: number; snippet?: string }[] }}
 */
export function diagnoseEs5Source(code, parseFn, options) {
  if (typeof parseFn !== "function") {
    throw new TypeError(
      "diagnoseEs5Source requires a parser function (for example acorn.parse)",
    );
  }
  const label =
    options &&
    typeof options.label === "string" &&
    options.label.trim().length > 0
      ? options.label.trim()
      : "Pack rules.es5.js";
  const snippetRadius = options?.snippetRadius;
  if (typeof code !== "string") {
    return {
      ok: false,
      code: "ES5_SYNTAX_ERROR",
      message: `${label} failed ES5 syntax parsing: expected string source`,
      issues: [],
    };
  }
  const sourceText =
    options && typeof options.source === "string" ? options.source : code;
  let ast;
  try {
    ast = parseFn(code, ES5_PARSE_OPTIONS);
  } catch (err) {
    const errObj = err && typeof err === "object" ? err : null;
    const loc =
      errObj && errObj.loc && typeof errObj.loc === "object"
        ? errObj.loc
        : null;
    const line = typeof loc?.line === "number" ? loc.line : undefined;
    const column = typeof loc?.column === "number" ? loc.column + 1 : undefined;
    const pos = typeof errObj?.pos === "number" ? errObj.pos : undefined;
    const locSuffix = line !== undefined ? ` (line ${line}:${column})` : "";
    const snippet =
      pos !== undefined
        ? extractAstSnippet(
            sourceText,
            { start: pos, end: Math.min(sourceText.length, pos + 1) },
            snippetRadius,
          )
        : null;
    const rawMsg =
      err instanceof Error ? err.message : String(err ?? "Syntax error");
    const out = {
      ok: false,
      code: "ES5_SYNTAX_ERROR",
      message: `${label} failed ES5 syntax parsing${locSuffix}: ${rawMsg}${snippet ? `; near "${snippet}"` : ""}`,
      issues: [],
    };
    if (line !== undefined) out.line = line;
    if (column !== undefined) out.column = column;
    if (snippet !== null) out.snippet = snippet;
    return out;
  }
  const issues = collectEs5RuntimeStdlibIssues(ast, {
    label,
    source: sourceText,
    snippetRadius,
    maxIssues: options?.maxIssues,
  });
  if (issues.length === 0) {
    return { ok: true, issues: [] };
  }
  const first = issues[0];
  const out = {
    ok: false,
    code: "ES5_STDLIB_FORBIDDEN",
    message: first.message,
    issues,
  };
  if (first.line !== undefined) out.line = first.line;
  if (first.column !== undefined) out.column = first.column;
  if (first.snippet !== undefined) out.snippet = first.snippet;
  return out;
}

/**
 * Walks the compiled ES5 AST and rejects unguarded ES6+ runtime globals,
 * static methods, prototype/instance methods, and non-ES5 RegExp flags
 * that fail under Nakama Goja ES5.
 *
 * @param {import("acorn").Program} ast
 * @param {{ readonly label?: string; readonly source?: string; readonly snippetRadius?: number }} [options]
 * @returns {void}
 * @throws {Error} When unguarded ES6+ runtime APIs or non-ES5 RegExp flags are found.
 */
export function validateEs5RuntimeStdlib(ast, options) {
  const result = diagnoseEs5RuntimeStdlib(ast, options);
  if (!result.ok) {
    throw new Error(result.message);
  }
}

/**
 * Parses ES5 script source using `ES5_PARSE_OPTIONS`, enforces Goja ES5 runtime
 * stdlib safety via `validateEs5RuntimeStdlib`, and returns the parsed AST.
 *
 * @param {string} code
 * @param {(code: string, options: typeof ES5_PARSE_OPTIONS) => import("acorn").Program} parseFn
 * @param {{ readonly label?: string; readonly source?: string; readonly snippetRadius?: number }} [options]
 * @returns {import("acorn").Program}
 * @throws {TypeError} When `parseFn` is not a function.
 * @throws {Error} When `code` fails ES5 parsing or Goja ES5 stdlib checks.
 */
export function parseAndValidateEs5(code, parseFn, options) {
  if (typeof parseFn !== "function") {
    throw new TypeError(
      "parseAndValidateEs5 requires a parser function (for example acorn.parse)",
    );
  }
  const ast = parseFn(code, ES5_PARSE_OPTIONS);
  const resolvedOptions =
    options && typeof options === "object"
      ? {
          label: options.label,
          source: typeof options.source === "string" ? options.source : code,
          snippetRadius: options.snippetRadius,
        }
      : { source: code };
  validateEs5RuntimeStdlib(ast, resolvedOptions);
  return ast;
}
