import type { PracticeItem, ReadingQuizRecord, ReadingRecord, SkillNode } from "@curricula/core";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CurriculumWorkspaceData } from "../src/lib/api";
import { PracticeView } from "../src/views/PracticeView";

afterEach(() => {
  cleanup();
});

const SAMPLE_SKILL: SkillNode = {
  id: "sk_1",
  curriculumId: "cur_1",
  slug: "voice-leading",
  title: "Voice Leading",
  summary: "Guide-tone resolution across ii-V-I cadences.",
  tier: 0,
  masteryCriteria: ["Resolve 7ths down by step"],
  keyTerms: ["guide tones"],
  introducedConcepts: [],
  claimedKnown: false,
  status: "developing",
  expertiseBand: "developing",
  conceptualScore: 0.7,
  appliedScore: 0.65,
  recallScore: null,
  confidence: 0.6,
  evidenceCount: 2,
  lastPracticedAt: "2026-12-14T00:00:00.000Z",
};

const NON_COMPUTATIONAL_ITEM: PracticeItem = {
  id: "prc_jazz",
  curriculumId: "cur_1",
  itemKind: "project",
  format: "applied_creative",
  title: "Jazz ii-V-I Reharmonization Etude",
  promptMd: "Voice-lead a 4-bar ii-V-I in Bb major using tritone substitution.",
  skillIds: ["sk_1"],
  rubric: [
    {
      id: "r1",
      title: "Smooth guide tones",
      description: "3rds and 7ths move by half-step or common tone.",
      weight: 1,
    },
  ],
  starterCode: null,
  colabCells: null,
  estimatedMinutes: 25,
  createdAt: "2026-12-14T01:00:00.000Z",
};

const COMPUTATIONAL_ITEM: PracticeItem = {
  id: "prc_code",
  curriculumId: "cur_1",
  itemKind: "exercise",
  format: "computational",
  title: "Direct Logit Attribution Lab",
  promptMd: "Compute per-head direct logit attribution in NumPy.",
  skillIds: ["sk_1"],
  rubric: [
    {
      id: "r2",
      title: "Correct projection",
      description: "Sum of component attributions matches final logit diff.",
      weight: 1,
    },
  ],
  starterCode: "def dla(comps, d): ...",
  colabCells: [{ id: "c1", cellType: "code", source: "print(1)" }],
  estimatedMinutes: 30,
  createdAt: "2026-12-14T02:00:00.000Z",
};

const SAMPLE_READING: ReadingRecord = {
  id: "rdg_1",
  curriculumId: "cur_1",
  sourceKind: "pasted_text",
  title: "Guide-Tone Lines in Bebop",
  authors: [],
  sourceUrl: null,
  canonicalRef: null,
  skillIds: ["sk_1"],
  summaryMd: "How 3rds and 7ths anchor functional progressions.",
  contentMd: "In a ii-V-I progression, the 7th of ii resolves down a half-step to the 3rd of V.",
  createdAt: "2026-12-14T00:00:00.000Z",
};

const GRADED_QUIZ: ReadingQuizRecord = {
  id: "qiz_1",
  readingId: "rdg_1",
  status: "graded",
  questions: [
    {
      id: "q1",
      kind: "short_answer",
      promptMd: "Where does the 7th of ii resolve in a ii-V-I?",
      options: null,
      referenceAnswer: "Down a half step to the 3rd of V.",
      skillId: "sk_1",
    },
    {
      id: "q2",
      kind: "mcq",
      promptMd: "Which matrix governs attention routing?",
      options: ["$W_{QK} = W_Q^T W_K$", "$W_{OV} = W_O W_V$"],
      referenceAnswer: "$W_{QK} = W_Q^T W_K$",
      skillId: "sk_1",
    },
  ],
  answers: { q1: "Down a half step to the 3rd of V.", q2: "$W_{QK} = W_Q^T W_K$" },
  grading: {
    overallScore: 0.9,
    summaryMd: "Strong grasp of guide-tone resolution.",
    questionGrades: [
      {
        questionId: "q1",
        correct: true,
        score: 0.9,
        feedbackMd: "Exact half-step resolution identified.",
      },
      {
        questionId: "q2",
        correct: true,
        score: 1,
        feedbackMd: "Correct QK routing matrix.",
      },
    ],
    misconceptions: [],
  },
  score: 0.9,
  createdAt: "2026-12-14T00:30:00.000Z",
  gradedAt: "2026-12-14T00:35:00.000Z",
};

function makeWorkspace(items: PracticeItem[]): CurriculumWorkspaceData {
  return {
    curriculum: {
      id: "cur_1",
      slug: "jazz-harmony",
      title: "Jazz Harmony",
      goalPrompt: "Master voice leading and reharmonization.",
      domainKind: "applied_creative",
      targetDepth: "practical_mastery",
      assumedBackground: [],
      skillCount: 1,
      readySkillCount: 0,
      dueCardCount: 0,
      proposedCardCount: 0,
      createdAt: "2026-12-14T00:00:00.000Z",
      updatedAt: "2026-12-14T00:00:00.000Z",
    },
    skills: [SAMPLE_SKILL],
    edges: [],
    misconceptions: [],
    readings: [SAMPLE_READING],
    practiceItems: items,
    cardCounts: { total: 0, due: 0, proposed: 0 },
    readingQuizzes: [GRADED_QUIZ],
    practiceSubmissions: [],
  };
}

describe("PracticeView — R10 Colab gating & R20 multi-item switcher + persisted reading quiz", () => {
  it("R10: hides Download Colab (.ipynb) for non-computational items and shows it for computational items", () => {
    render(
      <PracticeView
        workspace={makeWorkspace([NON_COMPUTATIONAL_ITEM, COMPUTATIONAL_ITEM])}
        onReadingAdded={vi.fn()}
        onQuizCreated={vi.fn()}
        onQuizGraded={vi.fn()}
        onPracticeAdded={vi.fn()}
        onPracticeSubmitted={vi.fn()}
        onOpenSettings={vi.fn()}
        onNotify={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("tab", { name: /Projects & Exams/i }));

    // Initially selects first item (non-computational Jazz etude)
    expect(screen.getByRole("heading", { name: NON_COMPUTATIONAL_ITEM.title })).toBeTruthy();
    expect(screen.queryByText(/Download Colab/i)).toBeNull();

    // Switch to second item (computational lab) via multi-item switcher
    fireEvent.click(screen.getByRole("button", { name: /Direct Logit Attribution Lab/i }));
    expect(screen.getByRole("heading", { name: COMPUTATIONAL_ITEM.title })).toBeTruthy();
    const downloadLink = screen.getByRole("link", { name: /Download Colab \(\.ipynb\)/i });
    expect(downloadLink.getAttribute("href")).toBe(
      "/api/curricula/cur_1/practice/prc_code/export.ipynb",
    );

    // Switch back -> Colab button disappears again
    fireEvent.click(screen.getByRole("button", { name: /Jazz ii-V-I Reharmonization Etude/i }));
    expect(screen.queryByText(/Download Colab/i)).toBeNull();
  });

  it("R20: displays persisted graded reading quiz score, feedback, and KaTeX MCQ options immediately on load", () => {
    const { container } = render(
      <PracticeView
        workspace={makeWorkspace([NON_COMPUTATIONAL_ITEM])}
        onReadingAdded={vi.fn()}
        onQuizCreated={vi.fn()}
        onQuizGraded={vi.fn()}
        onPracticeAdded={vi.fn()}
        onPracticeSubmitted={vi.fn()}
        onOpenSettings={vi.fn()}
        onNotify={vi.fn()}
      />,
    );

    const resultBox = screen.getByTestId("reading-quiz-result");
    expect(resultBox.textContent).toContain("Saved Score: 90%");
    expect(resultBox.textContent).toContain("Strong grasp of guide-tone resolution.");
    expect(screen.getByText(/Exact half-step resolution identified/i)).toBeTruthy();
    // MCQ LaTeX options render via KaTeX, never raw dollar-wrapped text
    expect(container.querySelectorAll("label .katex").length).toBe(2);
    expect(container.textContent).not.toContain("$W_{QK}");
  });
});
