import type { ByokVendor, ModelRole } from "@curricula/core";

export type ChatRole = "user" | "assistant";
export interface ChatMessage {
  role: ChatRole;
  content: string;
}
export interface TokenUsage {
  input_tokens: number;
  cached_input_tokens: number;
  output_tokens: number;
}
export interface ModelPricing {
  inputPer1M: number;
  cachedInputPer1M: number;
  outputPer1M: number;
}
export type PricingTable = Record<string, ModelPricing>;
export type ByokApiKeys = Partial<Record<ByokVendor, string | null | undefined>>;
export type FetchLike = typeof fetch;

export interface ProviderCompletionRequest {
  model: string;
  system?: string | undefined;
  cachePrefix?: string | undefined;
  messages: readonly ChatMessage[];
  maxTokens?: number | undefined;
  temperature?: number | undefined;
  jsonMode?: boolean | undefined;
  jsonSchema?: Record<string, unknown> | undefined;
  schemaName?: string | undefined;
  signal?: AbortSignal | undefined;
}
export interface ProviderCompletionResponse {
  text: string;
  usage: TokenUsage;
  provider: ByokVendor;
  model: string;
  stopReason: string | null;
  raw?: unknown;
}
export interface ProviderAdapter {
  readonly vendor: ByokVendor;
  complete(request: ProviderCompletionRequest): Promise<ProviderCompletionResponse>;
}
export interface ResolvedRoleRoute {
  role: ModelRole;
  provider: ByokVendor;
  model: string;
  apiKey: string;
  fallbackApplied: boolean;
}
export interface AiCallUsage {
  role: ModelRole;
  provider: ByokVendor;
  model: string;
  usage: TokenUsage;
  costUsd: number;
  label?: string | undefined;
}

const SECRET_PATTERNS: readonly RegExp[] = [
  /\bsk-ant-[A-Za-z0-9_-]{8,}\b/g,
  /\bsk-or-v1-[A-Za-z0-9_-]{8,}\b/g,
  /\bsk-[A-Za-z0-9_-]{12,}\b/g,
  /\bAIza[0-9A-Za-z_-]{16,}\b/g,
  /(Bearer\s+)[A-Za-z0-9._~+/-]{10,}=*/gi,
  /((?:x-api-key|x-goog-api-key|api[_-]?key)["'\s:=]+)[A-Za-z0-9._-]{8,}/gi,
];

/** Scrubs provider API keys and bearer tokens from diagnostic text before logging or throwing. */
export function redactSecrets(input: string): string {
  let out = input;
  for (const pattern of SECRET_PATTERNS) {
    out = out.replace(pattern, (_match, prefix: string | undefined) =>
      typeof prefix === "string" ? `${prefix}[REDACTED]` : "[REDACTED]",
    );
  }
  return out;
}

export class UnsupportedProviderError extends Error {
  public readonly provider: string;
  constructor(provider: string) {
    super(
      `Unsupported AI provider "${provider}". Supported providers: anthropic, gemini, openrouter.`,
    );
    this.name = "UnsupportedProviderError";
    this.provider = provider;
  }
}

export class MissingApiKeyError extends Error {
  public readonly role: ModelRole | undefined;
  public readonly provider: ByokVendor | undefined;
  constructor(role?: ModelRole, provider?: ByokVendor) {
    const target = provider
      ? `provider "${provider}"`
      : role
        ? `role "${role}"`
        : "any supported provider";
    super(`No API key configured for ${target}. Add an Anthropic, Gemini, or OpenRouter key.`);
    this.name = "MissingApiKeyError";
    this.role = role;
    this.provider = provider;
  }
}

export class ProviderHttpError extends Error {
  public readonly provider: ByokVendor;
  public readonly status: number;
  public readonly bodySnippet: string;
  constructor(provider: ByokVendor, status: number, rawBody: string) {
    const safe = redactSecrets(rawBody).replace(/\s+/g, " ").trim().slice(0, 400);
    super(`${provider} API request failed with HTTP ${status}${safe ? `: ${safe}` : ""}`);
    this.name = "ProviderHttpError";
    this.provider = provider;
    this.status = status;
    this.bodySnippet = safe;
  }
}

export class StructuredOutputError extends Error {
  public readonly provider: ByokVendor;
  public readonly model: string;
  public readonly attempts: number;
  public readonly issues: string[];
  public readonly rawSnippet: string;
  constructor(
    provider: ByokVendor,
    model: string,
    attempts: number,
    issues: string[],
    rawText: string,
  ) {
    const safeRaw = redactSecrets(rawText).replace(/\s+/g, " ").trim().slice(0, 300);
    super(
      `Structured output failed after ${attempts} attempt(s) on ${provider}/${model}: ${issues.slice(0, 4).join("; ")}`,
    );
    this.name = "StructuredOutputError";
    this.provider = provider;
    this.model = model;
    this.attempts = attempts;
    this.issues = issues;
    this.rawSnippet = safeRaw;
  }
}
