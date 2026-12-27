import {
  assertNever,
  type DraftCheckViolation,
  type ExpertiseBand,
  getDownstreamSkillIds,
  getPrerequisiteSkillIds,
  type NextTurnPlan,
  type TurnEvaluation,
} from "@curricula/core";
import type { ChatMessage } from "../types.js";
import type { SocraticSkillSnapshot, SocraticTurnInput, TurnContextPacket } from "./types.js";

export const MAX_RECENT_TURNS = 6;

function dedupeTerms(terms: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of terms) {
    const clean = raw.trim();
    if (clean && !seen.has(clean.toLowerCase())) {
      seen.add(clean.toLowerCase());
      out.push(clean);
    }
  }
  return out;
}

const isReady = (s: SocraticSkillSnapshot["status"]): boolean =>
  s === "proficient" || s === "mastered" || s === "claimed_known";

function deriveOverallBand(skills: readonly SocraticSkillSnapshot[]): ExpertiseBand {
  if (skills.length === 0) return "novice";
  const ready = skills.filter((s) => s.status === "proficient" || s.status === "mastered").length;
  if (ready >= Math.ceil(skills.length * 0.7)) return "proficient";
  return skills.some((s) => s.status !== "unassessed" && s.status !== "novice")
    ? "developing"
    : "novice";
}

/** Rebuilds fresh stateless context from canonical curriculum state + only the last 6 thread turns. */
export function buildTurnContextPacket(input: SocraticTurnInput): TurnContextPacket {
  const byId = new Map(input.skills.map((s) => [s.id, s]));
  const recentTurns = input.recentTurns.slice(-MAX_RECENT_TURNS);

  if (input.scope.kind === "skill") {
    const focused = byId.get(input.scope.skillId);
    if (!focused) throw new Error(`Unknown skillId "${input.scope.skillId}" for tutor turn.`);
    const prerequisiteSkills = getPrerequisiteSkillIds(focused.id, input.edges)
      .map((id) => byId.get(id))
      .filter((s): s is SocraticSkillSnapshot => s !== undefined);
    const downstreamSkills = getDownstreamSkillIds(focused.id, input.edges)
      .map((id) => byId.get(id))
      .filter((s): s is SocraticSkillSnapshot => s !== undefined);
    const introducedConcepts = dedupeTerms([
      ...input.threadIntroducedConcepts,
      ...focused.introducedConcepts,
      ...prerequisiteSkills.flatMap((p) =>
        isReady(p.status) ? [...p.introducedConcepts, ...p.keyTerms] : p.introducedConcepts,
      ),
    ]);
    const allowed = new Set(
      [...introducedConcepts, ...focused.keyTerms].map((t) => t.toLowerCase()),
    );
    const forbiddenDownstreamTerms = dedupeTerms(
      downstreamSkills
        .filter((d) => d.status !== "proficient" && d.status !== "mastered")
        .flatMap((d) => d.keyTerms)
        .filter((t) => !allowed.has(t.trim().toLowerCase())),
    );
    return {
      curriculum: input.curriculum,
      scope: input.scope,
      mode: input.mode,
      skills: input.skills,
      focusedSkill: focused,
      prerequisiteSkills,
      downstreamSkills,
      expertiseBand: focused.expertiseBand,
      activeMisconceptions: input.activeMisconceptions.filter(
        (m) => m.skillId === focused.id || m.skillId === null,
      ),
      introducedConcepts,
      forbiddenDownstreamTerms,
      recentTurns,
    };
  }

  return {
    curriculum: input.curriculum,
    scope: input.scope,
    mode: input.mode,
    skills: input.skills,
    focusedSkill: null,
    prerequisiteSkills: [],
    downstreamSkills: [],
    expertiseBand: deriveOverallBand(input.skills),
    activeMisconceptions: input.activeMisconceptions,
    introducedConcepts: dedupeTerms([
      ...input.threadIntroducedConcepts,
      ...input.skills.flatMap((s) =>
        isReady(s.status) ? [...s.introducedConcepts, ...s.keyTerms] : s.introducedConcepts,
      ),
    ]),
    forbiddenDownstreamTerms: [],
    recentTurns,
  };
}

/** Deterministic opening plan on empty threads (`userMessage === null`), skipping Stage 1 cleanly (R19). */
export function buildOpeningNextTurnPlan(ctx: TurnContextPacket): NextTurnPlan {
  if (ctx.mode === "test") {
    return {
      pedagogical_move: "strict_exam_probe",
      concepts_to_introduce_explicitly: [],
      focus_objective: ctx.focusedSkill
        ? `Test mastery of "${ctx.focusedSkill.title}" with an unassisted exam question.`
        : `Test end-to-end understanding toward "${ctx.curriculum.title}" without hints.`,
    };
  }
  if (ctx.scope.kind === "overall") {
    return {
      pedagogical_move:
        ctx.expertiseBand === "novice" ? "explain_and_check" : "synthesize_across_skills",
      concepts_to_introduce_explicitly: [],
      focus_objective: `Orient the learner to "${ctx.curriculum.title}" and connect skills to the goal.`,
    };
  }
  const title = ctx.focusedSkill?.title ?? ctx.curriculum.title;
  switch (ctx.expertiseBand) {
    case "novice":
      return {
        pedagogical_move: "explain_and_check",
        concepts_to_introduce_explicitly: ctx.focusedSkill?.keyTerms.slice(0, 2) ?? [],
        focus_objective: `Explain core intuition of "${title}" with 1 worked example, then ask 1 check question.`,
      };
    case "developing":
      return {
        pedagogical_move: "hint_and_retry",
        concepts_to_introduce_explicitly: [],
        focus_objective: `Probe the learner's working model of "${title}" and target gaps.`,
      };
    case "proficient":
      return {
        pedagogical_move: "probe_deeper",
        concepts_to_introduce_explicitly: [],
        focus_objective: `Challenge the learner on an edge case or deeper synthesis of "${title}".`,
      };
    default:
      return assertNever(ctx.expertiseBand);
  }
}

function formatContext(ctx: TurnContextPacket): string {
  const lines = [
    `Curriculum: ${ctx.curriculum.title} (${ctx.curriculum.domainKind}) | Goal: ${ctx.curriculum.goalPrompt}`,
    `Background: ${ctx.curriculum.assumedBackground.join(", ") || "None"} | Mode: ${ctx.mode.toUpperCase()} | Expertise: ${ctx.expertiseBand}`,
    `Scope: ${ctx.scope.kind === "overall" ? "OVERALL GOAL (cross-skill synthesis)" : `SKILL (${ctx.focusedSkill?.id}: ${ctx.focusedSkill?.title})`}`,
  ];
  if (ctx.focusedSkill) {
    lines.push(
      `Summary: ${ctx.focusedSkill.summary} | Criteria: ${ctx.focusedSkill.masteryCriteria.join(" ; ")}`,
      `Key Terms: ${ctx.focusedSkill.keyTerms.join(", ") || "None"} | Prereqs: ${ctx.prerequisiteSkills.map((s) => `${s.title}[${s.status}]`).join(", ") || "None"}`,
      `Forbidden Unintroduced Downstream Terms: ${ctx.forbiddenDownstreamTerms.join(", ") || "None"}`,
    );
  } else {
    lines.push(
      `Skill Map:\n${ctx.skills.map((s) => `- ${s.id} (T${s.tier}, ${s.status}/${s.expertiseBand}): ${s.title}`).join("\n")}`,
    );
  }
  lines.push(
    `Introduced Allowlist: ${ctx.introducedConcepts.join(", ") || "None yet (define new jargon inline)"}`,
    `Active Misconceptions: ${ctx.activeMisconceptions.map((m) => `[${m.id}](${m.severity}) ${m.summary}`).join("; ") || "None"}`,
  );
  return lines.join("\n");
}

const formatTurns = (turns: readonly SocraticTurnInput["recentTurns"][number][]): string =>
  turns.length === 0
    ? "(No prior turns)"
    : turns
        .map((t, i) => `[${i + 1}] ${t.role === "user" ? "LEARNER" : "TUTOR"}: ${t.contentMd}`)
        .join("\n\n");

export function buildStage1GraderPrompt(
  ctx: TurnContextPacket,
  userMessage: string,
): { system: string; messages: ChatMessage[] } {
  const system = [
    "Stage 1 (Honest Grader & State Evaluator). Anti-sycophancy: pass=0.72..1.0, partial=0.35..0.72, fail=0.0..0.35, not_assessed=0.0 (clarifying question/walkthrough).",
    "Set walkthrough_requested=true if learner asks for explanation/walkthrough. Propose proposed_flashcard (max 1, {{c1::...}} for cloze) ONLY on fail/partial concrete gaps, else null.",
    `Resolve only corrected Active Misconceptions; list newly established concepts. ${ctx.scope.kind === "overall" ? "Set recommended_skill_id to a valid skill id if focusing helps next, else null." : "Set recommended_skill_id to null."}`,
  ].join("\n");
  return {
    system,
    messages: [
      {
        role: "user",
        content: `=== CONTEXT ===\n${formatContext(ctx)}\n\n=== RECENT TURNS (MAX 6) ===\n${formatTurns(ctx.recentTurns)}\n\n=== LATEST LEARNER MESSAGE ===\n${userMessage}`,
      },
    ],
  };
}

export function buildStage2TutorPrompt(
  ctx: TurnContextPacket,
  evaluation: TurnEvaluation | null,
  nextPlan: NextTurnPlan,
  userMessage: string | null,
): { system: string; messages: ChatMessage[] } {
  const modeRule =
    ctx.mode === "test"
      ? "MODE = TEST: Strict exam questioning. ZERO hints, ZERO worked examples, ZERO scaffolding. Neutral acknowledgment + 1 sharp exam question."
      : ctx.expertiseBand === "novice" || evaluation?.walkthrough_requested
        ? "MODE = STUDY (NOVICE / WALKTHROUGH): Concise explanation + 1 domain-native worked example, then end with 1 check question."
        : ctx.expertiseBand === "developing"
          ? "MODE = STUDY (DEVELOPING): Prompt learner reasoning first + 1 targeted hint if stuck, then 1 focused question."
          : "MODE = STUDY (PROFICIENT): Rigorous Socratic challenge, counterexample, or edge case + 1 sharp question.";
  const scopeRule =
    ctx.scope.kind === "overall"
      ? "SCOPE = OVERALL GOAL: Synthesize across skills and connect directly to the Overall Goal."
      : `SCOPE = SINGLE SKILL ("${ctx.focusedSkill?.title}"): Focus tightly on this skill while tying back to the Overall Goal. Never ambush with unintroduced downstream terms.`;
  const system = [
    "Stage 2 (Domain-Agnostic Socratic Tutor). HARD RULES: (1) ZERO sycophancy openers ('Great job', 'Exactly right', 'Spot on', etc.); (2) End with EXACTLY ONE question ('?' or '？') and ZERO trailing text; (3) Define new terms inline before quizzing; (4) Never spoil your own question; (5) Currency-safe Markdown & KaTeX.",
    modeRule,
    scopeRule,
  ].join("\n");
  const evalText = evaluation
    ? `outcome=${evaluation.outcome}, score=${evaluation.demonstrated_score}, walkthrough=${evaluation.walkthrough_requested} | ${evaluation.summary}`
    : "Opening turn on empty thread.";
  const content = [
    `=== CONTEXT ===\n${formatContext(ctx)}`,
    `=== RECENT TURNS (MAX 6) ===\n${formatTurns(ctx.recentTurns)}`,
    userMessage !== null ? `=== LATEST LEARNER MESSAGE ===\n${userMessage}` : "",
    `=== EVALUATION ===\n${evalText}`,
    `=== NEXT TURN PLAN ===\nMove: ${nextPlan.pedagogical_move} | Objective: ${nextPlan.focus_objective} | Introduce: ${nextPlan.concepts_to_introduce_explicitly.join(", ") || "None"}`,
    "Write the Markdown tutor reply now.",
  ]
    .filter(Boolean)
    .join("\n\n");
  return { system, messages: [{ role: "user", content }] };
}

export function buildStage3CriticPrompt(
  ctx: TurnContextPacket,
  draftReply: string,
  userMessage: string | null,
  evaluation: TurnEvaluation | null,
  deterministicViolations: readonly DraftCheckViolation[],
): { system: string; messages: ChatMessage[] } {
  const system =
    "Stage 3 (Independent Pedagogical Critic — zero visibility into Stage 2 prompt/CoT). Audit strictly on 6 checks: no_unintroduced_ambush, question_well_formed_and_aligned, no_self_spoil, matches_expertise_and_mode (novice gets scaffold+example; test gives ZERO hints), matches_scope, no_sycophancy. Approve ONLY when all 6 pass; else list concrete issues and concise revision_instructions.";
  const detLine =
    deterministicViolations.length > 0
      ? `Deterministic Violations:\n${deterministicViolations.map((v) => `- [${v.code}] ${v.message}`).join("\n")}`
      : "Deterministic Pre-Check: Passed";
  const content = [
    `=== CONTEXT ===\n${formatContext(ctx)}`,
    `=== RECENT TURNS (MAX 6) ===\n${formatTurns(ctx.recentTurns)}`,
    `=== LATEST LEARNER MESSAGE ===\n${userMessage ?? "(Opening turn)"}`,
    evaluation
      ? `=== EVALUATION ===\noutcome=${evaluation.outcome}, walkthrough=${evaluation.walkthrough_requested} | ${evaluation.summary}`
      : "",
    `=== ${detLine} ===`,
    `=== CANDIDATE TUTOR DRAFT ===\n${draftReply}`,
  ]
    .filter(Boolean)
    .join("\n\n");
  return { system, messages: [{ role: "user", content }] };
}

export function buildStage4RevisionPrompt(
  ctx: TurnContextPacket,
  draftReply: string,
  issues: readonly string[],
  revisionInstructions: string,
  userMessage: string | null,
): { system: string; messages: ChatMessage[] } {
  const system =
    "Stage 4 (Targeted Revision). Rewrite the rejected draft fixing EVERY defect: zero sycophancy openers, no unintroduced jargon, no self-spoil, match mode/expertise/scope, end with EXACTLY ONE question and zero trailing text. Return ONLY the revised Markdown reply.";
  const content = [
    `=== CONTEXT ===\n${formatContext(ctx)}`,
    userMessage !== null ? `=== LATEST LEARNER MESSAGE ===\n${userMessage}` : "",
    `=== REJECTED DRAFT ===\n${draftReply}`,
    `=== DEFECTS TO FIX ===\n${issues.map((i) => `- ${i}`).join("\n")}`,
    revisionInstructions.trim()
      ? `=== CRITIC INSTRUCTIONS ===\n${revisionInstructions.trim()}`
      : "",
    "Return the corrected Markdown tutor reply now.",
  ]
    .filter(Boolean)
    .join("\n\n");
  return { system, messages: [{ role: "user", content }] };
}
