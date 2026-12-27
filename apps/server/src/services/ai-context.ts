import type { DatabaseSync } from "node:sqlite";
import { type AiRouter, createAiRouter, type FetchLike } from "@curricula/ai-byok";
import type { ByokVendor, UserPreferences } from "@curricula/core";
import type { Context } from "hono";
import { decryptApiKeys } from "../auth/crypto.js";
import type { AppEnv } from "../auth/middleware.js";
import type { ServerConfig } from "../config.js";
import { getOrInitUserPreferences } from "../db/repo.js";

const HEADER_TO_VENDOR: readonly (readonly [string, ByokVendor])[] = [
  ["X-Anthropic-Key", "anthropic"],
  ["X-Gemini-Key", "gemini"],
  ["X-OpenRouter-Key", "openrouter"],
];

/**
 * Builds a request-scoped `AiRouter` from the user's decrypted SQLite BYOK keys,
 * optional volatile header overrides (`X-Anthropic-Key`, `X-Gemini-Key`, `X-OpenRouter-Key`),
 * and persisted model routing preferences (R12, R21).
 * Registers every resolved key in `requestSecrets` so error responses always redact them.
 */
export function buildRequestAiRouter(
  c: Context<AppEnv>,
  db: DatabaseSync,
  config: ServerConfig,
  nowIso: string,
  aiFetch?: FetchLike,
): { router: AiRouter; preferences: UserPreferences } {
  const user = c.get("user");
  const stored = getOrInitUserPreferences(db, user.id, nowIso);
  const decrypted = decryptApiKeys(config.encryptionKey, user.id, stored.encryptedKeysJson);
  const mergedKeys: Partial<Record<ByokVendor, string>> = { ...decrypted };

  const requestSecrets = c.get("requestSecrets");
  for (const val of Object.values(decrypted)) {
    if (val) requestSecrets.push(val);
  }

  for (const [header, vendor] of HEADER_TO_VENDOR) {
    const override = c.req.header(header)?.trim();
    if (override) {
      mergedKeys[vendor] = override;
      requestSecrets.push(override);
    }
  }

  const router = createAiRouter({
    apiKeys: mergedKeys,
    preferences: stored.preferences.routes,
    fetchImpl: aiFetch,
  });

  return { router, preferences: stored.preferences };
}
