import type { DatabaseSync } from "node:sqlite";
import {
  evaluateOralCheckAnswer,
  type FetchLike,
  generateOralCheckQuestion,
  type OralCheckCurriculumMeta,
  type OralCheckVerdictOutput,
  sumCostUsd,
  synthesizeOralCheckVerdict,
} from "@curricula/ai-byok";
import {
  AnswerOralCheckRequestSchema,
  createId,
  createNewFsrsCardFields,
  deriveOralCheckKind,
  extractClozeIndices,
  type Flashcard,
  type MasteryStatus,
  type OralCheckQuestionItem,
  type OralCheckRecord,
  type OralCheckSkillDelta,
  type OralCheckVerdict,
  type ProposedFlashcardDraft,
  type SkillNode,
  StartOralCheckRequestSchema,
  type TutorScope,
} from "@curricula/core";
import { Hono } from "hono";
import type { AppEnv } from "../auth/middleware.js";
import type { ServerConfig } from "../config.js";
import { insertEntity, withTransaction } from "../db/database.js";
import {
  abandonActiveOralChecks,
  type CurriculumRow,
  deleteOralCheck,
  getActiveOralCheck,
  getOralCheck,
  getSkill,
  insertOralCheck,
  listEdges,
  listMisconceptions,
  listOralChecks,
  listSkills,
  requireOwnedCurriculum,
  touchCurriculum,
  updateOralCheck,
} from "../db/repo.js";
import { BadRequestError, parseJsonBody } from "../errors.js";
import { buildRequestAiRouter } from "../services/ai-context.js";
import {
  applySignalToSkill,
  recordGradedMisconceptions,
  rederiveSkillStatus,
} from "../services/mastery-service.js";

export interface OralChecksRouteDeps {
  db: DatabaseSync;
  config: ServerConfig;
  aiFetch?: FetchLike | undefined;
  now: () => Date;
}

function parseScope(
  db: DatabaseSync,
  curId: string,
  scopeParam?: string,
  skillIdParam?: string,
): TutorScope {
  const kind = (scopeParam ?? "overall").trim();
  if (kind === "overall") return { kind: "overall" };
  if (kind === "skill") {
    const skillId = skillIdParam?.trim();
    if (!skillId) {
      throw new BadRequestError('Query parameter "skillId" is required when scope=skill.');
    }
    getSkill(db, curId, skillId);
    return { kind: "skill", skillId };
  }
  throw new BadRequestError(`Invalid scope "${kind}". Expected "overall" or "skill".`);
}

function buildCurriculumMeta(curRow: CurriculumRow): OralCheckCurriculumMeta {
  let assumedBackground: string[] = [];
  try {
    const parsed = JSON.parse(curRow.assumed_background_json) as unknown;
    if (Array.isArray(parsed)) {
      assumedBackground = parsed.filter((item): item is string => typeof item === "string");
    }
  } catch {
    assumedBackground = [];
  }
  return {
    title: curRow.title,
    goalPrompt: curRow.goal_prompt,
    domainKind: curRow.domain_kind,
    assumedBackground,
  };
}

function insertProposedFlashcard(
  db: DatabaseSync,
  curId: string,
  draft: ProposedFlashcardDraft | null,
  validSkillIds: ReadonlySet<string>,
  preferredSkillId: string | null,
  fallbackSkillId: string | null,
  misconceptionId: string | null,
  nowIso: string,
): Flashcard | null {
  if (!draft) return null;
  const cardSkillId =
    draft.skill_id && validSkillIds.has(draft.skill_id)
      ? draft.skill_id
      : preferredSkillId && validSkillIds.has(preferredSkillId)
        ? preferredSkillId
        : fallbackSkillId;
  if (!cardSkillId) return null;
  const card: Flashcard = {
    id: createId("crd"),
    curriculumId: curId,
    skillId: cardSkillId,
    noteGroupId: createId("not"),
    cardType: draft.card_type,
    status: "proposed",
    source: "misconception",
    proposalReason: draft.proposal_reason,
    misconceptionId,
    frontMd: draft.front_md,
    backMd: draft.back_md,
    explanationMd: draft.explanation_md,
    clozeIndex: draft.card_type === "cloze" ? (extractClozeIndices(draft.front_md)[0] ?? 1) : null,
    ...createNewFsrsCardFields(nowIso),
    buriedUntil: null,
    createdAt: nowIso,
  };
  insertEntity(db, "flashcards", card);
  return card;
}

function commitOralCheckCompletion(
  db: DatabaseSync,
  params: {
    curId: string;
    check: OralCheckRecord;
    answeredItems: OralCheckQuestionItem[];
    verdictResult: OralCheckVerdictOutput;
    addedCostUsd: number;
    nowIso: string;
    skills: readonly SkillNode[];
    extraTouchedSkillIds?: ReadonlySet<string>;
  },
): {
  check: OralCheckRecord;
  updatedSkills: SkillNode[];
} {
  const { curId, check, answeredItems, verdictResult, addedCostUsd, nowIso, skills } = params;
  const skillById = new Map(skills.map((s) => [s.id, s]));
  const updatedById = new Map<string, SkillNode>();
  const skillDeltas: OralCheckSkillDelta[] = [];

  for (const entry of verdictResult.skillScores) {
    const existingSkill = skillById.get(entry.skillId);
    if (!existingSkill || updatedById.has(entry.skillId)) continue;
    const updated = applySignalToSkill(
      db,
      curId,
      entry.skillId,
      { kind: "oral_check", checkKind: check.checkKind, score: entry.score },
      nowIso,
    );
    updatedById.set(entry.skillId, updated);
    const previousStatus: MasteryStatus =
      check.priorStatusBySkillId[entry.skillId] ?? existingSkill.status;
    skillDeltas.push({
      skillId: updated.id,
      skillTitle: updated.title,
      previousStatus,
      newStatus: updated.status,
      score: entry.score,
    });
  }

  for (const sid of params.extraTouchedSkillIds ?? []) {
    if (skillById.has(sid) && !updatedById.has(sid)) {
      updatedById.set(sid, rederiveSkillStatus(db, curId, sid));
    }
  }

  const verdict: OralCheckVerdict = {
    ...verdictResult.verdictBase,
    skillDeltas,
  };
  const completedCheck = updateOralCheck(db, {
    ...check,
    status: "completed",
    answeredCount: answeredItems.length,
    items: answeredItems,
    verdict,
    costUsd: sumCostUsd([check.costUsd, addedCostUsd]),
    updatedAt: nowIso,
    completedAt: nowIso,
  });
  touchCurriculum(db, curId, nowIso);
  return {
    check: completedCheck,
    updatedSkills: [...updatedById.values()],
  };
}

/**
 * Isolated Oral Check routes (Placement & Mastery Checks).
 * Strictly isolated from Study/Test chat history — never reads study conversation turns.
 */
export function createOralChecksRoutes(deps: OralChecksRouteDeps): Hono<AppEnv> {
  const { db, config, aiFetch, now } = deps;
  const router = new Hono<AppEnv>();

  router.get("/api/curricula/:id/oral-checks", (c) => {
    const curId = c.req.param("id");
    requireOwnedCurriculum(db, c.get("user").id, curId);
    const scope = parseScope(db, curId, c.req.query("scope"), c.req.query("skillId"));
    const allChecks = listOralChecks(db, curId, scope);
    const activeCheck = allChecks.find((chk) => chk.status === "in_progress") ?? null;
    const history = allChecks.filter((chk) => chk.status === "completed");
    const suggestedKind = deriveOralCheckKind(scope, listSkills(db, curId));
    return c.json({ activeCheck, history, suggestedKind });
  });

  router.post("/api/curricula/:id/oral-checks/start", async (c) => {
    const curId = c.req.param("id");
    const curRow = requireOwnedCurriculum(db, c.get("user").id, curId);
    const body = StartOralCheckRequestSchema.parse(await parseJsonBody(c));
    if (body.scope.kind === "skill") getSkill(db, curId, body.scope.skillId);

    const existing = getActiveOralCheck(db, curId, body.scope);
    if (existing && !body.restart) {
      return c.json({ check: existing, resumed: true, costUsd: 0 }, 200);
    }

    const nowIso = now().toISOString();
    const skills = listSkills(db, curId);
    if (skills.length === 0) {
      throw new BadRequestError("Curriculum has no skills to assess.");
    }
    const edges = listEdges(db, curId);
    const checkKind = body.checkKind ?? deriveOralCheckKind(body.scope, skills);
    const priorStatusBySkillId: Record<string, MasteryStatus> = Object.fromEntries(
      skills.map((s) => [s.id, s.status]),
    );

    const { router: aiRouter } = buildRequestAiRouter(c, db, config, nowIso, aiFetch);
    const q1 = await generateOralCheckQuestion(aiRouter, {
      curriculum: buildCurriculumMeta(curRow),
      scope: body.scope,
      checkKind,
      questionIndex: 0,
      totalQuestions: body.totalQuestions,
      skills,
      edges,
      priorItems: [],
    });

    const firstItem: OralCheckQuestionItem = {
      questionIndex: 0,
      questionMd: q1.questionMd,
      targetSkillId: q1.targetSkillId,
      criterionLabel: q1.criterionLabel,
      verification: q1.verification,
      answerMd: null,
      evaluation: null,
      proposedCardId: null,
      askedAt: nowIso,
      answeredAt: null,
    };

    const check = withTransaction(db, () => {
      if (body.restart) {
        abandonActiveOralChecks(db, curId, body.scope, nowIso);
      }
      const created = insertOralCheck(db, {
        curriculumId: curId,
        scope: body.scope,
        checkKind,
        status: "in_progress",
        totalQuestions: body.totalQuestions,
        answeredCount: 0,
        items: [firstItem],
        verdict: null,
        priorStatusBySkillId,
        costUsd: q1.costUsd,
        createdAt: nowIso,
        updatedAt: nowIso,
        completedAt: null,
      });
      touchCurriculum(db, curId, nowIso);
      return created;
    });

    return c.json({ check, resumed: false, costUsd: q1.costUsd }, 201);
  });

  router.post("/api/curricula/:id/oral-checks/:checkId/answer", async (c) => {
    const curId = c.req.param("id");
    const curRow = requireOwnedCurriculum(db, c.get("user").id, curId);
    const check = getOralCheck(db, curId, c.req.param("checkId"));
    const body = AnswerOralCheckRequestSchema.parse(await parseJsonBody(c));

    if (check.status !== "in_progress") {
      throw new BadRequestError("Oral check is not active.", "CHECK_NOT_ACTIVE");
    }
    const currentItem = check.items[check.answeredCount];
    if (!currentItem || currentItem.answeredAt !== null) {
      throw new BadRequestError(
        "No unanswered question is pending for this oral check.",
        "CHECK_NOT_ACTIVE",
      );
    }

    const nowIso = now().toISOString();
    const skills = listSkills(db, curId);
    const edges = listEdges(db, curId);
    const curriculumMeta = buildCurriculumMeta(curRow);
    const priorItems = check.items.slice(0, check.answeredCount);

    const { router: aiRouter } = buildRequestAiRouter(c, db, config, nowIso, aiFetch);
    const evalResult = await evaluateOralCheckAnswer(aiRouter, {
      curriculum: curriculumMeta,
      scope: check.scope,
      checkKind: check.checkKind,
      questionItem: {
        questionIndex: currentItem.questionIndex,
        questionMd: currentItem.questionMd,
        targetSkillId: currentItem.targetSkillId,
        criterionLabel: currentItem.criterionLabel,
      },
      answerMd: body.answer,
      skills,
      priorItems,
    });

    const answeredBase: OralCheckQuestionItem = {
      ...currentItem,
      targetSkillId: evalResult.evaluation.targetSkillId ?? currentItem.targetSkillId,
      criterionLabel: evalResult.evaluation.criterionLabel ?? currentItem.criterionLabel,
      answerMd: body.answer,
      evaluation: evalResult.evaluation,
      proposedCardId: null,
      answeredAt: nowIso,
    };

    const nextAnsweredCount = check.answeredCount + 1;
    const answeredItemsForAi = [...priorItems, answeredBase];
    const validSkillIds = new Set(skills.map((s) => s.id));
    const fallbackSkillId =
      check.scope.kind === "skill" ? check.scope.skillId : (skills[0]?.id ?? null);

    if (nextAnsweredCount < check.totalQuestions) {
      const nextQ = await generateOralCheckQuestion(aiRouter, {
        curriculum: curriculumMeta,
        scope: check.scope,
        checkKind: check.checkKind,
        questionIndex: nextAnsweredCount,
        totalQuestions: check.totalQuestions,
        skills,
        edges,
        priorItems: answeredItemsForAi,
      });
      const turnCostUsd = sumCostUsd([evalResult.costUsd, nextQ.costUsd]);
      const nextItem: OralCheckQuestionItem = {
        questionIndex: nextAnsweredCount,
        questionMd: nextQ.questionMd,
        targetSkillId: nextQ.targetSkillId,
        criterionLabel: nextQ.criterionLabel,
        verification: nextQ.verification,
        answerMd: null,
        evaluation: null,
        proposedCardId: null,
        askedAt: nowIso,
        answeredAt: null,
      };

      const committed = withTransaction(db, () => {
        const insertedMis = recordGradedMisconceptions(
          db,
          curId,
          validSkillIds,
          check.scope.kind === "skill" ? check.scope.skillId : evalResult.evaluation.targetSkillId,
          "tutor",
          evalResult.evaluation.newMisconceptions.map((m) => ({
            summary: m.summary,
            severity: m.severity,
            skillId: m.skillId,
            learnerQuote: m.learnerQuote ?? body.answer.slice(0, 300),
          })),
          nowIso,
        );
        const proposedCard = insertProposedFlashcard(
          db,
          curId,
          evalResult.evaluation.proposedFlashcard,
          validSkillIds,
          evalResult.evaluation.targetSkillId,
          fallbackSkillId,
          insertedMis[0]?.id ?? null,
          nowIso,
        );
        const touchedSkillIds = new Set<string>();
        for (const m of insertedMis) {
          if (m.skillId && validSkillIds.has(m.skillId)) touchedSkillIds.add(m.skillId);
        }
        const updatedSkills = [...touchedSkillIds].map((sid) =>
          rederiveSkillStatus(db, curId, sid),
        );
        const answeredItem: OralCheckQuestionItem = {
          ...answeredBase,
          proposedCardId: proposedCard?.id ?? null,
        };
        const updatedCheck = updateOralCheck(db, {
          ...check,
          answeredCount: nextAnsweredCount,
          items: [...priorItems, answeredItem, nextItem],
          costUsd: sumCostUsd([check.costUsd, turnCostUsd]),
          updatedAt: nowIso,
        });
        touchCurriculum(db, curId, nowIso);
        return {
          check: updatedCheck,
          completed: false as const,
          proposedCard,
          updatedSkills,
          activeMisconceptions: listMisconceptions(db, curId, true),
          costUsd: turnCostUsd,
        };
      });

      return c.json(committed);
    }

    const verdictResult = await synthesizeOralCheckVerdict(aiRouter, {
      curriculum: curriculumMeta,
      scope: check.scope,
      checkKind: check.checkKind,
      skills,
      edges,
      answeredItems: answeredItemsForAi,
    });
    const turnCostUsd = sumCostUsd([evalResult.costUsd, verdictResult.costUsd]);

    const committed = withTransaction(db, () => {
      const insertedMis = recordGradedMisconceptions(
        db,
        curId,
        validSkillIds,
        check.scope.kind === "skill" ? check.scope.skillId : evalResult.evaluation.targetSkillId,
        "tutor",
        evalResult.evaluation.newMisconceptions.map((m) => ({
          summary: m.summary,
          severity: m.severity,
          skillId: m.skillId,
          learnerQuote: m.learnerQuote ?? body.answer.slice(0, 300),
        })),
        nowIso,
      );
      const proposedCard = insertProposedFlashcard(
        db,
        curId,
        evalResult.evaluation.proposedFlashcard,
        validSkillIds,
        evalResult.evaluation.targetSkillId,
        fallbackSkillId,
        insertedMis[0]?.id ?? null,
        nowIso,
      );
      const extraTouchedSkillIds = new Set<string>();
      for (const m of insertedMis) {
        if (m.skillId && validSkillIds.has(m.skillId)) extraTouchedSkillIds.add(m.skillId);
      }
      const answeredItem: OralCheckQuestionItem = {
        ...answeredBase,
        proposedCardId: proposedCard?.id ?? null,
      };
      const finalized = commitOralCheckCompletion(db, {
        curId,
        check,
        answeredItems: [...priorItems, answeredItem],
        verdictResult,
        addedCostUsd: turnCostUsd,
        nowIso,
        skills,
        extraTouchedSkillIds,
      });
      return {
        check: finalized.check,
        completed: true as const,
        proposedCard,
        updatedSkills: finalized.updatedSkills,
        activeMisconceptions: listMisconceptions(db, curId, true),
        costUsd: turnCostUsd,
      };
    });

    return c.json(committed);
  });

  router.post("/api/curricula/:id/oral-checks/:checkId/finish", async (c) => {
    const curId = c.req.param("id");
    const curRow = requireOwnedCurriculum(db, c.get("user").id, curId);
    const check = getOralCheck(db, curId, c.req.param("checkId"));

    if (check.status !== "in_progress") {
      throw new BadRequestError("Oral check is not active.", "CHECK_NOT_ACTIVE");
    }
    if (check.answeredCount < 1) {
      throw new BadRequestError(
        "Answer at least one question before finishing the oral check.",
        "NO_ANSWERS_YET",
      );
    }

    const answeredItems = check.items.slice(0, check.answeredCount);
    if (answeredItems.length < 1) {
      throw new BadRequestError(
        "Answer at least one question before finishing the oral check.",
        "NO_ANSWERS_YET",
      );
    }

    const nowIso = now().toISOString();
    const skills = listSkills(db, curId);
    const edges = listEdges(db, curId);
    const { router: aiRouter } = buildRequestAiRouter(c, db, config, nowIso, aiFetch);

    const verdictResult = await synthesizeOralCheckVerdict(aiRouter, {
      curriculum: buildCurriculumMeta(curRow),
      scope: check.scope,
      checkKind: check.checkKind,
      skills,
      edges,
      answeredItems,
    });

    const committed = withTransaction(db, () => {
      const finalized = commitOralCheckCompletion(db, {
        curId,
        check,
        answeredItems,
        verdictResult,
        addedCostUsd: verdictResult.costUsd,
        nowIso,
        skills,
      });
      return {
        check: finalized.check,
        completed: true as const,
        updatedSkills: finalized.updatedSkills,
        activeMisconceptions: listMisconceptions(db, curId, true),
        costUsd: verdictResult.costUsd,
      };
    });

    return c.json(committed);
  });

  router.delete("/api/curricula/:id/oral-checks/:checkId", (c) => {
    const curId = c.req.param("id");
    requireOwnedCurriculum(db, c.get("user").id, curId);
    const check = getOralCheck(db, curId, c.req.param("checkId"));
    const nowIso = now().toISOString();
    withTransaction(db, () => {
      if (check.status === "in_progress" && c.req.query("hard") !== "true") {
        updateOralCheck(db, {
          ...check,
          status: "abandoned",
          updatedAt: nowIso,
        });
      } else {
        deleteOralCheck(db, curId, check.id);
      }
      touchCurriculum(db, curId, nowIso);
    });
    return c.json({ ok: true });
  });

  return router;
}
