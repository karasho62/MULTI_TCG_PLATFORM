import * as kernel from "@tcg/platform-kernel";
import {
  PLATFORM_PROTOCOL_VERSION,
  type EngineCompatSpec,
} from "@tcg/platform-kernel";
import * as rng from "./rng.js";
import * as continuous from "./continuous.js";
import * as scheduler from "./scheduler.js";
import * as continuation from "./continuation.js";
import * as resourceShieldKit from "./kits/resource-shield-kit.js";
import * as stackKit from "./kits/stack-kit.js";

export const SDK_API_VERSION = "1.0.0";

export * from "./rng.js";
export * from "./continuous.js";
export * from "./scheduler.js";
export * from "./continuation.js";
export * from "./kits/resource-shield-kit.js";
export * from "./kits/stack-kit.js";

export type CompatCheckResult = {
  ok: boolean;
  protocolVersion: string;
  sdkApiVersion: string;
  errors: string[];
  warnings: string[];
};

const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

export function isValidSemver(version: string): boolean {
  return SEMVER_RE.test(version);
}

export function compareSemver(a: string, b: string): number {
  const pa = a
    .split("-")[0]!
    .split("+")[0]!
    .split(".")
    .map((part) => Number.parseInt(part, 10) || 0);
  const pb = b
    .split("-")[0]!
    .split("+")[0]!
    .split(".")
    .map((part) => Number.parseInt(part, 10) || 0);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i++) {
    const da = pa[i] ?? 0;
    const db = pb[i] ?? 0;
    if (da !== db) return da < db ? -1 : 1;
  }
  return 0;
}

export function checkEngineCompat(
  compat: EngineCompatSpec | undefined,
  currentProtocol = PLATFORM_PROTOCOL_VERSION,
  currentSdk = SDK_API_VERSION,
): CompatCheckResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!compat) {
    warnings.push(
      `Pack manifest omits engineCompat; assuming ${currentProtocol} / SDK ${currentSdk}.`,
    );
  } else {
    if (compat.protocolVersion && compat.protocolVersion !== currentProtocol) {
      errors.push(
        `Protocol mismatch: pack requires ${compat.protocolVersion}, host provides ${currentProtocol}.`,
      );
    }
    if (compat.minSdkVersion) {
      if (!isValidSemver(compat.minSdkVersion)) {
        errors.push(
          `Invalid minSdkVersion "${compat.minSdkVersion}": expected strict semver (e.g. "1.0.0").`,
        );
      } else if (compareSemver(currentSdk, compat.minSdkVersion) < 0) {
        errors.push(
          `SDK version too old: pack requires >= ${compat.minSdkVersion}, host provides ${currentSdk}.`,
        );
      }
    }
  }
  return {
    ok: errors.length === 0,
    protocolVersion: currentProtocol,
    sdkApiVersion: currentSdk,
    errors,
    warnings,
  };
}

/**
 * Runtime SDK surface injected into dynamically loaded external packs inside
 * Nakama Goja (`new Function("exports", "module", "sdk", code)`).
 */
export function createRuntimeSdk() {
  return {
    sdkApiVersion: SDK_API_VERSION,
    SDK_API_VERSION,
    protocolVersion: PLATFORM_PROTOCOL_VERSION,
    isValidSemver,
    compareSemver,
    checkEngineCompat,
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
