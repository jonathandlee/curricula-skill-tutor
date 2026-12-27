import type { DraftCurriculumPlan, Flashcard } from "@curricula/core";
import { afterEach, describe, expect, it } from "vitest";
import { createSession, SESSION_COOKIE_NAME } from "../src/auth/discord.js";
import { execSql, insertEntity } from "../src/db/database.js";
import {
  CODECS,
  getOrCreateTutorThread,
  insertOralCheck,
  insertTutorTurn,
  listFlashcards,
  listOralChecks,
  listTutorTurns,
  upsertUser,
} from "../src/db/repo.js";
import { startLiveServer, type TestServerHarness } from "./helpers.js";

const servers: TestServerHarness[] = [];

afterEach(async () => {
  while (servers.length > 0) {
    const s = servers.pop();
    if (s) await s.close();
  }
});

interface SeededProgress {
  curriculumId: string;
  skillAId: string;
  skillBId: string;
  cardAId: string;
  cardBId: string;
  readingId: string;
  practiceItemId: string;
}

async function seedRichProgress(server: TestServerHarness): Promise<SeededProgress> {
  const listRes = await fetch(`${server.baseUrl}/api/curricula`);
  expect(listRes.status).toBe(200);
  const { curricula } = (await listRes.json()) as { curricula: Array<{ id: string }> };
  const curriculumId = curricula[0]?.id;
  if (!curriculumId) throw new Error("Expected starter curriculum");

  const detailRes = await fetch(`${server.baseUrl}/api/curricula/${curriculumId}`);
  const detail = (await detailRes.json()) as {
    skills: Array<{ id: string; slug: string }>;
    readings: Array<{ id: string }>;
    practiceItems: Array<{ id: string }>;
  };
  const skillAId = detail.skills[0]?.id;
  const skillBId = detail.skills[1]?.id;
  const readingId = detail.readings[0]?.id;
  const practiceItemId = detail.practiceItems[0]?.id;
  if (!skillAId || !skillBId || !readingId || !practiceItemId) {
    throw new Error("Expected starter skills, reading, and practice item");
  }

  const nowIso = "2026-12-18T12:00:00.000Z";
  // Populate progress on both skills
  execSql(
    server.db,
    `UPDATE skills
     SET claimed_known=1, introduced_concepts_json='["residual stream","logit lens"]',
         conceptual_score=0.82, applied_score=0.88, recall_score=0.91,
         status='mastered', expertise_band='proficient', confidence=0.85,
         evidence_count=4, last_practiced_at=?
     WHERE id IN (?, ?)`,
    nowIso,
    skillAId,
    skillBId,
  );

  // Add tutor threads + turns for overall, skillA, and skillB
  for (const scope of [
    { kind: "overall" as const },
    { kind: "skill" as const, skillId: skillAId },
    { kind: "skill" as const, skillId: skillBId },
  ]) {
    const thread = getOrCreateTutorThread(server.db, curriculumId, scope, nowIso);
    insertTutorTurn(server.db, {
      threadId: thread.id,
      role: "assistant",
      mode: "study",
      contentMd: `Opening prompt for ${scope.kind}`,
      assessment: null,
      verification: null,
      recommendedSkillId: null,
      proposedCardId: null,
      costUsd: 0.001,
      createdAt: nowIso,
    });
  }

  // Add oral checks for overall, skillA, and skillB
  for (const scope of [
    { kind: "overall" as const },
    { kind: "skill" as const, skillId: skillAId },
    { kind: "skill" as const, skillId: skillBId },
  ]) {
    insertOralCheck(server.db, {
      curriculumId,
      scope,
      checkKind: "mastery",
      status: "completed",
      totalQuestions: 4,
      answeredCount: 4,
      items: [],
      verdict: null,
      priorStatusBySkillId: {},
      costUsd: 0.002,
      createdAt: nowIso,
      updatedAt: nowIso,
      completedAt: nowIso,
    });
  }

  // Add active misconceptions for overall, skillA, and skillB
  insertEntity(server.db, "misconceptions", {
    id: "mis_overall",
    curriculumId,
    skillId: null,
    summary: "Overall misconception",
    learnerQuote: null,
    severity: "medium",
    source: "tutor",
    status: "active",
    createdAt: nowIso,
    resolvedAt: null,
  });
  insertEntity(server.db, "misconceptions", {
    id: "mis_a",
    curriculumId,
    skillId: skillAId,
    summary: "Skill A misconception",
    learnerQuote: null,
    severity: "high",
    source: "tutor",
    status: "active",
    createdAt: nowIso,
    resolvedAt: null,
  });
  insertEntity(server.db, "misconceptions", {
    id: "mis_b",
    curriculumId,
    skillId: skillBId,
    summary: "Skill B misconception",
    learnerQuote: null,
    severity: "high",
    source: "tutor",
    status: "active",
    createdAt: nowIso,
    resolvedAt: null,
  });

  // Review one flashcard on skillA and one on skillB via real API, plus insert a proposed card on skillA
  const allCards = listFlashcards(server.db, curriculumId);
  const cardA = allCards.find((c) => c.skillId === skillAId && c.status === "active");
  const cardB = allCards.find((c) => c.skillId === skillBId && c.status === "active");
  if (!cardA || !cardB) throw new Error("Expected starter active flashcards for skillA & skillB");

  const revA = await fetch(
    `${server.baseUrl}/api/curricula/${curriculumId}/flashcards/${cardA.id}/review`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ rating: 3 }),
    },
  );
  expect(revA.status).toBe(200);
  const revB = await fetch(
    `${server.baseUrl}/api/curricula/${curriculumId}/flashcards/${cardB.id}/review`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ rating: 3 }),
    },
  );
  expect(revB.status).toBe(200);

  insertEntity(server.db, "flashcards", {
    id: "fc_prop_a",
    curriculumId,
    skillId: skillAId,
    noteGroupId: "ng_prop_a",
    cardType: "basic",
    status: "proposed",
    source: "misconception",
    proposalReason: "Fix misconception on Skill A",
    misconceptionId: "mis_a",
    frontMd: "Proposed front A",
    backMd: "Proposed back A",
    explanationMd: null,
    clozeIndex: null,
    fsrsState: "New",
    dueAt: nowIso,
    stability: 0,
    difficulty: 0,
    scheduledDays: 0,
    learningSteps: 0,
    reps: 0,
    lapses: 0,
    lastReviewAt: null,
    buriedUntil: null,
    createdAt: nowIso,
  } satisfies Flashcard);

  // Add a graded reading quiz and practice submission
  insertEntity(
    server.db,
    "reading_quizzes",
    {
      id: "qz_1",
      readingId,
      status: "graded",
      questions: [
        {
          id: "q1",
          kind: "short_answer",
          promptMd: "Explain residual stream",
          options: null,
          referenceAnswer: "Sum of component writes",
          skillId: skillAId,
        },
      ],
      answers: { q1: "Sum of writes" },
      grading: {
        overallScore: 0.9,
        summaryMd: "Strong",
        questionGrades: [{ questionId: "q1", correct: true, score: 0.9, feedbackMd: "Good" }],
        misconceptions: [],
      },
      score: 0.9,
      createdAt: nowIso,
      gradedAt: nowIso,
    },
    CODECS.quiz,
  );
  insertEntity(
    server.db,
    "practice_submissions",
    {
      id: "sub_1",
      practiceItemId,
      submissionText: "def solve(): return 42",
      score: 0.95,
      passed: true,
      criterionResults: [{ criterionId: "c1", score: 0.95, met: true, feedbackMd: "Solid" }],
      feedbackMd: "Great work",
      misconceptions: [],
      createdAt: nowIso,
    },
    CODECS.submission,
  );

  return {
    curriculumId,
    skillAId,
    skillBId,
    cardAId: cardA.id,
    cardBId: cardB.id,
    readingId,
    practiceItemId,
  };
}

const REPLACEMENT_PLAN: DraftCurriculumPlan = {
  title: "Jazz Harmony & Reharmonization",
  slug: "jazz-harmony",
  goalPrompt: "Master jazz ii-V-I voice leading and tritone substitutions.",
  domainKind: "applied_creative",
  targetDepth: "practical_mastery",
  assumedBackground: ["Major and minor scales"],
  skills: [
    {
      slug: "guide-tones",
      title: "Guide-Tone Voice Leading",
      summary: "Connect 3rds and 7ths smoothly across diatonic ii-V-I progressions.",
      masteryCriteria: ["Voice-lead 3rds and 7ths in all 12 keys"],
      keyTerms: ["guide tone", "3rd", "7th"],
    },
    {
      slug: "tritone-subs",
      title: "Tritone Substitutions",
      summary: "Swap dominant chords a tritone apart while keeping shared guide tones.",
      masteryCriteria: ["Reharmonize a standard turnaround with bII7"],
      keyTerms: ["tritone substitution", "shared guide tones"],
    },
  ],
  edges: [{ fromSlug: "guide-tones", toSlug: "tritone-subs", strength: "hard" }],
};

describe("Progress reset & curriculum regeneration API", () => {
  it("resets whole curriculum with default keep_and_reset_schedule, preserving map/readings/practice", async () => {
    const server = await startLiveServer({
      now: () => new Date("2026-12-18T13:00:00.000Z"),
    });
    servers.push(server);
    const seeded = await seedRichProgress(server);

    // Default empty body -> keep_and_reset_schedule
    const res = await fetch(`${server.baseUrl}/api/curricula/${seeded.curriculumId}/reset`, {
      method: "POST",
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      curriculum: { id: string; readySkillCount: number };
      skills: Array<{
        id: string;
        status: string;
        expertiseBand: string;
        conceptualScore: number | null;
        appliedScore: number | null;
        recallScore: number | null;
        evidenceCount: number;
        claimedKnown: boolean;
        introducedConcepts: string[];
        lastPracticedAt: string | null;
      }>;
      edges: unknown[];
      misconceptions: unknown[];
      readings: Array<{ id: string }>;
      readingQuizzes: unknown[];
      practiceItems: Array<{ id: string }>;
      practiceSubmissions: unknown[];
      cardCounts: { total: number; proposed: number };
    };

    expect(body.curriculum.id).toBe(seeded.curriculumId);
    expect(body.curriculum.readySkillCount).toBe(0);
    expect(body.skills.length).toBeGreaterThanOrEqual(2);
    expect(body.edges.length).toBeGreaterThan(0);
    for (const sk of body.skills) {
      expect(sk.status).toBe("unassessed");
      expect(sk.expertiseBand).toBe("novice");
      expect(sk.conceptualScore).toBeNull();
      expect(sk.appliedScore).toBeNull();
      expect(sk.recallScore).toBeNull();
      expect(sk.evidenceCount).toBe(0);
      expect(sk.claimedKnown).toBe(false);
      expect(sk.introducedConcepts).toEqual([]);
      expect(sk.lastPracticedAt).toBeNull();
    }

    // Readings and practice prompts stay; quizzes, submissions, misconceptions, threads, oral checks cleared
    expect(body.readings.some((r) => r.id === seeded.readingId)).toBe(true);
    expect(body.practiceItems.some((p) => p.id === seeded.practiceItemId)).toBe(true);
    expect(body.readingQuizzes).toHaveLength(0);
    expect(body.practiceSubmissions).toHaveLength(0);
    expect(body.misconceptions).toHaveLength(0);

    // Proposed card removed; existing active cards kept and reset to New
    expect(body.cardCounts.proposed).toBe(0);
    expect(body.cardCounts.total).toBeGreaterThan(0);
    const cardsAfter = listFlashcards(server.db, seeded.curriculumId);
    expect(cardsAfter.some((c) => c.id === "fc_prop_a")).toBe(false);
    const cardAAfter = cardsAfter.find((c) => c.id === seeded.cardAId);
    expect(cardAAfter?.fsrsState).toBe("New");
    expect(cardAAfter?.reps).toBe(0);
    expect(cardAAfter?.stability).toBe(0);
    expect(cardAAfter?.lastReviewAt).toBeNull();

    // Oral check now offers placement check again and has no old history
    const checksRes = await fetch(
      `${server.baseUrl}/api/curricula/${seeded.curriculumId}/oral-checks?scope=overall`,
    );
    const checksBody = (await checksRes.json()) as {
      activeCheck: unknown;
      history: unknown[];
      suggestedKind: string;
    };
    expect(checksBody.history).toHaveLength(0);
    expect(checksBody.suggestedKind).toBe("placement");
  });

  it("resets whole curriculum with keep_with_history and delete flashcard modes", async () => {
    const server = await startLiveServer({
      now: () => new Date("2026-12-18T13:00:00.000Z"),
    });
    servers.push(server);
    const seeded = await seedRichProgress(server);

    const beforeCardA = listFlashcards(server.db, seeded.curriculumId).find(
      (c) => c.id === seeded.cardAId,
    );
    expect(beforeCardA?.reps).toBe(1);

    // 1. keep_with_history preserves FSRS reps/stability and honestly derives recallScore
    const keepRes = await fetch(`${server.baseUrl}/api/curricula/${seeded.curriculumId}/reset`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ flashcardsMode: "keep_with_history" }),
    });
    expect(keepRes.status).toBe(200);
    const keepBody = (await keepRes.json()) as {
      skills: Array<{
        id: string;
        conceptualScore: number | null;
        appliedScore: number | null;
        recallScore: number | null;
        status: string;
      }>;
      cardCounts: { total: number; proposed: number };
    };
    expect(keepBody.cardCounts.proposed).toBe(0);
    expect(keepBody.cardCounts.total).toBeGreaterThan(0);
    const afterKeepCardA = listFlashcards(server.db, seeded.curriculumId).find(
      (c) => c.id === seeded.cardAId,
    );
    expect(afterKeepCardA?.reps).toBe(1);
    expect(afterKeepCardA?.stability).toBe(beforeCardA?.stability);
    const skillAAfterKeep = keepBody.skills.find((s) => s.id === seeded.skillAId);
    expect(skillAAfterKeep?.conceptualScore).toBeNull();
    expect(skillAAfterKeep?.appliedScore).toBeNull();
    expect(skillAAfterKeep?.recallScore).not.toBeNull();
    expect(skillAAfterKeep?.status).toBe("developing");

    // 2. delete removes every flashcard and leaves every skill strictly unassessed
    const delRes = await fetch(`${server.baseUrl}/api/curricula/${seeded.curriculumId}/reset`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ flashcardsMode: "delete" }),
    });
    expect(delRes.status).toBe(200);
    const delBody = (await delRes.json()) as {
      skills: Array<{ id: string; status: string; recallScore: number | null }>;
      cardCounts: { total: number; due: number; proposed: number };
    };
    expect(delBody.cardCounts).toEqual({ total: 0, due: 0, proposed: 0 });
    expect(listFlashcards(server.db, seeded.curriculumId)).toHaveLength(0);
    for (const sk of delBody.skills) {
      expect(sk.status).toBe("unassessed");
      expect(sk.recallScore).toBeNull();
    }
  });

  it("resets an individual skill without touching sibling skills, overall thread, or shared artifacts", async () => {
    const server = await startLiveServer({
      now: () => new Date("2026-12-18T13:00:00.000Z"),
    });
    servers.push(server);
    const seeded = await seedRichProgress(server);

    const beforeDetail = (await (
      await fetch(`${server.baseUrl}/api/curricula/${seeded.curriculumId}`)
    ).json()) as { skills: Array<Record<string, unknown>> };
    const skBBefore = beforeDetail.skills.find((s) => s.id === seeded.skillBId);

    const res = await fetch(
      `${server.baseUrl}/api/curricula/${seeded.curriculumId}/skills/${seeded.skillAId}/reset`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ flashcardsMode: "delete" }),
      },
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      skills: Array<{
        id: string;
        status: string;
        conceptualScore: number | null;
        appliedScore: number | null;
        recallScore: number | null;
        evidenceCount: number;
      }>;
      misconceptions: Array<{ id: string }>;
      readingQuizzes: Array<{ id: string }>;
      practiceSubmissions: Array<{ id: string }>;
    };

    const skA = body.skills.find((s) => s.id === seeded.skillAId);
    const skB = body.skills.find((s) => s.id === seeded.skillBId);
    expect(skA?.status).toBe("unassessed");
    expect(skA?.conceptualScore).toBeNull();
    expect(skA?.evidenceCount).toBe(0);

    // Sibling skill B completely untouched (exact deep equality)
    expect(skB).toEqual(skBBefore);
    expect(skB?.conceptualScore).toBe(0.82);
    expect(skB?.appliedScore).toBe(0.88);

    // Only skill A misconceptions deleted; overall and skill B remain
    expect(body.misconceptions.map((m) => m.id).sort()).toEqual(["mis_b", "mis_overall"]);
    // Shared reading quizzes & practice submissions untouched
    expect(body.readingQuizzes).toHaveLength(1);
    expect(body.practiceSubmissions).toHaveLength(1);

    // Skill A flashcards deleted; Skill B flashcards untouched (still reviewed!)
    expect(listFlashcards(server.db, seeded.curriculumId, seeded.skillAId)).toHaveLength(0);
    const cardBAfter = listFlashcards(server.db, seeded.curriculumId, seeded.skillBId).find(
      (c) => c.id === seeded.cardBId,
    );
    expect(cardBAfter?.reps).toBe(1);

    // Skill A thread & oral checks deleted; overall and skill B threads/checks untouched
    const overallThread = getOrCreateTutorThread(
      server.db,
      seeded.curriculumId,
      { kind: "overall" },
      "2026-12-18T13:00:00.000Z",
    );
    expect(listTutorTurns(server.db, overallThread.id)).toHaveLength(1);
    expect(listOralChecks(server.db, seeded.curriculumId, { kind: "overall" })).toHaveLength(1);
    expect(
      listOralChecks(server.db, seeded.curriculumId, { kind: "skill", skillId: seeded.skillAId }),
    ).toHaveLength(0);
    expect(
      listOralChecks(server.db, seeded.curriculumId, { kind: "skill", skillId: seeded.skillBId }),
    ).toHaveLength(1);

    // Unknown skill ID -> 404
    const missingRes = await fetch(
      `${server.baseUrl}/api/curricula/${seeded.curriculumId}/skills/sk_nonexistent/reset`,
      { method: "POST" },
    );
    expect(missingRes.status).toBe(404);
  });

  it("regenerates a curriculum atomically in place, rolling back cyclic DAGs and respecting keepReadings", async () => {
    const server = await startLiveServer({
      now: () => new Date("2026-12-18T14:00:00.000Z"),
    });
    servers.push(server);
    const seeded = await seedRichProgress(server);

    // 1. Cyclic plan fails 400 and mutates ZERO rows
    const cyclicPlan: DraftCurriculumPlan = {
      ...REPLACEMENT_PLAN,
      edges: [
        { fromSlug: "guide-tones", toSlug: "tritone-subs", strength: "hard" },
        { fromSlug: "tritone-subs", toSlug: "guide-tones", strength: "hard" },
      ],
    };
    const badRes = await fetch(
      `${server.baseUrl}/api/curricula/${seeded.curriculumId}/regenerate`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ plan: cyclicPlan, keepReadings: true }),
      },
    );
    expect(badRes.status).toBe(400);
    const stillOriginal = (await (
      await fetch(`${server.baseUrl}/api/curricula/${seeded.curriculumId}`)
    ).json()) as { curriculum: { title: string }; skills: Array<{ id: string }> };
    expect(stillOriginal.curriculum.title).toContain("Mechanistic Interpretability");
    expect(stillOriginal.skills.some((s) => s.id === seeded.skillAId)).toBe(true);

    // 2. Valid regenerate with keepReadings: true preserves curriculum ID + readings (cleared skillIds & quizzes)
    const regenKeepRes = await fetch(
      `${server.baseUrl}/api/curricula/${seeded.curriculumId}/regenerate`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ plan: REPLACEMENT_PLAN, keepReadings: true }),
      },
    );
    expect(regenKeepRes.status).toBe(200);
    const regenKeep = (await regenKeepRes.json()) as {
      curriculum: { id: string; title: string; domainKind: string; skillCount: number };
      skills: Array<{ slug: string; status: string }>;
      edges: unknown[];
      readings: Array<{ id: string; skillIds: string[] }>;
      readingQuizzes: unknown[];
      practiceItems: unknown[];
      misconceptions: unknown[];
      cardCounts: { total: number; proposed: number };
    };
    expect(regenKeep.curriculum.id).toBe(seeded.curriculumId);
    expect(regenKeep.curriculum.title).toBe("Jazz Harmony & Reharmonization");
    expect(regenKeep.curriculum.domainKind).toBe("applied_creative");
    expect(regenKeep.skills.map((s) => s.slug).sort()).toEqual(["guide-tones", "tritone-subs"]);
    expect(regenKeep.edges).toHaveLength(1);
    expect(regenKeep.readings.some((r) => r.id === seeded.readingId)).toBe(true);
    expect(regenKeep.readings.find((r) => r.id === seeded.readingId)?.skillIds).toEqual([]);
    expect(regenKeep.readingQuizzes).toHaveLength(0);
    expect(regenKeep.practiceItems).toHaveLength(0);
    expect(regenKeep.misconceptions).toHaveLength(0);
    expect(regenKeep.cardCounts).toEqual({ total: 0, due: 0, proposed: 0 });
    expect(listOralChecks(server.db, seeded.curriculumId, { kind: "overall" })).toHaveLength(0);

    // 3. Valid regenerate with keepReadings: false removes readings too
    const regenDropRes = await fetch(
      `${server.baseUrl}/api/curricula/${seeded.curriculumId}/regenerate`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ plan: REPLACEMENT_PLAN, keepReadings: false }),
      },
    );
    expect(regenDropRes.status).toBe(200);
    const regenDrop = (await regenDropRes.json()) as { readings: unknown[] };
    expect(regenDrop.readings).toHaveLength(0);
  });

  it("enforces strict per-user isolation on reset and regenerate endpoints (404)", async () => {
    const server = await startLiveServer({
      envOverrides: {
        DISCORD_CLIENT_ID: "cid",
        DISCORD_CLIENT_SECRET: "csec",
        DISCORD_REDIRECT_URI: "https://v2.example.test/api/auth/discord/callback",
      },
    });
    servers.push(server);

    const nowIso = new Date().toISOString();
    upsertUser(
      server.db,
      { id: "user_a", username: "alice", displayName: "Alice", avatarUrl: null },
      nowIso,
    );
    upsertUser(
      server.db,
      { id: "user_b", username: "bob", displayName: "Bob", avatarUrl: null },
      nowIso,
    );
    const tokA = createSession(server.config.sessionSecret, {
      id: "user_a",
      username: "alice",
    }).token;
    const tokB = createSession(server.config.sessionSecret, {
      id: "user_b",
      username: "bob",
    }).token;
    const cookieA = `${SESSION_COOKIE_NAME}=${tokA}`;
    const cookieB = `${SESSION_COOKIE_NAME}=${tokB}`;

    const listA = (await (
      await fetch(`${server.baseUrl}/api/curricula`, { headers: { Cookie: cookieA } })
    ).json()) as { curricula: Array<{ id: string }> };
    const curA = listA.curricula[0]?.id;
    if (!curA) throw new Error("Expected Alice curriculum");

    const detailA = (await (
      await fetch(`${server.baseUrl}/api/curricula/${curA}`, { headers: { Cookie: cookieA } })
    ).json()) as { skills: Array<{ id: string }> };
    const skillA = detailA.skills[0]?.id;
    if (!skillA) throw new Error("Expected Alice skill");

    const r1 = await fetch(`${server.baseUrl}/api/curricula/${curA}/reset`, {
      method: "POST",
      headers: { Cookie: cookieB, "Content-Type": "application/json" },
      body: JSON.stringify({ flashcardsMode: "delete" }),
    });
    const r2 = await fetch(`${server.baseUrl}/api/curricula/${curA}/skills/${skillA}/reset`, {
      method: "POST",
      headers: { Cookie: cookieB, "Content-Type": "application/json" },
      body: JSON.stringify({ flashcardsMode: "delete" }),
    });
    const r3 = await fetch(`${server.baseUrl}/api/curricula/${curA}/regenerate`, {
      method: "POST",
      headers: { Cookie: cookieB, "Content-Type": "application/json" },
      body: JSON.stringify({ plan: REPLACEMENT_PLAN, keepReadings: false }),
    });
    expect(r1.status).toBe(404);
    expect(r2.status).toBe(404);
    expect(r3.status).toBe(404);
  });
});
