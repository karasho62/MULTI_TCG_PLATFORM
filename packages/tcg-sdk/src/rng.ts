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
/**
 * Deterministic SHA-256 counter stream with rejection sampling (zero modulo bias).
 */
export function nextBoundedUint(
  seed: string,
  domain: string,
  bound: number,
  counterStart = 0,
): { value: number; nextCounter: number } {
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

export function shuffleDeterministic<T>(
  items: readonly T[],
  seed: string,
  domain: string,
): T[] {
  const out = items.slice();
  let counter = 0;
  for (let i = out.length - 1; i > 0; i--) {
    const pick = nextBoundedUint(seed, domain, i + 1, counter);
    counter = pick.nextCounter;
    const j = pick.value;
    const tmp = out[i]!;
    out[i] = out[j]!;
    out[j] = tmp;
  }
  return out;
}

export function rollDiceDeterministic(
  sides: number,
  count: number,
  seed: string,
  domain: string,
): number[] {
  checkInteger(sides, 1, MAX_BOUND, "sides");
  checkInteger(count, 0, 100000, "count");
  const results: number[] = [];
  let counter = 0;
  for (let i = 0; i < count; i++) {
    const pick = nextBoundedUint(seed, `${domain}:d${sides}`, sides, counter);
    counter = pick.nextCounter;
    results.push(pick.value + 1);
  }
  return results;
}
