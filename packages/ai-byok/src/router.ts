import type {
  ByokVendor,
  ModelRole,
  ModelRoutingPreferences,
  RoleRouteConfig,
} from "@curricula/core";
import type { z } from "zod";
import {
  assertSupportedVendor,
  DEFAULT_MODELS_BY_VENDOR,
  isSupportedVendor,
  migrateModelId,
} from "./catalog.js";
import {
  buildCompactSchemaHint,
  extractJsonFromText,
  formatZodIssues,
  toCleanJsonSchema,
} from "./json.js";
import { estimateCostUsd, sumCostUsd } from "./pricing.js";
import { createProviderAdapter } from "./providers/index.js";
import {
  type AiCallUsage,
  type ChatMessage,
  type FetchLike,
  MissingApiKeyError,
  type PricingTable,
  type ProviderAdapter,
  type ResolvedRoleRoute,
  StructuredOutputError,
  type TokenUsage,
  UnsupportedProviderError,
} from "./types.js";

export type RawApiKeys = Record<string, string | null | undefined>;
export interface AiRouterOptions {
  apiKeys: RawApiKeys;
  preferences?: Partial<ModelRoutingPreferences> | undefined;
  pricingOverrides?: PricingTable | undefined;
  fetchImpl?: FetchLike | undefined;
  baseUrls?: Partial<Record<ByokVendor, string>> | undefined;
  onUsage?: ((usage: AiCallUsage) => void) | undefined;
}
export interface GenerateTextOptions {
  role: ModelRole;
  system?: string | undefined;
  cachePrefix?: string | undefined;
  messages: readonly ChatMessage[];
  maxTokens?: number | undefined;
  temperature?: number | undefined;
  signal?: AbortSignal | undefined;
  label?: string | undefined;
}
export interface AiResultMeta {
  provider: ByokVendor;
  model: string;
  fallbackApplied: boolean;
  usage: TokenUsage;
  costUsd: number;
}
export interface GenerateTextResult extends AiResultMeta {
  text: string;
  stopReason: string | null;
}
export interface GenerateStructuredOptions<T> extends GenerateTextOptions {
  schema: z.ZodType<T>;
  schemaName: string;
  schemaHint?: string | undefined;
  maxRetries?: number | undefined;
}
export interface GenerateStructuredResult<T> extends AiResultMeta {
  data: T;
  attempts: number;
}

const r = (provider: ByokVendor, model: string): RoleRouteConfig => ({ provider, model });

function validateKeys(rawKeys?: RawApiKeys): Partial<Record<ByokVendor, string>> {
  const clean: Partial<Record<ByokVendor, string>> = {};
  if (!rawKeys) return clean;
  for (const [vendor, val] of Object.entries(rawKeys)) {
    const trimmed = typeof val === "string" ? val.trim() : "";
    if (!isSupportedVendor(vendor)) {
      if (trimmed.length > 0 || val !== undefined) throw new UnsupportedProviderError(vendor);
      continue;
    }
    if (trimmed.length > 0) clean[vendor] = trimmed;
  }
  return clean;
}

function validatePrefs(prefs?: Partial<ModelRoutingPreferences>): void {
  if (!prefs) return;
  for (const pref of Object.values(prefs)) if (pref) assertSupportedVendor(pref.provider);
}

/** Infers underlying model family (`anthropic`, `google`, etc.) for cross-model critic checks. */
export function inferModelFamily(provider: ByokVendor, model: string): string {
  if (provider === "anthropic") return "anthropic";
  if (provider === "gemini") return "google";
  const lower = model.trim().toLowerCase();
  const slash = lower.indexOf("/");
  if (slash > 0) return lower.slice(0, slash);
  if (lower.includes("claude")) return "anthropic";
  return lower.includes("gemini") ? "google" : lower || "openrouter";
}

/** Returns true when Tutor and Critic run on distinct model families (even on 1 OpenRouter key). */
export function isCrossModelPair(tutor: RoleRouteConfig, critic: RoleRouteConfig): boolean {
  return (
    inferModelFamily(tutor.provider, tutor.model) !==
    inferModelFamily(critic.provider, critic.model)
  );
}

/** Builds Option B smart default routes for `tutor`, `critic`, and `generator` (R12). */
export function buildDefaultModelRoutes(keys?: RawApiKeys): ModelRoutingPreferences {
  const c = validateKeys(keys);
  const anthStd = r("anthropic", DEFAULT_MODELS_BY_VENDOR.anthropic.standard);
  const anthStr = r("anthropic", DEFAULT_MODELS_BY_VENDOR.anthropic.strong);
  const gemStd = r("gemini", DEFAULT_MODELS_BY_VENDOR.gemini.standard);
  const gemStr = r("gemini", DEFAULT_MODELS_BY_VENDOR.gemini.strong);
  const orAnth = r("openrouter", "anthropic/claude-sonnet-5.5");
  const orGem = r("openrouter", "google/gemini-4-neon");

  if (c.anthropic && c.gemini) return { tutor: anthStd, critic: gemStr, generator: anthStd };
  if (c.anthropic && c.openrouter) return { tutor: anthStd, critic: orGem, generator: anthStd };
  if (c.gemini && c.openrouter) return { tutor: gemStd, critic: orAnth, generator: gemStd };
  if (c.openrouter) return { tutor: orAnth, critic: orGem, generator: orAnth };
  if (c.anthropic) return { tutor: anthStd, critic: anthStr, generator: anthStd };
  if (c.gemini) return { tutor: gemStd, critic: gemStr, generator: gemStd };
  return { tutor: anthStd, critic: gemStr, generator: anthStd };
}

function pickCrossFamilyCritic(
  tutorRoute: RoleRouteConfig,
  keys: Partial<Record<ByokVendor, string>>,
): RoleRouteConfig {
  const family = inferModelFamily(tutorRoute.provider, tutorRoute.model);
  if (family !== "google" && keys.gemini)
    return r("gemini", DEFAULT_MODELS_BY_VENDOR.gemini.strong);
  if (family !== "anthropic" && keys.anthropic)
    return r("anthropic", DEFAULT_MODELS_BY_VENDOR.anthropic.standard);
  if (keys.openrouter) {
    return r(
      "openrouter",
      family === "google" ? "anthropic/claude-sonnet-5.5" : "google/gemini-4-neon",
    );
  }
  return buildDefaultModelRoutes(keys).critic;
}

/** Resolves provider, migrated model ID, and API key for a role; rejects unsupported providers (R12). */
export function resolveRoleRoute(
  role: ModelRole,
  keys: RawApiKeys,
  preferences?: Partial<ModelRoutingPreferences>,
): ResolvedRoleRoute {
  const cleanKeys = validateKeys(keys);
  validatePrefs(preferences);
  if (!cleanKeys.anthropic && !cleanKeys.gemini && !cleanKeys.openrouter) {
    throw new MissingApiKeyError(role);
  }
  const pref = preferences?.[role];
  if (pref) {
    const provider = assertSupportedVendor(pref.provider);
    const apiKey = cleanKeys[provider];
    if (apiKey) {
      const model =
        migrateModelId(provider, pref.model) || DEFAULT_MODELS_BY_VENDOR[provider].standard;
      return { role, provider, model, apiKey, fallbackApplied: false };
    }
  }
  const chosen =
    role === "critic"
      ? pickCrossFamilyCritic(resolveRoleRoute("tutor", cleanKeys, preferences), cleanKeys)
      : buildDefaultModelRoutes(cleanKeys)[role];
  const apiKey = cleanKeys[chosen.provider];
  if (!apiKey) throw new MissingApiKeyError(role, chosen.provider);
  return {
    role,
    provider: chosen.provider,
    model: chosen.model,
    apiKey,
    fallbackApplied: Boolean(pref),
  };
}

export class AiRouter {
  private readonly apiKeys: Partial<Record<ByokVendor, string>>;
  private readonly adapters = new Map<ByokVendor, ProviderAdapter>();

  constructor(private readonly options: AiRouterOptions) {
    this.apiKeys = validateKeys(options.apiKeys);
    validatePrefs(options.preferences);
  }

  public resolveRoute(role: ModelRole): ResolvedRoleRoute {
    return resolveRoleRoute(role, this.apiKeys, this.options.preferences);
  }

  public isCrossModelCritic(): boolean {
    return isCrossModelPair(this.resolveRoute("tutor"), this.resolveRoute("critic"));
  }

  private getAdapter(route: ResolvedRoleRoute): ProviderAdapter {
    const cached = this.adapters.get(route.provider);
    if (cached) return cached;
    const created = createProviderAdapter(route.provider, route.apiKey, {
      baseUrl: this.options.baseUrls?.[route.provider],
      fetchImpl: this.options.fetchImpl,
    });
    this.adapters.set(route.provider, created);
    return created;
  }

  private trackCost(route: ResolvedRoleRoute, usage: TokenUsage, label?: string): number {
    const costUsd = estimateCostUsd(
      route.provider,
      route.model,
      usage,
      this.options.pricingOverrides,
    );
    this.options.onUsage?.({
      role: route.role,
      provider: route.provider,
      model: route.model,
      usage,
      costUsd,
      label,
    });
    return costUsd;
  }

  public async generateText(opts: GenerateTextOptions): Promise<GenerateTextResult> {
    const route = this.resolveRoute(opts.role);
    const res = await this.getAdapter(route).complete({
      model: route.model,
      system: opts.system,
      cachePrefix: opts.cachePrefix,
      messages: opts.messages,
      maxTokens: opts.maxTokens,
      temperature: opts.temperature,
      signal: opts.signal,
    });
    const costUsd = this.trackCost(route, res.usage, opts.label);
    return {
      text: res.text,
      provider: route.provider,
      model: route.model,
      fallbackApplied: route.fallbackApplied,
      usage: res.usage,
      costUsd,
      stopReason: res.stopReason,
    };
  }

  public async generateStructured<T>(
    opts: GenerateStructuredOptions<T>,
  ): Promise<GenerateStructuredResult<T>> {
    const route = this.resolveRoute(opts.role);
    const adapter = this.getAdapter(route);
    const maxRetries = Math.max(0, opts.maxRetries ?? 2);
    const cleanSchema = toCleanJsonSchema(opts.schema);

    // Fix Bug 1.2.2: Gemini gets native `responseJsonSchema`; Anthropic/OpenRouter get compact <=1,200-char hint.
    const baseSys = opts.system?.trim() ?? "";
    const jsonGuidance =
      route.provider === "gemini"
        ? "Return ONLY valid JSON matching the requested schema."
        : `Return ONLY a single valid JSON object matching this TypeScript shape:\n${buildCompactSchemaHint(opts.schema, opts.schemaHint)}`;
    const effectiveSystem = baseSys ? `${baseSys}\n\n${jsonGuidance}` : jsonGuidance;

    const workingMessages: ChatMessage[] = opts.messages.map((m) => ({ ...m }));
    const totalUsage: TokenUsage = { input_tokens: 0, cached_input_tokens: 0, output_tokens: 0 };
    const costs: number[] = [];
    let lastIssues: string[] = [];
    let lastRaw = "";

    for (let attempt = 1; attempt <= maxRetries + 1; attempt++) {
      const res = await adapter.complete({
        model: route.model,
        system: effectiveSystem,
        cachePrefix: opts.cachePrefix,
        messages: workingMessages,
        maxTokens: opts.maxTokens,
        temperature: opts.temperature,
        jsonMode: true,
        jsonSchema: route.provider === "gemini" ? (cleanSchema ?? undefined) : undefined,
        schemaName: opts.schemaName,
        signal: opts.signal,
      });

      costs.push(this.trackCost(route, res.usage, opts.label ?? opts.schemaName));
      totalUsage.input_tokens += res.usage.input_tokens;
      totalUsage.cached_input_tokens += res.usage.cached_input_tokens;
      totalUsage.output_tokens += res.usage.output_tokens;
      lastRaw = res.text;

      try {
        const parsed: unknown = JSON.parse(extractJsonFromText(res.text));
        const validated = opts.schema.safeParse(parsed);
        if (validated.success) {
          return {
            data: validated.data,
            provider: route.provider,
            model: route.model,
            fallbackApplied: route.fallbackApplied,
            usage: totalUsage,
            costUsd: sumCostUsd(costs),
            attempts: attempt,
          };
        }
        lastIssues = formatZodIssues(validated.error);
      } catch (err) {
        lastIssues = [`JSON parse error: ${err instanceof Error ? err.message : "Invalid JSON"}`];
      }

      if (attempt <= maxRetries) {
        workingMessages.push({ role: "assistant", content: res.text.slice(0, 4000) || "(empty)" });
        workingMessages.push({
          role: "user",
          content: `Previous JSON failed validation:\n${lastIssues.map((i) => `- ${i}`).join("\n")}\nReturn ONLY the corrected valid JSON object.`,
        });
      }
    }

    throw new StructuredOutputError(
      route.provider,
      route.model,
      maxRetries + 1,
      lastIssues,
      lastRaw,
    );
  }
}

export function createAiRouter(options: AiRouterOptions): AiRouter {
  return new AiRouter(options);
}
