import { utf8ByteLength } from "./facilities.js";

export const MAX_INPUT_BYTES = 128 * 1024;
export const MAX_INPUT_DEPTH = 32;
export const MAX_INPUT_VALUES = 16384;

export function isIdentifier(
  value: unknown,
  maxCodePoints = 160,
): value is string {
  if (typeof value !== "string" || value.length === 0) return false;
  let length = 0;
  for (let i = 0; i < value.length; i++) {
    if (++length > maxCodePoints) return false;
    const c = value.charCodeAt(i);
    if (
      c >= 0xd800 &&
      c <= 0xdbff &&
      i + 1 < value.length &&
      value.charCodeAt(i + 1) >= 0xdc00 &&
      value.charCodeAt(i + 1) <= 0xdfff
    ) {
      i++;
    }
  }
  return true;
}

export function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && isFinite(value);
}

export function isSafeNonNegativeInt(value: unknown): value is number {
  return (
    typeof value === "number" &&
    isFinite(value) &&
    value >= 0 &&
    value <= 9007199254740991 &&
    Math.floor(value) === value
  );
}

export function isPlainObject(
  value: unknown,
): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  if (proto === Object.prototype || proto === null) return true;
  // Support plain object literals created across Node VM / sandbox realms while still rejecting built-ins and custom classes.
  return (
    Object.getPrototypeOf(proto) === null &&
    Object.prototype.toString.call(value) === "[object Object]"
  );
}

export function validateParsedJsonBounds(
  value: unknown,
  maxDepth = MAX_INPUT_DEPTH,
  maxValues = MAX_INPUT_VALUES,
): "INPUT_LIMIT" | "INVALID_JSON" | null {
  let count = 0;
  function visit(
    item: unknown,
    depth: number,
  ): "INPUT_LIMIT" | "INVALID_JSON" | null {
    if (++count > maxValues || depth > maxDepth) return "INPUT_LIMIT";
    if (
      item === null ||
      typeof item === "string" ||
      typeof item === "boolean" ||
      (typeof item === "number" && isFinite(item))
    ) {
      return null;
    }
    if (Array.isArray(item)) {
      for (let i = 0; i < item.length; i++) {
        const err = visit(item[i], depth + 1);
        if (err) return err;
      }
      return null;
    }
    if (typeof item !== "object") return "INVALID_JSON";
    const rec = item as Record<string, unknown>;
    for (const key in rec) {
      if (!hasOwn(rec, key)) continue;
      const err = visit(rec[key], depth + 1);
      if (err) return err;
    }
    return null;
  }
  return visit(value, 0);
}

export function decodeBoundedJson(
  encoded: unknown,
  maxBytes = MAX_INPUT_BYTES,
):
  | { ok: true; value: unknown }
  | { ok: false; code: "INPUT_LIMIT" | "INVALID_JSON" } {
  if (typeof encoded !== "string") return { ok: false, code: "INVALID_JSON" };
  if (encoded.length > maxBytes || utf8ByteLength(encoded) > maxBytes) {
    return { ok: false, code: "INPUT_LIMIT" };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(encoded);
  } catch {
    return { ok: false, code: "INVALID_JSON" };
  }
  const code = validateParsedJsonBounds(parsed);
  return code ? { ok: false, code } : { ok: true, value: parsed };
}

export function hasOwn(obj: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

export function validateBoundedJsonValue(
  value: unknown,
  maxDepth = MAX_INPUT_DEPTH,
  maxValues = MAX_INPUT_VALUES,
):
  | { ok: true; value: unknown }
  | { ok: false; code: "INPUT_LIMIT" | "INVALID_JSON" } {
  const ancestors: object[] = [];
  let ancestorSet: Set<object> | null = null;
  const canUseSet = typeof Set === "function";
  let count = 0;
  function visit(
    item: unknown,
    depth: number,
  ): "INPUT_LIMIT" | "INVALID_JSON" | null {
    if (++count > maxValues || depth > maxDepth) return "INPUT_LIMIT";
    if (
      item === null ||
      typeof item === "string" ||
      typeof item === "boolean" ||
      (typeof item === "number" && isFinite(item))
    )
      return null;
    if (!Array.isArray(item) && !isPlainObject(item)) return "INVALID_JSON";
    if (ancestorSet !== null) {
      if (ancestorSet.has(item)) return "INVALID_JSON";
      ancestorSet.add(item);
    } else {
      if (ancestors.indexOf(item) >= 0) return "INVALID_JSON";
      ancestors.push(item);
      if (canUseSet && ancestors.length > 8) {
        ancestorSet = new Set(ancestors);
      }
    }
    const keys = Object.keys(item);
    // Hidden fields must not bypass the byte limit or supply unchecked envelope fields.
    if (
      Object.getOwnPropertyNames(item).length !==
      keys.length + (Array.isArray(item) ? 1 : 0)
    )
      return "INVALID_JSON";
    if (Array.isArray(item) && keys.length !== item.length)
      return "INVALID_JSON";
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i]!;
      if (Array.isArray(item) && key !== String(i)) return "INVALID_JSON";
      const descriptor = Object.getOwnPropertyDescriptor(item, key);
      if (!descriptor || !hasOwn(descriptor, "value")) return "INVALID_JSON";
      if (!Array.isArray(item) && descriptor.value === undefined) continue;
      const error = visit(descriptor.value, depth + 1);
      if (error) return error;
    }
    if (ancestorSet !== null) {
      ancestorSet.delete(item);
    } else {
      ancestors.pop();
    }
    return null;
  }
  const code = visit(value, 0);
  return code ? { ok: false, code } : { ok: true, value };
}
