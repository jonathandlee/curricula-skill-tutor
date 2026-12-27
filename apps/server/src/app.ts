import type { DatabaseSync } from "node:sqlite";
import type { FetchLike } from "@curricula/ai-byok";
import { Hono } from "hono";
import type { DiscordFetchFn } from "./auth/discord.js";
import {
  type AppEnv,
  collectRequestSecretsMiddleware,
  createRequireAuthMiddleware,
  createStrictCorsMiddleware,
  securityHeadersMiddleware,
} from "./auth/middleware.js";
import type { ServerConfig } from "./config.js";
import { formatErrorResponse } from "./errors.js";
import { createAuthRoutes } from "./routes/auth.js";
import { createCurriculaRoutes } from "./routes/curricula.js";
import { createFlashcardsRoutes } from "./routes/flashcards.js";
import { createOralChecksRoutes } from "./routes/oral-checks.js";
import { createPracticeRoutes } from "./routes/practice.js";
import { createPreferencesRoutes } from "./routes/preferences.js";
import { createReadingsRoutes } from "./routes/readings.js";
import { mountStaticWebSpa } from "./routes/static.js";
import { createTutorRoutes } from "./routes/tutor.js";
import type { DnsLookupFn, ReadingFetchDeps } from "./services/reading-fetch.js";

export const SERVER_VERSION = "0.2.0";

export interface CreateAppOptions {
  db: DatabaseSync;
  config: ServerConfig;
  aiFetch?: FetchLike | undefined;
  readingFetch?: typeof fetch | undefined;
  dnsLookup?: DnsLookupFn | undefined;
  discordFetch?: DiscordFetchFn | undefined;
  now?: (() => Date) | undefined;
}

/**
 * Constructs the Hono HTTP application with strict security middleware, all API routes,
 * secret-redacting error handling, and optional production static SPA serving.
 */
export function createApp(options: CreateAppOptions): Hono<AppEnv> {
  const { db, config, aiFetch, discordFetch } = options;
  const now = options.now ?? (() => new Date());
  const readingFetchDeps: ReadingFetchDeps = {
    fetchImpl: options.readingFetch,
    dnsLookupImpl: options.dnsLookup,
  };

  const app = new Hono<AppEnv>();

  app.use("*", securityHeadersMiddleware);
  app.use("*", collectRequestSecretsMiddleware);
  app.use("/api/*", createStrictCorsMiddleware(config));

  // Public auth & health routes (5 routes)
  app.route("/", createAuthRoutes({ db, config, version: SERVER_VERSION, discordFetch, now }));

  // Authenticated API route protection (explicit prefixes so deleted legacy routes return 404)
  const requireAuth = createRequireAuthMiddleware(db, config, now);
  app.use("/api/preferences", requireAuth);
  app.use("/api/preferences/*", requireAuth);
  app.use("/api/curricula", requireAuth);
  app.use("/api/curricula/*", requireAuth);

  // Domain API routes (26 routes -> 31 total)
  app.route("/", createPreferencesRoutes({ db, config, now }));
  app.route("/", createCurriculaRoutes({ db, config, aiFetch, readingFetchDeps, now }));
  app.route("/", createTutorRoutes({ db, config, aiFetch, now }));
  app.route("/", createOralChecksRoutes({ db, config, aiFetch, now }));
  app.route("/", createFlashcardsRoutes({ db, config, aiFetch, now }));
  app.route("/", createReadingsRoutes({ db, config, aiFetch, readingFetchDeps, now }));
  app.route("/", createPracticeRoutes({ db, config, aiFetch, now }));

  // Production / built static SPA serving with index.html fallback for non-/api GETs
  if (config.staticWebDir) {
    mountStaticWebSpa(app, config.staticWebDir);
  }

  app.notFound((c) => c.json({ error: "Not found.", code: "NOT_FOUND" }, 404));

  app.onError((err, c) => {
    const secrets = c.get("requestSecrets") ?? [];
    const { status, body } = formatErrorResponse(err, secrets);
    return c.json(body, status);
  });

  return app;
}
