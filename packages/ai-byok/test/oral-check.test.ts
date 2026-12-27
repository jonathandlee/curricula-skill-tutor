import {
  countQuestions,
  type OralCheckQuestionItem,
  OralCheckVerdictSchema,
  type TurnVerificationMeta,
} from "@curricula/core";
import { describe, expect, it } from "vitest";
import {
  createAiRouter,
  evaluateOralCheckAnswer,
  generateOralCheckQuestion,
  type OralCheckEvaluateInput,
  type OralCheckQuestionInput,
  type OralCheckVerdictInput,
  type SocraticEdgeSnapshot,
  type SocraticSkillSnapshot,
  synthesizeOralCheckVerdict,
} from "../src/index.js";

const CURRICULUM = {
  title: "Mechanistic Interpretability",
  goalPrompt: "Understand how transformers implement internal circuits.",
  domainKind: "computational" as const,
  assumedBackground: ["Linear algebra"],
};

const SKILLS: SocraticSkillSnapshot[] = [
  {
    id: "sk_resid",
    title: "Residual Stream",
    summary: "Additive communication channel across transformer layers.",
    tier: 0,
    status: "unassessed",
    expertiseBand: "novice",
    masteryCriteria: [
      "Explain why layer outputs sum linearly",
      "Trace how unembedding reads from the residual stream",
    ],
    keyTerms: ["residual stream", "unembedding"],
    introducedConcepts: ["residual stream"],
  },
  {
    id: "sk_mlp",
    title: "Gated MLP Circuits",
    summary: "SwiGLU gating projections in transformer MLPs.",
    tier: 1,
    status: "unassessed",
    expertiseBand: "novice",
    masteryCriteria: ["Explain gated MLP computation"],
    keyTerms: ["gate_proj", "SwiGLU"],
    introducedConcepts: [],
  },
  {
    id: "sk_attn",
    title: "Induction Heads",
    summary: "Two-layer attention circuits for in-context pattern completion.",
    tier: 2,
    status: "unassessed",
    expertiseBand: "novice",
    masteryCriteria: ["Explain QK and OV composition in induction heads"],
    keyTerms: ["QK circuit", "OV circuit"],
    introducedConcepts: [],
  },
];

const EDGES: SocraticEdgeSnapshot[] = [
  { fromSkillId: "sk_resid", toSkillId: "sk_mlp", strength: "hard" },
  { fromSkillId: "sk_mlp", toSkillId: "sk_attn", strength: "hard" },
];

const VERIFIED_META: TurnVerificationMeta = {
  status: "verified",
  tutor_provider: "anthropic",
  tutor_model: "claude-sonnet-5-5-20260929",
  critic_provider: "gemini",
  critic_model: "gemini-4-neon",
  cross_model: true,
  checks: {
    no_unintroduced_ambush: true,
    question_well_formed_and_aligned: true,
    no_self_spoil: true,
    matches_expertise_and_mode: true,
    matches_scope: true,
    no_sycophancy: true,
  },
  revision_applied: false,
  issues_caught: [],
  remaining_flags: [],
};

function anthropicText(text: string): Response {
  return new Response(
    JSON.stringify({
      content: [{ type: "text", text }],
      usage: { input_tokens: 220, output_tokens: 90 },
    }),
    { status: 200 },
  );
}

function geminiJson(payload: unknown): Response {
  return new Response(
    JSON.stringify({
      candidates: [{ content: { parts: [{ text: JSON.stringify(payload) }] } }],
      usageMetadata: { promptTokenCount: 180, candidatesTokenCount: 75 },
    }),
    { status: 200 },
  );
}

function makeAnsweredItem(overrides: Partial<OralCheckQuestionItem> = {}): OralCheckQuestionItem {
  return {
    questionIndex: 0,
    questionMd: "Why does adding layer outputs preserve earlier features in the residual stream?",
    targetSkillId: "sk_resid",
    criterionLabel: "Explain why layer outputs sum linearly",
    verification: VERIFIED_META,
    answerMd:
      "Because each block adds a delta vector to a shared vector space instead of overwriting.",
    evaluation: {
      outcome: "pass",
      demonstratedScore: 0.88,
      feedback:
        "Accurately identified additive vector updates without overwriting prior directions.",
      targetSkillId: "sk_resid",
      criterionLabel: "Explain why layer outputs sum linearly",
      newMisconceptions: [],
      proposedFlashcard: null,
    },
    proposedCardId: null,
    askedAt: "2026-12-19T05:00:00.000Z",
    answeredAt: "2026-12-19T05:01:00.000Z",
    ...overrides,
  };
}

describe("generateOralCheckQuestion", () => {
  it("isolates from study history, runs cross-model Critic, revises Draft 1 when it contains a hint/spoil, and preserves TurnVerificationMeta", async () => {
    const callLog: Array<{ url: string; body: string }> = [];
    let anthropicCalls = 0;

    const router = createAiRouter({
      apiKeys: { anthropic: "sk-ant-test", gemini: "AIzaSyTestKey1234567890" },
      fetchImpl: async (url, init) => {
        const urlStr = String(url);
        const bodyStr = String(init?.body ?? "");
        callLog.push({ url: urlStr, body: bodyStr });

        // Strictly isolated: never includes Study thread sections
        expect(bodyStr).not.toContain("RECENT TURNS");
        expect(bodyStr).not.toContain("Active Misconceptions");

        if (urlStr.includes("generativelanguage.googleapis.com")) {
          // Fresh Critic context: zero visibility into generator prompt
          expect(bodyStr).not.toContain("Strict Isolated Oral Exam Author");
          expect(bodyStr).toContain("Hint: think about linear addition");
          return geminiJson({
            approved: false,
            checks: {
              no_unintroduced_ambush: true,
              question_well_formed_and_aligned: true,
              no_self_spoil: false,
              matches_expertise_and_mode: false,
              matches_scope: true,
              no_sycophancy: true,
            },
            issues: ["Draft contains an explicit hint that spoils the answer."],
            revision_instructions:
              "Remove the hint completely and ask a direct unassisted exam question.",
          });
        }

        anthropicCalls += 1;
        if (anthropicCalls === 1) {
          // Draft 1 leaks a hint/self-spoil!
          return anthropicText(
            JSON.stringify({
              question_md:
                "Hint: think about linear addition of vectors across layers. Why do early features remain accessible at the final layer?",
              target_skill_id: "sk_resid",
              criterion_label: "Explain why layer outputs sum linearly",
            }),
          );
        }

        // Targeted revision receives critic defect & removes the hint
        expect(bodyStr).toContain("explicit hint that spoils the answer");
        return anthropicText(
          "In a residual transformer, what mechanism allows information written by layer 0 to remain readable by the unembedding matrix at the final layer?",
        );
      },
    });

    const input: OralCheckQuestionInput = {
      curriculum: CURRICULUM,
      scope: { kind: "skill", skillId: "sk_resid" },
      checkKind: "mastery",
      questionIndex: 0,
      totalQuestions: 4,
      skills: SKILLS,
      edges: EDGES,
      priorItems: [],
    };
    // Type-level isolation check: OralCheckQuestionInput has no study history fields
    expect("recentTurns" in input).toBe(false);
    expect("threadIntroducedConcepts" in input).toBe(false);

    const out = await generateOralCheckQuestion(router, input);

    expect(callLog).toHaveLength(3); // Draft (Anthropic) + Critic (Gemini) + Revision (Anthropic)
    expect(out.questionMd).not.toContain("Hint:");
    expect(out.questionMd.endsWith("?")).toBe(true);
    expect(out.targetSkillId).toBe("sk_resid");
    expect(out.criterionLabel).toBe("Explain why layer outputs sum linearly");
    expect(out.verification.status).toBe("revised_and_verified");
    expect(out.verification.cross_model).toBe(true);
    expect(out.verification.tutor_provider).toBe("anthropic");
    expect(out.verification.critic_provider).toBe("gemini");
    expect(out.verification.revision_applied).toBe(true);
    expect(out.verification.issues_caught.some((i) => i.includes("hint"))).toBe(true);
    expect(out.verification.remaining_flags).toEqual([]);
    expect(out.costUsd).toBeGreaterThan(0);
  });

  it("enforces forbiddenDownstreamTerms ONLY on mastery+skill scope and allows cross-tier terms on placement+overall probes", async () => {
    const promptsSeen: string[] = [];

    // 1) Placement + Overall: allows probing higher-tier `gate_proj` cleanly and adapts STEP UP after pass
    const placementRouter = createAiRouter({
      apiKeys: { anthropic: "sk-ant-test", gemini: "AIzaSyTestKey1234567890" },
      fetchImpl: async (url, init) => {
        const bodyStr = String(init?.body ?? "");
        promptsSeen.push(bodyStr);
        if (String(url).includes("generativelanguage.googleapis.com")) {
          expect(bodyStr).toContain("Deterministic Pre-Check: Passed");
          return geminiJson({
            approved: true,
            checks: VERIFIED_META.checks,
            issues: [],
            revision_instructions: "",
          });
        }
        return anthropicText(
          JSON.stringify({
            question_md:
              "How does the elementwise product with gate_proj in a SwiGLU block change feature selectivity compared to a standard ReLU MLP?",
            target_skill_id: "sk_mlp",
            criterion_label: "Explain gated MLP computation",
          }),
        );
      },
    });

    const placementOut = await generateOralCheckQuestion(placementRouter, {
      curriculum: CURRICULUM,
      scope: { kind: "overall" },
      checkKind: "placement",
      questionIndex: 1,
      totalQuestions: 4,
      skills: SKILLS,
      edges: EDGES,
      priorItems: [makeAnsweredItem()],
    });

    expect(promptsSeen[0]).toContain("STEP UP");
    expect(placementOut.verification.status).toBe("verified");
    expect(placementOut.verification.revision_applied).toBe(false);
    expect(placementOut.targetSkillId).toBe("sk_mlp");

    // 2) Mastery + Skill: flags stubborn downstream `gate_proj` ambush without discarding critic output
    let masteryAnthropicCalls = 0;
    const masteryRouter = createAiRouter({
      apiKeys: { anthropic: "sk-ant-test", gemini: "AIzaSyTestKey1234567890" },
      fetchImpl: async (url, init) => {
        const bodyStr = String(init?.body ?? "");
        if (String(url).includes("generativelanguage.googleapis.com")) {
          expect(bodyStr).toContain("FORBIDDEN_UNINTRODUCED_TERM");
          return geminiJson({
            approved: false,
            checks: { ...VERIFIED_META.checks, no_unintroduced_ambush: false },
            issues: ["Used downstream term gate_proj during Residual Stream mastery check."],
            revision_instructions: "Stay strictly within Residual Stream terms.",
          });
        }
        masteryAnthropicCalls += 1;
        if (masteryAnthropicCalls === 1) {
          return anthropicText(
            JSON.stringify({
              question_md: "How does gate_proj read from the residual stream?",
              target_skill_id: "sk_resid",
              criterion_label: "Trace how unembedding reads from the residual stream",
            }),
          );
        }
        // Revision stubbornly retains forbidden term -> must return status "flagged"
        return anthropicText("Why does gate_proj interact with residual stream directions?");
      },
    });

    const masteryOut = await generateOralCheckQuestion(masteryRouter, {
      curriculum: CURRICULUM,
      scope: { kind: "skill", skillId: "sk_resid" },
      checkKind: "mastery",
      questionIndex: 1,
      totalQuestions: 4,
      skills: SKILLS,
      edges: EDGES,
      priorItems: [makeAnsweredItem()],
    });

    expect(masteryOut.verification.status).toBe("flagged");
    expect(masteryOut.verification.revision_applied).toBe(true);
    expect(masteryOut.verification.checks.no_unintroduced_ambush).toBe(false);
    expect(masteryOut.verification.issues_caught.some((i) => i.includes("gate_proj"))).toBe(true);
    expect(masteryOut.verification.remaining_flags.some((f) => f.includes("gate_proj"))).toBe(true);
  });
});

describe("evaluateOralCheckAnswer", () => {
  const baseEvalInput = (
    overrides: Partial<OralCheckEvaluateInput> = {},
  ): OralCheckEvaluateInput => ({
    curriculum: CURRICULUM,
    scope: { kind: "skill", skillId: "sk_resid" },
    checkKind: "mastery",
    questionItem: {
      questionIndex: 0,
      questionMd: "Why does adding layer outputs preserve earlier features in the residual stream?",
      targetSkillId: "sk_resid",
      criterionLabel: "Explain why layer outputs sum linearly",
    },
    answerMd: "Each layer adds to the running vector rather than overwriting it.",
    skills: SKILLS,
    priorItems: [],
    ...overrides,
  });

  it("clamps demonstratedScore strictly to pass/partial/fail bounds and suppresses flashcards on pass", async () => {
    const cases: Array<{
      outcome: "pass" | "partial" | "fail";
      rawScore: number;
      expectedScore: number;
    }> = [
      { outcome: "pass", rawScore: 0.45, expectedScore: 0.72 },
      { outcome: "partial", rawScore: 0.95, expectedScore: 0.72 },
      { outcome: "partial", rawScore: 0.12, expectedScore: 0.35 },
      { outcome: "fail", rawScore: 0.68, expectedScore: 0.35 },
    ];

    for (const tc of cases) {
      const router = createAiRouter({
        apiKeys: { anthropic: "sk-ant-test" },
        fetchImpl: async () =>
          anthropicText(
            JSON.stringify({
              outcome: tc.outcome,
              demonstratedScore: tc.rawScore,
              feedback:
                "Captured the additive sum accurately. Would you like to explore unembedding next?",
              targetSkillId: "sk_resid",
              criterionLabel: "Explain why layer outputs sum linearly",
              newMisconceptions:
                tc.outcome === "fail"
                  ? [
                      {
                        summary: "Believes layers overwrite residual vectors.",
                        severity: "high",
                        skillId: "sk_nonexistent",
                        learnerQuote: "overwrites",
                      },
                    ]
                  : [],
              proposedFlashcard: {
                skill_id: "sk_nonexistent",
                card_type: "cloze",
                front_md: "Each block updates the residual stream by {{c1::addition}}.",
                back_md: "addition",
                explanation_md: "Linear sums preserve subspaces across layers.",
                proposal_reason: "Reinforce additive updates",
              },
            }),
          ),
      });

      const out = await evaluateOralCheckAnswer(router, baseEvalInput());
      expect(out.evaluation.outcome).toBe(tc.outcome);
      expect(out.evaluation.demonstratedScore).toBe(tc.expectedScore);
      expect(countQuestions(out.evaluation.feedback)).toBe(0);
      expect(out.costUsd).toBeGreaterThan(0);

      if (tc.outcome === "pass") {
        expect(out.evaluation.proposedFlashcard).toBeNull();
      } else {
        expect(out.evaluation.proposedFlashcard).not.toBeNull();
        expect(out.evaluation.proposedFlashcard?.skill_id).toBe("sk_resid");
      }

      if (tc.outcome === "fail") {
        expect(out.evaluation.newMisconceptions[0]?.skillId).toBe("sk_resid");
      }
    }
  });

  it("strips proposedFlashcard when KaTeX or cloze syntax is invalid", async () => {
    const invalidCards = [
      {
        skill_id: "sk_resid",
        card_type: "basic" as const,
        front_md: "Compute $\\frac{1}{2$ of the residual norm.",
        back_md: "Unbalanced KaTeX",
        explanation_md: null,
        proposal_reason: "Broken math",
      },
      {
        skill_id: "sk_resid",
        card_type: "cloze" as const,
        front_md: "Missing cloze braces completely.",
        back_md: "addition",
        explanation_md: null,
        proposal_reason: "Invalid cloze",
      },
    ];

    for (const badCard of invalidCards) {
      const router = createAiRouter({
        apiKeys: { anthropic: "sk-ant-test" },
        fetchImpl: async () =>
          anthropicText(
            JSON.stringify({
              outcome: "partial",
              demonstratedScore: 0.52,
              feedback: "Missed the linear projection step into vocabulary logits.",
              targetSkillId: "sk_resid",
              criterionLabel: "Trace how unembedding reads from the residual stream",
              newMisconceptions: [],
              proposedFlashcard: badCard,
            }),
          ),
      });

      const out = await evaluateOralCheckAnswer(router, baseEvalInput());
      expect(out.evaluation.outcome).toBe("partial");
      expect(out.evaluation.demonstratedScore).toBe(0.52);
      expect(out.evaluation.proposedFlashcard).toBeNull();
    }
  });
});

describe("synthesizeOralCheckVerdict", () => {
  it("produces valid skill-scope verdict with guaranteed skillScores, zero trailing question, and next-skill fallback", async () => {
    const router = createAiRouter({
      apiKeys: { anthropic: "sk-ant-test" },
      fetchImpl: async () =>
        anthropicText(
          JSON.stringify({
            overallScore: 0.86,
            outcome: "passed",
            headline: "Placed at Strong — residual stream verified?",
            summaryMd:
              "Demonstrated accurate understanding of additive updates and unembedding readouts. Ready to move on to MLPs?",
            breakdown: [
              {
                label: "Explain why layer outputs sum linearly",
                skillId: "sk_wrong_id",
                status: "pass",
                note: "Clear explanation of additive skip connections. Want to review?",
              },
              {
                label: "Trace how unembedding reads from the residual stream",
                skillId: "sk_resid",
                status: "pass",
                note: "Correctly identified linear projection onto vocabulary logits.",
              },
            ],
            // Deliberately empty to verify guaranteed skill-scope entry!
            skillScores: [],
            recommendedNextAction: "next_skill",
            recommendedSkillId: null,
          }),
        ),
    });

    const input: OralCheckVerdictInput = {
      curriculum: CURRICULUM,
      scope: { kind: "skill", skillId: "sk_resid" },
      checkKind: "placement",
      skills: SKILLS,
      edges: EDGES,
      answeredItems: [
        makeAnsweredItem({ questionIndex: 0 }),
        makeAnsweredItem({
          questionIndex: 1,
          criterionLabel: "Trace how unembedding reads from the residual stream",
          evaluation: {
            outcome: "pass",
            demonstratedScore: 0.84,
            feedback: "Accurately linked residual vectors to unembedding logits.",
            targetSkillId: "sk_resid",
            criterionLabel: "Trace how unembedding reads from the residual stream",
            newMisconceptions: [],
            proposedFlashcard: null,
          },
        }),
      ],
    };

    const out = await synthesizeOralCheckVerdict(router, input);

    // Conforms strictly to canonical OralCheckVerdictSchema once skillDeltas are attached
    const parsed = OralCheckVerdictSchema.parse({ ...out.verdictBase, skillDeltas: [] });
    expect(parsed.outcome).toBe("passed");
    expect(parsed.overallScore).toBe(0.86);
    expect(countQuestions(parsed.headline)).toBe(0);
    expect(countQuestions(parsed.summaryMd)).toBe(0);
    expect(parsed.breakdown.every((b) => countQuestions(b.note) === 0)).toBe(true);
    expect(parsed.breakdown.every((b) => b.skillId === "sk_resid")).toBe(true);
    expect(out.skillScores).toEqual([{ skillId: "sk_resid", score: 0.86 }]);
    // Projected sk_resid as proficient -> selectNextRecommendedSkillId unlocks sk_mlp!
    expect(parsed.recommendedSkillId).toBe("sk_mlp");
    expect(out.costUsd).toBeGreaterThan(0);
  });

  it("produces overall-scope verdict with entries for every assessed skill, drops unassessed hallucinations, and clamps drifted score", async () => {
    const router = createAiRouter({
      apiKeys: { anthropic: "sk-ant-test" },
      fetchImpl: async () =>
        anthropicText(
          JSON.stringify({
            // Inflated far above empirical items (0.85 and 0.30 -> mean 0.575)
            overallScore: 0.92,
            outcome: "passed",
            headline: "Building — strong fundamentals with MLP gating gaps",
            summaryMd:
              "Residual stream intuition is solid, while SwiGLU gating mechanics need focused study.\nShould we study MLPs next?",
            breakdown: [
              {
                label: "Residual Stream",
                skillId: "sk_resid",
                status: "pass",
                note: "Verified additive residual transport.",
              },
              {
                label: "Gated MLP Circuits",
                skillId: "sk_mlp",
                status: "gap",
                note: "Could not explain how the gating branch modulates activations.",
              },
            ],
            // Omits sk_mlp (must be backfilled!) and hallucinates untested sk_attn (must be dropped!)
            skillScores: [
              { skillId: "sk_resid", score: 0.86 },
              { skillId: "sk_attn", score: 0.9 },
            ],
            recommendedNextAction: "study_gaps",
            recommendedSkillId: null,
          }),
        ),
    });

    const out = await synthesizeOralCheckVerdict(router, {
      curriculum: CURRICULUM,
      scope: { kind: "overall" },
      checkKind: "mastery",
      skills: SKILLS,
      edges: EDGES,
      answeredItems: [
        makeAnsweredItem({
          questionIndex: 0,
          targetSkillId: "sk_resid",
          evaluation: {
            outcome: "pass",
            demonstratedScore: 0.85,
            feedback: "Solid explanation of residual addition.",
            targetSkillId: "sk_resid",
            criterionLabel: "Explain why layer outputs sum linearly",
            newMisconceptions: [],
            proposedFlashcard: null,
          },
        }),
        makeAnsweredItem({
          questionIndex: 1,
          questionMd: "What role does the gating projection play in a SwiGLU MLP block?",
          targetSkillId: "sk_mlp",
          criterionLabel: "Explain gated MLP computation",
          answerMd: "It normalizes token embeddings.",
          evaluation: {
            outcome: "fail",
            demonstratedScore: 0.3,
            feedback:
              "Confused MLP gating with normalization; missed elementwise multiplicative modulation.",
            targetSkillId: "sk_mlp",
            criterionLabel: "Explain gated MLP computation",
            newMisconceptions: [],
            proposedFlashcard: null,
          },
        }),
      ],
    });

    const parsed = OralCheckVerdictSchema.parse({ ...out.verdictBase, skillDeltas: [] });
    // Mean is 0.575, clamped within +0.12 => 0.695 -> outcome "developing"
    expect(parsed.overallScore).toBeCloseTo(0.695, 4);
    expect(parsed.outcome).toBe("developing");
    expect(countQuestions(parsed.summaryMd)).toBe(0);
    expect(parsed.recommendedSkillId).toBe("sk_mlp");
    expect(out.skillScores).toEqual([
      { skillId: "sk_resid", score: 0.86 },
      { skillId: "sk_mlp", score: 0.3 },
    ]);
  });

  it("throws when called with zero answered items", async () => {
    const router = createAiRouter({
      apiKeys: { anthropic: "sk-ant-test" },
      fetchImpl: async () => anthropicText("{}"),
    });
    await expect(
      synthesizeOralCheckVerdict(router, {
        curriculum: CURRICULUM,
        scope: { kind: "overall" },
        checkKind: "placement",
        skills: SKILLS,
        edges: EDGES,
        answeredItems: [],
      }),
    ).rejects.toThrow("at least one answered item");
  });
});
