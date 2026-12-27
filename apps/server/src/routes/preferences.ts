import type { DatabaseSync } from "node:sqlite";
import { migrateModelRoutingPreferences } from "@curricula/ai-byok";
import {
  type ByokVendor,
  type ModelRoutingPreferences,
  UpdatePreferencesRequestSchema,
} from "@curricula/core";
import { Hono } from "hono";
import { decryptApiKeys, encryptApiKeys, maskApiKey } from "../auth/crypto.js";
import type { AppEnv } from "../auth/middleware.js";
import type { ServerConfig } from "../config.js";
import { getOrInitUserPreferences, saveUserPreferences } from "../db/repo.js";
import { parseJsonBody } from "../errors.js";

const VENDORS: readonly ByokVendor[] = ["anthropic", "gemini", "openrouter"];

export interface PreferencesRouteDeps {
  db: DatabaseSync;
  config: ServerConfig;
  now: () => Date;
}

const buildConfiguredMap = (
  keys: Partial<Record<ByokVendor, string>>,
): Record<ByokVendor, boolean> => ({
  anthropic: Boolean(keys.anthropic),
  gemini: Boolean(keys.gemini),
  openrouter: Boolean(keys.openrouter),
});

function buildHintsMap(
  keys: Partial<Record<ByokVendor, string>>,
): Partial<Record<ByokVendor, string>> {
  const hints: Partial<Record<ByokVendor, string>> = {};
  for (const v of VENDORS) if (keys[v]) hints[v] = maskApiKey(keys[v]);
  return hints;
}

export function createPreferencesRoutes(deps: PreferencesRouteDeps): Hono<AppEnv> {
  const { db, config, now } = deps;
  const router = new Hono<AppEnv>();

  router.get("/api/preferences", (c) => {
    const user = c.get("user");
    const stored = getOrInitUserPreferences(db, user.id, now().toISOString());
    const decrypted = decryptApiKeys(config.encryptionKey, user.id, stored.encryptedKeysJson);
    return c.json({
      preferences: {
        ...stored.preferences,
        routes: migrateModelRoutingPreferences(stored.preferences.routes),
      },
      configuredProviders: buildConfiguredMap(decrypted),
      keyHints: stored.keyHints,
    });
  });

  router.put("/api/preferences", async (c) => {
    const user = c.get("user");
    const body = UpdatePreferencesRequestSchema.parse(await parseJsonBody(c));
    const nowIso = now().toISOString();
    const current = getOrInitUserPreferences(db, user.id, nowIso);
    const decrypted = decryptApiKeys(config.encryptionKey, user.id, current.encryptedKeysJson);
    const requestSecrets = c.get("requestSecrets");

    const nextKeys: Partial<Record<ByokVendor, string>> = { ...decrypted };
    if (body.apiKeys) {
      for (const vendor of VENDORS) {
        if (!(vendor in body.apiKeys)) continue;
        const incoming = body.apiKeys[vendor];
        if (!incoming?.trim()) {
          delete nextKeys[vendor];
        } else {
          const clean = incoming.trim();
          nextKeys[vendor] = clean;
          requestSecrets.push(clean);
        }
      }
    }

    const nextRoutes: ModelRoutingPreferences = migrateModelRoutingPreferences({
      tutor: body.routes?.tutor ?? current.preferences.routes.tutor,
      critic: body.routes?.critic ?? current.preferences.routes.critic,
      generator: body.routes?.generator ?? current.preferences.routes.generator,
    });
    const hasAnyKey = VENDORS.some((v) => Boolean(nextKeys[v]));
    const saved = saveUserPreferences(db, user.id, {
      theme: body.theme ?? current.preferences.theme,
      routes: nextRoutes,
      fsrsRetention: body.fsrsRetention ?? body.fsrs_retention ?? current.preferences.fsrsRetention,
      dailyNewCards:
        body.dailyNewCards ?? body.daily_new_cards ?? current.preferences.dailyNewCards,
      encryptedKeysJson: hasAnyKey ? encryptApiKeys(config.encryptionKey, user.id, nextKeys) : null,
      keyHints: buildHintsMap(nextKeys),
      updatedAt: nowIso,
    });
    return c.json({
      preferences: saved.preferences,
      configuredProviders: buildConfiguredMap(nextKeys),
      keyHints: saved.keyHints,
    });
  });

  return router;
}
