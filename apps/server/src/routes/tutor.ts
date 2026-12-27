import type { DatabaseSync } from "node:sqlite";
import { type FetchLike, runSocraticTurn } from "@curricula/ai-byok";
import {
  createId,
  createNewFsrsCardFields,
  extractClozeIndices,
  type Flashcard,
  type TutorScope,
  TutorTurnRequestSchema,
} from "@curricula/core";
import { Hono } from "hono";
import type { AppEnv } from "../auth/middleware.js";
import type { ServerConfig } from "../config.js";
import { execSql, insertEntity, withTransaction } from "../db/database.js";
import {
  clearTutorThread,
  getOrCreateTutorThread,
  getSkill,
  insertTutorTurn,
  listEdges,
  listMisconceptions,
  listSkills,
  listTutorTurns,
  requireOwnedCurriculum,
  touchCurriculum,
} from "../db/repo.js";
import { BadRequestError, parseJsonBody } from "../errors.js";
import { buildRequestAiRouter } from "../services/ai-context.js";
import {
  applySignalToSkill,
  mergeUniqueTerms,
  recordGradedMisconceptions,
  rederiveSkillStatus,
  resolveMisconceptionById,
} from "../services/mastery-service.js";

export interface TutorRouteDeps {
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
    if (!skillId)
      throw new BadRequestError('Query parameter "skillId" is required when scope=skill.');
    getSkill(db, curId, skillId);
    return { kind: "skill", skillId };
  }
  throw new BadRequestError(`Invalid scope "${kind}". Expected "overall" or "skill".`);
}

export function createTutorRoutes(deps: TutorRouteDeps): Hono<AppEnv> {
  const { db, config, aiFetch, now } = deps;
  const router = new Hono<AppEnv>();

  router.get("/api/curricula/:id/tutor/thread", (c) => {
    const curId = c.req.param("id");
    requireOwnedCurriculum(db, c.get("user").id, curId);
    const scope = parseScope(db, curId, c.req.query("scope"), c.req.query("skillId"));
    const thread = getOrCreateTutorThread(db, curId, scope, now().toISOString());
    return c.json({
      thread,
      turns: listTutorTurns(db, thread.id),
      activeMisconceptions: listMisconceptions(db, curId, true),
      skill: scope.kind === "skill" ? getSkill(db, curId, scope.skillId) : null,
    });
  });

  router.post("/api/curricula/:id/tutor/turn", async (c) => {
    const curId = c.req.param("id");
    const curRow = requireOwnedCurriculum(db, c.get("user").id, curId);
    const body = TutorTurnRequestSchema.parse(await parseJsonBody(c));
    if (body.message !== null && body.message.trim().length === 0) {
      throw new BadRequestError(
        "Tutor message must be a non-empty string or null.",
        "VALIDATION_ERROR",
      );
    }
    const nowIso = now().toISOString();
    if (body.scope.kind === "skill") getSkill(db, curId, body.scope.skillId);

    const thread = getOrCreateTutorThread(db, curId, body.scope, nowIso);
    const existingTurns = listTutorTurns(db, thread.id);
    const skills = listSkills(db, curId);
    const activeMis = listMisconceptions(db, curId, true);
    const trimmedMessage = body.message !== null ? body.message.trim() : null;
    const assumedBackground: string[] = (() => {
      try {
        return JSON.parse(curRow.assumed_background_json) as string[];
      } catch {
        return [];
      }
    })();

    const { router: aiRouter } = buildRequestAiRouter(c, db, config, nowIso, aiFetch);
    // Pass ONLY prior turns as `recentTurns` so `userMessage` is sent once and saved once (R03).
    const result = await runSocraticTurn(aiRouter, {
      curriculum: {
        title: curRow.title,
        goalPrompt: curRow.goal_prompt,
        domainKind: curRow.domain_kind,
        assumedBackground,
      },
      scope: body.scope,
      mode: body.mode,
      skills,
      edges: listEdges(db, curId),
      activeMisconceptions: activeMis,
      threadIntroducedConcepts: thread.introducedConcepts,
      recentTurns: existingTurns.slice(-6).map(({ role, contentMd }) => ({ role, contentMd })),
      userMessage: trimmedMessage,
    });

    const validSkillIds = new Set(skills.map((s) => s.id));
    const fallbackSkillId =
      body.scope.kind === "skill" ? body.scope.skillId : (skills[0]?.id ?? null);

    const committed = withTransaction(db, () => {
      const userTurn = trimmedMessage
        ? insertTutorTurn(db, {
            threadId: thread.id,
            role: "user",
            mode: body.mode,
            contentMd: trimmedMessage,
            assessment: null,
            verification: null,
            recommendedSkillId: null,
            proposedCardId: null,
            costUsd: 0,
            createdAt: nowIso,
          })
        : null;

      const touched = new Set<string>();
      let proposedCard: Flashcard | null = null;
      const ev = result.evaluation;
      if (ev) {
        for (const misId of ev.resolved_misconception_ids) {
          const prior = activeMis.find((m) => m.id === misId);
          if (resolveMisconceptionById(db, curId, misId, nowIso) && prior?.skillId)
            touched.add(prior.skillId);
        }
        const insertedMis = recordGradedMisconceptions(
          db,
          curId,
          validSkillIds,
          body.scope.kind === "skill" ? body.scope.skillId : null,
          "tutor",
          ev.new_misconceptions.map((m) => ({
            summary: m.summary,
            severity: m.severity,
            skillId: m.skill_id,
            learnerQuote: m.learner_quote ?? (trimmedMessage ? trimmedMessage.slice(0, 300) : null),
          })),
          nowIso,
        );
        for (const m of insertedMis) if (m.skillId) touched.add(m.skillId);

        const draft = ev.proposed_flashcard;
        const cardSkillId =
          draft?.skill_id && validSkillIds.has(draft.skill_id) ? draft.skill_id : fallbackSkillId;
        if (draft && cardSkillId) {
          proposedCard = {
            id: createId("crd"),
            curriculumId: curId,
            skillId: cardSkillId,
            noteGroupId: createId("not"),
            cardType: draft.card_type,
            status: "proposed",
            source: "misconception",
            proposalReason: draft.proposal_reason,
            misconceptionId: insertedMis[0]?.id ?? null,
            frontMd: draft.front_md,
            backMd: draft.back_md,
            explanationMd: draft.explanation_md,
            clozeIndex:
              draft.card_type === "cloze" ? (extractClozeIndices(draft.front_md)[0] ?? 1) : null,
            ...createNewFsrsCardFields(nowIso),
            buriedUntil: null,
            createdAt: nowIso,
          };
          insertEntity(db, "flashcards", proposedCard);
        }
      }

      const updatedSkill =
        body.scope.kind === "skill"
          ? ev
            ? applySignalToSkill(
                db,
                curId,
                body.scope.skillId,
                {
                  kind: "tutor_eval",
                  outcome: ev.outcome,
                  demonstratedScore: ev.demonstrated_score,
                },
                nowIso,
                result.introducedConceptsToAdd,
              )
            : rederiveSkillStatus(
                db,
                curId,
                body.scope.skillId,
                undefined,
                result.introducedConceptsToAdd,
              )
          : null;
      if (body.scope.kind === "skill") touched.delete(body.scope.skillId);
      for (const sid of touched) if (validSkillIds.has(sid)) rederiveSkillStatus(db, curId, sid);

      execSql(
        db,
        "UPDATE tutor_threads SET mode=?, introduced_concepts_json=?, updated_at=? WHERE id=?",
        body.mode,
        JSON.stringify(mergeUniqueTerms(thread.introducedConcepts, result.introducedConceptsToAdd)),
        nowIso,
        thread.id,
      );
      const assistantTurn = insertTutorTurn(db, {
        threadId: thread.id,
        role: "assistant",
        mode: body.mode,
        contentMd: result.replyMd,
        assessment: ev,
        verification: result.verification,
        recommendedSkillId: result.recommendedSkillId,
        proposedCardId: proposedCard?.id ?? null,
        costUsd: result.totalCostUsd,
        createdAt: nowIso,
      });
      touchCurriculum(db, curId, nowIso);
      return {
        userTurn,
        assistantTurn,
        updatedSkill,
        proposedCard,
        verification: result.verification,
        activeMisconceptions: listMisconceptions(db, curId, true),
        costUsd: result.totalCostUsd,
      };
    });

    return c.json(committed);
  });

  router.delete("/api/curricula/:id/tutor/thread", (c) => {
    const curId = c.req.param("id");
    requireOwnedCurriculum(db, c.get("user").id, curId);
    clearTutorThread(
      db,
      curId,
      parseScope(db, curId, c.req.query("scope"), c.req.query("skillId")),
      now().toISOString(),
    );
    return c.json({ ok: true });
  });

  return router;
}
