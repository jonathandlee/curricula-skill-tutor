import type { Flashcard, ReviewIntervalSet, SkillNode } from "@curricula/core";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../src/lib/api";
import { CardsView } from "../src/views/CardsView";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const SKILL: SkillNode = {
  id: "sk_res",
  curriculumId: "cur_1",
  slug: "residual-stream",
  title: "Residual Stream",
  summary: "Shared additive communication bus.",
  tier: 0,
  masteryCriteria: ["Explain additive composition"],
  keyTerms: ["residual stream"],
  introducedConcepts: [],
  claimedKnown: false,
  status: "proficient",
  expertiseBand: "proficient",
  conceptualScore: 0.85,
  appliedScore: 0.9,
  recallScore: null,
  confidence: 0.85,
  evidenceCount: 3,
  lastPracticedAt: "2026-12-14T00:00:00.000Z",
};

const CLOZE_CARD: Flashcard = {
  id: "crd_1",
  curriculumId: "cur_1",
  skillId: "sk_res",
  noteGroupId: "not_1",
  cardType: "cloze",
  status: "active",
  source: "starter",
  proposalReason: null,
  misconceptionId: null,
  frontMd: "The residual stream is {{c1::additive}} across layers.",
  backMd: "additive",
  explanationMd: "Each component adds its output back into the residual vector.",
  clozeIndex: 1,
  fsrsState: "New",
  dueAt: "2026-12-14T00:00:00.000Z",
  stability: 0,
  difficulty: 0,
  scheduledDays: 0,
  learningSteps: 0,
  reps: 0,
  lapses: 0,
  lastReviewAt: null,
  buriedUntil: null,
  createdAt: "2026-12-14T00:00:00.000Z",
};

const INTERVALS: ReviewIntervalSet = {
  again: {
    rating: 1,
    dueAt: "2026-12-14T00:01:00.000Z",
    scheduledDays: 0,
    intervalMs: 60_000,
    label: "1m",
  },
  hard: {
    rating: 2,
    dueAt: "2026-12-14T00:10:00.000Z",
    scheduledDays: 0,
    intervalMs: 600_000,
    label: "10m",
  },
  good: {
    rating: 3,
    dueAt: "2026-12-15T00:00:00.000Z",
    scheduledDays: 1,
    intervalMs: 86_400_000,
    label: "1d",
  },
  easy: {
    rating: 4,
    dueAt: "2026-12-18T00:00:00.000Z",
    scheduledDays: 4,
    intervalMs: 345_600_000,
    label: "4d",
  },
};

describe("CardsView — R07 cloze study face & R06 non-destructive skill update", () => {
  it("hides cloze answer before Show Answer, reveals it on click, and preserves conceptual/applied scores on rating", async () => {
    vi.spyOn(api, "listFlashcards").mockResolvedValue({
      proposed: [],
      due: [CLOZE_CARD],
      all: [CLOZE_CARD],
      intervalsByCardId: { [CLOZE_CARD.id]: INTERVALS },
    });

    const updatedSkillFromServer: SkillNode = {
      ...SKILL,
      recallScore: 0.95,
      evidenceCount: 4,
    };
    const reviewSpy = vi.spyOn(api, "reviewFlashcard").mockResolvedValue({
      card: { ...CLOZE_CARD, reps: 1, fsrsState: "Review" },
      updatedSkill: updatedSkillFromServer,
      nextIntervals: INTERVALS,
    });
    const onSkillUpdated = vi.fn();

    render(
      <CardsView
        curriculumId="cur_1"
        skills={[SKILL]}
        initialSkillFilter={null}
        onClearInitialSkillFilter={vi.fn()}
        onSkillUpdated={onSkillUpdated}
        onCardsSynced={vi.fn()}
        onOpenSettings={vi.fn()}
        onNotify={vi.fn()}
      />,
    );

    const front = await screen.findByTestId("flashcard-front");
    // R07: hidden before reveal
    expect(front.textContent).toContain("[ ... ]");
    expect(document.body.textContent).not.toContain("additive");

    // Reveal answer
    fireEvent.click(screen.getByRole("button", { name: /Show Answer/i }));
    expect(screen.getByTestId("flashcard-back").textContent).toContain("additive");

    // Rate Good (3)
    fireEvent.click(screen.getByRole("button", { name: /Good/i }));
    await waitFor(() => {
      expect(reviewSpy).toHaveBeenCalledWith("cur_1", "crd_1", 3);
      expect(onSkillUpdated).toHaveBeenCalledWith(updatedSkillFromServer);
    });
    // Verify R06: conceptual & applied scores preserved intact
    const reportedSkill = onSkillUpdated.mock.calls[0]?.[0] as SkillNode;
    expect(reportedSkill.conceptualScore).toBe(0.85);
    expect(reportedSkill.appliedScore).toBe(0.9);
  });

  it("renders Add Card button in CardsView toolbar and calls onOpenNewCard", async () => {
    vi.spyOn(api, "listFlashcards").mockResolvedValue({
      proposed: [],
      due: [CLOZE_CARD],
      all: [CLOZE_CARD],
      intervalsByCardId: { [CLOZE_CARD.id]: INTERVALS },
    });
    const onOpenNewCard = vi.fn();
    render(
      <CardsView
        curriculumId="cur_1"
        skills={[SKILL]}
        initialSkillFilter={null}
        onClearInitialSkillFilter={vi.fn()}
        onSkillUpdated={vi.fn()}
        onCardsSynced={vi.fn()}
        onOpenNewCard={onOpenNewCard}
        onOpenSettings={vi.fn()}
        onNotify={vi.fn()}
      />,
    );
    await screen.findByTestId("flashcard-front");
    fireEvent.click(screen.getByRole("button", { name: /Add Card/i }));
    expect(onOpenNewCard).toHaveBeenCalledWith(undefined);
  });
});

describe("CardComposerModal — highlight AI auto-fill & manual creation", () => {
  it("auto-populates from highlighted term, allows manual editing, and saves via createFlashcard", async () => {
    const { CardComposerModal } = await import("../src/components/CardComposerModal");
    const draftSpy = vi.spyOn(api, "draftFlashcardFromSelection").mockResolvedValue({
      draft: {
        skillId: SKILL.id,
        cardType: "basic",
        frontMd: "What is **causal necessity**?",
        backMd: "Ablating the component breaks the target behavior.",
        explanationMd: "Tested by noising interventions.",
      },
      provider: "anthropic",
      model: "claude-sonnet-5-5",
      costUsd: 0.002,
    });
    const createSpy = vi.spyOn(api, "createFlashcard").mockResolvedValue({
      card: { ...CLOZE_CARD, id: "crd_new", source: "manual", cardType: "basic" },
      cards: [{ ...CLOZE_CARD, id: "crd_new", source: "manual", cardType: "basic" }],
    });
    const onSaved = vi.fn();
    const onClose = vi.fn();

    render(
      <CardComposerModal
        request={{
          kind: "selection",
          selectedText: "causal necessity",
          contextMd: "Noising tests **causal necessity** directly.",
          defaultSkillId: SKILL.id,
        }}
        curriculumId="cur_1"
        skills={[SKILL]}
        onClose={onClose}
        onSaved={onSaved}
        onOpenSettings={vi.fn()}
        onNotify={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(draftSpy).toHaveBeenCalledWith(
        "cur_1",
        expect.objectContaining({ selectedText: "causal necessity" }),
      );
    });

    const frontInput = (await screen.findByLabelText(/^Front/i)) as HTMLTextAreaElement;
    await waitFor(() => expect(frontInput.value).toBe("What is **causal necessity**?"));

    // User manually tweaks the auto-populated front text before saving
    fireEvent.change(frontInput, {
      target: { value: "What does **causal necessity** prove in patching?" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Save Card/i }));

    await waitFor(() => {
      expect(createSpy).toHaveBeenCalledWith(
        "cur_1",
        expect.objectContaining({
          skillId: SKILL.id,
          cardType: "basic",
          frontMd: "What does **causal necessity** prove in patching?",
          backMd: "Ablating the component breaks the target behavior.",
        }),
      );
      expect(onSaved).toHaveBeenCalled();
      expect(onClose).toHaveBeenCalled();
    });
  });

  it("supports creating a manual card from scratch in the Cards tab", async () => {
    const { CardComposerModal } = await import("../src/components/CardComposerModal");
    const createSpy = vi.spyOn(api, "createFlashcard").mockResolvedValue({
      card: { ...CLOZE_CARD, id: "crd_manual", source: "manual" },
      cards: [{ ...CLOZE_CARD, id: "crd_manual", source: "manual" }],
    });
    const onSaved = vi.fn();

    render(
      <CardComposerModal
        request={{ kind: "manual", defaultSkillId: SKILL.id }}
        curriculumId="cur_1"
        skills={[SKILL]}
        onClose={vi.fn()}
        onSaved={onSaved}
        onOpenSettings={vi.fn()}
        onNotify={vi.fn()}
      />,
    );

    fireEvent.change(screen.getByLabelText(/^Front/i), {
      target: { value: "What is direct logit attribution?" },
    });
    fireEvent.change(screen.getByLabelText(/^Back/i), {
      target: { value: "Projecting component outputs onto the target-vs-foil unembedding vector." },
    });
    fireEvent.click(screen.getByRole("button", { name: /Save Card/i }));

    await waitFor(() => {
      expect(createSpy).toHaveBeenCalledWith(
        "cur_1",
        expect.objectContaining({
          skillId: SKILL.id,
          cardType: "basic",
          frontMd: "What is direct logit attribution?",
        }),
      );
      expect(onSaved).toHaveBeenCalled();
    });
  });
});
