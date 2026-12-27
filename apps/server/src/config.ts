import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { ConfigError } from "./errors.js";

export type AuthMode = "discord" | "local_dev";

export interface DiscordAuthConfig {
  enabled: boolean;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  statePrefix: string;
  allowedUserIds: ReadonlySet<string>;
  requiredGuildId: string | null;
}

export interface ServerConfig {
  nodeEnv: "development" | "production" | "test";
  isProduction: boolean;
  port: number;
  host: string;
  dataDir: string;
  dbPath: string;
  staticWebDir: string | null;
  publicBaseUrl: string;
  allowedOrigins: readonly string[];
  sessionSecret: string;
  encryptionKey: string;
  authMode: AuthMode;
  discord: DiscordAuthConfig;
}

const DEV_ORIGINS = [
  "http://localhost:5173",
  "http://127.0.0.1:5173",
  "http://localhost:8787",
] as const;

function parseOrigin(raw: string, label: string): string {
  try {
    const u = new URL(raw);
    if (u.protocol !== "http:" && u.protocol !== "https:")
      throw new ConfigError(`${label} must use http or https.`);
    return u.origin;
  } catch (err) {
    throw err instanceof ConfigError ? err : new ConfigError(`Invalid ${label} URL: "${raw}".`);
  }
}

const parseCsv = (raw: string | undefined): string[] =>
  (raw ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

function detectStaticWebDir(envVal: string | undefined): string | null {
  if (envVal !== undefined) {
    const dir = envVal.trim() ? path.resolve(envVal.trim()) : "";
    return dir && fs.existsSync(path.join(dir, "index.html")) ? dir : null;
  }
  for (const dir of [
    path.resolve(process.cwd(), "apps/web/dist"),
    path.resolve(process.cwd(), "../web/dist"),
  ]) {
    if (fs.existsSync(path.join(dir, "index.html"))) return dir;
  }
  return null;
}

/** Loads config, rejects wildcard CORS (R14), and fails closed in production if Discord/SESSION_SECRET missing. */
export function loadConfig(
  env: Readonly<Record<string, string | undefined>> = process.env,
): ServerConfig {
  const rawEnv = (env.NODE_ENV ?? "development").trim().toLowerCase();
  const nodeEnv: ServerConfig["nodeEnv"] =
    rawEnv === "production" ? "production" : rawEnv === "test" ? "test" : "development";
  const isProduction = nodeEnv === "production";

  const port = Number.parseInt(env.PORT ?? "8787", 10);
  if (!Number.isInteger(port) || port < 0 || port > 65535)
    throw new ConfigError(`Invalid PORT: "${env.PORT ?? ""}".`);
  const host = (env.HOST ?? "0.0.0.0").trim() || "0.0.0.0";
  const dataDir = path.resolve((env.DATA_DIR ?? "./data").trim() || "./data");
  const dbPath =
    env.DB_PATH?.trim() === ":memory:"
      ? ":memory:"
      : env.DB_PATH?.trim()
        ? path.resolve(env.DB_PATH.trim())
        : path.join(dataDir, "curricula.db");

  const rawPublic = (env.PUBLIC_BASE_URL ?? (isProduction ? "" : "http://localhost:5173")).trim();
  const publicBaseUrl = rawPublic ? rawPublic.replace(/\/+$/, "") : `http://localhost:${port}`;
  const rawAllowed = parseCsv(env.ALLOWED_ORIGINS);
  if (rawAllowed.some((o) => o.includes("*"))) {
    throw new ConfigError(
      'ALLOWED_ORIGINS must not contain wildcard "*" when credentials are enabled.',
    );
  }
  const origins = new Set<string>(rawAllowed.map((o) => parseOrigin(o, "ALLOWED_ORIGINS")));
  if (rawPublic) origins.add(parseOrigin(rawPublic, "PUBLIC_BASE_URL"));
  if (!isProduction) for (const o of DEV_ORIGINS) origins.add(o);

  const clientId = (env.DISCORD_CLIENT_ID ?? "").trim();
  const clientSecret = (env.DISCORD_CLIENT_SECRET ?? "").trim();
  if (Boolean(clientId) !== Boolean(clientSecret)) {
    throw new ConfigError("DISCORD_CLIENT_ID and DISCORD_CLIENT_SECRET must be set together.");
  }
  const discordEnabled = Boolean(clientId && clientSecret);
  if (isProduction && !discordEnabled) {
    throw new ConfigError("Discord OAuth2 credentials are required in production.");
  }

  const rawSession = (env.SESSION_SECRET ?? "").trim();
  if (isProduction && rawSession.length < 32) {
    throw new ConfigError("SESSION_SECRET (>= 32 characters) is required in production.");
  }
  const sessionSecret = rawSession || crypto.randomBytes(32).toString("hex");
  const rawEnc = (env.ENCRYPTION_KEY ?? "").trim();
  if (rawEnc && rawEnc.length < 32)
    throw new ConfigError("ENCRYPTION_KEY must be >= 32 characters.");

  const redirectUri =
    (env.DISCORD_REDIRECT_URI ?? "").trim() || `${publicBaseUrl}/api/auth/discord/callback`;
  if (discordEnabled) parseOrigin(redirectUri, "DISCORD_REDIRECT_URI");

  const statePrefix = (env.DISCORD_STATE_PREFIX ?? "").trim();
  if (statePrefix && !/^[A-Za-z0-9_-]{1,16}$/.test(statePrefix)) {
    throw new ConfigError("DISCORD_STATE_PREFIX must be 1–16 alphanumeric, '_' or '-' characters.");
  }

  return {
    nodeEnv,
    isProduction,
    port,
    host,
    dataDir,
    dbPath,
    staticWebDir: detectStaticWebDir(env.STATIC_WEB_DIR),
    publicBaseUrl,
    allowedOrigins: [...origins],
    sessionSecret,
    encryptionKey: rawEnc || sessionSecret,
    authMode: discordEnabled ? "discord" : "local_dev",
    discord: {
      enabled: discordEnabled,
      clientId,
      clientSecret,
      redirectUri,
      statePrefix,
      allowedUserIds: new Set(parseCsv(env.DISCORD_ALLOWED_USER_IDS)),
      requiredGuildId: (env.DISCORD_REQUIRED_GUILD_ID ?? "").trim() || null,
    },
  };
}
