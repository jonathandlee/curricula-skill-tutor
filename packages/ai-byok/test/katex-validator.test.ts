import { describe, expect, it } from "vitest";
import {
  createAiRouter,
  draftFlashcardFromSelection,
  generateFlashcards,
  validateClozeSyntax,
  validateFlashcardDraft,
  validateKatexSyntax,
} from "../src/index.js";

function mockAnthropicJsonResponse(payload: unknown): Response {
  return new Response(
    JSON.stringify({
      content: [{ type: "text", text: JSON.stringify(payload) }],
      stop_reason: "end_turn",
      usage: { input_tokens: 120, output_tokens: 80 },
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

describe("R08: Currency-safe KaTeX and cloze flashcard validation", () => {
  it("accepts literal currency strings ($5 and $10, $4096, $12.50) without false positives", () => {
    expect(validateKatexSyntax("Costs $5 and $10")).toEqual([]);
    expect(validateKatexSyntax("Context window of $4096 or $5, $10, $15")).toEqual([]);
    expect(validateKatexSyntax("Budget is $12.50 while energy is $E = mc^2$ and $4096.")).toEqual(
      [],
    );

    const issues = validateFlashcardDraft({
      skillId: "sk_1",
      cardType: "basic",
      frontMd: "If API usage costs $5 and $10 across two tiers, what is the $4096 token budget?",
      backMd: "Total spend is $15 with $E = mc^2$ unaffected.",
      explanationMd: "Currency literals like $5, $10, and $4096 are plain prose.",
    });
    expect(issues).toEqual([]);
  });

  it("rejects genuinely unbalanced LaTeX and malformed cloze markers", () => {
    expect(validateKatexSyntax("Unbalanced $\\frac{1}{2").length).toBeGreaterThan(0);
    expect(validateKatexSyntax("Unclosed display $$x + y").length).toBeGreaterThan(0);
    expect(validateKatexSyntax("Bad braces $\\frac{1}{2$").length).toBeGreaterThan(0);

    const badLatex = validateFlashcardDraft({
      skillId: "sk_1",
      cardType: "basic",
      frontMd: "Solve $\\frac{1}{2",
      backMd: "0.5",
      explanationMd: null,
    });
    expect(badLatex.length).toBeGreaterThan(0);

    const missingCloze = validateFlashcardDraft({
      skillId: "sk_1",
      cardType: "cloze",
      frontMd: "The residual stream is additive.",
      backMd: "additive",
      explanationMd: null,
    });
    expect(missingCloze.length).toBeGreaterThan(0);

    expect(
      validateClozeSyntax("The budget is {{c1::$4096}} tokens and costs $5.", {
        requireAtLeastOne: true,
      }),
    ).toEqual([]);
  });

  it("generateFlashcards keeps currency cards while filtering out broken LaTeX cards", async () => {
    const router = createAiRouter({
      apiKeys: { anthropic: "sk-ant-test-key" },
      fetchImpl: async () =>
        mockAnthropicJsonResponse({
          cards: [
            {
              skillId: "sk_budget",
              cardType: "basic",
              frontMd: "Compare costs $5 and $10 for $4096 units.",
              backMd: "Difference is $5.",
              explanationMd: null,
            },
            {
              skillId: "sk_budget",
              cardType: "cloze",
              frontMd: "For linear attention, scaling is {{c1::$O(n)$}} rather than $O(n^2)$.",
              backMd: "$O(n)$",
              explanationMd: "Valid inline LaTeX inside cloze.",
            },
            {
              skillId: "sk_budget",
              cardType: "basic",
              frontMd: "Broken equation $\\frac{1}{2",
              backMd: "half",
              explanationMd: null,
            },
          ],
        }),
    });

    const result = await generateFlashcards(router, {
      curriculumTitle: "Systems Economics",
      goalPrompt: "Model cloud token budgets cleanly",
      domainKind: "computational",
      skills: [
        {
          id: "sk_budget",
          title: "Token Budgets",
          summary: "Estimate token costs",
          masteryCriteria: ["Compute per-1M costs accurately"],
          keyTerms: ["token budget"],
        },
      ],
      countPerSkill: 3,
    });

    expect(result.cards).toHaveLength(2);
    expect(result.rejectedCount).toBe(1);
    expect(result.cards[0]?.frontMd).toContain("$5 and $10");
    expect(result.cards[0]?.frontMd).toContain("$4096");
  });

  it("draftFlashcardFromSelection drafts a single grounded card from a highlighted term and falls back cleanly on missing cloze tags", async () => {
    let seenUserContent = "";
    const router = createAiRouter({
      apiKeys: { anthropic: "sk-ant-test-key" },
      fetchImpl: async (_url, init) => {
        seenUserContent = String(init?.body ?? "");
        return mockAnthropicJsonResponse({
          skillId: "unknown_skill",
          cardType: "cloze",
          frontMd: "Causal necessity means corrupting a component breaks target behavior.",
          backMd: "Corrupting or ablating the component breaks target behavior.",
          explanationMd: "Contrast with causal sufficiency (denoising).",
        });
      },
    });

    const res = await draftFlashcardFromSelection(router, {
      curriculumTitle: "Mechanistic Interpretability",
      goalPrompt: "Understand causal interventions",
      domainKind: "computational",
      skills: [
        {
          id: "sk_patch",
          title: "Activation Patching",
          summary: "Test causal roles via noising and denoising",
          keyTerms: ["causal necessity", "causal sufficiency"],
        },
      ],
      selectedText: "causal necessity",
      contextMd: "Noising tests **causal necessity** by corrupting activations in a clean run.",
      preferredSkillId: "sk_patch",
    });

    expect(seenUserContent).toContain("causal necessity");
    expect(seenUserContent).toContain("Noising tests");
    expect(res.draft.skillId).toBe("sk_patch");
    // Missing {{c1::...}} gracefully coerces to basic so the draft remains immediately editable & valid
    expect(res.draft.cardType).toBe("basic");
  });
});
