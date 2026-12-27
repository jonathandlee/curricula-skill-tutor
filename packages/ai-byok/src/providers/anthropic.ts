import type {
  FetchLike,
  ProviderAdapter,
  ProviderCompletionRequest,
  ProviderCompletionResponse,
} from "../types.js";
import { normalizeChatMessages, postProviderJson } from "./normalize.js";

export const ANTHROPIC_DEFAULT_URL = "https://api.anthropic.com/v1/messages";
export const ANTHROPIC_VERSION = "2023-06-01";
export const ANTHROPIC_DEFAULT_MAX_TOKENS = 4096;
export const ANTHROPIC_MIN_MAX_TOKENS = 2048;

export interface AnthropicAdapterOptions {
  apiKey: string;
  baseUrl?: string | undefined;
  fetchImpl?: FetchLike | undefined;
}

interface AnthropicResponseBody {
  content?: Array<{ type?: string; text?: string }>;
  stop_reason?: string | null;
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
    cache_read_input_tokens?: number;
    cache_creation_input_tokens?: number;
  };
}

export class AnthropicAdapter implements ProviderAdapter {
  public readonly vendor = "anthropic" as const;
  constructor(private readonly options: AnthropicAdapterOptions) {}

  public async complete(request: ProviderCompletionRequest): Promise<ProviderCompletionResponse> {
    const systemBlocks = [request.system, request.cachePrefix]
      .filter((s): s is string => typeof s === "string" && s.trim().length > 0)
      .map((text) => ({
        type: "text" as const,
        text,
        cache_control: { type: "ephemeral" as const },
      }));

    const baseBody: Record<string, unknown> = {
      model: request.model,
      max_tokens: Math.max(
        request.maxTokens ?? ANTHROPIC_DEFAULT_MAX_TOKENS,
        ANTHROPIC_MIN_MAX_TOKENS,
      ),
      messages: normalizeChatMessages(request.messages),
      ...(systemBlocks.length > 0 ? { system: systemBlocks } : {}),
    };
    const body =
      request.temperature !== undefined
        ? { ...baseBody, temperature: request.temperature }
        : baseBody;

    const data = await postProviderJson<AnthropicResponseBody>({
      provider: "anthropic",
      url: this.options.baseUrl ?? ANTHROPIC_DEFAULT_URL,
      headers: {
        "content-type": "application/json",
        "anthropic-version": ANTHROPIC_VERSION,
        "x-api-key": this.options.apiKey,
      },
      body,
      fallbackBody: (err) =>
        request.temperature !== undefined && /temperature/i.test(err) ? baseBody : null,
      signal: request.signal,
      fetchImpl: this.options.fetchImpl,
    });

    // Extract ONLY `type === "text"` blocks — strictly ignore `thinking` / `redacted_thinking`.
    const text = (data.content ?? [])
      .filter(
        (b): b is { type: "text"; text: string } => b.type === "text" && typeof b.text === "string",
      )
      .map((b) => b.text)
      .join("\n")
      .trim();

    const cacheRead = data.usage?.cache_read_input_tokens ?? 0;
    return {
      text,
      usage: {
        input_tokens:
          (data.usage?.input_tokens ?? 0) +
          cacheRead +
          (data.usage?.cache_creation_input_tokens ?? 0),
        cached_input_tokens: cacheRead,
        output_tokens: data.usage?.output_tokens ?? 0,
      },
      provider: "anthropic",
      model: request.model,
      stopReason: data.stop_reason ?? null,
      raw: data,
    };
  }
}
