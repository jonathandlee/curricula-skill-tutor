import { describe, expect, it } from "vitest";
import {
  applyMasterySignal,
  buildStudyQueue,
  computeCardRetrievability,
  computeConfidence,
  computeSkillRecallReadiness,
  createNewFsrsCardFields,
  deriveExpertiseBand,
  deriveMasteryStatus,
  deriveOralCheckKind,
  type Flashcard,
  formatDurationLabel,
  LEECH_LAPSE_THRESHOLD,
  type MasteryState,
  nextUtcDayIso,
  previewReviewIntervals,
  scheduleFsrsReview,
} from "../src/index.js";

function makeCard(overrides: Partial<Flashcard> = {}): Flashcard {
  const nowIso = "2026-12-01T12:00:00.000Z";
  return {
    id: "crd_01TESTCARD0000000000000001",
    curriculumId: "cur_01TESTCUR00000000000000001",
    skillId: "sk_01TESTSKILL00000000000001",
    noteGroupId: "not_01TESTNOTE000000000000001",
    cardType: "basic",
    status: "active",
    source: "generated",
    proposalReason: null,
    misconceptionId: null,
    frontMd: "What is the residual stream?",
    backMd: "A shared additive vector space across transformer layers.",
    explanationMd: null,
    clozeIndex: null,
    ...createNewFsrsCardFields(nowIso),
    buriedUntil: null,
    createdAt: nowIso,
    ...overrides,
  };
}

describe("Mastery engine invariants (R01, R04, R05, R06)", () => {
  it("R01: failed tutor turn NEVER increases conceptualScore or promotes status/band", () => {
    // Case 1: unassessed skill fails even if grader erroneously sends high demonstratedScore
    const unassessed: MasteryState = {
      conceptualScore: null,
      appliedScore: null,
      recallScore: null,
      claimedKnown: false,
      evidenceCount: 0,
      activeHighMisconceptions: 0,
    };
    const afterFirstFail = applyMasterySignal(unassessed, {
      kind: "tutor_eval",
      outcome: "fail",
      demonstratedScore: 0.95,
    });
    expect(afterFirstFail.conceptualScore).toBeLessThanOrEqual(0.35);
    expect(afterFirstFail.status).toBe("novice");
    expect(afterFirstFail.expertiseBand).toBe("novice");

    // Case 2: low novice score (0.15) failing with higher raw fail score (0.35) NEVER increases
    const noviceLow: MasteryState = {
      conceptualScore: 0.15,
      appliedScore: null,
      recallScore: null,
      claimedKnown: false,
      evidenceCount: 1,
      activeHighMisconceptions: 0,
    };
    const afterSecondFail = applyMasterySignal(noviceLow, {
      kind: "tutor_eval",
      outcome: "fail",
      demonstratedScore: 0.35,
    });
    expect(afterSecondFail.conceptualScore).toBeLessThanOrEqual(0.15);
    expect(afterSecondFail.status).toBe("novice");
    expect(afterSecondFail.expertiseBand).toBe("novice");

    // Case 3: score 0.0 stays 0.0 and never jumps to developing/proficient
    const zeroState: MasteryState = {
      conceptualScore: 0,
      appliedScore: null,
      recallScore: null,
      claimedKnown: false,
      evidenceCount: 2,
      activeHighMisconceptions: 0,
    };
    const afterZeroFail = applyMasterySignal(zeroState, {
      kind: "tutor_eval",
      outcome: "fail",
      demonstratedScore: 0.3,
    });
    expect(afterZeroFail.conceptualScore).toBe(0);
    expect(afterZeroFail.status).toBe("novice");
    expect(afterZeroFail.expertiseBand).toBe("novice");
  });

  it("not_assessed tutor turn leaves scores and evidence count completely unchanged", () => {
    const start: MasteryState = {
      conceptualScore: 0.6,
      appliedScore: 0.7,
      recallScore: 0.9,
      claimedKnown: false,
      evidenceCount: 3,
      activeHighMisconceptions: 0,
    };
    const next = applyMasterySignal(start, {
      kind: "tutor_eval",
      outcome: "not_assessed",
      demonstratedScore: 0,
    });
    expect(next.conceptualScore).toBe(0.6);
    expect(next.appliedScore).toBe(0.7);
    expect(next.recallScore).toBe(0.9);
    expect(next.evidenceCount).toBe(3);
  });

  it("R04: New unreviewed flashcards NEVER drag a mastered skill to rusty", () => {
    const t0 = "2026-12-01T12:00:00.000Z";
    const masteredState: MasteryState = {
      conceptualScore: 0.9,
      appliedScore: 0.92,
      recallScore: null,
      claimedKnown: false,
      evidenceCount: 4,
      activeHighMisconceptions: 0,
    };
    expect(deriveMasteryStatus(masteredState)).toBe("mastered");

    // Add 4 unreviewed New cards
    const fourNewCards = [1, 2, 3, 4].map((i) =>
      makeCard({ id: `crd_01NEW00000000000000000000${i}` }),
    );
    const readinessAllNew = computeSkillRecallReadiness(fourNewCards, t0);
    expect(readinessAllNew).toBeNull();

    const afterNullRecall = applyMasterySignal(masteredState, {
      kind: "flashcard_recall",
      recallReadiness: readinessAllNew,
    });
    expect(afterNullRecall.recallScore).toBeNull();
    expect(afterNullRecall.status).toBe("mastered");

    // Review 1 card Good while 3 remain New -> ONLY the 1 reviewed card is averaged
    const firstCard = fourNewCards[0];
    if (!firstCard) throw new Error("Expected starter test card");
    const reviewedFirst: Flashcard = {
      ...firstCard,
      ...scheduleFsrsReview(firstCard, 3, t0),
    };
    const mixedCards = [reviewedFirst, ...fourNewCards.slice(1)];
    const tPlusOneHour = "2026-12-01T13:00:00.000Z";
    const readinessOneReviewed = computeSkillRecallReadiness(mixedCards, tPlusOneHour);
    expect(readinessOneReviewed).not.toBeNull();
    expect(readinessOneReviewed ?? 0).toBeGreaterThan(0.9);

    const afterOneReview = applyMasterySignal(masteredState, {
      kind: "flashcard_recall",
      recallReadiness: readinessOneReviewed,
    });
    expect(afterOneReview.status).toBe("mastered");

    // Fast-forward 60 days without reviewing -> NOW reviewed card decays below 0.65 -> rusty
    const tPlus60Days = "2027-01-30T12:00:00.000Z";
    const decayedReadiness = computeSkillRecallReadiness(mixedCards, tPlus60Days);
    expect(decayedReadiness).not.toBeNull();
    expect(decayedReadiness ?? 1).toBeLessThan(0.65);

    const afterDecay = applyMasterySignal(masteredState, {
      kind: "flashcard_recall",
      recallReadiness: decayedReadiness,
    });
    expect(afterDecay.status).toBe("rusty");
    expect(afterDecay.expertiseBand).toBe("developing");
  });

  it("R05: 100% Exam + 100% Project advances skill to mastered even after an early novice tutor turn", () => {
    const start: MasteryState = {
      conceptualScore: null,
      appliedScore: null,
      recallScore: null,
      claimedKnown: false,
      evidenceCount: 0,
      activeHighMisconceptions: 0,
    };

    // Early failed novice diagnostic turn
    const afterNovice = applyMasterySignal(start, {
      kind: "tutor_eval",
      outcome: "fail",
      demonstratedScore: 0.1,
    });
    expect(afterNovice.status).toBe("novice");

    // Score 100% on a practice project
    const afterProject = applyMasterySignal(
      {
        ...start,
        conceptualScore: afterNovice.conceptualScore,
        appliedScore: afterNovice.appliedScore,
        recallScore: afterNovice.recallScore,
        evidenceCount: afterNovice.evidenceCount,
      },
      { kind: "practice_submission", itemKind: "project", score: 1.0 },
    );
    expect(afterProject.appliedScore).toBe(1);

    // Score 100% on a graded exam -> MUST advance cleanly to mastered!
    const afterExam = applyMasterySignal(
      {
        ...start,
        conceptualScore: afterProject.conceptualScore,
        appliedScore: afterProject.appliedScore,
        recallScore: afterProject.recallScore,
        evidenceCount: afterProject.evidenceCount,
      },
      { kind: "practice_submission", itemKind: "exam", score: 1.0 },
    );
    expect(afterExam.appliedScore).toBe(1);
    expect(afterExam.conceptualScore).toBeGreaterThanOrEqual(0.8);
    expect(afterExam.status).toBe("mastered");
    expect(afterExam.expertiseBand).toBe("proficient");
  });

  it("R06: flashcard_recall signal NEVER alters conceptualScore or appliedScore", () => {
    const state: MasteryState = {
      conceptualScore: 0.85,
      appliedScore: 0.9,
      recallScore: null,
      claimedKnown: false,
      evidenceCount: 5,
      activeHighMisconceptions: 0,
    };
    const updated = applyMasterySignal(state, {
      kind: "flashcard_recall",
      recallReadiness: 0.96,
    });
    expect(updated.conceptualScore).toBe(0.85);
    expect(updated.appliedScore).toBe(0.9);
    expect(updated.recallScore).toBe(0.96);
    expect(updated.status).toBe("mastered");
  });

  it("enforces high-severity misconception ceiling, claimed_known, reading_quiz, and confidence", () => {
    expect(
      deriveMasteryStatus({
        conceptualScore: null,
        appliedScore: null,
        recallScore: null,
        claimedKnown: true,
        activeHighMisconceptions: 0,
      }),
    ).toBe("claimed_known");
    expect(deriveExpertiseBand("claimed_known")).toBe("developing");
    expect(
      computeConfidence({
        status: "unassessed",
        conceptualScore: null,
        appliedScore: null,
        evidenceCount: 0,
        activeHighMisconceptions: 0,
      }),
    ).toBe(0);
    expect(
      computeConfidence({
        status: "claimed_known",
        conceptualScore: null,
        appliedScore: null,
        evidenceCount: 0,
        activeHighMisconceptions: 0,
      }),
    ).toBe(0.3);

    // High-severity active misconception caps mastered/proficient at developing
    expect(
      deriveMasteryStatus({
        conceptualScore: 0.95,
        appliedScore: 0.95,
        recallScore: 0.95,
        claimedKnown: false,
        activeHighMisconceptions: 1,
      }),
    ).toBe("developing");

    // Reading quiz updates conceptual only
    const afterQuiz = applyMasterySignal(
      {
        conceptualScore: null,
        appliedScore: 0.9,
        recallScore: null,
        claimedKnown: false,
        evidenceCount: 1,
        activeHighMisconceptions: 0,
      },
      { kind: "reading_quiz", score: 0.88 },
    );
    expect(afterQuiz.conceptualScore).toBe(0.88);
    expect(afterQuiz.appliedScore).toBe(0.9);
    expect(afterQuiz.status).toBe("mastered");
  });
});

describe("Oral check kind derivation and mastery signal", () => {
  it("deriveOralCheckKind selects placement vs mastery for skill and overall scopes", () => {
    const skills = [
      { id: "sk_unassessed", status: "unassessed" as const, evidenceCount: 0 },
      { id: "sk_claimed", status: "claimed_known" as const, evidenceCount: 0 },
      { id: "sk_started", status: "developing" as const, evidenceCount: 1 },
      { id: "sk_novice", status: "novice" as const, evidenceCount: 2 },
      { id: "sk_dev_zero", status: "developing" as const, evidenceCount: 0 },
    ];

    expect(deriveOralCheckKind({ kind: "skill", skillId: "sk_unassessed" }, skills)).toBe(
      "placement",
    );
    expect(deriveOralCheckKind({ kind: "skill", skillId: "sk_claimed" }, skills)).toBe("placement");
    expect(deriveOralCheckKind({ kind: "skill", skillId: "sk_started" }, skills)).toBe("mastery");
    expect(deriveOralCheckKind({ kind: "skill", skillId: "sk_novice" }, skills)).toBe("mastery");
    expect(deriveOralCheckKind({ kind: "skill", skillId: "sk_dev_zero" }, skills)).toBe("mastery");
    expect(deriveOralCheckKind({ kind: "skill", skillId: "sk_missing" }, skills)).toBe("mastery");

    // Overall scope: placement when curriculum has no evidence on any skill, mastery once any skill has evidence
    expect(deriveOralCheckKind({ kind: "overall" }, [])).toBe("placement");
    expect(
      deriveOralCheckKind({ kind: "overall" }, [
        { id: "sk_1", status: "unassessed", evidenceCount: 0 },
        { id: "sk_2", status: "claimed_known", evidenceCount: 0 },
      ]),
    ).toBe("placement");
    expect(deriveOralCheckKind({ kind: "overall" }, skills)).toBe("mastery");
  });

  it("oral_check strong placement (0.85) immediately moves unassessed -> proficient without touching applied/recall", () => {
    const unassessed: MasteryState = {
      conceptualScore: null,
      appliedScore: null,
      recallScore: null,
      claimedKnown: false,
      evidenceCount: 0,
      activeHighMisconceptions: 0,
    };
    const placed = applyMasterySignal(unassessed, {
      kind: "oral_check",
      checkKind: "placement",
      score: 0.85,
    });
    expect(placed.conceptualScore).toBe(0.85);
    expect(placed.appliedScore).toBeNull();
    expect(placed.recallScore).toBeNull();
    expect(placed.evidenceCount).toBe(1);
    expect(placed.status).toBe("proficient");
    expect(placed.expertiseBand).toBe("proficient");
  });

  it("oral_check failure (<= 0.35) preserves R01: NEVER increases score or promotes status", () => {
    const unassessed: MasteryState = {
      conceptualScore: null,
      appliedScore: null,
      recallScore: null,
      claimedKnown: false,
      evidenceCount: 0,
      activeHighMisconceptions: 0,
    };
    const afterUnassessedFail = applyMasterySignal(unassessed, {
      kind: "oral_check",
      checkKind: "placement",
      score: 0.2,
    });
    expect(afterUnassessedFail.conceptualScore).toBe(0.2);
    expect(afterUnassessedFail.status).toBe("novice");
    expect(afterUnassessedFail.expertiseBand).toBe("novice");
    expect(afterUnassessedFail.evidenceCount).toBe(1);

    const lowNovice: MasteryState = {
      conceptualScore: 0.15,
      appliedScore: 0.25,
      recallScore: 0.8,
      claimedKnown: false,
      evidenceCount: 2,
      activeHighMisconceptions: 0,
    };
    const afterLowFail = applyMasterySignal(lowNovice, {
      kind: "oral_check",
      checkKind: "mastery",
      score: 0.35,
    });
    expect(afterLowFail.conceptualScore).toBe(0.15);
    expect(afterLowFail.appliedScore).toBe(0.25);
    expect(afterLowFail.recallScore).toBe(0.8);
    expect(afterLowFail.status).toBe("novice");
    expect(afterLowFail.evidenceCount).toBe(3);

    const proficient: MasteryState = {
      conceptualScore: 0.8,
      appliedScore: null,
      recallScore: 0.9,
      claimedKnown: false,
      evidenceCount: 3,
      activeHighMisconceptions: 0,
    };
    const afterDrop = applyMasterySignal(proficient, {
      kind: "oral_check",
      checkKind: "mastery",
      score: 0.2,
    });
    expect(afterDrop.conceptualScore).toBe(0.5);
    expect(afterDrop.appliedScore).toBeNull();
    expect(afterDrop.recallScore).toBe(0.9);
    expect(afterDrop.status).toBe("developing");
  });

  it("oral_check strong mastery (0.90) with appliedScore 0.90 reaches mastered and leaves applied/recall untouched", () => {
    const state: MasteryState = {
      conceptualScore: 0.5,
      appliedScore: 0.9,
      recallScore: 0.88,
      claimedKnown: false,
      evidenceCount: 3,
      activeHighMisconceptions: 0,
    };
    const afterMastery = applyMasterySignal(state, {
      kind: "oral_check",
      checkKind: "mastery",
      score: 0.9,
    });
    // 0.5 * 0.20 + 0.9 * 0.80 = 0.82
    expect(afterMastery.conceptualScore).toBe(0.82);
    expect(afterMastery.appliedScore).toBe(0.9);
    expect(afterMastery.recallScore).toBe(0.88);
    expect(afterMastery.evidenceCount).toBe(4);
    expect(afterMastery.status).toBe("mastered");
    expect(afterMastery.expertiseBand).toBe("proficient");

    // Verify asymmetric blending weights for downward mastery (0.65) vs placement (0.80)
    const highState: MasteryState = {
      conceptualScore: 0.85,
      appliedScore: 0.7,
      recallScore: 0.95,
      claimedKnown: false,
      evidenceCount: 4,
      activeHighMisconceptions: 0,
    };
    const downwardMastery = applyMasterySignal(highState, {
      kind: "oral_check",
      checkKind: "mastery",
      score: 0.5,
    });
    // 0.85 * 0.35 + 0.5 * 0.65 = 0.6225
    expect(downwardMastery.conceptualScore).toBe(0.6225);
    expect(downwardMastery.appliedScore).toBe(0.7);
    expect(downwardMastery.recallScore).toBe(0.95);

    const downwardPlacement = applyMasterySignal(highState, {
      kind: "oral_check",
      checkKind: "placement",
      score: 0.5,
    });
    // 0.85 * 0.20 + 0.5 * 0.80 = 0.57
    expect(downwardPlacement.conceptualScore).toBe(0.57);
    expect(downwardPlacement.appliedScore).toBe(0.7);
    expect(downwardPlacement.recallScore).toBe(0.95);

    // Clamps out-of-range and NaN scores safely
    const clampedHigh = applyMasterySignal(
      { ...highState, conceptualScore: null },
      { kind: "oral_check", checkKind: "placement", score: 1.5 },
    );
    expect(clampedHigh.conceptualScore).toBe(1);
    const clampedNaN = applyMasterySignal(
      { ...highState, conceptualScore: null },
      { kind: "oral_check", checkKind: "placement", score: Number.NaN },
    );
    expect(clampedNaN.conceptualScore).toBe(0);
  });
});

describe("FSRS v6 scheduling, intervals, and study queue", () => {
  it("schedules reviews, previews all 4 intervals, buries siblings until next UTC day, and flags leeches", () => {
    const nowIso = "2026-12-14T15:30:00.000Z";
    expect(nextUtcDayIso(nowIso)).toBe("2026-12-15T00:00:00.000Z");
    expect(formatDurationLabel(60_000)).toBe("1m");
    expect(formatDurationLabel(3 * 3_600_000)).toBe("3h");
    expect(formatDurationLabel(4 * 86_400_000)).toBe("4d");
    expect(formatDurationLabel(45 * 86_400_000)).toBe("1.5mo");

    const fresh = createNewFsrsCardFields(nowIso);
    expect(computeCardRetrievability(fresh, nowIso)).toBeNull();

    const previews = previewReviewIntervals(fresh, nowIso);
    expect(previews.again.rating).toBe(1);
    expect(previews.hard.rating).toBe(2);
    expect(previews.good.rating).toBe(3);
    expect(previews.easy.rating).toBe(4);
    expect(previews.easy.intervalMs).toBeGreaterThanOrEqual(previews.good.intervalMs);

    const reviewed = scheduleFsrsReview(fresh, 3, nowIso);
    expect(reviewed.reps).toBe(1);
    expect(reviewed.fsrsState).not.toBe("New");
    expect(reviewed.lastReviewAt).toBe(nowIso);

    const dueReview = makeCard({
      id: "crd_01DUE000000000000000000001",
      fsrsState: "Review",
      reps: 2,
      stability: 5,
      difficulty: 5,
      dueAt: "2026-12-14T10:00:00.000Z",
      lastReviewAt: "2026-12-10T10:00:00.000Z",
    });
    const buried = makeCard({
      id: "crd_01BUR000000000000000000002",
      buriedUntil: nextUtcDayIso(nowIso),
    });
    const leech = makeCard({
      id: "crd_01LCH000000000000000000003",
      lapses: LEECH_LAPSE_THRESHOLD,
      skillId: "sk_tier_1",
    });
    const proposed = makeCard({
      id: "crd_01PRP000000000000000000004",
      status: "proposed",
    });

    const queue = buildStudyQueue([proposed, leech, buried, dueReview], nowIso, {
      dailyNewLimit: 5,
      skillTierById: { sk_tier_1: 1 },
    });
    expect(queue.dueReviews.map((c) => c.id)).toEqual([dueReview.id]);
    expect(queue.unlockedNew.map((c) => c.id)).toEqual([leech.id]);
    expect(queue.buriedCardIds).toEqual([buried.id]);
    expect(queue.leechCardIds).toEqual([leech.id]);
    expect(queue.due.map((c) => c.id)).toEqual([dueReview.id, leech.id]);
  });
});
