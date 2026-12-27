import crypto from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { UserProfile } from "@curricula/core";
import type { Context } from "hono";
import { deleteCookie, setCookie } from "hono/cookie";
import type { ServerConfig } from "../config.js";
import { execSql, queryOne, withTransaction } from "../db/database.js";
import { ForbiddenError, UpstreamError } from "../errors.js";
import { type SessionTokenPayload, signSessionToken, verifySessionSignature } from "./crypto.js";

export const SESSION_COOKIE_NAME = "curricula_session";
export const OAUTH_STATE_COOKIE_NAME = "curricula_oauth_state";
export const SESSION_TTL_SECONDS = 60 * 60 * 24 * 30;
export const OAUTH_STATE_TTL_SECONDS = 60 * 10;
export type DiscordFetchFn = typeof fetch;

export function createSession(
  secret: string,
  user: Pick<UserProfile, "id" | "username">,
  nowSec = Math.floor(Date.now() / 1000),
): { token: string; payload: SessionTokenPayload } {
  const payload: SessionTokenPayload = {
    sub: user.id,
    usr: user.username,
    jti: crypto.randomUUID(),
    iat: nowSec,
    exp: nowSec + SESSION_TTL_SECONDS,
  };
  return { token: signSessionToken(secret, payload), payload };
}

/** Verifies token signature, expiry, and persistent SQLite `revoked_sessions` status (R15). */
export function verifySessionToken(
  db: DatabaseSync,
  secret: string,
  token: string,
  nowSec = Math.floor(Date.now() / 1000),
): SessionTokenPayload | null {
  const payload = verifySessionSignature(secret, token, { nowSec });
  if (!payload) return null;
  execSql(db, "DELETE FROM revoked_sessions WHERE expires_at <= ?", nowSec);
  return db.prepare("SELECT 1 FROM revoked_sessions WHERE jti = ?").get(payload.jti) === undefined
    ? payload
    : null;
}

/** Persists session revocation in SQLite so logout survives server/DB restarts (R15). */
export function revokeSession(
  db: DatabaseSync,
  secret: string,
  token: string,
  nowSec = Math.floor(Date.now() / 1000),
): boolean {
  const payload = verifySessionSignature(secret, token, { nowSec, ignoreExpiry: true });
  if (!payload) return false;
  execSql(
    db,
    "INSERT OR IGNORE INTO revoked_sessions (jti, expires_at) VALUES (?, ?)",
    payload.jti,
    Math.max(payload.exp, nowSec + 60),
  );
  return true;
}

/** Restricts OAuth redirect return_to to safe same-origin relative paths (blocks tabs, control chars, backslashes, off-origin URLs). */
export function validateReturnTo(raw: string | undefined): string {
  if (!raw) return "/";
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f || code === 0x5c) return "/";
  }
  const t = raw.trim();
  if (!t.startsWith("/") || t.startsWith("//")) return "/";
  try {
    const resolved = new URL(t, "https://curricula.local");
    if (
      resolved.origin !== "https://curricula.local" ||
      !resolved.pathname.startsWith("/") ||
      resolved.pathname.startsWith("//")
    ) {
      return "/";
    }
    return `${resolved.pathname}${resolved.search}${resolved.hash}`;
  } catch {
    return "/";
  }
}

export function createOAuthState(
  db: DatabaseSync,
  returnTo: string,
  nowSec = Math.floor(Date.now() / 1000),
  statePrefix = "",
) {
  const safeReturnTo = validateReturnTo(returnTo);
  const nonce = `${statePrefix}${crypto.randomBytes(24).toString("base64url")}`;
  const expiresAt = nowSec + OAUTH_STATE_TTL_SECONDS;
  execSql(db, "DELETE FROM oauth_states WHERE expires_at <= ?", nowSec);
  execSql(
    db,
    "INSERT INTO oauth_states (nonce, return_to, expires_at) VALUES (?, ?, ?)",
    nonce,
    safeReturnTo,
    expiresAt,
  );
  return { nonce, returnTo: safeReturnTo, expiresAt };
}

export function consumeOAuthState(
  db: DatabaseSync,
  nonce: string,
  nowSec = Math.floor(Date.now() / 1000),
): { returnTo: string } | null {
  if (!nonce.trim()) return null;
  return withTransaction(db, () => {
    const row = queryOne<{ return_to: string; expires_at: number }>(
      db,
      "SELECT return_to, expires_at FROM oauth_states WHERE nonce = ?",
      nonce,
    );
    execSql(db, "DELETE FROM oauth_states WHERE nonce = ?", nonce);
    return row && row.expires_at > nowSec ? { returnTo: validateReturnTo(row.return_to) } : null;
  });
}

export function buildDiscordAuthorizeUrl(config: ServerConfig, state: string): string {
  const url = new URL("https://discord.com/oauth2/authorize");
  url.searchParams.set("client_id", config.discord.clientId);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("redirect_uri", config.discord.redirectUri);
  url.searchParams.set("scope", config.discord.requiredGuildId ? "identify guilds" : "identify");
  url.searchParams.set("state", state);
  return url.toString();
}

async function discordApi<T>(
  fetchImpl: DiscordFetchFn,
  path: string,
  init: RequestInit,
  label: string,
): Promise<T> {
  const res = await fetchImpl(`https://discord.com/api${path}`, init);
  if (!res.ok)
    throw new UpstreamError(`Discord ${label} failed (HTTP ${res.status}).`, "DISCORD_OAUTH_ERROR");
  return (await res.json()) as T;
}

/** Exchanges Discord OAuth2 code, enforces guild + allowlist lock (R16), and returns UserProfile. */
export async function exchangeDiscordCode(
  config: ServerConfig,
  code: string,
  fetchImpl: DiscordFetchFn = fetch,
): Promise<UserProfile> {
  const { access_token: token } = await discordApi<{ access_token?: string }>(
    fetchImpl,
    "/oauth2/token",
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: config.discord.clientId,
        client_secret: config.discord.clientSecret,
        grant_type: "authorization_code",
        code,
        redirect_uri: config.discord.redirectUri,
      }).toString(),
    },
    "token exchange",
  );
  if (!token)
    throw new UpstreamError("Discord token response missing access_token.", "DISCORD_OAUTH_ERROR");
  const authHeaders = { headers: { Authorization: `Bearer ${token}` } };

  const u = await discordApi<{
    id?: string;
    username?: string;
    global_name?: string | null;
    avatar?: string | null;
  }>(fetchImpl, "/users/@me", authHeaders, "user lookup");
  if (!u.id || !u.username)
    throw new UpstreamError("Discord user response missing id or username.", "DISCORD_OAUTH_ERROR");

  if (config.discord.allowedUserIds.size > 0 && !config.discord.allowedUserIds.has(u.id)) {
    throw new ForbiddenError(
      "This Discord account is not authorized to access this instance.",
      "DISCORD_USER_NOT_ALLOWED",
    );
  }
  if (config.discord.requiredGuildId) {
    const guilds = await discordApi<Array<{ id?: string }>>(
      fetchImpl,
      "/users/@me/guilds",
      authHeaders,
      "guild check",
    );
    if (!Array.isArray(guilds) || !guilds.some((g) => g?.id === config.discord.requiredGuildId)) {
      throw new ForbiddenError(
        "Required Discord server membership not found.",
        "DISCORD_GUILD_REQUIRED",
      );
    }
  }
  return {
    id: u.id,
    username: u.username,
    displayName: u.global_name ?? null,
    avatarUrl: u.avatar
      ? `https://cdn.discordapp.com/avatars/${u.id}/${u.avatar}.png?size=128`
      : null,
  };
}

const isSecure = (cfg: ServerConfig) =>
  cfg.isProduction || cfg.publicBaseUrl.startsWith("https://");
export const setSessionCookie = (c: Context, cfg: ServerConfig, token: string): void =>
  setCookie(c, SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: "Lax",
    path: "/",
    secure: isSecure(cfg),
    maxAge: SESSION_TTL_SECONDS,
  });
export const clearSessionCookie = (c: Context, cfg: ServerConfig): void => {
  deleteCookie(c, SESSION_COOKIE_NAME, { path: "/", secure: isSecure(cfg) });
};
export const setOAuthStateCookie = (c: Context, cfg: ServerConfig, nonce: string): void =>
  setCookie(c, OAUTH_STATE_COOKIE_NAME, nonce, {
    httpOnly: true,
    sameSite: "Lax",
    path: "/",
    secure: isSecure(cfg),
    maxAge: OAUTH_STATE_TTL_SECONDS,
  });
export const clearOAuthStateCookie = (c: Context, cfg: ServerConfig): void => {
  deleteCookie(c, OAUTH_STATE_COOKIE_NAME, { path: "/", secure: isSecure(cfg) });
};
