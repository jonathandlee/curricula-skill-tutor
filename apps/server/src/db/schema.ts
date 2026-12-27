import type { DatabaseSync } from "node:sqlite";

export const CURRENT_SCHEMA_VERSION = 2;

export const SCHEMA_V1_SQL = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY, username TEXT NOT NULL, display_name TEXT, avatar_url TEXT,
  has_seeded_starter INTEGER NOT NULL DEFAULT 0 CHECK (has_seeded_starter IN (0, 1)),
  created_at TEXT NOT NULL, last_seen_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS revoked_sessions (
  jti TEXT PRIMARY KEY, expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_revoked_sessions_exp ON revoked_sessions (expires_at);
CREATE TABLE IF NOT EXISTS oauth_states (
  nonce TEXT PRIMARY KEY, return_to TEXT NOT NULL DEFAULT '/', expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_oauth_states_exp ON oauth_states (expires_at);
CREATE TABLE IF NOT EXISTS user_preferences (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  theme TEXT NOT NULL DEFAULT 'light' CHECK (theme IN ('light', 'dark', 'system')),
  routes_json TEXT NOT NULL,
  fsrs_retention REAL NOT NULL DEFAULT 0.90 CHECK (fsrs_retention >= 0.70 AND fsrs_retention <= 0.98),
  daily_new_cards INTEGER NOT NULL DEFAULT 15 CHECK (daily_new_cards >= 1 AND daily_new_cards <= 100),
  encrypted_keys_json TEXT, key_hints_json TEXT NOT NULL DEFAULT '{}', updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS curricula (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  slug TEXT NOT NULL, title TEXT NOT NULL, goal_prompt TEXT NOT NULL,
  domain_kind TEXT NOT NULL CHECK (domain_kind IN ('computational', 'mathematical', 'conceptual_humanities', 'applied_creative')),
  target_depth TEXT NOT NULL DEFAULT 'practical_mastery' CHECK (target_depth IN ('foundations', 'practical_mastery', 'research_frontier')),
  assumed_background_json TEXT NOT NULL DEFAULT '[]', created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  UNIQUE (user_id, slug)
);
CREATE INDEX IF NOT EXISTS idx_curricula_user ON curricula (user_id, updated_at DESC);
CREATE TABLE IF NOT EXISTS skills (
  id TEXT PRIMARY KEY, curriculum_id TEXT NOT NULL REFERENCES curricula(id) ON DELETE CASCADE,
  slug TEXT NOT NULL, title TEXT NOT NULL, summary TEXT NOT NULL, tier INTEGER NOT NULL CHECK (tier >= 0),
  mastery_criteria_json TEXT NOT NULL DEFAULT '[]', key_terms_json TEXT NOT NULL DEFAULT '[]',
  introduced_concepts_json TEXT NOT NULL DEFAULT '[]',
  claimed_known INTEGER NOT NULL DEFAULT 0 CHECK (claimed_known IN (0, 1)),
  status TEXT NOT NULL DEFAULT 'unassessed' CHECK (status IN ('unassessed', 'claimed_known', 'novice', 'developing', 'proficient', 'mastered', 'rusty')),
  expertise_band TEXT NOT NULL DEFAULT 'novice' CHECK (expertise_band IN ('novice', 'developing', 'proficient')),
  conceptual_score REAL CHECK (conceptual_score IS NULL OR (conceptual_score >= 0 AND conceptual_score <= 1)),
  applied_score REAL CHECK (applied_score IS NULL OR (applied_score >= 0 AND applied_score <= 1)),
  recall_score REAL CHECK (recall_score IS NULL OR (recall_score >= 0 AND recall_score <= 1)),
  confidence REAL NOT NULL DEFAULT 0 CHECK (confidence >= 0 AND confidence <= 1),
  evidence_count INTEGER NOT NULL DEFAULT 0 CHECK (evidence_count >= 0),
  last_practiced_at TEXT, UNIQUE (curriculum_id, slug)
);
CREATE INDEX IF NOT EXISTS idx_skills_curriculum ON skills (curriculum_id, tier ASC, slug ASC);
CREATE TABLE IF NOT EXISTS skill_edges (
  curriculum_id TEXT NOT NULL REFERENCES curricula(id) ON DELETE CASCADE,
  from_skill_id TEXT NOT NULL REFERENCES skills(id) ON DELETE CASCADE,
  to_skill_id TEXT NOT NULL REFERENCES skills(id) ON DELETE CASCADE,
  strength TEXT NOT NULL DEFAULT 'hard' CHECK (strength IN ('hard', 'soft')),
  PRIMARY KEY (curriculum_id, from_skill_id, to_skill_id), CHECK (from_skill_id != to_skill_id)
);
CREATE TABLE IF NOT EXISTS tutor_threads (
  id TEXT PRIMARY KEY, curriculum_id TEXT NOT NULL REFERENCES curricula(id) ON DELETE CASCADE,
  scope_kind TEXT NOT NULL CHECK (scope_kind IN ('overall', 'skill')),
  skill_id TEXT REFERENCES skills(id) ON DELETE CASCADE,
  scope_key TEXT NOT NULL, mode TEXT NOT NULL DEFAULT 'study' CHECK (mode IN ('study', 'test')),
  introduced_concepts_json TEXT NOT NULL DEFAULT '[]', created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  UNIQUE (curriculum_id, scope_key),
  CHECK ((scope_kind = 'overall' AND skill_id IS NULL) OR (scope_kind = 'skill' AND skill_id IS NOT NULL))
);
CREATE TABLE IF NOT EXISTS tutor_turns (
  id TEXT PRIMARY KEY, thread_id TEXT NOT NULL REFERENCES tutor_threads(id) ON DELETE CASCADE,
  turn_index INTEGER NOT NULL CHECK (turn_index >= 0),
  role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
  mode TEXT NOT NULL CHECK (mode IN ('study', 'test')),
  content_md TEXT NOT NULL, assessment_json TEXT, verification_json TEXT,
  recommended_skill_id TEXT REFERENCES skills(id) ON DELETE SET NULL,
  proposed_card_id TEXT, cost_usd REAL NOT NULL DEFAULT 0, created_at TEXT NOT NULL,
  UNIQUE (thread_id, turn_index)
);
CREATE INDEX IF NOT EXISTS idx_tutor_turns_thread ON tutor_turns (thread_id, turn_index ASC);
CREATE TABLE IF NOT EXISTS misconceptions (
  id TEXT PRIMARY KEY, curriculum_id TEXT NOT NULL REFERENCES curricula(id) ON DELETE CASCADE,
  skill_id TEXT REFERENCES skills(id) ON DELETE CASCADE,
  summary TEXT NOT NULL, learner_quote TEXT,
  severity TEXT NOT NULL CHECK (severity IN ('low', 'medium', 'high')),
  source TEXT NOT NULL CHECK (source IN ('tutor', 'reading_quiz', 'practice')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'resolved')),
  created_at TEXT NOT NULL, resolved_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_misconceptions_active ON misconceptions (curriculum_id, status, skill_id);
CREATE TABLE IF NOT EXISTS flashcards (
  id TEXT PRIMARY KEY, curriculum_id TEXT NOT NULL REFERENCES curricula(id) ON DELETE CASCADE,
  skill_id TEXT NOT NULL REFERENCES skills(id) ON DELETE CASCADE, note_group_id TEXT NOT NULL,
  card_type TEXT NOT NULL CHECK (card_type IN ('basic', 'cloze')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('proposed', 'active', 'suspended', 'archived')),
  source TEXT NOT NULL DEFAULT 'generated' CHECK (source IN ('starter', 'generated', 'misconception', 'manual')),
  proposal_reason TEXT, misconception_id TEXT REFERENCES misconceptions(id) ON DELETE SET NULL,
  front_md TEXT NOT NULL, back_md TEXT NOT NULL, explanation_md TEXT,
  cloze_index INTEGER CHECK (cloze_index IS NULL OR cloze_index >= 1),
  fsrs_state TEXT NOT NULL DEFAULT 'New' CHECK (fsrs_state IN ('New', 'Learning', 'Review', 'Relearning')),
  due_at TEXT NOT NULL, stability REAL NOT NULL DEFAULT 0, difficulty REAL NOT NULL DEFAULT 0,
  scheduled_days INTEGER NOT NULL DEFAULT 0, learning_steps INTEGER NOT NULL DEFAULT 0,
  reps INTEGER NOT NULL DEFAULT 0, lapses INTEGER NOT NULL DEFAULT 0,
  last_review_at TEXT, buried_until TEXT, created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_flashcards_curriculum ON flashcards (curriculum_id, status, due_at);
CREATE TABLE IF NOT EXISTS readings (
  id TEXT PRIMARY KEY, curriculum_id TEXT NOT NULL REFERENCES curricula(id) ON DELETE CASCADE,
  source_kind TEXT NOT NULL CHECK (source_kind IN ('pasted_text', 'url', 'arxiv', 'doi')),
  title TEXT NOT NULL, authors_json TEXT NOT NULL DEFAULT '[]', source_url TEXT, canonical_ref TEXT,
  skill_ids_json TEXT NOT NULL DEFAULT '[]', summary_md TEXT NOT NULL DEFAULT '', content_md TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_readings_curriculum ON readings (curriculum_id, created_at DESC);
CREATE TABLE IF NOT EXISTS reading_quizzes (
  id TEXT PRIMARY KEY, reading_id TEXT NOT NULL REFERENCES readings(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'ready' CHECK (status IN ('ready', 'graded')),
  questions_json TEXT NOT NULL, answers_json TEXT, grading_json TEXT,
  score REAL CHECK (score IS NULL OR (score >= 0 AND score <= 1)), created_at TEXT NOT NULL, graded_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_reading_quizzes_reading ON reading_quizzes (reading_id, created_at DESC);
CREATE TABLE IF NOT EXISTS practice_items (
  id TEXT PRIMARY KEY, curriculum_id TEXT NOT NULL REFERENCES curricula(id) ON DELETE CASCADE,
  item_kind TEXT NOT NULL CHECK (item_kind IN ('exercise', 'project', 'exam')),
  format TEXT NOT NULL CHECK (format IN ('computational', 'written_analysis', 'problem_set', 'case_study', 'applied_creative')),
  title TEXT NOT NULL, prompt_md TEXT NOT NULL, skill_ids_json TEXT NOT NULL DEFAULT '[]',
  rubric_json TEXT NOT NULL, starter_code TEXT, colab_cells_json TEXT,
  estimated_minutes INTEGER NOT NULL DEFAULT 30, created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_practice_items_curriculum ON practice_items (curriculum_id, created_at DESC);
CREATE TABLE IF NOT EXISTS practice_submissions (
  id TEXT PRIMARY KEY, practice_item_id TEXT NOT NULL REFERENCES practice_items(id) ON DELETE CASCADE,
  submission_text TEXT NOT NULL, score REAL NOT NULL CHECK (score >= 0 AND score <= 1),
  passed INTEGER NOT NULL CHECK (passed IN (0, 1)), criterion_results_json TEXT NOT NULL,
  feedback_md TEXT NOT NULL, misconceptions_json TEXT NOT NULL DEFAULT '[]', created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_practice_submissions_item ON practice_submissions (practice_item_id, created_at DESC);
`;

export const SCHEMA_V2_SQL = `
CREATE TABLE IF NOT EXISTS oral_checks (
  id TEXT PRIMARY KEY,
  curriculum_id TEXT NOT NULL REFERENCES curricula(id) ON DELETE CASCADE,
  scope_kind TEXT NOT NULL CHECK (scope_kind IN ('overall', 'skill')),
  skill_id TEXT REFERENCES skills(id) ON DELETE CASCADE,
  scope_key TEXT NOT NULL,
  check_kind TEXT NOT NULL CHECK (check_kind IN ('placement', 'mastery')),
  status TEXT NOT NULL DEFAULT 'in_progress' CHECK (status IN ('in_progress', 'completed', 'abandoned')),
  total_questions INTEGER NOT NULL DEFAULT 4 CHECK (total_questions >= 1 AND total_questions <= 6),
  answered_count INTEGER NOT NULL DEFAULT 0 CHECK (answered_count >= 0),
  items_json TEXT NOT NULL DEFAULT '[]',
  verdict_json TEXT,
  prior_status_json TEXT NOT NULL DEFAULT '{}',
  cost_usd REAL NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  completed_at TEXT,
  CHECK ((scope_kind = 'overall' AND skill_id IS NULL) OR (scope_kind = 'skill' AND skill_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_oral_checks_scope ON oral_checks (curriculum_id, scope_key, created_at DESC);
`;

export function applySchema(db: DatabaseSync): void {
  const row = db.prepare("PRAGMA user_version").get() as { user_version?: number } | undefined;
  const currentVersion = Number(row?.user_version ?? 0);
  if (currentVersion >= CURRENT_SCHEMA_VERSION) return;
  db.exec("BEGIN IMMEDIATE");
  try {
    if (currentVersion < 1) {
      db.exec(SCHEMA_V1_SQL);
    }
    if (currentVersion < 2) {
      db.exec(SCHEMA_V2_SQL);
    }
    db.exec(`PRAGMA user_version = ${CURRENT_SCHEMA_VERSION}`);
    db.exec("COMMIT");
  } catch (err) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // Ignore rollback failure
    }
    throw err;
  }
}
