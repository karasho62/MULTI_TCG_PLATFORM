import { createElement, type ReactNode } from "react";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { act, renderHook } from "@testing-library/react";
import type { StudioErrorCode } from "../../../server/studio-types.js";
import { StudioApiError } from "../api.js";
import {
  ERROR_MESSAGES,
  I18nProvider,
  SUPPORTED_UI_LOCALES,
  UI_STRINGS,
  detectDefaultLocale,
  formatErrorForLocale,
  interpolate,
  normalizeUiLocale,
  translateErrorCode,
  translateKey,
  useI18n,
  type UiMessageKey,
  type WebErrorCode,
} from "../i18n.js";

const REQUIRED_STUDIO_ERROR_CODES: StudioErrorCode[] = [
  "ART_NOT_FOUND",
  "AUDIT_COMMAND_UNCONFIGURED",
  "BATCH_NOT_FOUND",
  "BOARD_NOT_FOUND",
  "CARD_IDS_REQUIRED",
  "CARD_NOT_FOUND",
  "CSRF_ORIGIN_REJECTED",
  "DUPLICATE_FORMAT",
  "DUPLICATE_PRESET",
  "DUPLICATE_ZONE_ID",
  "EMPTY_BATCH",
  "FORMAT_NOT_FOUND",
  "FORBIDDEN",
  "HOOK_OPTION_UNSUPPORTED",
  "HOOK_UNCONFIGURED",
  "INBOX_FILE_NOT_FOUND",
  "INTERNAL_ERROR",
  "INVALID_API_KEY_ENV",
  "INVALID_AUTHORING_STORE",
  "INVALID_BATCH_PAYLOAD",
  "INVALID_BOARD",
  "INVALID_CARD_FILE",
  "INVALID_CARD_ID",
  "INVALID_COMMAND",
  "INVALID_COMPILER_OUTPUT",
  "INVALID_CURSOR",
  "INVALID_DELTA_ENCODE",
  "INVALID_FILENAME",
  "INVALID_HOST",
  "INVALID_JSON",
  "INVALID_JSON_OBJECT",
  "INVALID_LIMIT",
  "INVALID_MANIFEST",
  "INVALID_MAX_AGE_MS",
  "INVALID_MAX_DELETES",
  "INVALID_MAX_FRAMES",
  "INVALID_MAX_RESPONSE_BYTES",
  "INVALID_MAX_SCAN_PAGES",
  "INVALID_OUTCOME",
  "INVALID_PACK_ID",
  "INVALID_PACK_PATH",
  "INVALID_PATH_ENCODING",
  "INVALID_REPLAY_ID",
  "INVALID_REPLAY_IDS",
  "INVALID_ROOM_CODE",
  "INVALID_SERIES_CODE",
  "INVALID_SET_ID",
  "INVALID_SINCE_MS",
  "INVALID_START_STEP",
  "INVALID_STUDIO_CONFIG",
  "INVALID_TRUST",
  "INVALID_UNTIL_MS",
  "INVALID_URL",
  "INVALID_VIEWER_KIND",
  "INVALID_VIEWER_SEAT",
  "JOB_CONCURRENCY_LIMIT",
  "JOB_NOT_FOUND",
  "LLM_ABORTED",
  "LLM_CIRCUIT_OPEN",
  "LLM_EMPTY_RESPONSE",
  "LLM_INVALID_JSON",
  "LLM_NETWORK_ERROR",
  "LLM_NOT_CONFIGURED",
  "LLM_RATE_LIMITED",
  "LLM_TIMEOUT",
  "LLM_UPSTREAM_ERROR",
  "MANIFEST_NOT_FOUND",
  "MISSING_CONTENT",
  "NAKAMA_AUTH_FAILED",
  "NAKAMA_AUTH_INVALID",
  "NAKAMA_RPC_ERROR",
  "NAKAMA_RPC_HTTP_ERROR",
  "NAKAMA_RPC_MALFORMED",
  "NAKAMA_TIMEOUT",
  "NAKAMA_UNREACHABLE",
  "NOT_FOUND",
  "NO_EMITTABLE_DRAFTS",
  "PACK_ID_REQUIRED",
  "PACK_NOT_FOUND",
  "PACK_NOT_TRUSTED",
  "PATH_TRAVERSAL",
  "PAYLOAD_TOO_LARGE",
  "PROPOSAL_NOT_FOUND",
  "RATE_LIMITED",
  "READ_ONLY_PACK",
  "REPLAY_BUILD_FAILED",
  "REPLAY_NOT_FOUND",
  "REPLAY_TOO_LARGE",
  "REQUEST_ABORTED",
  "REVISION_CONFLICT",
  "SERIES_ALREADY_STARTED",
  "SERIES_NOT_FOUND",
  "SHUTDOWN",
  "SSE_CLIENT_LIMIT",
  "UNKNOWN_FORMAT",
  "UNKNOWN_TASK",
  "UNSAFE_COMMAND",
  "UNSUPPORTED_AUTHORING_SCHEMA",
  "UNSUPPORTED_MEDIA_TYPE",
  "UNSUPPORTED_SET",
  "UPLOAD_FAILED",
  "UPSTREAM_READ_FAILED",
  "UPSTREAM_TIMEOUT",
  "UPSTREAM_TOO_LARGE",
  "VALIDATION_ERROR",
  "VERSION_CONFLICT",
];

const WEB_ONLY_ERROR_CODES: WebErrorCode[] = [
  "CLIENT_ERROR",
  "HTTP_ERROR",
  "INVALID_RESPONSE",
  "NETWORK_ERROR",
  "REQUEST_TIMEOUT",
  "SSE_DISCONNECTED",
];

describe("i18n", () => {
  it("provides non-empty en/ja/zh translations for every UI_STRINGS key", () => {
    const keys = Object.keys(UI_STRINGS) as UiMessageKey[];
    expect(keys.length).toBeGreaterThan(50);
    for (const key of keys) {
      const entry = UI_STRINGS[key];
      for (const { code } of SUPPORTED_UI_LOCALES) {
        expect(entry[code].trim().length).toBeGreaterThan(0);
      }
    }
  });

  it("covers all 106 StudioErrorCode and 6 web error codes across en/ja/zh", () => {
    const expectedCodes = new Set<string>([
      ...REQUIRED_STUDIO_ERROR_CODES,
      ...WEB_ONLY_ERROR_CODES,
    ]);
    expect(Object.keys(ERROR_MESSAGES).sort()).toEqual(
      Array.from(expectedCodes).sort(),
    );

    for (const code of expectedCodes) {
      const entry = ERROR_MESSAGES[code as WebErrorCode];
      for (const { code: locale } of SUPPORTED_UI_LOCALES) {
        expect(entry[locale].trim().length).toBeGreaterThan(0);
      }
    }
  });

  it("interpolates variables and preserves missing placeholders", () => {
    expect(
      interpolate("Mounted {packId} ({count} cards)", {
        packId: "demo-elements",
        count: 12,
      }),
    ).toBe("Mounted demo-elements (12 cards)");
    expect(interpolate("Keep {missing}", {})).toBe("Keep {missing}");
  });

  it("normalizes browser and saved locale codes", () => {
    expect(normalizeUiLocale("ja")).toBe("ja");
    expect(normalizeUiLocale("ja-JP")).toBe("ja");
    expect(normalizeUiLocale("zh-CN")).toBe("zh");
    expect(normalizeUiLocale("zh-TW")).toBe("zh");
    expect(normalizeUiLocale("en-US")).toBe("en");
    expect(normalizeUiLocale("fr-FR")).toBe("en");
    expect(normalizeUiLocale(undefined)).toBe("en");
  });

  it("detects locale from localStorage first, then navigator.language", () => {
    window.localStorage.setItem("studio.ui.locale", "zh");
    expect(detectDefaultLocale()).toBe("zh");

    window.localStorage.clear();
    const langGetter = Object.getOwnPropertyDescriptor(
      Navigator.prototype,
      "language",
    );
    Object.defineProperty(navigator, "language", {
      configurable: true,
      get: () => "ja-JP",
    });
    expect(detectDefaultLocale()).toBe("ja");
    if (langGetter) {
      Object.defineProperty(navigator, "language", langGetter);
    }
  });

  it("translates keys, error codes, and StudioApiError instances", () => {
    expect(translateKey("ja", "packs.stage_all")).toContain("Nakama");
    expect(translateErrorCode("zh", "INVALID_REPLAY_ID")).toBe(
      ERROR_MESSAGES.INVALID_REPLAY_ID.zh,
    );
    expect(translateErrorCode("en", "UNMAPPED_CODE", "Fallback error")).toBe(
      "Fallback error",
    );

    const apiErr = new StudioApiError({
      status: 409,
      code: "REVISION_CONFLICT",
      message: "raw server text",
    });
    expect(formatErrorForLocale("ja", apiErr)).toBe(
      `[REVISION_CONFLICT] ${ERROR_MESSAGES.REVISION_CONFLICT.ja}`,
    );

    expect(
      formatErrorForLocale("en", new Error("Local boom"), "Default fallback"),
    ).toBe(ERROR_MESSAGES.CLIENT_ERROR.en);
    expect(formatErrorForLocale("ja", new Error("Local boom"))).toBe(
      ERROR_MESSAGES.CLIENT_ERROR.ja,
    );
  });

  it("updates locale, document lang/title, localStorage, and resolveCardText via I18nProvider", () => {
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(I18nProvider, { initialLocale: "en", children });
    const { result } = renderHook(() => useI18n(), { wrapper });

    expect(result.current.locale).toBe("en");
    expect(
      result.current.resolveCardText(
        { en: "Flame Sprite", ja: "炎の精霊", zh: "火焰精灵" },
        "Unknown",
      ),
    ).toBe("Flame Sprite");
    expect(result.current.resolveCardText(undefined, "Fallback Name")).toBe(
      "Fallback Name",
    );
    expect(document.documentElement.lang).toBe("en");
    expect(document.title).toBe(UI_STRINGS["app.title"].en);

    act(() => {
      result.current.setLocale("ja");
    });
    expect(result.current.locale).toBe("ja");
    expect(
      result.current.resolveCardText(
        { en: "Flame Sprite", ja: "炎の精霊", zh: "火焰精灵" },
        "Unknown",
      ),
    ).toBe("炎の精霊");
    expect(document.documentElement.lang).toBe("ja");
    expect(document.title).toBe(UI_STRINGS["app.title"].ja);
    expect(window.localStorage.getItem("studio.ui.locale")).toBe("ja");

    act(() => {
      result.current.setLocale("zh");
    });
    expect(result.current.locale).toBe("zh");
    expect(
      result.current.resolveCardText(
        { en: "Flame Sprite", ja: "炎の精霊", zh: "火焰精灵" },
        "Unknown",
      ),
    ).toBe("火焰精灵");
    expect(
      result.current.formatError(
        new StudioApiError({
          status: 400,
          code: "INVALID_ROOM_CODE",
          message: "bad room",
        }),
      ),
    ).toBe(`[INVALID_ROOM_CODE] ${ERROR_MESSAGES.INVALID_ROOM_CODE.zh}`);

    for (const code of [
      "INVALID_OUTCOME",
      "INVALID_REPLAY_IDS",
      "INVALID_SINCE_MS",
      "INVALID_UNTIL_MS",
      "SERIES_ALREADY_STARTED",
      "SERIES_NOT_FOUND",
    ] as const) {
      expect(ERROR_MESSAGES[code].en.trim().length).toBeGreaterThan(0);
      expect(ERROR_MESSAGES[code].ja.trim().length).toBeGreaterThan(0);
      expect(ERROR_MESSAGES[code].zh.trim().length).toBeGreaterThan(0);
    }

    expect(result.current.t("nakama.inspector.recover_series")).toBe(
      UI_STRINGS["nakama.inspector.recover_series"].zh,
    );
    expect(
      result.current.t("nakama.replays.batch_delete_confirm", { count: 3 }),
    ).toContain("3");
  });

  it("has zero dead/unused UI_STRINGS keys across web/src", () => {
    expect("common.save" in UI_STRINGS).toBe(false);
    const srcRoot = path.resolve(import.meta.dirname, "..");
    const i18nTail = readFileSync(path.join(srcRoot, "i18n.ts"), "utf8");
    const helperBody = i18nTail.slice(
      i18nTail.indexOf("export function interpolate"),
    );
    const collectFiles = (dir: string): string[] => {
      const out: string[] = [];
      for (const ent of readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) out.push(...collectFiles(full));
        else if (
          /\.(ts|tsx)$/.test(ent.name) &&
          !full.includes("__tests__") &&
          !full.endsWith("i18n.ts")
        ) {
          out.push(full);
        }
      }
      return out;
    };
    const combinedSrc =
      collectFiles(srcRoot)
        .map((f) => readFileSync(f, "utf8"))
        .join("\n") +
      "\n" +
      helperBody;
    const dynPrefixes = [
      "studio.catalog.filters.",
      "studio.status.",
      "studio.lock.",
    ];
    const dead = Object.keys(UI_STRINGS).filter(
      (k) =>
        !combinedSrc.includes(JSON.stringify(k)) &&
        !dynPrefixes.some((p) => k.startsWith(p)),
    );
    expect(dead).toEqual([]);
  });
});
