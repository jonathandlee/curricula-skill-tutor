import { assertSupportedVendor } from "../catalog.js";
import type { FetchLike, ProviderAdapter } from "../types.js";
import { AnthropicAdapter } from "./anthropic.js";
import { GeminiAdapter } from "./gemini.js";
import { OpenRouterAdapter } from "./openrouter.js";

export * from "./anthropic.js";
export * from "./gemini.js";
export * from "./normalize.js";
export * from "./openrouter.js";

export interface CreateProviderAdapterOptions {
  baseUrl?: string | undefined;
  fetchImpl?: FetchLike | undefined;
  appReferer?: string | undefined;
  appTitle?: string | undefined;
}

export function createProviderAdapter(
  provider: string,
  apiKey: string,
  options: CreateProviderAdapterOptions = {},
): ProviderAdapter {
  const vendor = assertSupportedVendor(provider);
  switch (vendor) {
    case "anthropic":
      return new AnthropicAdapter({
        apiKey,
        baseUrl: options.baseUrl,
        fetchImpl: options.fetchImpl,
      });
    case "gemini":
      return new GeminiAdapter({
        apiKey,
        baseUrl: options.baseUrl,
        fetchImpl: options.fetchImpl,
      });
    case "openrouter":
      return new OpenRouterAdapter({
        apiKey,
        baseUrl: options.baseUrl,
        appReferer: options.appReferer,
        appTitle: options.appTitle,
        fetchImpl: options.fetchImpl,
      });
  }
}
