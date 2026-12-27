import type { ByokVendor, ModelRole } from "@curricula/core";

export interface ModelOption {
  readonly id: string;
  readonly label: string;
  readonly note: string;
}

export interface VendorMeta {
  readonly id: ByokVendor;
  readonly label: string;
  readonly placeholder: string;
  readonly helpUrl: string;
}

export const VENDORS: readonly VendorMeta[] = [
  {
    id: "anthropic",
    label: "Anthropic",
    placeholder: "sk-ant-...",
    helpUrl: "https://console.anthropic.com/",
  },
  {
    id: "gemini",
    label: "Google Gemini",
    placeholder: "AIza...",
    helpUrl: "https://aistudio.google.com/apikey",
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    placeholder: "sk-or-...",
    helpUrl: "https://openrouter.ai/keys",
  },
];

/** Verified December 2026 model catalog across Anthropic, Google Gemini, and OpenRouter. */
export const MODEL_OPTIONS_BY_VENDOR: Readonly<Record<ByokVendor, readonly ModelOption[]>> = {
  anthropic: [
    { id: "claude-haiku-5-5", label: "Claude Haiku 5.5", note: "Fast & economical" },
    { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5", note: "Balanced default" },
    { id: "claude-opus-5-5", label: "Claude Opus 5.5", note: "Deep reasoning" },
    { id: "claude-fable-5-2", label: "Claude Fable 5.2", note: "Frontier reasoning" },
  ],
  gemini: [
    { id: "gemini-3.5-flash-lite", label: "Gemini 3.5 Flash-Lite", note: "Ultra-fast" },
    { id: "gemini-3.8-flash", label: "Gemini 3.8 Flash", note: "Fast & crisp" },
    { id: "gemini-4-hydrogen", label: "Gemini 4 Hydrogen", note: "Balanced default" },
    { id: "gemini-4-neon", label: "Gemini 4 Neon", note: "Strong critic & reasoning" },
    { id: "gemini-4-carbon", label: "Gemini 4 Carbon", note: "Frontier reasoning" },
  ],
  openrouter: [
    { id: "anthropic/claude-haiku-5.5", label: "Claude Haiku 5.5 (OR)", note: "Fast & economical" },
    {
      id: "anthropic/claude-sonnet-5.5",
      label: "Claude Sonnet 5.5 (OR)",
      note: "Balanced default",
    },
    { id: "anthropic/claude-opus-5.5", label: "Claude Opus 5.5 (OR)", note: "Deep reasoning" },
    { id: "anthropic/claude-fable-5.2", label: "Claude Fable 5.2 (OR)", note: "Frontier" },
    { id: "google/gemini-3.5-flash-lite", label: "Gemini 3.5 Flash-Lite (OR)", note: "Ultra-fast" },
    { id: "google/gemini-3.8-flash", label: "Gemini 3.8 Flash (OR)", note: "Fast" },
    { id: "google/gemini-4-hydrogen", label: "Gemini 4 Hydrogen (OR)", note: "Balanced Gemini 4" },
    { id: "google/gemini-4-neon", label: "Gemini 4 Neon (OR)", note: "Strong Gemini 4" },
    { id: "google/gemini-4-carbon", label: "Gemini 4 Carbon (OR)", note: "Frontier Gemini 4" },
  ],
};

export function defaultModelForVendor(vendor: ByokVendor, role: ModelRole): string {
  switch (vendor) {
    case "anthropic":
      return role === "critic" ? "claude-opus-5-5" : "claude-sonnet-5-5";
    case "gemini":
      return role === "critic" ? "gemini-4-neon" : "gemini-4-hydrogen";
    case "openrouter":
      return role === "critic" ? "google/gemini-4-neon" : "anthropic/claude-sonnet-5.5";
  }
}

export function formatVendorLabel(vendor: ByokVendor): string {
  const match = VENDORS.find((v) => v.id === vendor);
  return match ? match.label : vendor;
}

export function formatModelLabel(vendor: ByokVendor, modelId: string): string {
  const options = MODEL_OPTIONS_BY_VENDOR[vendor];
  const match = options.find((opt) => opt.id === modelId);
  return match ? match.label : modelId;
}
