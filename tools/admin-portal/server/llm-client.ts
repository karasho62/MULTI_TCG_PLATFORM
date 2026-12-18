import type {
  BoardTopologySpec,
  CardMetadata,
  PackManifest,
} from "@tcg/platform-kernel";
import {
  StudioError,
  validateHttpUrl,
  parseUpstreamJson,
  readBoundedResponseText,
  sanitizeErrorText,
  stripProtoKeys,
} from "./command-utils.js";
import type {
  LlmProviderConfig,
  LlmRetryStats,
  LlmTokenUsage,
  StudioLlmStats,
} from "./studio-types.js";
import { resolveEffectiveLlmApiKey } from "./workspace-registry.js";

const LLM_TIMEOUT_MS = 30_000;
const LLM_MAX_RETRIES = 2;
const LLM_RETRY_BASE_MS = 500;
const LLM_MAX_RETRY_AFTER_MS = 5_000;
const MAX_SCRIPT_SNIPPET_CHARS = 65_536;
const MAX_NOTES_CHARS = 8_192;
const MAX_UNPARSED_CLAUSES = 64;
const MAX_UNPARSED_CLAUSE_CHARS = 1_024;
const LLM_CIRCUIT_FAILURE_THRESHOLD = 3;
const LLM_CIRCUIT_COOLDOWN_MS = 30_000;
const MAX_CIRCUIT_BREAKER_ENTRIES = 32;

type CircuitBreakerEntry = {
  consecutiveFailures: number;
  openUntilMs: number;
};

const circuitBreakers = new Map<string, CircuitBreakerEntry>();
let llmRequestsTotal = 0;
let llmRetriesTotal = 0;
let llmRateLimitedTotal = 0;
let llmTimeoutsTotal = 0;
let llmInvalidJsonTotal = 0;
let llmUpstreamErrorsTotal = 0;

export function getLlmRuntimeStats(): StudioLlmStats {
  const now = Date.now();
  let llmCircuitOpen = 0;
  for (const entry of circuitBreakers.values()) {
    if (entry.openUntilMs > now) llmCircuitOpen++;
  }
  return {
    llmRequests: llmRequestsTotal,
    llmRetries: llmRetriesTotal,
    llmRateLimited: llmRateLimitedTotal,
    llmCircuitOpen,
    llmTimeouts: llmTimeoutsTotal,
    llmInvalidJson: llmInvalidJsonTotal,
    llmUpstreamErrors: llmUpstreamErrorsTotal,
  };
}

export function resetLlmCircuitBreakersForTests(): void {
  circuitBreakers.clear();
}

export function resetLlmRuntimeStatsForTests(): void {
  circuitBreakers.clear();
  llmRequestsTotal = 0;
  llmRetriesTotal = 0;
  llmRateLimitedTotal = 0;
  llmTimeoutsTotal = 0;
  llmInvalidJsonTotal = 0;
  llmUpstreamErrorsTotal = 0;
}

export type LlmRuleGenerationOutput = {
  engineMode: "declarative" | "script" | "hybrid";
  declarativeSpec: Record<string, unknown> | null;
  scriptSnippet?: string;
  unparsedClauses: string[];
  notes?: string;
  retryStats?: LlmRetryStats;
  tokenUsage?: LlmTokenUsage;
  resolvedModel?: string;
};

export type LlmGenerateRequest = {
  config: LlmProviderConfig;
  manifest: PackManifest;
  board: BoardTopologySpec;
  card: CardMetadata;
  instructions?: string;
  signal?: AbortSignal;
};

const STATIC_SYSTEM_PROMPT = [
  "You are an expert trading card game rules authoring assistant.",
  "Convert a card's printed metadata and text into a structured hybrid rule definition.",
  "Respond ONLY with valid JSON matching this exact schema (no prose outside JSON):",
  "{",
  '  "engineMode": "declarative" | "script" | "hybrid",',
  '  "declarativeSpec": { ... } | null,',
  '  "scriptSnippet": "optional TypeScript handler snippet when declarativeSpec cannot fully express the card",',
  '  "unparsedClauses": ["list of ambiguous or unsupported clauses"],',
  '  "notes": "short implementation or edge-case notes"',
  "}",
].join("\n");

function buildSystemPrompt(): string {
  return STATIC_SYSTEM_PROMPT;
}

function buildUserPrompt(req: LlmGenerateRequest): string {
  const zones = req.board.cardZones
    .map((z) => `${z.zoneId} (${z.owner}/${z.kind})`)
    .join(", ");
  const parts = [
    `Pack: ${req.manifest.packId}@${req.manifest.packVersion}`,
    `Board Zones: ${zones}`,
    `Card Metadata JSON:\n${JSON.stringify(req.card, null, 2)}`,
  ];
  if (req.instructions && req.instructions.trim() !== "") {
    parts.push(`Additional Authoring Guidance:\n${req.instructions.trim()}`);
  }
  return parts.join("\n\n");
}

function findBalancedJsonObject(text: string): string | null {
  const start = text.indexOf("{");
  if (start < 0) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i]!;
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === "{") {
      depth++;
    } else if (ch === "}") {
      depth--;
      if (depth === 0) {
        return text.slice(start, i + 1);
      }
    }
  }
  return null;
}

function extractJsonObject(
  rawText: string,
  secrets: ReadonlyArray<string | undefined> = [],
): Record<string, unknown> {
  const trimmed = rawText.trim();
  let candidate = trimmed;
  const outerFence = trimmed.match(/^```(?:json)?[ \t]*\r?\n?/i);
  if (outerFence && trimmed.endsWith("```")) {
    candidate = trimmed.slice(outerFence[0].length, trimmed.length - 3).trim();
  }
  const tryParseObj = (text: string): Record<string, unknown> | null => {
    const parsed = JSON.parse(text) as unknown;
    if (
      parsed === null ||
      typeof parsed !== "object" ||
      Array.isArray(parsed)
    ) {
      return null;
    }
    return parsed as Record<string, unknown>;
  };
  try {
    const direct = tryParseObj(candidate);
    if (direct) return direct;
    throw new Error("Expected a JSON object");
  } catch (err) {
    const balanced = findBalancedJsonObject(candidate);
    if (balanced && balanced !== candidate) {
      try {
        const extracted = tryParseObj(balanced);
        if (extracted) return extracted;
      } catch {
        // Fall through to structured parse error below
      }
    }
    const rawMsg = err instanceof Error ? err.message : String(err);
    throw new StudioError(
      502,
      "LLM_INVALID_JSON",
      `LLM response was not valid JSON: ${sanitizeErrorText(rawMsg, secrets).slice(0, 300)}`,
    );
  }
}

function normalizeLlmOutput(
  obj: Record<string, unknown>,
): LlmRuleGenerationOutput {
  const modeRaw = obj.engineMode;
  const engineMode: "declarative" | "script" | "hybrid" =
    modeRaw === "script" || modeRaw === "hybrid" || modeRaw === "declarative"
      ? modeRaw
      : typeof obj.scriptSnippet === "string" && obj.scriptSnippet.trim() !== ""
        ? obj.declarativeSpec
          ? "hybrid"
          : "script"
        : "declarative";

  const declarativeSpec =
    obj.declarativeSpec !== undefined &&
    obj.declarativeSpec !== null &&
    typeof obj.declarativeSpec === "object" &&
    !Array.isArray(obj.declarativeSpec)
      ? stripProtoKeys(obj.declarativeSpec as Record<string, unknown>)
      : null;

  const unparsedClauses = Array.isArray(obj.unparsedClauses)
    ? obj.unparsedClauses
        .filter((c): c is string => typeof c === "string")
        .slice(0, MAX_UNPARSED_CLAUSES)
        .map((c) =>
          c.length > MAX_UNPARSED_CLAUSE_CHARS
            ? c.slice(0, MAX_UNPARSED_CLAUSE_CHARS)
            : c,
        )
    : [];

  const result: LlmRuleGenerationOutput = {
    engineMode,
    declarativeSpec,
    unparsedClauses,
  };
  if (
    typeof obj.scriptSnippet === "string" &&
    obj.scriptSnippet.trim() !== ""
  ) {
    if (obj.scriptSnippet.length > MAX_SCRIPT_SNIPPET_CHARS) {
      throw new StudioError(
        502,
        "LLM_INVALID_JSON",
        `LLM scriptSnippet exceeds maximum ${MAX_SCRIPT_SNIPPET_CHARS} character limit`,
      );
    }
    result.scriptSnippet = obj.scriptSnippet;
  }
  if (typeof obj.notes === "string" && obj.notes.trim() !== "") {
    result.notes =
      obj.notes.length > MAX_NOTES_CHARS
        ? obj.notes.slice(0, MAX_NOTES_CHARS)
        : obj.notes;
  }
  if (
    result.declarativeSpec === null &&
    !result.scriptSnippet &&
    !result.unparsedClauses.length
  )
    result.unparsedClauses.push(
      "LLM returned neither declarativeSpec nor scriptSnippet",
    );
  return result;
}

function parseRetryAfterMs(rawHeader: string | null): number | null {
  if (!rawHeader) return null;
  const trimmed = rawHeader.trim();
  if (!trimmed) return null;
  if (/^\d+$/.test(trimmed)) {
    return Number.parseInt(trimmed, 10) * 1000;
  }
  const parsedAt = Date.parse(trimmed);
  if (!Number.isFinite(parsedAt)) return null;
  return Math.max(0, parsedAt - Date.now());
}

async function sleepWithAbort(
  delayMs: number,
  signal?: AbortSignal,
): Promise<void> {
  if (signal?.aborted) {
    throw new StudioError(408, "LLM_ABORTED", "LLM API request aborted");
  }
  if (delayMs <= 0) return;
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, delayMs);
    const onAbort = () => {
      cleanup();
      reject(new StudioError(408, "LLM_ABORTED", "LLM API request aborted"));
    };
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function toNonNegInt(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.trunc(value)
    : undefined;
}

function buildTokenUsage(
  inputRaw: unknown,
  outputRaw: unknown,
  totalRaw?: unknown,
  cachedInputRaw?: unknown,
  cacheWriteRaw?: unknown,
): LlmTokenUsage | undefined {
  const inputTokens = toNonNegInt(inputRaw);
  const outputTokens = toNonNegInt(outputRaw);
  const totalFromParts =
    inputTokens !== undefined && outputTokens !== undefined
      ? inputTokens + outputTokens
      : undefined;
  const totalTokens = toNonNegInt(totalRaw) ?? totalFromParts;
  const cachedInputTokens = toNonNegInt(cachedInputRaw);
  const cacheWriteTokens = toNonNegInt(cacheWriteRaw);
  if (
    inputTokens === undefined &&
    outputTokens === undefined &&
    totalTokens === undefined &&
    cachedInputTokens === undefined &&
    cacheWriteTokens === undefined
  ) {
    return undefined;
  }
  return {
    ...(inputTokens !== undefined ? { inputTokens } : {}),
    ...(outputTokens !== undefined ? { outputTokens } : {}),
    ...(totalTokens !== undefined ? { totalTokens } : {}),
    ...(cachedInputTokens !== undefined ? { cachedInputTokens } : {}),
    ...(cacheWriteTokens !== undefined ? { cacheWriteTokens } : {}),
  };
}

function touchCircuitEntry(key: string): CircuitBreakerEntry {
  const now = Date.now();
  for (const [k, existing] of circuitBreakers) {
    if (
      k !== key &&
      ((existing.openUntilMs > 0 && existing.openUntilMs <= now) ||
        (existing.consecutiveFailures === 0 && existing.openUntilMs === 0))
    ) {
      circuitBreakers.delete(k);
    }
  }
  let entry = circuitBreakers.get(key);
  if (!entry) {
    entry = { consecutiveFailures: 0, openUntilMs: 0 };
  }
  circuitBreakers.delete(key);
  circuitBreakers.set(key, entry);
  if (circuitBreakers.size > MAX_CIRCUIT_BREAKER_ENTRIES) {
    const oldestKey = circuitBreakers.keys().next().value;
    if (oldestKey !== undefined) circuitBreakers.delete(oldestKey);
  }
  return entry;
}

function assertCircuitClosed(
  provider: LlmProviderConfig["provider"],
  key: string,
): void {
  const entry = circuitBreakers.get(key);
  if (!entry) return;
  const now = Date.now();
  if (entry.openUntilMs > now) {
    const retryAfterSec = Math.max(
      1,
      Math.ceil((entry.openUntilMs - now) / 1000),
    );
    throw new StudioError(
      503,
      "LLM_CIRCUIT_OPEN",
      `LLM circuit breaker is open for provider '${provider}'; retry in ${retryAfterSec}s`,
      [
        {
          field: "retryAfterSec",
          code: "RETRY_AFTER",
          message: String(retryAfterSec),
        },
      ],
      { "Retry-After": String(retryAfterSec) },
    );
  }
}

function recordCircuitSuccess(key: string): void {
  const entry = touchCircuitEntry(key);
  entry.consecutiveFailures = 0;
  entry.openUntilMs = 0;
}

function recordCircuitFailure(key: string, err: unknown): void {
  if (err instanceof StudioError) {
    if (
      err.code === "LLM_ABORTED" ||
      err.code === "LLM_NOT_CONFIGURED" ||
      err.code === "VALIDATION_ERROR" ||
      err.code === "LLM_CIRCUIT_OPEN" ||
      err.code === "LLM_RATE_LIMITED"
    ) {
      return;
    }
  }
  const entry = touchCircuitEntry(key);
  entry.consecutiveFailures++;
  if (entry.consecutiveFailures >= LLM_CIRCUIT_FAILURE_THRESHOLD) {
    entry.openUntilMs = Date.now() + LLM_CIRCUIT_COOLDOWN_MS;
  }
}

function throwUpstreamLlmError(
  providerLabel: string,
  res: Response,
  text: string,
  apiKey: string,
): never {
  const snippet = sanitizeErrorText(text, [apiKey]).slice(0, 400);
  if (res.status === 429) {
    llmRateLimitedTotal++;
    const retryAfterMs = parseRetryAfterMs(res.headers.get("retry-after"));
    const retryAfterSec =
      retryAfterMs !== null
        ? Math.max(0, Math.ceil(retryAfterMs / 1000))
        : null;
    const details =
      retryAfterSec !== null
        ? [
            {
              field: "retryAfterSec",
              code: "RETRY_AFTER",
              message: String(retryAfterSec),
            },
          ]
        : undefined;
    const headers =
      retryAfterSec !== null && retryAfterMs! <= LLM_MAX_RETRY_AFTER_MS
        ? { "Retry-After": String(retryAfterSec) }
        : undefined;
    throw new StudioError(
      429,
      "LLM_RATE_LIMITED",
      `${providerLabel} API rate limit exceeded (HTTP 429): ${snippet}`,
      details,
      headers,
    );
  }
  throw new StudioError(
    502,
    "LLM_UPSTREAM_ERROR",
    `${providerLabel} API error (HTTP ${res.status}): ${snippet}`,
  );
}

async function fetchLlmText(
  url: string,
  init: RequestInit,
  apiKey: string,
  signal?: AbortSignal,
): Promise<{ res: Response; text: string; retryStats: LlmRetryStats }> {
  let attempts = 0;
  let retriedRequests = 0;
  let totalRetryDelayMs = 0;

  for (let attempt = 0; attempt <= LLM_MAX_RETRIES; attempt++) {
    if (signal?.aborted) {
      throw new StudioError(408, "LLM_ABORTED", "LLM API request aborted");
    }
    attempts++;
    llmRequestsTotal++;
    const timeoutSignal = AbortSignal.timeout(LLM_TIMEOUT_MS);
    const combinedSignal = signal
      ? AbortSignal.any([timeoutSignal, signal])
      : timeoutSignal;
    let res: Response;
    let text: string;
    try {
      res = await fetch(url, {
        ...init,
        signal: combinedSignal,
      });
      text = await readBoundedResponseText(res, 4 * 1024 * 1024);
    } catch (err) {
      if (err instanceof StudioError) {
        if (err.code === "UPSTREAM_TIMEOUT") {
          throw new StudioError(
            504,
            "LLM_TIMEOUT",
            `LLM API request timed out after ${LLM_TIMEOUT_MS}ms`,
          );
        }
        if (err.code === "REQUEST_ABORTED") {
          throw new StudioError(408, "LLM_ABORTED", "LLM API request aborted");
        }
        throw err;
      }
      if (signal?.aborted) {
        throw new StudioError(408, "LLM_ABORTED", "LLM API request aborted");
      }
      if (
        err instanceof Error &&
        (err.name === "TimeoutError" || err.name === "AbortError")
      ) {
        throw new StudioError(
          504,
          "LLM_TIMEOUT",
          `LLM API request timed out after ${LLM_TIMEOUT_MS}ms`,
        );
      }
      const rawMsg = err instanceof Error ? err.message : String(err);
      throw new StudioError(
        502,
        "LLM_NETWORK_ERROR",
        `LLM API request failed: ${sanitizeErrorText(rawMsg, [apiKey])}`,
      );
    }

    if (
      (res.status === 429 || res.status === 503) &&
      attempt < LLM_MAX_RETRIES
    ) {
      const retryAfterMs = parseRetryAfterMs(res.headers.get("retry-after"));
      if (retryAfterMs !== null && retryAfterMs > LLM_MAX_RETRY_AFTER_MS) {
        return {
          res,
          text,
          retryStats: { attempts, retriedRequests, totalRetryDelayMs },
        };
      }
      const delayMs =
        retryAfterMs !== null
          ? retryAfterMs
          : Math.min(
              LLM_MAX_RETRY_AFTER_MS,
              LLM_RETRY_BASE_MS * (1 << attempt),
            );
      retriedRequests++;
      llmRetriesTotal++;
      totalRetryDelayMs += delayMs;
      await sleepWithAbort(delayMs, signal);
      continue;
    }

    return {
      res,
      text,
      retryStats: { attempts, retriedRequests, totalRetryDelayMs },
    };
  }

  throw new StudioError(
    502,
    "LLM_UPSTREAM_ERROR",
    "LLM retry loop exited unexpectedly",
  );
}

export async function generateCardRulesWithLlm(
  req: LlmGenerateRequest,
): Promise<LlmRuleGenerationOutput> {
  const baseUrl = validateHttpUrl(req.config.baseUrl, "llm.baseUrl");
  const model = req.config.model?.trim() ?? "";
  if (!model) {
    throw new StudioError(
      400,
      "LLM_NOT_CONFIGURED",
      "LLM model must be configured in Studio Settings",
    );
  }
  const apiKey = resolveEffectiveLlmApiKey(req.config);
  if (!apiKey) {
    const envHint =
      req.config.apiKeyEnv ||
      (req.config.provider === "gemini"
        ? "GEMINI_API_KEY"
        : req.config.provider === "anthropic"
          ? "ANTHROPIC_API_KEY"
          : "OPENAI_API_KEY");
    throw new StudioError(
      400,
      "LLM_NOT_CONFIGURED",
      `No API key configured for LLM provider '${req.config.provider}'. Set STUDIO_LLM_API_KEY or ${envHint}, or configure a local API key in Studio Settings.`,
    );
  }

  const circuitKey = `${req.config.provider}|${baseUrl}`;
  assertCircuitClosed(req.config.provider, circuitKey);

  const systemPrompt = buildSystemPrompt();
  const userPrompt = buildUserPrompt(req);

  try {
    if (req.config.provider === "openai-compatible") {
      const endpoint = baseUrl.endsWith("/chat/completions")
        ? baseUrl
        : `${baseUrl}/chat/completions`;
      const { res, text, retryStats } = await fetchLlmText(
        endpoint,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            model,
            temperature: 0.1,
            response_format: { type: "json_object" },
            messages: [
              { role: "system", content: systemPrompt },
              { role: "user", content: userPrompt },
            ],
          }),
        },
        apiKey,
        req.signal,
      );
      if (!res.ok) {
        throwUpstreamLlmError("OpenAI-compatible", res, text, apiKey);
      }
      const payload = parseUpstreamJson(text, "LLM_INVALID_JSON") as {
        model?: unknown;
        usage?: {
          prompt_tokens?: unknown;
          completion_tokens?: unknown;
          total_tokens?: unknown;
          prompt_tokens_details?: { cached_tokens?: unknown };
        };
        choices?: Array<{ message?: { content?: string } }>;
      };
      const content = payload.choices?.[0]?.message?.content;
      if (!content) {
        throw new StudioError(
          502,
          "LLM_EMPTY_RESPONSE",
          "LLM provider returned no message content",
        );
      }
      const tokenUsage = buildTokenUsage(
        payload.usage?.prompt_tokens,
        payload.usage?.completion_tokens,
        payload.usage?.total_tokens,
        payload.usage?.prompt_tokens_details?.cached_tokens,
      );
      const resolvedModel =
        typeof payload.model === "string" && payload.model.trim() !== ""
          ? payload.model.trim()
          : undefined;
      recordCircuitSuccess(circuitKey);
      return {
        ...normalizeLlmOutput(extractJsonObject(content, [apiKey])),
        retryStats,
        ...(tokenUsage ? { tokenUsage } : {}),
        ...(resolvedModel ? { resolvedModel } : {}),
      };
    }

    if (req.config.provider === "gemini") {
      const root =
        baseUrl || "https://generativelanguage.googleapis.com/v1beta";
      const endpoint = `${root}/models/${encodeURIComponent(model)}:generateContent`;
      const { res, text, retryStats } = await fetchLlmText(
        endpoint,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-goog-api-key": apiKey,
          },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: systemPrompt }] },
            contents: [{ role: "user", parts: [{ text: userPrompt }] }],
            generationConfig: {
              temperature: 0.1,
              responseMimeType: "application/json",
            },
          }),
        },
        apiKey,
        req.signal,
      );
      if (!res.ok) {
        throwUpstreamLlmError("Gemini", res, text, apiKey);
      }
      const payload = parseUpstreamJson(text, "LLM_INVALID_JSON") as {
        modelVersion?: unknown;
        usageMetadata?: {
          promptTokenCount?: unknown;
          candidatesTokenCount?: unknown;
          totalTokenCount?: unknown;
          cachedContentTokenCount?: unknown;
        };
        candidates?: Array<{
          content?: { parts?: Array<{ text?: string }> };
        }>;
      };
      const content = payload.candidates?.[0]?.content?.parts?.[0]?.text;
      if (!content) {
        throw new StudioError(
          502,
          "LLM_EMPTY_RESPONSE",
          "Gemini provider returned no candidate text",
        );
      }
      const tokenUsage = buildTokenUsage(
        payload.usageMetadata?.promptTokenCount,
        payload.usageMetadata?.candidatesTokenCount,
        payload.usageMetadata?.totalTokenCount,
        payload.usageMetadata?.cachedContentTokenCount,
      );
      const resolvedModel =
        typeof payload.modelVersion === "string" &&
        payload.modelVersion.trim() !== ""
          ? payload.modelVersion.trim()
          : undefined;
      recordCircuitSuccess(circuitKey);
      return {
        ...normalizeLlmOutput(extractJsonObject(content, [apiKey])),
        retryStats,
        ...(tokenUsage ? { tokenUsage } : {}),
        ...(resolvedModel ? { resolvedModel } : {}),
      };
    }

    if (req.config.provider !== "anthropic") {
      throw new StudioError(
        422,
        "VALIDATION_ERROR",
        `Unsupported LLM provider '${String(req.config.provider)}'`,
      );
    }

    // Anthropic Messages API
    const endpoint = baseUrl.endsWith("/messages")
      ? baseUrl
      : `${baseUrl}/messages`;
    const { res, text, retryStats } = await fetchLlmText(
      endpoint,
      {
        method: "POST",
        headers: {
          "x-api-key": apiKey,
          "anthropic-version": "2023-06-01",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model,
          max_tokens: 2048,
          temperature: 0.1,
          system: systemPrompt,
          messages: [{ role: "user", content: userPrompt }],
        }),
      },
      apiKey,
      req.signal,
    );
    if (!res.ok) {
      throwUpstreamLlmError("Anthropic", res, text, apiKey);
    }
    const payload = parseUpstreamJson(text, "LLM_INVALID_JSON") as {
      model?: unknown;
      usage?: {
        input_tokens?: unknown;
        output_tokens?: unknown;
        cache_read_input_tokens?: unknown;
        cache_creation_input_tokens?: unknown;
      };
      content?: Array<{ type?: string; text?: string }>;
    };
    const textBlock = payload.content?.find((b) => b.type === "text")?.text;
    if (!textBlock) {
      throw new StudioError(
        502,
        "LLM_EMPTY_RESPONSE",
        "Anthropic provider returned no text block",
      );
    }
    const tokenUsage = buildTokenUsage(
      payload.usage?.input_tokens,
      payload.usage?.output_tokens,
      undefined,
      payload.usage?.cache_read_input_tokens,
      payload.usage?.cache_creation_input_tokens,
    );
    const resolvedModel =
      typeof payload.model === "string" && payload.model.trim() !== ""
        ? payload.model.trim()
        : undefined;
    recordCircuitSuccess(circuitKey);
    return {
      ...normalizeLlmOutput(extractJsonObject(textBlock, [apiKey])),
      retryStats,
      ...(tokenUsage ? { tokenUsage } : {}),
      ...(resolvedModel ? { resolvedModel } : {}),
    };
  } catch (err) {
    if (err instanceof StudioError) {
      if (err.code === "LLM_TIMEOUT") {
        llmTimeoutsTotal++;
      } else if (err.code === "LLM_INVALID_JSON") {
        llmInvalidJsonTotal++;
      } else if (
        err.code === "LLM_UPSTREAM_ERROR" ||
        err.code === "LLM_EMPTY_RESPONSE" ||
        err.code === "LLM_NETWORK_ERROR"
      ) {
        llmUpstreamErrorsTotal++;
      }
    }
    recordCircuitFailure(circuitKey, err);
    throw err;
  }
}
