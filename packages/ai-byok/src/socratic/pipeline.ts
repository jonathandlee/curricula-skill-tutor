import {
  type DraftCheckViolation,
  runDeterministicDraftChecks,
  selectNextRecommendedSkillId,
  type TurnEvaluation,
  TurnEvaluationSchema,
  type TurnVerificationChecks,
  type TurnVerificationMeta,
  validateClozeSyntax,
  validateKatexSyntax,
} from "@curricula/core";
import { sumCostUsd } from "../pricing.js";
import { type AiRouter, isCrossModelPair } from "../router.js";
import {
  buildOpeningNextTurnPlan,
  buildStage1GraderPrompt,
  buildStage2TutorPrompt,
  buildStage3CriticPrompt,
  buildStage4RevisionPrompt,
  buildTurnContextPacket,
} from "./prompts.js";
import {
  type CriticVerdict,
  CriticVerdictSchema,
  type SocraticTurnInput,
  type SocraticTurnOutput,
} from "./types.js";

const ALL_CHECKS_OK: TurnVerificationChecks = {
  no_unintroduced_ambush: true,
  question_well_formed_and_aligned: true,
  no_self_spoil: true,
  matches_expertise_and_mode: true,
  matches_scope: true,
  no_sycophancy: true,
};

function sanitizeEvaluation(raw: TurnEvaluation, input: SocraticTurnInput): TurnEvaluation {
  const validSkills = new Set(input.skills.map((s) => s.id));
  const activeMids = new Set(input.activeMisconceptions.map((m) => m.id));
  const fallbackSkill = input.scope.kind === "skill" ? input.scope.skillId : null;

  let card =
    raw.outcome === "pass" || raw.outcome === "not_assessed" ? null : raw.proposed_flashcard;
  if (card) {
    const badKatex = [card.front_md, card.back_md, card.explanation_md ?? ""].some(
      (t) => t.length > 0 && validateKatexSyntax(t).length > 0,
    );
    const badCloze =
      card.card_type === "cloze" &&
      validateClozeSyntax(card.front_md, { requireAtLeastOne: true }).length > 0;
    if (badKatex || badCloze) card = null;
    else if (card.skill_id && !validSkills.has(card.skill_id)) {
      card = { ...card, skill_id: fallbackSkill };
    }
  }

  return {
    ...raw,
    resolved_misconception_ids: raw.resolved_misconception_ids.filter((id) => activeMids.has(id)),
    new_misconceptions: raw.new_misconceptions.map((m) => ({
      ...m,
      skill_id: m.skill_id && validSkills.has(m.skill_id) ? m.skill_id : fallbackSkill,
    })),
    proposed_flashcard: card,
    recommended_skill_id:
      raw.recommended_skill_id && validSkills.has(raw.recommended_skill_id)
        ? raw.recommended_skill_id
        : null,
  };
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
  const seen = new Set<string>();
  const out: string[] = [];
  const push = (m: string) => {
    const c = m.trim();
    if (c && !seen.has(c.toLowerCase())) {
      seen.add(c.toLowerCase());
      out.push(c);
    }
  };
  for (const v of violations) push(v.message);
  for (const issue of verdict.issues) push(issue);
  if (out.length === 0 && !verdict.approved) {
    for (const [k, ok] of Object.entries(merged)) if (!ok) push(`Failed verification check: ${k}`);
  }
  return out;
}

/**
 * Quality-First 4-Stage Socratic Pipeline (R18, R19):
 * Stage 1 Grader (skipped on opening turn) -> Stage 2 Tutor -> Deterministic Pre-Check
 * -> Stage 3 Independent Cross-Model Critic -> Conditional Stage 4 Targeted Revision (max 1 retry).
 */
export async function runSocraticTurn(
  router: AiRouter,
  input: SocraticTurnInput,
): Promise<SocraticTurnOutput> {
  const ctx = buildTurnContextPacket(input);
  const crossModel = isCrossModelPair(router.resolveRoute("tutor"), router.resolveRoute("critic"));
  const costs: number[] = [];
  const userMsg = input.userMessage?.trim() || null;

  let evaluation: TurnEvaluation | null = null;
  let nextPlan = buildOpeningNextTurnPlan(ctx);
  if (userMsg !== null) {
    const p1 = buildStage1GraderPrompt(ctx, userMsg);
    const s1 = await router.generateStructured({
      role: "tutor",
      schema: TurnEvaluationSchema,
      schemaName: "turn_evaluation",
      system: p1.system,
      messages: p1.messages,
      temperature: 0.2,
      signal: input.signal,
      label: "socratic_stage1_grader",
    });
    costs.push(s1.costUsd);
    evaluation = sanitizeEvaluation(s1.data, input);
    nextPlan = evaluation.next_turn_plan;
  }

  const p2 = buildStage2TutorPrompt(ctx, evaluation, nextPlan, userMsg);
  const s2 = await router.generateText({
    role: "tutor",
    system: p2.system,
    messages: p2.messages,
    temperature: 0.4,
    signal: input.signal,
    label: "socratic_stage2_tutor",
  });
  costs.push(s2.costUsd);
  const draft1 = s2.text.trim();

  const runDet = (draftMd: string) =>
    runDeterministicDraftChecks({
      draftMd,
      forbiddenTerms: ctx.forbiddenDownstreamTerms,
      introducedConcepts: ctx.introducedConcepts,
      requireSingleQuestion: true,
      maxQuestions: 1,
    });
  const det1 = runDet(draft1);

  const p3 = buildStage3CriticPrompt(ctx, draft1, userMsg, evaluation, det1.violations);
  const s3 = await router.generateStructured({
    role: "critic",
    schema: CriticVerdictSchema,
    schemaName: "critic_verdict",
    system: p3.system,
    messages: p3.messages,
    temperature: 0.1,
    signal: input.signal,
    label: "socratic_stage3_critic",
  });
  costs.push(s3.costUsd);

  const mergedChecks = applyDetViolations(s3.data.checks, det1.violations);
  const issuesCaught = collectIssues(s3.data, mergedChecks, det1.violations);
  const stage3Passed =
    s3.data.approved && det1.passed && Object.values(mergedChecks).every(Boolean);

  let finalReply = draft1;
  let tutorProvider = s2.provider;
  let tutorModel = s2.model;
  let checks = mergedChecks;
  let status: TurnVerificationMeta["status"] = "verified";
  let revisionApplied = false;
  const remainingFlags: string[] = [];

  if (!stage3Passed) {
    revisionApplied = true;
    const p4 = buildStage4RevisionPrompt(
      ctx,
      draft1,
      issuesCaught,
      s3.data.revision_instructions,
      userMsg,
    );
    const s4 = await router.generateText({
      role: "tutor",
      system: p4.system,
      messages: p4.messages,
      temperature: 0.3,
      signal: input.signal,
      label: "socratic_stage4_revision",
    });
    costs.push(s4.costUsd);
    const revised = s4.text.trim();

    if (!revised) {
      remainingFlags.push("Targeted revision returned empty text.");
    } else {
      finalReply = revised;
      tutorProvider = s4.provider;
      tutorModel = s4.model;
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

  const verification: TurnVerificationMeta = {
    status,
    tutor_provider: tutorProvider,
    tutor_model: tutorModel,
    critic_provider: s3.provider,
    critic_model: s3.model,
    cross_model: crossModel,
    checks,
    revision_applied: revisionApplied,
    issues_caught: issuesCaught,
    remaining_flags: remainingFlags,
  };

  const known = new Set(ctx.introducedConcepts.map((c) => c.toLowerCase()));
  const introducedConceptsToAdd: string[] = [];
  for (const term of [
    ...(evaluation?.concepts_now_introduced ?? []),
    ...nextPlan.concepts_to_introduce_explicitly.filter((t) =>
      finalReply.toLowerCase().includes(t.trim().toLowerCase()),
    ),
  ]) {
    const clean = term.trim();
    if (clean && !known.has(clean.toLowerCase())) {
      known.add(clean.toLowerCase());
      introducedConceptsToAdd.push(clean);
    }
  }

  const recommendedSkillId =
    evaluation?.recommended_skill_id ??
    (input.scope.kind === "overall" && userMsg === null
      ? selectNextRecommendedSkillId(
          input.skills.map((s) => ({ id: s.id, slug: s.id, tier: s.tier, status: s.status })),
          input.edges,
        )
      : null);

  return {
    replyMd: finalReply,
    evaluation,
    verification,
    introducedConceptsToAdd,
    recommendedSkillId,
    totalCostUsd: sumCostUsd(costs),
  };
}
