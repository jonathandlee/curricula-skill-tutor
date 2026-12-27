import {
  assertNever,
  type ExpertiseBand,
  type MasterySignal,
  type MasteryStatus,
  type OralCheckKind,
  type SkillNode,
  type TutorScope,
} from "./types.js";

export interface MasteryState {
  conceptualScore: number | null;
  appliedScore: number | null;
  recallScore: number | null;
  claimedKnown: boolean;
  evidenceCount: number;
  activeHighMisconceptions: number;
}

export type DeriveMasteryInput = Omit<MasteryState, "evidenceCount">;

export interface ConfidenceInput {
  status: MasteryStatus;
  conceptualScore: number | null;
  appliedScore: number | null;
  evidenceCount: number;
  activeHighMisconceptions: number;
}

export interface MasteryUpdateResult {
  conceptualScore: number | null;
  appliedScore: number | null;
  recallScore: number | null;
  evidenceCount: number;
  status: MasteryStatus;
  expertiseBand: ExpertiseBand;
  confidence: number;
}

const clamp = (v: number, min: number, max: number): number =>
  Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : min;
const round4 = (v: number): number => Math.round(v * 10_000) / 10_000;
const blend = (prev: number, next: number, w: number): number => round4(prev * (1 - w) + next * w);

/** Derives honest mastery status from three independent nullable dimensions (R04, R05). */
export function deriveMasteryStatus(input: DeriveMasteryInput): MasteryStatus {
  const {
    conceptualScore: c,
    appliedScore: a,
    recallScore: r,
    claimedKnown,
    activeHighMisconceptions,
  } = input;

  if (c === null && a === null && r === null) return claimedKnown ? "claimed_known" : "unassessed";
  if (c === null && a === null && r !== null) return r >= 0.5 ? "developing" : "novice";

  const combined = c !== null && a !== null ? 0.45 * c + 0.55 * a : (c ?? a ?? 0);
  let status: MasteryStatus;
  if (a !== null && a >= 0.85 && c !== null && c >= 0.8) status = "mastered";
  else if (Math.max(c ?? 0, a ?? 0) >= 0.75 && combined >= 0.68) status = "proficient";
  else if (combined >= 0.4) status = "developing";
  else status = "novice";

  if (activeHighMisconceptions > 0 && (status === "proficient" || status === "mastered")) {
    status = "developing";
  }
  if ((status === "proficient" || status === "mastered") && r !== null && r < 0.65) {
    status = "rusty";
  }
  return status;
}

/** Maps a skill's mastery status to its Socratic expertise band. */
export function deriveExpertiseBand(status: MasteryStatus): ExpertiseBand {
  switch (status) {
    case "unassessed":
    case "novice":
      return "novice";
    case "claimed_known":
    case "developing":
    case "rusty":
      return "developing";
    case "proficient":
    case "mastered":
      return "proficient";
    default:
      return assertNever(status);
  }
}

/**
 * Automatically chooses "placement" when the target skill or curriculum has no
 * assessment evidence yet, and "mastery" once study or assessment has started.
 */
export function deriveOralCheckKind(
  scope: TutorScope,
  skills: ReadonlyArray<Pick<SkillNode, "id" | "status" | "evidenceCount">>,
): OralCheckKind {
  switch (scope.kind) {
    case "skill": {
      const target = skills.find((skill) => skill.id === scope.skillId);
      if (!target) return "mastery";
      return target.evidenceCount === 0 &&
        (target.status === "unassessed" || target.status === "claimed_known")
        ? "placement"
        : "mastery";
    }
    case "overall":
      return skills.some((skill) => skill.evidenceCount > 0) ? "mastery" : "placement";
    default:
      return assertNever(scope);
  }
}

/** Computes mastery confidence in [0, 1]. */
export function computeConfidence(input: ConfidenceInput): number {
  if (input.status === "unassessed") return 0;
  if (input.status === "claimed_known") return 0.3;
  const dualBonus = input.conceptualScore !== null && input.appliedScore !== null ? 0.2 : 0;
  const score =
    0.2 +
    Math.min(0.55, Math.max(0, input.evidenceCount) * 0.1) +
    dualBonus -
    Math.max(0, input.activeHighMisconceptions) * 0.15;
  return round4(clamp(score, 0, 1));
}

/**
 * Applies one mastery signal strictly obeying R01 (failed turn never promotes),
 * R04 (null recall never causes rusty), R05 (exam+project reaches mastered),
 * and R06 (flashcard_recall never alters conceptual/applied).
 */
export function applyMasterySignal(
  current: MasteryState,
  signal: MasterySignal,
): MasteryUpdateResult {
  let conceptualScore = current.conceptualScore;
  let appliedScore = current.appliedScore;
  let recallScore = current.recallScore;
  let evidenceCount = Math.max(0, current.evidenceCount);

  switch (signal.kind) {
    case "flashcard_recall":
      recallScore =
        signal.recallReadiness === null ? null : round4(clamp(signal.recallReadiness, 0, 1));
      if (signal.recallReadiness !== null) evidenceCount += 1;
      break;
    case "tutor_eval":
      if (signal.outcome !== "not_assessed") {
        switch (signal.outcome) {
          case "fail": {
            const clamped = clamp(signal.demonstratedScore, 0, 0.35);
            conceptualScore =
              conceptualScore === null
                ? round4(clamped)
                : round4(Math.min(conceptualScore, blend(conceptualScore, clamped, 0.45)));
            break;
          }
          case "partial": {
            const clamped = clamp(signal.demonstratedScore, 0.35, 0.72);
            conceptualScore =
              conceptualScore === null ? round4(clamped) : blend(conceptualScore, clamped, 0.55);
            break;
          }
          case "pass": {
            const clamped = clamp(signal.demonstratedScore, 0.72, 1);
            conceptualScore =
              conceptualScore === null ? round4(clamped) : blend(conceptualScore, clamped, 0.55);
            break;
          }
          default:
            return assertNever(signal.outcome);
        }
        evidenceCount += 1;
      }
      break;
    case "reading_quiz": {
      const s = clamp(signal.score, 0, 1);
      conceptualScore = conceptualScore === null ? round4(s) : blend(conceptualScore, s, 0.5);
      evidenceCount += 1;
      break;
    }
    case "practice_submission": {
      const s = clamp(signal.score, 0, 1);
      appliedScore =
        appliedScore === null ? round4(s) : blend(appliedScore, s, s >= 0.85 ? 0.8 : 0.75);
      if (signal.itemKind === "exam") {
        const w = s >= (conceptualScore ?? 0) ? 0.8 : 0.65;
        conceptualScore = conceptualScore === null ? round4(s) : blend(conceptualScore, s, w);
      }
      evidenceCount += 1;
      break;
    }
    case "oral_check": {
      const clamped = clamp(signal.score, 0, 1);
      if (clamped <= 0.35) {
        conceptualScore =
          conceptualScore === null
            ? round4(clamped)
            : round4(Math.min(conceptualScore, blend(conceptualScore, clamped, 0.5)));
      } else if (conceptualScore === null) {
        conceptualScore = round4(clamped);
      } else {
        const weight =
          signal.checkKind === "placement" ? 0.8 : clamped >= conceptualScore ? 0.8 : 0.65;
        conceptualScore = blend(conceptualScore, clamped, weight);
      }
      evidenceCount += 1;
      break;
    }
    default:
      return assertNever(signal);
  }

  const status = deriveMasteryStatus({
    conceptualScore,
    appliedScore,
    recallScore,
    claimedKnown: current.claimedKnown,
    activeHighMisconceptions: current.activeHighMisconceptions,
  });
  return {
    conceptualScore,
    appliedScore,
    recallScore,
    evidenceCount,
    status,
    expertiseBand: deriveExpertiseBand(status),
    confidence: computeConfidence({
      status,
      conceptualScore,
      appliedScore,
      evidenceCount,
      activeHighMisconceptions: current.activeHighMisconceptions,
    }),
  };
}
