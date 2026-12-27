import { z } from "zod";

const UnitScore = z.number().min(0).max(1);
const NonEmpty = z.string().trim().min(1);

export const DomainKindSchema = z.enum([
  "computational",
  "mathematical",
  "conceptual_humanities",
  "applied_creative",
]);
export const TargetDepthSchema = z.enum(["foundations", "practical_mastery", "research_frontier"]);
export const ByokVendorSchema = z.enum(["anthropic", "gemini", "openrouter"]);
export const ModelRoleSchema = z.enum(["tutor", "critic", "generator"]);
export const ThemePreferenceSchema = z.enum(["light", "dark", "system"]);
export const EdgeStrengthSchema = z.enum(["hard", "soft"]);
export const TutorModeSchema = z.enum(["study", "test"]);
export const ExpertiseBandSchema = z.enum(["novice", "developing", "proficient"]);
export const MasteryStatusSchema = z.enum([
  "unassessed",
  "claimed_known",
  "novice",
  "developing",
  "proficient",
  "mastered",
  "rusty",
]);
export const MisconceptionSeveritySchema = z.enum(["low", "medium", "high"]);
export const MisconceptionSourceSchema = z.enum(["tutor", "reading_quiz", "practice"]);
export const MisconceptionStatusSchema = z.enum(["active", "resolved"]);
export const FlashcardTypeSchema = z.enum(["basic", "cloze"]);
export const FlashcardStatusSchema = z.enum(["proposed", "active", "suspended", "archived"]);
export const FlashcardSourceSchema = z.enum(["starter", "generated", "misconception", "manual"]);
export const FsrsStateNameSchema = z.enum(["New", "Learning", "Review", "Relearning"]);
export const FlashcardRatingSchema = z.union([
  z.literal(1),
  z.literal(2),
  z.literal(3),
  z.literal(4),
]);
export const ReadingSourceKindSchema = z.enum(["pasted_text", "url", "arxiv", "doi"]);
export const ReadingQuizStatusSchema = z.enum(["ready", "graded"]);
export const ReadingQuizQuestionKindSchema = z.enum(["mcq", "short_answer"]);
export const PracticeFormatSchema = z.enum([
  "computational",
  "written_analysis",
  "problem_set",
  "case_study",
  "applied_creative",
]);
export const PracticeItemKindSchema = z.enum(["exercise", "project", "exam"]);
export const TurnAssessmentOutcomeSchema = z.enum(["pass", "partial", "fail", "not_assessed"]);
export const PedagogicalMoveSchema = z.enum([
  "explain_and_check",
  "hint_and_retry",
  "probe_deeper",
  "synthesize_across_skills",
  "strict_exam_probe",
]);
export const VerificationStatusSchema = z.enum(["verified", "revised_and_verified", "flagged"]);
export const OralCheckKindSchema = z.enum(["placement", "mastery"]);
export const OralCheckStatusSchema = z.enum(["in_progress", "completed", "abandoned"]);
export const OralCheckOutcomeSchema = z.enum(["passed", "developing", "needs_foundation"]);
export const OralCheckBreakdownStatusSchema = z.enum(["pass", "partial", "gap"]);
export const OralCheckRecommendedActionSchema = z.enum(["study_gaps", "next_skill", "practice"]);

export const TutorScopeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("overall") }),
  z.object({ kind: z.literal("skill"), skillId: NonEmpty }),
]);

export const ReadingSourceInputSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("pasted_text"),
    title: NonEmpty.max(300),
    content: NonEmpty.max(200_000),
  }),
  z.object({
    kind: z.literal("url"),
    url: z.string().url().max(2048),
    title: NonEmpty.max(300).optional(),
  }),
  z.object({ kind: z.literal("arxiv"), arxivIdOrUrl: NonEmpty.max(512) }),
  z.object({ kind: z.literal("doi"), doiOrUrl: NonEmpty.max(512) }),
]);

export const MasterySignalSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("tutor_eval"),
    outcome: TurnAssessmentOutcomeSchema,
    demonstratedScore: UnitScore,
  }),
  z.object({ kind: z.literal("reading_quiz"), score: UnitScore }),
  z.object({
    kind: z.literal("practice_submission"),
    itemKind: PracticeItemKindSchema,
    score: UnitScore,
  }),
  z.object({ kind: z.literal("flashcard_recall"), recallReadiness: UnitScore.nullable() }),
  z.object({
    kind: z.literal("oral_check"),
    checkKind: OralCheckKindSchema,
    score: UnitScore,
  }),
]);

export const RoleRouteConfigSchema = z.object({
  provider: ByokVendorSchema,
  model: NonEmpty.max(120),
});
export const ModelRoutingPreferencesSchema = z.object({
  tutor: RoleRouteConfigSchema,
  critic: RoleRouteConfigSchema,
  generator: RoleRouteConfigSchema,
});
export const UserPreferencesSchema = z.object({
  theme: ThemePreferenceSchema,
  routes: ModelRoutingPreferencesSchema,
  fsrsRetention: z.number().min(0.7).max(0.98),
  dailyNewCards: z.number().int().min(1).max(100),
  updatedAt: NonEmpty,
});
export const UserProfileSchema = z.object({
  id: NonEmpty,
  username: NonEmpty,
  displayName: z.string().nullable(),
  avatarUrl: z.string().nullable(),
});

export const DraftSkillSpecSchema = z.object({
  slug: NonEmpty.max(80),
  title: NonEmpty.max(160),
  summary: NonEmpty.max(1000),
  masteryCriteria: z.array(NonEmpty.max(300)).min(1).max(10),
  keyTerms: z.array(NonEmpty.max(120)).max(20).default([]),
});
export const DraftEdgeSpecSchema = z.object({
  fromSlug: NonEmpty.max(80),
  toSlug: NonEmpty.max(80),
  strength: EdgeStrengthSchema.default("hard"),
});
export const DraftCurriculumPlanSchema = z.object({
  title: NonEmpty.max(160),
  slug: NonEmpty.max(80),
  goalPrompt: NonEmpty.max(4000),
  domainKind: DomainKindSchema,
  targetDepth: TargetDepthSchema.default("practical_mastery"),
  assumedBackground: z.array(NonEmpty.max(200)).max(15).default([]),
  skills: z.array(DraftSkillSpecSchema).min(2).max(20),
  edges: z.array(DraftEdgeSpecSchema).max(60),
});
export const DraftReadingSchema = z.object({
  sourceKind: ReadingSourceKindSchema,
  title: NonEmpty.max(300),
  authors: z.array(NonEmpty.max(120)).max(30).default([]),
  sourceUrl: z.string().url().nullable(),
  canonicalRef: z.string().nullable(),
  summaryMd: z.string().max(10_000).default(""),
  contentMd: NonEmpty.max(200_000),
});

export const SkillNodeSchema = z.object({
  id: NonEmpty,
  curriculumId: NonEmpty,
  slug: NonEmpty,
  title: NonEmpty,
  summary: z.string(),
  tier: z.number().int().min(0),
  masteryCriteria: z.array(z.string()),
  keyTerms: z.array(z.string()),
  introducedConcepts: z.array(z.string()),
  claimedKnown: z.boolean(),
  status: MasteryStatusSchema,
  expertiseBand: ExpertiseBandSchema,
  conceptualScore: UnitScore.nullable(),
  appliedScore: UnitScore.nullable(),
  recallScore: UnitScore.nullable(),
  confidence: UnitScore,
  evidenceCount: z.number().int().min(0),
  lastPracticedAt: z.string().nullable(),
});
export const SkillEdgeSchema = z.object({
  fromSkillId: NonEmpty,
  toSkillId: NonEmpty,
  strength: EdgeStrengthSchema,
});
export const CurriculumSummarySchema = z.object({
  id: NonEmpty,
  slug: NonEmpty,
  title: NonEmpty,
  goalPrompt: z.string(),
  domainKind: DomainKindSchema,
  targetDepth: TargetDepthSchema,
  assumedBackground: z.array(z.string()),
  skillCount: z.number().int().min(0),
  readySkillCount: z.number().int().min(0),
  dueCardCount: z.number().int().min(0),
  proposedCardCount: z.number().int().min(0),
  createdAt: NonEmpty,
  updatedAt: NonEmpty,
});
export const CardCountsSchema = z.object({
  total: z.number().int().min(0),
  due: z.number().int().min(0),
  proposed: z.number().int().min(0),
});

export const MisconceptionRecordSchema = z.object({
  id: NonEmpty,
  curriculumId: NonEmpty,
  skillId: z.string().nullable(),
  summary: NonEmpty,
  learnerQuote: z.string().nullable(),
  severity: MisconceptionSeveritySchema,
  source: MisconceptionSourceSchema,
  status: MisconceptionStatusSchema,
  createdAt: NonEmpty,
  resolvedAt: z.string().nullable(),
});
export const ProposedFlashcardDraftSchema = z.object({
  skill_id: z.string().nullable(),
  card_type: FlashcardTypeSchema,
  front_md: NonEmpty.max(2000),
  back_md: NonEmpty.max(2000),
  explanation_md: z.string().max(2000).nullable(),
  proposal_reason: NonEmpty.max(500),
});
export const NextTurnPlanSchema = z.object({
  pedagogical_move: PedagogicalMoveSchema,
  concepts_to_introduce_explicitly: z.array(z.string().max(120)).max(8).default([]),
  focus_objective: NonEmpty.max(500),
});
export const TurnEvaluationSchema = z.object({
  outcome: TurnAssessmentOutcomeSchema,
  demonstrated_score: UnitScore,
  walkthrough_requested: z.boolean().default(false),
  summary: NonEmpty.max(1000),
  new_misconceptions: z
    .array(
      z.object({
        summary: NonEmpty.max(500),
        learner_quote: z.string().max(500).nullable().default(null),
        severity: MisconceptionSeveritySchema,
        skill_id: z.string().nullable().default(null),
      }),
    )
    .max(5)
    .default([]),
  resolved_misconception_ids: z.array(NonEmpty).max(10).default([]),
  proposed_flashcard: ProposedFlashcardDraftSchema.nullable().default(null),
  concepts_now_introduced: z.array(z.string().max(120)).max(12).default([]),
  recommended_skill_id: z.string().nullable().default(null),
  next_turn_plan: NextTurnPlanSchema,
});
export const TurnVerificationChecksSchema = z.object({
  no_unintroduced_ambush: z.boolean(),
  question_well_formed_and_aligned: z.boolean(),
  no_self_spoil: z.boolean(),
  matches_expertise_and_mode: z.boolean(),
  matches_scope: z.boolean(),
  no_sycophancy: z.boolean(),
});
export const TurnVerificationMetaSchema = z.object({
  status: VerificationStatusSchema,
  tutor_provider: ByokVendorSchema,
  tutor_model: NonEmpty,
  critic_provider: ByokVendorSchema,
  critic_model: NonEmpty,
  cross_model: z.boolean(),
  checks: TurnVerificationChecksSchema,
  revision_applied: z.boolean(),
  issues_caught: z.array(z.string()),
  remaining_flags: z.array(z.string()),
});
export const TutorThreadSchema = z.object({
  id: NonEmpty,
  curriculumId: NonEmpty,
  scope: TutorScopeSchema,
  mode: TutorModeSchema,
  introducedConcepts: z.array(z.string()),
  createdAt: NonEmpty,
  updatedAt: NonEmpty,
});
export const TutorTurnSchema = z.object({
  id: NonEmpty,
  threadId: NonEmpty,
  turnIndex: z.number().int().min(0),
  role: z.enum(["user", "assistant"]),
  mode: TutorModeSchema,
  contentMd: z.string(),
  assessment: TurnEvaluationSchema.nullable(),
  verification: TurnVerificationMetaSchema.nullable(),
  recommendedSkillId: z.string().nullable(),
  proposedCardId: z.string().nullable(),
  costUsd: z.number().min(0),
  createdAt: NonEmpty,
});
export const OralCheckMisconceptionSchema = z.object({
  summary: NonEmpty.max(500),
  severity: MisconceptionSeveritySchema,
  skillId: z.string().nullable().default(null),
  learnerQuote: z.string().max(500).nullable().default(null),
});
export const OralCheckAnswerEvaluationSchema = z.object({
  outcome: z.enum(["pass", "partial", "fail"]),
  demonstratedScore: UnitScore,
  feedback: NonEmpty,
  targetSkillId: z.string().nullable(),
  criterionLabel: z.string().nullable(),
  newMisconceptions: z.array(OralCheckMisconceptionSchema).max(5).default([]),
  proposedFlashcard: ProposedFlashcardDraftSchema.nullable().default(null),
});
export const OralCheckQuestionItemSchema = z.object({
  questionIndex: z.number().int().min(0).max(5),
  questionMd: NonEmpty,
  targetSkillId: z.string().nullable(),
  criterionLabel: z.string().nullable(),
  verification: TurnVerificationMetaSchema,
  answerMd: z.string().nullable(),
  evaluation: OralCheckAnswerEvaluationSchema.nullable(),
  proposedCardId: z.string().nullable(),
  askedAt: NonEmpty,
  answeredAt: z.string().nullable(),
});
export const OralCheckBreakdownItemSchema = z.object({
  label: NonEmpty,
  skillId: z.string().nullable(),
  status: OralCheckBreakdownStatusSchema,
  note: NonEmpty,
});
export const OralCheckSkillDeltaSchema = z.object({
  skillId: NonEmpty,
  skillTitle: NonEmpty,
  previousStatus: MasteryStatusSchema,
  newStatus: MasteryStatusSchema,
  score: UnitScore,
});
export const OralCheckVerdictSchema = z.object({
  overallScore: UnitScore,
  outcome: OralCheckOutcomeSchema,
  headline: NonEmpty,
  summaryMd: NonEmpty,
  breakdown: z.array(OralCheckBreakdownItemSchema),
  skillDeltas: z.array(OralCheckSkillDeltaSchema),
  recommendedNextAction: OralCheckRecommendedActionSchema,
  recommendedSkillId: z.string().nullable(),
});
export const OralCheckRecordSchema = z.object({
  id: NonEmpty,
  curriculumId: NonEmpty,
  scope: TutorScopeSchema,
  checkKind: OralCheckKindSchema,
  status: OralCheckStatusSchema,
  totalQuestions: z.number().int().min(2).max(6),
  answeredCount: z.number().int().min(0).max(6),
  items: z.array(OralCheckQuestionItemSchema),
  verdict: OralCheckVerdictSchema.nullable(),
  priorStatusBySkillId: z.record(z.string(), MasteryStatusSchema),
  costUsd: z.number().min(0),
  createdAt: NonEmpty,
  updatedAt: NonEmpty,
  completedAt: z.string().nullable(),
});

export const FlashcardSchema = z.object({
  id: NonEmpty,
  curriculumId: NonEmpty,
  skillId: NonEmpty,
  noteGroupId: NonEmpty,
  cardType: FlashcardTypeSchema,
  status: FlashcardStatusSchema,
  source: FlashcardSourceSchema,
  proposalReason: z.string().nullable(),
  misconceptionId: z.string().nullable(),
  frontMd: NonEmpty,
  backMd: NonEmpty,
  explanationMd: z.string().nullable(),
  clozeIndex: z.number().int().min(1).nullable(),
  fsrsState: FsrsStateNameSchema,
  dueAt: NonEmpty,
  stability: z.number().min(0),
  difficulty: z.number().min(0),
  scheduledDays: z.number().int().min(0),
  learningSteps: z.number().int().min(0),
  reps: z.number().int().min(0),
  lapses: z.number().int().min(0),
  lastReviewAt: z.string().nullable(),
  buriedUntil: z.string().nullable(),
  createdAt: NonEmpty,
});
export const ReviewIntervalPreviewSchema = z.object({
  rating: FlashcardRatingSchema,
  dueAt: NonEmpty,
  scheduledDays: z.number().int().min(0),
  intervalMs: z.number().min(0),
  label: NonEmpty,
});
export const ReviewIntervalSetSchema = z.object({
  again: ReviewIntervalPreviewSchema,
  hard: ReviewIntervalPreviewSchema,
  good: ReviewIntervalPreviewSchema,
  easy: ReviewIntervalPreviewSchema,
});

const GradedMisconceptionSchema = z.object({
  summary: NonEmpty,
  severity: MisconceptionSeveritySchema,
  skillId: z.string().nullable(),
});

export const ReadingRecordSchema = z.object({
  id: NonEmpty,
  curriculumId: NonEmpty,
  sourceKind: ReadingSourceKindSchema,
  title: NonEmpty,
  authors: z.array(z.string()),
  sourceUrl: z.string().nullable(),
  canonicalRef: z.string().nullable(),
  skillIds: z.array(z.string()),
  summaryMd: z.string(),
  contentMd: z.string(),
  createdAt: NonEmpty,
});
export const ReadingQuizQuestionSchema = z.object({
  id: NonEmpty,
  kind: ReadingQuizQuestionKindSchema,
  promptMd: NonEmpty,
  options: z.array(NonEmpty).min(2).max(6).nullable(),
  referenceAnswer: NonEmpty,
  skillId: z.string().nullable(),
});
export const ReadingQuizQuestionGradeSchema = z.object({
  questionId: NonEmpty,
  correct: z.boolean(),
  score: UnitScore,
  feedbackMd: NonEmpty,
});
export const ReadingQuizGradeReportSchema = z.object({
  overallScore: UnitScore,
  summaryMd: NonEmpty,
  questionGrades: z.array(ReadingQuizQuestionGradeSchema).min(1),
  misconceptions: z.array(GradedMisconceptionSchema).default([]),
});
export const ReadingQuizRecordSchema = z.object({
  id: NonEmpty,
  readingId: NonEmpty,
  status: ReadingQuizStatusSchema,
  questions: z.array(ReadingQuizQuestionSchema),
  answers: z.record(z.string(), z.string()).nullable(),
  grading: ReadingQuizGradeReportSchema.nullable(),
  score: UnitScore.nullable(),
  createdAt: NonEmpty,
  gradedAt: z.string().nullable(),
});

export const PracticeRubricCriterionSchema = z.object({
  id: NonEmpty,
  title: NonEmpty,
  description: NonEmpty,
  weight: z.number().positive(),
});
export const ColabCellSpecSchema = z.object({
  id: NonEmpty,
  cellType: z.enum(["markdown", "code"]),
  source: z.string(),
});
export const PracticeItemSchema = z.object({
  id: NonEmpty,
  curriculumId: NonEmpty,
  itemKind: PracticeItemKindSchema,
  format: PracticeFormatSchema,
  title: NonEmpty,
  promptMd: NonEmpty,
  skillIds: z.array(z.string()),
  rubric: z.array(PracticeRubricCriterionSchema).min(1),
  starterCode: z.string().nullable(),
  colabCells: z.array(ColabCellSpecSchema).nullable(),
  estimatedMinutes: z.number().int().min(1).max(600),
  createdAt: NonEmpty,
});
export const CriterionGradeResultSchema = z.object({
  criterionId: NonEmpty,
  score: UnitScore,
  met: z.boolean(),
  feedbackMd: NonEmpty,
});
export const PracticeSubmissionSchema = z.object({
  id: NonEmpty,
  practiceItemId: NonEmpty,
  submissionText: NonEmpty,
  score: UnitScore,
  passed: z.boolean(),
  criterionResults: z.array(CriterionGradeResultSchema).min(1),
  feedbackMd: NonEmpty,
  misconceptions: z.array(GradedMisconceptionSchema).default([]),
  createdAt: NonEmpty,
});
export const CurriculumDetailSchema = z.object({
  curriculum: CurriculumSummarySchema,
  skills: z.array(SkillNodeSchema),
  edges: z.array(SkillEdgeSchema),
  misconceptions: z.array(MisconceptionRecordSchema),
  readings: z.array(ReadingRecordSchema),
  practiceItems: z.array(PracticeItemSchema),
  cardCounts: CardCountsSchema,
});

// Shared REST API request payloads
export const UpdatePreferencesRequestSchema = z.object({
  theme: ThemePreferenceSchema.optional(),
  routes: ModelRoutingPreferencesSchema.partial().optional(),
  fsrsRetention: z.number().min(0.7).max(0.98).optional(),
  dailyNewCards: z.number().int().min(1).max(100).optional(),
  fsrs_retention: z.number().min(0.7).max(0.98).optional(),
  daily_new_cards: z.number().int().min(1).max(100).optional(),
  apiKeys: z.partialRecord(ByokVendorSchema, z.string().nullable()).optional(),
});
export const PlanCurriculumRequestSchema = z.object({
  goalPrompt: NonEmpty.max(4000),
  sourceText: z.string().max(200_000).optional(),
  sourceUrl: NonEmpty.max(2048).optional(),
  background: z.array(NonEmpty.max(200)).max(15).optional(),
  targetDepth: TargetDepthSchema.optional(),
});
export const CreateCurriculumRequestSchema = z.object({
  plan: DraftCurriculumPlanSchema,
  initialReading: DraftReadingSchema.nullable().optional(),
});
export const ResetFlashcardsModeSchema = z.enum([
  "keep_and_reset_schedule",
  "keep_with_history",
  "delete",
]);
export const ResetCurriculumRequestSchema = z.object({
  flashcardsMode: ResetFlashcardsModeSchema.default("keep_and_reset_schedule"),
});
export const ResetSkillRequestSchema = z.object({
  flashcardsMode: ResetFlashcardsModeSchema.default("keep_and_reset_schedule"),
});
export const RegenerateCurriculumRequestSchema = z.object({
  plan: DraftCurriculumPlanSchema,
  initialReading: DraftReadingSchema.nullable().optional(),
  keepReadings: z.boolean().default(true),
});
export const PatchSkillRequestSchema = z.object({
  claimedKnown: z.boolean().optional(),
  resolveMisconceptionId: NonEmpty.optional(),
});
export const TutorTurnRequestSchema = z.object({
  scope: TutorScopeSchema,
  mode: TutorModeSchema,
  message: NonEmpty.max(8000).nullable(),
});
export const StartOralCheckRequestSchema = z.object({
  scope: TutorScopeSchema,
  totalQuestions: z.number().int().min(2).max(6).default(4),
  restart: z.boolean().optional(),
  checkKind: OralCheckKindSchema.optional(),
});
export const AnswerOralCheckRequestSchema = z.object({
  answer: NonEmpty.max(8000),
});
export const GenerateFlashcardsRequestSchema = z.object({
  skillIds: z.array(NonEmpty).max(20).optional(),
  countPerSkill: z.number().int().min(1).max(10).optional(),
});
export const CreateFlashcardRequestSchema = z.object({
  skillId: NonEmpty,
  cardType: FlashcardTypeSchema.default("basic"),
  frontMd: NonEmpty.max(2000),
  backMd: NonEmpty.max(2000),
  explanationMd: z.string().max(2000).nullable().optional(),
});
export const DraftFlashcardFromSelectionRequestSchema = z.object({
  selectedText: NonEmpty.max(600),
  contextMd: z.string().max(4000).optional(),
  skillId: NonEmpty.optional(),
  preferredCardType: FlashcardTypeSchema.optional(),
});
export const PatchFlashcardRequestSchema = z.object({
  status: z.enum(["active", "suspended", "archived"]).optional(),
  skillId: NonEmpty.optional(),
  frontMd: NonEmpty.max(2000).optional(),
  backMd: NonEmpty.max(2000).optional(),
  explanationMd: z.string().max(2000).nullable().optional(),
});
export const ReviewFlashcardRequestSchema = z.object({ rating: FlashcardRatingSchema });
export const CreateReadingRequestSchema = z.intersection(
  ReadingSourceInputSchema,
  z.object({ skillIds: z.array(NonEmpty).max(20).optional() }),
);
export const GenerateReadingQuizRequestSchema = z.object({
  questionCount: z.number().int().min(2).max(10).optional(),
});
export const GradeReadingQuizRequestSchema = z.object({
  quizId: NonEmpty,
  answers: z.record(z.string(), z.string()),
});
export const GeneratePracticeRequestSchema = z.object({
  itemKind: PracticeItemKindSchema,
  skillIds: z.array(NonEmpty).max(20).optional(),
});
export const SubmitPracticeRequestSchema = z.object({
  submissionText: NonEmpty.max(100_000),
});
