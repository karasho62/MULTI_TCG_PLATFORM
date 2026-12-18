import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PACK_MANIFEST_SCHEMA, type PackManifest } from "@tcg/platform-kernel";
import crypto from "node:crypto";
import type {
  TrustedPackEntry,
  PackTrustInfo,
  StudioConfigDiagnostic,
} from "./studio-types.js";
import {
  StudioError,
  atomicWriteFileSync,
  hasProtoKey,
  isPlainObject,
  KeyedAsyncMutex,
  parseCommandString,
  validateHttpUrl,
  resolveInsideDir,
} from "./command-utils.js";
import type {
  DiscoveredPack,
  LlmProviderConfig,
  LlmProviderKind,
  PackSourceKind,
  PackStudioPluginConfig,
  PublicStudioSettings,
  StudioLocalSettings,
} from "./studio-types.js";

const SERVER_DIR = path.dirname(fileURLToPath(import.meta.url));
const PORTAL_ROOT = path.resolve(SERVER_DIR, "..");
const DEFAULT_PLATFORM_ROOT = path.resolve(PORTAL_ROOT, "../..");
const DEFAULT_EXTERNAL_PACKS_ROOT = path.resolve(
  DEFAULT_PLATFORM_ROOT,
  "../external-packs",
);
const DEFAULT_SETTINGS_FILE = path.join(PORTAL_ROOT, ".studio.local.json");

type PersistedStudioSettings = {
  trustedPacks?: Record<string, TrustedPackEntry>;
  mountedPackPaths?: string[];
  godotAssetDir?: string;
  nakama?: Partial<StudioLocalSettings["nakama"]>;
  llm?: Partial<LlmProviderConfig>;
};

function readEnvPath(name: string): string | undefined {
  const raw = process.env[name];
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (trimmed.includes("\0")) {
    throw new StudioError(
      500,
      "INVALID_STUDIO_CONFIG",
      `${name} contains invalid NUL byte`,
    );
  }
  return path.resolve(trimmed);
}

function resolveExternalPacksRootFromEnv(): string | null {
  const raw = process.env.STUDIO_EXTERNAL_PACKS_ROOT;
  if (raw === undefined) return DEFAULT_EXTERNAL_PACKS_ROOT;
  const trimmed = raw.trim();
  if (!trimmed) return DEFAULT_EXTERNAL_PACKS_ROOT;
  if (trimmed.includes("\0")) {
    throw new StudioError(
      500,
      "INVALID_STUDIO_CONFIG",
      "STUDIO_EXTERNAL_PACKS_ROOT contains invalid NUL byte",
    );
  }
  const lower = trimmed.toLowerCase();
  if (lower === "none" || lower === "null") return null;
  return path.resolve(trimmed);
}

export function getDefaultGodotAssetDir(): string {
  const envDir = readEnvPath("STUDIO_GODOT_ASSET_DIR");
  if (envDir) return envDir;
  const home = os.homedir();
  if (process.platform === "darwin") {
    return path.join(
      home,
      "Library",
      "Application Support",
      "Godot",
      "app_userdata",
      "Multi-TCG Tabletop",
      "asset-packs",
    );
  }
  if (process.platform === "win32") {
    const appData =
      process.env.APPDATA || path.join(home, "AppData", "Roaming");
    return path.join(
      appData,
      "Godot",
      "app_userdata",
      "Multi-TCG Tabletop",
      "asset-packs",
    );
  }
  return path.join(
    home,
    ".local",
    "share",
    "godot",
    "app_userdata",
    "Multi-TCG Tabletop",
    "asset-packs",
  );
}

function defaultEnvForProvider(provider: LlmProviderKind): string {
  if (provider === "gemini") return "GEMINI_API_KEY";
  if (provider === "anthropic") return "ANTHROPIC_API_KEY";
  return "OPENAI_API_KEY";
}

function defaultBaseUrlForProvider(provider: LlmProviderKind): string {
  if (provider === "gemini") {
    return "https://generativelanguage.googleapis.com/v1beta";
  }
  if (provider === "anthropic") {
    return "https://api.anthropic.com/v1";
  }
  return "https://api.openai.com/v1";
}

function parseProviderKind(raw: string | undefined): LlmProviderKind | null {
  if (raw === "openai-compatible" || raw === "gemini" || raw === "anthropic") {
    return raw;
  }
  return null;
}

export function createDefaultSettings(): StudioLocalSettings {
  const envProvider =
    parseProviderKind(process.env.STUDIO_LLM_PROVIDER?.trim()) ??
    "openai-compatible";
  const envBaseUrl =
    process.env.STUDIO_LLM_BASE_URL?.trim() ||
    defaultBaseUrlForProvider(envProvider);
  const envModel = process.env.STUDIO_LLM_MODEL?.trim() || "gpt-4o-mini";
  const envApiKeyEnv = defaultEnvForProvider(envProvider);

  return {
    mountedPackPaths: [],
    godotAssetDir: getDefaultGodotAssetDir(),
    nakama: {
      httpUrl: (process.env.NAKAMA_HTTP_URL || "http://127.0.0.1:7350").replace(
        /\/+$/,
        "",
      ),
      consoleUrl: (
        process.env.NAKAMA_CONSOLE_URL || "http://127.0.0.1:7351"
      ).replace(/\/+$/, ""),
      serverKey: process.env.NAKAMA_SERVER_KEY || "defaultkey",
    },
    llm: {
      provider: envProvider,
      baseUrl: envBaseUrl.replace(/\/+$/, ""),
      model: envModel,
      apiKeyEnv: envApiKeyEnv,
    },
  };
}

export type WorkspaceRegistryOptions = {
  platformRoot?: string;
  externalPacksRoot?: string | null;
  settingsFile?: string;
};

export const VALID_PACK_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const allowedKeys = new Set([
  "OPENAI_API_KEY",
  "ANTHROPIC_API_KEY",
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "DEEPSEEK_API_KEY",
  "OPENROUTER_API_KEY",
  "STUDIO_LLM_API_KEY",
]);
export function isAllowedApiKeyEnv(name: string) {
  return allowedKeys.has(name) || /^TCG_LLM_[A-Z0-9_]+$/.test(name);
}

function safeUrl(value: string, fallback: string) {
  try {
    return validateHttpUrl(value, "URL");
  } catch {
    return fallback;
  }
}

const MAX_STUDIO_CONFIG_BYTES = 256 * 1024;
const MAX_CONFIG_COMMAND_CHARS = 2_048;
const MAX_SUPPORTED_SETS = 128;
const MAX_SUPPORTED_SET_ID_CHARS = 64;

function configBytes(dir: string) {
  const file = resolveInsideDir(dir, "studio.config.json");
  const lst = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!lst) return null;
  if (lst.isSymbolicLink() || !lst.isFile()) {
    throw new StudioError(
      422,
      "INVALID_STUDIO_CONFIG",
      "studio.config.json must be a regular non-symlink file",
    );
  }
  const st = fs.statSync(file);
  if (st.size > MAX_STUDIO_CONFIG_BYTES) {
    throw new StudioError(
      422,
      "INVALID_STUDIO_CONFIG",
      `studio.config.json exceeds ${MAX_STUDIO_CONFIG_BYTES} byte limit`,
    );
  }
  return fs.readFileSync(file);
}

function digest(bytes: Buffer | null) {
  return bytes
    ? crypto.createHash("sha256").update(bytes).digest("hex")
    : "<no-studio-config>";
}

function validateConfig(
  bytes: Buffer | null,
  id: string,
  dir: string,
): StudioConfigDiagnostic {
  if (!bytes) return { config: null };
  const raw = JSON.parse(bytes.toString("utf8")) as PackStudioPluginConfig;
  const command = (v: unknown) => {
    if (
      typeof v !== "string" ||
      v.trim() === "" ||
      v.length > MAX_CONFIG_COMMAND_CHARS ||
      /\0/.test(v)
    ) {
      return false;
    }
    try {
      parseCommandString(v);
      return true;
    } catch {
      return false;
    }
  };
  const invalid = (field: string) => ({
    config: null,
    error: "Invalid studio.config.json " + field,
  });
  if (!isPlainObject(raw) || hasProtoKey(raw)) {
    return invalid("object");
  }
  if (raw.schema !== "tcg-pack-studio-1") return invalid("schema");
  if (raw.packId !== id) return invalid("packId");
  for (const key of ["inboxDir", "authoringDir"] as const) {
    if (key in raw) {
      const val = raw[key];
      if (typeof val !== "string" || !val.trim() || path.isAbsolute(val))
        return invalid(key);
      try {
        resolveInsideDir(dir, val);
      } catch {
        return invalid(key);
      }
    }
  }
  for (const key of ["assetNamespace", "godotAssetSubdir"] as const) {
    if (key in raw) {
      const val = raw[key];
      if (
        typeof val !== "string" ||
        !val.trim() ||
        path.isAbsolute(val) ||
        val.split(/[\\/]/).includes("..")
      )
        return invalid(key);
    }
  }
  if (raw.commands !== undefined) {
    if (!isPlainObject(raw.commands)) return invalid("commands");
    for (const [key, value] of Object.entries(raw.commands))
      if (!command(value)) return invalid("commands." + key);
  }
  if (raw.hooks !== undefined) {
    if (!isPlainObject(raw.hooks)) return invalid("hooks");
    for (const [key, hook] of Object.entries(raw.hooks)) {
      const prefix = "hooks." + key + ".";
      if (!isPlainObject(hook) || !command(hook.command))
        return invalid(prefix + "command");
      const options = hook as Record<string, unknown>;
      const sets = options.supportedSets;
      if (
        sets !== undefined &&
        (!Array.isArray(sets) ||
          sets.length > MAX_SUPPORTED_SETS ||
          sets.some(
            (x) =>
              typeof x !== "string" ||
              x.trim() === "" ||
              x.length > MAX_SUPPORTED_SET_ID_CHARS ||
              /[\r\n\0]/.test(x),
          ))
      )
        return invalid(prefix + "supportedSets");
      for (const flag of ["supportsWithArt", "supportsCheckUpdates"])
        if (flag in options && typeof options[flag] !== "boolean")
          return invalid(prefix + flag);
    }
  }
  return { config: raw };
}

function readStudioConfig(dir: string, id: string) {
  try {
    const bytes = configBytes(dir);
    const result = validateConfig(bytes, id, dir);
    return {
      studioConfig: result.config,
      configDigest: digest(bytes),
      ...(result.error ? { studioConfigError: result.error } : {}),
    };
  } catch (err) {
    if (err instanceof StudioError) {
      return {
        studioConfig: null,
        studioConfigError: err.message,
      };
    }
    if (err instanceof SyntaxError) {
      return {
        studioConfig: null,
        studioConfigError: "Malformed JSON in studio.config.json",
      };
    }
    return {
      studioConfig: null,
      studioConfigError: "Unreadable or invalid studio.config.json",
    };
  }
}

function canonical(dir: string) {
  try {
    return fs.realpathSync(dir);
  } catch {
    return path.resolve(dir);
  }
}

function readManifestPackId(manifestPath: string): string | null {
  try {
    const raw = JSON.parse(
      fs.readFileSync(
        resolveInsideDir(path.dirname(manifestPath), "manifest.json"),
        "utf8",
      ),
    ) as Partial<PackManifest>;
    if (
      raw.schema !== PACK_MANIFEST_SCHEMA ||
      typeof raw.packId !== "string" ||
      !VALID_PACK_ID_RE.test(raw.packId)
    ) {
      return null;
    }
    return raw.packId.trim();
  } catch {
    return null;
  }
}

function expandHomeDir(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (trimmed === "~") return os.homedir();
  if (trimmed.startsWith("~/")) {
    return path.join(os.homedir(), trimmed.slice(2));
  }
  return trimmed;
}

export function resolveEffectiveLlmApiKey(
  llm: LlmProviderConfig,
): string | null {
  if (llm.apiKey && llm.apiKey.trim() !== "") {
    return llm.apiKey.trim();
  }
  const studioEnvKey = process.env.STUDIO_LLM_API_KEY?.trim();
  if (studioEnvKey) {
    return studioEnvKey;
  }
  const envName = llm.apiKeyEnv?.trim() || defaultEnvForProvider(llm.provider);
  if (!isAllowedApiKeyEnv(envName)) return null;
  const fromEnv = process.env[envName];
  if (fromEnv && fromEnv.trim() !== "") {
    return fromEnv.trim();
  }
  return null;
}

function normalizeMountPath(platformRoot: string, rawPath: string): string {
  return path.resolve(platformRoot, expandHomeDir(rawPath));
}

export class WorkspaceRegistry {
  readonly platformRoot: string;
  readonly externalPacksRoot: string | null;
  readonly settingsFile: string;
  private lastSettingsRecoveryWarning: string | null = null;
  private readonly settingsMutex = new KeyedAsyncMutex();
  private lastDuplicatePackWarnings: Array<{
    packId: string;
    activeDir: string;
    shadowedDir: string;
  }> = [];
  readonly portalRoot: string;

  constructor(options?: WorkspaceRegistryOptions) {
    this.portalRoot = PORTAL_ROOT;
    this.platformRoot = path.resolve(
      options?.platformRoot ??
        readEnvPath("STUDIO_PLATFORM_ROOT") ??
        DEFAULT_PLATFORM_ROOT,
    );
    this.externalPacksRoot =
      options?.externalPacksRoot === null
        ? null
        : options?.externalPacksRoot !== undefined
          ? path.resolve(options.externalPacksRoot)
          : resolveExternalPacksRootFromEnv();
    this.settingsFile = path.resolve(
      options?.settingsFile ??
        readEnvPath("STUDIO_SETTINGS_FILE") ??
        DEFAULT_SETTINGS_FILE,
    );
  }

  getSettingsRecoveryWarning(): string | null {
    return this.lastSettingsRecoveryWarning;
  }

  getDuplicatePackShadowingWarnings(): ReadonlyArray<{
    packId: string;
    activeDir: string;
    shadowedDir: string;
  }> {
    return this.lastDuplicatePackWarnings.slice();
  }

  private quarantineCorruptSettingsFile(rawBytes: Buffer): void {
    const dir = path.dirname(this.settingsFile);
    const base = path.basename(this.settingsFile);
    const backupName = `${base}.corrupt.${Date.now()}.bak`;
    const backupPath = path.join(dir, backupName);
    try {
      atomicWriteFileSync(backupPath, rawBytes, { mode: 0o600 });
      const prefix = `${base}.corrupt.`;
      const existing = fs
        .readdirSync(dir)
        .filter((name) => name.startsWith(prefix) && name.endsWith(".bak"))
        .sort();
      while (existing.length > 3) {
        const oldest = existing.shift()!;
        fs.rmSync(path.join(dir, oldest), { force: true });
      }
      this.lastSettingsRecoveryWarning = `Quarantined malformed settings file to ${backupName}`;
    } catch {
      this.lastSettingsRecoveryWarning = `Settings file ${base} is corrupt and could not be backed up`;
    }
  }

  private readPersistedSettings(): PersistedStudioSettings {
    if (!fs.existsSync(this.settingsFile)) {
      return {};
    }
    let rawText = "";
    try {
      const rawBuf = fs.readFileSync(this.settingsFile);
      rawText = rawBuf.toString("utf8");
      if (rawText.trim() === "") {
        return {};
      }
      const parsed = JSON.parse(rawText) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as PersistedStudioSettings;
      }
      this.quarantineCorruptSettingsFile(rawBuf);
      return {};
    } catch {
      try {
        this.quarantineCorruptSettingsFile(fs.readFileSync(this.settingsFile));
      } catch {
        this.lastSettingsRecoveryWarning = `Settings file ${path.basename(this.settingsFile)} is unreadable`;
      }
      return {};
    }
  }

  private withSettingsLock<T>(fn: () => Promise<T> | T): Promise<T> {
    return this.settingsMutex.withLock(canonical(this.settingsFile), fn);
  }

  private writePersistedSettings(data: PersistedStudioSettings): void {
    atomicWriteFileSync(
      this.settingsFile,
      JSON.stringify(data, null, 2) + "\n",
      { mode: 0o600 },
    );
  }

  getPackTrustInfo(pack: DiscoveredPack): PackTrustInfo {
    const entry =
      this.readPersistedSettings().trustedPacks?.[canonical(pack.packDir)];
    let configDigest: string;
    try {
      configDigest = digest(configBytes(pack.packDir));
    } catch {
      return {
        trusted: false,
        configDigest: "<unreadable>",
        reason: "Cannot read studio.config.json",
      };
    }
    if (pack.studioConfigError)
      return { trusted: false, configDigest, reason: pack.studioConfigError };
    if (!entry)
      return { trusted: false, configDigest, reason: "Pack approval required" };
    if (
      entry.configDigest !== configDigest ||
      pack.configDigest !== configDigest
    )
      return {
        trusted: false,
        configDigest,
        reason: "studio.config.json changed since approval",
      };
    return { trusted: true, configDigest, trustedAt: entry.trustedAt };
  }

  setPackTrust(pack: DiscoveredPack, trusted: boolean): Promise<PackTrustInfo> {
    return this.withSettingsLock(() => {
      const data = this.readPersistedSettings();
      const key = canonical(pack.packDir);
      const entries = (data.trustedPacks ??= {});
      if (trusted) {
        const { configDigest } = this.getPackTrustInfo(pack);
        if (pack.studioConfigError || configDigest !== pack.configDigest)
          throw new StudioError(
            422,
            "INVALID_STUDIO_CONFIG",
            pack.studioConfigError ?? "Configuration changed, reload the pack",
          );
        entries[key] = { configDigest, trustedAt: new Date().toISOString() };
      } else delete entries[key];
      this.writePersistedSettings(data);
      return this.getPackTrustInfo(pack);
    });
  }

  assertPackTrusted(pack: DiscoveredPack, label: string) {
    const info = this.getPackTrustInfo(pack);
    if (!info.trusted)
      throw new StudioError(
        403,
        "PACK_NOT_TRUSTED",
        label + " requires pack approval. " + info.reason,
      );
  }

  getSettings(): StudioLocalSettings {
    const defaults = createDefaultSettings();
    const raw = this.readPersistedSettings();
    defaults.llm.baseUrl = safeUrl(
      defaults.llm.baseUrl,
      defaultBaseUrlForProvider(defaults.llm.provider),
    );
    defaults.nakama.httpUrl = safeUrl(
      defaults.nakama.httpUrl,
      "http://127.0.0.1:7350",
    );
    defaults.nakama.consoleUrl = safeUrl(
      defaults.nakama.consoleUrl,
      "http://127.0.0.1:7351",
    );

    const mountedPackPaths = Array.isArray(raw.mountedPackPaths)
      ? raw.mountedPackPaths.filter(
          (p): p is string => typeof p === "string" && p.trim() !== "",
        )
      : defaults.mountedPackPaths;

    const llmProvider =
      parseProviderKind(raw.llm?.provider) ?? defaults.llm.provider;
    const llm: LlmProviderConfig = {
      provider: llmProvider,
      baseUrl:
        typeof raw.llm?.baseUrl === "string" && raw.llm.baseUrl.trim() !== ""
          ? safeUrl(raw.llm.baseUrl, defaults.llm.baseUrl)
          : defaults.llm.baseUrl,
      model:
        typeof raw.llm?.model === "string" && raw.llm.model.trim() !== ""
          ? raw.llm.model.trim()
          : defaults.llm.model,
    };
    if (
      typeof raw.llm?.apiKeyEnv === "string" &&
      raw.llm.apiKeyEnv.trim() !== ""
    ) {
      llm.apiKeyEnv = raw.llm.apiKeyEnv.trim();
    } else if (defaults.llm.apiKeyEnv !== undefined) {
      llm.apiKeyEnv = defaults.llm.apiKeyEnv;
    }
    if (typeof raw.llm?.apiKey === "string" && raw.llm.apiKey.trim() !== "") {
      llm.apiKey = raw.llm.apiKey.trim();
    }

    const nakamaFromEnv =
      process.env.STUDIO_NAKAMA_FROM_ENV === "1" ||
      process.env.STUDIO_NAKAMA_FROM_ENV === "true";
    const hasEnvHttp = Boolean(process.env.NAKAMA_HTTP_URL?.trim());
    const hasEnvConsole = Boolean(process.env.NAKAMA_CONSOLE_URL?.trim());
    const hasEnvKey = Boolean(process.env.NAKAMA_SERVER_KEY?.trim());

    return {
      mountedPackPaths,
      godotAssetDir:
        typeof raw.godotAssetDir === "string" && raw.godotAssetDir.trim() !== ""
          ? raw.godotAssetDir.trim()
          : defaults.godotAssetDir,
      nakama: {
        httpUrl:
          nakamaFromEnv && hasEnvHttp
            ? defaults.nakama.httpUrl
            : typeof raw.nakama?.httpUrl === "string" &&
                raw.nakama.httpUrl.trim() !== ""
              ? safeUrl(raw.nakama.httpUrl, defaults.nakama.httpUrl)
              : defaults.nakama.httpUrl,
        consoleUrl:
          nakamaFromEnv && hasEnvConsole
            ? defaults.nakama.consoleUrl
            : typeof raw.nakama?.consoleUrl === "string" &&
                raw.nakama.consoleUrl.trim() !== ""
              ? safeUrl(raw.nakama.consoleUrl, defaults.nakama.consoleUrl)
              : defaults.nakama.consoleUrl,
        serverKey:
          nakamaFromEnv && hasEnvKey
            ? defaults.nakama.serverKey
            : typeof raw.nakama?.serverKey === "string"
              ? raw.nakama.serverKey.trim()
              : defaults.nakama.serverKey,
      },
      llm,
    };
  }

  getPublicSettings(): PublicStudioSettings {
    const s = this.getSettings();
    const effective = resolveEffectiveLlmApiKey(s.llm);
    const nakamaFromEnv =
      process.env.STUDIO_NAKAMA_FROM_ENV === "1" ||
      process.env.STUDIO_NAKAMA_FROM_ENV === "true";
    const fromEnv = {
      httpUrl: nakamaFromEnv && Boolean(process.env.NAKAMA_HTTP_URL?.trim()),
      consoleUrl:
        nakamaFromEnv && Boolean(process.env.NAKAMA_CONSOLE_URL?.trim()),
      serverKey:
        nakamaFromEnv && Boolean(process.env.NAKAMA_SERVER_KEY?.trim()),
    };
    return {
      mountedPackPaths: s.mountedPackPaths,
      godotAssetDir: s.godotAssetDir,
      nakama: {
        httpUrl: s.nakama.httpUrl,
        consoleUrl: s.nakama.consoleUrl,
        hasServerKey: Boolean(s.nakama.serverKey.trim()),
        fromEnv,
      },
      llm: {
        provider: s.llm.provider,
        baseUrl: s.llm.baseUrl,
        model: s.llm.model,
        ...(s.llm.apiKeyEnv !== undefined
          ? { apiKeyEnv: s.llm.apiKeyEnv }
          : {}),
        hasLocalApiKey: Boolean(s.llm.apiKey && s.llm.apiKey.trim() !== ""),
        hasEffectiveApiKey: effective !== null,
      },
    };
  }

  saveSettings(settings: StudioLocalSettings): Promise<void> {
    return this.withSettingsLock(() => {
      const { trustedPacks } = this.readPersistedSettings();
      this.writePersistedSettings({
        ...settings,
        ...(trustedPacks ? { trustedPacks } : {}),
      });
    });
  }

  updateSettings(patch: {
    godotAssetDir?: string;
    nakama?: Partial<StudioLocalSettings["nakama"]> & {
      clearServerKey?: boolean;
    };
    llm?: Partial<LlmProviderConfig> & { clearLocalApiKey?: boolean };
  }): Promise<PublicStudioSettings> {
    return this.withSettingsLock(() => {
      if (!isPlainObject(patch)) {
        throw new StudioError(
          422,
          "VALIDATION_ERROR",
          "Settings payload must be a JSON object",
        );
      }
      const persisted = this.readPersistedSettings();

      if (patch.godotAssetDir !== undefined) {
        if (
          typeof patch.godotAssetDir !== "string" ||
          /[\r\n\0]/.test(patch.godotAssetDir)
        ) {
          throw new StudioError(
            422,
            "VALIDATION_ERROR",
            "godotAssetDir must be a valid string path",
          );
        }
        if (patch.godotAssetDir.trim() !== "") {
          persisted.godotAssetDir = patch.godotAssetDir.trim();
        }
      }

      if (patch.nakama !== undefined) {
        if (!isPlainObject(patch.nakama)) {
          throw new StudioError(
            422,
            "VALIDATION_ERROR",
            "nakama settings must be a JSON object",
          );
        }
        const nextNakama: Partial<StudioLocalSettings["nakama"]> = {
          ...(persisted.nakama ?? {}),
        };
        if (patch.nakama.httpUrl !== undefined) {
          nextNakama.httpUrl = validateHttpUrl(
            patch.nakama.httpUrl,
            "nakama.httpUrl",
          );
        }
        if (patch.nakama.consoleUrl !== undefined) {
          nextNakama.consoleUrl = validateHttpUrl(
            patch.nakama.consoleUrl,
            "nakama.consoleUrl",
          );
        }
        if (patch.nakama.serverKey !== undefined) {
          if (typeof patch.nakama.serverKey !== "string") {
            throw new StudioError(
              422,
              "VALIDATION_ERROR",
              "nakama.serverKey must be a string",
            );
          }
          if (patch.nakama.serverKey.trim() !== "") {
            nextNakama.serverKey = patch.nakama.serverKey.trim();
          }
        }
        if (patch.nakama.clearServerKey !== undefined) {
          if (typeof patch.nakama.clearServerKey !== "boolean") {
            throw new StudioError(
              422,
              "VALIDATION_ERROR",
              "nakama.clearServerKey must be a boolean",
            );
          }
          if (patch.nakama.clearServerKey === true) nextNakama.serverKey = "";
        }
        persisted.nakama = nextNakama;
      }

      if (patch.llm !== undefined) {
        if (!isPlainObject(patch.llm)) {
          throw new StudioError(
            422,
            "VALIDATION_ERROR",
            "llm settings must be a JSON object",
          );
        }
        const nextLlm: Partial<LlmProviderConfig> = {
          ...(persisted.llm ?? {}),
        };
        if (patch.llm.provider !== undefined) {
          const provider = parseProviderKind(patch.llm.provider);
          if (!provider) {
            throw new StudioError(
              422,
              "VALIDATION_ERROR",
              "llm.provider must be one of: openai-compatible, gemini, anthropic",
            );
          }
          nextLlm.provider = provider;
        }
        if (patch.llm.baseUrl !== undefined) {
          nextLlm.baseUrl = validateHttpUrl(patch.llm.baseUrl, "llm.baseUrl");
        }
        if (patch.llm.model !== undefined) {
          if (
            typeof patch.llm.model !== "string" ||
            patch.llm.model.trim() === ""
          ) {
            throw new StudioError(
              422,
              "VALIDATION_ERROR",
              "llm.model must be a non-empty string",
            );
          }
          nextLlm.model = patch.llm.model.trim();
        }
        if (patch.llm.apiKeyEnv !== undefined) {
          if (typeof patch.llm.apiKeyEnv !== "string")
            throw new StudioError(
              422,
              "INVALID_API_KEY_ENV",
              "Expected an environment variable name",
            );
          const trimmed = patch.llm.apiKeyEnv.trim();
          if (trimmed && !isAllowedApiKeyEnv(trimmed))
            throw new StudioError(
              422,
              "INVALID_API_KEY_ENV",
              "Unsupported API key environment variable",
            );
          if (trimmed) nextLlm.apiKeyEnv = trimmed;
          else delete nextLlm.apiKeyEnv;
        }
        if (patch.llm.clearLocalApiKey !== undefined) {
          if (typeof patch.llm.clearLocalApiKey !== "boolean") {
            throw new StudioError(
              422,
              "VALIDATION_ERROR",
              "llm.clearLocalApiKey must be a boolean",
            );
          }
        }
        if (
          patch.llm.apiKey !== undefined &&
          typeof patch.llm.apiKey !== "string"
        ) {
          throw new StudioError(
            422,
            "VALIDATION_ERROR",
            "llm.apiKey must be a string",
          );
        }
        if (patch.llm.clearLocalApiKey) {
          delete nextLlm.apiKey;
        } else if (
          typeof patch.llm.apiKey === "string" &&
          patch.llm.apiKey.trim() !== ""
        ) {
          nextLlm.apiKey = patch.llm.apiKey.trim();
        }
        persisted.llm = nextLlm;
      }

      this.writePersistedSettings(persisted);
      return this.getPublicSettings();
    });
  }

  mountPackPath(rawPath: string): Promise<DiscoveredPack> {
    return this.withSettingsLock(() => {
      if (typeof rawPath !== "string" || rawPath.includes("\0")) {
        throw new StudioError(
          400,
          "INVALID_PACK_PATH",
          "Pack directory path is invalid",
        );
      }
      const expanded = expandHomeDir(rawPath);
      if (!expanded) {
        throw new StudioError(
          400,
          "INVALID_PACK_PATH",
          "Pack directory path is required",
        );
      }
      const resolved = path.resolve(this.platformRoot, expanded);
      const manifestPath = path.join(resolved, "manifest.json");
      if (!fs.existsSync(manifestPath)) {
        throw new StudioError(
          400,
          "MANIFEST_NOT_FOUND",
          `No manifest.json found at ${resolved}`,
        );
      }
      const packId = readManifestPackId(manifestPath);
      if (!packId) {
        throw new StudioError(
          422,
          "INVALID_MANIFEST",
          `Invalid pack manifest at ${manifestPath}`,
        );
      }

      const persisted = this.readPersistedSettings();
      const list = Array.isArray(persisted.mountedPackPaths)
        ? persisted.mountedPackPaths.slice()
        : [];
      if (
        !list.some((p) => normalizeMountPath(this.platformRoot, p) === resolved)
      ) {
        list.push(resolved);
        persisted.mountedPackPaths = list;
        this.writePersistedSettings(persisted);
      }

      return {
        packId,
        packDir: resolved,
        source: "mounted",
        manifestPath,
        ...readStudioConfig(resolved, packId),
      };
    });
  }

  unmountPackPath(rawPath: string): Promise<boolean> {
    return this.withSettingsLock(() => {
      if (typeof rawPath !== "string" || rawPath.includes("\0")) return false;
      const expanded = expandHomeDir(rawPath);
      if (!expanded) return false;
      const resolved = path.resolve(this.platformRoot, expanded);
      const persisted = this.readPersistedSettings();
      const list = Array.isArray(persisted.mountedPackPaths)
        ? persisted.mountedPackPaths
        : [];
      const next = list.filter(
        (p) => normalizeMountPath(this.platformRoot, p) !== resolved,
      );
      if (next.length !== list.length) {
        persisted.mountedPackPaths = next;
        this.writePersistedSettings(persisted);
        return true;
      }
      return false;
    });
  }

  resolveMountTargetDir(rawPath: string): string | null {
    if (typeof rawPath !== "string" || rawPath.includes("\0")) return null;
    const expanded = expandHomeDir(rawPath);
    if (!expanded) return null;
    return path.resolve(this.platformRoot, expanded);
  }

  listDiscoveredPacks(): DiscoveredPack[] {
    const discovered: DiscoveredPack[] = [];
    const seenPackIds = new Map<string, string>();
    const seenDirs = new Set<string>();
    const duplicateWarnings: Array<{
      packId: string;
      activeDir: string;
      shadowedDir: string;
    }> = [];

    const tryRegister = (dirPath: string, source: PackSourceKind): void => {
      const resolved = normalizeMountPath(this.platformRoot, dirPath);
      if (seenDirs.has(resolved)) return;
      const manifestPath = path.join(resolved, "manifest.json");
      if (!fs.existsSync(manifestPath)) return;
      const packId = readManifestPackId(manifestPath);
      if (!packId) return;
      const activeDir = seenPackIds.get(packId);
      if (activeDir !== undefined) {
        duplicateWarnings.push({
          packId,
          activeDir,
          shadowedDir: resolved,
        });
        return;
      }
      seenDirs.add(resolved);
      seenPackIds.set(packId, resolved);
      discovered.push({
        packId,
        packDir: resolved,
        source,
        manifestPath,
        ...readStudioConfig(resolved, packId),
      });
    };

    const scanParent = (parentDir: string, source: PackSourceKind): void => {
      if (!fs.existsSync(parentDir)) return;
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(parentDir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
        if (entry.name.startsWith(".")) continue;
        const candidateDir = path.join(parentDir, entry.name);
        if (fs.existsSync(path.join(candidateDir, "manifest.json"))) {
          tryRegister(candidateDir, source);
        } else if (source === "external") {
          const distDir = path.join(candidateDir, "dist");
          if (fs.existsSync(path.join(distDir, "manifest.json"))) {
            tryRegister(distDir, source);
          }
        }
      }
    };

    // 1. Built-in packs under <platformRoot>/packs/*
    scanParent(path.join(this.platformRoot, "packs"), "builtin");

    // 2. Sibling external packs under ../external-packs/*
    if (this.externalPacksRoot !== null) {
      scanParent(this.externalPacksRoot, "external");
    }

    // 3. User-mounted external pack paths from .studio.local.json
    const settings = this.getSettings();
    for (const mountedPath of settings.mountedPackPaths) {
      tryRegister(mountedPath, "mounted");
    }

    this.lastDuplicatePackWarnings = duplicateWarnings;
    return discovered;
  }

  getDiscoveredPack(packId: string): DiscoveredPack {
    const found = this.listDiscoveredPacks().find((p) => p.packId === packId);
    if (!found) {
      throw new StudioError(
        404,
        "PACK_NOT_FOUND",
        `Pack '${packId}' was not found in workspace or mounted paths`,
      );
    }
    return found;
  }
}
