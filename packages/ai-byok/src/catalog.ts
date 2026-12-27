import type { ByokVendor, ModelRoutingPreferences } from "@curricula/core";
import { UnsupportedProviderError } from "./types.js";

export type CapabilitySlot = "fast_cheap" | "standard" | "strong";
export type ModelTierHint = CapabilitySlot | "frontier";

export interface ModelCatalogEntry {
  id: string;
  label: string;
  tierHint: ModelTierHint;
  inputPer1M: number;
  cachedInputPer1M: number;
  outputPer1M: number;
  notes?: string | undefined;
}

export const SUPPORTED_VENDORS: readonly ByokVendor[] = ["anthropic", "gemini", "openrouter"];

export function isSupportedVendor(value: unknown): value is ByokVendor {
  return value === "anthropic" || value === "gemini" || value === "openrouter";
}

export function assertSupportedVendor(value: unknown): ByokVendor {
  if (isSupportedVendor(value)) return value;
  throw new UnsupportedProviderError(typeof value === "string" ? value : String(value));
}

const m = (
  id: string,
  label: string,
  tierHint: ModelTierHint,
  inputPer1M: number,
  cachedInputPer1M: number,
  outputPer1M: number,
  notes?: string,
): ModelCatalogEntry => ({ id, label, tierHint, inputPer1M, cachedInputPer1M, outputPer1M, notes });

/** Verified December 2026 official model lineup (Anthropic, Google Gemini API, OpenRouter — NO OpenAI). */
export const MODEL_CATALOG: Readonly<Record<ByokVendor, readonly ModelCatalogEntry[]>> = {
  anthropic: [
    m("claude-haiku-5-5", "Claude Haiku 5.5", "fast_cheap", 0.1, 0.01, 0.5, "Fast & cheap default"),
    m("claude-sonnet-5-5", "Claude Sonnet 5.5", "standard", 2.0, 0.1, 10.0, "Standard default"),
    m("claude-opus-5-5", "Claude Opus 5.5", "strong", 4.0, 0.2, 20.0, "Strong · adaptive thinking"),
    m("claude-fable-5-2", "Claude Fable 5.2", "frontier", 8.0, 0.2, 40.0, "Frontier · thinking"),
  ],
  gemini: [
    m(
      "gemini-3.5-flash-lite",
      "Gemini 3.5 Flash-Lite",
      "fast_cheap",
      0.3,
      0.03,
      2.5,
      "Ultra-cheap",
    ),
    m("gemini-3.8-flash", "Gemini 3.8 Flash", "fast_cheap", 0.75, 0.075, 3.75, "Fast default"),
    m("gemini-4-hydrogen", "Gemini 4 Hydrogen", "standard", 1.5, 0.075, 7.5, "Standard default"),
    m("gemini-4-neon", "Gemini 4 Neon", "strong", 3.0, 0.15, 15.0, "Strong · adaptive thinking"),
    m("gemini-4-carbon", "Gemini 4 Carbon", "frontier", 4.0, 0.2, 20.0, "Frontier · thinking"),
  ],
  openrouter: [
    m(
      "anthropic/claude-haiku-5.5",
      "Claude Haiku 5.5",
      "fast_cheap",
      0.1,
      0.01,
      0.5,
      "Fast default",
    ),
    m("anthropic/claude-sonnet-5.5", "Claude Sonnet 5.5", "standard", 2.0, 0.1, 10.0, "Standard"),
    m(
      "anthropic/claude-opus-5.5",
      "Claude Opus 5.5",
      "strong",
      4.0,
      0.2,
      20.0,
      "Strong · thinking",
    ),
    m("anthropic/claude-fable-5.2", "Claude Fable 5.2", "frontier", 8.0, 0.2, 40.0, "Frontier"),
    m("google/gemini-3.5-flash-lite", "Gemini 3.5 Flash-Lite", "fast_cheap", 0.3, 0.03, 2.5),
    m("google/gemini-3.8-flash", "Gemini 3.8 Flash", "fast_cheap", 0.75, 0.075, 3.75),
    m("google/gemini-4-hydrogen", "Gemini 4 Hydrogen", "standard", 1.5, 0.075, 7.5),
    m("google/gemini-4-neon", "Gemini 4 Neon", "strong", 3.0, 0.15, 15.0, "Strong Gemini 4"),
    m("google/gemini-4-carbon", "Gemini 4 Carbon", "frontier", 4.0, 0.2, 20.0, "Frontier Gemini 4"),
  ],
};

export const DEFAULT_MODELS_BY_VENDOR: Readonly<
  Record<ByokVendor, Readonly<Record<CapabilitySlot, string>>>
> = {
  anthropic: {
    fast_cheap: "claude-haiku-5-5",
    standard: "claude-sonnet-5-5",
    strong: "claude-opus-5-5",
  },
  gemini: {
    fast_cheap: "gemini-3.8-flash",
    standard: "gemini-4-hydrogen",
    strong: "gemini-4-neon",
  },
  openrouter: {
    fast_cheap: "anthropic/claude-haiku-5.5",
    standard: "anthropic/claude-sonnet-5.5",
    strong: "anthropic/claude-opus-5.5",
  },
};

export const DEPRECATED_MODEL_MIGRATIONS: Readonly<Record<string, string>> = {
  "claude-sonnet-4-5": "claude-sonnet-5-5",
  "claude-opus-4-5": "claude-opus-5-5",
  "claude-haiku-4-5": "claude-haiku-5-5",
  "claude-sonnet-4": "claude-sonnet-5-5",
  "claude-opus-4": "claude-opus-5-5",
  "claude-3-7-sonnet": "claude-sonnet-5-5",
  "claude-3-5-sonnet": "claude-sonnet-5-5",
  "claude-3-5-haiku": "claude-haiku-5-5",
  "anthropic/claude-sonnet-4-5": "anthropic/claude-sonnet-5.5",
  "anthropic/claude-opus-4-5": "anthropic/claude-opus-5.5",
  "anthropic/claude-haiku-4-5": "anthropic/claude-haiku-5.5",
  "anthropic/claude-sonnet-4.5": "anthropic/claude-sonnet-5.5",
  "anthropic/claude-opus-4.5": "anthropic/claude-opus-5.5",
  "anthropic/claude-haiku-4.5": "anthropic/claude-haiku-5.5",
  "anthropic/claude-sonnet-4": "anthropic/claude-sonnet-5.5",
  "anthropic/claude-opus-4": "anthropic/claude-opus-5.5",
  "anthropic/claude-3.7-sonnet": "anthropic/claude-sonnet-5.5",
  "anthropic/claude-3.5-sonnet": "anthropic/claude-sonnet-5.5",
  "anthropic/claude-3.5-haiku": "anthropic/claude-haiku-5.5",
  "gemini-2.5-flash": "gemini-3.8-flash",
  "gemini-2.5-flash-lite": "gemini-3.5-flash-lite",
  "gemini-2.5-pro": "gemini-4-neon",
  "gemini-2.0-flash": "gemini-3.5-flash-lite",
  "gemini-1.5-pro": "gemini-4-neon",
  "gemini-1.5-flash": "gemini-3.8-flash",
  "google/gemini-2.5-flash": "google/gemini-3.8-flash",
  "google/gemini-2.5-flash-lite": "google/gemini-3.5-flash-lite",
  "google/gemini-2.5-pro": "google/gemini-4-neon",
  "google/gemini-2.0-flash": "google/gemini-3.5-flash-lite",
  "google/gemini-1.5-pro": "google/gemini-4-neon",
};

function alignForVendor(vendor: ByokVendor, migrated: string): string {
  if (vendor === "openrouter" && !migrated.includes("/")) {
    if (migrated.startsWith("claude-")) {
      return `anthropic/${migrated.replace(/(\d+)-(\d+)/g, "$1.$2")}`;
    }
    if (migrated.startsWith("gemini-")) return `google/${migrated}`;
  }
  if (vendor === "anthropic" && migrated.startsWith("anthropic/")) {
    return migrated.slice("anthropic/".length).replace(/(\d+)\.(\d+)/g, "$1-$2");
  }
  if (vendor === "gemini" && migrated.startsWith("google/")) {
    return migrated.slice("google/".length);
  }
  return migrated;
}

/** Upgrades retired/deprecated model IDs (including dated snapshots) while leaving active/custom IDs untouched. */
export function migrateModelId(vendor: ByokVendor, model: string): string {
  assertSupportedVendor(vendor);
  const trimmed = model.trim();
  if (!trimmed) return "";

  const lower = trimmed.toLowerCase();
  const clean = vendor === "gemini" ? lower.replace(/^models\//, "") : lower;
  const exact = DEPRECATED_MODEL_MIGRATIONS[clean];
  if (exact) return alignForVendor(vendor, exact);

  const withoutDate = clean.replace(/-\d{8}$/, "");
  if (withoutDate !== clean) {
    const dated = DEPRECATED_MODEL_MIGRATIONS[withoutDate];
    if (dated) return alignForVendor(vendor, dated);
  }

  if (vendor === "openrouter" && !withoutDate.includes("/")) {
    const mapped =
      DEPRECATED_MODEL_MIGRATIONS[`anthropic/${withoutDate}`] ??
      DEPRECATED_MODEL_MIGRATIONS[`google/${withoutDate}`];
    if (mapped) return mapped;
  }
  return trimmed;
}

/** Upgrades any retired model IDs inside Option B role routing preferences. */
export function migrateModelRoutingPreferences(
  prefs: ModelRoutingPreferences,
): ModelRoutingPreferences {
  const migrateRole = (route: ModelRoutingPreferences["tutor"]) => {
    const provider = assertSupportedVendor(route.provider);
    return {
      provider,
      model: migrateModelId(provider, route.model) || DEFAULT_MODELS_BY_VENDOR[provider].standard,
    };
  };
  return {
    tutor: migrateRole(prefs.tutor),
    critic: migrateRole(prefs.critic),
    generator: migrateRole(prefs.generator),
  };
}
