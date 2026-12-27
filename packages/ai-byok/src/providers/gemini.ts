import type {
  FetchLike,
  ProviderAdapter,
  ProviderCompletionRequest,
  ProviderCompletionResponse,
} from "../types.js";
import { normalizeChatMessages, postProviderJson } from "./normalize.js";

export const GEMINI_API_BASE_URL = "https://generativelanguage.googleapis.com/v1beta/models";
export const GEMINI_DEFAULT_MAX_OUTPUT_TOKENS = 4096;
export const GEMINI_MIN_MAX_OUTPUT_TOKENS = 2048;

export interface GeminiAdapterOptions {
  apiKey: string;
  baseUrl?: string | undefined;
  fetchImpl?: FetchLike | undefined;
}

interface GeminiResponseBody {
  candidates?: Array<{
    content?: { parts?: Array<{ text?: string; thought?: boolean }> };
    finishReason?: string;
  }>;
  usageMetadata?: {
    promptTokenCount?: number;
    cachedContentTokenCount?: number;
    candidatesTokenCount?: number;
    thoughtsTokenCount?: number;
  };
}

export class GeminiAdapter implements ProviderAdapter {
  public readonly vendor = "gemini" as const;
  constructor(private readonly options: GeminiAdapterOptions) {}

  public async complete(request: ProviderCompletionRequest): Promise<ProviderCompletionResponse> {
    const baseUrl = (this.options.baseUrl ?? GEMINI_API_BASE_URL).replace(/\/+$/, "");
    const cleanModel = request.model.replace(/^models\//, "");
    const systemParts = [request.system, request.cachePrefix]
      .filter((s): s is string => typeof s === "string" && s.trim().length > 0)
      .map((text) => ({ text }));

    // Shared normalizer guarantees strict `[user, model, user, ...]` alternation (R11).
    const contents = normalizeChatMessages(request.messages).map((m) => ({
      role: m.role === "assistant" ? ("model" as const) : ("user" as const),
      parts: [{ text: m.content }],
    }));

    const buildBody = (withSchema: boolean): Record<string, unknown> => {
      const generationConfig: Record<string, unknown> = {
        maxOutputTokens: Math.max(
          request.maxTokens ?? GEMINI_DEFAULT_MAX_OUTPUT_TOKENS,
          GEMINI_MIN_MAX_OUTPUT_TOKENS,
        ),
        ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
        ...(request.jsonMode ? { responseMimeType: "application/json" } : {}),
        ...(request.jsonMode && withSchema && request.jsonSchema
          ? { responseJsonSchema: request.jsonSchema }
          : {}),
      };
      return {
        contents,
        generationConfig,
        ...(systemParts.length > 0 ? { systemInstruction: { parts: systemParts } } : {}),
      };
    };

    const data = await postProviderJson<GeminiResponseBody>({
      provider: "gemini",
      url: `${baseUrl}/${encodeURIComponent(cleanModel)}:generateContent`,
      headers: { "content-type": "application/json", "x-goog-api-key": this.options.apiKey },
      body: buildBody(true),
      fallbackBody: (err) =>
        request.jsonMode && request.jsonSchema && /schema|responseJsonSchema/i.test(err)
          ? buildBody(false)
          : null,
      signal: request.signal,
      fetchImpl: this.options.fetchImpl,
    });

    const candidate = data.candidates?.[0];
    // Strictly ignore Gemini 4 `thought: true` reasoning parts.
    const text = (candidate?.content?.parts ?? [])
      .filter(
        (p): p is { text: string; thought?: boolean } =>
          p.thought !== true && typeof p.text === "string",
      )
      .map((p) => p.text)
      .join("\n")
      .trim();

    const meta = data.usageMetadata;
    return {
      text,
      usage: {
        input_tokens: meta?.promptTokenCount ?? 0,
        cached_input_tokens: meta?.cachedContentTokenCount ?? 0,
        output_tokens: (meta?.candidatesTokenCount ?? 0) + (meta?.thoughtsTokenCount ?? 0),
      },
      provider: "gemini",
      model: cleanModel,
      stopReason: candidate?.finishReason ?? null,
      raw: data,
    };
  }
}
