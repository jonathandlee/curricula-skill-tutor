# Curricula — AI Skill Tutor Project Overview

Curricula (v2) is a self-hosted, domain-agnostic, mobile-first **AI Skill Tutor Progressive Web App (PWA)** designed for deep, honest mastery of any technical, mathematical, conceptual, or applied subject.

Instead of leaving learning scattered across ephemeral chat threads that praise shallow answers or ambush you with jargon you haven't learned yet, Curricula combines:

- A **prerequisite skill map (DAG)** with transparent 3-dimension mastery tracking
- A **4-stage Socratic tutoring pipeline** audited by an **independent cross-model Critic**
- An **isolated 4-question Placement & Mastery Oral Check** with zero study-chat leakage
- An **FSRS v6 spaced-repetition flashcard system** with highlight-to-card drafting and misconception-driven gap cards
- **SSRF-hardened reading ingestion** (Markdown, web URLs, arXiv, DOI) with reading quizzes and **subject-tailored practice** (including Google Colab `.ipynb` exports)
- **Single-file SQLite storage** (`node:sqlite` in WAL mode), **Bring Your Own Key (BYOK)** model routing across Anthropic, Google Gemini, and OpenRouter, and a **private Discord OAuth2 login lock**

---

## 1. System Architecture

Curricula runs in production as **one lightweight Node.js 22+ process** (serving both the Hono REST API under `/api/*` and the compiled Vite/React PWA static bundle) backed by a **single SQLite database**, sitting behind **Caddy** for automatic Let's Encrypt HTTPS.

```mermaid
flowchart TB
    Browser["Mobile / Desktop PWA\n(Vite + React 19 + Tailwind + KaTeX)"]
    Caddy["Caddy Reverse Proxy\n(Auto HTTPS / TLS + Log Scrubbing)"]
    Server["@curricula/server (Hono + Node 22)\nPort 8787 · API + Static SPA"]
    Core["@curricula/core\nDAG · Mastery · FSRS v6 · Checks · Colab"]
    AiByok["@curricula/ai-byok\nRole Router · 4-Stage Socratic · Oral Check"]
    SQLite[("SQLite (WAL + FK)\ncurricula.db · 16 tables")]
    Discord["Discord OAuth2\nPrivate Login Lock"]
    LLMs["BYOK Providers\nAnthropic · Gemini · OpenRouter"]
    Sources["External Readings\nWeb · arXiv · Crossref DOI"]

    Browser -->|HTTPS| Caddy
    Caddy -->|HTTP 127.0.0.1:8787| Server
    Server --> Core
    Server --> AiByok
    Server --> SQLite
    Server <-->|OAuth2 Login| Discord
    AiByok -->|HTTPS + User API Keys| LLMs
    Server -->|SSRF-Hardened Fetch| Sources
```

### Monorepo Workspace Layout

| Package                                       | Role                                                        | Key Responsibilities                                                                                                                                                                                                                                                                                                                                                                                                          |
| :-------------------------------------------- | :---------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`packages/core`** (`@curricula/core`)       | Pure browser-safe TypeScript domain engine (zero Node APIs) | Zod schemas, collision-free prefixed IDs, prerequisite DAG validator & topological layout, 3-dimension mastery engine, FSRS v6 scheduler (`ts-fsrs`), deterministic Socratic draft checks, currency-safe KaTeX & cloze validators, Colab `.ipynb` generator, and the 7-skill _Mechanistic Interpretability_ starter curriculum.                                                                                               |
| **`packages/ai-byok`** (`@curricula/ai-byok`) | Universal BYOK AI orchestration                             | Verified December 2026 model catalog (Anthropic, Google Gemini API, OpenRouter — no OpenAI), automatic retired-model migration, role-based cross-model router (`tutor`, `critic`, `generator`), USD cost estimation, structured JSON schema validation with retries, 4-stage Socratic pipeline, 4-question Oral Check engine, and prompt builders for curriculum planning, flashcards, reading quizzes, and practice grading. |
| **`apps/server`** (`@curricula/server`)       | Production HTTP API & SPA host                              | Hono HTTP server on Node 22 (`node:sqlite`, WAL mode, `foreign_keys = ON`, savepoint transactions), 36 REST API routes, fail-closed Discord OAuth2 private login lock (with zero-config `local_dev` mode in development), HKDF-SHA256 + AES-256-GCM per-user BYOK key encryption, SSRF-safe reading fetcher, and static SPA serving with cache headers.                                                                       |
| **`apps/web`** (`@curricula/web`)             | Installable mobile-first PWA                                | Vite + React 19 + Tailwind CSS + self-hosted KaTeX math rendering + warm-paper light/dark/system themes + service worker shell. Organized into 4 focused tabs: **Map**, **Tutor**, **Cards**, and **Practice**.                                                                                                                                                                                                               |

---

## 2. Core Learning & Tutoring Mechanics

### A. Domain-Agnostic Prerequisite Skill Map (DAG)

Curricula supports any subject by classifying each curriculum into one of four domain kinds (`computational`, `mathematical`, `conceptual_humanities`, `applied_creative`) and three target depths (`foundations`, `practical_mastery`, `research_frontier`):

- **AI Curriculum Planner**: Generates a validated directed acyclic graph (DAG) of prerequisite skills with topological tiers (`Tier 0`, `Tier 1`, ...), hard/soft dependency edges, concrete mastery criteria, and key terms.
- **Starter Curriculum**: Every new user automatically gets a ready-to-explore 7-skill **Mechanistic Interpretability** curriculum (from _Residual Stream_ and _Superposition_ through _QK/OV Circuits_, _Induction Heads_, _Activation Patching_, and _Sparse Autoencoders_) with starter flashcards, a technical reading, and a NumPy coding exercise.
- **Lifecycle Controls**: Learners can mark skills as _Claimed Known_, reset progress for a single skill or an entire curriculum (choosing whether to keep or wipe threads/cards), or regenerate a curriculum in place with revised goals/depth.

### B. Quality-First 4-Stage Socratic Tutoring Pipeline

Every Tutor turn (`POST /api/curricula/:id/tutor/turn`) runs through a strict verification loop designed to stop common LLM tutoring failure modes (sycophantic praise, wall-of-text multi-question dumps, self-spoiling hints, and ambushing learners with unintroduced downstream jargon):

```mermaid
flowchart LR
    U["Learner Message\n(Study or Test Mode)"] --> S1["Stage 1: Grader\n(role: tutor)\nOutcome · Score · Misconceptions\nOptional Gap Flashcard"]
    S1 --> S2["Stage 2: Tutor Draft\n(role: tutor)\nBounded Context Packet\nExpertise-Band Adapted"]
    S2 --> DET1["Deterministic Pre-Check\n1 Question · No Trailing Text\nNo Sycophancy · No Ambush\nValid KaTeX"]
    DET1 --> S3["Stage 3: Independent Critic\n(role: critic, cross-model)\nAudits 6 Quality Gates\nBlind to Generator Prompt"]
    S3 -->|All 6 Pass| PASS["Deliver Reply\nBadge: verified"]
    S3 -->|Any Defect| S4["Stage 4: Targeted Revision\n(role: tutor, max 1 retry)\nFixes Critic + Det Defects"]
    S4 --> DET2["Re-Check Deterministically\nBadge: revised_and_verified\nor flagged"]
```

1. **Stage 1 — Grader** _(skipped on opening turn)_: Grades the learner's latest answer into `pass`, `partial`, `fail`, or `not_assessed` with strict outcome score clamping (`pass: 0.72–1.0`, `partial: 0.35–0.72`, `fail: 0.0–0.35`), logs concrete misconceptions, resolves previously logged misconceptions when corrected, tracks newly introduced concepts, and optionally drafts a gap flashcard (strictly suppressed on `pass`).
2. **Stage 2 — Tutor Generator**: Drafts the next reply using a bounded context packet tuned to the learner's scope (**Overall Goal** or a single **Skill**), mode (**Study** vs. **Test**), and expertise band (`novice`, `developing`, `proficient`).
3. **Deterministic Pre-Check** (`packages/core/src/socratic/checks.ts`): Runs zero-cost structural checks before calling the Critic:
   - Exactly **one** question mark (`?`, CJK `？`, or Arabic `؟`) outside code blocks and URLs, with zero trailing commentary after it
   - Rejects hollow sycophantic openers (_"Great job!"_, _"Spot on!"_, _"Exactly right!"_, etc.)
   - Blocks unintroduced downstream terms using Unicode-aware boundary matching
   - Validates currency-safe KaTeX math syntax (`$...$`, `$$...$$`)
4. **Stage 3 — Independent Cross-Model Critic**: A stateless critic model (ideally a different provider/family from the tutor, e.g. Gemini critiquing Claude) with **zero visibility** into the tutor's system prompt audits six checks:
   - `no_unintroduced_ambush`
   - `question_well_formed_and_aligned`
   - `no_self_spoil`
   - `matches_expertise_and_mode`
   - `matches_scope`
   - `no_sycophancy`
5. **Stage 4 — Targeted Revision (Max 1 Retry)**: If either deterministic checks or the Critic reject the draft, the tutor performs one targeted rewrite addressing every listed defect, followed by a final deterministic re-check. Every assistant turn persists its verification metadata (`verified`, `revised_and_verified`, or `flagged`, model pair, cross-model status, issues caught) and displays a transparent **Verification Badge** in the UI.

### C. Isolated 4-Question Placement & Mastery Oral Check

Alongside the **Study / Test** chat toggle, learners can launch a structured **4-question Oral Check** (`apps/server/src/routes/oral-checks.ts`) scoped either to the entire curriculum or a single skill:

- **Zero Study-Chat Leakage**: The oral exam author never sees Study chat history, preventing familiarity bias or accidental hint recall.
- **Auto-Selected Check Kind**: Automatically runs as a **Placement Check** (adaptive step-up on pass, step-down on fail) when the target skill/curriculum has no prior assessment evidence, or a **Mastery Check** (systematically covering untested criteria/skills plus a final cross-skill synthesis question) once learning has started.
- **Critic-Gated Questions & Declarative Verdict**: Every question passes the same deterministic + cross-model Critic gate. Finishing synthesizes a declarative **Final Verdict** (zero trailing questions) with empirical score clamping, per-criterion breakdown, recommended next action (`study_gaps`, `next_skill`, or `practice`), and honest mastery updates.

### D. Honest 3-Dimension Mastery Engine

Each skill tracks three independent nullable scores in `[0, 1]` (`packages/core/src/mastery.ts`):

| Dimension             | Updated By                                                | Integrity Guarantees                                                                                                                                                   |
| :-------------------- | :-------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`conceptualScore`** | Tutor turns, Oral Checks, Reading Quizzes, Practice Exams | Failed turns (`<= 0.35`) can **never** promote a score; `not_assessed` turns never alter mastery.                                                                      |
| **`appliedScore`**    | Practice Exercises, Projects, and Exams                   | Tracks hands-on execution separately from verbal explanation.                                                                                                          |
| **`recallScore`**     | FSRS v6 Flashcard Retrievability                          | **Never** inflates `conceptualScore` or `appliedScore`; remains `null` when no active cards have been reviewed so unreviewed decks never falsely mark a skill `rusty`. |

Derived status progression:

- `unassessed` / `claimed_known` (no evidence yet; confidence `0` / `0.3`)
- `novice` (`combined < 0.40`)
- `developing` (`combined >= 0.40`, or capped here whenever any **active high-severity misconception** exists)
- `proficient` (`max(conceptual, applied) >= 0.75` and `combined >= 0.68`)
- `mastered` (requires **both** `conceptualScore >= 0.80` **and** `appliedScore >= 0.85` with no active high misconceptions)
- `rusty` (was `proficient` or `mastered`, but reviewed flashcard `recallScore < 0.65`)

### E. FSRS v6 Spaced Repetition & Highlight-to-Card

- Powered by **`ts-fsrs` v6** with configurable target retention (`0.70–0.98`, default `0.90`) and daily new-card limits (`1–100`, default `15`).
- Supports **Basic** and multi-deletion **Cloze** (`{{c1::...}}`, `{{c2::...}}`) cards with **sibling burying** (reviewing one cloze buries sibling clozes from the same `noteGroupId` until the next UTC day) and **leech flagging** (`>= 6` lapses).
- **Four ways cards enter your deck**:
  1. **Tutor-proposed gap cards** (queued as `proposed` when you miss a concept; approve or dismiss inline in chat or in the Cards tab)
  2. **Highlight-to-Card AI drafting**: Select any text inside a Tutor message or Reading to pop up _"Make Card"_ and have AI draft a clean basic/cloze card in context
  3. **Batch AI generation** for any skill
  4. **Manual creation & full editing** of existing cards

### F. Readings, Reading Quizzes & Domain-Adaptive Practice

- **4 Reading Input Modes**: Pasted Markdown/text, web URL, **arXiv** ID/URL (fetches Atom metadata + LaTeXML HTML preserving math as `$...$`), and **DOI** (fetches Crossref metadata & abstract).
- **Reading Comprehension Quizzes**: Generates skill-tagged questions grounded directly in the reading and feeds graded results back into `conceptualScore` and `misconceptions`.
- **Subject-Tailored Practice**: Generates exercises, projects, or exams matched to the domain (`computational`, `written_analysis`, `problem_set`, `case_study`, `applied_creative`), grades submissions criterion-by-criterion against a structured rubric, and exports **Google Colab `.ipynb`** notebooks (complete with starter code and self-check cells) for computational items.

---

## 3. BYOK AI Providers & Role Routing

Curricula stores zero bundled API credits and strictly supports three BYOK providers:

- **Anthropic** (`claude-haiku-5-5`, `claude-sonnet-5-5`, `claude-opus-5-5`, `claude-fable-5-2`)
- **Google Gemini API** (`gemini-3.5-flash-lite`, `gemini-3.8-flash`, `gemini-4-hydrogen`, `gemini-4-neon`, `gemini-4-carbon`)
- **OpenRouter** (unified access to Anthropic & Gemini models via one key)

Requests are routed by three semantic roles configurable in **Settings**:

- **`tutor`** — Socratic grading, tutoring, and oral checks (default: `claude-sonnet-5-5`)
- **`critic`** — Independent verification of tutor & oral-check drafts (default: `gemini-4-neon`, enabling true cross-model verification when both keys or OpenRouter are configured)
- **`generator`** — Curriculum planning, flashcard drafting, reading quizzes, and practice generation/grading

Entering **even a single API key** works out of the box with graceful fallback routing, and retired model IDs are automatically migrated to current equivalents.

---

## 4. Database Schema (SQLite WAL)

All application state lives in a single SQLite file (`${DATA_DIR}/curricula.db`, schema version 2) with WAL journaling and `PRAGMA foreign_keys = ON`:

| Group                      | Tables                                                                                                                                              |
| :------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Auth & Preferences**     | `users`, `revoked_sessions`, `oauth_states`, `user_preferences` (theme, routes JSON, FSRS settings, encrypted BYOK keys envelope, masked key hints) |
| **Curriculum Graph**       | `curricula`, `skills`, `skill_edges`                                                                                                                |
| **Tutoring & Oral Checks** | `tutor_threads`, `tutor_turns`, `misconceptions`, `oral_checks`                                                                                     |
| **Spaced Repetition**      | `flashcards`                                                                                                                                        |
| **Readings & Practice**    | `readings`, `reading_quizzes`, `practice_items`, `practice_submissions`                                                                             |

---

## 5. REST API Surface (36 Endpoints)

| Category               | Endpoints                                                                                                                                                                                                                                                                                          |
| :--------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Health & Auth**      | `GET /api/health`, `GET /api/auth/me`, `GET /api/auth/discord/start`, `GET /api/auth/discord/callback`, `POST /api/auth/logout`                                                                                                                                                                    |
| **Preferences & Keys** | `GET /api/preferences`, `PUT /api/preferences`                                                                                                                                                                                                                                                     |
| **Curricula & Skills** | `GET /api/curricula`, `POST /api/curricula/plan`, `POST /api/curricula`, `GET /api/curricula/:id`, `POST /api/curricula/:id/reset`, `POST /api/curricula/:id/regenerate`, `DELETE /api/curricula/:id`, `PATCH /api/curricula/:id/skills/:skillId`, `POST /api/curricula/:id/skills/:skillId/reset` |
| **Socratic Tutor**     | `GET /api/curricula/:id/tutor/thread`, `POST /api/curricula/:id/tutor/turn`, `DELETE /api/curricula/:id/tutor/thread`                                                                                                                                                                              |
| **Oral Checks**        | `GET /api/curricula/:id/oral-checks`, `POST /api/curricula/:id/oral-checks/start`, `POST /api/curricula/:id/oral-checks/:checkId/answer`, `POST /api/curricula/:id/oral-checks/:checkId/finish`, `DELETE /api/curricula/:id/oral-checks/:checkId`                                                  |
| **Flashcards**         | `GET /api/curricula/:id/flashcards`, `POST /api/curricula/:id/flashcards`, `POST /api/curricula/:id/flashcards/draft`, `POST /api/curricula/:id/flashcards/generate`, `PATCH /api/curricula/:id/flashcards/:cardId`, `POST /api/curricula/:id/flashcards/:cardId/review`                           |
| **Readings & Quizzes** | `POST /api/curricula/:id/readings`, `POST /api/curricula/:id/readings/:readingId/quiz`, `POST /api/curricula/:id/readings/:readingId/quiz/grade`                                                                                                                                                   |
| **Practice & Colab**   | `POST /api/curricula/:id/practice/generate`, `POST /api/curricula/:id/practice/:itemId/submit`, `GET /api/curricula/:id/practice/:itemId/export.ipynb`                                                                                                                                             |

---

## 6. Security & Privacy Hardening

- **Fail-Closed Production Startup**: When `NODE_ENV=production`, the server refuses to start unless `SESSION_SECRET` (`>= 32` chars) and Discord OAuth2 credentials (`DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET`) are configured.
- **Private Instance Lock**: Enforce `DISCORD_ALLOWED_USER_IDS` (checked on login **and** continuously on every authenticated request) and/or `DISCORD_REQUIRED_GUILD_ID`.
- **Signed Revocable Sessions**: HMAC-SHA256 `HttpOnly; SameSite=Lax; Secure` cookies (30-day TTL) backed by a persistent `revoked_sessions` table so logouts survive restarts, plus single-use DB-backed OAuth `state` nonces and strict same-origin `return_to` sanitization.
- **Encrypted BYOK Keys at Rest**: User API keys are encrypted per user via **HKDF-SHA256** key derivation + **AES-256-GCM** with fresh 96-bit IVs. Raw keys are never returned to the browser (only masked hints like `sk-ant…7890`) and are automatically scrubbed (`[REDACTED]`) from upstream error messages and Caddy logs.
- **Strict CORS & Headers**: Rejects wildcard `*` origins, emits strict `Content-Security-Policy` (`frame-ancestors 'none'`), `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, and `HSTS` at Caddy.
- **SSRF & XSS Protection on Readings**: Strips `<script>`/`<style>` tags, enforces a 5 MB response cap and max 3 redirect hops, validates DNS resolutions on every hop, and blocks loopback, RFC1918, cloud IMDS (`169.254.169.254`), ULA, IPv4-mapped/compatible IPv6, SIIT, NAT64, 6to4, and Teredo ranges.

---

## 7. Next Steps: Deploying to Your VPS

See **[`VPS_DEPLOYMENT.md`](./VPS_DEPLOYMENT.md)** for complete step-by-step instructions to launch Curricula on a fresh Linux VPS with your own custom domain, automatic HTTPS, Discord OAuth2, and optional SQLite data migration.
