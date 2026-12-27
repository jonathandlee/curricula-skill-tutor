import {
  assertNever,
  type ByokVendor,
  type DomainKind,
  FlashcardTypeSchema,
  validateClozeSyntax,
  validateKatexSyntax,
} from "@curricula/core";
import { z } from "zod";
import type { AiRouter } from "../router.js";

export const FlashcardDraftSchema = z.object({
  skillId: z.string().trim().min(1),
  cardType: FlashcardTypeSchema,
  frontMd: z.string().trim().min(1).max(2000),
  backMd: z.string().trim().min(1).max(2000),
  explanationMd: z.string().max(2000).nullable().default(null),
});
export type FlashcardDraft = z.infer<typeof FlashcardDraftSchema>;

const GeneratedFlashcardsSchema = z.object({
  cards: z.array(FlashcardDraftSchema).min(1).max(60),
});

export interface GenerateFlashcardsInput {
  curriculumTitle: string;
  goalPrompt: string;
  domainKind: DomainKind;
  skills: Array<{
    id: string;
    title: string;
    summary: string;
    masteryCriteria: string[];
    keyTerms: string[];
  }>;
  existingCardFronts?: string[] | undefined;
  activeMisconceptions?: Array<{ skillId: string | null; summary: string }> | undefined;
  countPerSkill?: number | undefined;
  signal?: AbortSignal | undefined;
}
export interface GenerateFlashcardsResult {
  cards: FlashcardDraft[];
  rejectedCount: number;
  provider: ByokVendor;
  model: string;
  costUsd: number;
}

/** Validates a flashcard draft using currency-safe `validateKatexSyntax` & `validateClozeSyntax` (R08). */
export function validateFlashcardDraft(card: FlashcardDraft): string[] {
  const issues: string[] = [];
  for (const [field, text] of [
    ["frontMd", card.frontMd],
    ["backMd", card.backMd],
    ["explanationMd", card.explanationMd ?? ""],
  ] as const) {
    if (!text) continue;
    for (const err of validateKatexSyntax(text)) issues.push(`${field}: ${err.message}`);
  }
  if (card.cardType === "cloze") {
    for (const err of validateClozeSyntax(card.frontMd, { requireAtLeastOne: true })) {
      issues.push(`frontMd: ${err}`);
    }
  }
  return issues;
}

function domainCardStyle(domain: DomainKind): string {
  switch (domain) {
    case "computational":
      return "mechanisms, invariants, shapes, complexity tradeoffs";
    case "mathematical":
      return "definitions, theorem hypotheses, counterexamples, derivations";
    case "conceptual_humanities":
      return "holdings, doctrinal tests, causal links, distinctions";
    case "applied_creative":
      return "intervals, chord functions, voice leading, craft principles";
    default:
      return assertNever(domain);
  }
}

/** Generates domain-tailored basic & cloze flashcards validated with currency-safe KaTeX & cloze checks (R08). */
export async function generateFlashcards(
  router: AiRouter,
  input: GenerateFlashcardsInput,
): Promise<GenerateFlashcardsResult> {
  if (input.skills.length === 0) throw new Error("generateFlashcards requires at least one skill.");
  const count = Math.min(10, Math.max(1, Math.round(input.countPerSkill ?? 3)));
  const system = `Spaced-repetition flashcard designer focusing on ${domainCardStyle(input.domainKind)}. Generate ${count} atomic card(s) per skill mixing 'basic' and 'cloze' ({{c1::answer}} in frontMd). Use valid KaTeX; literal currency like $5 or $4096 is fine as plain text. Match provided skillId exactly; avoid duplicating existing fronts.`;

  const skillsText = input.skills
    .map((s) => `- ${s.id} | ${s.title}: ${s.summary} | Terms: ${s.keyTerms.join(", ")}`)
    .join("\n");
  const extras = [
    input.activeMisconceptions?.length
      ? `Misconceptions:\n${input.activeMisconceptions.map((m) => `- (${m.skillId ?? "general"}) ${m.summary}`).join("\n")}`
      : "",
    input.existingCardFronts?.length
      ? `Existing Fronts:\n${input.existingCardFronts
          .slice(0, 30)
          .map((f) => `- ${f}`)
          .join("\n")}`
      : "",
  ]
    .filter(Boolean)
    .join("\n\n");

  const res = await router.generateStructured({
    role: "generator",
    schema: GeneratedFlashcardsSchema,
    schemaName: "generated_flashcards",
    system,
    messages: [
      {
        role: "user",
        content: `Curriculum: ${input.curriculumTitle} (${input.domainKind})\nGoal: ${input.goalPrompt}\n\nSkills:\n${skillsText}${extras ? `\n\n${extras}` : ""}`,
      },
    ],
    temperature: 0.4,
    maxTokens: 4096,
    signal: input.signal,
    label: "generate_flashcards",
  });

  const validIds = new Set(input.skills.map((s) => s.id));
  const fallbackId = input.skills[0]?.id ?? "";
  const cards: FlashcardDraft[] = [];
  let rejectedCount = 0;
  for (const raw of res.data.cards) {
    const candidate = { ...raw, skillId: validIds.has(raw.skillId) ? raw.skillId : fallbackId };
    if (validateFlashcardDraft(candidate).length > 0) rejectedCount += 1;
    else cards.push(candidate);
  }
  return { cards, rejectedCount, provider: res.provider, model: res.model, costUsd: res.costUsd };
}

export interface DraftFlashcardFromSelectionInput {
  curriculumTitle: string;
  goalPrompt: string;
  domainKind: DomainKind;
  skills: Array<{
    id: string;
    title: string;
    summary: string;
    keyTerms: string[];
  }>;
  selectedText: string;
  contextMd?: string | undefined;
  preferredSkillId?: string | undefined;
  preferredCardType?: "basic" | "cloze" | undefined;
  existingCardFronts?: string[] | undefined;
  signal?: AbortSignal | undefined;
}

export interface DraftFlashcardFromSelectionResult {
  draft: FlashcardDraft;
  provider: ByokVendor;
  model: string;
  costUsd: number;
}

/** Auto-populates one crisp, editable flashcard draft for a learner-highlighted term or excerpt. */
export async function draftFlashcardFromSelection(
  router: AiRouter,
  input: DraftFlashcardFromSelectionInput,
): Promise<DraftFlashcardFromSelectionResult> {
  if (input.skills.length === 0) {
    throw new Error("draftFlashcardFromSelection requires at least one skill.");
  }
  const styleRule =
    input.preferredCardType === "cloze"
      ? "Make cardType 'cloze' with a single crisp sentence containing {{c1::answer}} in frontMd and the concise target answer in backMd."
      : input.preferredCardType === "basic"
        ? "Make cardType 'basic' with a clear, self-contained question about the highlighted term in frontMd and a crisp, direct answer in backMd."
        : "Choose 'basic' (preferred for definitions, contrasts, or mechanisms) or 'cloze' (with {{c1::answer}} in frontMd for compact recall).";

  const system = [
    `Spaced-repetition flashcard designer focusing on ${domainCardStyle(input.domainKind)}.`,
    "Turn the learner's highlighted term or excerpt into ONE sharp, atomic, self-contained flashcard grounded in the curriculum and surrounding context.",
    styleRule,
    "Include a brief 1–2 sentence explanationMd adding intuition, contrast, or an example.",
    "Use valid KaTeX when math is genuinely helpful; literal currency like $5 or $4096 is fine as plain text.",
    "Pick the single best matching skillId from the provided list (prefer preferredSkillId when it fits).",
  ].join(" ");

  const skillsText = input.skills.map((s) => `- ${s.id} | ${s.title}: ${s.summary}`).join("\n");
  const sections = [
    `Curriculum: ${input.curriculumTitle} (${input.domainKind})`,
    `Goal: ${input.goalPrompt}`,
    input.preferredSkillId ? `Preferred skillId: ${input.preferredSkillId}` : "",
    `Highlighted term / excerpt:\n"""\n${input.selectedText.trim()}\n"""`,
    input.contextMd?.trim()
      ? `Surrounding context:\n"""\n${input.contextMd.trim().slice(0, 3500)}\n"""`
      : "",
    `Skills:\n${skillsText}`,
    input.existingCardFronts?.length
      ? `Existing fronts (avoid duplicating):\n${input.existingCardFronts
          .slice(0, 20)
          .map((f) => `- ${f}`)
          .join("\n")}`
      : "",
  ]
    .filter(Boolean)
    .join("\n\n");

  const res = await router.generateStructured({
    role: "generator",
    schema: FlashcardDraftSchema,
    schemaName: "selection_flashcard_draft",
    system,
    messages: [{ role: "user", content: sections }],
    temperature: 0.35,
    maxTokens: 2048,
    signal: input.signal,
    label: "draft_flashcard_from_selection",
  });

  const validIds = new Set(input.skills.map((s) => s.id));
  const fallbackSkillId =
    (input.preferredSkillId && validIds.has(input.preferredSkillId)
      ? input.preferredSkillId
      : input.skills[0]?.id) ?? "";

  const normalizedSkillId = validIds.has(res.data.skillId) ? res.data.skillId : fallbackSkillId;
  let draft: FlashcardDraft = {
    ...res.data,
    skillId: normalizedSkillId,
    explanationMd: res.data.explanationMd?.trim() || null,
  };

  // If the model returned cloze without a valid {{c1::...}} tag, keep the text usable as a basic card.
  if (
    draft.cardType === "cloze" &&
    validateClozeSyntax(draft.frontMd, { requireAtLeastOne: true }).length > 0
  ) {
    draft = { ...draft, cardType: "basic" };
  }

  return { draft, provider: res.provider, model: res.model, costUsd: res.costUsd };
}
