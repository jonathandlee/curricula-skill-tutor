import type {
  Flashcard,
  OralCheckRecord,
  SkillNode,
  TurnVerificationMeta,
  TutorTurn,
} from "@curricula/core";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OralCheckPanel } from "../src/components/OralCheckPanel";
import { ApiError, api } from "../src/lib/api";
import { TutorView } from "../src/views/TutorView";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const VERIFICATION: TurnVerificationMeta = {
  status: "verified",
  tutor_provider: "anthropic",
  tutor_model: "claude-sonnet-5-5",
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

const SKILL_UNASSESSED: SkillNode = {
  id: "sk_1",
  curriculumId: "cur_1",
  slug: "causal-patching",
  title: "Activation Patching",
  summary: "Isolate causal necessity via counterfactual interventions.",
  tier: 0,
  masteryCriteria: ["Distinguish causal necessity from correlation", "Design a clean patch"],
  keyTerms: ["causal necessity", "counterfactual"],
  introducedConcepts: [],
  claimedKnown: false,
  status: "unassessed",
  expertiseBand: "novice",
  conceptualScore: null,
  appliedScore: null,
  recallScore: null,
  confidence: 0,
  evidenceCount: 0,
  lastPracticedAt: null,
};

const SKILL_STARTED: SkillNode = {
  ...SKILL_UNASSESSED,
  id: "sk_2",
  slug: "induction-heads",
  title: "Induction Heads",
  summary: "Two-layer attention circuit for in-context copying.",
  tier: 1,
  status: "developing",
  expertiseBand: "developing",
  conceptualScore: 0.58,
  confidence: 0.45,
  evidenceCount: 2,
};

const PROPOSED_CARD: Flashcard = {
  id: "fc_gap_1",
  curriculumId: "cur_1",
  skillId: "sk_1",
  noteGroupId: "ng_1",
  cardType: "basic",
  status: "proposed",
  source: "misconception",
  proposalReason: "Distinguish necessity vs sufficiency in activation patching.",
  misconceptionId: "mis_1",
  frontMd: "What distinguishes **causal necessity** from sufficiency in activation patching?",
  backMd: "Necessity tests whether ablating the component degrades the metric.",
  explanationMd: null,
  clozeIndex: null,
  fsrsState: "New",
  dueAt: "2026-12-19T00:00:00.000Z",
  stability: 0,
  difficulty: 0,
  scheduledDays: 0,
  learningSteps: 0,
  reps: 0,
  lapses: 0,
  lastReviewAt: null,
  buriedUntil: null,
  createdAt: "2026-12-19T00:00:00.000Z",
};

function makeTurn(
  id: string,
  outcome: "pass" | "partial" | "fail" | "not_assessed",
  summary: string,
): TutorTurn {
  return {
    id,
    threadId: "thr_1",
    turnIndex: 0,
    role: "assistant",
    mode: "study",
    contentMd: `Reply for ${outcome}.`,
    assessment: {
      outcome,
      demonstrated_score: outcome === "pass" ? 0.9 : outcome === "partial" ? 0.55 : 0.2,
      walkthrough_requested: false,
      summary,
      new_misconceptions: [],
      resolved_misconception_ids: [],
      proposed_flashcard: null,
      concepts_now_introduced: [],
      recommended_skill_id: null,
      next_turn_plan: {
        pedagogical_move: "probe_deeper",
        concepts_to_introduce_explicitly: [],
        focus_objective: "Check causal necessity",
      },
    },
    verification: VERIFICATION,
    recommendedSkillId: null,
    proposedCardId: null,
    costUsd: 0.001,
    createdAt: "2026-12-19T00:00:00.000Z",
  };
}

describe("TutorView — Oral Check entry point & Study/Test per-turn evaluation chips", () => {
  it("keeps Study/Test toggle, shows Placement Check vs Mastery Check by skill state, and renders subtle evaluation chips", async () => {
    vi.spyOn(api, "getTutorThread").mockResolvedValue({
      thread: {
        id: "thr_1",
        curriculumId: "cur_1",
        scope: { kind: "skill", skillId: "sk_1" },
        mode: "study",
        introducedConcepts: [],
        createdAt: "2026-12-19T00:00:00.000Z",
        updatedAt: "2026-12-19T00:00:00.000Z",
      },
      turns: [
        makeTurn("t_pass", "pass", "Accurately explained counterfactual patching."),
        makeTurn("t_partial", "partial", "Correct direction but missed clean/corrupted baseline."),
        makeTurn("t_fail", "fail", "Confused correlation with causal necessity."),
        makeTurn("t_skip", "not_assessed", "Opening turn without learner answer."),
      ],
      activeMisconceptions: [],
      skill: SKILL_UNASSESSED,
    });

    const listChecksSpy = vi
      .spyOn(api, "listOralChecks")
      .mockResolvedValueOnce({
        activeCheck: null,
        history: [],
        suggestedKind: "placement",
      })
      .mockResolvedValueOnce({
        activeCheck: null,
        history: [],
        suggestedKind: "mastery",
      });

    const baseProps = {
      curriculumId: "cur_1",
      curriculumTitle: "Mechanistic Interpretability",
      goalPrompt: "Understand transformer circuits.",
      skills: [SKILL_UNASSESSED, SKILL_STARTED],
      proposedCardsById: {},
      onScopeChange: vi.fn(),
      onSkillUpdated: vi.fn(),
      onSkillsUpdated: vi.fn(),
      onProposedCardCreated: vi.fn(),
      onProposedCardDecided: vi.fn(),
      onOpenSettings: vi.fn(),
      onNotify: vi.fn(),
    };

    const { rerender } = render(
      <TutorView {...baseProps} scope={{ kind: "skill", skillId: "sk_1" }} />,
    );

    // Study | Test toggle stays intact beside Placement Check for unassessed skill
    expect(screen.getByRole("button", { name: "Study" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Test" })).toBeTruthy();
    expect(await screen.findByRole("button", { name: /Placement Check/i })).toBeTruthy();

    // Subtle per-turn evaluation chips render with summary tooltip; not_assessed renders nothing
    const solidChip = await screen.findByText("Solid");
    expect(solidChip.getAttribute("title")).toBe("Accurately explained counterfactual patching.");
    const partialChip = screen.getByText("Partial");
    expect(partialChip.getAttribute("title")).toBe(
      "Correct direction but missed clean/corrupted baseline.",
    );
    const needsWorkChip = screen.getByText("Needs work");
    expect(needsWorkChip.getAttribute("title")).toBe("Confused correlation with causal necessity.");
    expect(screen.queryByTitle("Opening turn without learner answer.")).toBeNull();

    // Switching to a started skill displays Mastery Check
    rerender(<TutorView {...baseProps} scope={{ kind: "skill", skillId: "sk_2" }} />);
    await waitFor(() => {
      expect(listChecksSpy).toHaveBeenCalledTimes(2);
      expect(screen.getByRole("button", { name: /Mastery Check/i })).toBeTruthy();
    });
  });

  it("shows Resume Check (1/4) when an oral check is already in progress for the scope", async () => {
    vi.spyOn(api, "getTutorThread").mockResolvedValue({
      thread: {
        id: "thr_1",
        curriculumId: "cur_1",
        scope: { kind: "skill", skillId: "sk_1" },
        mode: "study",
        introducedConcepts: [],
        createdAt: "2026-12-19T00:00:00.000Z",
        updatedAt: "2026-12-19T00:00:00.000Z",
      },
      turns: [],
      activeMisconceptions: [],
      skill: SKILL_UNASSESSED,
    });

    vi.spyOn(api, "listOralChecks").mockResolvedValue({
      activeCheck: {
        id: "chk_resume",
        curriculumId: "cur_1",
        scope: { kind: "skill", skillId: "sk_1" },
        checkKind: "placement",
        status: "in_progress",
        totalQuestions: 4,
        answeredCount: 1,
        items: [
          {
            questionIndex: 0,
            questionMd: "What does activation patching measure?",
            targetSkillId: "sk_1",
            criterionLabel: "Causal necessity",
            verification: VERIFICATION,
            answerMd: "It measures causal effect on logits.",
            evaluation: {
              outcome: "pass",
              demonstratedScore: 0.9,
              feedback: "Clear causal definition.",
              targetSkillId: "sk_1",
              criterionLabel: "Causal necessity",
              newMisconceptions: [],
              proposedFlashcard: null,
            },
            proposedCardId: null,
            askedAt: "2026-12-19T00:00:00.000Z",
            answeredAt: "2026-12-19T00:01:00.000Z",
          },
          {
            questionIndex: 1,
            questionMd: "How do you pick the corrupted prompt?",
            targetSkillId: "sk_1",
            criterionLabel: "Design a clean patch",
            verification: VERIFICATION,
            answerMd: null,
            evaluation: null,
            proposedCardId: null,
            askedAt: "2026-12-19T00:01:05.000Z",
            answeredAt: null,
          },
        ],
        verdict: null,
        priorStatusBySkillId: { sk_1: "unassessed" },
        costUsd: 0.003,
        createdAt: "2026-12-19T00:00:00.000Z",
        updatedAt: "2026-12-19T00:01:05.000Z",
        completedAt: null,
      },
      history: [],
      suggestedKind: "placement",
    });

    render(
      <TutorView
        curriculumId="cur_1"
        curriculumTitle="Mechanistic Interpretability"
        goalPrompt="Understand transformer circuits."
        skills={[SKILL_UNASSESSED]}
        scope={{ kind: "skill", skillId: "sk_1" }}
        proposedCardsById={{}}
        onScopeChange={vi.fn()}
        onSkillUpdated={vi.fn()}
        onProposedCardCreated={vi.fn()}
        onProposedCardDecided={vi.fn()}
        onOpenSettings={vi.fn()}
        onNotify={vi.fn()}
      />,
    );

    const resumeBtn = await screen.findByRole("button", { name: /Resume Check \(1\/4\)/i });
    fireEvent.click(resumeBtn);
    expect(await screen.findByText("Question 2 of 4")).toBeTruthy();
    expect(screen.getByText(/How do you pick the corrupted prompt\?/i)).toBeTruthy();
  });
});

describe("OralCheckPanel — Full Start → Answer → Finish Early → Verdict & Missing API Key", () => {
  it("walks through Start Placement Check, answering with proposed card, Finish early, Verdict Card, and Study Gaps handoff", async () => {
    const firstQuestion = {
      questionIndex: 0,
      questionMd:
        "Explain why **causal necessity** requires an intervention rather than observing activations.",
      targetSkillId: "sk_1",
      criterionLabel: "Causal necessity",
      verification: VERIFICATION,
      answerMd: null,
      evaluation: null,
      proposedCardId: null,
      askedAt: "2026-12-19T00:00:00.000Z",
      answeredAt: null,
    };

    const startedCheck: OralCheckRecord = {
      id: "chk_1",
      curriculumId: "cur_1",
      scope: { kind: "skill", skillId: "sk_1" },
      checkKind: "placement",
      status: "in_progress",
      totalQuestions: 4,
      answeredCount: 0,
      items: [firstQuestion],
      verdict: null,
      priorStatusBySkillId: { sk_1: "unassessed" },
      costUsd: 0.002,
      createdAt: "2026-12-19T00:00:00.000Z",
      updatedAt: "2026-12-19T00:00:00.000Z",
      completedAt: null,
    };

    const afterQ1Check: OralCheckRecord = {
      ...startedCheck,
      answeredCount: 1,
      items: [
        {
          ...firstQuestion,
          answerMd:
            "Observing activations only shows correlation; patching tests counterfactual impact.",
          evaluation: {
            outcome: "partial",
            demonstratedScore: 0.7,
            feedback:
              "Good causal intuition on $W_U$; remember to contrast necessity with sufficiency.",
            targetSkillId: "sk_1",
            criterionLabel: "Causal necessity",
            newMisconceptions: [],
            proposedFlashcard: null,
          },
          proposedCardId: PROPOSED_CARD.id,
          answeredAt: "2026-12-19T00:01:00.000Z",
        },
        {
          questionIndex: 1,
          questionMd: "How do you choose a minimally different corrupted input?",
          targetSkillId: "sk_1",
          criterionLabel: "Design a clean patch",
          verification: VERIFICATION,
          answerMd: null,
          evaluation: null,
          proposedCardId: null,
          askedAt: "2026-12-19T00:01:02.000Z",
          answeredAt: null,
        },
      ],
    };

    const updatedSkill: SkillNode = {
      ...SKILL_UNASSESSED,
      status: "proficient",
      expertiseBand: "proficient",
      conceptualScore: 0.85,
      evidenceCount: 1,
    };

    const completedCheck: OralCheckRecord = {
      ...afterQ1Check,
      status: "completed",
      completedAt: "2026-12-19T00:02:00.000Z",
      verdict: {
        overallScore: 0.85,
        outcome: "passed",
        headline: "Strong grasp of causal interventions",
        summaryMd: "You reasoned accurately about counterfactual patching with one minor gap.",
        breakdown: [
          {
            label: "Causal necessity",
            skillId: "sk_1",
            status: "pass",
            note: "Clearly separated correlation from interventional impact via $W_U$.",
          },
          {
            label: "Necessity vs sufficiency",
            skillId: "sk_1",
            status: "gap",
            note: "Clarify how denoising vs noising patches differ.",
          },
        ],
        skillDeltas: [
          {
            skillId: "sk_1",
            skillTitle: "Activation Patching",
            previousStatus: "unassessed",
            newStatus: "proficient",
            score: 0.85,
          },
        ],
        recommendedNextAction: "next_skill",
        recommendedSkillId: "sk_2",
      },
    };

    vi.spyOn(api, "startOralCheck").mockResolvedValue({
      check: startedCheck,
      resumed: false,
      costUsd: 0.002,
    });
    vi.spyOn(api, "answerOralCheck").mockResolvedValue({
      check: afterQ1Check,
      completed: false,
      proposedCard: PROPOSED_CARD,
      updatedSkills: [],
      activeMisconceptions: [],
      costUsd: 0.002,
    });
    vi.spyOn(api, "finishOralCheck").mockResolvedValue({
      check: completedCheck,
      completed: true,
      updatedSkills: [updatedSkill],
      activeMisconceptions: [],
      costUsd: 0.002,
    });
    const patchCardSpy = vi.spyOn(api, "patchFlashcard").mockResolvedValue({
      card: { ...PROPOSED_CARD, status: "active" },
    });

    const onSkillsUpdated = vi.fn();
    const onProposedCardCreated = vi.fn();
    const onProposedCardDecided = vi.fn();
    const onBackToStudy = vi.fn();

    render(
      <OralCheckPanel
        curriculumId="cur_1"
        curriculumTitle="Mechanistic Interpretability"
        scope={{ kind: "skill", skillId: "sk_1" }}
        skills={[SKILL_UNASSESSED, SKILL_STARTED]}
        activeCheck={null}
        history={[]}
        suggestedKind="placement"
        proposedCardsById={{}}
        onSkillsUpdated={onSkillsUpdated}
        onProposedCardCreated={onProposedCardCreated}
        onProposedCardDecided={onProposedCardDecided}
        onBackToStudy={onBackToStudy}
        onOpenSettings={vi.fn()}
        onNotify={vi.fn()}
      />,
    );

    // State A: Ready screen
    expect(screen.getByText(/Isolated from recent study hints · No hints/i)).toBeTruthy();
    expect(
      screen.getByText(
        /4 unassisted questions isolated from study hints to find your starting level on Activation Patching\./i,
      ),
    ).toBeTruthy();

    // Start Placement Check -> Question 1 of 4
    fireEvent.click(screen.getByRole("button", { name: /Start Placement Check/i }));
    expect(await screen.findByText("Question 1 of 4")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Finish early" })).toHaveProperty("disabled", true);
    expect(screen.getByRole("button", { name: /Verified/i })).toBeTruthy();

    // Submit answer to Q1 -> Question 2 of 4 + KaTeX feedback + proposed card + Finish early enabled
    fireEvent.change(screen.getByLabelText("Your check answer"), {
      target: {
        value: "Observing activations only shows correlation; patching tests causal effect.",
      },
    });
    fireEvent.click(screen.getByRole("button", { name: /Submit Answer/i }));

    expect(await screen.findByText("Question 2 of 4")).toBeTruthy();
    expect(screen.getByText(/remember to contrast necessity with sufficiency\./i)).toBeTruthy();
    expect(document.body.textContent).not.toContain("$W_U$");
    expect(document.querySelector(".katex")).toBeTruthy();
    expect(onProposedCardCreated).toHaveBeenCalledWith(PROPOSED_CARD);

    const finishEarlyBtn = screen.getByRole("button", { name: "Finish early" });
    expect(finishEarlyBtn).toHaveProperty("disabled", false);

    // Finish early -> Verdict Card (with KaTeX-rendered breakdown note)
    fireEvent.click(finishEarlyBtn);

    expect(await screen.findByText("Strong grasp of causal interventions")).toBeTruthy();
    expect(screen.getByText("85%")).toBeTruthy();
    expect(screen.getByText("Placed at Strong")).toBeTruthy();
    expect(screen.getByText("Not started")).toBeTruthy();
    expect(screen.getByText("Strong")).toBeTruthy();
    expect(
      screen.getByText(/Clearly separated correlation from interventional impact via/i),
    ).toBeTruthy();
    expect(document.body.textContent).not.toContain("$W_U$");
    expect(document.querySelector(".katex")).toBeTruthy();
    expect(screen.getByText(/Clarify how denoising vs noising patches differ\./i)).toBeTruthy();
    expect(onSkillsUpdated).toHaveBeenCalledWith([updatedSkill], []);

    // Approve proposed flashcard right inside the Verdict Card
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    await waitFor(() => {
      expect(patchCardSpy).toHaveBeenCalledWith("cur_1", PROPOSED_CARD.id, { status: "active" });
      expect(onProposedCardDecided).toHaveBeenCalledWith(
        expect.objectContaining({ id: PROPOSED_CARD.id, status: "active" }),
      );
    });

    // Next Skill + Study Gaps handoffs
    fireEvent.click(screen.getByRole("button", { name: /Next Skill/i }));
    expect(onBackToStudy).toHaveBeenCalledWith({ kind: "skill", skillId: "sk_2" });

    fireEvent.click(screen.getByRole("button", { name: "Study Gaps" }));
    expect(onBackToStudy).toHaveBeenCalledWith({ kind: "skill", skillId: "sk_1" });
  });

  it("expands a past check verdict from the Past checks list on the Ready screen", () => {
    const pastCheck: OralCheckRecord = {
      id: "chk_past",
      curriculumId: "cur_1",
      scope: { kind: "skill", skillId: "sk_2" },
      checkKind: "mastery",
      status: "completed",
      totalQuestions: 4,
      answeredCount: 4,
      items: [],
      verdict: {
        overallScore: 0.92,
        outcome: "passed",
        headline: "Verified induction head mechanics",
        summaryMd: "Explained both previous-token and induction heads cleanly.",
        breakdown: [
          {
            label: "Two-layer composition",
            skillId: "sk_2",
            status: "pass",
            note: "Correctly traced K-composition across layers.",
          },
        ],
        skillDeltas: [
          {
            skillId: "sk_2",
            skillTitle: "Induction Heads",
            previousStatus: "developing",
            newStatus: "mastered",
            score: 0.92,
          },
        ],
        recommendedNextAction: "next_skill",
        recommendedSkillId: null,
      },
      priorStatusBySkillId: { sk_2: "developing" },
      costUsd: 0.005,
      createdAt: "2026-12-18T12:00:00.000Z",
      updatedAt: "2026-12-18T12:05:00.000Z",
      completedAt: "2026-12-18T12:05:00.000Z",
    };

    render(
      <OralCheckPanel
        curriculumId="cur_1"
        curriculumTitle="Mechanistic Interpretability"
        scope={{ kind: "skill", skillId: "sk_2" }}
        skills={[SKILL_UNASSESSED, SKILL_STARTED]}
        activeCheck={null}
        history={[pastCheck]}
        suggestedKind="mastery"
        proposedCardsById={{}}
        onSkillsUpdated={vi.fn()}
        onProposedCardCreated={vi.fn()}
        onProposedCardDecided={vi.fn()}
        onBackToStudy={vi.fn()}
        onOpenSettings={vi.fn()}
        onNotify={vi.fn()}
      />,
    );

    expect(screen.getByText("Past checks (1)")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Verified induction head mechanics/i }));
    expect(screen.getByText("Mastery Verified")).toBeTruthy();
    expect(screen.getByText("92%")).toBeTruthy();
    expect(screen.getByText("Building")).toBeTruthy();
    expect(screen.getByText("Mastered")).toBeTruthy();
  });

  it("shows a calm missing API key banner with Open Settings button without crashing", async () => {
    vi.spyOn(api, "startOralCheck").mockRejectedValue(
      new ApiError(
        400,
        "MISSING_API_KEY",
        "Add an Anthropic or Gemini API key in Settings to run an oral check.",
      ),
    );
    const onOpenSettings = vi.fn();

    render(
      <OralCheckPanel
        curriculumId="cur_1"
        curriculumTitle="Mechanistic Interpretability"
        scope={{ kind: "overall" }}
        skills={[SKILL_UNASSESSED]}
        activeCheck={null}
        history={[]}
        suggestedKind="placement"
        proposedCardsById={{}}
        onSkillsUpdated={vi.fn()}
        onProposedCardCreated={vi.fn()}
        onProposedCardDecided={vi.fn()}
        onBackToStudy={vi.fn()}
        onOpenSettings={onOpenSettings}
        onNotify={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /Start Placement Check/i }));

    expect(
      await screen.findByText(
        /Add an Anthropic or Gemini API key in Settings to run an oral check\./i,
      ),
    ).toBeTruthy();
    const settingsBtn = screen.getByRole("button", { name: "Open Settings" });
    fireEvent.click(settingsBtn);
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
  });
});
