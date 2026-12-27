import type { DatabaseSync } from "node:sqlite";
import { type FetchLike, planCurriculum } from "@curricula/ai-byok";
import {
  CreateCurriculumRequestSchema,
  classifyReadingInput,
  type DraftReading,
  PatchSkillRequestSchema,
  PlanCurriculumRequestSchema,
  RegenerateCurriculumRequestSchema,
  ResetCurriculumRequestSchema,
  ResetSkillRequestSchema,
} from "@curricula/core";
import { Hono } from "hono";
import type { AppEnv } from "../auth/middleware.js";
import type { ServerConfig } from "../config.js";
import { execSql, withTransaction } from "../db/database.js";
import {
  createCurriculumFromPlan,
  ensureStarterSeeded,
  getCurriculumDetail,
  getSkill,
  listCurricula,
  listMisconceptions,
  regenerateCurriculumFromPlan,
  requireOwnedCurriculum,
  resetCurriculumProgress,
  resetSkillProgress,
  touchCurriculum,
} from "../db/repo.js";
import { parseJsonBody } from "../errors.js";
import { buildRequestAiRouter } from "../services/ai-context.js";
import { rederiveSkillStatus, resolveMisconceptionById } from "../services/mastery-service.js";
import { fetchReadingFromSource, type ReadingFetchDeps } from "../services/reading-fetch.js";

export interface CurriculaRouteDeps {
  db: DatabaseSync;
  config: ServerConfig;
  aiFetch?: FetchLike | undefined;
  readingFetchDeps?: ReadingFetchDeps | undefined;
  now: () => Date;
}

export function createCurriculaRoutes(deps: CurriculaRouteDeps): Hono<AppEnv> {
  const { db, config, aiFetch, readingFetchDeps, now } = deps;
  const router = new Hono<AppEnv>();

  router.get("/api/curricula", (c) => {
    const userId = c.get("user").id;
    const nowIso = now().toISOString();
    ensureStarterSeeded(db, userId, nowIso);
    return c.json({ curricula: listCurricula(db, userId, nowIso) });
  });

  /** Stateless planner — writes ZERO database rows on success or failure (R13). */
  router.post("/api/curricula/plan", async (c) => {
    const body = PlanCurriculumRequestSchema.parse(await parseJsonBody(c));
    const nowIso = now().toISOString();
    let extractedReading: DraftReading | null = null;
    if (body.sourceUrl?.trim()) {
      extractedReading = await fetchReadingFromSource(
        classifyReadingInput(body.sourceUrl.trim(), "Source Reading"),
        readingFetchDeps,
      );
    } else if (body.sourceText?.trim()) {
      extractedReading = await fetchReadingFromSource({
        kind: "pasted_text",
        title: "Source Material",
        content: body.sourceText.trim(),
      });
    }
    const { router: aiRouter } = buildRequestAiRouter(c, db, config, nowIso, aiFetch);
    const planned = await planCurriculum(aiRouter, {
      goalPrompt: body.goalPrompt,
      sourceText: extractedReading?.contentMd,
      sourceTitle: extractedReading?.title,
      background: body.background,
      targetDepth: body.targetDepth,
    });
    if (extractedReading && planned.readingSummaryMd) {
      extractedReading = { ...extractedReading, summaryMd: planned.readingSummaryMd };
    }
    return c.json({ plan: planned.plan, extractedReading, costUsd: planned.costUsd });
  });

  /** Atomic single-transaction commit of curriculum, skills, edges, and optional reading (R13). */
  router.post("/api/curricula", async (c) => {
    const body = CreateCurriculumRequestSchema.parse(await parseJsonBody(c));
    const detail = createCurriculumFromPlan(
      db,
      c.get("user").id,
      body.plan,
      body.initialReading ?? null,
      now().toISOString(),
    );
    return c.json(detail, 201);
  });

  router.get("/api/curricula/:id", (c) =>
    c.json(getCurriculumDetail(db, c.get("user").id, c.req.param("id"), now().toISOString())),
  );

  router.post("/api/curricula/:id/reset", async (c) => {
    const body = ResetCurriculumRequestSchema.parse(await parseJsonBody(c, { optional: true }));
    const detail = resetCurriculumProgress(
      db,
      c.get("user").id,
      c.req.param("id"),
      body.flashcardsMode,
      now().toISOString(),
    );
    return c.json(detail);
  });

  router.post("/api/curricula/:id/regenerate", async (c) => {
    const body = RegenerateCurriculumRequestSchema.parse(await parseJsonBody(c));
    const detail = regenerateCurriculumFromPlan(
      db,
      c.get("user").id,
      c.req.param("id"),
      body.plan,
      body.initialReading ?? null,
      body.keepReadings,
      now().toISOString(),
    );
    return c.json(detail);
  });

  router.delete("/api/curricula/:id", (c) => {
    const userId = c.get("user").id;
    const curId = c.req.param("id");
    requireOwnedCurriculum(db, userId, curId);
    execSql(db, "DELETE FROM curricula WHERE id=? AND user_id=?", curId, userId);
    return c.json({ ok: true });
  });

  router.patch("/api/curricula/:id/skills/:skillId", async (c) => {
    const curId = c.req.param("id");
    const skillId = c.req.param("skillId");
    requireOwnedCurriculum(db, c.get("user").id, curId);
    const body = PatchSkillRequestSchema.parse(await parseJsonBody(c));
    const nowIso = now().toISOString();
    const result = withTransaction(db, () => {
      getSkill(db, curId, skillId);
      if (body.resolveMisconceptionId)
        resolveMisconceptionById(db, curId, body.resolveMisconceptionId, nowIso);
      const skill = rederiveSkillStatus(db, curId, skillId, body.claimedKnown);
      touchCurriculum(db, curId, nowIso);
      return { skill, misconceptions: listMisconceptions(db, curId) };
    });
    return c.json(result);
  });

  router.post("/api/curricula/:id/skills/:skillId/reset", async (c) => {
    const body = ResetSkillRequestSchema.parse(await parseJsonBody(c, { optional: true }));
    const detail = resetSkillProgress(
      db,
      c.get("user").id,
      c.req.param("id"),
      c.req.param("skillId"),
      body.flashcardsMode,
      now().toISOString(),
    );
    return c.json(detail);
  });

  return router;
}
