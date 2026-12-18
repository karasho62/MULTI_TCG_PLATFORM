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
} from "./command-utils.js";
import type { LlmProviderConfig } from "./studio-types.js";
import { resolveEffectiveLlmApiKey } from "./workspace-registry.js";

const LLM_TIMEOUT_MS = 30_000;

export type LlmRuleGenerationOutput = {
  engineMode: "declarative" | "script" | "hybrid";
  declarativeSpec: Record<string, unknown> | null;
  scriptSnippet?: string;
  unparsedClauses: string[];
  notes?: string;
};

export type LlmGenerateRequest = {
  config: LlmProviderConfig;
  manifest: PackManifest;
  board: BoardTopologySpec;
  card: CardMetadata;
  instructions?: string;
  signal?: AbortSignal;
};

function buildSystemPrompt(): string {
  return [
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

function extractJsonObject(rawText: string): Record<string, unknown> {
  const trimmed = rawText.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced && fenced[1] ? fenced[1].trim() : trimmed;
  try {
    const parsed = JSON.parse(candidate) as unknown;
    if (
      parsed === null ||
      typeof parsed !== "object" ||
      Array.isArray(parsed)
    ) {
      throw new Error("Expected a JSON object");
    }
    return parsed as Record<string, unknown>;
  } catch (err) {
    throw new StudioError(
      502,
      "LLM_INVALID_JSON",
      `LLM response was not valid JSON: ${err instanceof Error ? err.message : String(err)}`,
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
      ? (obj.declarativeSpec as Record<string, unknown>)
      : null;

  const unparsedClauses = Array.isArray(obj.unparsedClauses)
    ? obj.unparsedClauses.filter((c): c is string => typeof c === "string")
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
    result.scriptSnippet = obj.scriptSnippet;
  }
  if (typeof obj.notes === "string" && obj.notes.trim() !== "") {
    result.notes = obj.notes;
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

async function fetchLlmText(
  url: string,
  init: RequestInit,
  apiKey: string,
  signal?: AbortSignal,
): Promise<{ res: Response; text: string }> {
  const timeoutSignal = AbortSignal.timeout(LLM_TIMEOUT_MS);
  const combinedSignal = signal
    ? AbortSignal.any([timeoutSignal, signal])
    : timeoutSignal;
  try {
    const res = await fetch(url, {
      ...init,
      signal: combinedSignal,
    });
    const text = await readBoundedResponseText(res, 4 * 1024 * 1024);
    return { res, text };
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

  const systemPrompt = buildSystemPrompt();
  const userPrompt = buildUserPrompt(req);

  if (req.config.provider === "openai-compatible") {
    const endpoint = baseUrl.endsWith("/chat/completions")
      ? baseUrl
      : `${baseUrl}/chat/completions`;
    const { res, text } = await fetchLlmText(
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
      throw new StudioError(
        502,
        "LLM_UPSTREAM_ERROR",
        `OpenAI-compatible API error (HTTP ${res.status}): ${sanitizeErrorText(text, [apiKey]).slice(0, 400)}`,
      );
    }
    const payload = parseUpstreamJson(text, "LLM_INVALID_JSON") as {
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
    return normalizeLlmOutput(extractJsonObject(content));
  }

  if (req.config.provider === "gemini") {
    const root = baseUrl || "https://generativelanguage.googleapis.com/v1beta";
    const endpoint = `${root}/models/${encodeURIComponent(model)}:generateContent`;
    const { res, text } = await fetchLlmText(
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
      throw new StudioError(
        502,
        "LLM_UPSTREAM_ERROR",
        `Gemini API error (HTTP ${res.status}): ${sanitizeErrorText(text, [apiKey]).slice(0, 400)}`,
      );
    }
    const payload = parseUpstreamJson(text, "LLM_INVALID_JSON") as {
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
    return normalizeLlmOutput(extractJsonObject(content));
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
  const { res, text } = await fetchLlmText(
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
    throw new StudioError(
      502,
      "LLM_UPSTREAM_ERROR",
      `Anthropic API error (HTTP ${res.status}): ${sanitizeErrorText(text, [apiKey]).slice(0, 400)}`,
    );
  }
  const payload = parseUpstreamJson(text, "LLM_INVALID_JSON") as {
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
  return normalizeLlmOutput(extractJsonObject(textBlock));
}
