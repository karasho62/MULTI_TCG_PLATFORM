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

const SEMVER_RE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

function parseSemver(version: string): RegExpExecArray | null {
  if (typeof version !== "string") return null;
  const match = SEMVER_RE.exec(version);
  if (!match) return null;
  const pre = match[4];
  // Pack versions also exclude a standalone hyphen prerelease.
  if (pre === "-") return null;
  if (pre) {
    const parts = pre.split(".");
    for (let i = 0; i < parts.length; i++) {
      if (/^0\d+$/.test(parts[i]!)) return null;
    }
  }
  return match;
}
export function isValidSemver(version: string): boolean {
  return parseSemver(version) !== null;
}

function compareIdentifier(a: string, b: string): number {
  if (a === b) return 0;
  const numericA = /^\d+$/.test(a),
    numericB = /^\d+$/.test(b);
  if (numericA !== numericB) return numericA ? -1 : 1;
  if (numericA) {
    // Equal-length large integers sort exactly as decimal strings.
    if (a.length !== b.length) return a.length < b.length ? -1 : 1;
    if (a.length < 16) return parseInt(a, 10) < parseInt(b, 10) ? -1 : 1;
  }
  return a < b ? -1 : 1;
}

export function compareSemver(a: string, b: string): number {
  const left = parseSemver(a),
    right = parseSemver(b);
  if (!left || !right) throw new RangeError("Malformed version");
  for (let i = 1; i <= 3; i++) {
    const diff = compareIdentifier(left[i]!, right[i]!);
    if (diff) return diff;
  }
  if (left[4] === right[4]) return 0;
  if (!left[4]) return 1;
  if (!right[4]) return -1;
  const x = left[4].split("."),
    y = right[4].split(".");
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const diff = compareIdentifier(x[i]!, y[i]!);
    if (diff) return diff;
  }
  return x.length < y.length ? -1 : 1;
}

export type CompatSpec = EngineCompatSpec & {
  maxSdkVersion?: string;
};

export function checkEngineCompat(
  compat: CompatSpec | undefined,
  currentProtocol = PLATFORM_PROTOCOL_VERSION,
  currentSdk = SDK_API_VERSION,
): CompatCheckResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!compat) {
    errors.push("Missing engineCompat");
  } else {
    if (
      typeof compat.protocolVersion !== "string" ||
      !compat.protocolVersion.trim()
    )
      errors.push("Missing engineCompat.protocolVersion");
    else if (compat.protocolVersion !== currentProtocol) {
      errors.push(
        `Protocol mismatch: pack requires ${compat.protocolVersion}, host provides ${currentProtocol}.`,
      );
    }
    const minValid =
      typeof compat.minSdkVersion === "string" &&
      compat.minSdkVersion.trim().length > 0 &&
      isValidSemver(compat.minSdkVersion);
    if (
      typeof compat.minSdkVersion !== "string" ||
      !compat.minSdkVersion.trim()
    )
      errors.push("Missing engineCompat.minSdkVersion");
    else {
      if (!minValid) {
        errors.push(
          `Invalid minSdkVersion "${compat.minSdkVersion}": expected strict semver (e.g. "1.0.0").`,
        );
      } else if (!isValidSemver(currentSdk)) {
        errors.push("Invalid host SDK version");
      } else if (compareSemver(currentSdk, compat.minSdkVersion) < 0) {
        errors.push(
          `SDK version too old: pack requires >= ${compat.minSdkVersion}, host provides ${currentSdk}.`,
        );
      }
    }
    if (compat.maxSdkVersion !== undefined) {
      if (
        typeof compat.maxSdkVersion !== "string" ||
        !compat.maxSdkVersion.trim()
      ) {
        errors.push("Invalid engineCompat.maxSdkVersion");
      } else if (!isValidSemver(compat.maxSdkVersion)) {
        errors.push(
          `Invalid maxSdkVersion "${compat.maxSdkVersion}": expected strict semver (e.g. "1.0.0").`,
        );
      } else if (
        minValid &&
        compareSemver(compat.maxSdkVersion, compat.minSdkVersion!) < 0
      ) {
        errors.push(
          `Invalid SDK bounds: maxSdkVersion "${compat.maxSdkVersion}" is lower than minSdkVersion "${compat.minSdkVersion}".`,
        );
      } else if (!isValidSemver(currentSdk)) {
        if (errors.indexOf("Invalid host SDK version") < 0) {
          errors.push("Invalid host SDK version");
        }
      } else if (compareSemver(currentSdk, compat.maxSdkVersion) > 0) {
        errors.push(
          `SDK version too new: pack supports <= ${compat.maxSdkVersion}, host provides ${currentSdk}.`,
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
