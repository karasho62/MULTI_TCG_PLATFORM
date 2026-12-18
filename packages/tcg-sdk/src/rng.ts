import { sha256FirstUint32 } from "@tcg/platform-kernel";

const MAX_BOUND = 0x100000000;
const MAX_SAFE_INT = 9007199254740991;
function checkInteger(value: number, min: number, max: number, name: string) {
  if (
    typeof value !== "number" ||
    !isFinite(value) ||
    Math.floor(value) !== value ||
    value < min ||
    value > max
  )
    throw new RangeError(
      `Invalid ${name}: expected integer in [${min}, ${max}]`,
    );
}
function checkString(value: string, name: string) {
  if (typeof value !== "string") {
    throw new TypeError(`Invalid ${name}: expected string`);
  }
}

export type RngStreamState = {
  seed: string;
  domain: string;
  counter: number;
};

/**
 * Creates a JSON-serializable deterministic RNG stream cursor for state save/restore.
 */
export function createRngState(
  seed: string,
  domain: string,
  counter = 0,
): RngStreamState {
  checkString(seed, "seed");
  checkString(domain, "domain");
  checkInteger(counter, 0, MAX_SAFE_INT, "counter");
  return { seed, domain, counter };
}

function isSimpleJsonAscii(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code > 0x7e || code === 0x22 || code === 0x5c) {
      return false;
    }
  }
  return true;
}

function makePreimagePrefix(seed: string, domain: string): string {
  if (isSimpleJsonAscii(seed) && isSimpleJsonAscii(domain)) {
    return '["tcg-sdk-rng-v1","' + seed + '","' + domain + '",';
  }
  return JSON.stringify(["tcg-sdk-rng-v1", seed, domain]).slice(0, -1) + ",";
}

function nextBoundedUintUnchecked(
  preimagePrefix: string,
  bound: number,
  counterStart: number,
): { value: number; nextCounter: number } {
  if (bound === 1) return { value: 0, nextCounter: counterStart };
  const ceiling = Math.floor(MAX_BOUND / bound) * bound;
  let counter = counterStart;
  for (;;) {
    if (counter >= MAX_SAFE_INT) throw new RangeError("RNG counter exhausted");
    const val = sha256FirstUint32(preimagePrefix + String(counter++) + "]");
    if (val < ceiling) return { value: val % bound, nextCounter: counter };
  }
}

/**
 * Deterministic SHA-256 counter stream with rejection sampling (zero modulo bias).
 */
export function nextBoundedUint(
  seed: string,
  domain: string,
  bound: number,
  counterStart = 0,
): { value: number; nextCounter: number } {
  checkString(seed, "seed");
  checkString(domain, "domain");
  checkInteger(bound, 1, MAX_BOUND, "bound");
  checkInteger(counterStart, 0, MAX_SAFE_INT - 1, "counterStart");
  return nextBoundedUintUnchecked(
    makePreimagePrefix(seed, domain),
    bound,
    counterStart,
  );
}

export function nextRngUint(
  state: RngStreamState,
  bound: number,
): { value: number; state: RngStreamState } {
  if (!state || typeof state !== "object" || Array.isArray(state)) {
    throw new TypeError("Invalid RNG state");
  }
  checkString(state.seed, "seed");
  checkString(state.domain, "domain");
  checkInteger(state.counter, 0, MAX_SAFE_INT, "counter");
  checkInteger(bound, 1, MAX_BOUND, "bound");
  if (state.counter >= MAX_SAFE_INT) {
    if (bound === 1) {
      return {
        value: 0,
        state: {
          seed: state.seed,
          domain: state.domain,
          counter: state.counter,
        },
      };
    }
    throw new RangeError("RNG counter exhausted");
  }
  const pick = nextBoundedUint(state.seed, state.domain, bound, state.counter);
  return {
    value: pick.value,
    state: {
      seed: state.seed,
      domain: state.domain,
      counter: pick.nextCounter,
    },
  };
}

export function shuffleWithRng<T>(
  items: readonly T[],
  state: RngStreamState,
): { value: T[]; state: RngStreamState } {
  if (!Array.isArray(items)) {
    throw new TypeError("Invalid items: expected array");
  }
  if (!state || typeof state !== "object" || Array.isArray(state)) {
    throw new TypeError("Invalid RNG state");
  }
  const cur = createRngState(state.seed, state.domain, state.counter);
  const out = items.slice();
  const preimagePrefix = makePreimagePrefix(cur.seed, cur.domain);
  let counter = cur.counter;
  for (let i = out.length - 1; i > 0; i--) {
    const pick = nextBoundedUintUnchecked(preimagePrefix, i + 1, counter);
    counter = pick.nextCounter;
    const j = pick.value;
    const tmp = out[i]!;
    out[i] = out[j]!;
    out[j] = tmp;
  }
  return {
    value: out,
    state: { seed: cur.seed, domain: cur.domain, counter },
  };
}

export function rollDiceWithRng(
  sides: number,
  count: number,
  state: RngStreamState,
): { value: number[]; state: RngStreamState } {
  checkInteger(sides, 1, MAX_BOUND, "sides");
  checkInteger(count, 0, 100000, "count");
  if (!state || typeof state !== "object" || Array.isArray(state)) {
    throw new TypeError("Invalid RNG state");
  }
  const cur = createRngState(state.seed, state.domain, state.counter);
  const preimagePrefix = makePreimagePrefix(cur.seed, cur.domain);
  let counter = cur.counter;
  const results: number[] = new Array(count);
  for (let i = 0; i < count; i++) {
    const pick = nextBoundedUintUnchecked(preimagePrefix, sides, counter);
    counter = pick.nextCounter;
    results[i] = pick.value + 1;
  }
  return {
    value: results,
    state: { seed: cur.seed, domain: cur.domain, counter },
  };
}

export function shuffleDeterministic<T>(
  items: readonly T[],
  seed: string,
  domain: string,
): T[] {
  return shuffleWithRng(items, createRngState(seed, domain, 0)).value;
}

export function rollDiceDeterministic(
  sides: number,
  count: number,
  seed: string,
  domain: string,
): number[] {
  checkString(seed, "seed");
  checkString(domain, "domain");
  checkInteger(sides, 1, MAX_BOUND, "sides");
  checkInteger(count, 0, 100000, "count");
  return rollDiceWithRng(
    sides,
    count,
    createRngState(seed, `${domain}:d${sides}`, 0),
  ).value;
}
