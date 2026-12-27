import type { DatabaseSync } from "node:sqlite";
import type { UserProfile } from "@curricula/core";
import type { Context, MiddlewareHandler } from "hono";
import { getCookie } from "hono/cookie";
import type { ServerConfig } from "../config.js";
import { execSql } from "../db/database.js";
import { getUserById, upsertUser } from "../db/repo.js";
import { ForbiddenError, UnauthorizedError } from "../errors.js";
import { SESSION_COOKIE_NAME, verifySessionToken } from "./discord.js";

export interface AppEnv {
  Variables: { user: UserProfile; requestSecrets: string[] };
}

export const LOCAL_DEV_USER: UserProfile = {
  id: "local_dev",
  username: "Local Learner",
  displayName: "Local Learner",
  avatarUrl: null,
};

const CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' https://cdn.discordapp.com data:; font-src 'self' data:; connect-src 'self'; frame-ancestors 'none'";

export const securityHeadersMiddleware: MiddlewareHandler<AppEnv> = async (c, next) => {
  await next();
  c.header("X-Content-Type-Options", "nosniff");
  c.header("X-Frame-Options", "DENY");
  c.header("Referrer-Policy", "strict-origin-when-cross-origin");
  c.header("Content-Security-Policy", CSP);
};

/** Strict credentialed CORS middleware (R14): never emits `*` or reflects unlisted origins. */
export function createStrictCorsMiddleware(config: ServerConfig): MiddlewareHandler<AppEnv> {
  const allowed = new Set(config.allowedOrigins);
  return async (c, next) => {
    const origin = c.req.header("Origin");
    const ok = Boolean(origin && allowed.has(origin));
    if (ok && origin) {
      c.header("Access-Control-Allow-Origin", origin);
      c.header("Access-Control-Allow-Credentials", "true");
      c.header("Vary", "Origin");
    }
    if (c.req.method === "OPTIONS") {
      if (ok) {
        c.header("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
        c.header(
          "Access-Control-Allow-Headers",
          "Content-Type, Authorization, X-Anthropic-Key, X-Gemini-Key, X-OpenRouter-Key",
        );
        c.header("Access-Control-Max-Age", "600");
      }
      return c.body(null, 204);
    }
    await next();
  };
}

export const collectRequestSecretsMiddleware: MiddlewareHandler<AppEnv> = async (c, next) => {
  const secrets = ["X-Anthropic-Key", "X-Gemini-Key", "X-OpenRouter-Key"]
    .map((h) => c.req.header(h)?.trim())
    .filter((v): v is string => Boolean(v));
  c.set("requestSecrets", secrets);
  await next();
};

export function extractSessionToken(c: Context): string | null {
  const cookie = getCookie(c, SESSION_COOKIE_NAME);
  if (cookie) return cookie;
  const auth = c.req.header("Authorization");
  return auth?.startsWith("Bearer ") ? auth.slice(7).trim() || null : null;
}

export type AuthResolution =
  | { readonly kind: "authenticated"; readonly user: UserProfile }
  | { readonly kind: "unauthenticated" }
  | { readonly kind: "forbidden"; readonly reason: string };

/** Resolves local_dev or Discord session with SQLite revocation & continuous allowlist check (R15, R16). */
export function resolveAuth(
  c: Context,
  db: DatabaseSync,
  config: ServerConfig,
  now: () => Date,
): AuthResolution {
  const nowDate = now();
  const nowIso = nowDate.toISOString();
  if (config.authMode === "local_dev") {
    return { kind: "authenticated", user: upsertUser(db, LOCAL_DEV_USER, nowIso) };
  }
  const token = extractSessionToken(c);
  if (!token) return { kind: "unauthenticated" };
  const payload = verifySessionToken(
    db,
    config.sessionSecret,
    token,
    Math.floor(nowDate.getTime() / 1000),
  );
  if (!payload) return { kind: "unauthenticated" };
  if (config.discord.allowedUserIds.size > 0 && !config.discord.allowedUserIds.has(payload.sub)) {
    return {
      kind: "forbidden",
      reason: "This Discord account is no longer on the instance allowlist.",
    };
  }
  const user = getUserById(db, payload.sub);
  if (!user) return { kind: "unauthenticated" };
  execSql(db, "UPDATE users SET last_seen_at=? WHERE id=?", nowIso, user.id);
  return { kind: "authenticated", user };
}

export function createRequireAuthMiddleware(
  db: DatabaseSync,
  config: ServerConfig,
  now: () => Date,
): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const res = resolveAuth(c, db, config, now);
    if (res.kind === "unauthenticated") throw new UnauthorizedError("Authentication required.");
    if (res.kind === "forbidden") throw new ForbiddenError(res.reason, "DISCORD_USER_NOT_ALLOWED");
    c.set("user", res.user);
    await next();
  };
}
