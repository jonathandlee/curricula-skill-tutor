import type { DatabaseSync } from "node:sqlite";
import { type FetchLike, generateReadingQuiz, gradeReadingQuiz } from "@curricula/ai-byok";
import {
  CreateReadingRequestSchema,
  createId,
  GenerateReadingQuizRequestSchema,
  GradeReadingQuizRequestSchema,
  type ReadingQuizRecord,
  type ReadingRecord,
  type ReadingSourceInput,
} from "@curricula/core";
import { Hono } from "hono";
import type { AppEnv } from "../auth/middleware.js";
import type { ServerConfig } from "../config.js";
import { execSql, insertEntity, selectEntityOrThrow, withTransaction } from "../db/database.js";
import {
  CODECS,
  getReading,
  getSkill,
  listMisconceptions,
  listSkills,
  requireOwnedCurriculum,
  touchCurriculum,
} from "../db/repo.js";
import { parseJsonBody } from "../errors.js";
import { buildRequestAiRouter } from "../services/ai-context.js";
import {
  applySignalToSkill,
  recordGradedMisconceptions,
  rederiveSkillStatus,
} from "../services/mastery-service.js";
import { fetchReadingFromSource, type ReadingFetchDeps } from "../services/reading-fetch.js";

export interface ReadingsRouteDeps {
  db: DatabaseSync;
  config: ServerConfig;
  aiFetch?: FetchLike | undefined;
  readingFetchDeps?: ReadingFetchDeps | undefined;
  now: () => Date;
}

const getQuiz = (db: DatabaseSync, readingId: string, quizId: string): ReadingQuizRecord =>
  selectEntityOrThrow(
    db,
    "SELECT * FROM reading_quizzes WHERE id=? AND reading_id=?",
    CODECS.quiz,
    "Reading quiz not found.",
    quizId,
    readingId,
  );

export function createReadingsRoutes(deps: ReadingsRouteDeps): Hono<AppEnv> {
  const { db, config, aiFetch, readingFetchDeps, now } = deps;
  const router = new Hono<AppEnv>();

  /** SSRF-safe & XSS-sanitized reading ingestion returning strictly application/json (R17). */
  router.post("/api/curricula/:id/readings", async (c) => {
    const curId = c.req.param("id");
    requireOwnedCurriculum(db, c.get("user").id, curId);
    const body = CreateReadingRequestSchema.parse(await parseJsonBody(c));
    const nowIso = now().toISOString();
    const skillIds = (body.skillIds ?? []).map((sid) => {
      getSkill(db, curId, sid);
      return sid;
    });
    const sourceInput: ReadingSourceInput =
      body.kind === "pasted_text"
        ? { kind: "pasted_text", title: body.title, content: body.content }
        : body.kind === "url"
          ? {
              kind: "url",
              url: body.url,
              ...(body.title !== undefined ? { title: body.title } : {}),
            }
          : body.kind === "arxiv"
            ? { kind: "arxiv", arxivIdOrUrl: body.arxivIdOrUrl }
            : { kind: "doi", doiOrUrl: body.doiOrUrl };

    const draft = await fetchReadingFromSource(sourceInput, readingFetchDeps);
    const reading: ReadingRecord = {
      id: createId("rdg"),
      curriculumId: curId,
      ...draft,
      skillIds,
      createdAt: nowIso,
    };
    withTransaction(db, () => {
      insertEntity(db, "readings", reading, CODECS.reading);
      touchCurriculum(db, curId, nowIso);
    });
    return c.json({ reading }, 201);
  });

  router.post("/api/curricula/:id/readings/:readingId/quiz", async (c) => {
    const curId = c.req.param("id");
    const curRow = requireOwnedCurriculum(db, c.get("user").id, curId);
    const reading = getReading(db, curId, c.req.param("readingId"));
    const body = GenerateReadingQuizRequestSchema.parse(await parseJsonBody(c, { optional: true }));
    const nowIso = now().toISOString();

    const { router: aiRouter } = buildRequestAiRouter(c, db, config, nowIso, aiFetch);
    const generated = await generateReadingQuiz(aiRouter, {
      curriculumTitle: curRow.title,
      domainKind: curRow.domain_kind,
      reading,
      skills: listSkills(db, curId),
      questionCount: body.questionCount,
    });

    const quiz: ReadingQuizRecord = {
      id: createId("qiz"),
      readingId: reading.id,
      status: "ready",
      questions: generated.questions,
      answers: null,
      grading: null,
      score: null,
      createdAt: nowIso,
      gradedAt: null,
    };
    withTransaction(db, () => {
      if (!reading.summaryMd.trim() && generated.summaryMd) {
        execSql(db, "UPDATE readings SET summary_md=? WHERE id=?", generated.summaryMd, reading.id);
      }
      insertEntity(db, "reading_quizzes", quiz, CODECS.quiz);
      touchCurriculum(db, curId, nowIso);
    });
    return c.json({ quiz, costUsd: generated.costUsd }, 201);
  });

  /** Persists reading quiz grading, misconceptions, and skill conceptual mastery updates (R20). */
  router.post("/api/curricula/:id/readings/:readingId/quiz/grade", async (c) => {
    const curId = c.req.param("id");
    const curRow = requireOwnedCurriculum(db, c.get("user").id, curId);
    const reading = getReading(db, curId, c.req.param("readingId"));
    const body = GradeReadingQuizRequestSchema.parse(await parseJsonBody(c));
    const quiz = getQuiz(db, reading.id, body.quizId);
    const nowIso = now().toISOString();

    const { router: aiRouter } = buildRequestAiRouter(c, db, config, nowIso, aiFetch);
    const graded = await gradeReadingQuiz(aiRouter, {
      curriculumTitle: curRow.title,
      domainKind: curRow.domain_kind,
      reading,
      questions: quiz.questions,
      answers: body.answers,
    });

    const validSkillIds = new Set(listSkills(db, curId).map((s) => s.id));
    const committed = withTransaction(db, () => {
      execSql(
        db,
        "UPDATE reading_quizzes SET status='graded', answers_json=?, grading_json=?, score=?, graded_at=? WHERE id=?",
        JSON.stringify(body.answers),
        JSON.stringify(graded.report),
        graded.report.overallScore,
        nowIso,
        quiz.id,
      );
      const insertedMis = recordGradedMisconceptions(
        db,
        curId,
        validSkillIds,
        reading.skillIds.find((sid) => validSkillIds.has(sid)) ?? null,
        "reading_quiz",
        graded.report.misconceptions,
        nowIso,
      );
      const gradeByQ = new Map(graded.report.questionGrades.map((g) => [g.questionId, g.score]));
      const scoresBySkill = new Map<string, number[]>();
      for (const q of quiz.questions) {
        if (q.skillId && validSkillIds.has(q.skillId)) {
          const list = scoresBySkill.get(q.skillId) ?? [];
          list.push(gradeByQ.get(q.id) ?? graded.report.overallScore);
          scoresBySkill.set(q.skillId, list);
        }
      }
      for (const sid of reading.skillIds) {
        if (validSkillIds.has(sid) && !scoresBySkill.has(sid))
          scoresBySkill.set(sid, [graded.report.overallScore]);
      }
      const updatedSkills = [...scoresBySkill.entries()].map(([sid, scores]) =>
        applySignalToSkill(
          db,
          curId,
          sid,
          { kind: "reading_quiz", score: scores.reduce((a, b) => a + b, 0) / scores.length },
          nowIso,
        ),
      );
      // Immediately re-derive mastery status for any extra skill hit by a logged misconception
      const rederived = new Set(scoresBySkill.keys());
      for (const m of insertedMis) {
        if (m.skillId && validSkillIds.has(m.skillId) && !rederived.has(m.skillId)) {
          rederived.add(m.skillId);
          updatedSkills.push(rederiveSkillStatus(db, curId, m.skillId));
        }
      }
      touchCurriculum(db, curId, nowIso);
      return {
        quiz: getQuiz(db, reading.id, quiz.id),
        updatedSkills,
        activeMisconceptions: listMisconceptions(db, curId, true),
        costUsd: graded.costUsd,
      };
    });
    return c.json(committed);
  });

  return router;
}
