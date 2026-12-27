import {
  type DomainKind,
  type ExpertiseBand,
  type MasteryStatus,
  type MisconceptionSeverity,
  type TurnEvaluation,
  TurnVerificationChecksSchema,
  type TurnVerificationMeta,
  type TutorMode,
  type TutorScope,
} from "@curricula/core";
import { z } from "zod";

export const CriticVerdictSchema = z.object({
  approved: z.boolean(),
  checks: TurnVerificationChecksSchema,
  issues: z.array(z.string().trim().min(1).max(400)).max(10).default([]),
  revision_instructions: z.string().max(1500).default(""),
});

export type CriticVerdict = z.infer<typeof CriticVerdictSchema>;

export interface SocraticSkillSnapshot {
  id: string;
  title: string;
  summary: string;
  tier: number;
  status: MasteryStatus;
  expertiseBand: ExpertiseBand;
  masteryCriteria: string[];
  keyTerms: string[];
  introducedConcepts: string[];
}

export interface SocraticEdgeSnapshot {
  fromSkillId: string;
  toSkillId: string;
  strength: "hard" | "soft";
}

export interface SocraticMisconceptionSnapshot {
  id: string;
  skillId: string | null;
  summary: string;
  severity: MisconceptionSeverity;
}

export interface SocraticRecentTurn {
  role: "user" | "assistant";
  contentMd: string;
}

export interface SocraticTurnInput {
  curriculum: {
    title: string;
    goalPrompt: string;
    domainKind: DomainKind;
    assumedBackground: string[];
  };
  scope: TutorScope;
  mode: TutorMode;
  skills: SocraticSkillSnapshot[];
  edges: SocraticEdgeSnapshot[];
  activeMisconceptions: SocraticMisconceptionSnapshot[];
  threadIntroducedConcepts: string[];
  recentTurns: SocraticRecentTurn[];
  userMessage: string | null;
  signal?: AbortSignal | undefined;
}

export interface SocraticTurnOutput {
  replyMd: string;
  evaluation: TurnEvaluation | null;
  verification: TurnVerificationMeta;
  introducedConceptsToAdd: string[];
  recommendedSkillId: string | null;
  totalCostUsd: number;
}

export interface TurnContextPacket {
  curriculum: SocraticTurnInput["curriculum"];
  scope: TutorScope;
  mode: TutorMode;
  skills: SocraticSkillSnapshot[];
  focusedSkill: SocraticSkillSnapshot | null;
  prerequisiteSkills: SocraticSkillSnapshot[];
  downstreamSkills: SocraticSkillSnapshot[];
  expertiseBand: ExpertiseBand;
  activeMisconceptions: SocraticMisconceptionSnapshot[];
  introducedConcepts: string[];
  forbiddenDownstreamTerms: string[];
  recentTurns: SocraticRecentTurn[];
}
