import * as kernel from "@tcg/platform-kernel";
import * as rng from "./rng.js";
import * as continuous from "./continuous.js";
import * as scheduler from "./scheduler.js";
import * as continuation from "./continuation.js";
import * as resourceShieldKit from "./kits/resource-shield-kit.js";
import * as stackKit from "./kits/stack-kit.js";

export * from "./rng.js";
export * from "./continuous.js";
export * from "./scheduler.js";
export * from "./continuation.js";
export * from "./kits/resource-shield-kit.js";
export * from "./kits/stack-kit.js";

/**
 * Runtime SDK surface injected into dynamically loaded external packs inside
 * Nakama Goja (`new Function("exports", "module", "sdk", code)`).
 */
export function createRuntimeSdk() {
  return {
    kernel,
    rng,
    continuous,
    scheduler,
    continuation,
    fx: continuation.fx,
    resourceShieldKit,
    stackKit,
  };
}

export type RuntimeSdk = ReturnType<typeof createRuntimeSdk>;
