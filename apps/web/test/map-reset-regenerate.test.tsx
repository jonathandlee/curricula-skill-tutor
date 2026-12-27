import type { DraftCurriculumPlan, SkillNode } from "@curricula/core";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NewCurriculumModal } from "../src/components/NewCurriculumModal";
import { api, type CurriculumWorkspaceData } from "../src/lib/api";
import { MapView } from "../src/views/MapView";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const SKILL_A: SkillNode = {
  id: "sk_a",
  curriculumId: "cur_1",
  slug: "residual-stream",
  title: "Residual Stream Basics",
  summary: "Understand the transformer residual stream as a shared linear highway.",
  tier: 0,
  masteryCriteria: ["Explain why layers add into the residual stream"],
  keyTerms: ["residual stream"],
  introducedConcepts: ["residual stream"],
  claimedKnown: false,
  status: "proficient",
  expertiseBand: "proficient",
  conceptualScore: 0.85,
  appliedScore: 0.8,
  recallScore: 0.9,
  confidence: 0.8,
  evidenceCount: 3,
  lastPracticedAt: "2026-12-18T12:00:00.000Z",
};

const SKILL_B: SkillNode = {
  id: "sk_b",
  curriculumId: "cur_1",
  slug: "logit-lens",
  title: "Direct Logit Attribution",
  summary: "Project intermediate component writes through the unembedding matrix.",
  tier: 1,
  masteryCriteria: ["Compute per-head logit contribution"],
  keyTerms: ["logit lens"],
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

const BASE_WORKSPACE: CurriculumWorkspaceData = {
  curriculum: {
    id: "cur_1",
    slug: "mech-interp",
    title: "Mechanistic Interpretability",
    goalPrompt: "Understand residual streams and direct logit attribution.",
    domainKind: "computational",
    targetDepth: "practical_mastery",
    assumedBackground: ["Linear algebra"],
    skillCount: 2,
    readySkillCount: 1,
    dueCardCount: 4,
    proposedCardCount: 0,
    createdAt: "2026-12-18T10:00:00.000Z",
    updatedAt: "2026-12-18T12:00:00.000Z",
  },
  skills: [SKILL_A, SKILL_B],
  edges: [{ fromSkillId: "sk_a", toSkillId: "sk_b", strength: "hard" }],
  misconceptions: [],
  readings: [
    {
      id: "rdg_1",
      curriculumId: "cur_1",
      sourceKind: "pasted_text",
      title: "Mathematical Framework Notes",
      authors: [],
      sourceUrl: null,
      canonicalRef: null,
      skillIds: ["sk_a"],
      summaryMd: "Notes",
      contentMd: "Residual stream content.",
      createdAt: "2026-12-18T10:00:00.000Z",
    },
  ],
  practiceItems: [],
  cardCounts: { total: 4, due: 4, proposed: 0 },
  readingQuizzes: [],
  practiceSubmissions: [],
};

const DRAFT_PLAN: DraftCurriculumPlan = {
  title: "Mech Interp Foundations (Revised)",
  slug: "mech-interp-v2",
  goalPrompt: "Start from matrix multiplication and build up to circuits.",
  domainKind: "computational",
  targetDepth: "foundations",
  assumedBackground: ["Python"],
  skills: [
    {
      slug: "linear-maps",
      title: "Linear Maps & Projections",
      summary: "Review inner products and projections.",
      masteryCriteria: ["Project a vector onto a direction"],
      keyTerms: ["dot product"],
    },
    {
      slug: "residual-stream",
      title: "Residual Stream",
      summary: "Decompose logits into additive paths.",
      masteryCriteria: ["Write residual decomposition"],
      keyTerms: ["residual stream"],
    },
  ],
  edges: [{ fromSlug: "linear-maps", toSlug: "residual-stream", strength: "hard" }],
};

describe("MapView reset and curriculum actions", () => {
  it("opens Curriculum actions menu even with 1 curriculum, resets whole curriculum with selected flashcard mode", async () => {
    const resetSpy = vi.spyOn(api, "resetCurriculum").mockResolvedValue({
      ...BASE_WORKSPACE,
      skills: [{ ...SKILL_A, status: "unassessed", conceptualScore: null }, SKILL_B],
    });
    const onWorkspaceReset = vi.fn();
    const onRegenerate = vi.fn();

    render(
      <MapView
        workspace={BASE_WORKSPACE}
        canDeleteCurriculum={false}
        onSkillUpdated={vi.fn()}
        onWorkspaceReset={onWorkspaceReset}
        onRegenerateCurriculum={onRegenerate}
        onStartOverallTutor={vi.fn()}
        onOpenSkillTutor={vi.fn()}
        onOpenSkillCards={vi.fn()}
        onDeleteCurriculum={vi.fn()}
        onNotify={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Curriculum actions" }));
    expect(screen.getByRole("menuitem", { name: "Reset progress" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Regenerate map" })).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: "Delete curriculum" })).toBeNull();

    // Open Reset Curriculum modal
    fireEvent.click(screen.getByRole("menuitem", { name: "Reset progress" }));
    const dialog = screen.getByRole("dialog", { name: "Reset Curriculum Progress" });
    expect(dialog).toBeTruthy();

    // Default option is keep_and_reset_schedule; switch to keep_with_history
    const defaultRadio = screen.getByLabelText(/Keep cards & reset schedule/i) as HTMLInputElement;
    expect(defaultRadio.checked).toBe(true);
    fireEvent.click(screen.getByLabelText(/Keep cards & review history/i));

    fireEvent.click(screen.getByRole("button", { name: "Reset All Progress" }));

    await waitFor(() => {
      expect(resetSpy).toHaveBeenCalledWith("cur_1", { flashcardsMode: "keep_with_history" });
      expect(onWorkspaceReset).toHaveBeenCalledWith(expect.any(Object), null);
    });
  });

  it("opens individual Skill Reset from Skill Inspector Drawer and calls api.resetSkill", async () => {
    const resetSkillSpy = vi.spyOn(api, "resetSkill").mockResolvedValue({
      ...BASE_WORKSPACE,
      skills: [{ ...SKILL_A, status: "unassessed", conceptualScore: null }, SKILL_B],
    });
    const onWorkspaceReset = vi.fn();

    render(
      <MapView
        workspace={BASE_WORKSPACE}
        canDeleteCurriculum={true}
        onSkillUpdated={vi.fn()}
        onWorkspaceReset={onWorkspaceReset}
        onRegenerateCurriculum={vi.fn()}
        onStartOverallTutor={vi.fn()}
        onOpenSkillTutor={vi.fn()}
        onOpenSkillCards={vi.fn()}
        onDeleteCurriculum={vi.fn()}
        onNotify={vi.fn()}
      />,
    );

    // Click skill node on map to open Skill Inspector Drawer
    const skillButtons = screen.getAllByRole("button", { name: /Residual Stream Basics/i });
    const firstSkillButton = skillButtons[0];
    if (!firstSkillButton) throw new Error("Expected skill button");
    fireEvent.click(firstSkillButton);
    expect(screen.getByRole("dialog", { name: "Residual Stream Basics" })).toBeTruthy();

    // Click Reset skill button inside drawer
    fireEvent.click(screen.getByRole("button", { name: "Reset skill" }));
    expect(screen.getByRole("dialog", { name: "Reset Skill Progress" })).toBeTruthy();

    // Escape returns cleanly to Skill Drawer rather than closing everything
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.getByRole("dialog", { name: "Residual Stream Basics" })).toBeTruthy();

    // Re-open Reset Skill dialog, choose Delete cards for this skill, and confirm
    fireEvent.click(screen.getByRole("button", { name: "Reset skill" }));
    fireEvent.click(screen.getByLabelText(/Delete cards for this skill/i));
    fireEvent.click(screen.getByRole("button", { name: "Reset Skill" }));

    await waitFor(() => {
      expect(resetSkillSpy).toHaveBeenCalledWith("cur_1", "sk_a", { flashcardsMode: "delete" });
      expect(onWorkspaceReset).toHaveBeenCalledWith(expect.any(Object), "sk_a");
    });
  });
});

describe("NewCurriculumModal regenerate mode", () => {
  it("pre-fills goal/depth/background, previews new plan, and commits via api.regenerateCurriculum", async () => {
    const planSpy = vi.spyOn(api, "planCurriculum").mockResolvedValue({
      plan: DRAFT_PLAN,
      extractedReading: null,
      costUsd: 0.004,
    });
    const regenSpy = vi.spyOn(api, "regenerateCurriculum").mockResolvedValue({
      ...BASE_WORKSPACE,
      curriculum: {
        ...BASE_WORKSPACE.curriculum,
        title: DRAFT_PLAN.title,
        goalPrompt: DRAFT_PLAN.goalPrompt,
      },
    });
    const onRegenerated = vi.fn();
    const onClose = vi.fn();

    render(
      <NewCurriculumModal
        open={true}
        onClose={onClose}
        hasAnyApiKey={true}
        onOpenSettings={vi.fn()}
        onCreated={vi.fn()}
        regenerateTarget={{
          curriculumId: "cur_1",
          title: BASE_WORKSPACE.curriculum.title,
          goalPrompt: BASE_WORKSPACE.curriculum.goalPrompt,
          targetDepth: BASE_WORKSPACE.curriculum.targetDepth,
          assumedBackground: BASE_WORKSPACE.curriculum.assumedBackground,
          readingCount: 1,
        }}
        onRegenerated={onRegenerated}
        onNotify={vi.fn()}
      />,
    );

    expect(screen.getByRole("dialog", { name: "Regenerate Curriculum" })).toBeTruthy();
    const goalInput = screen.getByLabelText("Learning goal") as HTMLTextAreaElement;
    expect(goalInput.value).toBe(BASE_WORKSPACE.curriculum.goalPrompt);

    // Tweak prompt and draft new plan
    fireEvent.change(goalInput, { target: { value: DRAFT_PLAN.goalPrompt } });
    fireEvent.click(screen.getByRole("button", { name: "Draft New Plan" }));

    await waitFor(() => {
      expect(planSpy).toHaveBeenCalledTimes(1);
      expect(screen.getByRole("dialog", { name: "Review New Study Plan" })).toBeTruthy();
    });

    // Keep existing readings toggle is checked by default; verify and confirm replace
    const keepCheckbox = screen.getByLabelText(/Keep existing readings \(1\)/i) as HTMLInputElement;
    expect(keepCheckbox.checked).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Replace Curriculum" }));

    await waitFor(() => {
      expect(regenSpy).toHaveBeenCalledWith("cur_1", {
        plan: DRAFT_PLAN,
        initialReading: null,
        keepReadings: true,
      });
      expect(onRegenerated).toHaveBeenCalledTimes(1);
      expect(onClose).toHaveBeenCalledTimes(1);
    });
  });
});
