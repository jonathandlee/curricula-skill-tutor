import dns from "node:dns/promises";
import net from "node:net";
import {
  assertNever,
  type DraftReading,
  decodeHtmlEntities,
  normalizeArxivId,
  normalizeDoi,
  type ReadingSourceInput,
  stripHtmlToCleanText,
} from "@curricula/core";
import { BadRequestError, ForbiddenError, UpstreamError } from "../errors.js";

export type DnsLookupFn = (host: string) => Promise<readonly { address: string; family: number }[]>;
export interface ReadingFetchDeps {
  fetchImpl?: typeof fetch | undefined;
  dnsLookupImpl?: DnsLookupFn | undefined;
  timeoutMs?: number | undefined;
  maxBytes?: number | undefined;
  maxRedirects?: number | undefined;
}

const MAX_CHARS = 180_000;
const defaultDns: DnsLookupFn = (h) => dns.lookup(h, { all: true, verbatim: true });

function isBlockedIpv4Octets(a: number, b: number, c: number, d: number): boolean {
  if (a === 0 || a === 10 || a === 127 || a >= 224) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
  if (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) return true;
  if (a === 203 && b === 0 && c === 113) return true;
  return a === 255 && b === 255 && c === 255 && d === 255;
}

function parseIpv4Octets(ip: string): [number, number, number, number] | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  const nums = parts.map((x) => (/^\d+$/.test(x) ? Number(x) : -1));
  if (nums.some((n) => n < 0 || n > 255)) return null;
  return [nums[0] ?? 0, nums[1] ?? 0, nums[2] ?? 0, nums[3] ?? 0];
}

function parseIpv6Words(ip: string): Uint16Array | null {
  const halves = ip.split("::");
  if (halves.length > 2) return null;
  const parseHalf = (seg: string): number[] | null => {
    if (!seg) return [];
    const words: number[] = [];
    const tokens = seg.split(":");
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i] ?? "";
      if (tok.includes(".")) {
        if (i !== tokens.length - 1) return null;
        const v4 = parseIpv4Octets(tok);
        if (!v4) return null;
        words.push(((v4[0] << 8) | v4[1]) & 0xffff, ((v4[2] << 8) | v4[3]) & 0xffff);
      } else {
        if (!/^[0-9a-f]{1,4}$/i.test(tok)) return null;
        words.push(Number.parseInt(tok, 16));
      }
    }
    return words;
  };
  const left = parseHalf(halves[0] ?? "");
  const right = halves.length === 2 ? parseHalf(halves[1] ?? "") : [];
  if (!left || !right) return null;
  if (halves.length === 1) return left.length === 8 ? Uint16Array.from(left) : null;
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;
  const out = new Uint16Array(8);
  out.set(left, 0);
  out.set(right, left.length + missing);
  return out;
}

const isBlockedIpv4Words = (hi: number, lo: number): boolean =>
  isBlockedIpv4Octets((hi >> 8) & 0xff, hi & 0xff, (lo >> 8) & 0xff, lo & 0xff);

/**
 * Blocks loopback, RFC1918, link-local/IMDS, ULA, site-local, multicast, documentation,
 * IPv4-compatible (`::/96`), IPv4-mapped (`::ffff:0:0/96`), SIIT (`::ffff:0:0:0/96`),
 * NAT64 (`64:ff9b::/96`, `64:ff9b:1::/48`), 6to4 (`2002::/16`), and Teredo (`2001::/32`) (R17).
 */
export function isPrivateOrReservedIp(rawIp: string): boolean {
  const ip =
    rawIp
      .trim()
      .toLowerCase()
      .replace(/^\[|\]$/g, "")
      .split("%")[0] ?? "";
  const fam = net.isIP(ip);
  if (fam === 4) {
    const oct = parseIpv4Octets(ip);
    return !oct || isBlockedIpv4Octets(oct[0], oct[1], oct[2], oct[3]);
  }
  if (fam !== 6) return true;

  const w = parseIpv6Words(ip);
  if (!w) return true;
  const w0 = w[0] ?? 0;
  const w1 = w[1] ?? 0;
  const w2 = w[2] ?? 0;
  const w3 = w[3] ?? 0;
  const w4 = w[4] ?? 0;
  const w5 = w[5] ?? 0;
  const w6 = w[6] ?? 0;
  const w7 = w[7] ?? 0;

  if (w0 === 0 && w1 === 0 && w2 === 0 && w3 === 0 && w4 === 0 && w5 === 0) return true;
  if (
    w0 === 0 &&
    w1 === 0 &&
    w2 === 0 &&
    w3 === 0 &&
    ((w4 === 0 && w5 === 0xffff) || (w4 === 0xffff && w5 === 0))
  ) {
    return isBlockedIpv4Words(w6, w7);
  }
  if (
    w0 === 0x0064 &&
    w1 === 0xff9b &&
    ((w2 === 0 && w3 === 0 && w4 === 0 && w5 === 0) || w2 === 0x0001)
  ) {
    return true;
  }
  if (w0 === 0x0100 && w1 === 0 && w2 === 0 && w3 === 0) return true;
  if (
    w0 === 0x2001 &&
    (w1 === 0x0000 ||
      w1 === 0x0db8 ||
      (w1 === 0x0002 && w2 === 0) ||
      (w1 >= 0x0010 && w1 <= 0x002f))
  ) {
    return true;
  }
  if (w0 === 0x2002) return true;
  return (
    (w0 & 0xfe00) === 0xfc00 ||
    (w0 & 0xffc0) === 0xfe80 ||
    (w0 & 0xffc0) === 0xfec0 ||
    (w0 & 0xff00) === 0xff00
  );
}

/** Validates HTTPS-only public URLs and resolves DNS to reject private/loopback/IMDS IPs (R17). */
export async function assertSafePublicHttpsUrl(
  rawUrl: string,
  dnsLookup: DnsLookupFn = defaultDns,
): Promise<URL> {
  let u: URL;
  try {
    u = new URL(rawUrl);
  } catch {
    throw new BadRequestError(`Invalid URL: "${rawUrl}".`, "INVALID_URL");
  }
  if (u.protocol !== "https:")
    throw new BadRequestError(`Only HTTPS URLs permitted ("${u.protocol}").`, "UNSAFE_URL_SCHEME");
  if (u.username || u.password)
    throw new BadRequestError("Credentials in URLs are not permitted.", "INVALID_URL");
  if (u.port && u.port !== "443")
    throw new BadRequestError("Only port 443 is permitted.", "UNSAFE_URL_PORT");

  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!host || host === "localhost" || /\.(?:localhost|local|internal)$/.test(host)) {
    throw new ForbiddenError("Blocked fetch to local/internal hostname.", "SSRF_BLOCKED");
  }
  if (net.isIP(host) !== 0) {
    if (isPrivateOrReservedIp(host))
      throw new ForbiddenError("Blocked fetch to private/loopback IP.", "SSRF_BLOCKED");
    return u;
  }
  let resolved: readonly { address: string; family: number }[];
  try {
    resolved = await dnsLookup(host);
  } catch {
    throw new BadRequestError(`Unable to resolve "${host}".`, "DNS_LOOKUP_FAILED");
  }
  if (!resolved.length)
    throw new BadRequestError(`No DNS records for "${host}".`, "DNS_LOOKUP_FAILED");
  if (resolved.some((e) => isPrivateOrReservedIp(e.address))) {
    throw new ForbiddenError(
      `Blocked "${host}" (resolves to private/loopback IP).`,
      "SSRF_BLOCKED",
    );
  }
  return u;
}

async function readBounded(res: Response, maxBytes: number): Promise<string> {
  const len = Number.parseInt(res.headers.get("content-length") ?? "", 10);
  if (Number.isFinite(len) && len > maxBytes)
    throw new BadRequestError("Reading exceeds size limit.", "PAYLOAD_TOO_LARGE");
  if (!res.body) {
    const t = await res.text();
    if (Buffer.byteLength(t, "utf8") > maxBytes)
      throw new BadRequestError("Reading exceeds size limit.", "PAYLOAD_TOO_LARGE");
    return t;
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (let r = await reader.read(); !r.done; r = await reader.read()) {
      if (!r.value) continue;
      total += r.value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new BadRequestError("Reading exceeds size limit.", "PAYLOAD_TOO_LARGE");
      }
      chunks.push(r.value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks.map((c) => Buffer.from(c))).toString("utf8");
}

/** SSRF-safe HTTPS GET checking DNS on every redirect hop (max 3 hops, 5 MB, 15s). */
export async function safeFetchText(
  initialUrl: string,
  deps: ReadingFetchDeps = {},
  accept = "text/html,application/xhtml+xml,text/plain,application/xml,application/json;q=0.9",
): Promise<{ finalUrl: string; contentType: string; status: number; body: string }> {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const dnsLookup = deps.dnsLookupImpl ?? defaultDns;
  const maxRedirects = deps.maxRedirects ?? 3;
  let url = initialUrl;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const safeUrl = await assertSafePublicHttpsUrl(url, dnsLookup);
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), deps.timeoutMs ?? 15_000);
    let res: Response;
    try {
      res = await fetchImpl(safeUrl.toString(), {
        method: "GET",
        redirect: "manual",
        signal: ac.signal,
        headers: {
          Accept: accept,
          "User-Agent": "CurriculaLearningApp/0.2 (+https://curricula.example.com)",
        },
      });
    } catch (err) {
      throw err instanceof Error && err.name === "AbortError"
        ? new UpstreamError("Timed out fetching reading.", "FETCH_TIMEOUT")
        : new UpstreamError("Failed to fetch reading.", "FETCH_ERROR");
    } finally {
      clearTimeout(timer);
    }
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get("location");
      if (!loc) throw new UpstreamError("Redirect missing Location.", "FETCH_ERROR");
      if (hop >= maxRedirects)
        throw new BadRequestError("Too many redirects.", "TOO_MANY_REDIRECTS");
      url = new URL(loc, safeUrl).toString();
      continue;
    }
    return {
      finalUrl: safeUrl.toString(),
      contentType: (res.headers.get("content-type") ?? "text/plain").toLowerCase(),
      status: res.status,
      body: await readBounded(res, deps.maxBytes ?? 5 * 1024 * 1024),
    };
  }
  throw new BadRequestError("Too many redirects.", "TOO_MANY_REDIRECTS");
}

const cleanHtml = (html: string): string => {
  const frag =
    html.match(/<article\b[^>]*>([\s\S]*?)<\/article>/i)?.[1] ??
    html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i)?.[1] ??
    html.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i)?.[1] ??
    html;
  return stripHtmlToCleanText(
    frag.replace(/<math\b[^>]*\balttext="([^"]+)"[^>]*>[\s\S]*?<\/math>/gi, (_m, alt: string) => {
      const tex = decodeHtmlEntities(alt).trim();
      return tex ? ` $${tex}$ ` : " ";
    }),
  );
};

const xmlTag = (xml: string, tag: string): string =>
  decodeHtmlEntities(xml.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, "i"))?.[1] ?? "")
    .replace(/\s+/g, " ")
    .trim();

const makeDraft = (
  sourceKind: DraftReading["sourceKind"],
  title: string,
  contentMd: string,
  extra: Partial<Pick<DraftReading, "authors" | "sourceUrl" | "canonicalRef" | "summaryMd">> = {},
): DraftReading => {
  const bounded = contentMd.slice(0, MAX_CHARS).trim();
  const baseSum = extra.summaryMd ?? bounded;
  const first = (baseSum.split(/\n{2,}/).find((x) => x.trim().length > 20) ?? baseSum)
    .replace(/\s+/g, " ")
    .trim();
  return {
    sourceKind,
    title: title.slice(0, 300),
    authors: extra.authors ?? [],
    sourceUrl: extra.sourceUrl ?? null,
    canonicalRef: extra.canonicalRef ?? null,
    summaryMd: first.length <= 360 ? first : `${first.slice(0, 357).trimEnd()}...`,
    contentMd: bounded,
  };
};

async function fetchArxiv(raw: string, deps: ReadingFetchDeps): Promise<DraftReading> {
  const parsed = normalizeArxivId(raw);
  if (!parsed) throw new BadRequestError(`Invalid arXiv ID: "${raw}".`, "INVALID_ARXIV_ID");
  const fullId = `${parsed.baseId}${parsed.version ?? ""}`;
  const atom = await safeFetchText(
    `https://export.arxiv.org/api/query?id_list=${encodeURIComponent(fullId)}`,
    deps,
    "application/atom+xml,text/xml",
  );
  if (atom.status < 200 || atom.status >= 300)
    throw new UpstreamError(`arXiv error (HTTP ${atom.status}).`, "FETCH_ERROR");
  const entry = atom.body.match(/<entry>([\s\S]*?)<\/entry>/i)?.[1] ?? atom.body;
  const title = xmlTag(entry, "title");
  const abstract = xmlTag(entry, "summary");
  const authors = [...entry.matchAll(/<author>\s*<name>([\s\S]*?)<\/name>/gi)]
    .map((m) =>
      decodeHtmlEntities(m[1] ?? "")
        .replace(/\s+/g, " ")
        .trim(),
    )
    .filter(Boolean)
    .slice(0, 30);
  if (!title && !abstract)
    throw new UpstreamError(`No arXiv entry for "${fullId}".`, "FETCH_ERROR");

  let content = abstract || title;
  try {
    const html = await safeFetchText(`https://arxiv.org/html/${encodeURIComponent(fullId)}`, deps);
    if (html.status >= 200 && html.status < 300 && html.contentType.includes("html")) {
      const cleaned = cleanHtml(html.body);
      if (cleaned.length > abstract.length) content = cleaned;
    }
  } catch {
    // Fall back to Atom abstract
  }
  return makeDraft("arxiv", title || `arXiv:${fullId}`, content, {
    authors,
    sourceUrl: `https://arxiv.org/abs/${fullId}`,
    canonicalRef: `arxiv:${parsed.baseId}`,
    summaryMd: abstract || content,
  });
}

async function fetchDoi(raw: string, deps: ReadingFetchDeps): Promise<DraftReading> {
  const doi = normalizeDoi(raw);
  if (!doi) throw new BadRequestError(`Invalid DOI: "${raw}".`, "INVALID_DOI");
  const res = await safeFetchText(
    `https://api.crossref.org/works/${encodeURIComponent(doi)}`,
    deps,
    "application/json",
  );
  if (res.status < 200 || res.status >= 300)
    throw new UpstreamError(`Crossref error (HTTP ${res.status}).`, "FETCH_ERROR");
  const msg = (
    JSON.parse(res.body) as {
      message?: {
        title?: string[];
        abstract?: string;
        URL?: string;
        author?: Array<{ given?: string; family?: string; name?: string }>;
      };
    }
  ).message;
  const title = msg?.title?.[0]?.trim() || `DOI ${doi}`;
  const authors = (msg?.author ?? [])
    .map((a) => a.name?.trim() || [a.given, a.family].filter(Boolean).join(" ").trim())
    .filter(Boolean)
    .slice(0, 30);
  const content =
    (msg?.abstract ? stripHtmlToCleanText(msg.abstract) : "") ||
    `${title}\n\nReference DOI: ${doi}`;
  return makeDraft("doi", title, content, {
    authors,
    sourceUrl: msg?.URL ?? `https://doi.org/${doi}`,
    canonicalRef: `doi:${doi}`,
  });
}

async function fetchUrl(
  rawUrl: string,
  overrideTitle: string | undefined,
  deps: ReadingFetchDeps,
): Promise<DraftReading> {
  if (normalizeArxivId(rawUrl)) return fetchArxiv(rawUrl, deps);
  if (normalizeDoi(rawUrl)) return fetchDoi(rawUrl, deps);
  const res = await safeFetchText(rawUrl, deps);
  if (res.status < 200 || res.status >= 300)
    throw new UpstreamError(`URL fetch error (HTTP ${res.status}).`, "FETCH_ERROR");
  const isHtml =
    res.contentType.includes("text/html") || res.contentType.includes("application/xhtml");
  if (!isHtml && !/(?:text\/plain|text\/markdown|xml)/.test(res.contentType)) {
    throw new BadRequestError(
      `Unsupported content type "${res.contentType}".`,
      "UNSUPPORTED_CONTENT_TYPE",
    );
  }
  const content = isHtml ? cleanHtml(res.body) : res.body.trim();
  if (!content) throw new BadRequestError("No readable text extracted from URL.", "EMPTY_READING");
  const rawTitle = isHtml
    ? (res.body.match(
        /<meta\b[^>]*property=["']og:title["'][^>]*content=["']([^"']+)["'][^>]*>/i,
      )?.[1] ??
      xmlTag(res.body, "title") ??
      xmlTag(res.body, "h1"))
    : "";
  const u = new URL(res.finalUrl);
  const title =
    overrideTitle?.trim() ||
    stripHtmlToCleanText(rawTitle).replace(/\s+/g, " ").trim() ||
    `${u.hostname}${u.pathname === "/" ? "" : u.pathname}`;
  return makeDraft("url", title, content, { sourceUrl: res.finalUrl, canonicalRef: res.finalUrl });
}

/** Extracts a clean, XSS-safe `DraftReading` from pasted text, HTTPS URL, arXiv, or DOI (R17). */
export async function fetchReadingFromSource(
  input: ReadingSourceInput,
  deps: ReadingFetchDeps = {},
): Promise<DraftReading> {
  switch (input.kind) {
    case "pasted_text":
      return makeDraft("pasted_text", input.title.trim(), input.content);
    case "url":
      return fetchUrl(input.url, input.title, deps);
    case "arxiv":
      return fetchArxiv(input.arxivIdOrUrl, deps);
    case "doi":
      return fetchDoi(input.doiOrUrl, deps);
    default:
      return assertNever(input);
  }
}
