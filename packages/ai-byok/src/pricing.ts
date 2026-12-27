import type { ByokVendor } from "@curricula/core";
import { MODEL_CATALOG } from "./catalog.js";
import type { ModelPricing, PricingTable, TokenUsage } from "./types.js";

const LEGACY_PRICING: Readonly<PricingTable> = {
  "claude-sonnet-5": { inputPer1M: 2.0, cachedInputPer1M: 0.2, outputPer1M: 10.0 },
  "claude-opus-5": { inputPer1M: 5.0, cachedInputPer1M: 0.5, outputPer1M: 25.0 },
  "claude-sonnet-4-5": { inputPer1M: 3.0, cachedInputPer1M: 0.3, outputPer1M: 15.0 },
  "claude-opus-4-5": { inputPer1M: 15.0, cachedInputPer1M: 1.5, outputPer1M: 75.0 },
  "claude-haiku-4-5": { inputPer1M: 1.0, cachedInputPer1M: 0.1, outputPer1M: 5.0 },
  "gemini-2.5-flash": { inputPer1M: 0.15, cachedInputPer1M: 0.0375, outputPer1M: 0.6 },
  "gemini-2.5-pro": { inputPer1M: 1.25, cachedInputPer1M: 0.3125, outputPer1M: 10.0 },
};

/** Verified December 2026 USD-per-1M-token rates derived from MODEL_CATALOG + legacy entries. */
export const DEFAULT_PRICING_TABLE: Readonly<PricingTable> = Object.fromEntries([
  ...Object.values(MODEL_CATALOG)
    .flat()
    .map(
      (entry) =>
        [
          entry.id,
          {
            inputPer1M: entry.inputPer1M,
            cachedInputPer1M: entry.cachedInputPer1M,
            outputPer1M: entry.outputPer1M,
          },
        ] as const,
    ),
  ...Object.entries(LEGACY_PRICING),
]);

const VENDOR_FALLBACK: Readonly<Record<ByokVendor, ModelPricing>> = {
  anthropic: { inputPer1M: 2.0, cachedInputPer1M: 0.1, outputPer1M: 10.0 },
  gemini: { inputPer1M: 1.5, cachedInputPer1M: 0.075, outputPer1M: 7.5 },
  openrouter: { inputPer1M: 2.0, cachedInputPer1M: 0.1, outputPer1M: 10.0 },
};

const FAMILY_FALLBACKS: ReadonlyArray<readonly [string, string]> = [
  ["fable", "claude-fable-5-2"],
  ["haiku", "claude-haiku-5-5"],
  ["opus", "claude-opus-5-5"],
  ["sonnet", "claude-sonnet-5-5"],
  ["carbon", "gemini-4-carbon"],
  ["neon", "gemini-4-neon"],
  ["hydrogen", "gemini-4-hydrogen"],
  ["flash-lite", "gemini-3.5-flash-lite"],
  ["flash", "gemini-3.8-flash"],
];

function matchesVersionedPrefix(candidate: string, key: string): boolean {
  if (candidate === key) return true;
  if (!candidate.startsWith(key)) return false;
  const rest = candidate.slice(key.length);
  return /^[-._]/.test(rest) && !/^-\d(?:\b|$)/.test(rest);
}

/** Resolves USD-per-1M pricing with OpenRouter prefix stripping and dot/hyphen normalization. */
export function getModelPricing(
  provider: ByokVendor,
  model: string,
  overrides?: PricingTable,
): ModelPricing {
  const table: PricingTable = overrides
    ? { ...DEFAULT_PRICING_TABLE, ...overrides }
    : DEFAULT_PRICING_TABLE;

  const raw = model.trim();
  const norm = raw
    .toLowerCase()
    .replace(/^models\//, "")
    .replace(/:[\w-]+$/, "");
  const bare = norm.includes("/") ? norm.slice(norm.indexOf("/") + 1) : norm;
  const hyphNorm = norm.replace(/(\d+)\.(\d+)/g, "$1-$2");
  const hyphBare = bare.replace(/(\d+)\.(\d+)/g, "$1-$2");
  const dotBare = bare.replace(/(\d+)-(\d+)/g, "$1.$2");

  const candidates = [raw, norm, hyphNorm, bare, hyphBare, dotBare];
  for (const c of candidates) {
    const exact = table[c];
    if (exact) return exact;
  }

  for (const key of Object.keys(table).sort((a, b) => b.length - a.length)) {
    const entry = table[key];
    if (entry && candidates.slice(1).some((c) => matchesVersionedPrefix(c, key.toLowerCase()))) {
      return entry;
    }
  }

  for (const [needle, fallbackKey] of FAMILY_FALLBACKS) {
    const entry = DEFAULT_PRICING_TABLE[fallbackKey];
    if (bare.includes(needle) && entry) return entry;
  }
  if (bare.includes("gemini") && bare.includes("pro")) {
    const entry = DEFAULT_PRICING_TABLE["gemini-4-neon"];
    if (entry) return entry;
  }
  return VENDOR_FALLBACK[provider];
}

/** Estimates USD cost for one completion (`input_tokens` includes `cached_input_tokens`). */
export function estimateCostUsd(
  provider: ByokVendor,
  model: string,
  usage: Partial<TokenUsage>,
  overrides?: PricingTable,
): number {
  const pricing = getModelPricing(provider, model, overrides);
  const totalIn = Math.max(0, usage.input_tokens ?? 0);
  const cachedIn = Math.min(totalIn, Math.max(0, usage.cached_input_tokens ?? 0));
  const out = Math.max(0, usage.output_tokens ?? 0);
  const usd =
    ((totalIn - cachedIn) * pricing.inputPer1M +
      cachedIn * pricing.cachedInputPer1M +
      out * pricing.outputPer1M) /
    1_000_000;
  return Number(usd.toFixed(6));
}

export function sumCostUsd(costs: readonly number[]): number {
  return Number(costs.reduce((acc, c) => acc + c, 0).toFixed(6));
}
