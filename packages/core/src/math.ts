export type MathToken =
  | { readonly kind: "text"; readonly value: string }
  | { readonly kind: "inline_math"; readonly value: string; readonly raw: string }
  | { readonly kind: "display_math"; readonly value: string; readonly raw: string };

export interface KatexValidationIssue {
  code: "unbalanced_dollar" | "unbalanced_display_math" | "unbalanced_braces" | "empty_math";
  message: string;
}

const CURRENCY_RE = /^\$\d[\d,]*(?:\.\d+)?(?:[kKmMbB](?![A-Za-z0-9_]))?(?![A-Za-z_\\^{}])/;
const PROSE_WORD_RE = /(?<![\\A-Za-z])[A-Za-z]{2,}(?![A-Za-z])/;

function isEscaped(text: string, idx: number): boolean {
  let n = 0;
  for (let p = idx - 1; p >= 0 && text[p] === "\\"; p--) n += 1;
  return n % 2 === 1;
}

function hasBalancedBraces(expr: string): boolean {
  let depth = 0;
  for (let i = 0; i < expr.length; i++) {
    if (expr[i] === "{" && !isEscaped(expr, i)) depth += 1;
    else if (expr[i] === "}" && !isEscaped(expr, i) && --depth < 0) return false;
  }
  return depth === 0;
}

function hasUnclosedParen(expr: string): boolean {
  let depth = 0;
  for (let i = 0; i < expr.length; i++) {
    if (expr[i] === "(" && !isEscaped(expr, i)) depth += 1;
    else if (expr[i] === ")" && !isEscaped(expr, i)) depth -= 1;
  }
  return depth > 0;
}

function findNextSingleDollarOnLine(text: string, start: number): number {
  for (let i = start; i < text.length; i++) {
    if (text[i] === "\n") return -1;
    if (text[i] === "$" && !isEscaped(text, i)) return text[i + 1] === "$" ? -1 : i;
  }
  return -1;
}

function findClosingDisplay(text: string, start: number): number {
  for (let i = start; i < text.length - 1; i++) {
    if (text[i] === "$" && text[i + 1] === "$" && !isEscaped(text, i)) return i;
  }
  return -1;
}

function scanMath(text: string): { tokens: MathToken[]; issues: KatexValidationIssue[] } {
  const tokens: MathToken[] = [];
  const issues: KatexValidationIssue[] = [];
  let buf = "";
  let i = 0;

  const flush = (): void => {
    if (buf.length > 0) {
      tokens.push({ kind: "text", value: buf });
      buf = "";
    }
  };

  while (i < text.length) {
    if (text.startsWith("```", i)) {
      const end = text.indexOf("```", i + 3);
      const stop = end === -1 ? text.length : end + 3;
      buf += text.slice(i, stop);
      i = stop;
      continue;
    }
    if (text[i] === "`") {
      let ticks = 1;
      while (text[i + ticks] === "`") ticks += 1;
      const delim = "`".repeat(ticks);
      const close = text.indexOf(delim, i + ticks);
      const stop = close === -1 ? i + ticks : close + ticks;
      buf += text.slice(i, stop);
      i = stop;
      continue;
    }
    if (text[i] === "\\" && text[i + 1] === "$") {
      buf += "\\$";
      i += 2;
      continue;
    }
    if (text[i] === "$" && text[i + 1] === "$") {
      const close = findClosingDisplay(text, i + 2);
      if (close === -1) {
        issues.push({
          code: "unbalanced_display_math",
          message: "Unclosed display math delimiter '$$'.",
        });
        buf += "$$";
        i += 2;
        continue;
      }
      const raw = text.slice(i, close + 2);
      const inner = text.slice(i + 2, close).trim();
      if (!inner) {
        issues.push({ code: "empty_math", message: "Empty display math block '$$$$'." });
        buf += raw;
      } else {
        if (!hasBalancedBraces(inner)) {
          issues.push({
            code: "unbalanced_braces",
            message: "Unbalanced curly braces in display LaTeX expression.",
          });
        }
        flush();
        tokens.push({ kind: "display_math", value: inner, raw });
      }
      i = close + 2;
      continue;
    }
    if (text[i] === "$") {
      const nextCh = text[i + 1];
      if (nextCh === undefined || /\s/.test(nextCh)) {
        buf += "$";
        i += 1;
        continue;
      }
      const close = findNextSingleDollarOnLine(text, i + 1);
      if (close !== -1) {
        const inner = text.slice(i + 1, close);
        const lastCh = inner[inner.length - 1];
        const afterClose = text[close + 1];
        const currencyProse =
          CURRENCY_RE.test(text.slice(i)) &&
          !inner.includes("\\") &&
          (PROSE_WORD_RE.test(inner) || hasUnclosedParen(inner));
        if (
          inner.length > 0 &&
          lastCh !== undefined &&
          !/\s/.test(lastCh) &&
          !(afterClose !== undefined && /\d/.test(afterClose)) &&
          !currencyProse
        ) {
          if (!hasBalancedBraces(inner)) {
            issues.push({
              code: "unbalanced_braces",
              message: "Unbalanced curly braces in inline LaTeX expression.",
            });
          }
          flush();
          tokens.push({ kind: "inline_math", value: inner, raw: text.slice(i, close + 1) });
          i = close + 1;
          continue;
        }
      }
      const currency = CURRENCY_RE.exec(text.slice(i));
      if (currency) {
        buf += currency[0];
        i += currency[0].length;
        continue;
      }
      issues.push({ code: "unbalanced_dollar", message: "Unclosed inline math delimiter '$'." });
      buf += "$";
      i += 1;
      continue;
    }
    buf += text[i] ?? "";
    i += 1;
  }

  flush();
  return { tokens, issues };
}

/** Currency-safe math tokenizer shared by `MathMarkdown.tsx` and validators (R08). */
export function tokenizeInlineMath(text: string): MathToken[] {
  return scanMath(text).tokens;
}

/** Validates KaTeX delimiter & brace balance while ignoring standalone currency literals (R08). */
export function validateKatexSyntax(text: string): KatexValidationIssue[] {
  return scanMath(text).issues;
}
