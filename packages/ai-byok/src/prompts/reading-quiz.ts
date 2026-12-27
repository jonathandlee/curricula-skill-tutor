import {
  assertNever,
  type ByokVendor,
  type DomainKind,
  type ReadingQuizGradeReport,
  ReadingQuizGradeReportSchema,
  type ReadingQuizQuestion,
  ReadingQuizQuestionSchema,
  type ReadingSourceKind,
} from "@curricula/core";
import { z } from "zod";
import type { AiRouter } from "../router.js";

const MAX_READING_CHARS = 22_000;
const GeneratedReadingQuizSchema = z.object({
  summaryMd: z.string().trim().min(1).max(4000),
  questions: z.array(ReadingQuizQuestionSchema).min(2).max(10),
});

export interface GenerateReadingQuizInput {
  curriculumTitle: string;
  domainKind: DomainKind;
  reading: {
    title: string;
    sourceKind: ReadingSourceKind;
    contentMd: string;
    summaryMd?: string | undefined;
  };
  skills: Array<{ id: string; title: string; summary: string }>;
  questionCount?: number | undefined;
  signal?: AbortSignal | undefined;
}
export interface GenerateReadingQuizResult {
  questions: ReadingQuizQuestion[];
  summaryMd: string;
  provider: ByokVendor;
  model: string;
  costUsd: number;
}
export interface GradeReadingQuizInput {
  curriculumTitle: string;
  domainKind: DomainKind;
  reading: { title: string; contentMd: string };
  questions: ReadingQuizQuestion[];
  answers: Record<string, string>;
  signal?: AbortSignal | undefined;
}
export interface GradeReadingQuizResult {
  report: ReadingQuizGradeReport;
  provider: ByokVendor;
  model: string;
  costUsd: number;
}

function excerptReading(content: string): string {
  const t = content.trim();
  return t.length <= MAX_READING_CHARS
    ? t
    : `${t.slice(0, 15_400)}\n\n[... excerpt omitted ...]\n\n${t.slice(-5_500)}`;
}

function readingFocus(domain: DomainKind): string {
  switch (domain) {
    case "computational":
      return "mechanisms, causal claims, ablations, failure modes";
    case "mathematical":
      return "hypotheses, proof steps, necessary/sufficient conditions, counterexamples";
    case "conceptual_humanities":
      return "central arguments, doctrinal tensions, textual evidence";
    case "applied_creative":
      return "theory-to-practice choices, structure, stylistic analysis";
    default:
      return assertNever(domain);
  }
}

/** Generates 2-10 reading-grounded comprehension questions for ANY reading source. */
export async function generateReadingQuiz(
  router: AiRouter,
  input: GenerateReadingQuizInput,
): Promise<GenerateReadingQuizResult> {
  const count = Math.min(10, Math.max(2, Math.round(input.questionCount ?? 4)));
  const validSkills = new Set(input.skills.map((s) => s.id));
  const system = `Domain-agnostic reading quiz author testing ${readingFocus(input.domainKind)}. Return concise summaryMd and ${count} reading-grounded questions mixing 'mcq' (4 options) and 'short_answer' (options: null) with IDs q1..qN and valid skillId or null.`;
  const skillsText = input.skills.map((s) => `- ${s.id}: ${s.title}`).join("\n") || "None";

  const res = await router.generateStructured({
    role: "generator",
    schema: GeneratedReadingQuizSchema,
    schemaName: "reading_quiz",
    system,
    messages: [
      {
        role: "user",
        content: `Curriculum: ${input.curriculumTitle} (${input.domainKind})\nReading: ${input.reading.title} (${input.reading.sourceKind})\nSkills:\n${skillsText}\n\n=== READING ===\n${excerptReading(input.reading.contentMd)}`,
      },
    ],
    temperature: 0.3,
    maxTokens: 4096,
    signal: input.signal,
    label: "generate_reading_quiz",
  });

  return {
    questions: res.data.questions.map((q, i) => ({
      ...q,
      id: q.id.trim() || `q${i + 1}`,
      options: q.kind === "mcq" ? q.options : null,
      skillId: q.skillId && validSkills.has(q.skillId) ? q.skillId : null,
    })),
    summaryMd: res.data.summaryMd.trim(),
    provider: res.provider,
    model: res.model,
    costUsd: res.costUsd,
  };
}

/** Grades learner answers honestly against the reading text and reference answers. */
export async function gradeReadingQuiz(
  router: AiRouter,
  input: GradeReadingQuizInput,
): Promise<GradeReadingQuizResult> {
  if (input.questions.length === 0)
    throw new Error("gradeReadingQuiz requires at least one question.");
  const system =
    "Honest reading quiz grader. Grade strictly against the reading and referenceAnswer (0.0 blank/wrong; partial credit only for genuine partial accuracy). Return one questionGrade per questionId and list concrete misconceptions only for real confusion.";
  const qa = input.questions
    .map(
      (q) =>
        `- [${q.id}] (${q.kind}, skill=${q.skillId ?? "none"}): ${q.promptMd}${q.options ? ` | Options: ${q.options.join(" ; ")}` : ""}\n  Ref: ${q.referenceAnswer}\n  Learner: ${(input.answers[q.id] ?? "").trim() || "(no answer)"}`,
    )
    .join("\n\n");

  const res = await router.generateStructured({
    role: "generator",
    schema: ReadingQuizGradeReportSchema,
    schemaName: "reading_quiz_grade",
    system,
    messages: [
      {
        role: "user",
        content: `Curriculum: ${input.curriculumTitle} (${input.domainKind})\nReading: ${input.reading.title}\n\n=== Q&A ===\n${qa}\n\n=== READING ===\n${excerptReading(input.reading.contentMd)}`,
      },
    ],
    temperature: 0.1,
    maxTokens: 4096,
    signal: input.signal,
    label: "grade_reading_quiz",
  });

  const grades = res.data.questionGrades;
  const mean =
    grades.length > 0
      ? Number((grades.reduce((s, g) => s + g.score, 0) / grades.length).toFixed(4))
      : res.data.overallScore;
  return {
    report: { ...res.data, overallScore: mean },
    provider: res.provider,
    model: res.model,
    costUsd: res.costUsd,
  };
}
