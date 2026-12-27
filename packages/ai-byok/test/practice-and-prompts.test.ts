import { buildColabNotebook } from "@curricula/core";
import { describe, expect, it } from "vitest";
import {
  buildPracticeGenerationPrompt,
  createAiRouter,
  generatePracticeItem,
  generateReadingQuiz,
  gradePracticeSubmission,
  gradeReadingQuiz,
  planCurriculum,
} from "../src/index.js";

function anthropicJson(payload: unknown): Response {
  return new Response(
    JSON.stringify({
      content: [{ type: "text", text: JSON.stringify(payload) }],
      usage: { input_tokens: 300, output_tokens: 200 },
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

describe("R10: Domain-agnostic practice generation (non-Python for Jazz & Law, Colab for computational)", () => {
  it("Jazz Harmony produces non-computational applied_creative practice with zero Python/Colab", async () => {
    const input = {
      curriculumTitle: "Jazz Harmony",
      goalPrompt: "Voice-lead ii-V-I progressions smoothly across all 12 keys",
      domainKind: "applied_creative" as const,
      itemKind: "project" as const,
      skills: [
        {
          id: "sk_251",
          title: "ii-V-I Guide-Tone Voice Leading",
          summary: "Connect 3rds and 7ths smoothly",
          masteryCriteria: ["Resolve 7th of ii down a half-step to 3rd of V"],
        },
      ],
    };

    const prompt = buildPracticeGenerationPrompt(input);
    expect(prompt.expectedFormat).toBe("applied_creative");
    expect(prompt.system).toMatch(/DO NOT require Python/i);

    // Even if an upstream LLM erroneously returns computational fields, post-guard enforces R10!
    const router = createAiRouter({
      apiKeys: { anthropic: "sk-ant-test" },
      fetchImpl: async () =>
        anthropicJson({
          itemKind: "project",
          format: "computational",
          title: "ii-V-I Voice Leading Etude in Bb and Eb",
          promptMd: "Write rootless Type A and Type B voicings for ii-V-I in Bb and Eb.",
          skillIds: ["sk_251"],
          rubric: [
            {
              id: "c1",
              title: "Guide-tone resolution",
              description: "Smooth 7->3 motion",
              weight: 2,
            },
            { id: "c2", title: "Tension choices", description: "Idiomatic 9ths/13ths", weight: 2 },
          ],
          starterCode: "def should_be_stripped(): pass",
          colabCells: [{ id: "bad", cellType: "code", source: "print('nope')" }],
          estimatedMinutes: 45,
        }),
    });

    const res = await generatePracticeItem(router, input);
    expect(res.item.format).toBe("applied_creative");
    expect(res.item.starterCode).toBeNull();
    expect(res.item.colabCells).toBeNull();
    expect(res.item.rubric.reduce((s, c) => s + c.weight, 0)).toBeCloseTo(1, 3);
  });

  it("Constitutional Law produces case_study / written_analysis with zero Python/Colab", async () => {
    const lawPrompt = buildPracticeGenerationPrompt({
      curriculumTitle: "Constitutional Law",
      goalPrompt: "Analyze Dormant Commerce Clause challenges to state regulations",
      domainKind: "conceptual_humanities",
      itemKind: "project",
      skills: [
        {
          id: "sk_dcc",
          title: "Dormant Commerce Clause",
          summary: "Distinguish facial discrimination from Pike balancing",
          masteryCriteria: ["Apply strict scrutiny vs Pike balancing test"],
        },
      ],
    });
    expect(lawPrompt.expectedFormat).toBe("case_study");
    expect(lawPrompt.system).toMatch(/DO NOT require Python/i);

    const router = createAiRouter({
      apiKeys: { anthropic: "sk-ant-test" },
      fetchImpl: async () =>
        anthropicJson({
          itemKind: "exercise",
          format: "written_analysis",
          title: "Dormant Commerce Clause Issue Spotter",
          promptMd: "Draft a structured IRAC memo evaluating State X's milk-packaging statute.",
          skillIds: ["sk_dcc"],
          rubric: [
            {
              id: "c1",
              title: "Discrimination analysis",
              description: "Identifies burden",
              weight: 0.5,
            },
            { id: "c2", title: "Pike balancing", description: "Weighs local benefit", weight: 0.5 },
          ],
          starterCode: null,
          colabCells: null,
          estimatedMinutes: 30,
        }),
    });

    const res = await generatePracticeItem(router, {
      curriculumTitle: "Constitutional Law",
      goalPrompt: "Analyze Dormant Commerce Clause challenges",
      domainKind: "conceptual_humanities",
      itemKind: "exercise",
      skills: [
        {
          id: "sk_dcc",
          title: "Dormant Commerce Clause",
          summary: "Distinguish facial discrimination from Pike balancing",
          masteryCriteria: ["Apply strict scrutiny vs Pike balancing test"],
        },
      ],
    });
    expect(res.item.format).toBe("written_analysis");
    expect(res.item.starterCode).toBeNull();
    expect(res.item.colabCells).toBeNull();
  });

  it("computational domain produces computational practice with valid Colab notebook export and transparent grading", async () => {
    const router = createAiRouter({
      apiKeys: { anthropic: "sk-ant-test" },
      fetchImpl: async (_url, init) => {
        const body = String(init?.body);
        if (body.includes("SUBMISSION")) {
          return anthropicJson({
            score: 0.1, // intentionally wrong to verify server/code recomputes exact weighted rubric score
            passed: false,
            criterionResults: [
              { criterionId: "c1", score: 0.9, met: true, feedbackMd: "Accurate residual patch." },
              { criterionId: "c2", score: 0.8, met: true, feedbackMd: "Clear logit diff plot." },
            ],
            feedbackMd: "Strong causal intervention.",
            misconceptions: [],
          });
        }
        return anthropicJson({
          itemKind: "exercise",
          format: "computational",
          title: "PyTorch Activation Patching",
          promptMd: "Patch clean activations into a corrupted run and measure logit recovery.",
          skillIds: ["sk_patch"],
          rubric: [
            {
              id: "c1",
              title: "Patching hook",
              description: "Replaces resid_pre cleanly",
              weight: 0.6,
            },
            {
              id: "c2",
              title: "Logit metric",
              description: "Computes normalized recovery",
              weight: 0.4,
            },
          ],
          starterCode: "import torch\ndef patch_resid(clean, corrupt): raise NotImplementedError",
          colabCells: [
            { id: "intro", cellType: "markdown", source: "# Activation Patching" },
            { id: "code", cellType: "code", source: "def patch_resid(clean, corrupt):\n    pass" },
          ],
          estimatedMinutes: 35,
        });
      },
    });

    const gen = await generatePracticeItem(router, {
      curriculumTitle: "Mechanistic Interpretability",
      goalPrompt: "Apply activation patching in PyTorch",
      domainKind: "computational",
      itemKind: "exercise",
      skills: [
        {
          id: "sk_patch",
          title: "Activation Patching",
          summary: "Causal interventions on residual states",
          masteryCriteria: ["Implement clean-to-corrupt activation patching"],
        },
      ],
    });
    expect(gen.item.format).toBe("computational");
    expect(gen.item.starterCode).toContain("patch_resid");
    expect(gen.item.colabCells?.length).toBe(2);

    const nb = buildColabNotebook({
      id: "prc_1",
      curriculumId: "cur_1",
      createdAt: "2026-12-14T00:00:00Z",
      ...gen.item,
    });
    expect(nb.nbformat).toBe(4);
    expect(JSON.stringify(nb)).not.toContain("_OBFUSCATED_TEST_SUITE_B64");

    const graded = await gradePracticeSubmission(router, {
      curriculumTitle: "Mechanistic Interpretability",
      domainKind: "computational",
      item: gen.item,
      submissionText: "def patch_resid(clean, corrupt): return clean",
    });
    // Weighted score: 0.6 * 0.9 + 0.4 * 0.8 = 0.86 -> passed: true
    expect(graded.grade.score).toBe(0.86);
    expect(graded.grade.passed).toBe(true);
  });
});

describe("Curriculum planning & domain-agnostic reading quiz prompts", () => {
  it("planCurriculum breaks accidental cycles and produces a valid cycle-free DAG", async () => {
    const router = createAiRouter({
      apiKeys: { anthropic: "sk-ant-test" },
      fetchImpl: async () =>
        anthropicJson({
          title: "Jazz Harmony Foundations",
          slug: "jazz-harmony",
          domainKind: "applied_creative",
          targetDepth: "practical_mastery",
          assumedBackground: ["Basic major scales"],
          skills: [
            {
              slug: "intervals-triads",
              title: "Intervals & Triads",
              summary: "Hear and spell diatonic intervals",
              masteryCriteria: ["Spell all triads"],
              keyTerms: ["major third", "triad"],
            },
            {
              slug: "seventh-chords",
              title: "Seventh Chords",
              summary: "Build Maj7, m7, dom7, m7b5",
              masteryCriteria: ["Spell four seventh-chord qualities"],
              keyTerms: ["guide tones"],
            },
          ],
          // Intentional cycle (seventh-chords -> intervals-triads) should be broken safely
          edges: [
            { fromSlug: "intervals-triads", toSlug: "seventh-chords", strength: "hard" },
            { fromSlug: "seventh-chords", toSlug: "intervals-triads", strength: "soft" },
          ],
          readingSummaryMd: "Concise notes summary.",
        }),
    });

    const result = await planCurriculum(router, {
      goalPrompt: "Learn Jazz Harmony from intervals to ii-V-I voice leading",
      sourceText: "Notes on jazz chords and guide tones.",
    });
    expect(result.plan.domainKind).toBe("applied_creative");
    expect(result.plan.edges).toEqual([
      { fromSlug: "intervals-triads", toSlug: "seventh-chords", strength: "hard" },
    ]);
    expect(result.readingSummaryMd).toBe("Concise notes summary.");
  });

  it("generateReadingQuiz and gradeReadingQuiz work on pasted blog/notes readings", async () => {
    let call = 0;
    const router = createAiRouter({
      apiKeys: { anthropic: "sk-ant-test" },
      fetchImpl: async () => {
        call += 1;
        if (call === 1) {
          return anthropicJson({
            summaryMd: "- Residual stream carries additive features.",
            questions: [
              {
                id: "q1",
                kind: "mcq",
                promptMd: "How do layers interact with the residual stream?",
                options: ["Overwrite it", "Read and add linearly", "Drop tokens", "Sort heads"],
                referenceAnswer: "Read and add linearly",
                skillId: "sk_1",
              },
              {
                id: "q2",
                kind: "short_answer",
                promptMd: "Why does additivity enable direct logit attribution?",
                options: null,
                referenceAnswer:
                  "Unembedding is linear so each component's logit contribution sums.",
                skillId: "sk_1",
              },
            ],
          });
        }
        return anthropicJson({
          overallScore: 0.0,
          summaryMd: "Solid comprehension with minor gap on linearity.",
          questionGrades: [
            { questionId: "q1", correct: true, score: 1.0, feedbackMd: "Correct." },
            {
              questionId: "q2",
              correct: false,
              score: 0.5,
              feedbackMd: "Mention linear unembedding.",
            },
          ],
          misconceptions: [],
        });
      },
    });

    const quiz = await generateReadingQuiz(router, {
      curriculumTitle: "Mechanistic Interpretability",
      domainKind: "computational",
      reading: {
        title: "Transformer Circuits Blog Notes",
        sourceKind: "pasted_text",
        contentMd: "Each attention head and MLP reads from and adds back to the residual stream.",
      },
      skills: [{ id: "sk_1", title: "Residual Stream", summary: "Additive bus" }],
      questionCount: 2,
    });
    expect(quiz.questions).toHaveLength(2);

    const graded = await gradeReadingQuiz(router, {
      curriculumTitle: "Mechanistic Interpretability",
      domainKind: "computational",
      reading: {
        title: "Transformer Circuits Blog Notes",
        contentMd: "Each attention head and MLP reads from and adds back to the residual stream.",
      },
      questions: quiz.questions,
      answers: { q1: "Read and add linearly", q2: "Components add up." },
    });
    expect(graded.report.overallScore).toBe(0.75);
  });
});
