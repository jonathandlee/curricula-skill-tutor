import type { DatabaseSync } from "node:sqlite";
import {
  draftFlashcardFromSelection,
  type FetchLike,
  generateFlashcards,
} from "@curricula/ai-byok";
import {
  buildStudyQueue,
  CreateFlashcardRequestSchema,
  computeSkillRecallReadiness,
  createId,
  createNewFsrsCardFields,
  DraftFlashcardFromSelectionRequestSchema,
  extractClozeIndices,
  type Flashcard,
  GenerateFlashcardsRequestSchema,
  nextUtcDayIso,
  PatchFlashcardRequestSchema,
  previewReviewIntervals,
  ReviewFlashcardRequestSchema,
  type ReviewIntervalSet,
  scheduleFsrsReview,
  validateClozeSyntax,
  validateKatexSyntax,
} from "@curricula/core";
import { Hono } from "hono";
import type { AppEnv } from "../auth/middleware.js";
import type { ServerConfig } from "../config.js";
import { execSql, insertEntity, withTransaction } from "../db/database.js";
import {
  getFlashcard,
  getOrInitUserPreferences,
  getSkill,
  listFlashcards,
  listMisconceptions,
  listSkills,
  requireOwnedCurriculum,
  touchCurriculum,
} from "../db/repo.js";
import { BadRequestError, parseJsonBody } from "../errors.js";
import { buildRequestAiRouter } from "../services/ai-context.js";
import { applySignalToSkill } from "../services/mastery-service.js";

export interface FlashcardsRouteDeps {
  db: DatabaseSync;
  config: ServerConfig;
  aiFetch?: FetchLike | undefined;
  now: () => Date;
}

function assertValidCardContent(
  cardType: "basic" | "cloze",
  frontMd: string,
  backMd: string,
  explanationMd: string | null,
): void {
  const katexErr = [
    ...validateKatexSyntax(frontMd),
    ...validateKatexSyntax(backMd),
    ...(explanationMd ? validateKatexSyntax(explanationMd) : []),
  ][0];
  if (katexErr)
    throw new BadRequestError(`Invalid LaTeX syntax: ${katexErr.message}`, "INVALID_KATEX");
  if (cardType === "cloze") {
    const clozeErr = validateClozeSyntax(frontMd, { requireAtLeastOne: true })[0];
    if (clozeErr) throw new BadRequestError(`Invalid cloze syntax: ${clozeErr}`, "INVALID_CLOZE");
  }
}

export function createFlashcardsRoutes(deps: FlashcardsRouteDeps): Hono<AppEnv> {
  const { db, config, aiFetch, now } = deps;
  const router = new Hono<AppEnv>();

  router.get("/api/curricula/:id/flashcards", (c) => {
    const curId = c.req.param("id");
    const userId = c.get("user").id;
    requireOwnedCurriculum(db, userId, curId);
    const skillId = c.req.query("skillId")?.trim() || undefined;
    if (skillId) getSkill(db, curId, skillId);

    const nowIso = now().toISOString();
    const { preferences } = getOrInitUserPreferences(db, userId, nowIso);
    const all = listFlashcards(db, curId, skillId);
    const queue = buildStudyQueue(all, nowIso, {
      skillId,
      dailyNewLimit: preferences.dailyNewCards,
      skillTierById: Object.fromEntries(listSkills(db, curId).map((s) => [s.id, s.tier])),
    });
    const intervalsByCardId: Record<string, ReviewIntervalSet> = {};
    for (const card of all) {
      if (card.status === "active") {
        intervalsByCardId[card.id] = previewReviewIntervals(
          card,
          nowIso,
          preferences.fsrsRetention,
        );
      }
    }
    return c.json({
      proposed: all.filter((card) => card.status === "proposed"),
      due: queue.due,
      all,
      intervalsByCardId,
    });
  });

  router.post("/api/curricula/:id/flashcards", async (c) => {
    const curId = c.req.param("id");
    requireOwnedCurriculum(db, c.get("user").id, curId);
    const body = CreateFlashcardRequestSchema.parse(await parseJsonBody(c));
    getSkill(db, curId, body.skillId);

    const explanationMd = body.explanationMd?.trim() || null;
    assertValidCardContent(body.cardType, body.frontMd, body.backMd, explanationMd);

    const nowIso = now().toISOString();
    const newFsrs = createNewFsrsCardFields(nowIso);
    const cards = withTransaction(db, () => {
      const noteGroupId = createId("not");
      const indices = body.cardType === "cloze" ? extractClozeIndices(body.frontMd) : [];
      const slots: Array<number | null> =
        body.cardType === "cloze" ? (indices.length ? indices : [1]) : [null];
      const created: Flashcard[] = [];
      for (const clozeIndex of slots) {
        const card: Flashcard = {
          id: createId("crd"),
          curriculumId: curId,
          skillId: body.skillId,
          noteGroupId,
          cardType: body.cardType,
          status: "active",
          source: "manual",
          proposalReason: null,
          misconceptionId: null,
          frontMd: body.frontMd,
          backMd: body.backMd,
          explanationMd,
          clozeIndex,
          ...newFsrs,
          buriedUntil: null,
          createdAt: nowIso,
        };
        insertEntity(db, "flashcards", card);
        created.push(card);
      }
      touchCurriculum(db, curId, nowIso);
      return created;
    });
    return c.json({ card: cards[0], cards }, 201);
  });

  router.post("/api/curricula/:id/flashcards/draft", async (c) => {
    const curId = c.req.param("id");
    const curRow = requireOwnedCurriculum(db, c.get("user").id, curId);
    const body = DraftFlashcardFromSelectionRequestSchema.parse(await parseJsonBody(c));
    if (body.skillId) getSkill(db, curId, body.skillId);

    const skills = listSkills(db, curId);
    if (!skills.length) {
      throw new BadRequestError("Curriculum has no skills to draft a flashcard for.");
    }
    const nowIso = now().toISOString();
    const { router: aiRouter } = buildRequestAiRouter(c, db, config, nowIso, aiFetch);
    const result = await draftFlashcardFromSelection(aiRouter, {
      curriculumTitle: curRow.title,
      goalPrompt: curRow.goal_prompt,
      domainKind: curRow.domain_kind,
      skills,
      selectedText: body.selectedText,
      contextMd: body.contextMd,
      preferredSkillId: body.skillId,
      preferredCardType: body.preferredCardType,
      existingCardFronts: listFlashcards(db, curId).map((card) => card.frontMd),
    });
    return c.json(result);
  });

  router.post("/api/curricula/:id/flashcards/generate", async (c) => {
    const curId = c.req.param("id");
    const curRow = requireOwnedCurriculum(db, c.get("user").id, curId);
    const body = GenerateFlashcardsRequestSchema.parse(await parseJsonBody(c, { optional: true }));
    const nowIso = now().toISOString();

    const targetSkills = body.skillIds?.length
      ? body.skillIds.map((sid) => getSkill(db, curId, sid))
      : listSkills(db, curId);
    if (!targetSkills.length)
      throw new BadRequestError("Curriculum has no skills to generate flashcards for.");

    const { router: aiRouter } = buildRequestAiRouter(c, db, config, nowIso, aiFetch);
    const generated = await generateFlashcards(aiRouter, {
      curriculumTitle: curRow.title,
      goalPrompt: curRow.goal_prompt,
      domainKind: curRow.domain_kind,
      skills: targetSkills,
      existingCardFronts: listFlashcards(db, curId).map((card) => card.frontMd),
      activeMisconceptions: listMisconceptions(db, curId, true),
      countPerSkill: body.countPerSkill,
    });

    const newFsrs = createNewFsrsCardFields(nowIso);
    const cards = withTransaction(db, () => {
      const created: Flashcard[] = [];
      for (const draft of generated.cards) {
        const noteGroupId = createId("not");
        const indices = draft.cardType === "cloze" ? extractClozeIndices(draft.frontMd) : [];
        const slots: Array<number | null> =
          draft.cardType === "cloze" ? (indices.length ? indices : [1]) : [null];
        for (const clozeIndex of slots) {
          const card: Flashcard = {
            id: createId("crd"),
            curriculumId: curId,
            skillId: draft.skillId,
            noteGroupId,
            cardType: draft.cardType,
            status: "active",
            source: "generated",
            proposalReason: null,
            misconceptionId: null,
            frontMd: draft.frontMd,
            backMd: draft.backMd,
            explanationMd: draft.explanationMd,
            clozeIndex,
            ...newFsrs,
            buriedUntil: null,
            createdAt: nowIso,
          };
          insertEntity(db, "flashcards", card);
          created.push(card);
        }
      }
      touchCurriculum(db, curId, nowIso);
      return created;
    });
    return c.json({ cards, costUsd: generated.costUsd }, 201);
  });

  router.patch("/api/curricula/:id/flashcards/:cardId", async (c) => {
    const curId = c.req.param("id");
    const cardId = c.req.param("cardId");
    requireOwnedCurriculum(db, c.get("user").id, curId);
    const existing = getFlashcard(db, curId, cardId);
    const body = PatchFlashcardRequestSchema.parse(await parseJsonBody(c));
    if (body.skillId) getSkill(db, curId, body.skillId);

    const nextFront = body.frontMd ?? existing.frontMd;
    const nextBack = body.backMd ?? existing.backMd;
    const nextExpl = body.explanationMd !== undefined ? body.explanationMd : existing.explanationMd;
    if (
      body.frontMd !== undefined ||
      body.backMd !== undefined ||
      body.explanationMd !== undefined
    ) {
      assertValidCardContent(existing.cardType, nextFront, nextBack, nextExpl);
    }

    const entries = (
      [
        ["status", body.status],
        ["skill_id", body.skillId],
        ["front_md", body.frontMd],
        ["back_md", body.backMd],
        ["explanation_md", body.explanationMd],
      ] as const
    ).filter(([, v]) => v !== undefined);
    withTransaction(db, () => {
      if (entries.length) {
        execSql(
          db,
          `UPDATE flashcards SET ${entries.map(([k]) => `${k}=?`).join(", ")} WHERE id=?`,
          ...entries.map(([, v]) => v ?? null),
          cardId,
        );
      }
      touchCurriculum(db, curId, now().toISOString());
    });
    return c.json({ card: getFlashcard(db, curId, cardId) });
  });

  /** FSRS v6 review — updates ONLY FSRS & `recallScore`, NEVER wipes conceptual/applied (R06). */
  router.post("/api/curricula/:id/flashcards/:cardId/review", async (c) => {
    const curId = c.req.param("id");
    const cardId = c.req.param("cardId");
    const userId = c.get("user").id;
    requireOwnedCurriculum(db, userId, curId);
    const card = getFlashcard(db, curId, cardId);
    if (card.status !== "active")
      throw new BadRequestError(
        `Cannot review flashcard in "${card.status}" status.`,
        "CARD_NOT_ACTIVE",
      );

    const body = ReviewFlashcardRequestSchema.parse(await parseJsonBody(c));
    const nowIso = now().toISOString();
    const retention = getOrInitUserPreferences(db, userId, nowIso).preferences.fsrsRetention;

    const result = withTransaction(db, () => {
      const f = scheduleFsrsReview(card, body.rating, nowIso, retention);
      execSql(
        db,
        "UPDATE flashcards SET fsrs_state=?, due_at=?, stability=?, difficulty=?, scheduled_days=?, learning_steps=?, reps=?, lapses=?, last_review_at=?, buried_until=NULL WHERE id=?",
        f.fsrsState,
        f.dueAt,
        f.stability,
        f.difficulty,
        f.scheduledDays,
        f.learningSteps,
        f.reps,
        f.lapses,
        f.lastReviewAt,
        card.id,
      );
      execSql(
        db,
        "UPDATE flashcards SET buried_until=? WHERE curriculum_id=? AND note_group_id=? AND id!=? AND status='active'",
        nextUtcDayIso(nowIso),
        curId,
        card.noteGroupId,
        card.id,
      );
      const recallReadiness = computeSkillRecallReadiness(
        listFlashcards(db, curId, card.skillId),
        nowIso,
        retention,
      );
      const updatedSkill = applySignalToSkill(
        db,
        curId,
        card.skillId,
        { kind: "flashcard_recall", recallReadiness },
        nowIso,
      );
      touchCurriculum(db, curId, nowIso);
      const updatedCard = getFlashcard(db, curId, card.id);
      return {
        card: updatedCard,
        updatedSkill,
        nextIntervals: previewReviewIntervals(updatedCard, nowIso, retention),
      };
    });
    return c.json(result);
  });

  return router;
}
