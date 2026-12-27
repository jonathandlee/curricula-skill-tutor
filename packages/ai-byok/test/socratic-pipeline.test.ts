import { describe, expect, it } from "vitest";
import {
  buildStage2TutorPrompt,
  buildTurnContextPacket,
  createAiRouter,
  runSocraticTurn,
  type SocraticTurnInput,
} from "../src/index.js";

function baseInput(overrides: Partial<SocraticTurnInput> = {}): SocraticTurnInput {
  return {
    curriculum: {
      title: "Mechanistic Interpretability",
      goalPrompt: "Understand how transformers implement internal circuits.",
      domainKind: "computational",
      assumedBackground: ["Linear algebra"],
    },
    scope: { kind: "skill", skillId: "sk_resid" },
    mode: "study",
    skills: [
      {
        id: "sk_resid",
        title: "Residual Stream",
        summary: "Additive communication channel across layers.",
        tier: 0,
        status: "novice",
        expertiseBand: "novice",
        masteryCriteria: ["Explain why layer outputs sum linearly"],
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
    ],
    edges: [{ fromSkillId: "sk_resid", toSkillId: "sk_mlp", strength: "hard" }],
    activeMisconceptions: [],
    threadIntroducedConcepts: ["residual stream"],
    recentTurns: [],
    userMessage: "I think each transformer layer overwrites the previous hidden state.",
    ...overrides,
  };
}

function anthropicText(text: string): Response {
  return new Response(
    JSON.stringify({
      content: [{ type: "text", text }],
      usage: { input_tokens: 200, output_tokens: 80 },
    }),
    { status: 200 },
  );
}

function geminiJson(payload: unknown): Response {
  return new Response(
    JSON.stringify({
      candidates: [{ content: { parts: [{ text: JSON.stringify(payload) }] } }],
      usageMetadata: { promptTokenCount: 180, candidatesTokenCount: 70 },
    }),
    { status: 200 },
  );
}

describe("R18: 4-Stage Socratic Pipeline with Cross-Model Critic Gate & Conditional Revision", () => {
  it("triggers Gemini Critic rejection when Draft 1 ambushes with unintroduced gate_proj and runs Stage 4 targeted revision", async () => {
    const callLog: Array<{ url: string; body: string }> = [];
    let anthropicCallCount = 0;

    const router = createAiRouter({
      apiKeys: { anthropic: "sk-ant-test", gemini: "AIzaSyTestKey1234567890" },
      fetchImpl: async (url, init) => {
        const urlStr = String(url);
        const bodyStr = String(init?.body ?? "");
        callLog.push({ url: urlStr, body: bodyStr });

        if (urlStr.includes("generativelanguage.googleapis.com")) {
          // Stage 3: Independent Gemini Critic catches unintroduced `gate_proj`
          expect(bodyStr).toContain("gate_proj");
          expect(bodyStr).not.toContain("Stage 2 (Domain-Agnostic Socratic Tutor)");
          return geminiJson({
            approved: false,
            checks: {
              no_unintroduced_ambush: false,
              question_well_formed_and_aligned: true,
              no_self_spoil: true,
              matches_expertise_and_mode: true,
              matches_scope: true,
              no_sycophancy: true,
            },
            issues: ["Used unintroduced downstream term gate_proj before introducing MLP gating."],
            revision_instructions:
              "Remove gate_proj completely; explain residual addition with a simple vector sum example and ask 1 check question.",
          });
        }

        anthropicCallCount += 1;
        if (anthropicCallCount === 1) {
          // Stage 1: Grader
          return anthropicText(
            JSON.stringify({
              outcome: "fail",
              demonstrated_score: 0.2,
              walkthrough_requested: false,
              summary: "Learner believes layers overwrite rather than add to the residual stream.",
              new_misconceptions: [
                {
                  summary: "Thinks each layer overwrites the residual stream.",
                  learner_quote: "overwrites the previous hidden state",
                  severity: "high",
                  skill_id: "sk_resid",
                },
              ],
              resolved_misconception_ids: [],
              proposed_flashcard: {
                skill_id: "sk_resid",
                card_type: "cloze",
                front_md:
                  "Each transformer layer updates the residual stream by {{c1::adding}} its output.",
                backMd: undefined,
                back_md: "adding",
                explanation_md: "Skip connections preserve earlier features.",
                proposal_reason: "Correct overwrite misconception",
              },
              concepts_now_introduced: ["skip connection"],
              recommended_skill_id: null,
              next_turn_plan: {
                pedagogical_move: "explain_and_check",
                concepts_to_introduce_explicitly: ["skip connection"],
                focus_objective: "Explain residual addition clearly with a small worked example.",
              },
            }),
          );
        }

        if (anthropicCallCount === 2) {
          // Stage 2: Draft 1 ambushes with unintroduced `gate_proj`!
          return anthropicText(
            "Not quite — layers add to the residual stream via skip connections, and later gate_proj scales activations. How does gate_proj affect layer 0?",
          );
        }

        // Stage 4: Targeted Revision receives critic issue and removes `gate_proj`
        expect(bodyStr).toContain("gate_proj");
        expect(bodyStr).toContain("Remove gate_proj completely");
        return anthropicText(
          "Instead of overwriting, each layer adds its output vector to the running residual stream: if the stream starts as $[1, 0]$ and layer 1 outputs $[0, 2]$, the new stream is $[1, 2]$. What would the stream be after layer 2 adds $[3, -1]$?",
        );
      },
    });

    const out = await runSocraticTurn(router, baseInput());

    expect(callLog).toHaveLength(4); // Stage 1 + Stage 2 + Stage 3 (Gemini) + Stage 4 (Anthropic)
    expect(out.replyMd).not.toContain("gate_proj");
    expect(out.evaluation?.outcome).toBe("fail");
    expect(out.evaluation?.proposed_flashcard?.card_type).toBe("cloze");
    expect(out.verification.status).toBe("revised_and_verified");
    expect(out.verification.cross_model).toBe(true);
    expect(out.verification.tutor_provider).toBe("anthropic");
    expect(out.verification.critic_provider).toBe("gemini");
    expect(out.verification.revision_applied).toBe(true);
    expect(out.verification.issues_caught.some((i) => i.includes("gate_proj"))).toBe(true);
    expect(out.verification.remaining_flags).toEqual([]);
    expect(out.introducedConceptsToAdd).toContain("skip connection");
    expect(out.totalCostUsd).toBeGreaterThan(0);
  });

  it("marks turn as flagged (never discarding critic findings) when Stage 4 revision still fails checks", async () => {
    let anthropicCall = 0;
    const router = createAiRouter({
      apiKeys: { anthropic: "sk-ant-test" }, // single direct key fallback -> cross_model: false
      fetchImpl: async () => {
        anthropicCall += 1;
        if (anthropicCall === 1) {
          return anthropicText(
            JSON.stringify({
              outcome: "pass",
              demonstrated_score: 0.9,
              walkthrough_requested: false,
              summary: "Accurate explanation.",
              new_misconceptions: [],
              resolved_misconception_ids: [],
              // Should be stripped to null because outcome === "pass"!
              proposed_flashcard: {
                skill_id: "sk_resid",
                card_type: "basic",
                front_md: "Should be dropped?",
                back_md: "Yes",
                explanation_md: null,
                proposal_reason: "Unneeded on pass",
              },
              concepts_now_introduced: [],
              recommended_skill_id: null,
              next_turn_plan: {
                pedagogical_move: "probe_deeper",
                concepts_to_introduce_explicitly: [],
                focus_objective: "Deepen residual intuition.",
              },
            }),
          );
        }
        if (anthropicCall === 2) {
          return anthropicText("Great job! Now how does gate_proj work?");
        }
        if (anthropicCall === 3) {
          return anthropicText(
            JSON.stringify({
              approved: false,
              checks: {
                no_unintroduced_ambush: false,
                question_well_formed_and_aligned: true,
                no_self_spoil: true,
                matches_expertise_and_mode: true,
                matches_scope: true,
                no_sycophancy: false,
              },
              issues: ["Sycophancy opener and unintroduced gate_proj"],
              revision_instructions: "Remove praise and gate_proj.",
            }),
          );
        }
        // Revision stubbornly still includes `gate_proj` -> must be flagged!
        return anthropicText("Layers add linearly, so how does gate_proj change the stream?");
      },
    });

    const out = await runSocraticTurn(router, baseInput());
    expect(out.evaluation?.proposed_flashcard).toBeNull();
    expect(out.verification.cross_model).toBe(false);
    expect(out.verification.status).toBe("flagged");
    expect(out.verification.revision_applied).toBe(true);
    expect(out.verification.issues_caught.length).toBeGreaterThan(0);
    expect(out.verification.remaining_flags.some((f) => f.includes("gate_proj"))).toBe(true);
  });
});

describe("R19: Overall vs Skill scope, Study vs Test mode, opening turn, and 6-turn window", () => {
  it("opening turn (userMessage === null) skips Stage 1 cleanly and recommends a starter skill in overall scope", async () => {
    let calls = 0;
    const router = createAiRouter({
      apiKeys: { anthropic: "sk-ant-test", gemini: "AIzaSyTestKey1234567890" },
      fetchImpl: async (url) => {
        calls += 1;
        if (String(url).includes("generativelanguage.googleapis.com")) {
          return geminiJson({
            approved: true,
            checks: {
              no_unintroduced_ambush: true,
              question_well_formed_and_aligned: true,
              no_self_spoil: true,
              matches_expertise_and_mode: true,
              matches_scope: true,
              no_sycophancy: true,
            },
            issues: [],
            revision_instructions: "",
          });
        }
        return anthropicText(
          "To understand transformer circuits end-to-end, we start with how layers communicate through a shared vector highway called the residual stream. Which part of that picture feels most familiar to you so far?",
        );
      },
    });

    const out = await runSocraticTurn(
      router,
      baseInput({ scope: { kind: "overall" }, userMessage: null }),
    );
    expect(calls).toBe(2); // ONLY Stage 2 Tutor + Stage 3 Critic (Stage 1 skipped!)
    expect(out.evaluation).toBeNull();
    expect(out.verification.status).toBe("verified");
    expect(out.recommendedSkillId).toBe("sk_resid");
  });

  it("produces distinct prompts for overall vs skill scope, study vs test mode, and caps recentTurns at 6", () => {
    const manyTurns = Array.from({ length: 10 }, (_, i) => ({
      role: (i % 2 === 0 ? "user" : "assistant") as "user" | "assistant",
      contentMd: `Turn ${i + 1}`,
    }));

    const overallStudyCtx = buildTurnContextPacket(
      baseInput({ scope: { kind: "overall" }, mode: "study", recentTurns: manyTurns }),
    );
    expect(overallStudyCtx.recentTurns).toHaveLength(6);
    expect(overallStudyCtx.recentTurns[0]?.contentMd).toBe("Turn 5");

    const skillTestCtx = buildTurnContextPacket(
      baseInput({ scope: { kind: "skill", skillId: "sk_resid" }, mode: "test" }),
    );
    expect(skillTestCtx.forbiddenDownstreamTerms).toContain("gate_proj");

    const overallStudyPrompt = buildStage2TutorPrompt(
      overallStudyCtx,
      null,
      {
        pedagogical_move: "explain_and_check",
        concepts_to_introduce_explicitly: [],
        focus_objective: "Orient learner.",
      },
      null,
    );
    const skillTestPrompt = buildStage2TutorPrompt(
      skillTestCtx,
      null,
      {
        pedagogical_move: "strict_exam_probe",
        concepts_to_introduce_explicitly: [],
        focus_objective: "Test residual stream.",
      },
      null,
    );

    expect(overallStudyPrompt.system).toContain("SCOPE = OVERALL GOAL");
    expect(overallStudyPrompt.system).toContain("worked example");
    expect(skillTestPrompt.system).toContain("SCOPE = SINGLE SKILL");
    expect(skillTestPrompt.system).toContain("ZERO hints");
    expect(skillTestPrompt.messages[0]?.content).toContain("gate_proj");
  });

  it("runs cross-model Socratic verification over a single OpenRouter key (Anthropic Tutor + Gemini Critic)", async () => {
    const modelsSeen: string[] = [];
    const router = createAiRouter({
      apiKeys: { openrouter: "sk-or-v1-single-key" },
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(String(init?.body)) as { model: string };
        modelsSeen.push(body.model);
        const content =
          modelsSeen.length === 1
            ? "The residual stream is an additive vector space shared across transformer blocks: if $x_0 = [1, 0]$ and block 1 outputs $[0, 2]$, then $x_1 = [1, 2]$. What does block 2 produce if it adds $[2, -1]$?"
            : JSON.stringify({
                approved: true,
                checks: {
                  no_unintroduced_ambush: true,
                  question_well_formed_and_aligned: true,
                  no_self_spoil: true,
                  matches_expertise_and_mode: true,
                  matches_scope: true,
                  no_sycophancy: true,
                },
                issues: [],
                revision_instructions: "",
              });
        return new Response(
          JSON.stringify({
            model: body.model,
            choices: [{ message: { content }, finish_reason: "stop" }],
            usage: { prompt_tokens: 150, completion_tokens: 60 },
          }),
          { status: 200 },
        );
      },
    });

    const out = await runSocraticTurn(router, baseInput({ userMessage: null }));
    expect(modelsSeen).toEqual(["anthropic/claude-sonnet-5.5", "google/gemini-4-neon"]);
    expect(out.verification.cross_model).toBe(true);
    expect(out.verification.status).toBe("verified");
    expect(out.verification.tutor_provider).toBe("openrouter");
    expect(out.verification.critic_provider).toBe("openrouter");
  });
});
