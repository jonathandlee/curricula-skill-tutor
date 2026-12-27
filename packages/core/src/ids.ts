export const ID_PREFIXES = [
  "usr",
  "cur",
  "sk",
  "thr",
  "trn",
  "chk",
  "mis",
  "crd",
  "not",
  "rdg",
  "qiz",
  "prc",
  "sub",
] as const;

export type IdPrefix = (typeof ID_PREFIXES)[number];

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const ULID_RE = /^[0-9A-HJKMNP-TV-Z]{26}$/;

/** Generates a browser-safe, time-sortable prefixed ULID via Web Crypto. */
export function createId(prefix: IdPrefix, timestampMs: number = Date.now()): string {
  let t = Math.max(0, Math.floor(timestampMs));
  let timePart = "";
  for (let i = 0; i < 10; i++) {
    timePart = (CROCKFORD[t % 32] ?? "0") + timePart;
    t = Math.floor(t / 32);
  }
  const bytes = new Uint8Array(10);
  globalThis.crypto.getRandomValues(bytes);
  let randPart = "";
  let buf = 0;
  let bits = 0;
  for (const b of bytes) {
    buf = (buf << 8) | b;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      randPart += CROCKFORD[(buf >> bits) & 31] ?? "0";
    }
  }
  return `${prefix}_${timePart}${randPart}`;
}

export function isValidPrefixedId(value: string, expectedPrefix?: IdPrefix): boolean {
  const sep = value.indexOf("_");
  if (sep <= 0) return false;
  const prefix = value.slice(0, sep);
  if (!ULID_RE.test(value.slice(sep + 1))) return false;
  return expectedPrefix !== undefined
    ? prefix === expectedPrefix
    : (ID_PREFIXES as readonly string[]).includes(prefix);
}

export function slugify(input: string, maxLength = 64): string {
  return (
    input
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, maxLength)
      .replace(/-+$/g, "") || "item"
  );
}
