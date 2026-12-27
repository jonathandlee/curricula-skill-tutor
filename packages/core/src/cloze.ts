export const CLOZE_BLANK_SENTINEL = "[[CLOZE_BLANK]]";
export const CLOZE_HINT_PREFIX = "[[CLOZE_HINT:";
export const CLOZE_REVEALED_PREFIX = "[[CLOZE_REVEALED:";

export interface ClozeToken {
  index: number;
  answer: string;
  hint: string | null;
  raw: string;
  start: number;
  end: number;
}

function scanCloze(md: string): { tokens: ClozeToken[]; errors: string[] } {
  const tokens: ClozeToken[] = [];
  const errors: string[] = [];
  let pos = 0;

  while (pos < md.length) {
    const start = md.indexOf("{{c", pos);
    if (start === -1) break;
    let cursor = start + 3;
    const digitsStart = cursor;
    while (cursor < md.length && /\d/.test(md[cursor] ?? "")) cursor += 1;
    const digits = md.slice(digitsStart, cursor);
    if (!digits || md.slice(cursor, cursor + 2) !== "::") {
      errors.push(`Malformed cloze opener near index ${start}. Expected "{{c1::answer}}".`);
      pos = start + 3;
      continue;
    }
    const index = Number.parseInt(digits, 10);
    if (!Number.isFinite(index) || index < 1) {
      errors.push(`Cloze index must be >= 1 near index ${start} (got "c${digits}").`);
    }

    const bodyStart = cursor + 2;
    cursor = bodyStart;
    let braceDepth = 0;
    let hintSep = -1;
    let closeStart = -1;

    while (cursor < md.length) {
      const ch = md[cursor];
      if (ch === "{") {
        braceDepth += 1;
        cursor += 1;
      } else if (ch === "}") {
        if (braceDepth > 0) {
          braceDepth -= 1;
          cursor += 1;
        } else if (md[cursor + 1] === "}") {
          closeStart = cursor;
          break;
        } else {
          cursor += 1;
        }
      } else if (braceDepth === 0 && hintSep === -1 && md.slice(cursor, cursor + 2) === "::") {
        hintSep = cursor;
        cursor += 2;
      } else {
        cursor += 1;
      }
    }

    if (closeStart === -1) {
      errors.push(`Unclosed cloze marker starting at index ${start}.`);
      pos = bodyStart;
      continue;
    }

    const end = closeStart + 2;
    const answer = (
      hintSep === -1 ? md.slice(bodyStart, closeStart) : md.slice(bodyStart, hintSep)
    ).trim();
    const hintRaw = hintSep === -1 ? "" : md.slice(hintSep + 2, closeStart).trim();
    if (!answer) {
      errors.push(`Cloze c${digits} at index ${start} has an empty answer.`);
    } else if (index >= 1) {
      tokens.push({ index, answer, hint: hintRaw || null, raw: md.slice(start, end), start, end });
    }
    pos = end;
  }

  return { tokens, errors };
}

function replaceClozeTokens(md: string, render: (token: ClozeToken) => string): string {
  const tokens = scanCloze(md).tokens;
  if (tokens.length === 0) return md;
  let out = "";
  let cursor = 0;
  for (const token of tokens) {
    out += md.slice(cursor, token.start) + render(token);
    cursor = token.end;
  }
  return out + md.slice(cursor);
}

/** Parses `{{c<n>::<answer>[::<hint>]}}` tokens, safely handling nested LaTeX braces. */
export function parseClozeTokens(md: string): ClozeToken[] {
  return scanCloze(md).tokens;
}

export function extractClozeIndices(md: string): number[] {
  return [...new Set(parseClozeTokens(md).map((t) => t.index))].sort((a, b) => a - b);
}

export function validateClozeSyntax(
  md: string,
  options: { requireAtLeastOne?: boolean | undefined } = {},
): string[] {
  const { tokens, errors } = scanCloze(md);
  if ((options.requireAtLeastOne ?? true) && tokens.length === 0 && errors.length === 0) {
    return ['Cloze card must contain at least one "{{c1::...}}" deletion.'];
  }
  return errors;
}

/** Strips active answer completely before DOM rendering, replacing with blank/hint sentinel (R07). */
export function formatClozeFront(md: string, activeIndex = 1): string {
  return replaceClozeTokens(md, (t) =>
    t.index === activeIndex
      ? t.hint !== null
        ? `${CLOZE_HINT_PREFIX}${t.hint}]]`
        : CLOZE_BLANK_SENTINEL
      : t.answer,
  );
}

/** Wraps active answer in `[[CLOZE_REVEALED:<answer>]]` while showing siblings as plain text. */
export function formatClozeBack(md: string, activeIndex = 1): string {
  return replaceClozeTokens(md, (t) =>
    t.index === activeIndex ? `${CLOZE_REVEALED_PREFIX}${t.answer}]]` : t.answer,
  );
}
