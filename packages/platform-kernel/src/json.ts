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
  return proto === Object.prototype || proto === null;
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
  return validateBoundedJsonValue(parsed);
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
    if (ancestors.indexOf(item) >= 0) return "INVALID_JSON";
    ancestors.push(item);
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
    ancestors.pop();
    return null;
  }
  const code = visit(value, 0);
  return code ? { ok: false, code } : { ok: true, value };
}
