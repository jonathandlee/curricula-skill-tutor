import { describe, expect, it } from "vitest";
import {
  AnswerOralCheckRequestSchema,
  createId,
  isValidPrefixedId,
  MasterySignalSchema,
  OralCheckAnswerEvaluationSchema,
  OralCheckBreakdownItemSchema,
  OralCheckBreakdownStatusSchema,
  OralCheckKindSchema,
  OralCheckOutcomeSchema,
  OralCheckQuestionItemSchema,
  type OralCheckRecord,
  OralCheckRecordSchema,
  OralCheckSkillDeltaSchema,
  OralCheckStatusSchema,
  OralCheckVerdictSchema,
  StartOralCheckRequestSchema,
} from "../src/index.js";

const SAMPLE_VERIFICATION = {
  status: "verified" as const,
  tutor_provider: "anthropic" as const,
  tutor_model: "claude-sonnet-4-5",
  critic_provider: "gemini" as const,
  critic_model: "gemini-2.5-flash",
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

describe("Oral Check IDs and Zod schemas", () => {
  it("generates and validates chk_ prefixed ULIDs", () => {
    const id = createId("chk", 1_735_000_000_000);
    expect(id.startsWith("chk_")).toBe(true);
    expect(isValidPrefixedId(id, "chk")).toBe(true);
    expect(isValidPrefixedId(id)).toBe(true);
    expect(isValidPrefixedId(id, "trn")).toBe(false);
  });

  it("validates oral check enum schemas and oral_check MasterySignal", () => {
    expect(OralCheckKindSchema.parse("placement")).toBe("placement");
    expect(OralCheckKindSchema.parse("mastery")).toBe("mastery");
    expect(OralCheckKindSchema.safeParse("diagnostic").success).toBe(false);

    expect(OralCheckStatusSchema.parse("in_progress")).toBe("in_progress");
    expect(OralCheckStatusSchema.parse("completed")).toBe("completed");
    expect(OralCheckStatusSchema.parse("abandoned")).toBe("abandoned");

    expect(OralCheckOutcomeSchema.parse("passed")).toBe("passed");
    expect(OralCheckOutcomeSchema.parse("developing")).toBe("developing");
    expect(OralCheckOutcomeSchema.parse("needs_foundation")).toBe("needs_foundation");

    expect(OralCheckBreakdownStatusSchema.parse("pass")).toBe("pass");
    expect(OralCheckBreakdownStatusSchema.parse("partial")).toBe("partial");
    expect(OralCheckBreakdownStatusSchema.parse("gap")).toBe("gap");

    expect(
      MasterySignalSchema.parse({ kind: "oral_check", checkKind: "placement", score: 0.85 }),
    ).toEqual({ kind: "oral_check", checkKind: "placement", score: 0.85 });
    expect(
      MasterySignalSchema.safeParse({ kind: "oral_check", checkKind: "mastery", score: 1.2 })
        .success,
    ).toBe(false);
  });

  it("validates StartOralCheckRequestSchema defaults and bounds", () => {
    const defaulted = StartOralCheckRequestSchema.parse({ scope: { kind: "overall" } });
    expect(defaulted).toEqual({ scope: { kind: "overall" }, totalQuestions: 4 });

    const explicit = StartOralCheckRequestSchema.parse({
      scope: { kind: "skill", skillId: "sk_01TESTSKILL00000000000001" },
      totalQuestions: 6,
      restart: true,
      checkKind: "mastery",
    });
    expect(explicit.totalQuestions).toBe(6);
    expect(explicit.restart).toBe(true);
    expect(explicit.checkKind).toBe("mastery");

    expect(
      StartOralCheckRequestSchema.safeParse({
        scope: { kind: "overall" },
        totalQuestions: 1,
      }).success,
    ).toBe(false);
    expect(
      StartOralCheckRequestSchema.safeParse({
        scope: { kind: "overall" },
        totalQuestions: 7,
      }).success,
    ).toBe(false);
    expect(
      StartOralCheckRequestSchema.safeParse({
        scope: { kind: "overall" },
        totalQuestions: 3.5,
      }).success,
    ).toBe(false);
    expect(
      StartOralCheckRequestSchema.safeParse({
        scope: { kind: "skill", skillId: "   " },
      }).success,
    ).toBe(false);
  });

  it("validates AnswerOralCheckRequestSchema non-empty and max length constraints", () => {
    expect(AnswerOralCheckRequestSchema.parse({ answer: "  Attention routes values.  " })).toEqual({
      answer: "Attention routes values.",
    });
    expect(AnswerOralCheckRequestSchema.safeParse({ answer: "" }).success).toBe(false);
    expect(AnswerOralCheckRequestSchema.safeParse({ answer: "   \n\t  " }).success).toBe(false);
    expect(AnswerOralCheckRequestSchema.safeParse({ answer: "a".repeat(8000) }).success).toBe(true);
    expect(AnswerOralCheckRequestSchema.safeParse({ answer: "a".repeat(8001) }).success).toBe(
      false,
    );
  });

  it("validates OralCheckAnswerEvaluation, QuestionItem, BreakdownItem, SkillDelta, Verdict, and Record", () => {
    const minimalEval = OralCheckAnswerEvaluationSchema.parse({
      outcome: "pass",
      demonstratedScore: 0.9,
      feedback: "Accurate derivation of the residual stream invariant.",
      targetSkillId: "sk_01TESTSKILL00000000000001",
      criterionLabel: "Residual stream linearity",
    });
    expect(minimalEval.newMisconceptions).toEqual([]);
    expect(minimalEval.proposedFlashcard).toBeNull();

    expect(
      OralCheckAnswerEvaluationSchema.safeParse({
        outcome: "not_assessed",
        demonstratedScore: 0.5,
        feedback: "Not allowed in oral check.",
        targetSkillId: null,
        criterionLabel: null,
      }).success,
    ).toBe(false);

    const richEval = OralCheckAnswerEvaluationSchema.parse({
      outcome: "partial",
      demonstratedScore: 0.6,
      feedback: "Good intuition on QK circuits, but missed the OV value-output composition.",
      targetSkillId: "sk_01TESTSKILL00000000000001",
      criterionLabel: "QK vs OV decomposition",
      newMisconceptions: [
        {
          summary: "Conflated QK attention pattern weights with OV value projection.",
          severity: "medium",
          skillId: "sk_01TESTSKILL00000000000001",
          learnerQuote: "QK decides both where to attend and what vector gets written.",
        },
      ],
      proposedFlashcard: {
        skill_id: "sk_01TESTSKILL00000000000001",
        card_type: "basic",
        front_md: "What is the role of the OV circuit compared to the QK circuit?",
        back_md: "QK determines attention weights; OV determines what information is moved.",
        explanation_md: null,
        proposal_reason: "Address QK vs OV conflation found during oral check.",
      },
    });

    const item0 = OralCheckQuestionItemSchema.parse({
      questionIndex: 0,
      questionMd: "Why does the residual stream act as a shared communication channel?",
      targetSkillId: "sk_01TESTSKILL00000000000001",
      criterionLabel: "Residual stream linearity",
      verification: SAMPLE_VERIFICATION,
      answerMd: "Each layer adds linearly into the same vector space.",
      evaluation: minimalEval,
      proposedCardId: null,
      askedAt: "2026-12-19T05:00:00.000Z",
      answeredAt: "2026-12-19T05:01:00.000Z",
    });

    const item1 = OralCheckQuestionItemSchema.parse({
      questionIndex: 1,
      questionMd: "How do the QK and OV circuits separate routing from content?",
      targetSkillId: "sk_01TESTSKILL00000000000001",
      criterionLabel: "QK vs OV decomposition",
      verification: SAMPLE_VERIFICATION,
      answerMd: "QK decides both where to attend and what vector gets written.",
      evaluation: richEval,
      proposedCardId: "crd_01TESTCARD0000000000000001",
      askedAt: "2026-12-19T05:01:05.000Z",
      answeredAt: "2026-12-19T05:02:00.000Z",
    });

    expect(OralCheckQuestionItemSchema.safeParse({ ...item0, questionIndex: 6 }).success).toBe(
      false,
    );

    const breakdownItem = OralCheckBreakdownItemSchema.parse({
      label: "Residual stream linearity",
      skillId: "sk_01TESTSKILL00000000000001",
      status: "pass",
      note: "Explained additive updates cleanly.",
    });

    const delta = OralCheckSkillDeltaSchema.parse({
      skillId: "sk_01TESTSKILL00000000000001",
      skillTitle: "Residual Stream & Circuits",
      previousStatus: "unassessed",
      newStatus: "proficient",
      score: 0.78,
    });

    const verdict = OralCheckVerdictSchema.parse({
      overallScore: 0.78,
      outcome: "passed",
      headline: "Solid conceptual grasp with one OV detail to sharpen",
      summaryMd: "You explained residual stream linearity clearly and partially separated QK/OV.",
      breakdown: [
        breakdownItem,
        {
          label: "QK vs OV decomposition",
          skillId: "sk_01TESTSKILL00000000000001",
          status: "partial",
          note: "Review how OV projects source tokens before writing back.",
        },
      ],
      skillDeltas: [delta],
      recommendedNextAction: "practice",
      recommendedSkillId: "sk_01TESTSKILL00000000000001",
    });

    const record: OralCheckRecord = OralCheckRecordSchema.parse({
      id: createId("chk"),
      curriculumId: "cur_01TESTCUR00000000000000001",
      scope: { kind: "skill", skillId: "sk_01TESTSKILL00000000000001" },
      checkKind: "placement",
      status: "completed",
      totalQuestions: 4,
      answeredCount: 2,
      items: [item0, item1],
      verdict,
      priorStatusBySkillId: {
        sk_01TESTSKILL00000000000001: "unassessed",
      },
      costUsd: 0.0124,
      createdAt: "2026-12-19T05:00:00.000Z",
      updatedAt: "2026-12-19T05:02:10.000Z",
      completedAt: "2026-12-19T05:02:10.000Z",
    });
    expect(record.verdict?.outcome).toBe("passed");
    expect(record.priorStatusBySkillId.sk_01TESTSKILL00000000000001).toBe("unassessed");

    const inProgress = OralCheckRecordSchema.parse({
      ...record,
      status: "in_progress",
      answeredCount: 0,
      items: [
        {
          ...item0,
          answerMd: null,
          evaluation: null,
          answeredAt: null,
        },
      ],
      verdict: null,
      completedAt: null,
    });
    expect(inProgress.verdict).toBeNull();
    expect(inProgress.completedAt).toBeNull();

    expect(
      OralCheckRecordSchema.safeParse({
        ...record,
        priorStatusBySkillId: { sk_1: "invalid_status" },
      }).success,
    ).toBe(false);
    expect(
      OralCheckRecordSchema.safeParse({
        ...record,
        costUsd: -0.01,
      }).success,
    ).toBe(false);
  });
});
