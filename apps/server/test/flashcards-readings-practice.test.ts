import fs from "node:fs";
import type { DraftCurriculumPlan } from "@curricula/core";
import { afterEach, describe, expect, it } from "vitest";
import {
  createMockAiFetch,
  createTempDbPath,
  startLiveServer,
  type TestServerHarness,
} from "./helpers.js";

const servers: TestServerHarness[] = [];
const tempDirs: string[] = [];

afterEach(async () => {
  while (servers.length > 0) await servers.pop()?.close();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("Flashcards (R06), Persisted Reading Quizzes (R20), Practice & Colab Export (R10)", () => {
  it("R06: flashcard review updates ONLY FSRS & recallScore and NEVER wipes conceptualScore or appliedScore", async () => {
    const { tmpDir, dbPath } = createTempDbPath();
    tempDirs.push(tmpDir);

    const mock = createMockAiFetch(() => ({
      text: JSON.stringify({
        cards: [
          {
            skillId: "placeholder",
            cardType: "cloze",
            frontMd:
              "With a $4096 context budget costing $5 and $10, {{c1::residual stream}} updates are {{c2::additive}}.",
            backMd: "residual stream / additive",
            explanationMd: "Currency literals $5 and $10 stay intact alongside cloze deletions.",
          },
        ],
      }),
    }));

    const srv1 = await startLiveServer({ dbPath, aiFetch: mock.fetchImpl });
    const { curricula } = (await (await fetch(`${srv1.baseUrl}/api/curricula`)).json()) as {
      curricula: Array<{ id: string }>;
    };
    const curId = curricula[0]?.id ?? "";
    const detail = (await (await fetch(`${srv1.baseUrl}/api/curricula/${curId}`)).json()) as {
      skills: Array<{ id: string; slug: string }>;
    };
    const skillId = detail.skills.find((s) => s.slug === "residual-stream")?.id ?? "";

    // Seed corroborated mastery (conceptual=0.85, applied=0.90, mastered)
    srv1.db
      .prepare(
        "UPDATE skills SET conceptual_score = 0.85, applied_score = 0.90, status = 'mastered', expertise_band = 'proficient', evidence_count = 3 WHERE id = ?",
      )
      .run(skillId);

    // Generate cloze cards containing currency ($5 and $10, $4096) -> expands into 2 sibling cards
    const genRes = await fetch(`${srv1.baseUrl}/api/curricula/${curId}/flashcards/generate`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Anthropic-Key": "sk-ant-test-cards-12345678",
      },
      body: JSON.stringify({ skillIds: [skillId], countPerSkill: 1 }),
    });
    expect(genRes.status).toBe(201);
    const generated = (await genRes.json()) as {
      cards: Array<{ id: string; noteGroupId: string; clozeIndex: number | null }>;
    };
    expect(generated.cards).toHaveLength(2);
    const firstCardId = generated.cards[0]?.id ?? "";
    const siblingCardId = generated.cards[1]?.id ?? "";

    // Review first card as Good (3) -> assert conceptualScore=0.85 & appliedScore=0.90 preserved!
    const revRes = await fetch(
      `${srv1.baseUrl}/api/curricula/${curId}/flashcards/${firstCardId}/review`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ rating: 3 }),
      },
    );
    expect(revRes.status).toBe(200);
    const rev = (await revRes.json()) as {
      card: { reps: number; fsrsState: string };
      updatedSkill: {
        conceptualScore: number;
        appliedScore: number;
        recallScore: number | null;
        status: string;
      };
      nextIntervals: { good: { label: string } };
    };
    expect(rev.card.reps).toBe(1);
    expect(rev.updatedSkill.conceptualScore).toBe(0.85);
    expect(rev.updatedSkill.appliedScore).toBe(0.9);
    expect(rev.updatedSkill.recallScore).toBeGreaterThan(0.9);
    expect(rev.updatedSkill.status).toBe("mastered");
    expect(rev.nextIntervals.good.label).toBeTruthy();

    // Sibling card in same noteGroupId is buried until next UTC day
    const deckRes = await fetch(
      `${srv1.baseUrl}/api/curricula/${curId}/flashcards?skillId=${skillId}`,
    );
    const deck = (await deckRes.json()) as {
      all: Array<{ id: string; buriedUntil: string | null }>;
      due: Array<{ id: string }>;
    };
    const sibling = deck.all.find((c) => c.id === siblingCardId);
    expect(sibling?.buriedUntil).not.toBeNull();
    expect(deck.due.some((c) => c.id === siblingCardId)).toBe(false);

    // Close & reopen DB -> conceptual & applied scores remain intact
    await srv1.close();
    const srv2 = await startLiveServer({ dbPath });
    servers.push(srv2);
    const reloaded = (await (await fetch(`${srv2.baseUrl}/api/curricula/${curId}`)).json()) as {
      skills: Array<{ id: string; conceptualScore: number; appliedScore: number; status: string }>;
    };
    const sk = reloaded.skills.find((s) => s.id === skillId);
    expect(sk?.conceptualScore).toBe(0.85);
    expect(sk?.appliedScore).toBe(0.9);
    expect(sk?.status).toBe("mastered");
  });

  it("R20: reading quiz generation and grading persist across DB reopen and update skill conceptual mastery", async () => {
    const { tmpDir, dbPath } = createTempDbPath();
    tempDirs.push(tmpDir);

    let phase: "quiz" | "grade" = "quiz";
    let targetSkillId = "";
    const mock = createMockAiFetch(() => {
      if (phase === "quiz") {
        return {
          text: JSON.stringify({
            summaryMd: "Explains QK routing vs OV copying in induction circuits.",
            questions: [
              {
                id: "q1",
                kind: "mcq",
                promptMd: "Which matrix controls where an attention head attends?",
                options: ["W_QK", "W_OV", "W_U", "MLP"],
                referenceAnswer: "W_QK",
                skillId: targetSkillId,
              },
              {
                id: "q2",
                kind: "short_answer",
                promptMd: "What role does the previous-token head play in an induction circuit?",
                options: null,
                referenceAnswer:
                  "Writes token A's identity into position B so the induction head can K-compose.",
                skillId: targetSkillId,
              },
            ],
          }),
        };
      }
      return {
        text: JSON.stringify({
          overallScore: 0.9,
          summaryMd: "Strong grasp of QK/OV separation and induction head composition.",
          questionGrades: [
            { questionId: "q1", correct: true, score: 1.0, feedbackMd: "Exact." },
            { questionId: "q2", correct: true, score: 0.8, feedbackMd: "Accurate mechanism." },
          ],
          misconceptions: [],
        }),
      };
    });

    const srv1 = await startLiveServer({ dbPath, aiFetch: mock.fetchImpl });
    const { curricula } = (await (await fetch(`${srv1.baseUrl}/api/curricula`)).json()) as {
      curricula: Array<{ id: string }>;
    };
    const curId = curricula[0]?.id ?? "";
    const detail = (await (await fetch(`${srv1.baseUrl}/api/curricula/${curId}`)).json()) as {
      skills: Array<{ id: string; slug: string }>;
      readings: Array<{ id: string }>;
    };
    targetSkillId = detail.skills.find((s) => s.slug === "induction-heads")?.id ?? "";
    const readingId = detail.readings[0]?.id ?? "";

    const quizRes = await fetch(
      `${srv1.baseUrl}/api/curricula/${curId}/readings/${readingId}/quiz`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Anthropic-Key": "sk-ant-test-quiz-12345678",
        },
        body: JSON.stringify({ questionCount: 2 }),
      },
    );
    expect(quizRes.status).toBe(201);
    const { quiz } = (await quizRes.json()) as {
      quiz: { id: string; status: string; questions: unknown[] };
    };
    expect(quiz.status).toBe("ready");
    expect(quiz.questions).toHaveLength(2);

    phase = "grade";
    const gradeRes = await fetch(
      `${srv1.baseUrl}/api/curricula/${curId}/readings/${readingId}/quiz/grade`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Anthropic-Key": "sk-ant-test-quiz-12345678",
        },
        body: JSON.stringify({
          quizId: quiz.id,
          answers: { q1: "W_QK", q2: "Copies A into B's residual stream for K-composition." },
        }),
      },
    );
    expect(gradeRes.status).toBe(200);
    const graded = (await gradeRes.json()) as {
      quiz: { status: string; score: number };
      updatedSkills: Array<{ id: string; conceptualScore: number }>;
    };
    expect(graded.quiz.status).toBe("graded");
    expect(graded.quiz.score).toBeCloseTo(0.9, 3);
    expect(graded.updatedSkills.find((s) => s.id === targetSkillId)?.conceptualScore).toBeCloseTo(
      0.9,
      3,
    );

    // Close & reopen DB -> graded quiz & skill score persist on GET /api/curricula/:id
    await srv1.close();
    const srv2 = await startLiveServer({ dbPath });
    servers.push(srv2);
    const reloaded = (await (await fetch(`${srv2.baseUrl}/api/curricula/${curId}`)).json()) as {
      readingQuizzes: Array<{
        id: string;
        status: string;
        score: number;
        answers: Record<string, string>;
      }>;
      skills: Array<{ id: string; conceptualScore: number | null }>;
    };
    const savedQuiz = reloaded.readingQuizzes.find((q) => q.id === quiz.id);
    expect(savedQuiz?.status).toBe("graded");
    expect(savedQuiz?.score).toBeCloseTo(0.9, 3);
    expect(savedQuiz?.answers?.q1).toBe("W_QK");
    expect(reloaded.skills.find((s) => s.id === targetSkillId)?.conceptualScore).toBeCloseTo(
      0.9,
      3,
    );
  });

  it("R10: enforces non-computational format & rejects .ipynb export for Jazz Harmony, while exporting clean nbformat 4.5 for computational items + exam mastery", async () => {
    let mode: "jazz_practice" | "comp_exam" | "grade_100" = "jazz_practice";
    const mock = createMockAiFetch(() => {
      if (mode === "jazz_practice") {
        return {
          text: JSON.stringify({
            itemKind: "project",
            format: "applied_creative",
            title: "ii-V-I Voice-Leading Arranging Brief",
            promptMd: "Write smooth 4-part rootless voicings for Dm9 - G13 - Cmaj9 in 3 keys.",
            skillIds: ["placeholder"],
            rubric: [
              {
                id: "c1",
                title: "Guide-tone resolution",
                description: "7ths resolve down to 3rds",
                weight: 0.5,
              },
              {
                id: "c2",
                title: "Voice-leading economy",
                description: "Common tones retained",
                weight: 0.5,
              },
            ],
            starterCode: "def ignore_this(): pass",
            colabCells: [{ id: "bad", cellType: "code", source: "print(1)" }],
            estimatedMinutes: 30,
          }),
        };
      }
      if (mode === "comp_exam") {
        return {
          text: JSON.stringify({
            itemKind: "exam",
            format: "computational",
            title: "Mechanistic Circuits Mastery Exam",
            promptMd: "Implement and explain activation patching denoising vs noising.",
            skillIds: ["placeholder"],
            rubric: [
              {
                id: "c1",
                title: "Patching implementation",
                description: "Correct clean/corrupted swap",
                weight: 0.5,
              },
              {
                id: "c2",
                title: "Causal interpretation",
                description: "Distinguishes necessity vs sufficiency",
                weight: 0.5,
              },
            ],
            starterCode: "def patch_activation(clean, corrupted):\n    raise NotImplementedError()",
            colabCells: [
              { id: "intro", cellType: "markdown", source: "# Mechanistic Circuits Mastery Exam" },
              {
                id: "code",
                cellType: "code",
                source: "def patch_activation(clean, corrupted): pass",
              },
            ],
            estimatedMinutes: 45,
          }),
        };
      }
      return {
        text: JSON.stringify({
          score: 1.0,
          passed: true,
          criterionResults: [
            { criterionId: "c1", score: 1.0, met: true, feedbackMd: "Exact." },
            { criterionId: "c2", score: 1.0, met: true, feedbackMd: "Clear causal explanation." },
          ],
          feedbackMd: "Complete mastery demonstrated.",
          misconceptions: [],
        }),
      };
    });

    const srv = await startLiveServer({ aiFetch: mock.fetchImpl });
    servers.push(srv);

    // 1. Create Jazz Harmony (applied_creative) curriculum
    const jazzPlan: DraftCurriculumPlan = {
      title: "Jazz Harmony",
      slug: "jazz-harmony",
      goalPrompt: "Voice-lead ii-V-I progressions fluidly",
      domainKind: "applied_creative",
      targetDepth: "practical_mastery",
      assumedBackground: ["Basic triads"],
      skills: [
        {
          slug: "guide-tones",
          title: "Guide Tones",
          summary: "3rds and 7ths",
          masteryCriteria: ["Resolve 7->3"],
          keyTerms: ["guide tone"],
        },
        {
          slug: "voicings",
          title: "Rootless Voicings",
          summary: "A/B voicings",
          masteryCriteria: ["Play in 12 keys"],
          keyTerms: ["shell"],
        },
      ],
      edges: [{ fromSlug: "guide-tones", toSlug: "voicings", strength: "hard" }],
    };
    const jazzDetail = (await (
      await fetch(`${srv.baseUrl}/api/curricula`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ plan: jazzPlan }),
      })
    ).json()) as { curriculum: { id: string }; skills: Array<{ id: string }> };

    const jazzPracRes = await fetch(
      `${srv.baseUrl}/api/curricula/${jazzDetail.curriculum.id}/practice/generate`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Anthropic-Key": "sk-ant-test-prac-12345678",
        },
        body: JSON.stringify({ itemKind: "project" }),
      },
    );
    expect(jazzPracRes.status).toBe(201);
    const { item: jazzItem } = (await jazzPracRes.json()) as {
      item: { id: string; format: string; starterCode: string | null; colabCells: unknown };
    };
    // Enforces non-computational format and strips any accidental starterCode/colabCells
    expect(jazzItem.format).toBe("applied_creative");
    expect(jazzItem.starterCode).toBeNull();
    expect(jazzItem.colabCells).toBeNull();

    // GET export.ipynb returns 400 NOT_COMPUTATIONAL for non-computational item (R10)
    const badExport = await fetch(
      `${srv.baseUrl}/api/curricula/${jazzDetail.curriculum.id}/practice/${jazzItem.id}/export.ipynb`,
    );
    expect(badExport.status).toBe(400);
    expect(((await badExport.json()) as { code: string }).code).toBe("NOT_COMPUTATIONAL");

    // 2. Computational Mech Interp starter item exports clean nbformat 4.5 .ipynb (zero hidden tests)
    const list = (await (await fetch(`${srv.baseUrl}/api/curricula`)).json()) as {
      curricula: Array<{ id: string; slug: string }>;
    };
    const mechId = list.curricula.find((c) => c.slug === "mechanistic-interpretability")?.id ?? "";
    const mechDetail = (await (await fetch(`${srv.baseUrl}/api/curricula/${mechId}`)).json()) as {
      skills: Array<{ id: string; slug: string }>;
      practiceItems: Array<{ id: string; format: string }>;
    };
    const starterItemId = mechDetail.practiceItems[0]?.id ?? "";
    const ipynbRes = await fetch(
      `${srv.baseUrl}/api/curricula/${mechId}/practice/${starterItemId}/export.ipynb`,
    );
    expect(ipynbRes.status).toBe(200);
    expect(ipynbRes.headers.get("content-type")).toContain("application/x-ipynb+json");
    const ipynbRaw = await ipynbRes.text();
    expect(ipynbRaw).not.toContain("_OBFUSCATED_TEST_SUITE_B64");
    expect(ipynbRaw).not.toContain("test_hidden.py");
    const nb = JSON.parse(ipynbRaw) as {
      nbformat: number;
      nbformat_minor: number;
      cells: unknown[];
    };
    expect(nb.nbformat).toBe(4);
    expect(nb.nbformat_minor).toBe(5);
    expect(nb.cells.length).toBeGreaterThanOrEqual(2);

    // 3. Generate computational exam & submit 100% -> advances skill to mastered (R05) & persists submission (R20)
    const patchSkillId = mechDetail.skills.find((s) => s.slug === "activation-patching")?.id ?? "";
    mode = "comp_exam";
    const examRes = await fetch(`${srv.baseUrl}/api/curricula/${mechId}/practice/generate`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Anthropic-Key": "sk-ant-test-prac-12345678",
      },
      body: JSON.stringify({ itemKind: "exam", skillIds: [patchSkillId] }),
    });
    expect(examRes.status).toBe(201);
    const { item: examItem } = (await examRes.json()) as { item: { id: string } };

    mode = "grade_100";
    const subRes = await fetch(
      `${srv.baseUrl}/api/curricula/${mechId}/practice/${examItem.id}/submit`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Anthropic-Key": "sk-ant-test-prac-12345678",
        },
        body: JSON.stringify({
          submissionText:
            "Denoising tests sufficiency by patching clean into corrupted; noising tests necessity.",
        }),
      },
    );
    expect(subRes.status).toBe(200);
    const subData = (await subRes.json()) as {
      submission: { id: string; score: number; passed: boolean };
      updatedSkills: Array<{
        id: string;
        status: string;
        conceptualScore: number;
        appliedScore: number;
      }>;
    };
    expect(subData.submission.passed).toBe(true);
    const skAfter = subData.updatedSkills.find((s) => s.id === patchSkillId);
    expect(skAfter?.appliedScore).toBe(1);
    expect(skAfter?.conceptualScore).toBe(1);
    expect(skAfter?.status).toBe("mastered");

    // Verify persisted submission appears on fresh GET /api/curricula/:id
    const refreshed = (await (await fetch(`${srv.baseUrl}/api/curricula/${mechId}`)).json()) as {
      practiceSubmissions: Array<{ id: string; practiceItemId: string }>;
    };
    expect(refreshed.practiceSubmissions.some((s) => s.id === subData.submission.id)).toBe(true);
  });

  it("immediately re-derives mastery for an unlinked skill hit by a high-severity reading quiz misconception, and accepts bare arXiv IDs on /api/curricula/plan", async () => {
    let unlinkedSkillId = "";
    let linkedSkillId = "";
    let phase: "quiz" | "grade" | "plan" = "quiz";

    const mockAi = createMockAiFetch(() => {
      if (phase === "quiz") {
        return {
          text: JSON.stringify({
            summaryMd: "Short summary",
            questions: [
              {
                id: "q1",
                kind: "short_answer",
                promptMd: "Explain residual stream addition.",
                options: null,
                referenceAnswer: "Additive vector space.",
                skillId: linkedSkillId,
              },
              {
                id: "q2",
                kind: "short_answer",
                promptMd: "Define logit lens.",
                options: null,
                referenceAnswer: "Project intermediate state through W_U.",
                skillId: linkedSkillId,
              },
            ],
          }),
        };
      }
      if (phase === "grade") {
        return {
          text: JSON.stringify({
            overallScore: 0.7,
            summaryMd: "Good overall, but confused SAE sparsity.",
            questionGrades: [
              { questionId: "q1", correct: true, score: 0.8, feedbackMd: "OK." },
              { questionId: "q2", correct: false, score: 0.6, feedbackMd: "Partial." },
            ],
            misconceptions: [
              {
                summary: "Confused sparse autoencoder L0 sparsity with dense basis neurons",
                severity: "high",
                skillId: unlinkedSkillId,
              },
            ],
          }),
        };
      }
      return {
        text: JSON.stringify({
          title: "FlashAttention Systems",
          slug: "flash-attention",
          domainKind: "computational",
          targetDepth: "practical_mastery",
          assumedBackground: ["PyTorch"],
          skills: [
            {
              slug: "gpu-memory",
              title: "GPU SRAM vs HBM Hierarchy",
              summary: "Bandwidth vs capacity tradeoffs",
              masteryCriteria: ["Explain IO complexity"],
              keyTerms: ["SRAM", "HBM"],
            },
            {
              slug: "tiling",
              title: "Online Softmax Tiling",
              summary: "Fuse attention without materializing N^2 matrix",
              masteryCriteria: ["Derive rescaling factor"],
              keyTerms: ["online softmax", "tiling"],
            },
          ],
          edges: [{ fromSlug: "gpu-memory", toSlug: "tiling", strength: "hard" }],
          readingSummaryMd: "IO-aware exact attention summary.",
        }),
      };
    });

    const mockArxivFetch: typeof fetch = async (input) => {
      const url = input.toString();
      if (url.includes("export.arxiv.org")) {
        return new Response(
          `<feed><entry><title>FlashAttention</title><author><name>Tri Dao</name></author><summary>Fast and memory-efficient exact attention with IO-awareness.</summary></entry></feed>`,
          { status: 200, headers: { "Content-Type": "application/atom+xml" } },
        );
      }
      return new Response("Not Found", { status: 404 });
    };

    const srv = await startLiveServer({
      aiFetch: mockAi.fetchImpl,
      readingFetch: mockArxivFetch,
      dnsLookup: async () => [{ address: "93.184.216.34", family: 4 }],
    });
    servers.push(srv);

    const { curricula } = (await (await fetch(`${srv.baseUrl}/api/curricula`)).json()) as {
      curricula: Array<{ id: string }>;
    };
    const curId = curricula[0]?.id ?? "";
    const detail = (await (await fetch(`${srv.baseUrl}/api/curricula/${curId}`)).json()) as {
      skills: Array<{ id: string; slug: string }>;
      readings: Array<{ id: string }>;
    };
    linkedSkillId = detail.skills.find((s) => s.slug === "residual-stream")?.id ?? "";
    unlinkedSkillId = detail.skills.find((s) => s.slug === "sparse-autoencoders")?.id ?? "";
    const readingId = detail.readings[0]?.id ?? "";

    // Mark unlinked skill as mastered before quiz grade
    srv.db
      .prepare(
        "UPDATE skills SET conceptual_score = 0.9, applied_score = 0.9, status = 'mastered', expertise_band = 'proficient' WHERE id = ?",
      )
      .run(unlinkedSkillId);

    const quizRes = await fetch(
      `${srv.baseUrl}/api/curricula/${curId}/readings/${readingId}/quiz`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Anthropic-Key": "sk-ant-test-unlinked-1111",
        },
        body: JSON.stringify({ questionCount: 2 }),
      },
    );
    const { quiz } = (await quizRes.json()) as { quiz: { id: string } };

    phase = "grade";
    const gradeRes = await fetch(
      `${srv.baseUrl}/api/curricula/${curId}/readings/${readingId}/quiz/grade`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Anthropic-Key": "sk-ant-test-unlinked-1111",
        },
        body: JSON.stringify({ quizId: quiz.id, answers: { q1: "adds", q2: "lens" } }),
      },
    );
    expect(gradeRes.status).toBe(200);
    const graded = (await gradeRes.json()) as {
      updatedSkills: Array<{ id: string; status: string }>;
    };
    expect(graded.updatedSkills.find((s) => s.id === unlinkedSkillId)?.status).toBe("developing");

    // Verify bare arXiv ID works on POST /api/curricula/plan
    phase = "plan";
    const planRes = await fetch(`${srv.baseUrl}/api/curricula/plan`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Anthropic-Key": "sk-ant-test-unlinked-1111",
      },
      body: JSON.stringify({ goalPrompt: "Learn FlashAttention", sourceUrl: "2205.14135" }),
    });
    expect(planRes.status).toBe(200);
    const planned = (await planRes.json()) as {
      extractedReading: { sourceKind: string; canonicalRef: string; title: string } | null;
    };
    expect(planned.extractedReading?.sourceKind).toBe("arxiv");
    expect(planned.extractedReading?.canonicalRef).toBe("arxiv:2205.14135");
    expect(planned.extractedReading?.title).toBe("FlashAttention");
  });

  it("supports manual flashcard creation, stateless AI drafting from highlighted text, and card editing", async () => {
    let preferredSkillId = "";
    const mock = createMockAiFetch(() => ({
      text: JSON.stringify({
        skillId: preferredSkillId,
        cardType: "basic",
        frontMd: "What is **causal necessity** in mechanistic interpretability?",
        backMd:
          "A component is causally necessary if ablating or corrupting it degrades the target behavior.",
        explanationMd:
          "Contrast with causal sufficiency, tested by restoring a component inside a corrupted run.",
      }),
    }));

    const srv = await startLiveServer({ aiFetch: mock.fetchImpl });
    servers.push(srv);

    const { curricula } = (await (await fetch(`${srv.baseUrl}/api/curricula`)).json()) as {
      curricula: Array<{ id: string }>;
    };
    const curId = curricula[0]?.id ?? "";
    const detail = (await (await fetch(`${srv.baseUrl}/api/curricula/${curId}`)).json()) as {
      skills: Array<{ id: string; slug: string }>;
    };
    preferredSkillId = detail.skills.find((s) => s.slug === "activation-patching")?.id ?? "";
    const otherSkillId = detail.skills.find((s) => s.slug === "residual-stream")?.id ?? "";

    const beforeList = (await (
      await fetch(`${srv.baseUrl}/api/curricula/${curId}/flashcards`)
    ).json()) as { all: unknown[] };
    const beforeCount = beforeList.all.length;

    // 1. Stateless AI draft from highlighted text writes ZERO rows to SQLite
    const draftRes = await fetch(`${srv.baseUrl}/api/curricula/${curId}/flashcards/draft`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Anthropic-Key": "sk-ant-test-draft-1234",
      },
      body: JSON.stringify({
        selectedText: "causal necessity",
        contextMd: "Noising tests **causal necessity** by corrupting a component in a clean run.",
        skillId: preferredSkillId,
      }),
    });
    expect(draftRes.status).toBe(200);
    const drafted = (await draftRes.json()) as {
      draft: { skillId: string; cardType: string; frontMd: string; backMd: string };
    };
    expect(drafted.draft.skillId).toBe(preferredSkillId);
    expect(drafted.draft.frontMd).toContain("causal necessity");

    const afterDraftList = (await (
      await fetch(`${srv.baseUrl}/api/curricula/${curId}/flashcards`)
    ).json()) as { all: unknown[] };
    expect(afterDraftList.all).toHaveLength(beforeCount);

    // 2. Save edited manual card -> persisted as source='manual', status='active'
    const createRes = await fetch(`${srv.baseUrl}/api/curricula/${curId}/flashcards`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        skillId: preferredSkillId,
        cardType: "basic",
        frontMd: `${drafted.draft.frontMd} (edited)`,
        backMd: drafted.draft.backMd,
        explanationMd: "My custom memory hook.",
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      card: { id: string; source: string; status: string; frontMd: string };
      cards: unknown[];
    };
    expect(created.card.source).toBe("manual");
    expect(created.card.status).toBe("active");
    expect(created.card.frontMd).toContain("(edited)");

    // 3. Multi-cloze manual card splits into sibling cards & invalid cloze/LaTeX rejected with 400
    const clozeRes = await fetch(`${srv.baseUrl}/api/curricula/${curId}/flashcards`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        skillId: preferredSkillId,
        cardType: "cloze",
        frontMd: "Noising tests {{c1::necessity}} while denoising tests {{c2::sufficiency}}.",
        backMd: "necessity / sufficiency",
      }),
    });
    expect(clozeRes.status).toBe(201);
    const clozeData = (await clozeRes.json()) as { cards: Array<{ clozeIndex: number }> };
    expect(clozeData.cards.map((c) => c.clozeIndex)).toEqual([1, 2]);

    const badClozeRes = await fetch(`${srv.baseUrl}/api/curricula/${curId}/flashcards`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        skillId: preferredSkillId,
        cardType: "cloze",
        frontMd: "No cloze tag here",
        backMd: "answer",
      }),
    });
    expect(badClozeRes.status).toBe(400);

    // 4. PATCH supports editing frontMd + moving skillId
    const editRes = await fetch(
      `${srv.baseUrl}/api/curricula/${curId}/flashcards/${created.card.id}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          skillId: otherSkillId,
          frontMd: "Updated manual question?",
        }),
      },
    );
    expect(editRes.status).toBe(200);
    const edited = (await editRes.json()) as { card: { skillId: string; frontMd: string } };
    expect(edited.card.skillId).toBe(otherSkillId);
    expect(edited.card.frontMd).toBe("Updated manual question?");
  });
});
