import { describe, expect, it } from "vitest";
import { containsUnicodeTerm, countQuestions, runDeterministicDraftChecks } from "../src/index.js";

describe("Deterministic Socratic draft checks (R09 + R08)", () => {
  it("R09: recognizes Japanese fullwidth ？ and Arabic ؟ question marks", () => {
    const ja = "なぜ残差ストリームは線形なのですか？";
    expect(countQuestions(ja)).toBe(1);
    const jaCheck = runDeterministicDraftChecks({ draftMd: ja });
    expect(jaCheck.passed).toBe(true);
    expect(jaCheck.questionCount).toBe(1);
    expect(jaCheck.violations).toEqual([]);

    const ar = "لماذا يعتبر هذا المسار خطيا؟";
    expect(countQuestions(ar)).toBe(1);
    expect(runDeterministicDraftChecks({ draftMd: ar }).passed).toBe(true);

    // Trailing commentary after fullwidth ？ is caught cleanly
    const trailingJa = "なぜ線形なのですか？ ヒントをここに追加します。";
    const trailingResult = runDeterministicDraftChecks({ draftMd: trailingJa });
    expect(trailingResult.passed).toBe(false);
    expect(trailingResult.violations.some((v) => v.code === "TRAILING_TEXT_AFTER_QUESTION")).toBe(
      true,
    );
  });

  it("R09: detects Unicode forbidden terms accurately without false partial matches", () => {
    expect(containsUnicodeTerm("なぜ残差ストリームは線形なのですか？", "残差ストリーム")).toBe(
      true,
    );
    expect(containsUnicodeTerm("Consider naïve_bayes in this model.", "naïve_bayes")).toBe(true);
    expect(containsUnicodeTerm("We visited the café earlier.", "café")).toBe(true);
    expect(containsUnicodeTerm("Explain über carefully.", "über")).toBe(true);
    expect(containsUnicodeTerm("Explain übersetzung carefully.", "über")).toBe(false);
    expect(containsUnicodeTerm("We should delegate this step.", "gate")).toBe(false);
    expect(containsUnicodeTerm("Inspect gate_proj inside the MLP.", "gate_proj")).toBe(true);

    // Forbidden term blocked unless explicitly in introducedConcepts
    const blocked = runDeterministicDraftChecks({
      draftMd: "残差ストリームの後にスパースオートエンコーダを使うのはなぜですか？",
      forbiddenTerms: ["スパースオートエンコーダ"],
    });
    expect(blocked.passed).toBe(false);
    expect(blocked.violations.some((v) => v.code === "FORBIDDEN_UNINTRODUCED_TERM")).toBe(true);

    const allowed = runDeterministicDraftChecks({
      draftMd: "残差ストリームの後にスパースオートエンコーダを使うのはなぜですか？",
      forbiddenTerms: ["スパースオートエンコーダ"],
      introducedConcepts: ["スパースオートエンコーダ"],
    });
    expect(allowed.passed).toBe(true);
  });

  it("flags sycophancy openers, multi-questions, missing questions, and invalid KaTeX while allowing currency", () => {
    const sycophant = runDeterministicDraftChecks({
      draftMd: "Great job! How does the QK circuit select source positions?",
    });
    expect(sycophant.violations.some((v) => v.code === "SYCOPHANCY_OPENER")).toBe(true);

    const multi = runDeterministicDraftChecks({
      draftMd: "What is $W_Q$? And what is $W_K$?",
    });
    expect(multi.violations.some((v) => v.code === "MULTI_QUESTION")).toBe(true);

    const missing = runDeterministicDraftChecks({
      draftMd: "Notice that the residual stream is additive.",
    });
    expect(missing.violations.some((v) => v.code === "MISSING_QUESTION")).toBe(true);

    const currencyClean = runDeterministicDraftChecks({
      draftMd: "Suppose a run costs $5 and $10 for $4096 tokens; how does $O(N^2)$ scale?",
    });
    expect(currencyClean.passed).toBe(true);

    const brokenLatex = runDeterministicDraftChecks({
      draftMd: "Evaluate $\\frac{1}{2 before continuing?",
    });
    expect(brokenLatex.violations.some((v) => v.code === "INVALID_KATEX")).toBe(true);
  });
});
