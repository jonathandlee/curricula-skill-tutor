import crypto from "node:crypto";
import type { ByokVendor } from "@curricula/core";

const VENDORS: readonly ByokVendor[] = ["anthropic", "gemini", "openrouter"];
const BYOK_SALT = Buffer.from("curricula-byok-v1", "utf8");

export interface SessionTokenPayload {
  sub: string;
  usr: string;
  jti: string;
  iat: number;
  exp: number;
}

/** Derives a per-user 256-bit AES key via HKDF-SHA256 from master secret + userId. */
export const deriveUserEncryptionKey = (masterSecret: string, userId: string): Buffer =>
  Buffer.from(
    crypto.hkdfSync(
      "sha256",
      Buffer.from(masterSecret, "utf8"),
      BYOK_SALT,
      Buffer.from(userId, "utf8"),
      32,
    ),
  );

/** Encrypts per-user BYOK API keys with AES-256-GCM and a fresh 96-bit IV. */
export function encryptApiKeys(
  masterSecret: string,
  userId: string,
  keys: Partial<Record<ByokVendor, string>>,
): string {
  const clean: Partial<Record<ByokVendor, string>> = {};
  for (const v of VENDORS) if (keys[v]?.trim()) clean[v] = keys[v].trim();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(
    "aes-256-gcm",
    deriveUserEncryptionKey(masterSecret, userId),
    iv,
  );
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(clean), "utf8"), cipher.final()]);
  return JSON.stringify({
    v: 1,
    iv: iv.toString("base64"),
    tag: cipher.getAuthTag().toString("base64"),
    ciphertext: ciphertext.toString("base64"),
  });
}

/** Decrypts per-user BYOK API keys from an AES-256-GCM envelope. */
export function decryptApiKeys(
  masterSecret: string,
  userId: string,
  envelopeJson: string | null,
): Partial<Record<ByokVendor, string>> {
  if (!envelopeJson) return {};
  const p = JSON.parse(envelopeJson) as {
    v?: number;
    iv?: string;
    tag?: string;
    ciphertext?: string;
  };
  if (p.v !== 1 || !p.iv || !p.tag || !p.ciphertext)
    throw new Error("Invalid encrypted key envelope.");
  const decipher = crypto.createDecipheriv(
    "aes-256-gcm",
    deriveUserEncryptionKey(masterSecret, userId),
    Buffer.from(p.iv, "base64"),
  );
  decipher.setAuthTag(Buffer.from(p.tag, "base64"));
  const plain = Buffer.concat([
    decipher.update(Buffer.from(p.ciphertext, "base64")),
    decipher.final(),
  ]);
  const raw = JSON.parse(plain.toString("utf8")) as Record<string, unknown>;
  const out: Partial<Record<ByokVendor, string>> = {};
  for (const v of VENDORS) {
    const val = raw[v];
    if (typeof val === "string" && val.trim()) out[v] = val.trim();
  }
  return out;
}

export const maskApiKey = (rawKey: string): string => {
  const t = rawKey.trim();
  return t.length <= 10 ? "••••" : `${t.slice(0, 6)}…${t.slice(-4)}`;
};

export function signSessionToken(secret: string, payload: SessionTokenPayload): string {
  const body = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = crypto.createHmac("sha256", secret).update(body).digest("base64url");
  return `${body}.${sig}`;
}

export function verifySessionSignature(
  secret: string,
  token: string,
  options: { nowSec?: number | undefined; ignoreExpiry?: boolean | undefined } = {},
): SessionTokenPayload | null {
  const [body, sig, extra] = token.split(".");
  if (!body || !sig || extra !== undefined) return null;
  const expected = crypto.createHmac("sha256", secret).update(body).digest();
  const actual = Buffer.from(sig, "base64url");
  if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) return null;
  try {
    const d = JSON.parse(
      Buffer.from(body, "base64url").toString("utf8"),
    ) as Partial<SessionTokenPayload>;
    if (
      !d.sub ||
      typeof d.usr !== "string" ||
      !d.jti ||
      typeof d.iat !== "number" ||
      typeof d.exp !== "number"
    )
      return null;
    const nowSec = options.nowSec ?? Math.floor(Date.now() / 1000);
    return !options.ignoreExpiry && d.exp <= nowSec ? null : (d as SessionTokenPayload);
  } catch {
    return null;
  }
}
