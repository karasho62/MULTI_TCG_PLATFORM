import { sha256 } from "@tcg/platform-kernel";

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
  if (bound === 1) return { value: 0, nextCounter: counterStart };
  const ceiling = Math.floor(MAX_BOUND / bound) * bound;
  let counter = counterStart;
  for (;;) {
    if (counter >= MAX_SAFE_INT) throw new RangeError("RNG counter exhausted");
    const hex = sha256(
      JSON.stringify(["tcg-sdk-rng-v1", seed, domain, counter++]),
    );
    const val = parseInt(hex.slice(0, 8), 16);
    if (val < ceiling) return { value: val % bound, nextCounter: counter };
  }
}

export function nextRngUint(
  state: RngStreamState,
  bound: number,
): { value: number; state: RngStreamState } {
  if (!state || typeof state !== "object") {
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
  let cur = createRngState(state?.seed, state?.domain, state?.counter);
  const out = items.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const pick = nextRngUint(cur, i + 1);
    cur = pick.state;
    const j = pick.value;
    const tmp = out[i]!;
    out[i] = out[j]!;
    out[j] = tmp;
  }
  return { value: out, state: cur };
}

export function rollDiceWithRng(
  sides: number,
  count: number,
  state: RngStreamState,
): { value: number[]; state: RngStreamState } {
  checkInteger(sides, 1, MAX_BOUND, "sides");
  checkInteger(count, 0, 100000, "count");
  let cur = createRngState(state?.seed, state?.domain, state?.counter);
  const results: number[] = [];
  for (let i = 0; i < count; i++) {
    const pick = nextRngUint(cur, sides);
    cur = pick.state;
    results.push(pick.value + 1);
  }
  return { value: results, state: cur };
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
