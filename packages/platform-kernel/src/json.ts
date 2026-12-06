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
  const stack: { value: unknown; depth: number }[] = [
    { value: parsed, depth: 0 },
  ];
  let count = 0;
  while (stack.length > 0) {
    const item = stack.pop()!;
    if (++count > MAX_INPUT_VALUES || item.depth > MAX_INPUT_DEPTH) {
      return { ok: false, code: "INPUT_LIMIT" };
    }
    if (item.value !== null && typeof item.value === "object") {
      const obj = item.value as Record<string, unknown>;
      const keys = Object.keys(obj);
      for (let i = 0; i < keys.length; i++) {
        stack.push({ value: obj[keys[i]!], depth: item.depth + 1 });
      }
    }
  }
  return { ok: true, value: parsed };
}
