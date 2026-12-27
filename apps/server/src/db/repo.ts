import type { DatabaseSync } from "node:sqlite";
import {
  assertNever,
  type ByokVendor,
  buildMechInterpStarter,
  buildStudyQueue,
  type CardCounts,
  type CurriculumDetail,
  type CurriculumSummary,
  computeConfidence,
  computeSkillRecallReadiness,
  createId,
  createNewFsrsCardFields,
  DEFAULT_FSRS_RETENTION,
  type DraftCurriculumPlan,
  type DraftReading,
  deriveExpertiseBand,
  deriveMasteryStatus,
  type Flashcard,
  type MasteryStatus,
  type MisconceptionRecord,
  type ModelRoutingPreferences,
  type OralCheckKind,
  type OralCheckQuestionItem,
  type OralCheckRecord,
  type OralCheckStatus,
  type OralCheckVerdict,
  type PracticeItem,
  type PracticeSubmission,
  type ReadingQuizRecord,
  type ReadingRecord,
  type ResetFlashcardsMode,
  type SkillEdge,
  type SkillNode,
  slugify,
  type ThemePreference,
  type TutorMode,
  type TutorScope,
  type TutorThread,
  type TutorTurn,
  tutorScopeKey,
  type UserPreferences,
  type UserProfile,
  validateDraftCurriculumDag,
} from "@curricula/core";
import { NotFoundError } from "../errors.js";
import {
  type EntityCodec,
  execSql,
  hydrateEntity,
  insertEntity,
  queryAll,
  queryOne,
  selectEntities,
  selectEntityOrThrow,
  withTransaction,
} from "./database.js";

export const DEFAULT_MODEL_ROUTES: ModelRoutingPreferences = {
  tutor: { provider: "anthropic", model: "claude-sonnet-5-5" },
  critic: { provider: "gemini", model: "gemini-4-neon" },
  generator: { provider: "anthropic", model: "claude-sonnet-5-5" },
};

export interface FullCurriculumDetail extends CurriculumDetail {
  readingQuizzes: ReadingQuizRecord[];
  practiceSubmissions: PracticeSubmission[];
}

export interface StoredPreferencesRow {
  preferences: UserPreferences;
  encryptedKeysJson: string | null;
  keyHints: Partial<Record<ByokVendor, string>>;
}

export type CurriculumRow = {
  id: string;
  user_id: string;
  slug: string;
  title: string;
  goal_prompt: string;
  domain_kind: CurriculumSummary["domainKind"];
  target_depth: CurriculumSummary["targetDepth"];
  assumed_background_json: string;
  created_at: string;
  updated_at: string;
};

export const CODECS = {
  none: {} as EntityCodec,
  skill: {
    json: { masteryCriteria: [], keyTerms: [], introducedConcepts: [] },
    bools: ["claimedKnown"],
  } as EntityCodec,
  turn: { json: { assessment: null, verification: null } } as EntityCodec,
  reading: { json: { authors: [], skillIds: [] } } as EntityCodec,
  quiz: { json: { questions: [], answers: null, grading: null } } as EntityCodec,
  practice: { json: { skillIds: [], rubric: [], colabCells: null } } as EntityCodec,
  submission: {
    json: { criterionResults: [], misconceptions: [] },
    bools: ["passed"],
  } as EntityCodec,
};

const parseJson = <T>(raw: string | null | undefined, fallback: T): T => {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
};

export function getUserById(db: DatabaseSync, userId: string): UserProfile | null {
  const row = queryOne<Record<string, unknown>>(
    db,
    "SELECT id, username, display_name, avatar_url FROM users WHERE id=?",
    userId,
  );
  return row ? hydrateEntity<UserProfile>(row) : null;
}

export function upsertUser(db: DatabaseSync, user: UserProfile, nowIso: string): UserProfile {
  execSql(
    db,
    `INSERT INTO users (id, username, display_name, avatar_url, has_seeded_starter, created_at, last_seen_at) VALUES (?,?,?,?,0,?,?)
     ON CONFLICT(id) DO UPDATE SET username=excluded.username, display_name=excluded.display_name, avatar_url=excluded.avatar_url, last_seen_at=excluded.last_seen_at`,
    user.id,
    user.username,
    user.displayName,
    user.avatarUrl,
    nowIso,
    nowIso,
  );
  return user;
}

export function getOrInitUserPreferences(
  db: DatabaseSync,
  userId: string,
  nowIso: string,
): StoredPreferencesRow {
  const r = queryOne<{
    theme: ThemePreference;
    routes_json: string;
    fsrs_retention: number;
    daily_new_cards: number;
    encrypted_keys_json: string | null;
    key_hints_json: string;
    updated_at: string;
  }>(db, "SELECT * FROM user_preferences WHERE user_id=?", userId);
  if (r) {
    return {
      preferences: {
        theme: r.theme,
        routes: parseJson(r.routes_json, DEFAULT_MODEL_ROUTES),
        fsrsRetention: r.fsrs_retention,
        dailyNewCards: r.daily_new_cards,
        updatedAt: r.updated_at,
      },
      encryptedKeysJson: r.encrypted_keys_json,
      keyHints: parseJson(r.key_hints_json, {}),
    };
  }
  execSql(
    db,
    "INSERT OR IGNORE INTO user_preferences (user_id, theme, routes_json, fsrs_retention, daily_new_cards, encrypted_keys_json, key_hints_json, updated_at) VALUES (?,'light',?,?,15,NULL,'{}',?)",
    userId,
    JSON.stringify(DEFAULT_MODEL_ROUTES),
    DEFAULT_FSRS_RETENTION,
    nowIso,
  );
  return {
    preferences: {
      theme: "light",
      routes: DEFAULT_MODEL_ROUTES,
      fsrsRetention: DEFAULT_FSRS_RETENTION,
      dailyNewCards: 15,
      updatedAt: nowIso,
    },
    encryptedKeysJson: null,
    keyHints: {},
  };
}

export function saveUserPreferences(
  db: DatabaseSync,
  userId: string,
  next: UserPreferences & {
    encryptedKeysJson: string | null;
    keyHints: Partial<Record<ByokVendor, string>>;
  },
): StoredPreferencesRow {
  execSql(
    db,
    `INSERT INTO user_preferences (user_id, theme, routes_json, fsrs_retention, daily_new_cards, encrypted_keys_json, key_hints_json, updated_at) VALUES (?,?,?,?,?,?,?,?)
     ON CONFLICT(user_id) DO UPDATE SET theme=excluded.theme, routes_json=excluded.routes_json, fsrs_retention=excluded.fsrs_retention,
       daily_new_cards=excluded.daily_new_cards, encrypted_keys_json=excluded.encrypted_keys_json, key_hints_json=excluded.key_hints_json, updated_at=excluded.updated_at`,
    userId,
    next.theme,
    JSON.stringify(next.routes),
    next.fsrsRetention,
    next.dailyNewCards,
    next.encryptedKeysJson,
    JSON.stringify(next.keyHints),
    next.updatedAt,
  );
  const { encryptedKeysJson, keyHints, ...preferences } = next;
  return { preferences, encryptedKeysJson, keyHints };
}

export function requireOwnedCurriculum(
  db: DatabaseSync,
  userId: string,
  curId: string,
): CurriculumRow {
  const row = queryOne<CurriculumRow>(
    db,
    "SELECT * FROM curricula WHERE id=? AND user_id=?",
    curId,
    userId,
  );
  if (!row) throw new NotFoundError("Curriculum not found.");
  return row;
}

export const touchCurriculum = (db: DatabaseSync, curId: string, nowIso: string): void => {
  execSql(db, "UPDATE curricula SET updated_at=? WHERE id=?", nowIso, curId);
};

export const listSkills = (db: DatabaseSync, curId: string): SkillNode[] =>
  selectEntities(
    db,
    "SELECT * FROM skills WHERE curriculum_id=? ORDER BY tier ASC, slug ASC",
    CODECS.skill,
    curId,
  );

export const getSkill = (db: DatabaseSync, curId: string, skId: string): SkillNode =>
  selectEntityOrThrow(
    db,
    "SELECT * FROM skills WHERE id=? AND curriculum_id=?",
    CODECS.skill,
    "Skill not found.",
    skId,
    curId,
  );

export const listEdges = (db: DatabaseSync, curId: string): SkillEdge[] =>
  selectEntities(
    db,
    "SELECT from_skill_id, to_skill_id, strength FROM skill_edges WHERE curriculum_id=?",
    CODECS.none,
    curId,
  );

export const listMisconceptions = (
  db: DatabaseSync,
  curId: string,
  activeOnly = false,
): MisconceptionRecord[] =>
  selectEntities(
    db,
    activeOnly
      ? "SELECT * FROM misconceptions WHERE curriculum_id=? AND status='active' ORDER BY created_at DESC"
      : "SELECT * FROM misconceptions WHERE curriculum_id=? ORDER BY created_at DESC",
    CODECS.none,
    curId,
  );

export const listFlashcards = (db: DatabaseSync, curId: string, skId?: string): Flashcard[] =>
  skId
    ? selectEntities(
        db,
        "SELECT * FROM flashcards WHERE curriculum_id=? AND skill_id=? ORDER BY created_at DESC",
        CODECS.none,
        curId,
        skId,
      )
    : selectEntities(
        db,
        "SELECT * FROM flashcards WHERE curriculum_id=? ORDER BY created_at DESC",
        CODECS.none,
        curId,
      );

export const getFlashcard = (db: DatabaseSync, curId: string, cardId: string): Flashcard =>
  selectEntityOrThrow(
    db,
    "SELECT * FROM flashcards WHERE id=? AND curriculum_id=?",
    CODECS.none,
    "Flashcard not found.",
    cardId,
    curId,
  );

export const getReading = (db: DatabaseSync, curId: string, rdgId: string): ReadingRecord =>
  selectEntityOrThrow(
    db,
    "SELECT * FROM readings WHERE id=? AND curriculum_id=?",
    CODECS.reading,
    "Reading not found.",
    rdgId,
    curId,
  );

export const getPracticeItem = (db: DatabaseSync, curId: string, itemId: string): PracticeItem =>
  selectEntityOrThrow(
    db,
    "SELECT * FROM practice_items WHERE id=? AND curriculum_id=?",
    CODECS.practice,
    "Practice item not found.",
    itemId,
    curId,
  );

export const listTutorTurns = (db: DatabaseSync, threadId: string): TutorTurn[] =>
  selectEntities(
    db,
    "SELECT * FROM tutor_turns WHERE thread_id=? ORDER BY turn_index ASC",
    CODECS.turn,
    threadId,
  );

/** Seeds the authentic Mechanistic Interpretability starter curriculum once per user. */
export function ensureStarterSeeded(db: DatabaseSync, userId: string, nowIso: string): void {
  withTransaction(db, () => {
    const u = queryOne<{ has_seeded_starter: number }>(
      db,
      "SELECT has_seeded_starter FROM users WHERE id=?",
      userId,
    );
    if (!u || u.has_seeded_starter === 1) return;
    const seed = buildMechInterpStarter({ nowIso });
    insertEntity(
      db,
      "curricula",
      { ...seed.curriculum, userId },
      { json: { assumedBackground: [] } },
    );
    for (const s of seed.skills) insertEntity(db, "skills", s, CODECS.skill);
    for (const e of seed.edges)
      insertEntity(db, "skill_edges", { curriculumId: seed.curriculum.id, ...e });
    for (const c of seed.flashcards) insertEntity(db, "flashcards", c);
    insertEntity(db, "readings", seed.reading, CODECS.reading);
    insertEntity(db, "practice_items", seed.practiceItem, CODECS.practice);
    execSql(db, "UPDATE users SET has_seeded_starter=1 WHERE id=?", userId);
  });
}

function summarizeCurriculum(
  db: DatabaseSync,
  row: CurriculumRow,
  dailyNewCards: number,
  nowIso: string,
): { summary: CurriculumSummary; cardCounts: CardCounts } {
  const skills = listSkills(db, row.id);
  const cards = listFlashcards(db, row.id);
  const queue = buildStudyQueue(cards, nowIso, {
    dailyNewLimit: dailyNewCards,
    skillTierById: Object.fromEntries(skills.map((s) => [s.id, s.tier])),
  });
  const proposed = cards.filter((c) => c.status === "proposed").length;
  const total = cards.filter((c) => c.status === "active").length;
  const readySkillCount = skills.filter(
    (s) => s.status === "proficient" || s.status === "mastered" || s.status === "claimed_known",
  ).length;
  return {
    summary: {
      id: row.id,
      slug: row.slug,
      title: row.title,
      goalPrompt: row.goal_prompt,
      domainKind: row.domain_kind,
      targetDepth: row.target_depth,
      assumedBackground: parseJson(row.assumed_background_json, []),
      skillCount: skills.length,
      readySkillCount,
      dueCardCount: queue.due.length,
      proposedCardCount: proposed,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    },
    cardCounts: { total, due: queue.due.length, proposed },
  };
}

export function listCurricula(
  db: DatabaseSync,
  userId: string,
  nowIso: string,
): CurriculumSummary[] {
  const { preferences } = getOrInitUserPreferences(db, userId, nowIso);
  return queryAll<CurriculumRow>(
    db,
    "SELECT * FROM curricula WHERE user_id=? ORDER BY updated_at DESC",
    userId,
  ).map((r) => summarizeCurriculum(db, r, preferences.dailyNewCards, nowIso).summary);
}

function insertPlanSkillsAndEdges(
  db: DatabaseSync,
  curriculumId: string,
  plan: DraftCurriculumPlan,
  validated: ReturnType<typeof validateDraftCurriculumDag>,
  initialReading: DraftReading | null,
  nowIso: string,
): void {
  const idBySlug = new Map<string, string>();
  for (const sk of plan.skills) {
    const id = createId("sk");
    idBySlug.set(sk.slug, id);
    insertEntity(
      db,
      "skills",
      {
        id,
        curriculumId,
        slug: sk.slug,
        title: sk.title.trim(),
        summary: sk.summary.trim(),
        tier: validated.tiersById[sk.slug] ?? 0,
        masteryCriteria: sk.masteryCriteria,
        keyTerms: sk.keyTerms,
        introducedConcepts: [],
        claimedKnown: false,
        status: "unassessed",
        expertiseBand: "novice",
        conceptualScore: null,
        appliedScore: null,
        recallScore: null,
        confidence: 0,
        evidenceCount: 0,
        lastPracticedAt: null,
      } satisfies SkillNode,
      CODECS.skill,
    );
  }
  for (const e of validated.reducedEdges) {
    const fromSkillId = idBySlug.get(e.fromSkillId);
    const toSkillId = idBySlug.get(e.toSkillId);
    if (fromSkillId && toSkillId) {
      insertEntity(db, "skill_edges", {
        curriculumId,
        fromSkillId,
        toSkillId,
        strength: e.strength,
      });
    }
  }
  if (initialReading) {
    insertEntity(
      db,
      "readings",
      {
        id: createId("rdg"),
        curriculumId,
        ...initialReading,
        skillIds: [...idBySlug.values()],
        createdAt: nowIso,
      } satisfies ReadingRecord,
      CODECS.reading,
    );
  }
}

function resetFlashcardsForScope(
  db: DatabaseSync,
  curId: string,
  skillId: string | null,
  flashcardsMode: ResetFlashcardsMode,
  nowIso: string,
): void {
  switch (flashcardsMode) {
    case "delete":
      if (skillId !== null) {
        execSql(db, "DELETE FROM flashcards WHERE curriculum_id=? AND skill_id=?", curId, skillId);
      } else {
        execSql(db, "DELETE FROM flashcards WHERE curriculum_id=?", curId);
      }
      return;
    case "keep_and_reset_schedule": {
      const fresh = createNewFsrsCardFields(nowIso);
      if (skillId !== null) {
        execSql(
          db,
          "DELETE FROM flashcards WHERE curriculum_id=? AND skill_id=? AND status='proposed'",
          curId,
          skillId,
        );
        execSql(
          db,
          `UPDATE flashcards
           SET fsrs_state=?, due_at=?, stability=?, difficulty=?, scheduled_days=?,
               learning_steps=?, reps=?, lapses=?, last_review_at=?, buried_until=NULL
           WHERE curriculum_id=? AND skill_id=?`,
          fresh.fsrsState,
          fresh.dueAt,
          fresh.stability,
          fresh.difficulty,
          fresh.scheduledDays,
          fresh.learningSteps,
          fresh.reps,
          fresh.lapses,
          fresh.lastReviewAt,
          curId,
          skillId,
        );
      } else {
        execSql(db, "DELETE FROM flashcards WHERE curriculum_id=? AND status='proposed'", curId);
        execSql(
          db,
          `UPDATE flashcards
           SET fsrs_state=?, due_at=?, stability=?, difficulty=?, scheduled_days=?,
               learning_steps=?, reps=?, lapses=?, last_review_at=?, buried_until=NULL
           WHERE curriculum_id=?`,
          fresh.fsrsState,
          fresh.dueAt,
          fresh.stability,
          fresh.difficulty,
          fresh.scheduledDays,
          fresh.learningSteps,
          fresh.reps,
          fresh.lapses,
          fresh.lastReviewAt,
          curId,
        );
      }
      return;
    }
    case "keep_with_history":
      if (skillId !== null) {
        execSql(
          db,
          "DELETE FROM flashcards WHERE curriculum_id=? AND skill_id=? AND status='proposed'",
          curId,
          skillId,
        );
      } else {
        execSql(db, "DELETE FROM flashcards WHERE curriculum_id=? AND status='proposed'", curId);
      }
      return;
    default:
      assertNever(flashcardsMode);
  }
}

function resetSkillRows(
  db: DatabaseSync,
  curId: string,
  skillIds: readonly string[],
  flashcardsMode: ResetFlashcardsMode,
  fsrsRetention: number,
  nowIso: string,
): void {
  for (const skillId of skillIds) {
    let recallScore: number | null = null;
    let status: MasteryStatus = "unassessed";
    let expertiseBand: SkillNode["expertiseBand"] = "novice";
    let confidence = 0;
    let evidenceCount = 0;
    let lastPracticedAt: string | null = null;

    if (flashcardsMode === "keep_with_history") {
      const cards = listFlashcards(db, curId, skillId);
      recallScore = computeSkillRecallReadiness(cards, nowIso, fsrsRetention);
      if (recallScore !== null) {
        status = deriveMasteryStatus({
          conceptualScore: null,
          appliedScore: null,
          recallScore,
          claimedKnown: false,
          activeHighMisconceptions: 0,
        });
        expertiseBand = deriveExpertiseBand(status);
        evidenceCount = 1;
        confidence = computeConfidence({
          status,
          conceptualScore: null,
          appliedScore: null,
          evidenceCount,
          activeHighMisconceptions: 0,
        });
        for (const card of cards) {
          if (card.status === "active" && card.reps > 0 && card.lastReviewAt !== null) {
            if (lastPracticedAt === null || card.lastReviewAt > lastPracticedAt) {
              lastPracticedAt = card.lastReviewAt;
            }
          }
        }
      }
    }

    execSql(
      db,
      `UPDATE skills
       SET claimed_known=0, introduced_concepts_json='[]', conceptual_score=NULL, applied_score=NULL,
           recall_score=?, status=?, expertise_band=?, confidence=?, evidence_count=?, last_practiced_at=?
       WHERE id=? AND curriculum_id=?`,
      recallScore,
      status,
      expertiseBand,
      confidence,
      evidenceCount,
      lastPracticedAt,
      skillId,
      curId,
    );
  }
}

/** Atomically validates DAG and commits curriculum, skills, edges, and optional reading (R13). */
export function createCurriculumFromPlan(
  db: DatabaseSync,
  userId: string,
  plan: DraftCurriculumPlan,
  initialReading: DraftReading | null,
  nowIso: string,
): FullCurriculumDetail {
  const validated = validateDraftCurriculumDag(plan);
  const curriculumId = createId("cur");
  withTransaction(db, () => {
    const base = slugify(plan.slug || plan.title, 64);
    let slug = base;
    for (
      let n = 2;
      db.prepare("SELECT 1 FROM curricula WHERE user_id=? AND slug=?").get(userId, slug) !==
      undefined;
      n++
    ) {
      slug = `${base.slice(0, 56)}-${n}`;
    }
    insertEntity(
      db,
      "curricula",
      {
        id: curriculumId,
        userId,
        slug,
        title: plan.title.trim(),
        goalPrompt: plan.goalPrompt.trim(),
        domainKind: plan.domainKind,
        targetDepth: plan.targetDepth,
        assumedBackground: plan.assumedBackground,
        createdAt: nowIso,
        updatedAt: nowIso,
      },
      { json: { assumedBackground: [] } },
    );
    insertPlanSkillsAndEdges(db, curriculumId, plan, validated, initialReading, nowIso);
  });
  return getCurriculumDetail(db, userId, curriculumId, nowIso);
}

/** Resets all study progress in a curriculum while preserving the prerequisite map, readings, and practice prompts. */
export function resetCurriculumProgress(
  db: DatabaseSync,
  userId: string,
  curId: string,
  flashcardsMode: ResetFlashcardsMode,
  nowIso: string,
): FullCurriculumDetail {
  withTransaction(db, () => {
    requireOwnedCurriculum(db, userId, curId);
    const { preferences } = getOrInitUserPreferences(db, userId, nowIso);
    const skillIds = listSkills(db, curId).map((s) => s.id);
    execSql(db, "DELETE FROM tutor_threads WHERE curriculum_id=?", curId);
    execSql(db, "DELETE FROM oral_checks WHERE curriculum_id=?", curId);
    execSql(db, "DELETE FROM misconceptions WHERE curriculum_id=?", curId);
    execSql(
      db,
      "DELETE FROM reading_quizzes WHERE reading_id IN (SELECT id FROM readings WHERE curriculum_id=?)",
      curId,
    );
    execSql(
      db,
      "DELETE FROM practice_submissions WHERE practice_item_id IN (SELECT id FROM practice_items WHERE curriculum_id=?)",
      curId,
    );
    resetFlashcardsForScope(db, curId, null, flashcardsMode, nowIso);
    resetSkillRows(db, curId, skillIds, flashcardsMode, preferences.fsrsRetention, nowIso);
    touchCurriculum(db, curId, nowIso);
  });
  return getCurriculumDetail(db, userId, curId, nowIso);
}

/** Resets progress for one skill (its thread, oral checks, misconceptions, and cards) without affecting sibling skills. */
export function resetSkillProgress(
  db: DatabaseSync,
  userId: string,
  curId: string,
  skillId: string,
  flashcardsMode: ResetFlashcardsMode,
  nowIso: string,
): FullCurriculumDetail {
  withTransaction(db, () => {
    requireOwnedCurriculum(db, userId, curId);
    getSkill(db, curId, skillId);
    const { preferences } = getOrInitUserPreferences(db, userId, nowIso);
    const scopeKey = tutorScopeKey({ kind: "skill", skillId });
    execSql(db, "DELETE FROM tutor_threads WHERE curriculum_id=? AND scope_key=?", curId, scopeKey);
    execSql(db, "DELETE FROM oral_checks WHERE curriculum_id=? AND scope_key=?", curId, scopeKey);
    execSql(db, "DELETE FROM misconceptions WHERE curriculum_id=? AND skill_id=?", curId, skillId);
    resetFlashcardsForScope(db, curId, skillId, flashcardsMode, nowIso);
    resetSkillRows(db, curId, [skillId], flashcardsMode, preferences.fsrsRetention, nowIso);
    touchCurriculum(db, curId, nowIso);
  });
  return getCurriculumDetail(db, userId, curId, nowIso);
}

/** Atomically replaces a curriculum's metadata, prerequisite DAG, and dependent progress in place. */
export function regenerateCurriculumFromPlan(
  db: DatabaseSync,
  userId: string,
  curId: string,
  plan: DraftCurriculumPlan,
  initialReading: DraftReading | null,
  keepReadings: boolean,
  nowIso: string,
): FullCurriculumDetail {
  requireOwnedCurriculum(db, userId, curId);
  const validated = validateDraftCurriculumDag(plan);
  withTransaction(db, () => {
    requireOwnedCurriculum(db, userId, curId);
    execSql(
      db,
      `UPDATE curricula
       SET title=?, goal_prompt=?, domain_kind=?, target_depth=?, assumed_background_json=?, updated_at=?
       WHERE id=? AND user_id=?`,
      plan.title.trim(),
      plan.goalPrompt.trim(),
      plan.domainKind,
      plan.targetDepth,
      JSON.stringify(plan.assumedBackground),
      nowIso,
      curId,
      userId,
    );
    execSql(db, "DELETE FROM tutor_threads WHERE curriculum_id=?", curId);
    execSql(db, "DELETE FROM oral_checks WHERE curriculum_id=?", curId);
    execSql(db, "DELETE FROM misconceptions WHERE curriculum_id=?", curId);
    execSql(db, "DELETE FROM practice_items WHERE curriculum_id=?", curId);
    execSql(db, "DELETE FROM flashcards WHERE curriculum_id=?", curId);
    execSql(db, "DELETE FROM skills WHERE curriculum_id=?", curId);
    if (keepReadings) {
      execSql(
        db,
        "DELETE FROM reading_quizzes WHERE reading_id IN (SELECT id FROM readings WHERE curriculum_id=?)",
        curId,
      );
      execSql(db, "UPDATE readings SET skill_ids_json='[]' WHERE curriculum_id=?", curId);
    } else {
      execSql(db, "DELETE FROM readings WHERE curriculum_id=?", curId);
    }
    insertPlanSkillsAndEdges(db, curId, plan, validated, initialReading, nowIso);
  });
  return getCurriculumDetail(db, userId, curId, nowIso);
}

export function getCurriculumDetail(
  db: DatabaseSync,
  userId: string,
  curId: string,
  nowIso: string,
): FullCurriculumDetail {
  const row = requireOwnedCurriculum(db, userId, curId);
  const { preferences } = getOrInitUserPreferences(db, userId, nowIso);
  const { summary, cardCounts } = summarizeCurriculum(db, row, preferences.dailyNewCards, nowIso);
  return {
    curriculum: summary,
    skills: listSkills(db, curId),
    edges: listEdges(db, curId),
    misconceptions: listMisconceptions(db, curId),
    readings: selectEntities<ReadingRecord>(
      db,
      "SELECT * FROM readings WHERE curriculum_id=? ORDER BY created_at DESC",
      CODECS.reading,
      curId,
    ),
    practiceItems: selectEntities<PracticeItem>(
      db,
      "SELECT * FROM practice_items WHERE curriculum_id=? ORDER BY created_at DESC",
      CODECS.practice,
      curId,
    ),
    cardCounts,
    readingQuizzes: selectEntities<ReadingQuizRecord>(
      db,
      "SELECT rq.* FROM reading_quizzes rq INNER JOIN readings r ON r.id=rq.reading_id WHERE r.curriculum_id=? ORDER BY rq.created_at DESC",
      CODECS.quiz,
      curId,
    ),
    practiceSubmissions: selectEntities<PracticeSubmission>(
      db,
      "SELECT ps.* FROM practice_submissions ps INNER JOIN practice_items pi ON pi.id=ps.practice_item_id WHERE pi.curriculum_id=? ORDER BY ps.created_at DESC",
      CODECS.submission,
      curId,
    ),
  };
}

export function getOrCreateTutorThread(
  db: DatabaseSync,
  curId: string,
  scope: TutorScope,
  nowIso: string,
): TutorThread {
  const key = tutorScopeKey(scope);
  const row = queryOne<{
    id: string;
    curriculum_id: string;
    scope_kind: "overall" | "skill";
    skill_id: string | null;
    mode: TutorMode;
    introduced_concepts_json: string;
    created_at: string;
    updated_at: string;
  }>(db, "SELECT * FROM tutor_threads WHERE curriculum_id=? AND scope_key=?", curId, key);
  if (row) {
    return {
      id: row.id,
      curriculumId: row.curriculum_id,
      scope:
        row.scope_kind === "skill" && row.skill_id
          ? { kind: "skill", skillId: row.skill_id }
          : { kind: "overall" },
      mode: row.mode,
      introducedConcepts: parseJson(row.introduced_concepts_json, []),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }
  const id = createId("thr");
  insertEntity(
    db,
    "tutor_threads",
    {
      id,
      curriculumId: curId,
      scopeKind: scope.kind,
      skillId: scope.kind === "skill" ? scope.skillId : null,
      scopeKey: key,
      mode: "study",
      introducedConcepts: [],
      createdAt: nowIso,
      updatedAt: nowIso,
    },
    { json: { introducedConcepts: [] } },
  );
  return {
    id,
    curriculumId: curId,
    scope,
    mode: "study",
    introducedConcepts: [],
    createdAt: nowIso,
    updatedAt: nowIso,
  };
}

export function insertTutorTurn(
  db: DatabaseSync,
  turn: Omit<TutorTurn, "id" | "turnIndex">,
): TutorTurn {
  const max = queryOne<{ max_idx: number | null }>(
    db,
    "SELECT MAX(turn_index) AS max_idx FROM tutor_turns WHERE thread_id=?",
    turn.threadId,
  );
  const rec: TutorTurn = {
    ...turn,
    id: createId("trn"),
    turnIndex: max?.max_idx != null ? max.max_idx + 1 : 0,
  };
  insertEntity(db, "tutor_turns", rec, CODECS.turn);
  return rec;
}

export function clearTutorThread(
  db: DatabaseSync,
  curId: string,
  scope: TutorScope,
  nowIso: string,
): void {
  withTransaction(db, () => {
    const row = queryOne<{ id: string }>(
      db,
      "SELECT id FROM tutor_threads WHERE curriculum_id=? AND scope_key=?",
      curId,
      tutorScopeKey(scope),
    );
    if (!row) return;
    execSql(db, "DELETE FROM tutor_turns WHERE thread_id=?", row.id);
    execSql(
      db,
      "UPDATE tutor_threads SET introduced_concepts_json='[]', updated_at=? WHERE id=?",
      nowIso,
      row.id,
    );
  });
}

type OralCheckRow = {
  id: string;
  curriculum_id: string;
  scope_kind: "overall" | "skill";
  skill_id: string | null;
  scope_key: string;
  check_kind: OralCheckKind;
  status: OralCheckStatus;
  total_questions: number;
  answered_count: number;
  items_json: string;
  verdict_json: string | null;
  prior_status_json: string;
  cost_usd: number;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
};

function hydrateOralCheck(row: OralCheckRow): OralCheckRecord {
  return {
    id: row.id,
    curriculumId: row.curriculum_id,
    scope:
      row.scope_kind === "skill" && row.skill_id
        ? { kind: "skill", skillId: row.skill_id }
        : { kind: "overall" },
    checkKind: row.check_kind,
    status: row.status,
    totalQuestions: row.total_questions,
    answeredCount: row.answered_count,
    items: parseJson<OralCheckQuestionItem[]>(row.items_json, []),
    verdict: parseJson<OralCheckVerdict | null>(row.verdict_json, null),
    priorStatusBySkillId: parseJson<Record<string, MasteryStatus>>(row.prior_status_json, {}),
    costUsd: row.cost_usd,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    completedAt: row.completed_at,
  };
}

export function listOralChecks(
  db: DatabaseSync,
  curId: string,
  scope: TutorScope,
): OralCheckRecord[] {
  return queryAll<OralCheckRow>(
    db,
    "SELECT * FROM oral_checks WHERE curriculum_id=? AND scope_key=? ORDER BY created_at DESC, rowid DESC",
    curId,
    tutorScopeKey(scope),
  ).map(hydrateOralCheck);
}

export function getOralCheck(db: DatabaseSync, curId: string, checkId: string): OralCheckRecord {
  const row = queryOne<OralCheckRow>(
    db,
    "SELECT * FROM oral_checks WHERE id=? AND curriculum_id=?",
    checkId,
    curId,
  );
  if (!row) throw new NotFoundError("Oral check not found.");
  return hydrateOralCheck(row);
}

export function getActiveOralCheck(
  db: DatabaseSync,
  curId: string,
  scope: TutorScope,
): OralCheckRecord | null {
  const row = queryOne<OralCheckRow>(
    db,
    "SELECT * FROM oral_checks WHERE curriculum_id=? AND scope_key=? AND status='in_progress' ORDER BY created_at DESC, rowid DESC LIMIT 1",
    curId,
    tutorScopeKey(scope),
  );
  return row ? hydrateOralCheck(row) : null;
}

export function insertOralCheck(
  db: DatabaseSync,
  check: Omit<OralCheckRecord, "id"> & { id?: string },
): OralCheckRecord {
  const rec: OralCheckRecord = {
    ...check,
    id: check.id ?? createId("chk"),
  };
  execSql(
    db,
    `INSERT INTO oral_checks (
      id, curriculum_id, scope_kind, skill_id, scope_key, check_kind, status,
      total_questions, answered_count, items_json, verdict_json, prior_status_json,
      cost_usd, created_at, updated_at, completed_at
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    rec.id,
    rec.curriculumId,
    rec.scope.kind,
    rec.scope.kind === "skill" ? rec.scope.skillId : null,
    tutorScopeKey(rec.scope),
    rec.checkKind,
    rec.status,
    rec.totalQuestions,
    rec.answeredCount,
    JSON.stringify(rec.items),
    rec.verdict === null ? null : JSON.stringify(rec.verdict),
    JSON.stringify(rec.priorStatusBySkillId),
    rec.costUsd,
    rec.createdAt,
    rec.updatedAt,
    rec.completedAt,
  );
  return rec;
}

export function updateOralCheck(db: DatabaseSync, check: OralCheckRecord): OralCheckRecord {
  const res = execSql(
    db,
    `UPDATE oral_checks
     SET status=?, answered_count=?, items_json=?, verdict_json=?, cost_usd=?, updated_at=?, completed_at=?
     WHERE id=? AND curriculum_id=?`,
    check.status,
    check.answeredCount,
    JSON.stringify(check.items),
    check.verdict === null ? null : JSON.stringify(check.verdict),
    check.costUsd,
    check.updatedAt,
    check.completedAt,
    check.id,
    check.curriculumId,
  );
  if (Number(res.changes) === 0) throw new NotFoundError("Oral check not found.");
  return check;
}

export function abandonActiveOralChecks(
  db: DatabaseSync,
  curId: string,
  scope: TutorScope,
  nowIso: string,
): number {
  return Number(
    execSql(
      db,
      "UPDATE oral_checks SET status='abandoned', updated_at=? WHERE curriculum_id=? AND scope_key=? AND status='in_progress'",
      nowIso,
      curId,
      tutorScopeKey(scope),
    ).changes,
  );
}

export function deleteOralCheck(db: DatabaseSync, curId: string, checkId: string): boolean {
  return (
    Number(
      execSql(db, "DELETE FROM oral_checks WHERE id=? AND curriculum_id=?", checkId, curId).changes,
    ) > 0
  );
}
