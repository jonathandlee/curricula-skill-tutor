import type { ReadingSourceInput } from "./types.js";

export type DetectedReadingReference =
  | {
      readonly kind: "arxiv";
      readonly rawMatch: string;
      readonly canonicalRef: string;
      readonly arxivId: string;
      readonly arxivVersion: string | null;
      readonly doi: string | null;
      readonly canonicalUrl: string;
    }
  | {
      readonly kind: "doi";
      readonly rawMatch: string;
      readonly canonicalRef: string;
      readonly doi: string;
      readonly canonicalUrl: string;
    }
  | {
      readonly kind: "url";
      readonly rawMatch: string;
      readonly canonicalRef: string;
      readonly canonicalUrl: string;
    };

export interface ReadingPassage {
  index: number;
  text: string;
  charLength: number;
}

const ARXIV_BODY = "(?:\\d{4}\\.\\d{4,5}|[a-z-]+(?:\\.[A-Z]{2})?\\/\\d{7})(?:v\\d+)?";

function countChar(str: string, ch: string): number {
  let n = 0;
  for (let i = 0; i < str.length; i++) if (str[i] === ch) n += 1;
  return n;
}

function cleanTrailing(raw: string): string {
  let s = raw.trim();
  while (s.length > 0 && /[.,;:!?'"\u201d\u2019>]/.test(s[s.length - 1] ?? "")) s = s.slice(0, -1);
  while (s.endsWith(")") && countChar(s, ")") > countChar(s, "(")) s = s.slice(0, -1);
  while (s.endsWith("]") && countChar(s, "]") > countChar(s, "[")) s = s.slice(0, -1);
  return s;
}

export function normalizeArxivId(input: string): { baseId: string; version: string | null } | null {
  const s = input.trim();
  if (!s) return null;
  const raw =
    s.match(
      new RegExp(
        `^https?:\\/\\/(?:(?:export\\.)?arxiv\\.org|ar5iv\\.labs\\.arxiv\\.org)\\/(?:abs|pdf|html)\\/(${ARXIV_BODY})(?:\\.pdf)?(?:[?#].*)?$`,
        "i",
      ),
    )?.[1] ??
    s.match(new RegExp(`^(?:arxiv\\s*:\\s*)?(${ARXIV_BODY})$`, "i"))?.[1] ??
    s.match(
      /^(?:https?:\/\/(?:dx\.)?doi\.org\/|doi\s*:\s*)?10\.48550\/arxiv\.(\d{4}\.\d{4,5}(?:v\d+)?)$/i,
    )?.[1];
  if (!raw) return null;
  const cleaned = raw.replace(/\.pdf$/i, "");
  const ver = cleaned.match(/^(.+?)(v\d+)$/i);
  return ver?.[1] && ver[2]
    ? { baseId: ver[1], version: ver[2].toLowerCase() }
    : { baseId: cleaned, version: null };
}

export function normalizeDoi(input: string): string | null {
  const m = cleanTrailing(input).match(
    /^(?:https?:\/\/(?:dx\.)?doi\.org\/|doi\s*:\s*)?(10\.\d{4,9}\/\S+)$/i,
  );
  return m?.[1] && m[1].length >= 7 ? m[1].toLowerCase() : null;
}

function makeArxivRef(
  rawMatch: string,
  baseId: string,
  version: string | null,
  doi: string | null = null,
): DetectedReadingReference {
  return {
    kind: "arxiv",
    rawMatch,
    canonicalRef: `arxiv:${baseId}`,
    arxivId: baseId,
    arxivVersion: version,
    doi,
    canonicalUrl: `https://arxiv.org/abs/${baseId}${version ?? ""}`,
  };
}

/** Detects arXiv IDs/URLs, DOIs, and generic HTTP(S) URLs in free text. */
export function detectReadingReferences(text: string): DetectedReadingReference[] {
  if (!text.trim()) return [];
  const spans: Array<{ start: number; end: number; ref: DetectedReadingReference }> = [];
  const overlaps = (start: number, end: number) =>
    spans.some((s) => start < s.end && end > s.start);

  const arxivPatterns = [
    new RegExp(
      `https?:\\/\\/(?:(?:export\\.)?arxiv\\.org|ar5iv\\.labs\\.arxiv\\.org)\\/(?:abs|pdf|html)\\/(${ARXIV_BODY})(?:\\.pdf)?`,
      "gi",
    ),
    new RegExp(`\\barxiv\\s*:\\s*(${ARXIV_BODY})\\b`, "gi"),
  ];
  for (const re of arxivPatterns) {
    for (const m of text.matchAll(re)) {
      if (m.index === undefined || overlaps(m.index, m.index + m[0].length)) continue;
      const parsed = m[1] ? normalizeArxivId(m[1]) : null;
      if (parsed) {
        spans.push({
          start: m.index,
          end: m.index + m[0].length,
          ref: makeArxivRef(m[0], parsed.baseId, parsed.version),
        });
      }
    }
  }

  for (const m of text.matchAll(
    /(?:https?:\/\/(?:dx\.)?doi\.org\/|\bdoi\s*:\s*|\b)(10\.\d{4,9}\/[^\s"'<>]+)/gi,
  )) {
    if (m.index === undefined) continue;
    const rawMatch = cleanTrailing(m[0]);
    const end = m.index + rawMatch.length;
    const rawDoi = cleanTrailing(m[1] ?? "");
    if (rawDoi.length < 7 || overlaps(m.index, end)) continue;
    const arxivDoi = rawDoi.match(/^10\.48550\/arxiv\.(\d{4}\.\d{4,5}(?:v\d+)?)$/i);
    const parsedArxiv = arxivDoi?.[1] ? normalizeArxivId(arxivDoi[1]) : null;
    if (parsedArxiv) {
      spans.push({
        start: m.index,
        end,
        ref: makeArxivRef(rawMatch, parsedArxiv.baseId, parsedArxiv.version, rawDoi.toLowerCase()),
      });
    } else {
      const doi = rawDoi.toLowerCase();
      spans.push({
        start: m.index,
        end,
        ref: {
          kind: "doi",
          rawMatch,
          canonicalRef: `doi:${doi}`,
          doi,
          canonicalUrl: `https://doi.org/${doi}`,
        },
      });
    }
  }

  for (const m of text.matchAll(/https?:\/\/[^\s"'<>]+/gi)) {
    if (m.index === undefined) continue;
    const cleaned = cleanTrailing(m[0]);
    if (!cleaned || overlaps(m.index, m.index + cleaned.length)) continue;
    spans.push({
      start: m.index,
      end: m.index + cleaned.length,
      ref: { kind: "url", rawMatch: cleaned, canonicalRef: cleaned, canonicalUrl: cleaned },
    });
  }

  spans.sort((a, b) => a.start - b.start);
  const seen = new Set<string>();
  const deduped: DetectedReadingReference[] = [];
  for (const { ref } of spans) {
    if (seen.has(ref.canonicalRef)) continue;
    seen.add(ref.canonicalRef);
    deduped.push(ref);
  }
  return deduped;
}

/** Classifies a raw user input string into a discriminated `ReadingSourceInput`. */
export function classifyReadingInput(
  raw: string,
  fallbackTitle = "Untitled Notes",
): ReadingSourceInput {
  const trimmed = raw.trim();
  if (!trimmed.includes("\n")) {
    if (normalizeArxivId(trimmed)) return { kind: "arxiv", arxivIdOrUrl: trimmed };
    if (normalizeDoi(trimmed)) return { kind: "doi", doiOrUrl: trimmed };
    if (/^https?:\/\/\S+$/i.test(trimmed)) return { kind: "url", url: cleanTrailing(trimmed) };
  }
  return { kind: "pasted_text", title: fallbackTitle, content: trimmed };
}

const ENTITY_PAIRS =
  "amp:&|lt:<|gt:>|quot:\"|apos:'|nbsp: |ndash:–|mdash:—|lsquo:'|rsquo:'|ldquo:\"|rdquo:\"|minus:-|times:×|cdot:·|le:≤|ge:≥|ne:≠|approx:≈|alpha:α|beta:β|gamma:γ|delta:δ|epsilon:ε|theta:θ|lambda:λ|mu:μ|pi:π|sigma:σ|tau:τ|phi:φ|omega:ω|Sigma:Σ|Delta:Δ|Omega:Ω";
const ENTITIES: Readonly<Record<string, string>> = Object.fromEntries(
  ENTITY_PAIRS.split("|").map((pair) => {
    const idx = pair.indexOf(":");
    return [pair.slice(0, idx), pair.slice(idx + 1)];
  }),
);

/** Pure-TS XML/HTML entity decoder handling named, decimal, and hex entities. */
export function decodeHtmlEntities(input: string): string {
  return input.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (full, entity: string) => {
    if (entity.startsWith("#x") || entity.startsWith("#X")) {
      const cp = Number.parseInt(entity.slice(2), 16);
      return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : full;
    }
    if (entity.startsWith("#")) {
      const cp = Number.parseInt(entity.slice(1), 10);
      return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : full;
    }
    return ENTITIES[entity] ?? full;
  });
}

/** Strips scripts, styles, comments, and HTML markup into clean plain-text paragraphs. */
export function stripHtmlToCleanText(html: string): string {
  const cleaned = html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|svg|iframe)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<\/(?:p|div|li|tr|blockquote|pre|h[1-6]|figcaption|table|section|article)>/gi, "\n\n")
    .replace(/<(?:td|th)\b[^>]*>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "");
  return decodeHtmlEntities(cleaned)
    .split(/\n{2,}/)
    .map((p) => p.replace(/[ \t\r\n]+/g, " ").trim())
    .filter(Boolean)
    .join("\n\n");
}

/** Splits clean reading text into bounded passages for LLM grounding. */
export function chunkTextIntoPassages(text: string, maxChunkChars = 1800): ReadingPassage[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  const limit = Math.max(200, maxChunkChars);
  const grouped: string[] = [];
  let current = "";
  for (const para of trimmed
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean)) {
    if (!current) current = para;
    else if (current.length + 2 + para.length <= limit) current = `${current}\n\n${para}`;
    else {
      grouped.push(current);
      current = para;
    }
  }
  if (current) grouped.push(current);

  const chunks: string[] = [];
  for (const block of grouped) {
    let rem = block;
    while (rem.length > limit) {
      let cut = rem.lastIndexOf(". ", limit);
      if (cut < Math.floor(limit * 0.5)) cut = rem.lastIndexOf(" ", limit);
      cut = cut <= 0 ? limit : cut + 1;
      const head = rem.slice(0, cut).trim();
      if (head) chunks.push(head);
      rem = rem.slice(cut).trim();
    }
    if (rem) chunks.push(rem);
  }
  return chunks.map((chunkText, index) => ({
    index,
    text: chunkText,
    charLength: chunkText.length,
  }));
}
