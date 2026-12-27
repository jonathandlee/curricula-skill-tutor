import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import {
  createId,
  type Flashcard,
  type MisconceptionRecord,
  type OralCheckKind,
  type OralCheckRecord,
  OralCheckRecordSchema,
  type SkillNode,
} from "@curricula/core";
import { afterEach, describe, expect, it } from "vitest";
import { createSession, SESSION_COOKIE_NAME } from "../src/auth/discord.js";
import { openDatabase, queryAll, queryOne } from "../src/db/database.js";
import {
  abandonActiveOralChecks,
  DEFAULT_MODEL_ROUTES,
  deleteOralCheck,
  getActiveOralCheck,
  getOralCheck,
  insertOralCheck,
  listOralChecks,
  updateOralCheck,
  upsertUser,
} from "../src/db/repo.js";
import { applySchema, CURRENT_SCHEMA_VERSION, SCHEMA_V1_SQL } from "../src/db/schema.js";
import { NotFoundError } from "../src/errors.js";
import {
  createMockAiFetch,
  createTempDbPath,
  type RecordedAiCall,
  startLiveServer,
  type TestServerHarness,
} from "./helpers.js";

const servers: TestServerHarness[] = [];
const tempDirs: string[] = [];

afterEach(async () => {
  while (servers.length > 0) await servers.pop()?.close();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

const CRITIC_OK = JSON.stringify({
  approved: true,
  checks: {
    no_unintroduced_ambush: true,
    question_well_formed_and_aligned: true,
    no_self_spoil: true,
    matches_expertise_and_mode: true,
    matches_scope: true,
    no_sycophancy: true,
  },
  issues: [],
  revision_instructions: "",
});

const AI_HEADERS = {
  "Content-Type": "application/json",
  "X-Anthropic-Key": "sk-ant-oral-check-test-111111",
  "X-Gemini-Key": "AIzaSyOralCheckTestKey222222222",
};

function getSystemText(call: RecordedAiCall): string {
  if (typeof call.body.system === "string") return call.body.system;
  if (call.body.system !== undefined) return JSON.stringify(call.body.system);
  if (call.body.systemInstruction !== undefined) return JSON.stringify(call.body.systemInstruction);
  return "";
}

describe("SQLite v1 -> v2 migration (oral_checks) & repo CRUD", () => {
  it("upgrades an existing v1 database to v2 cleanly without touching any existing v1 user data", () => {
    const { tmpDir, dbPath } = createTempDbPath();
    tempDirs.push(tmpDir);

    const nowIso = "2026-12-19T05:00:00.000Z";

    // 1. Seed a genuine v1 SQLite database mimicking live production data
    const v1Db = new DatabaseSync(dbPath);
    v1Db.exec("PRAGMA foreign_keys = ON;");
    v1Db.exec(SCHEMA_V1_SQL);
    v1Db.exec("PRAGMA user_version = 1;");

    const userId = "usr_live_001";
    const curId = "cur_live_001";
    const sk1Id = "sk_live_001";
    const sk2Id = "sk_live_002";
    const thrId = "thr_live_001";
    const trn1Id = "trn_live_001";
    const trn2Id = "trn_live_002";
    const misId = "mis_live_001";
    const crdId = "crd_live_001";

    v1Db
      .prepare(
        "INSERT INTO users (id, username, display_name, avatar_url, has_seeded_starter, created_at, last_seen_at) VALUES (?,?,?,?,1,?,?)",
      )
      .run(userId, "learner", "Alice", null, nowIso, nowIso);
    v1Db
      .prepare(
        "INSERT INTO user_preferences (user_id, theme, routes_json, fsrs_retention, daily_new_cards, encrypted_keys_json, key_hints_json, updated_at) VALUES (?,?,?,?,?,?,?,?)",
      )
      .run(
        userId,
        "dark",
        JSON.stringify(DEFAULT_MODEL_ROUTES),
        0.92,
        20,
        '{"iv":"abc","tag":"def","ct":"ghi"}',
        '{"anthropic":"sk-ant-...1234"}',
        nowIso,
      );
    v1Db
      .prepare(
        "INSERT INTO curricula (id, user_id, slug, title, goal_prompt, domain_kind, target_depth, assumed_background_json, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
      )
      .run(
        curId,
        userId,
        "causal-inference",
        "Causal Inference",
        "Master structural causal models and do-calculus",
        "mathematical",
        "practical_mastery",
        JSON.stringify(["probability"]),
        nowIso,
        nowIso,
      );
    v1Db
      .prepare(
        "INSERT INTO skills (id, curriculum_id, slug, title, summary, tier, mastery_criteria_json, key_terms_json, introduced_concepts_json, claimed_known, status, expertise_band, conceptual_score, applied_score, recall_score, confidence, evidence_count, last_practiced_at) VALUES (?,?,?,?,?,?,?,?,?,0,?,?,?,NULL,NULL,?,?,?)",
      )
      .run(
        sk1Id,
        curId,
        "dags-dsep",
        "DAGs & d-Separation",
        "Identify open and blocked paths in causal graphs.",
        0,
        JSON.stringify(["Explain collider bias", "Apply d-separation"]),
        JSON.stringify(["collider", "d-separation"]),
        JSON.stringify(["collider"]),
        "developing",
        "developing",
        0.62,
        0.4,
        2,
        nowIso,
      );
    v1Db
      .prepare(
        "INSERT INTO skills (id, curriculum_id, slug, title, summary, tier, mastery_criteria_json, key_terms_json, introduced_concepts_json, claimed_known, status, expertise_band, conceptual_score, applied_score, recall_score, confidence, evidence_count, last_practiced_at) VALUES (?,?,?,?,?,?,?,?,?,0,'unassessed','novice',NULL,NULL,NULL,0,0,NULL)",
      )
      .run(
        sk2Id,
        curId,
        "backdoor-criterion",
        "Backdoor Criterion",
        "Select valid adjustment sets.",
        1,
        JSON.stringify(["Identify valid backdoor adjustment sets"]),
        JSON.stringify(["backdoor path", "confounder"]),
        JSON.stringify([]),
      );
    v1Db
      .prepare(
        "INSERT INTO skill_edges (curriculum_id, from_skill_id, to_skill_id, strength) VALUES (?,?,?,'hard')",
      )
      .run(curId, sk1Id, sk2Id);
    v1Db
      .prepare(
        "INSERT INTO tutor_threads (id, curriculum_id, scope_kind, skill_id, scope_key, mode, introduced_concepts_json, created_at, updated_at) VALUES (?,?,'skill',?,?,'study',?,?,?)",
      )
      .run(thrId, curId, sk1Id, `skill:${sk1Id}`, JSON.stringify(["collider"]), nowIso, nowIso);
    v1Db
      .prepare(
        "INSERT INTO tutor_turns (id, thread_id, turn_index, role, mode, content_md, assessment_json, verification_json, recommended_skill_id, proposed_card_id, cost_usd, created_at) VALUES (?,?,0,'user','study',?,NULL,NULL,NULL,NULL,0,?)",
      )
      .run(trn1Id, thrId, "Conditioning on a collider blocks the path, right?", nowIso);
    v1Db
      .prepare(
        "INSERT INTO tutor_turns (id, thread_id, turn_index, role, mode, content_md, assessment_json, verification_json, recommended_skill_id, proposed_card_id, cost_usd, created_at) VALUES (?,?,1,'assistant','study',?,NULL,NULL,NULL,NULL,0.002,?)",
      )
      .run(trn2Id, thrId, "Actually conditioning on a collider opens the path!", nowIso);
    v1Db
      .prepare(
        "INSERT INTO misconceptions (id, curriculum_id, skill_id, summary, learner_quote, severity, source, status, created_at, resolved_at) VALUES (?,?,?,?,?,'high','tutor','active',?,NULL)",
      )
      .run(
        misId,
        curId,
        sk1Id,
        "Believes conditioning on a collider blocks a path",
        "Conditioning on a collider blocks the path, right?",
        nowIso,
      );
    v1Db
      .prepare(
        "INSERT INTO flashcards (id, curriculum_id, skill_id, note_group_id, card_type, status, source, proposal_reason, misconception_id, front_md, back_md, explanation_md, cloze_index, fsrs_state, due_at, stability, difficulty, scheduled_days, learning_steps, reps, lapses, last_review_at, buried_until, created_at) VALUES (?,?,?,'not_live_001','basic','active','manual',NULL,NULL,?,?,NULL,NULL,'New',?,0,0,0,0,0,0,NULL,NULL,?)",
      )
      .run(
        crdId,
        curId,
        sk1Id,
        "What happens when you condition on a collider?",
        "It opens the path between its parents.",
        nowIso,
        nowIso,
      );

    // Pre-migration assertions
    const vBefore = queryOne<{ user_version: number }>(v1Db, "PRAGMA user_version");
    expect(Number(vBefore?.user_version)).toBe(1);
    const tableBefore = queryOne<{ name: string }>(
      v1Db,
      "SELECT name FROM sqlite_master WHERE type='table' AND name='oral_checks'",
    );
    expect(tableBefore).toBeNull();
    v1Db.close();

    // 2. Open with production openDatabase() -> must run v1 -> v2 migration atomically
    const db = openDatabase(dbPath);
    try {
      const vAfter = queryOne<{ user_version: number }>(db, "PRAGMA user_version");
      expect(Number(vAfter?.user_version)).toBe(CURRENT_SCHEMA_VERSION);
      expect(CURRENT_SCHEMA_VERSION).toBe(2);

      const tableAfter = queryOne<{ name: string }>(
        db,
        "SELECT name FROM sqlite_master WHERE type='table' AND name='oral_checks'",
      );
      expect(tableAfter?.name).toBe("oral_checks");

      const indexAfter = queryOne<{ name: string }>(
        db,
        "SELECT name FROM sqlite_master WHERE type='index' AND name='idx_oral_checks_scope'",
      );
      expect(indexAfter?.name).toBe("idx_oral_checks_scope");

      // 3. Verify 100% of v1 rows survived completely untouched
      expect(
        queryOne<{ username: string }>(db, "SELECT username FROM users WHERE id=?", userId),
      ).toEqual({ username: "learner" });
      expect(
        queryOne<{ theme: string; encrypted_keys_json: string }>(
          db,
          "SELECT theme, encrypted_keys_json FROM user_preferences WHERE user_id=?",
          userId,
        ),
      ).toEqual({ theme: "dark", encrypted_keys_json: '{"iv":"abc","tag":"def","ct":"ghi"}' });
      expect(
        queryOne<{ title: string }>(db, "SELECT title FROM curricula WHERE id=?", curId),
      ).toEqual({ title: "Causal Inference" });
      expect(
        queryAll<{ id: string }>(db, "SELECT id FROM skills WHERE curriculum_id=?", curId),
      ).toHaveLength(2);
      expect(
        queryAll<{ from_skill_id: string }>(
          db,
          "SELECT from_skill_id FROM skill_edges WHERE curriculum_id=?",
          curId,
        ),
      ).toHaveLength(1);
      expect(
        queryAll<{ id: string }>(db, "SELECT id FROM tutor_threads WHERE curriculum_id=?", curId),
      ).toHaveLength(1);
      expect(
        queryAll<{ id: string }>(db, "SELECT id FROM tutor_turns WHERE thread_id=?", thrId),
      ).toHaveLength(2);
      expect(
        queryAll<{ id: string }>(db, "SELECT id FROM misconceptions WHERE curriculum_id=?", curId),
      ).toHaveLength(1);
      expect(
        queryAll<{ id: string }>(db, "SELECT id FROM flashcards WHERE curriculum_id=?", curId),
      ).toHaveLength(1);

      // 4. Verify idempotency + CRUD helpers on oral_checks
      applySchema(db);
      expect(
        Number(queryOne<{ user_version: number }>(db, "PRAGMA user_version")?.user_version),
      ).toBe(2);

      const scope = { kind: "skill", skillId: sk2Id } as const;
      const inserted = insertOralCheck(db, {
        id: createId("chk"),
        curriculumId: curId,
        scope,
        checkKind: "placement",
        status: "in_progress",
        totalQuestions: 4,
        answeredCount: 0,
        items: [],
        verdict: null,
        priorStatusBySkillId: { [sk1Id]: "developing", [sk2Id]: "unassessed" },
        costUsd: 0.001,
        createdAt: nowIso,
        updatedAt: nowIso,
        completedAt: null,
      });

      expect(getActiveOralCheck(db, curId, scope)?.id).toBe(inserted.id);
      expect(getOralCheck(db, curId, inserted.id)).toEqual(inserted);
      expect(listOralChecks(db, curId, scope)).toHaveLength(1);

      // Cross-curriculum lookup throws NotFoundError
      expect(() => getOralCheck(db, "cur_other", inserted.id)).toThrow(NotFoundError);

      const updated: OralCheckRecord = {
        ...inserted,
        costUsd: 0.0025,
        updatedAt: "2026-12-19T05:05:00.000Z",
      };
      updateOralCheck(db, updated);
      expect(getOralCheck(db, curId, inserted.id).costUsd).toBe(0.0025);

      expect(abandonActiveOralChecks(db, curId, scope, "2026-12-19T05:06:00.000Z")).toBe(1);
      expect(getActiveOralCheck(db, curId, scope)).toBeNull();
      expect(getOralCheck(db, curId, inserted.id).status).toBe("abandoned");

      expect(deleteOralCheck(db, curId, inserted.id)).toBe(true);
      expect(listOralChecks(db, curId, scope)).toHaveLength(0);
    } finally {
      db.close();
    }
  });
});

describe("Oral Checks REST API: Isolation, Placement, Early Finish, Overall Scope & Multi-User Security", () => {
  it("enforces 100% Study-Hint isolation: ZERO oral-check LLM calls ever see Study thread hints", async () => {
    const CANARY = "SECRET_STUDY_HINT_XYZZY_99";
    let targetSkillId = "";

    const mock = createMockAiFetch((call) => {
      const system = getSystemText(call);
      if (system.includes("Independent Oral-Check Critic") || call.provider === "gemini") {
        return { text: CRITIC_OK };
      }
      if (system.includes("Strict Isolated Oral Exam Author")) {
        return {
          text: JSON.stringify({
            question_md:
              "Why can later layers still read information written by earlier attention heads?",
            target_skill_id: targetSkillId,
            criterion_label: "Additive residual stream",
          }),
        };
      }
      if (system.includes("Strict Isolated Oral-Check Grader")) {
        return {
          text: JSON.stringify({
            outcome: "pass",
            demonstratedScore: 0.88,
            feedback: "Accurately identified additive residual composition.",
            targetSkillId,
            criterionLabel: "Additive residual stream",
            newMisconceptions: [],
            proposedFlashcard: null,
          }),
        };
      }
      if (system.includes("Strict Isolated Oral-Check Verdict Synthesizer")) {
        return {
          text: JSON.stringify({
            overallScore: 0.88,
            outcome: "passed",
            headline: "Mastery verified on residual stream composition",
            summaryMd: "You explained additive residual updates clearly without assistance.",
            breakdown: [
              {
                label: "Additive residual stream",
                skillId: targetSkillId,
                status: "pass",
                note: "Clear additive explanation.",
              },
            ],
            skillScores: [{ skillId: targetSkillId, score: 0.88 }],
            recommendedNextAction: "next_skill",
            recommendedSkillId: null,
          }),
        };
      }
      // Study tutor turn grader / reply (seeding phase)
      if (system.includes("Grader") || system.includes("new_misconceptions")) {
        return {
          text: JSON.stringify({
            outcome: "partial",
            demonstrated_score: 0.55,
            walkthrough_requested: false,
            summary: "Started building residual stream intuition.",
            new_misconceptions: [],
            resolved_misconception_ids: [],
            proposed_flashcard: null,
            concepts_now_introduced: ["residual stream"],
            recommended_skill_id: null,
            next_turn_plan: {
              pedagogical_move: "explain_and_check",
              concepts_to_introduce_explicitly: [],
              focus_objective: "Check additive updates",
            },
          }),
        };
      }
      return {
        text: `Hint (${CANARY}): remember that each layer adds into the same residual vector. What does that imply for earlier layer writes?`,
      };
    });

    const srv = await startLiveServer({ aiFetch: mock.fetchImpl });
    servers.push(srv);

    const { curricula } = (await (await fetch(`${srv.baseUrl}/api/curricula`)).json()) as {
      curricula: Array<{ id: string }>;
    };
    const curId = curricula[0]?.id ?? "";
    const detail = (await (await fetch(`${srv.baseUrl}/api/curricula/${curId}`)).json()) as {
      skills: SkillNode[];
    };
    targetSkillId = detail.skills.find((s) => s.slug === "residual-stream")?.id ?? "";

    // 1. Seed a Study thread with the unique canary phrase in BOTH user and assistant turns
    const studyRes = await fetch(`${srv.baseUrl}/api/curricula/${curId}/tutor/turn`, {
      method: "POST",
      headers: AI_HEADERS,
      body: JSON.stringify({
        scope: { kind: "skill", skillId: targetSkillId },
        mode: "study",
        message: `Please remind me about ${CANARY} for residual streams.`,
      }),
    });
    expect(studyRes.status).toBe(200);

    // Confirm canary is genuinely persisted in Study thread
    const threadData = (await (
      await fetch(
        `${srv.baseUrl}/api/curricula/${curId}/tutor/thread?scope=skill&skillId=${targetSkillId}`,
      )
    ).json()) as { turns: Array<{ contentMd: string }> };
    expect(threadData.turns.some((t) => t.contentMd.includes(CANARY))).toBe(true);

    // 2. Clear recorded AI calls before starting the Oral Check
    const callsBeforeOralCheck = mock.calls.length;

    const startRes = await fetch(`${srv.baseUrl}/api/curricula/${curId}/oral-checks/start`, {
      method: "POST",
      headers: AI_HEADERS,
      body: JSON.stringify({ scope: { kind: "skill", skillId: targetSkillId } }),
    });
    expect(startRes.status).toBe(201);
    const started = (await startRes.json()) as { check: OralCheckRecord; resumed: boolean };
    expect(started.resumed).toBe(false);
    expect(started.check.checkKind).toBe("mastery");

    const answerRes = await fetch(
      `${srv.baseUrl}/api/curricula/${curId}/oral-checks/${started.check.id}/answer`,
      {
        method: "POST",
        headers: AI_HEADERS,
        body: JSON.stringify({
          answer:
            "Every attention head and MLP adds its output vector into the shared residual stream space.",
        }),
      },
    );
    expect(answerRes.status).toBe(200);

    const finishRes = await fetch(
      `${srv.baseUrl}/api/curricula/${curId}/oral-checks/${started.check.id}/finish`,
      {
        method: "POST",
        headers: AI_HEADERS,
      },
    );
    expect(finishRes.status).toBe(200);

    // 3. Assert ZERO oral-check LLM calls ever contained the Study thread canary phrase!
    const oralCheckCalls = mock.calls.slice(callsBeforeOralCheck);
    expect(oralCheckCalls.length).toBeGreaterThanOrEqual(6);
    for (const call of oralCheckCalls) {
      expect(JSON.stringify(call.body)).not.toContain(CANARY);
    }
  });

  it("completes a full 4-question Placement Check on an unassessed skill with verdict, unassessed->proficient delta, proposed gap card, and persisted history", async () => {
    let targetSkillId = "";
    let questionCounter = 0;
    let evalCounter = 0;

    const QUESTIONS = [
      {
        question_md: "How does each transformer layer update the residual stream vector $x^{(l)}$?",
        criterion_label: "Additive residual composition",
      },
      {
        question_md:
          "Why does a linear projection $W_U$ let us measure direct logit attribution from one head?",
        criterion_label: "Direct logit attribution",
      },
      {
        question_md:
          "What prevents two attention heads writing into orthogonal subspaces from overwriting each other?",
        criterion_label: "Orthogonal subspace communication",
      },
      {
        question_md: "How does LayerNorm complicate purely linear attribution across layers?",
        criterion_label: "LayerNorm non-linearity",
      },
    ];

    const mock = createMockAiFetch((call) => {
      const system = getSystemText(call);
      if (system.includes("Independent Oral-Check Critic") || call.provider === "gemini") {
        return { text: CRITIC_OK };
      }
      if (system.includes("Strict Isolated Oral Exam Author")) {
        const q = QUESTIONS[questionCounter] ?? QUESTIONS[0];
        questionCounter += 1;
        return {
          text: JSON.stringify({
            question_md: q?.question_md ?? "Fallback question?",
            target_skill_id: targetSkillId,
            criterion_label: q?.criterion_label ?? null,
          }),
        };
      }
      if (system.includes("Strict Isolated Oral-Check Grader")) {
        evalCounter += 1;
        if (evalCounter === 2) {
          // Q2 is a partial answer that logs a medium misconception + proposes a flashcard
          return {
            text: JSON.stringify({
              outcome: "partial",
              demonstratedScore: 0.62,
              feedback:
                "Good intuition on unembedding, but you omitted that linearity allows summing per-head logit terms independently.",
              targetSkillId,
              criterionLabel: "Direct logit attribution",
              newMisconceptions: [
                {
                  summary:
                    "Forgot that unembedding linearity lets each head's logit contribution be decomposed additively",
                  severity: "medium",
                  skillId: targetSkillId,
                  learnerQuote: "W_U mixes all heads together non-linearly before logits.",
                },
              ],
              proposedFlashcard: {
                skill_id: targetSkillId,
                card_type: "basic",
                front_md:
                  "Why can each attention head's contribution to output logits be measured linearly?",
                back_md:
                  "Because $W_U (\\sum_i h_i) = \\sum_i W_U h_i$ decomposes additively before softmax.",
                explanation_md: "Linearity of $W_U$ separates each component's direct logit term.",
                proposal_reason: "Addresses partial gap in direct logit attribution.",
              },
            }),
          };
        }
        return {
          text: JSON.stringify({
            outcome: "pass",
            demonstratedScore: 0.9,
            feedback: "Clear, rigorous explanation of the underlying mechanism.",
            targetSkillId,
            criterionLabel: QUESTIONS[evalCounter - 1]?.criterion_label ?? null,
            newMisconceptions: [],
            proposedFlashcard: null,
          }),
        };
      }
      if (system.includes("Strict Isolated Oral-Check Verdict Synthesizer")) {
        return {
          text: JSON.stringify({
            overallScore: 0.83,
            outcome: "passed",
            headline: "Placed at Strong — core residual stream mechanics verified",
            summaryMd:
              "You demonstrated strong unassisted understanding across 3 of 4 criteria, with a minor gap in additive logit decomposition.",
            breakdown: [
              {
                label: "Additive residual composition",
                skillId: targetSkillId,
                status: "pass",
                note: "Explained additive updates accurately.",
              },
              {
                label: "Direct logit attribution",
                skillId: targetSkillId,
                status: "partial",
                note: "Review how $W_U$ distributes linearly over summed head outputs.",
              },
              {
                label: "Orthogonal subspace communication",
                skillId: targetSkillId,
                status: "pass",
                note: "Explained orthogonal read/write subspaces clearly.",
              },
              {
                label: "LayerNorm non-linearity",
                skillId: targetSkillId,
                status: "pass",
                note: "Identified scaling normalization effects accurately.",
              },
            ],
            skillScores: [{ skillId: targetSkillId, score: 0.83 }],
            recommendedNextAction: "next_skill",
            recommendedSkillId: null,
          }),
        };
      }
      throw new Error(`Unexpected LLM call: ${system}`);
    });

    const srv = await startLiveServer({ aiFetch: mock.fetchImpl });
    servers.push(srv);

    const { curricula } = (await (await fetch(`${srv.baseUrl}/api/curricula`)).json()) as {
      curricula: Array<{ id: string }>;
    };
    const curId = curricula[0]?.id ?? "";
    const detail = (await (await fetch(`${srv.baseUrl}/api/curricula/${curId}`)).json()) as {
      skills: SkillNode[];
    };
    const skill = detail.skills.find((s) => s.slug === "residual-stream");
    expect(skill?.status).toBe("unassessed");
    targetSkillId = skill?.id ?? "";

    // GET before starting -> activeCheck=null, history=[], suggestedKind='placement'
    const beforeGet = (await (
      await fetch(
        `${srv.baseUrl}/api/curricula/${curId}/oral-checks?scope=skill&skillId=${targetSkillId}`,
      )
    ).json()) as {
      activeCheck: OralCheckRecord | null;
      history: OralCheckRecord[];
      suggestedKind: OralCheckKind;
    };
    expect(beforeGet.activeCheck).toBeNull();
    expect(beforeGet.history).toEqual([]);
    expect(beforeGet.suggestedKind).toBe("placement");

    // Start Placement Check
    const startRes = await fetch(`${srv.baseUrl}/api/curricula/${curId}/oral-checks/start`, {
      method: "POST",
      headers: AI_HEADERS,
      body: JSON.stringify({ scope: { kind: "skill", skillId: targetSkillId } }),
    });
    expect(startRes.status).toBe(201);
    const startData = (await startRes.json()) as {
      check: OralCheckRecord;
      resumed: boolean;
      costUsd: number;
    };
    expect(startData.resumed).toBe(false);
    expect(startData.check.checkKind).toBe("placement");
    expect(startData.check.status).toBe("in_progress");
    expect(startData.check.totalQuestions).toBe(4);
    expect(startData.check.answeredCount).toBe(0);
    expect(startData.check.items).toHaveLength(1);
    expect(startData.check.items[0]?.verification.status).toBe("verified");
    expect(startData.check.priorStatusBySkillId[targetSkillId]).toBe("unassessed");
    expect(startData.costUsd).toBeGreaterThan(0);

    const checkId = startData.check.id;

    // Answer Q1..Q4
    const answers = [
      "Each layer adds its attention and MLP outputs directly onto the residual vector.",
      "W_U projects the final residual vector to logits, though it mixes heads non-linearly.",
      "Orthogonal subspaces have zero inner product so later heads can read earlier subspaces cleanly.",
      "LayerNorm divides by the norm of the combined vector, coupling components non-linearly.",
    ];

    let proposedCardFromQ2: Flashcard | null = null;
    let finalPayload: {
      check: OralCheckRecord;
      completed: boolean;
      proposedCard: Flashcard | null;
      updatedSkills: SkillNode[];
      activeMisconceptions: MisconceptionRecord[];
      costUsd: number;
    } | null = null;

    for (let i = 0; i < 4; i++) {
      const res = await fetch(
        `${srv.baseUrl}/api/curricula/${curId}/oral-checks/${checkId}/answer`,
        {
          method: "POST",
          headers: AI_HEADERS,
          body: JSON.stringify({ answer: answers[i] }),
        },
      );
      expect(res.status).toBe(200);
      const data = (await res.json()) as {
        check: OralCheckRecord;
        completed: boolean;
        proposedCard: Flashcard | null;
        updatedSkills: SkillNode[];
        activeMisconceptions: MisconceptionRecord[];
        costUsd: number;
      };
      if (i < 3) {
        expect(data.completed).toBe(false);
        expect(data.check.status).toBe("in_progress");
        expect(data.check.answeredCount).toBe(i + 1);
        expect(data.check.items).toHaveLength(i + 2);
        if (i === 1) {
          proposedCardFromQ2 = data.proposedCard;
          expect(data.proposedCard?.status).toBe("proposed");
          expect(data.proposedCard?.source).toBe("misconception");
          expect(data.check.items[1]?.proposedCardId).toBe(data.proposedCard?.id);
          expect(data.activeMisconceptions).toHaveLength(1);
        }
      } else {
        finalPayload = data;
      }
    }

    expect(proposedCardFromQ2).not.toBeNull();
    expect(finalPayload?.completed).toBe(true);
    expect(finalPayload?.check.status).toBe("completed");
    expect(finalPayload?.check.answeredCount).toBe(4);
    expect(finalPayload?.check.items).toHaveLength(4);
    expect(finalPayload?.check.completedAt).not.toBeNull();
    expect(finalPayload?.check.verdict?.outcome).toBe("passed");
    expect(finalPayload?.check.verdict?.overallScore).toBeGreaterThanOrEqual(0.75);
    expect(finalPayload?.check.verdict?.skillDeltas).toHaveLength(1);
    expect(finalPayload?.check.verdict?.skillDeltas[0]).toMatchObject({
      skillId: targetSkillId,
      previousStatus: "unassessed",
      newStatus: "proficient",
    });
    expect(finalPayload?.updatedSkills.find((s) => s.id === targetSkillId)?.status).toBe(
      "proficient",
    );

    // Schema compliance check on persisted record
    const parsedFinal = OralCheckRecordSchema.parse(finalPayload?.check);
    expect(parsedFinal.id).toBe(checkId);

    // Answering a completed check returns 400 CHECK_NOT_ACTIVE
    const postCompleteRes = await fetch(
      `${srv.baseUrl}/api/curricula/${curId}/oral-checks/${checkId}/answer`,
      {
        method: "POST",
        headers: AI_HEADERS,
        body: JSON.stringify({ answer: "Late extra answer" }),
      },
    );
    expect(postCompleteRes.status).toBe(400);
    expect(((await postCompleteRes.json()) as { code: string }).code).toBe("CHECK_NOT_ACTIVE");

    // GET after completion -> activeCheck=null, history=[completedCheck], suggestedKind='mastery'
    const afterGet = (await (
      await fetch(
        `${srv.baseUrl}/api/curricula/${curId}/oral-checks?scope=skill&skillId=${targetSkillId}`,
      )
    ).json()) as {
      activeCheck: OralCheckRecord | null;
      history: OralCheckRecord[];
      suggestedKind: OralCheckKind;
    };
    expect(afterGet.activeCheck).toBeNull();
    expect(afterGet.history).toHaveLength(1);
    expect(afterGet.history[0]?.id).toBe(checkId);
    expect(afterGet.history[0]?.verdict?.outcome).toBe("passed");
    expect(afterGet.suggestedKind).toBe("mastery");

    // Verify proposed card also appears in flashcards inbox
    const cardsData = (await (
      await fetch(`${srv.baseUrl}/api/curricula/${curId}/flashcards`)
    ).json()) as { proposed: Flashcard[] };
    expect(cardsData.proposed.some((c) => c.id === proposedCardFromQ2?.id)).toBe(true);
  });

  it("supports resume, restart, early finish (with 400 NO_ANSWERS_YET at 0 answers), and cancel via DELETE", async () => {
    let targetSkillId = "";
    let qCount = 0;

    const mock = createMockAiFetch((call) => {
      const system = getSystemText(call);
      if (system.includes("Independent Oral-Check Critic") || call.provider === "gemini") {
        return { text: CRITIC_OK };
      }
      if (system.includes("Strict Isolated Oral Exam Author")) {
        qCount += 1;
        return {
          text: JSON.stringify({
            question_md: `Question ${qCount}: Explain invariant ${qCount} in the residual stream?`,
            target_skill_id: targetSkillId,
            criterion_label: `Criterion ${qCount}`,
          }),
        };
      }
      if (system.includes("Strict Isolated Oral-Check Grader")) {
        return {
          text: JSON.stringify({
            outcome: "partial",
            demonstratedScore: 0.6,
            feedback: "Captured the intuition but missed formal composition.",
            targetSkillId,
            criterionLabel: "Criterion 1",
            newMisconceptions: [],
            proposedFlashcard: null,
          }),
        };
      }
      return {
        text: JSON.stringify({
          overallScore: 0.6,
          outcome: "developing",
          headline: "Developing grasp based on 1 answered question",
          summaryMd: "Solid starting intuition; study formal residual composition next.",
          breakdown: [
            {
              label: "Criterion 1",
              skillId: targetSkillId,
              status: "partial",
              note: "Core idea present, precision still developing.",
            },
          ],
          skillScores: [{ skillId: targetSkillId, score: 0.6 }],
          recommendedNextAction: "study_gaps",
          recommendedSkillId: targetSkillId,
        }),
      };
    });

    const srv = await startLiveServer({ aiFetch: mock.fetchImpl });
    servers.push(srv);

    const { curricula } = (await (await fetch(`${srv.baseUrl}/api/curricula`)).json()) as {
      curricula: Array<{ id: string }>;
    };
    const curId = curricula[0]?.id ?? "";
    const detail = (await (await fetch(`${srv.baseUrl}/api/curricula/${curId}`)).json()) as {
      skills: SkillNode[];
    };
    targetSkillId = detail.skills[0]?.id ?? "";

    // 1. Start check #1
    const start1 = (await (
      await fetch(`${srv.baseUrl}/api/curricula/${curId}/oral-checks/start`, {
        method: "POST",
        headers: AI_HEADERS,
        body: JSON.stringify({ scope: { kind: "skill", skillId: targetSkillId } }),
      })
    ).json()) as { check: OralCheckRecord; resumed: boolean };
    expect(start1.resumed).toBe(false);

    // 2. Finish at 0 answers -> 400 NO_ANSWERS_YET
    const earlyFail = await fetch(
      `${srv.baseUrl}/api/curricula/${curId}/oral-checks/${start1.check.id}/finish`,
      { method: "POST", headers: AI_HEADERS },
    );
    expect(earlyFail.status).toBe(400);
    expect(((await earlyFail.json()) as { code: string }).code).toBe("NO_ANSWERS_YET");

    // 3. Resume existing active check without restart -> 200 resumed:true, costUsd:0, ZERO AI calls
    const callsBeforeResume = mock.calls.length;
    const resumeRes = await fetch(`${srv.baseUrl}/api/curricula/${curId}/oral-checks/start`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ scope: { kind: "skill", skillId: targetSkillId } }),
    });
    expect(resumeRes.status).toBe(200);
    const resumed = (await resumeRes.json()) as {
      check: OralCheckRecord;
      resumed: boolean;
      costUsd: number;
    };
    expect(resumed.resumed).toBe(true);
    expect(resumed.costUsd).toBe(0);
    expect(resumed.check.id).toBe(start1.check.id);
    expect(mock.calls.length).toBe(callsBeforeResume);

    // 4. Restart (`restart: true`) -> abandons check #1, creates check #2
    const restartRes = await fetch(`${srv.baseUrl}/api/curricula/${curId}/oral-checks/start`, {
      method: "POST",
      headers: AI_HEADERS,
      body: JSON.stringify({
        scope: { kind: "skill", skillId: targetSkillId },
        restart: true,
      }),
    });
    expect(restartRes.status).toBe(201);
    const restarted = (await restartRes.json()) as { check: OralCheckRecord; resumed: boolean };
    expect(restarted.resumed).toBe(false);
    expect(restarted.check.id).not.toBe(start1.check.id);
    expect(getOralCheck(srv.db, curId, start1.check.id).status).toBe("abandoned");

    // 5. Answer Q1 -> items now has 2 entries (Q1 answered, Q2 pending)
    const ans1 = (await (
      await fetch(
        `${srv.baseUrl}/api/curricula/${curId}/oral-checks/${restarted.check.id}/answer`,
        {
          method: "POST",
          headers: AI_HEADERS,
          body: JSON.stringify({ answer: "Each layer adds into the residual vector." }),
        },
      )
    ).json()) as { check: OralCheckRecord; completed: boolean };
    expect(ans1.completed).toBe(false);
    expect(ans1.check.answeredCount).toBe(1);
    expect(ans1.check.items).toHaveLength(2);

    // 6. Early finish after 1 answer -> trims pending Q2, completes check, updates skill mastery!
    const finishRes = await fetch(
      `${srv.baseUrl}/api/curricula/${curId}/oral-checks/${restarted.check.id}/finish`,
      { method: "POST", headers: AI_HEADERS },
    );
    expect(finishRes.status).toBe(200);
    const finished = (await finishRes.json()) as {
      check: OralCheckRecord;
      completed: boolean;
      updatedSkills: SkillNode[];
      costUsd: number;
    };
    expect(finished.completed).toBe(true);
    expect(finished.check.status).toBe("completed");
    expect(finished.check.answeredCount).toBe(1);
    expect(finished.check.items).toHaveLength(1);
    expect(finished.check.verdict?.outcome).toBe("developing");
    expect(finished.check.verdict?.skillDeltas[0]).toMatchObject({
      skillId: targetSkillId,
      previousStatus: "unassessed",
      newStatus: "developing",
    });
    expect(finished.updatedSkills[0]?.status).toBe("developing");

    // 7. Start check #3 then cancel via DELETE -> marks abandoned, keeps history clean (only check #2)
    const start3 = (await (
      await fetch(`${srv.baseUrl}/api/curricula/${curId}/oral-checks/start`, {
        method: "POST",
        headers: AI_HEADERS,
        body: JSON.stringify({ scope: { kind: "skill", skillId: targetSkillId } }),
      })
    ).json()) as { check: OralCheckRecord };
    const delRes = await fetch(
      `${srv.baseUrl}/api/curricula/${curId}/oral-checks/${start3.check.id}`,
      { method: "DELETE" },
    );
    expect(delRes.status).toBe(200);
    expect(await delRes.json()).toEqual({ ok: true });
    expect(getOralCheck(srv.db, curId, start3.check.id).status).toBe("abandoned");

    const listed = (await (
      await fetch(
        `${srv.baseUrl}/api/curricula/${curId}/oral-checks?scope=skill&skillId=${targetSkillId}`,
      )
    ).json()) as { activeCheck: OralCheckRecord | null; history: OralCheckRecord[] };
    expect(listed.activeCheck).toBeNull();
    expect(listed.history).toHaveLength(1);
    expect(listed.history[0]?.id).toBe(restarted.check.id);
  });

  it("updates multiple assessed skills on an overall-goal check AND enforces 404 cross-user isolation", async () => {
    let skillAId = "";
    let skillBId = "";
    let overallQIdx = 0;
    let overallEvalIdx = 0;

    const mock = createMockAiFetch((call) => {
      const system = getSystemText(call);
      if (system.includes("Independent Oral-Check Critic") || call.provider === "gemini") {
        return { text: CRITIC_OK };
      }
      if (system.includes("Strict Isolated Oral Exam Author")) {
        overallQIdx += 1;
        const sid = overallQIdx === 1 ? skillAId : skillBId;
        return {
          text: JSON.stringify({
            question_md: `Overall Q${overallQIdx}: Explain the core mechanism for skill ${overallQIdx}?`,
            target_skill_id: sid,
            criterion_label: `Skill ${overallQIdx} core`,
          }),
        };
      }
      if (system.includes("Strict Isolated Oral-Check Grader")) {
        overallEvalIdx += 1;
        if (overallEvalIdx === 1) {
          return {
            text: JSON.stringify({
              outcome: "pass",
              demonstratedScore: 0.9,
              feedback: "Accurate explanation of skill 1.",
              targetSkillId: skillAId,
              criterionLabel: "Skill 1 core",
              newMisconceptions: [],
              proposedFlashcard: null,
            }),
          };
        }
        return {
          text: JSON.stringify({
            outcome: "partial",
            demonstratedScore: 0.55,
            feedback: "Partial grasp of skill 2.",
            targetSkillId: skillBId,
            criterionLabel: "Skill 2 core",
            newMisconceptions: [],
            proposedFlashcard: null,
          }),
        };
      }
      return {
        text: JSON.stringify({
          overallScore: 0.72,
          outcome: "developing",
          headline: "Strong on foundational skill, developing on next tier",
          summaryMd: "You verified mastery of skill 1 and are developing on skill 2.",
          breakdown: [
            {
              label: "Skill 1 core",
              skillId: skillAId,
              status: "pass",
              note: "Strong foundation.",
            },
            {
              label: "Skill 2 core",
              skillId: skillBId,
              status: "partial",
              note: "Needs deeper work.",
            },
          ],
          skillScores: [
            { skillId: skillAId, score: 0.9 },
            { skillId: skillBId, score: 0.55 },
          ],
          recommendedNextAction: "study_gaps",
          recommendedSkillId: skillBId,
        }),
      };
    });

    const srv = await startLiveServer({
      aiFetch: mock.fetchImpl,
      envOverrides: {
        DISCORD_CLIENT_ID: "discord_client_123",
        DISCORD_CLIENT_SECRET: "discord_secret_456",
        PUBLIC_BASE_URL: "http://localhost:5173",
        SESSION_SECRET: "oral-check-isolation-secret-0123456789abcdef",
        DISCORD_ALLOWED_USER_IDS: "111,222",
      },
    });
    servers.push(srv);

    const nowIso = new Date().toISOString();
    upsertUser(
      srv.db,
      { id: "111", username: "alice", displayName: "Alice", avatarUrl: null },
      nowIso,
    );
    upsertUser(srv.db, { id: "222", username: "bob", displayName: "Bob", avatarUrl: null }, nowIso);
    const aliceCookie = `${SESSION_COOKIE_NAME}=${createSession(srv.config.sessionSecret, { id: "111", username: "alice" }).token}`;
    const bobCookie = `${SESSION_COOKIE_NAME}=${createSession(srv.config.sessionSecret, { id: "222", username: "bob" }).token}`;

    const aliceCurList = (await (
      await fetch(`${srv.baseUrl}/api/curricula`, { headers: { Cookie: aliceCookie } })
    ).json()) as { curricula: Array<{ id: string }> };
    const aliceCurId = aliceCurList.curricula[0]?.id ?? "";

    const aliceDetail = (await (
      await fetch(`${srv.baseUrl}/api/curricula/${aliceCurId}`, {
        headers: { Cookie: aliceCookie },
      })
    ).json()) as { skills: SkillNode[] };
    skillAId = aliceDetail.skills[0]?.id ?? "";
    skillBId = aliceDetail.skills[1]?.id ?? "";
    expect(skillAId).not.toBe("");
    expect(skillBId).not.toBe("");
    expect(skillAId).not.toBe(skillBId);

    // 1. Alice starts an overall-goal 2-question check
    const startRes = await fetch(`${srv.baseUrl}/api/curricula/${aliceCurId}/oral-checks/start`, {
      method: "POST",
      headers: { ...AI_HEADERS, Cookie: aliceCookie },
      body: JSON.stringify({ scope: { kind: "overall" }, totalQuestions: 2 }),
    });
    expect(startRes.status).toBe(201);
    const started = (await startRes.json()) as { check: OralCheckRecord };
    expect(started.check.scope).toEqual({ kind: "overall" });
    expect(started.check.checkKind).toBe("placement");

    // 2. Cross-user isolation: Bob gets 404 on ALL 5 endpoints for Alice's curriculum/check
    expect(
      (
        await fetch(`${srv.baseUrl}/api/curricula/${aliceCurId}/oral-checks?scope=overall`, {
          headers: { Cookie: bobCookie },
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await fetch(`${srv.baseUrl}/api/curricula/${aliceCurId}/oral-checks/start`, {
          method: "POST",
          headers: { ...AI_HEADERS, Cookie: bobCookie },
          body: JSON.stringify({ scope: { kind: "overall" } }),
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await fetch(
          `${srv.baseUrl}/api/curricula/${aliceCurId}/oral-checks/${started.check.id}/answer`,
          {
            method: "POST",
            headers: { ...AI_HEADERS, Cookie: bobCookie },
            body: JSON.stringify({ answer: "Bob trying to answer Alice's check" }),
          },
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await fetch(
          `${srv.baseUrl}/api/curricula/${aliceCurId}/oral-checks/${started.check.id}/finish`,
          {
            method: "POST",
            headers: { ...AI_HEADERS, Cookie: bobCookie },
          },
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await fetch(`${srv.baseUrl}/api/curricula/${aliceCurId}/oral-checks/${started.check.id}`, {
          method: "DELETE",
          headers: { Cookie: bobCookie },
        })
      ).status,
    ).toBe(404);

    // 3. Alice completes Q1 and Q2 -> updates BOTH assessed skills cleanly
    const a1 = await fetch(
      `${srv.baseUrl}/api/curricula/${aliceCurId}/oral-checks/${started.check.id}/answer`,
      {
        method: "POST",
        headers: { ...AI_HEADERS, Cookie: aliceCookie },
        body: JSON.stringify({ answer: "Complete answer for skill A." }),
      },
    );
    expect(a1.status).toBe(200);

    const a2Res = await fetch(
      `${srv.baseUrl}/api/curricula/${aliceCurId}/oral-checks/${started.check.id}/answer`,
      {
        method: "POST",
        headers: { ...AI_HEADERS, Cookie: aliceCookie },
        body: JSON.stringify({ answer: "Partial answer for skill B." }),
      },
    );
    expect(a2Res.status).toBe(200);
    const a2 = (await a2Res.json()) as {
      check: OralCheckRecord;
      completed: boolean;
      updatedSkills: SkillNode[];
    };
    expect(a2.completed).toBe(true);
    expect(a2.updatedSkills).toHaveLength(2);
    expect(a2.updatedSkills.find((s) => s.id === skillAId)?.status).toBe("proficient");
    expect(a2.updatedSkills.find((s) => s.id === skillBId)?.status).toBe("developing");
    expect(a2.check.verdict?.skillDeltas).toHaveLength(2);
    expect(a2.check.verdict?.skillDeltas.find((d) => d.skillId === skillAId)).toMatchObject({
      previousStatus: "unassessed",
      newStatus: "proficient",
    });
    expect(a2.check.verdict?.skillDeltas.find((d) => d.skillId === skillBId)).toMatchObject({
      previousStatus: "unassessed",
      newStatus: "developing",
    });

    // Confirm persisted in GET /api/curricula/:id
    const afterDetail = (await (
      await fetch(`${srv.baseUrl}/api/curricula/${aliceCurId}`, {
        headers: { Cookie: aliceCookie },
      })
    ).json()) as { skills: SkillNode[] };
    expect(afterDetail.skills.find((s) => s.id === skillAId)?.status).toBe("proficient");
    expect(afterDetail.skills.find((s) => s.id === skillBId)?.status).toBe("developing");
  });
});
