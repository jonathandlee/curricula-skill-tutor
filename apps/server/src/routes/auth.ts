import type { DatabaseSync } from "node:sqlite";
import { Hono } from "hono";
import { getCookie } from "hono/cookie";
import {
  buildDiscordAuthorizeUrl,
  clearOAuthStateCookie,
  clearSessionCookie,
  consumeOAuthState,
  createOAuthState,
  createSession,
  type DiscordFetchFn,
  exchangeDiscordCode,
  OAUTH_STATE_COOKIE_NAME,
  revokeSession,
  setOAuthStateCookie,
  setSessionCookie,
  validateReturnTo,
} from "../auth/discord.js";
import { type AppEnv, extractSessionToken, resolveAuth } from "../auth/middleware.js";
import type { ServerConfig } from "../config.js";
import { upsertUser } from "../db/repo.js";
import { BadRequestError } from "../errors.js";

export interface AuthRouteDeps {
  db: DatabaseSync;
  config: ServerConfig;
  version: string;
  discordFetch?: DiscordFetchFn | undefined;
  now: () => Date;
}

export function createAuthRoutes(deps: AuthRouteDeps): Hono<AppEnv> {
  const { db, config, version, discordFetch, now } = deps;
  const router = new Hono<AppEnv>();

  router.get("/api/health", (c) => {
    db.prepare("SELECT 1").get();
    return c.json({
      ok: true,
      version,
      db: "ok",
      authMode: config.authMode,
    });
  });

  router.get("/api/auth/me", (c) => {
    const res = resolveAuth(c, db, config, now);
    if (res.kind === "authenticated") {
      return c.json({
        authenticated: true,
        authMode: config.authMode,
        user: res.user,
      });
    }
    return c.json({
      authenticated: false,
      authMode: config.authMode,
      user: null,
    });
  });

  router.get("/api/auth/discord/start", (c) => {
    if (!config.discord.enabled) {
      throw new BadRequestError(
        "Discord OAuth2 is not configured on this server.",
        "DISCORD_NOT_CONFIGURED",
      );
    }
    const returnTo = validateReturnTo(c.req.query("return_to"));
    const nowSec = Math.floor(now().getTime() / 1000);
    const { nonce } = createOAuthState(db, returnTo, nowSec, config.discord.statePrefix);
    setOAuthStateCookie(c, config, nonce);
    return c.redirect(buildDiscordAuthorizeUrl(config, nonce), 302);
  });

  router.get("/api/auth/discord/callback", async (c) => {
    if (!config.discord.enabled) {
      throw new BadRequestError(
        "Discord OAuth2 is not configured on this server.",
        "DISCORD_NOT_CONFIGURED",
      );
    }
    const code = c.req.query("code")?.trim();
    const state = c.req.query("state")?.trim();
    const cookieState = getCookie(c, OAUTH_STATE_COOKIE_NAME)?.trim();
    clearOAuthStateCookie(c, config);

    if (!code || !state || !cookieState || state !== cookieState) {
      throw new BadRequestError("Invalid or missing OAuth2 state.", "INVALID_OAUTH_STATE");
    }

    const nowDate = now();
    const nowSec = Math.floor(nowDate.getTime() / 1000);
    const consumed = consumeOAuthState(db, state, nowSec);
    if (!consumed) {
      throw new BadRequestError("Expired or already-used OAuth2 state.", "INVALID_OAUTH_STATE");
    }

    const profile = await exchangeDiscordCode(config, code, discordFetch);
    upsertUser(db, profile, nowDate.toISOString());

    const { token } = createSession(config.sessionSecret, profile, nowSec);
    setSessionCookie(c, config, token);
    return c.redirect(consumed.returnTo, 302);
  });

  router.post("/api/auth/logout", (c) => {
    const token = extractSessionToken(c);
    if (token) {
      const nowSec = Math.floor(now().getTime() / 1000);
      revokeSession(db, config.sessionSecret, token, nowSec);
    }
    clearSessionCookie(c, config);
    return c.json({ ok: true });
  });

  return router;
}
