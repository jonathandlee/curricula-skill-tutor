import type { DatabaseSync } from "node:sqlite";
import { type FetchLike, generatePracticeItem, gradePracticeSubmission } from "@curricula/ai-byok";
import {
  createId,
  GeneratePracticeRequestSchema,
  type PracticeItem,
  type PracticeSubmission,
  SubmitPracticeRequestSchema,
  serializeColabNotebook,
  slugify,
} from "@curricula/core";
import { Hono } from "hono";
import type { AppEnv } from "../auth/middleware.js";
import type { ServerConfig } from "../config.js";
import { insertEntity, queryAll, withTransaction } from "../db/database.js";
import {
  CODECS,
  getPracticeItem,
  getSkill,
  listMisconceptions,
  listSkills,
  requireOwnedCurriculum,
  touchCurriculum,
} from "../db/repo.js";
import { BadRequestError, parseJsonBody } from "../errors.js";
import { buildRequestAiRouter } from "../services/ai-context.js";
import {
  applySignalToSkill,
  recordGradedMisconceptions,
  rederiveSkillStatus,
} from "../services/mastery-service.js";

export interface PracticeRouteDeps {
  db: DatabaseSync;
  config: ServerConfig;
  aiFetch?: FetchLike | undefined;
  now: () => Date;
}

export function createPracticeRoutes(deps: PracticeRouteDeps): Hono<AppEnv> {
  const { db, config, aiFetch, now } = deps;
  const router = new Hono<AppEnv>();

  router.post("/api/curricula/:id/practice/generate", async (c) => {
    const curId = c.req.param("id");
    const curRow = requireOwnedCurriculum(db, c.get("user").id, curId);
    const body = GeneratePracticeRequestSchema.parse(await parseJsonBody(c));
    const nowIso = now().toISOString();

    const targetSkills = body.skillIds?.length
      ? body.skillIds.map((sid) => getSkill(db, curId, sid))
      : listSkills(db, curId);
    if (!targetSkills.length)
      throw new BadRequestError("Curriculum has no skills to generate practice for.");

    const existingTitles = queryAll<{ title: string }>(
      db,
      "SELECT title FROM practice_items WHERE curriculum_id=?",
      curId,
    ).map((r) => r.title);
    const { router: aiRouter } = buildRequestAiRouter(c, db, config, nowIso, aiFetch);
    const generated = await generatePracticeItem(aiRouter, {
      curriculumTitle: curRow.title,
      goalPrompt: curRow.goal_prompt,
      domainKind: curRow.domain_kind,
      itemKind: body.itemKind,
      skills: targetSkills,
      existingTitles,
    });

    const item: PracticeItem = {
      id: createId("prc"),
      curriculumId: curId,
      ...generated.item,
      createdAt: nowIso,
    };
    withTransaction(db, () => {
      insertEntity(db, "practice_items", item, CODECS.practice);
      touchCurriculum(db, curId, nowIso);
    });
    return c.json({ item, costUsd: generated.costUsd }, 201);
  });

  router.post("/api/curricula/:id/practice/:itemId/submit", async (c) => {
    const curId = c.req.param("id");
    const curRow = requireOwnedCurriculum(db, c.get("user").id, curId);
    const item = getPracticeItem(db, curId, c.req.param("itemId"));
    const body = SubmitPracticeRequestSchema.parse(await parseJsonBody(c));
    const nowIso = now().toISOString();

    const { router: aiRouter } = buildRequestAiRouter(c, db, config, nowIso, aiFetch);
    const graded = await gradePracticeSubmission(aiRouter, {
      curriculumTitle: curRow.title,
      domainKind: curRow.domain_kind,
      item,
      submissionText: body.submissionText,
    });

    const validSkillIds = new Set(listSkills(db, curId).map((s) => s.id));
    const committed = withTransaction(db, () => {
      const submission: PracticeSubmission = {
        id: createId("sub"),
        practiceItemId: item.id,
        submissionText: body.submissionText,
        ...graded.grade,
        createdAt: nowIso,
      };
      insertEntity(db, "practice_submissions", submission, CODECS.submission);
      const insertedMis = recordGradedMisconceptions(
        db,
        curId,
        validSkillIds,
        item.skillIds.find((sid) => validSkillIds.has(sid)) ?? null,
        "practice",
        graded.grade.misconceptions,
        nowIso,
      );
      const updatedSet = new Set<string>();
      const updatedSkills = item.skillIds
        .filter((sid) => validSkillIds.has(sid))
        .map((sid) => {
          updatedSet.add(sid);
          return applySignalToSkill(
            db,
            curId,
            sid,
            { kind: "practice_submission", itemKind: item.itemKind, score: graded.grade.score },
            nowIso,
          );
        });
      for (const m of insertedMis) {
        if (m.skillId && validSkillIds.has(m.skillId) && !updatedSet.has(m.skillId)) {
          updatedSet.add(m.skillId);
          updatedSkills.push(rederiveSkillStatus(db, curId, m.skillId));
        }
      }
      touchCurriculum(db, curId, nowIso);
      return {
        submission,
        updatedSkills,
        activeMisconceptions: listMisconceptions(db, curId, true),
        costUsd: graded.costUsd,
      };
    });
    return c.json(committed);
  });

  /** Returns clean nbformat 4.5 `.ipynb` ONLY for computational practice items; 400 otherwise (R10). */
  router.get("/api/curricula/:id/practice/:itemId/export.ipynb", (c) => {
    const curId = c.req.param("id");
    const curRow = requireOwnedCurriculum(db, c.get("user").id, curId);
    const item = getPracticeItem(db, curId, c.req.param("itemId"));
    return c.body(serializeColabNotebook(item, { curriculumTitle: curRow.title }), 200, {
      "Content-Type": "application/x-ipynb+json; charset=utf-8",
      "Content-Disposition": `attachment; filename="${slugify(item.title, 48)}.ipynb"`,
    });
  });

  return router;
}
