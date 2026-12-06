import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PACK_MANIFEST_SCHEMA, type PackManifest } from "@tcg/platform-kernel";
import { StudioError } from "./command-utils.js";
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

export function getDefaultGodotAssetDir(): string {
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

export function createDefaultSettings(): StudioLocalSettings {
  return {
    mountedPackPaths: [],
    godotAssetDir: getDefaultGodotAssetDir(),
    nakama: {
      httpUrl: process.env.NAKAMA_HTTP_URL || "http://127.0.0.1:7350",
      consoleUrl: process.env.NAKAMA_CONSOLE_URL || "http://127.0.0.1:7351",
      serverKey: process.env.NAKAMA_SERVER_KEY || "defaultkey",
    },
    llm: {
      provider: "openai-compatible",
      baseUrl: "https://api.openai.com/v1",
      model: "gpt-4o-mini",
      apiKeyEnv: "OPENAI_API_KEY",
    },
  };
}

export type WorkspaceRegistryOptions = {
  platformRoot?: string;
  externalPacksRoot?: string | null;
  settingsFile?: string;
};

function readStudioConfig(packDir: string): PackStudioPluginConfig | null {
  const configPath = path.join(packDir, "studio.config.json");
  if (!fs.existsSync(configPath)) return null;
  try {
    const raw = JSON.parse(
      fs.readFileSync(configPath, "utf8"),
    ) as Partial<PackStudioPluginConfig>;
    if (raw.schema !== "tcg-pack-studio-1" || typeof raw.packId !== "string") {
      return null;
    }
    return raw as PackStudioPluginConfig;
  } catch {
    return null;
  }
}

function readManifestPackId(manifestPath: string): string | null {
  try {
    const raw = JSON.parse(
      fs.readFileSync(manifestPath, "utf8"),
    ) as Partial<PackManifest>;
    if (
      raw.schema !== PACK_MANIFEST_SCHEMA ||
      typeof raw.packId !== "string" ||
      raw.packId.trim() === ""
    ) {
      return null;
    }
    return raw.packId.trim();
  } catch {
    return null;
  }
}

function defaultEnvForProvider(provider: LlmProviderKind): string {
  if (provider === "gemini") return "GEMINI_API_KEY";
  if (provider === "anthropic") return "ANTHROPIC_API_KEY";
  return "OPENAI_API_KEY";
}

export function resolveEffectiveLlmApiKey(
  llm: LlmProviderConfig,
): string | null {
  if (llm.apiKey && llm.apiKey.trim() !== "") {
    return llm.apiKey.trim();
  }
  const envName = llm.apiKeyEnv?.trim() || defaultEnvForProvider(llm.provider);
  const fromEnv = process.env[envName];
  if (fromEnv && fromEnv.trim() !== "") {
    return fromEnv.trim();
  }
  return null;
}

export class WorkspaceRegistry {
  readonly platformRoot: string;
  readonly externalPacksRoot: string | null;
  readonly settingsFile: string;
  readonly portalRoot: string;

  constructor(options?: WorkspaceRegistryOptions) {
    this.portalRoot = PORTAL_ROOT;
    this.platformRoot = path.resolve(
      options?.platformRoot ?? DEFAULT_PLATFORM_ROOT,
    );
    this.externalPacksRoot =
      options?.externalPacksRoot === null
        ? null
        : path.resolve(
            options?.externalPacksRoot ?? DEFAULT_EXTERNAL_PACKS_ROOT,
          );
    this.settingsFile = path.resolve(
      options?.settingsFile ?? DEFAULT_SETTINGS_FILE,
    );
  }

  getSettings(): StudioLocalSettings {
    const defaults = createDefaultSettings();
    if (!fs.existsSync(this.settingsFile)) {
      return defaults;
    }
    try {
      const raw = JSON.parse(
        fs.readFileSync(this.settingsFile, "utf8"),
      ) as Partial<StudioLocalSettings>;
      const mountedPackPaths = Array.isArray(raw.mountedPackPaths)
        ? raw.mountedPackPaths.filter(
            (p): p is string => typeof p === "string" && p.trim() !== "",
          )
        : defaults.mountedPackPaths;

      const llm: LlmProviderConfig = {
        provider:
          raw.llm?.provider === "gemini" ||
          raw.llm?.provider === "anthropic" ||
          raw.llm?.provider === "openai-compatible"
            ? raw.llm.provider
            : defaults.llm.provider,
        baseUrl:
          typeof raw.llm?.baseUrl === "string" && raw.llm.baseUrl.trim() !== ""
            ? raw.llm.baseUrl.trim()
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

      return {
        mountedPackPaths,
        godotAssetDir:
          typeof raw.godotAssetDir === "string" &&
          raw.godotAssetDir.trim() !== ""
            ? raw.godotAssetDir.trim()
            : defaults.godotAssetDir,
        nakama: {
          httpUrl:
            typeof raw.nakama?.httpUrl === "string" &&
            raw.nakama.httpUrl.trim() !== ""
              ? raw.nakama.httpUrl.trim().replace(/\/+$/, "")
              : defaults.nakama.httpUrl,
          consoleUrl:
            typeof raw.nakama?.consoleUrl === "string" &&
            raw.nakama.consoleUrl.trim() !== ""
              ? raw.nakama.consoleUrl.trim().replace(/\/+$/, "")
              : defaults.nakama.consoleUrl,
          serverKey:
            typeof raw.nakama?.serverKey === "string" &&
            raw.nakama.serverKey.trim() !== ""
              ? raw.nakama.serverKey.trim()
              : defaults.nakama.serverKey,
        },
        llm,
      };
    } catch {
      return defaults;
    }
  }

  getPublicSettings(): PublicStudioSettings {
    const s = this.getSettings();
    const effective = resolveEffectiveLlmApiKey(s.llm);
    return {
      mountedPackPaths: s.mountedPackPaths,
      godotAssetDir: s.godotAssetDir,
      nakama: s.nakama,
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

  saveSettings(settings: StudioLocalSettings): void {
    fs.mkdirSync(path.dirname(this.settingsFile), { recursive: true });
    fs.writeFileSync(
      this.settingsFile,
      JSON.stringify(settings, null, 2) + "\n",
      "utf8",
    );
  }

  updateSettings(patch: {
    godotAssetDir?: string;
    nakama?: Partial<StudioLocalSettings["nakama"]>;
    llm?: Partial<LlmProviderConfig> & { clearLocalApiKey?: boolean };
  }): PublicStudioSettings {
    const current = this.getSettings();
    const next: StudioLocalSettings = {
      mountedPackPaths: current.mountedPackPaths.slice(),
      godotAssetDir:
        typeof patch.godotAssetDir === "string" &&
        patch.godotAssetDir.trim() !== ""
          ? patch.godotAssetDir.trim()
          : current.godotAssetDir,
      nakama: {
        httpUrl:
          typeof patch.nakama?.httpUrl === "string" &&
          patch.nakama.httpUrl.trim() !== ""
            ? patch.nakama.httpUrl.trim().replace(/\/+$/, "")
            : current.nakama.httpUrl,
        consoleUrl:
          typeof patch.nakama?.consoleUrl === "string" &&
          patch.nakama.consoleUrl.trim() !== ""
            ? patch.nakama.consoleUrl.trim().replace(/\/+$/, "")
            : current.nakama.consoleUrl,
        serverKey:
          typeof patch.nakama?.serverKey === "string" &&
          patch.nakama.serverKey.trim() !== ""
            ? patch.nakama.serverKey.trim()
            : current.nakama.serverKey,
      },
      llm: { ...current.llm },
    };

    if (patch.llm) {
      if (
        patch.llm.provider === "openai-compatible" ||
        patch.llm.provider === "gemini" ||
        patch.llm.provider === "anthropic"
      ) {
        next.llm.provider = patch.llm.provider;
      }
      if (
        typeof patch.llm.baseUrl === "string" &&
        patch.llm.baseUrl.trim() !== ""
      ) {
        next.llm.baseUrl = patch.llm.baseUrl.trim().replace(/\/+$/, "");
      }
      if (
        typeof patch.llm.model === "string" &&
        patch.llm.model.trim() !== ""
      ) {
        next.llm.model = patch.llm.model.trim();
      }
      if (typeof patch.llm.apiKeyEnv === "string") {
        const trimmed = patch.llm.apiKeyEnv.trim();
        if (trimmed) next.llm.apiKeyEnv = trimmed;
        else delete next.llm.apiKeyEnv;
      }
      if (patch.llm.clearLocalApiKey) {
        delete next.llm.apiKey;
      } else if (
        typeof patch.llm.apiKey === "string" &&
        patch.llm.apiKey.trim() !== ""
      ) {
        next.llm.apiKey = patch.llm.apiKey.trim();
      }
    }

    this.saveSettings(next);
    return this.getPublicSettings();
  }

  mountPackPath(rawPath: string): DiscoveredPack {
    const trimmed = rawPath.trim();
    if (!trimmed) {
      throw new StudioError(
        400,
        "INVALID_PACK_PATH",
        "Pack directory path is required",
      );
    }
    const expanded = trimmed.startsWith("~/")
      ? path.join(os.homedir(), trimmed.slice(2))
      : trimmed;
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

    const settings = this.getSettings();
    if (!settings.mountedPackPaths.includes(resolved)) {
      settings.mountedPackPaths.push(resolved);
      this.saveSettings(settings);
    }

    return {
      packId,
      packDir: resolved,
      source: "mounted",
      manifestPath,
      studioConfig: readStudioConfig(resolved),
    };
  }

  unmountPackPath(rawPath: string): boolean {
    const resolved = path.resolve(this.platformRoot, rawPath.trim());
    const settings = this.getSettings();
    const before = settings.mountedPackPaths.length;
    settings.mountedPackPaths = settings.mountedPackPaths.filter(
      (p) => path.resolve(p) !== resolved,
    );
    if (settings.mountedPackPaths.length !== before) {
      this.saveSettings(settings);
      return true;
    }
    return false;
  }

  listDiscoveredPacks(): DiscoveredPack[] {
    const discovered: DiscoveredPack[] = [];
    const seenPackIds = new Set<string>();
    const seenDirs = new Set<string>();

    const tryRegister = (dirPath: string, source: PackSourceKind): void => {
      const resolved = path.resolve(dirPath);
      if (seenDirs.has(resolved)) return;
      const manifestPath = path.join(resolved, "manifest.json");
      if (!fs.existsSync(manifestPath)) return;
      const packId = readManifestPackId(manifestPath);
      if (!packId || seenPackIds.has(packId)) return;
      seenDirs.add(resolved);
      seenPackIds.add(packId);
      discovered.push({
        packId,
        packDir: resolved,
        source,
        manifestPath,
        studioConfig: readStudioConfig(resolved),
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
        tryRegister(path.join(parentDir, entry.name), source);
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
