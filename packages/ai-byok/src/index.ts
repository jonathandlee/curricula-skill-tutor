export const AI_BYOK_VERSION = "0.2.0";

export {
  type NextTurnPlan,
  NextTurnPlanSchema,
  type ProposedFlashcardDraft,
  ProposedFlashcardDraftSchema,
  type TurnEvaluation,
  TurnEvaluationSchema,
  type TurnVerificationChecks,
  TurnVerificationChecksSchema,
  type TurnVerificationMeta,
  TurnVerificationMetaSchema,
  validateClozeSyntax,
  validateKatexSyntax,
} from "@curricula/core";

export * from "./catalog.js";
export * from "./json.js";
export * from "./pricing.js";
export * from "./prompts/curriculum.js";
export * from "./prompts/flashcards.js";
export * from "./prompts/practice.js";
export * from "./prompts/reading-quiz.js";
export * from "./providers/index.js";
export * from "./router.js";
export * from "./socratic/oral-check.js";
export * from "./socratic/pipeline.js";
export * from "./socratic/prompts.js";
export * from "./socratic/types.js";
export * from "./types.js";
