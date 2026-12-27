import { describe, expect, it } from "vitest";
import {
  CLOZE_BLANK_SENTINEL,
  extractClozeIndices,
  formatClozeBack,
  formatClozeFront,
  parseClozeTokens,
  tokenizeInlineMath,
  validateClozeSyntax,
  validateKatexSyntax,
} from "../src/index.js";

describe("Cloze parser & spoiler-free front/back formatters (R07)", () => {
  it("R07: formatClozeFront completely strips active answer before DOM rendering", () => {
    const md = "The residual stream is {{c1::additive}} across layers.";
    const front = formatClozeFront(md, 1);
    expect(front).toContain(CLOZE_BLANK_SENTINEL);
    expect(front).not.toContain("additive");

    const back = formatClozeBack(md, 1);
    expect(back).toContain("[[CLOZE_REVEALED:additive]]");
  });

  it("supports hints, sibling clozes, and nested LaTeX braces inside answers", () => {
    const md =
      "Attention uses {{c1::$W_{QK} = W_Q^T W_K$::routing matrix}} and {{c2::residual streams}}.";
    const tokens = parseClozeTokens(md);
    expect(tokens).toHaveLength(2);
    expect(tokens[0]?.answer).toBe("$W_{QK} = W_Q^T W_K$");
    expect(tokens[0]?.hint).toBe("routing matrix");
    expect(extractClozeIndices(md)).toEqual([1, 2]);
    expect(validateClozeSyntax(md)).toEqual([]);

    const front1 = formatClozeFront(md, 1);
    expect(front1).toContain("[[CLOZE_HINT:routing matrix]]");
    expect(front1).not.toContain("W_{QK}");
    expect(front1).toContain("residual streams");

    const front2 = formatClozeFront(md, 2);
    expect(front2).toContain("$W_{QK} = W_Q^T W_K$");
    expect(front2).toContain(CLOZE_BLANK_SENTINEL);
    expect(front2).not.toContain("residual streams");
  });

  it("detects invalid cloze syntax cleanly", () => {
    expect(validateClozeSyntax("No cloze markers here").length).toBeGreaterThan(0);
    expect(validateClozeSyntax("Unclosed {{c1::answer").length).toBeGreaterThan(0);
    expect(validateClozeSyntax("Zero index {{c0::bad}}").length).toBeGreaterThan(0);
    expect(validateClozeSyntax("Empty {{c1::   }}").length).toBeGreaterThan(0);
  });
});

describe("Currency-safe math tokenizer & KaTeX validator (R08)", () => {
  it("R08: currency literals produce ZERO math tokens and ZERO syntax errors", () => {
    const currencyCases = [
      "Costs $5 and $10",
      "Costs $4096",
      "Costs $5, $10, and $15",
      "Context window of $4096 or $5, $10, $15",
      "Price range is $5-$10 or $12.50/mo and $1,200.00 total.",
      "Budget cap of $500K for training.",
    ];

    for (const text of currencyCases) {
      const tokens = tokenizeInlineMath(text);
      expect(
        tokens.filter((t) => t.kind !== "text"),
        `case: ${text}`,
      ).toEqual([]);
      expect(validateKatexSyntax(text), `case: ${text}`).toEqual([]);
    }
  });

  it("R08: extracts ONLY real inline math when mixed with currency literals", () => {
    const text = "Costs $5 and $10, while $E = mc^2$ and $4096";
    const tokens = tokenizeInlineMath(text);
    const mathTokens = tokens.filter((t) => t.kind === "inline_math");
    expect(mathTokens).toEqual([{ kind: "inline_math", value: "E = mc^2", raw: "$E = mc^2$" }]);
    expect(validateKatexSyntax(text)).toEqual([]);

    // Currency adjacent to parenthesized inline math
    const adjacent = "Costs $5 ($x + y$) or $5($z$)";
    const adjMath = tokenizeInlineMath(adjacent).filter((t) => t.kind === "inline_math");
    expect(adjMath.map((t) => t.value)).toEqual(["x + y", "z"]);
    expect(validateKatexSyntax(adjacent)).toEqual([]);
  });

  it("R08: flags unbalanced LaTeX delimiters and unbalanced braces while ignoring code spans", () => {
    const unbalanced = validateKatexSyntax("Unbalanced $\\frac{1}{2");
    expect(unbalanced.some((i) => i.code === "unbalanced_dollar")).toBe(true);

    const badBraces = validateKatexSyntax("Broken braces $\\frac{1}{2$");
    expect(badBraces.some((i) => i.code === "unbalanced_braces")).toBe(true);

    const badDisplay = validateKatexSyntax("Open display $$x^2 + y^2");
    expect(badDisplay.some((i) => i.code === "unbalanced_display_math")).toBe(true);

    // Valid display math + code blocks with bash $VAR + escaped \$
    const valid = [
      "Display $$\\sum_{i=1}^{n} x_i$$ and inline $W_Q^T W_K$.",
      "Shell `$HOME` and ```bash\necho $USER\n``` plus escaped \\$x.",
    ].join("\n");
    const validTokens = tokenizeInlineMath(valid);
    expect(validTokens.filter((t) => t.kind === "display_math").map((t) => t.value)).toEqual([
      "\\sum_{i=1}^{n} x_i",
    ]);
    expect(validTokens.filter((t) => t.kind === "inline_math").map((t) => t.value)).toEqual([
      "W_Q^T W_K",
    ]);
    expect(validateKatexSyntax(valid)).toEqual([]);
  });
});
