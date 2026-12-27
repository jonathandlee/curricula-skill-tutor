import type { z } from "zod";
import type * as S from "./schemas.js";

/** Exhaustive switch helper for discriminated unions. */
export function assertNever(value: never, message?: string): never {
  throw new Error(message ?? `Unexpected discriminated union value: ${JSON.stringify(value)}`);
}

// Core enum & literal types inferred from canonical Zod schemas
export type DomainKind = z.infer<typeof S.DomainKindSchema>;
export type TargetDepth = z.infer<typeof S.TargetDepthSchema>;
export type ByokVendor = z.infer<typeof S.ByokVendorSchema>;
export type ModelRole = z.infer<typeof S.ModelRoleSchema>;
export type ThemePreference = z.infer<typeof S.ThemePreferenceSchema>;
export type EdgeStrength = z.infer<typeof S.EdgeStrengthSchema>;
export type TutorMode = z.infer<typeof S.TutorModeSchema>;
export type ExpertiseBand = z.infer<typeof S.ExpertiseBandSchema>;
export type MasteryStatus = z.infer<typeof S.MasteryStatusSchema>;
export type MisconceptionSeverity = z.infer<typeof S.MisconceptionSeveritySchema>;
export type MisconceptionSource = z.infer<typeof S.MisconceptionSourceSchema>;
export type MisconceptionStatus = z.infer<typeof S.MisconceptionStatusSchema>;
export type FlashcardType = z.infer<typeof S.FlashcardTypeSchema>;
export type FlashcardStatus = z.infer<typeof S.FlashcardStatusSchema>;
export type FlashcardSource = z.infer<typeof S.FlashcardSourceSchema>;
export type FsrsStateName = z.infer<typeof S.FsrsStateNameSchema>;
export type FlashcardRating = z.infer<typeof S.FlashcardRatingSchema>;
export type ReadingSourceKind = z.infer<typeof S.ReadingSourceKindSchema>;
export type ReadingQuizStatus = z.infer<typeof S.ReadingQuizStatusSchema>;
export type ReadingQuizQuestionKind = z.infer<typeof S.ReadingQuizQuestionKindSchema>;
export type PracticeFormat = z.infer<typeof S.PracticeFormatSchema>;
export type PracticeItemKind = z.infer<typeof S.PracticeItemKindSchema>;
export type TurnAssessmentOutcome = z.infer<typeof S.TurnAssessmentOutcomeSchema>;
export type PedagogicalMove = z.infer<typeof S.PedagogicalMoveSchema>;
export type VerificationStatus = z.infer<typeof S.VerificationStatusSchema>;
export type OralCheckKind = z.infer<typeof S.OralCheckKindSchema>;
export type OralCheckStatus = z.infer<typeof S.OralCheckStatusSchema>;
export type OralCheckOutcome = z.infer<typeof S.OralCheckOutcomeSchema>;
export type OralCheckBreakdownStatus = z.infer<typeof S.OralCheckBreakdownStatusSchema>;
export type OralCheckRecommendedAction = z.infer<typeof S.OralCheckRecommendedActionSchema>;
export type ResetFlashcardsMode = z.infer<typeof S.ResetFlashcardsModeSchema>;

// Core discriminated unions
export type TutorScope =
  { readonly kind: "overall" } | { readonly kind: "skill"; readonly skillId: string };

export type ReadingSourceInput =
  | { readonly kind: "pasted_text"; readonly title: string; readonly content: string }
  | { readonly kind: "url"; readonly url: string; readonly title?: string | undefined }
  | { readonly kind: "arxiv"; readonly arxivIdOrUrl: string }
  | { readonly kind: "doi"; readonly doiOrUrl: string };

export type MasterySignal =
  | {
      readonly kind: "tutor_eval";
      readonly outcome: TurnAssessmentOutcome;
      readonly demonstratedScore: number;
    }
  | { readonly kind: "reading_quiz"; readonly score: number }
  | {
      readonly kind: "practice_submission";
      readonly itemKind: PracticeItemKind;
      readonly score: number;
    }
  | { readonly kind: "flashcard_recall"; readonly recallReadiness: number | null }
  | {
      readonly kind: "oral_check";
      readonly checkKind: OralCheckKind;
      readonly score: number;
    };

// Domain entity types inferred from canonical Zod schemas
export type RoleRouteConfig = z.infer<typeof S.RoleRouteConfigSchema>;
export type ModelRoutingPreferences = z.infer<typeof S.ModelRoutingPreferencesSchema>;
export type UserPreferences = z.infer<typeof S.UserPreferencesSchema>;
export type UserProfile = z.infer<typeof S.UserProfileSchema>;
export type DraftSkillSpec = z.infer<typeof S.DraftSkillSpecSchema>;
export type DraftEdgeSpec = z.infer<typeof S.DraftEdgeSpecSchema>;
export type DraftCurriculumPlan = z.infer<typeof S.DraftCurriculumPlanSchema>;
export type DraftReading = z.infer<typeof S.DraftReadingSchema>;
export type SkillNode = z.infer<typeof S.SkillNodeSchema>;
export type SkillEdge = z.infer<typeof S.SkillEdgeSchema>;
export type CurriculumSummary = z.infer<typeof S.CurriculumSummarySchema>;
export type CardCounts = z.infer<typeof S.CardCountsSchema>;
export type CurriculumDetail = z.infer<typeof S.CurriculumDetailSchema>;
export type MisconceptionRecord = z.infer<typeof S.MisconceptionRecordSchema>;
export type ProposedFlashcardDraft = z.infer<typeof S.ProposedFlashcardDraftSchema>;
export type NextTurnPlan = z.infer<typeof S.NextTurnPlanSchema>;
export type TurnEvaluation = z.infer<typeof S.TurnEvaluationSchema>;
export type TurnVerificationChecks = z.infer<typeof S.TurnVerificationChecksSchema>;
export type TurnVerificationMeta = z.infer<typeof S.TurnVerificationMetaSchema>;
export type TutorThread = z.infer<typeof S.TutorThreadSchema>;
export type TutorTurn = z.infer<typeof S.TutorTurnSchema>;
export type OralCheckMisconception = z.infer<typeof S.OralCheckMisconceptionSchema>;
export type OralCheckAnswerEvaluation = z.infer<typeof S.OralCheckAnswerEvaluationSchema>;
export type OralCheckQuestionItem = z.infer<typeof S.OralCheckQuestionItemSchema>;
export type OralCheckBreakdownItem = z.infer<typeof S.OralCheckBreakdownItemSchema>;
export type OralCheckSkillDelta = z.infer<typeof S.OralCheckSkillDeltaSchema>;
export type OralCheckVerdict = z.infer<typeof S.OralCheckVerdictSchema>;
export type OralCheckRecord = z.infer<typeof S.OralCheckRecordSchema>;
export type Flashcard = z.infer<typeof S.FlashcardSchema>;
export type ReviewIntervalPreview = z.infer<typeof S.ReviewIntervalPreviewSchema>;
export type ReviewIntervalSet = z.infer<typeof S.ReviewIntervalSetSchema>;
export type ReadingRecord = z.infer<typeof S.ReadingRecordSchema>;
export type ReadingQuizQuestion = z.infer<typeof S.ReadingQuizQuestionSchema>;
export type ReadingQuizQuestionGrade = z.infer<typeof S.ReadingQuizQuestionGradeSchema>;
export type ReadingQuizGradeReport = z.infer<typeof S.ReadingQuizGradeReportSchema>;
export type ReadingQuizRecord = z.infer<typeof S.ReadingQuizRecordSchema>;
export type PracticeRubricCriterion = z.infer<typeof S.PracticeRubricCriterionSchema>;
export type ColabCellSpec = z.infer<typeof S.ColabCellSpecSchema>;
export type PracticeItem = z.infer<typeof S.PracticeItemSchema>;
export type CriterionGradeResult = z.infer<typeof S.CriterionGradeResultSchema>;
export type PracticeSubmission = z.infer<typeof S.PracticeSubmissionSchema>;

export function defaultPracticeFormatForDomain(
  domainKind: DomainKind,
  itemKind: PracticeItemKind = "exercise",
): PracticeFormat {
  switch (domainKind) {
    case "computational":
      return "computational";
    case "mathematical":
      return "problem_set";
    case "conceptual_humanities":
      return itemKind === "project" ? "case_study" : "written_analysis";
    case "applied_creative":
      return "applied_creative";
    default:
      return assertNever(domainKind);
  }
}

export function tutorScopeKey(scope: TutorScope): string {
  switch (scope.kind) {
    case "overall":
      return "overall";
    case "skill":
      return `skill:${scope.skillId}`;
    default:
      return assertNever(scope);
  }
}
