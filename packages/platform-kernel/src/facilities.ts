/**
 * Portable, zero-Node-dependency core facilities safe for both Node.js and Nakama Goja ES5.
 */

export function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c < 0x80) bytes++;
    else if (c < 0x800) bytes += 2;
    else if (
      c >= 0xd800 &&
      c <= 0xdbff &&
      i + 1 < text.length &&
      text.charCodeAt(i + 1) >= 0xdc00 &&
      text.charCodeAt(i + 1) <= 0xdfff
    ) {
      bytes += 4;
      i++;
    } else bytes += 3;
  }
  return bytes;
}

const SHA256_K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1,
  0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
  0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
  0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
  0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
  0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
  0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

const SHA256_IV = [
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c,
  0x1f83d9ab, 0x5be0cd19,
];

function makeZeroArray(length: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < length; i++) out.push(0);
  return out;
}

const STATE_SCRATCH = [0, 0, 0, 0, 0, 0, 0, 0];
const WORDS_SCRATCH = makeZeroArray(64);
const PENDING_SCRATCH = makeZeroArray(64);
let shaScratchInUse = false;

function processSha256Block(
  state: number[],
  words: number[],
  bytes: number[],
): void {
  for (let i = 0; i < 16; i++) {
    const s = i * 4;
    words[i] =
      (bytes[s]! << 24) |
      (bytes[s + 1]! << 16) |
      (bytes[s + 2]! << 8) |
      bytes[s + 3]!;
  }
  for (let i = 16; i < 64; i++) {
    const l = words[i - 15]!;
    const r = words[i - 2]!;
    const s0 = ((l >>> 7) | (l << 25)) ^ ((l >>> 18) | (l << 14)) ^ (l >>> 3);
    const s1 = ((r >>> 17) | (r << 15)) ^ ((r >>> 19) | (r << 13)) ^ (r >>> 10);
    words[i] = (words[i - 16]! + s0 + words[i - 7]! + s1) | 0;
  }
  let a = state[0]!,
    b = state[1]!,
    c = state[2]!,
    d = state[3]!,
    e = state[4]!,
    f = state[5]!,
    g = state[6]!,
    h = state[7]!;
  for (let i = 0; i < 64; i++) {
    const S1 =
      ((e >>> 6) | (e << 26)) ^
      ((e >>> 11) | (e << 21)) ^
      ((e >>> 25) | (e << 7));
    const ch = (e & f) ^ (~e & g);
    const t1 = (h + S1 + ch + SHA256_K[i]! + words[i]!) | 0;
    const S0 =
      ((a >>> 2) | (a << 30)) ^
      ((a >>> 13) | (a << 19)) ^
      ((a >>> 22) | (a << 10));
    const maj = (a & b) ^ (a & c) ^ (b & c);
    const t2 = (S0 + maj) | 0;
    h = g;
    g = f;
    f = e;
    e = (d + t1) | 0;
    d = c;
    c = b;
    b = a;
    a = (t1 + t2) | 0;
  }
  state[0] = (state[0]! + a) | 0;
  state[1] = (state[1]! + b) | 0;
  state[2] = (state[2]! + c) | 0;
  state[3] = (state[3]! + d) | 0;
  state[4] = (state[4]! + e) | 0;
  state[5] = (state[5]! + f) | 0;
  state[6] = (state[6]! + g) | 0;
  state[7] = (state[7]! + h) | 0;
}

function computeSha256Into(
  text: string,
  state: number[],
  words: number[],
  pending: number[],
): void {
  state[0] = 0x6a09e667;
  state[1] = 0xbb67ae85;
  state[2] = 0x3c6ef372;
  state[3] = 0xa54ff53a;
  state[4] = 0x510e527f;
  state[5] = 0x9b05688c;
  state[6] = 0x1f83d9ab;
  state[7] = 0x5be0cd19;

  let position = 0;
  let byteLength = 0;
  const len = text.length;

  for (let i = 0; i < len; i++) {
    let pt = text.charCodeAt(i);
    if (pt < 0x80) {
      pending[position++] = pt;
      byteLength++;
      if (position === 64) {
        processSha256Block(state, words, pending);
        position = 0;
      }
      continue;
    }
    if (pt >= 0xd800 && pt <= 0xdbff) {
      const low = text.charCodeAt(i + 1);
      if (low >= 0xdc00 && low <= 0xdfff) {
        pt = 0x10000 + ((pt - 0xd800) << 10) + low - 0xdc00;
        i++;
      } else pt = 0xfffd;
    } else if (pt >= 0xdc00 && pt <= 0xdfff) pt = 0xfffd;

    if (pt < 0x800) {
      pending[position++] = 0xc0 | (pt >>> 6);
      if (position === 64) {
        processSha256Block(state, words, pending);
        position = 0;
      }
      pending[position++] = 0x80 | (pt & 0x3f);
      if (position === 64) {
        processSha256Block(state, words, pending);
        position = 0;
      }
      byteLength += 2;
    } else if (pt < 0x10000) {
      pending[position++] = 0xe0 | (pt >>> 12);
      if (position === 64) {
        processSha256Block(state, words, pending);
        position = 0;
      }
      pending[position++] = 0x80 | ((pt >>> 6) & 0x3f);
      if (position === 64) {
        processSha256Block(state, words, pending);
        position = 0;
      }
      pending[position++] = 0x80 | (pt & 0x3f);
      if (position === 64) {
        processSha256Block(state, words, pending);
        position = 0;
      }
      byteLength += 3;
    } else {
      pending[position++] = 0xf0 | (pt >>> 18);
      if (position === 64) {
        processSha256Block(state, words, pending);
        position = 0;
      }
      pending[position++] = 0x80 | ((pt >>> 12) & 0x3f);
      if (position === 64) {
        processSha256Block(state, words, pending);
        position = 0;
      }
      pending[position++] = 0x80 | ((pt >>> 6) & 0x3f);
      if (position === 64) {
        processSha256Block(state, words, pending);
        position = 0;
      }
      pending[position++] = 0x80 | (pt & 0x3f);
      if (position === 64) {
        processSha256Block(state, words, pending);
        position = 0;
      }
      byteLength += 4;
    }
  }

  const bitLength = byteLength * 8;
  pending[position++] = 0x80;
  if (position === 64) {
    processSha256Block(state, words, pending);
    position = 0;
  }
  while (position !== 56) {
    pending[position++] = 0;
    if (position === 64) {
      processSha256Block(state, words, pending);
      position = 0;
    }
  }
  const hi = Math.floor(bitLength / 0x100000000);
  const lo = bitLength >>> 0;
  pending[56] = (hi >>> 24) & 255;
  pending[57] = (hi >>> 16) & 255;
  pending[58] = (hi >>> 8) & 255;
  pending[59] = hi & 255;
  pending[60] = (lo >>> 24) & 255;
  pending[61] = (lo >>> 16) & 255;
  pending[62] = (lo >>> 8) & 255;
  pending[63] = lo & 255;
  processSha256Block(state, words, pending);
}

function formatHexDigest(state: number[]): string {
  let out = "";
  for (let i = 0; i < 8; i++) {
    out += ("00000000" + (state[i]! >>> 0).toString(16)).slice(-8);
  }
  return out;
}

export function sha256(text: string): string {
  if (typeof text !== "string") {
    throw new TypeError("sha256 input must be a string");
  }
  if (shaScratchInUse) {
    const state = SHA256_IV.slice();
    const words = makeZeroArray(64);
    const pending = makeZeroArray(64);
    computeSha256Into(text, state, words, pending);
    return formatHexDigest(state);
  }
  shaScratchInUse = true;
  try {
    computeSha256Into(text, STATE_SCRATCH, WORDS_SCRATCH, PENDING_SCRATCH);
    return formatHexDigest(STATE_SCRATCH);
  } finally {
    shaScratchInUse = false;
  }
}

/** Returns the leading unsigned 32-bit big-endian word of `sha256(text)` without hex allocation. */
export function sha256FirstUint32(text: string): number {
  if (typeof text !== "string") {
    throw new TypeError("sha256 input must be a string");
  }
  if (shaScratchInUse) {
    const state = SHA256_IV.slice();
    const words = makeZeroArray(64);
    const pending = makeZeroArray(64);
    computeSha256Into(text, state, words, pending);
    return state[0]! >>> 0;
  }
  shaScratchInUse = true;
  try {
    computeSha256Into(text, STATE_SCRATCH, WORDS_SCRATCH, PENDING_SCRATCH);
    return STATE_SCRATCH[0]! >>> 0;
  } finally {
    shaScratchInUse = false;
  }
}

const hasOwnProp = Object.prototype.hasOwnProperty;

export function clone<T>(value: T): T {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) {
    const len = value.length;
    if (len === 0) return [] as unknown as T;
    const out: unknown[] = new Array(len);
    for (let i = 0; i < len; i++) out[i] = clone(value[i]);
    return out as unknown as T;
  }
  const src = value as Record<string, unknown>;
  const dst: Record<string, unknown> = {};
  for (const k in src) {
    if (!hasOwnProp.call(src, k)) continue;
    const v = src[k];
    if (v === undefined) continue;
    if (k === "__proto__")
      Object.defineProperty(dst, k, {
        value: clone(v),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    else dst[k] = clone(v);
  }
  return dst as T;
}

export function isDeepStrictEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a === "number" && typeof b === "number" && isNaN(a) && isNaN(b)) {
    return true;
  }
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  const arrA = Array.isArray(a);
  if (arrA !== Array.isArray(b)) return false;
  if (arrA) {
    const la = a as unknown[];
    const lb = b as unknown[];
    const len = la.length;
    if (len !== lb.length) return false;
    for (let i = 0; i < len; i++) {
      if (!isDeepStrictEqual(la[i], lb[i])) return false;
    }
    return true;
  }
  const oa = a as Record<string, unknown>;
  const ob = b as Record<string, unknown>;
  let countA = 0;
  for (const k in oa) {
    if (!hasOwnProp.call(oa, k)) continue;
    countA++;
    if (!hasOwnProp.call(ob, k)) return false;
    if (!isDeepStrictEqual(oa[k], ob[k])) return false;
  }
  let countB = 0;
  for (const k in ob) {
    if (hasOwnProp.call(ob, k)) countB++;
  }
  return countA === countB;
}

const CANONICAL_KEY_CACHE_LIMIT = 4096;
const canonicalKeyColonCache =
  typeof Map === "function" ? new Map<string, string>() : null;

function quoteCanonicalKeyColon(key: string): string {
  if (canonicalKeyColonCache === null) return JSON.stringify(key) + ":";
  let quoted = canonicalKeyColonCache.get(key);
  if (quoted === undefined) {
    quoted = JSON.stringify(key) + ":";
    if (canonicalKeyColonCache.size < CANONICAL_KEY_CACHE_LIMIT) {
      canonicalKeyColonCache.set(key, quoted);
    }
  }
  return quoted;
}

function sortKeysLex(keys: string[], len: number): void {
  if (len === 2) {
    if (keys[0]! > keys[1]!) {
      const tmp = keys[0]!;
      keys[0] = keys[1]!;
      keys[1] = tmp;
    }
    return;
  }
  if (len <= 16) {
    for (let i = 1; i < len; i++) {
      const cur = keys[i]!;
      let j = i - 1;
      while (j >= 0 && keys[j]! > cur) {
        keys[j + 1] = keys[j]!;
        j--;
      }
      keys[j + 1] = cur;
    }
    return;
  }
  keys.sort();
}

type CycleTracker = {
  arr: unknown[];
  set: Set<unknown> | null;
};

const sharedCycleTracker: CycleTracker = { arr: [], set: null };
let sharedCycleInUse = false;

function enterCanonicalCycle(tracker: CycleTracker, item: unknown): void {
  if (tracker.set !== null) {
    if (tracker.set.has(item)) {
      throw new TypeError("Circular reference in canonical JSON");
    }
    tracker.set.add(item);
    return;
  }
  const arr = tracker.arr;
  for (let i = 0; i < arr.length; i++) {
    if (arr[i] === item) {
      throw new TypeError("Circular reference in canonical JSON");
    }
  }
  arr.push(item);
  if (arr.length > 8 && typeof Set === "function") {
    tracker.set = new Set(arr);
  }
}

function leaveCanonicalCycle(tracker: CycleTracker, item: unknown): void {
  if (tracker.set !== null) {
    tracker.set.delete(item);
  } else {
    tracker.arr.pop();
  }
}

function encodeCanonicalValue(
  item: unknown,
  tracker: CycleTracker,
): string | undefined {
  if (item === null) return "null";
  const t = typeof item;
  if (t === "string") return JSON.stringify(item);
  if (t === "number") return isFinite(item as number) ? String(item) : "null";
  if (t === "boolean") return item ? "true" : "false";
  if (t !== "object") return undefined;

  enterCanonicalCycle(tracker, item);
  if (Array.isArray(item)) {
    const len = item.length;
    if (len === 0) {
      leaveCanonicalCycle(tracker, item);
      return "[]";
    }
    let out = "[";
    for (let i = 0; i < len; i++) {
      if (i > 0) out += ",";
      const encoded = encodeCanonicalValue(item[i], tracker);
      out += encoded === undefined ? "null" : encoded;
    }
    leaveCanonicalCycle(tracker, item);
    return out + "]";
  }

  const obj = item as Record<string, unknown>;
  const keys = Object.keys(obj);
  const len = keys.length;
  if (len === 0) {
    leaveCanonicalCycle(tracker, item);
    return "{}";
  }
  if (len > 1) sortKeysLex(keys, len);

  let out = "{";
  let first = true;
  for (let i = 0; i < len; i++) {
    const key = keys[i]!;
    const encoded = encodeCanonicalValue(obj[key], tracker);
    if (encoded !== undefined) {
      if (first) first = false;
      else out += ",";
      out += quoteCanonicalKeyColon(key) + encoded;
    }
  }
  leaveCanonicalCycle(tracker, item);
  return out + "}";
}

export function canonicalJson(value: unknown): string {
  const reuseShared = !sharedCycleInUse;
  const tracker: CycleTracker = reuseShared
    ? sharedCycleTracker
    : { arr: [], set: null };
  if (reuseShared) sharedCycleInUse = true;
  try {
    return encodeCanonicalValue(value, tracker) ?? "undefined";
  } finally {
    tracker.arr.length = 0;
    tracker.set = null;
    if (reuseShared) sharedCycleInUse = false;
  }
}

export function contentDigest(value: unknown): string {
  return sha256(canonicalJson(value));
}
