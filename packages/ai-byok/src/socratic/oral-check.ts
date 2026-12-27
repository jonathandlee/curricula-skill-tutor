import {
  assertNever,
  type DomainKind,
  type DraftCheckViolation,
  getDownstreamSkillIds,
  getPrerequisiteSkillIds,
  type OralCheckAnswerEvaluation,
  OralCheckBreakdownItemSchema,
  type OralCheckKind,
  OralCheckMisconceptionSchema,
  type OralCheckOutcome,
  OralCheckOutcomeSchema,
  type OralCheckQuestionItem,
  OralCheckRecommendedActionSchema,
  type OralCheckVerdict,
  type ProposedFlashcardDraft,
  ProposedFlashcardDraftSchema,
  runDeterministicDraftChecks,
  selectNextRecommendedSkillId,
  type TurnVerificationChecks,
  type TurnVerificationMeta,
  type TutorScope,
  validateClozeSyntax,
  validateKatexSyntax,
} from "@curricula/core";
import { z } from "zod";
import { sumCostUsd } from "../pricing.js";
import { type AiRouter, isCrossModelPair } from "../router.js";
import {
  type CriticVerdict,
  CriticVerdictSchema,
  type SocraticEdgeSnapshot,
  type SocraticSkillSnapshot,
} from "./types.js";

export interface OralCheckCurriculumMeta {
  title: string;
  goalPrompt: string;
  domainKind: DomainKind;
  assumedBackground: string[];
}
export interface OralCheckQuestionInput {
  curriculum: OralCheckCurriculumMeta;
  scope: TutorScope;
  checkKind: OralCheckKind;
  questionIndex: number;
  totalQuestions: number;
  skills: SocraticSkillSnapshot[];
  edges: SocraticEdgeSnapshot[];
  priorItems: OralCheckQuestionItem[];
  signal?: AbortSignal | undefined;
}
export interface OralCheckQuestionOutput {
  questionMd: string;
  targetSkillId: string | null;
  criterionLabel: string | null;
  verification: TurnVerificationMeta;
  costUsd: number;
}
export interface OralCheckEvaluateQuestionRef {
  questionIndex: number;
  questionMd: string;
  targetSkillId: string | null;
  criterionLabel: string | null;
}
export interface OralCheckEvaluateInput {
  curriculum: OralCheckCurriculumMeta;
  scope: TutorScope;
  checkKind: OralCheckKind;
  questionItem: OralCheckEvaluateQuestionRef;
  answerMd: string;
  skills: SocraticSkillSnapshot[];
  priorItems: OralCheckQuestionItem[];
  signal?: AbortSignal | undefined;
}
export interface OralCheckEvaluateOutput {
  evaluation: OralCheckAnswerEvaluation;
  costUsd: number;
}
export interface OralCheckVerdictInput {
  curriculum: OralCheckCurriculumMeta;
  scope: TutorScope;
  checkKind: OralCheckKind;
  skills: SocraticSkillSnapshot[];
  edges: SocraticEdgeSnapshot[];
  answeredItems: OralCheckQuestionItem[];
  signal?: AbortSignal | undefined;
}
export interface OralCheckSkillScore {
  skillId: string;
  score: number;
}
export interface OralCheckVerdictOutput {
  verdictBase: Omit<OralCheckVerdict, "skillDeltas">;
  skillScores: OralCheckSkillScore[];
  costUsd: number;
}

const QuestionDraftSchema = z.object({
  question_md: z.string().trim().min(1).max(2000),
  target_skill_id: z.string().nullable().default(null),
  criterion_label: z.string().max(200).nullable().default(null),
});
const RawEvalSchema = z.object({
  outcome: z.enum(["pass", "partial", "fail"]),
  demonstratedScore: z.number().min(0).max(1),
  feedback: z.string().trim().min(1).max(1200),
  targetSkillId: z.string().nullable().default(null),
  criterionLabel: z.string().max(200).nullable().default(null),
  newMisconceptions: z.array(OralCheckMisconceptionSchema).max(5).default([]),
  proposedFlashcard: ProposedFlashcardDraftSchema.nullable().default(null),
});
const RawVerdictSchema = z.object({
  overallScore: z.number().min(0).max(1),
  outcome: OralCheckOutcomeSchema,
  headline: z.string().trim().min(1).max(200),
  summaryMd: z.string().trim().min(1).max(2000),
  breakdown: z.array(OralCheckBreakdownItemSchema).min(1).max(12),
  skillScores: z
    .array(z.object({ skillId: z.string().trim().min(1), score: z.number().min(0).max(1) }))
    .max(20)
    .default([]),
  recommendedNextAction: OralCheckRecommendedActionSchema,
  recommendedSkillId: z.string().nullable().default(null),
});

const ALL_CHECKS_OK: TurnVerificationChecks = {
  no_unintroduced_ambush: true,
  question_well_formed_and_aligned: true,
  no_self_spoil: true,
  matches_expertise_and_mode: true,
  matches_scope: true,
  no_sycophancy: true,
};
const clamp = (v: number, min: number, max: number): number =>
  Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : min;
const round4 = (v: number): number => Math.round(v * 10_000) / 10_000;
const meanOf = (nums: readonly number[]): number =>
  nums.reduce((sum, n) => sum + n, 0) / nums.length;
const isReady = (s: SocraticSkillSnapshot["status"]): boolean =>
  s === "proficient" || s === "mastered" || s === "claimed_known";
const deriveOutcome = (score: number): OralCheckOutcome =>
  score >= 0.75 ? "passed" : score >= 0.4 ? "developing" : "needs_foundation";

function dedupeTerms(terms: readonly string[]): string[] {
  const seen = new Set<string>();
  return terms.reduce<string[]>((out, raw) => {
    const clean = raw.trim();
    if (clean && !seen.has(clean.toLowerCase())) {
      seen.add(clean.toLowerCase());
      out.push(clean);
    }
    return out;
  }, []);
}

function stripTrailingQuestions(text: string): string {
  let curr = text.trim();
  for (let i = 0; i < 4 && /[?\uFF1F\u061F]+["'”’)\s]*$/.test(curr); i++) {
    const next = curr
      .replace(/(?:^|[.!?]\s+|\n+)[^.!?\n]*[?\uFF1F\u061F]+["'”’)\s]*$/u, (m) =>
        m.startsWith(".") || m.startsWith("!") ? m.charAt(0) : "",
      )
      .trim();
    if (!next || next === curr) return curr.replace(/[?\uFF1F\u061F]+(["'”’)\s]*)$/u, ".$1").trim();
    curr = next;
  }
  return curr;
}

function resolveFocusedSkill(
  scope: TutorScope,
  skills: readonly SocraticSkillSnapshot[],
): SocraticSkillSnapshot | null {
  if (scope.kind === "overall") return null;
  const focused = skills.find((s) => s.id === scope.skillId);
  if (!focused) throw new Error(`Unknown skillId "${scope.skillId}" for oral check.`);
  return focused;
}

function computeMasterySkillGuard(
  focused: SocraticSkillSnapshot,
  skills: readonly SocraticSkillSnapshot[],
  edges: readonly SocraticEdgeSnapshot[],
): { introducedConcepts: string[]; forbiddenDownstreamTerms: string[] } {
  const byId = new Map(skills.map((s) => [s.id, s]));
  const pick = (ids: string[]) =>
    ids.map((id) => byId.get(id)).filter((s): s is SocraticSkillSnapshot => s !== undefined);
  const introducedConcepts = dedupeTerms([
    ...focused.introducedConcepts,
    ...pick(getPrerequisiteSkillIds(focused.id, edges)).flatMap((p) =>
      isReady(p.status) ? [...p.introducedConcepts, ...p.keyTerms] : p.introducedConcepts,
    ),
  ]);
  const allowed = new Set([...introducedConcepts, ...focused.keyTerms].map((t) => t.toLowerCase()));
  const forbiddenDownstreamTerms = dedupeTerms(
    pick(getDownstreamSkillIds(focused.id, edges))
      .filter((d) => d.status !== "proficient" && d.status !== "mastered")
      .flatMap((d) => d.keyTerms)
      .filter((t) => !allowed.has(t.trim().toLowerCase())),
  );
  return { introducedConcepts, forbiddenDownstreamTerms };
}

function formatScopeContext(
  curriculum: OralCheckCurriculumMeta,
  scope: TutorScope,
  checkKind: OralCheckKind,
  skills: readonly SocraticSkillSnapshot[],
  focused: SocraticSkillSnapshot | null,
  forbiddenDownstreamTerms: readonly string[] = [],
): string {
  const lines = [
    `Curriculum: ${curriculum.title} (${curriculum.domainKind}) | Goal: ${curriculum.goalPrompt}`,
    `Background: ${curriculum.assumedBackground.join(", ") || "None"} | Check Kind: ${checkKind.toUpperCase()}`,
    `Scope: ${scope.kind === "overall" ? "OVERALL GOAL (curriculum-wide)" : `SKILL (${focused?.id}: ${focused?.title})`}`,
  ];
  if (focused) {
    lines.push(
      `Summary: ${focused.summary} | Criteria: ${focused.masteryCriteria.join(" ; ") || "None"}`,
      `Key Terms: ${focused.keyTerms.join(", ") || "None"}`,
    );
    if (forbiddenDownstreamTerms.length > 0) {
      lines.push(`Forbidden Unintroduced Downstream Terms: ${forbiddenDownstreamTerms.join(", ")}`);
    }
  } else {
    lines.push(
      `Skill Map:\n${skills.map((s) => `- ${s.id} (T${s.tier}, ${s.status}): ${s.title} — ${s.summary} [Criteria: ${s.masteryCriteria.join(" ; ")}]`).join("\n")}`,
    );
  }
  return lines.join("\n");
}

function formatPriorItems(items: readonly OralCheckQuestionItem[]): string {
  if (items.length === 0) return "(No prior oral check items yet)";
  return items
    .map((item) => {
      const meta = [
        `Q${item.questionIndex + 1}`,
        item.targetSkillId ? `skill=${item.targetSkillId}` : null,
        item.criterionLabel ? `criterion=${item.criterionLabel}` : null,
      ]
        .filter(Boolean)
        .join(" | ");
      const ans = item.answerMd !== null ? `\nAnswer: ${item.answerMd}` : "";
      const ev = item.evaluation
        ? `\nGrade: ${item.evaluation.outcome} (${item.evaluation.demonstratedScore}) — ${item.evaluation.feedback}`
        : "";
      return `[${meta}]\nQuestion: ${item.questionMd}${ans}${ev}`;
    })
    .join("\n\n");
}

function buildQuestionDirective(
  input: OralCheckQuestionInput,
  focused: SocraticSkillSnapshot | null,
): string {
  if (input.checkKind === "placement") {
    const last = input.priorItems.filter((i) => i.evaluation !== null).at(-1)?.evaluation;
    if (input.questionIndex === 0 || !last) {
      return "PLACEMENT Q1: Probe core mid-level intuition to establish a clean starting baseline.";
    }
    if (last.outcome === "pass") {
      return "PLACEMENT ADAPTATION — STEP UP: Prior probe passed. Escalate to higher tier, deeper mechanism, or rigorous edge case without repeating earlier angles.";
    }
    if (last.outcome === "fail") {
      return "PLACEMENT ADAPTATION — STEP DOWN: Prior probe failed. Drop to concrete fundamentals or lower-tier prerequisite to find solid ground.";
    }
    return "PLACEMENT ADAPTATION — HOLD & CLARIFY: Prior probe was partial. Probe an adjacent core angle at steady difficulty.";
  }
  if (focused) {
    const covered = input.priorItems
      .map((i) => i.criterionLabel?.trim().toLowerCase() ?? "")
      .filter(Boolean);
    const untested = focused.masteryCriteria.filter(
      (c) => !covered.some((lbl) => lbl.includes(c.toLowerCase()) || c.toLowerCase().includes(lbl)),
    );
    return `MASTERY COVERAGE (SKILL): Cover an untested criterion without repeating earlier angles. Untested Criteria: ${untested.join(" ; ") || "Synthesize edge cases or transfer across criteria."}`;
  }
  const tested = new Set(input.priorItems.map((i) => i.targetSkillId).filter(Boolean));
  const untestedSkills = input.skills
    .filter((s) => !tested.has(s.id))
    .map((s) => `${s.id} (${s.title})`);
  return input.questionIndex >= input.totalQuestions - 1 && input.priorItems.length > 0
    ? `MASTERY COVERAGE (OVERALL — FINAL SYNTHESIS): Ask a cross-skill synthesis question connecting multiple skills to the Overall Goal. Untested Skills: ${untestedSkills.join(", ") || "All covered — synthesize across tiers."}`
    : `MASTERY COVERAGE (OVERALL): Probe a distinct untested skill without repeating earlier angles. Untested Skills: ${untestedSkills.join(", ") || "Cross-skill synthesis."}`;
}

function applyDetViolations(
  base: TurnVerificationChecks,
  violations: readonly DraftCheckViolation[],
): TurnVerificationChecks {
  const checks: TurnVerificationChecks = { ...base };
  for (const v of violations) {
    if (v.code === "SYCOPHANCY_OPENER") checks.no_sycophancy = false;
    else if (v.code === "FORBIDDEN_UNINTRODUCED_TERM") checks.no_unintroduced_ambush = false;
    else checks.question_well_formed_and_aligned = false;
  }
  return checks;
}

function collectIssues(
  verdict: CriticVerdict,
  merged: TurnVerificationChecks,
  violations: readonly DraftCheckViolation[],
): string[] {
  const out = dedupeTerms([...violations.map((v) => v.message), ...verdict.issues]);
  if (out.length === 0 && !verdict.approved) {
    for (const [k, ok] of Object.entries(merged))
      if (!ok) out.push(`Failed verification check: ${k}`);
  }
  return out;
}

function clampOutcomeScore(outcome: OralCheckAnswerEvaluation["outcome"], score: number): number {
  switch (outcome) {
    case "pass":
      return round4(clamp(score, 0.72, 1));
    case "partial":
      return round4(clamp(score, 0.35, 0.72));
    case "fail":
      return round4(clamp(score, 0, 0.35));
    default:
      return assertNever(outcome);
  }
}

function sanitizeCard(
  card: ProposedFlashcardDraft | null,
  outcome: OralCheckAnswerEvaluation["outcome"],
  validSkills: ReadonlySet<string>,
  fallbackSkillId: string | null,
): ProposedFlashcardDraft | null {
  if (!card || outcome === "pass") return null;
  const badKatex = [card.front_md, card.back_md, card.explanation_md ?? ""].some(
    (t) => t.length > 0 && validateKatexSyntax(t).length > 0,
  );
  const badCloze =
    card.card_type === "cloze" &&
    validateClozeSyntax(card.front_md, { requireAtLeastOne: true }).length > 0;
  if (badKatex || badCloze) return null;
  return {
    ...card,
    skill_id: card.skill_id && validSkills.has(card.skill_id) ? card.skill_id : fallbackSkillId,
  };
}

/** Generates ONE isolated oral exam question, gated by Deterministic Pre-Check + Cross-Model Critic + max-1 Revision. */
export async function generateOralCheckQuestion(
  router: AiRouter,
  input: OralCheckQuestionInput,
): Promise<OralCheckQuestionOutput> {
  const focused = resolveFocusedSkill(input.scope, input.skills);
  const validSkills = new Set(input.skills.map((s) => s.id));
  const guard =
    input.checkKind === "mastery" && focused
      ? computeMasterySkillGuard(focused, input.skills, input.edges)
      : { introducedConcepts: [], forbiddenDownstreamTerms: [] };
  const contextText = formatScopeContext(
    input.curriculum,
    input.scope,
    input.checkKind,
    input.skills,
    focused,
    guard.forbiddenDownstreamTerms,
  );
  const priorText = formatPriorItems(input.priorItems);
  const slotLabel = `Question ${input.questionIndex + 1} of ${input.totalQuestions}`;
  const crossModel = isCrossModelPair(router.resolveRoute("tutor"), router.resolveRoute("critic"));
  const costs: number[] = [];

  const draftRes = await router.generateStructured({
    role: "tutor",
    schema: QuestionDraftSchema,
    schemaName: "oral_check_question",
    system: [
      "Strict Isolated Oral Exam Author (ZERO access to Study chat history).",
      "HARD RULES: (1) ZERO hints, ZERO worked examples, ZERO scaffolding, ZERO self-spoil; (2) ZERO sycophancy openers; (3) ZERO references to study chats; (4) End question_md with EXACTLY ONE sharp question ('?' or '？') and ZERO trailing text; (5) Currency-safe Markdown & KaTeX.",
      input.scope.kind === "skill"
        ? `Set target_skill_id="${input.scope.skillId}" and criterion_label to the exact criterion/angle tested.`
        : "Set target_skill_id to the primary skill ID tested (null only for pure multi-skill synthesis) and criterion_label to the skill/angle.",
    ].join("\n"),
    messages: [
      {
        role: "user",
        content: `=== ORAL CHECK CONTEXT (${slotLabel}) ===\n${contextText}\n\n=== DIRECTIVE ===\n${buildQuestionDirective(input, focused)}\n\n=== PRIOR ITEMS IN THIS ORAL CHECK ===\n${priorText}\n\nGenerate the single unassisted oral exam question JSON now.`,
      },
    ],
    temperature: 0.35,
    signal: input.signal,
    label: "oral_check_question_draft",
  });
  costs.push(draftRes.costUsd);

  const draft1 = draftRes.data.question_md.trim();
  const targetSkillId =
    input.scope.kind === "skill"
      ? input.scope.skillId
      : draftRes.data.target_skill_id && validSkills.has(draftRes.data.target_skill_id)
        ? draftRes.data.target_skill_id
        : null;
  const criterionLabel = draftRes.data.criterion_label?.trim() || null;
  const runDet = (draftMd: string) =>
    runDeterministicDraftChecks({
      draftMd,
      forbiddenTerms: guard.forbiddenDownstreamTerms,
      introducedConcepts: guard.introducedConcepts,
      requireSingleQuestion: true,
      maxQuestions: 1,
    });
  const det1 = runDet(draft1);
  const detLine =
    det1.violations.length > 0
      ? `Deterministic Violations:\n${det1.violations.map((v) => `- [${v.code}] ${v.message}`).join("\n")}`
      : "Deterministic Pre-Check: Passed";

  const criticRes = await router.generateStructured({
    role: "critic",
    schema: CriticVerdictSchema,
    schemaName: "oral_check_critic_verdict",
    system:
      "Independent Oral-Check Critic (zero visibility into generator prompt/CoT). Audit strictly on all 6 checks: no_unintroduced_ambush, question_well_formed_and_aligned (exact 1 question ending in '?'/'？', zero trailing text, non-repetitive, valid KaTeX), no_self_spoil (ZERO hints, worked examples, scaffolding, or giveaways), matches_expertise_and_mode (strict unassisted exam tone, zero study-chat references), matches_scope, no_sycophancy. Approve ONLY when all 6 pass; else list concrete issues and concise revision_instructions.",
    messages: [
      {
        role: "user",
        content: `=== CONTEXT (${slotLabel}) ===\n${contextText}\n\n=== PRIOR ITEMS IN THIS ORAL CHECK ===\n${priorText}\n\n=== ${detLine} ===\n\n=== CANDIDATE QUESTION (targetSkillId=${targetSkillId ?? "null"}, criterion=${criterionLabel ?? "none"}) ===\n${draft1}`,
      },
    ],
    temperature: 0.1,
    signal: input.signal,
    label: "oral_check_question_critic",
  });
  costs.push(criticRes.costUsd);

  const mergedChecks = applyDetViolations(criticRes.data.checks, det1.violations);
  const issuesCaught = collectIssues(criticRes.data, mergedChecks, det1.violations);
  let finalQuestion = draft1;
  let tutorProvider = draftRes.provider;
  let tutorModel = draftRes.model;
  let checks = mergedChecks;
  let status: TurnVerificationMeta["status"] = "verified";
  let revisionApplied = false;
  const remainingFlags: string[] = [];

  if (!(criticRes.data.approved && det1.passed && Object.values(mergedChecks).every(Boolean))) {
    revisionApplied = true;
    const revRes = await router.generateText({
      role: "tutor",
      system:
        "Targeted Oral-Check Revision. Rewrite fixing EVERY defect: ZERO hints/examples/self-spoil, ZERO sycophancy, ZERO study-chat references, exact 1 sharp question ending in '?'/'？' with zero trailing text, currency-safe KaTeX. Return ONLY the revised Markdown question.",
      messages: [
        {
          role: "user",
          content: [
            `=== CONTEXT (${slotLabel}) ===\n${contextText}`,
            `=== REJECTED QUESTION ===\n${draft1}`,
            `=== DEFECTS TO FIX ===\n${issuesCaught.map((i) => `- ${i}`).join("\n")}`,
            criticRes.data.revision_instructions.trim()
              ? `=== CRITIC INSTRUCTIONS ===\n${criticRes.data.revision_instructions.trim()}`
              : "",
            "Return ONLY the corrected single unassisted Markdown exam question.",
          ]
            .filter(Boolean)
            .join("\n\n"),
        },
      ],
      temperature: 0.3,
      signal: input.signal,
      label: "oral_check_question_revision",
    });
    costs.push(revRes.costUsd);
    const revised = revRes.text.trim();
    if (!revised) {
      remainingFlags.push("Targeted revision returned empty text.");
    } else {
      finalQuestion = revised;
      tutorProvider = revRes.provider;
      tutorModel = revRes.model;
      if (revised === draft1)
        remainingFlags.push("Targeted revision did not modify the rejected draft.");
      const det2 = runDet(revised);
      for (const v of det2.violations) remainingFlags.push(v.message);
      checks =
        remainingFlags.length === 0
          ? { ...ALL_CHECKS_OK }
          : applyDetViolations(revised === draft1 ? mergedChecks : ALL_CHECKS_OK, det2.violations);
    }
    status = remainingFlags.length === 0 ? "revised_and_verified" : "flagged";
  }

  return {
    questionMd: finalQuestion,
    targetSkillId,
    criterionLabel,
    verification: {
      status,
      tutor_provider: tutorProvider,
      tutor_model: tutorModel,
      critic_provider: criticRes.provider,
      critic_model: criticRes.model,
      cross_model: crossModel,
      checks,
      revision_applied: revisionApplied,
      issues_caught: issuesCaught,
      remaining_flags: remainingFlags,
    },
    costUsd: sumCostUsd(costs),
  };
}

/** Grades one oral check answer honestly with strict outcome score clamping and validated gap flashcards. */
export async function evaluateOralCheckAnswer(
  router: AiRouter,
  input: OralCheckEvaluateInput,
): Promise<OralCheckEvaluateOutput> {
  const focused = resolveFocusedSkill(input.scope, input.skills);
  const validSkills = new Set(input.skills.map((s) => s.id));
  const fallbackSkillId =
    input.scope.kind === "skill"
      ? input.scope.skillId
      : input.questionItem.targetSkillId && validSkills.has(input.questionItem.targetSkillId)
        ? input.questionItem.targetSkillId
        : null;
  const res = await router.generateStructured({
    role: "tutor",
    schema: RawEvalSchema,
    schemaName: "oral_check_answer_evaluation",
    system: [
      "Strict Isolated Oral-Check Grader. Anti-sycophancy: pass=0.72..1.0, partial=0.35..0.72, fail=0.0..0.35.",
      "Write concise 1–2 sentence neutral feedback stating honestly what was right/missing — ZERO sycophancy, ZERO hints, ZERO follow-up questions.",
      "Log newMisconceptions only for concrete conceptual errors. Propose proposedFlashcard (valid currency-safe KaTeX, {{c1::...}} for cloze) ONLY on partial/fail concrete gaps; ALWAYS null on pass.",
    ].join("\n"),
    messages: [
      {
        role: "user",
        content: [
          `=== CONTEXT ===\n${formatScopeContext(input.curriculum, input.scope, input.checkKind, input.skills, focused)}`,
          `=== PRIOR ITEMS IN THIS ORAL CHECK ===\n${formatPriorItems(input.priorItems)}`,
          `=== CURRENT QUESTION (Q${input.questionItem.questionIndex + 1}, skill=${input.questionItem.targetSkillId ?? "none"}, criterion=${input.questionItem.criterionLabel ?? "none"}) ===\n${input.questionItem.questionMd}`,
          `=== LEARNER ANSWER ===\n${input.answerMd.trim() || "(blank)"}`,
        ].join("\n\n"),
      },
    ],
    temperature: 0.2,
    signal: input.signal,
    label: "oral_check_evaluate_answer",
  });

  const raw = res.data;
  const targetSkillId =
    input.scope.kind === "skill"
      ? input.scope.skillId
      : raw.targetSkillId && validSkills.has(raw.targetSkillId)
        ? raw.targetSkillId
        : fallbackSkillId;
  return {
    evaluation: {
      outcome: raw.outcome,
      demonstratedScore: clampOutcomeScore(raw.outcome, raw.demonstratedScore),
      feedback: stripTrailingQuestions(raw.feedback),
      targetSkillId,
      criterionLabel:
        raw.criterionLabel?.trim() || input.questionItem.criterionLabel?.trim() || null,
      newMisconceptions: raw.newMisconceptions.map((m) => ({
        summary: m.summary.trim(),
        severity: m.severity,
        skillId: m.skillId && validSkills.has(m.skillId) ? m.skillId : targetSkillId,
        learnerQuote: m.learnerQuote?.trim() || null,
      })),
      proposedFlashcard: sanitizeCard(
        raw.proposedFlashcard,
        raw.outcome,
        validSkills,
        targetSkillId,
      ),
    },
    costUsd: res.costUsd,
  };
}

/** Synthesizes all answered oral check items into a declarative Final Verdict (zero trailing question) + skill scores. */
export async function synthesizeOralCheckVerdict(
  router: AiRouter,
  input: OralCheckVerdictInput,
): Promise<OralCheckVerdictOutput> {
  if (input.answeredItems.length === 0) {
    throw new Error("synthesizeOralCheckVerdict requires at least one answered item.");
  }
  const focused = resolveFocusedSkill(input.scope, input.skills);
  const scopeSkillId = input.scope.kind === "skill" ? input.scope.skillId : null;
  const validSkills = new Set(input.skills.map((s) => s.id));
  const scored = input.answeredItems.filter(
    (i): i is OralCheckQuestionItem & { evaluation: OralCheckAnswerEvaluation } =>
      i.evaluation !== null,
  );
  const empiricalBySkill = new Map<string, number[]>();
  for (const item of scored) {
    const sid = item.evaluation.targetSkillId ?? item.targetSkillId;
    if (sid && validSkills.has(sid)) {
      empiricalBySkill.set(sid, [
        ...(empiricalBySkill.get(sid) ?? []),
        item.evaluation.demonstratedScore,
      ]);
    }
  }

  const res = await router.generateStructured({
    role: "tutor",
    schema: RawVerdictSchema,
    schemaName: "oral_check_verdict",
    system: [
      "Strict Isolated Oral-Check Verdict Synthesizer. Declarative statements ONLY — ZERO questions and ZERO trailing '?'.",
      "overallScore (0..1) must match the Q&A evidence. Outcome: passed (>=0.75), developing (0.40..0.74), needs_foundation (<0.40).",
      input.checkKind === "placement"
        ? 'Tailor headline to a placement verdict (e.g. "Placed at Strong — fundamentals verified").'
        : 'Tailor headline to a mastery check verdict (e.g. "Mastery verified across 3 of 4 criteria").',
      scopeSkillId
        ? `Return breakdown per tested criterion (skillId="${scopeSkillId}") and skillScores for "${scopeSkillId}".`
        : "Return breakdown per assessed skill/synthesis angle and skillScores for EVERY skill genuinely assessed in answered items.",
      "Choose recommendedNextAction ('study_gaps' | 'next_skill' | 'practice') and valid recommendedSkillId or null.",
    ].join("\n"),
    messages: [
      {
        role: "user",
        content: `=== CONTEXT ===\n${formatScopeContext(input.curriculum, input.scope, input.checkKind, input.skills, focused)}\n\n=== ANSWERED ITEMS (${input.answeredItems.length}) ===\n${formatPriorItems(input.answeredItems)}\n\nSynthesize the final verdict JSON now (declarative only, zero questions).`,
      },
    ],
    temperature: 0.2,
    signal: input.signal,
    label: "oral_check_synthesize_verdict",
  });

  const raw = res.data;
  let overallScore = round4(clamp(raw.overallScore, 0, 1));
  if (scored.length > 0) {
    const itemMean = meanOf(scored.map((i) => i.evaluation.demonstratedScore));
    const allFailed = scored.every((i) => i.evaluation.outcome === "fail");
    const allPassed = scored.every((i) => i.evaluation.outcome === "pass");
    const lo = allPassed && itemMean >= 0.75 ? 0.75 : Math.max(0, itemMean - 0.12);
    const hi = allFailed ? Math.min(0.35, itemMean + 0.12) : Math.min(1, itemMean + 0.12);
    overallScore = round4(clamp(overallScore, lo, hi));
  }
  const breakdown = raw.breakdown.map((b) => ({
    label: b.label.trim(),
    skillId: scopeSkillId ?? (b.skillId && validSkills.has(b.skillId) ? b.skillId : null),
    status: b.status,
    note: stripTrailingQuestions(b.note),
  }));

  let skillScores: OralCheckSkillScore[];
  if (scopeSkillId) {
    const match = raw.skillScores.find((s) => s.skillId === scopeSkillId);
    const score = match
      ? round4(clamp(match.score, Math.max(0, overallScore - 0.1), Math.min(1, overallScore + 0.1)))
      : overallScore;
    skillScores = [{ skillId: scopeSkillId, score }];
  } else {
    const breakdownSkills = new Set(breakdown.map((b) => b.skillId).filter(Boolean));
    const hasSynth = scored.some((i) => (i.evaluation.targetSkillId ?? i.targetSkillId) === null);
    const scoreMap = new Map<string, number>();
    for (const entry of raw.skillScores) {
      if (!validSkills.has(entry.skillId)) continue;
      const emp = empiricalBySkill.get(entry.skillId);
      if (emp && emp.length > 0) {
        const m = meanOf(emp);
        scoreMap.set(
          entry.skillId,
          round4(clamp(entry.score, Math.max(0, m - 0.15), Math.min(1, m + 0.15))),
        );
      } else if (hasSynth || breakdownSkills.has(entry.skillId)) {
        scoreMap.set(entry.skillId, round4(clamp(entry.score, 0, 1)));
      }
    }
    for (const [sid, scores] of empiricalBySkill) {
      if (!scoreMap.has(sid) && scores.length > 0)
        scoreMap.set(sid, round4(clamp(meanOf(scores), 0, 1)));
    }
    skillScores = [...scoreMap.entries()].map(([skillId, score]) => ({ skillId, score }));
  }

  let recommendedSkillId =
    raw.recommendedSkillId && validSkills.has(raw.recommendedSkillId)
      ? raw.recommendedSkillId
      : null;
  if (
    raw.recommendedNextAction === "next_skill" &&
    (recommendedSkillId === null ||
      (scopeSkillId && recommendedSkillId === scopeSkillId && input.skills.length > 1))
  ) {
    const scoreBySkill = new Map(skillScores.map((s) => [s.skillId, s.score]));
    recommendedSkillId = selectNextRecommendedSkillId(
      input.skills.map((s) => {
        const sc = scoreBySkill.get(s.id);
        return {
          id: s.id,
          slug: s.id,
          tier: s.tier,
          status:
            sc !== undefined && sc >= 0.75 && s.status !== "mastered" ? "proficient" : s.status,
        };
      }),
      input.edges,
    );
  } else if (raw.recommendedNextAction === "study_gaps" && recommendedSkillId === null) {
    recommendedSkillId =
      scopeSkillId ?? [...skillScores].sort((a, b) => a.score - b.score)[0]?.skillId ?? null;
  } else if (recommendedSkillId === null && scopeSkillId) {
    recommendedSkillId = scopeSkillId;
  }

  return {
    verdictBase: {
      overallScore,
      outcome: deriveOutcome(overallScore),
      headline: stripTrailingQuestions(raw.headline),
      summaryMd: stripTrailingQuestions(raw.summaryMd),
      breakdown,
      recommendedNextAction: raw.recommendedNextAction,
      recommendedSkillId,
    },
    skillScores,
    costUsd: res.costUsd,
  };
}
