import {
  assertNever,
  type ByokVendor,
  ColabCellSpecSchema,
  CriterionGradeResultSchema,
  type DomainKind,
  defaultPracticeFormatForDomain,
  MisconceptionSeveritySchema,
  type PracticeFormat,
  PracticeFormatSchema,
  type PracticeItemKind,
  PracticeItemKindSchema,
  type PracticeRubricCriterion,
  PracticeRubricCriterionSchema,
} from "@curricula/core";
import { z } from "zod";
import type { AiRouter } from "../router.js";

export const PracticeItemDraftSchema = z.object({
  itemKind: PracticeItemKindSchema,
  format: PracticeFormatSchema,
  title: z.string().trim().min(1).max(200),
  promptMd: z.string().trim().min(1).max(12_000),
  skillIds: z.array(z.string().trim().min(1)).min(1),
  rubric: z.array(PracticeRubricCriterionSchema).min(2).max(8),
  starterCode: z.string().nullable().default(null),
  colabCells: z.array(ColabCellSpecSchema).nullable().default(null),
  estimatedMinutes: z.number().int().min(5).max(360).default(30),
});
export type PracticeItemDraft = z.infer<typeof PracticeItemDraftSchema>;

export const PracticeGradeDraftSchema = z.object({
  score: z.number().min(0).max(1),
  passed: z.boolean(),
  criterionResults: z.array(CriterionGradeResultSchema).min(1),
  feedbackMd: z.string().trim().min(1).max(8000),
  misconceptions: z
    .array(
      z.object({
        summary: z.string().trim().min(1).max(500),
        severity: MisconceptionSeveritySchema,
        skillId: z.string().nullable().default(null),
      }),
    )
    .max(6)
    .default([]),
});
export type PracticeGradeDraft = z.infer<typeof PracticeGradeDraftSchema>;

export interface GeneratePracticeItemInput {
  curriculumTitle: string;
  goalPrompt: string;
  domainKind: DomainKind;
  itemKind: PracticeItemKind;
  skills: Array<{ id: string; title: string; summary: string; masteryCriteria: string[] }>;
  existingTitles?: string[] | undefined;
  signal?: AbortSignal | undefined;
}
export interface GeneratePracticeItemResult {
  item: PracticeItemDraft;
  provider: ByokVendor;
  model: string;
  costUsd: number;
}
export interface GradePracticeSubmissionInput {
  curriculumTitle: string;
  domainKind: DomainKind;
  item: {
    itemKind: PracticeItemKind;
    format: PracticeFormat;
    title: string;
    promptMd: string;
    skillIds: string[];
    rubric: PracticeRubricCriterion[];
  };
  submissionText: string;
  signal?: AbortSignal | undefined;
}
export interface GradePracticeSubmissionResult {
  grade: PracticeGradeDraft;
  provider: ByokVendor;
  model: string;
  costUsd: number;
}

const NON_COMP_RULE =
  "DO NOT require Python, Jupyter, or coding. Set starterCode=null and colabCells=null.";

function deliverableRules(domain: DomainKind, format: PracticeFormat): string {
  switch (domain) {
    case "computational":
      return `Format="${format}". Provide runnable starterCode + 3-4 clean colabCells (overview markdown, starter code, transparent self-check — ZERO hidden tests).`;
    case "mathematical":
      return `Format="${format}" (derivations, proofs, counterexamples). ${NON_COMP_RULE}`;
    case "conceptual_humanities":
      return `Format="${format}" (case brief, issue spotting, essay, critique). ${NON_COMP_RULE}`;
    case "applied_creative":
      return `Format="${format}" (voicings, voice leading, reharmonization, critique, design brief). ${NON_COMP_RULE}`;
    default:
      return assertNever(domain);
  }
}

/** Builds domain-adapted practice generation prompt (exported for direct R10 verification). */
export function buildPracticeGenerationPrompt(input: GeneratePracticeItemInput): {
  system: string;
  userContent: string;
  expectedFormat: PracticeFormat;
} {
  const expectedFormat = defaultPracticeFormatForDomain(input.domainKind, input.itemKind);
  const scope =
    input.itemKind === "exercise"
      ? "15-30 min focused exercise"
      : input.itemKind === "project"
        ? "45-90 min integrative applied project"
        : "30-60 min comprehensive exam";
  const system = [
    `Domain-agnostic assessment designer (${input.itemKind}: ${scope}).`,
    deliverableRules(input.domainKind, expectedFormat),
    "Include 3-5 transparent rubric criteria summing to weight 1.0 (ids c1, c2, ...). No hidden rubrics. Match provided skillIds.",
  ].join("\n");
  const skillsText = input.skills
    .map((s) => `- ${s.id} | ${s.title}: ${s.summary} [${s.masteryCriteria.join("; ")}]`)
    .join("\n");
  const existing = input.existingTitles?.length
    ? `\n\nExisting Titles:\n${input.existingTitles.map((t) => `- ${t}`).join("\n")}`
    : "";
  return {
    system,
    userContent: `Curriculum: ${input.curriculumTitle} (${input.domainKind})\nGoal: ${input.goalPrompt}\nKind: ${input.itemKind}\n\nSkills:\n${skillsText}${existing}`,
    expectedFormat,
  };
}

/** Generates domain-tailored practice items; strictly blocks Python/Colab on non-computational domains (R10). */
export async function generatePracticeItem(
  router: AiRouter,
  input: GeneratePracticeItemInput,
): Promise<GeneratePracticeItemResult> {
  if (input.skills.length === 0)
    throw new Error("generatePracticeItem requires at least one skill.");
  const { system, userContent, expectedFormat } = buildPracticeGenerationPrompt(input);
  const res = await router.generateStructured({
    role: "generator",
    schema: PracticeItemDraftSchema,
    schemaName: "practice_item",
    system,
    messages: [{ role: "user", content: userContent }],
    temperature: 0.35,
    maxTokens: 4096,
    signal: input.signal,
    label: `generate_practice_${input.itemKind}`,
  });

  const validIds = new Set(input.skills.map((s) => s.id));
  const filtered = res.data.skillIds.filter((id) => validIds.has(id));
  const isComp = input.domainKind === "computational";
  const sum = res.data.rubric.reduce((a, c) => a + c.weight, 0);
  const rubric = res.data.rubric.map((c) => ({
    ...c,
    weight: Number((sum > 0 ? c.weight / sum : 1 / res.data.rubric.length).toFixed(4)),
  }));

  return {
    item: {
      ...res.data,
      itemKind: input.itemKind,
      format: isComp
        ? "computational"
        : res.data.format === "computational"
          ? expectedFormat
          : res.data.format,
      skillIds: filtered.length > 0 ? filtered : input.skills.map((s) => s.id),
      rubric,
      starterCode: isComp ? res.data.starterCode : null,
      colabCells: isComp ? res.data.colabCells : null,
    },
    provider: res.provider,
    model: res.model,
    costUsd: res.costUsd,
  };
}

/** Grades a learner practice submission transparently against the rubric (zero anti-cheating theater). */
export async function gradePracticeSubmission(
  router: AiRouter,
  input: GradePracticeSubmissionInput,
): Promise<GradePracticeSubmissionResult> {
  const system =
    "Honest, transparent rubric grader. Score EVERY criterionId strictly on evidence (0.0 missing/wrong; 0.85-1.0 thorough), write constructive feedbackMd, and log misconceptions only for concrete errors.";
  const rubricText = input.item.rubric
    .map((c) => `- [${c.id}] ${c.title} (w=${c.weight}): ${c.description}`)
    .join("\n");
  const content = `Curriculum: ${input.curriculumTitle} (${input.domainKind})\nItem (${input.item.itemKind}/${input.item.format}): ${input.item.title} | Skills: ${input.item.skillIds.join(", ")}\n\n=== PROMPT ===\n${input.item.promptMd}\n\n=== RUBRIC ===\n${rubricText}\n\n=== SUBMISSION ===\n${input.submissionText.trim()}`;

  const res = await router.generateStructured({
    role: "generator",
    schema: PracticeGradeDraftSchema,
    schemaName: "practice_grade",
    system,
    messages: [{ role: "user", content }],
    temperature: 0.1,
    maxTokens: 4096,
    signal: input.signal,
    label: `grade_practice_${input.item.itemKind}`,
  });

  const weights = new Map(input.item.rubric.map((c) => [c.id, c.weight]));
  const totalW = input.item.rubric.reduce((s, c) => s + c.weight, 0);
  let weighted = 0;
  let matchedW = 0;
  for (const cr of res.data.criterionResults) {
    const w = weights.get(cr.criterionId);
    if (w !== undefined) {
      weighted += cr.score * w;
      matchedW += w;
    }
  }
  const score =
    matchedW > 0 && totalW > 0
      ? Number((weighted / totalW).toFixed(4))
      : Number(res.data.score.toFixed(4));
  const validSkills = new Set(input.item.skillIds);

  return {
    grade: {
      ...res.data,
      score,
      passed: score >= 0.7,
      misconceptions: res.data.misconceptions.map((m) => ({
        ...m,
        skillId:
          m.skillId && validSkills.has(m.skillId) ? m.skillId : (input.item.skillIds[0] ?? null),
      })),
    },
    provider: res.provider,
    model: res.model,
    costUsd: res.costUsd,
  };
}
