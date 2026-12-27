import type {
  FetchLike,
  ProviderAdapter,
  ProviderCompletionRequest,
  ProviderCompletionResponse,
} from "../types.js";
import { normalizeChatMessages, postProviderJson } from "./normalize.js";

export const OPENROUTER_DEFAULT_URL = "https://openrouter.ai/api/v1/chat/completions";
export const OPENROUTER_DEFAULT_MAX_TOKENS = 4096;
export const OPENROUTER_MIN_MAX_TOKENS = 2048;

export interface OpenRouterAdapterOptions {
  apiKey: string;
  baseUrl?: string | undefined;
  appReferer?: string | undefined;
  appTitle?: string | undefined;
  fetchImpl?: FetchLike | undefined;
}

interface OpenRouterResponseBody {
  model?: string;
  choices?: Array<{
    message?: { content?: string | Array<{ type?: string; text?: string }> };
    finish_reason?: string | null;
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    prompt_tokens_details?: { cached_tokens?: number };
  };
}

export class OpenRouterAdapter implements ProviderAdapter {
  public readonly vendor = "openrouter" as const;
  constructor(private readonly options: OpenRouterAdapterOptions) {}

  public async complete(request: ProviderCompletionRequest): Promise<ProviderCompletionResponse> {
    const systemText = [request.system, request.cachePrefix]
      .filter((s): s is string => typeof s === "string" && s.trim().length > 0)
      .join("\n\n");

    const messages: Array<{ role: "system" | "user" | "assistant"; content: string }> = [
      ...(systemText ? [{ role: "system" as const, content: systemText }] : []),
      ...normalizeChatMessages(request.messages),
    ];

    const baseBody: Record<string, unknown> = {
      model: request.model,
      messages,
      max_tokens: Math.max(
        request.maxTokens ?? OPENROUTER_DEFAULT_MAX_TOKENS,
        OPENROUTER_MIN_MAX_TOKENS,
      ),
      ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
    };

    const data = await postProviderJson<OpenRouterResponseBody>({
      provider: "openrouter",
      url: this.options.baseUrl ?? OPENROUTER_DEFAULT_URL,
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${this.options.apiKey}`,
        "HTTP-Referer": this.options.appReferer ?? "https://curricula.example.com",
        "X-Title": this.options.appTitle ?? "Curricula Learning App",
      },
      body: request.jsonMode ? { ...baseBody, response_format: { type: "json_object" } } : baseBody,
      fallbackBody: () => (request.jsonMode ? baseBody : null),
      signal: request.signal,
      fetchImpl: this.options.fetchImpl,
    });

    const choice = data.choices?.[0];
    const rawContent = choice?.message?.content;
    const text =
      typeof rawContent === "string"
        ? rawContent.trim()
        : Array.isArray(rawContent)
          ? rawContent
              .filter(
                (p): p is { type?: string; text: string } =>
                  (p.type === undefined || p.type === "text") && typeof p.text === "string",
              )
              .map((p) => p.text)
              .join("\n")
              .trim()
          : "";

    return {
      text,
      usage: {
        input_tokens: data.usage?.prompt_tokens ?? 0,
        cached_input_tokens: data.usage?.prompt_tokens_details?.cached_tokens ?? 0,
        output_tokens: data.usage?.completion_tokens ?? 0,
      },
      provider: "openrouter",
      model: data.model ?? request.model,
      stopReason: choice?.finish_reason ?? null,
      raw: data,
    };
  }
}
