# Curricula: ML-Augmented Skill Tutor Website

Curricula is a Bring Your Own Model learning app. You give Curricula a goal, a topic, or an objective you want to learn about, and it designs a custom learning path for you by breaking down your objective recursively into a DAG Skill map.

Initially, Curricula starts as a socratic tutor that evaluates you in two phases. First, it makes an initial evaluation of your skill, starting with the simplest blocks of the Skill Map and adjusting as you show proficiency in order to target your weaknesses. Once this phase is complete, you are free to:

- Continue with targetted socratic tutor discussions on every single sub-topic, to test your ability to explain and reason about the fundamentals of your topic
- Generate flashcards, or write your own! Simple select text on screen and click generate to generate a new flash card for socratic tutor topics you don't understand, or make your own manually (I recommended this because I think doing it manually helps it stick in your mind better)
- The model searches the web for relevant courses from universities, looking for readings and papers that you can read to help bolster your own knowledge. I try to keep this AI-free, so rather than having LLM synthesis of papers, I recommend doing reading of the human written papers
- The model also searches courses for exercises, colab notebooks, tests, projects, and anything else available to help your long term implementation brain in addition to short term recall via cards/tutor.
- Finally, you can save your progress and login via discord, as well as give your course hashes to your friends if you really like the structure of the course that was generated.

If you're interested in AI generated explanation of architecture or how to host this yourself, please view here:

- **Full Project & Architecture Explanation**: [`PROJECT_OVERVIEW.md`](./PROJECT_OVERVIEW.md)
- **Custom-Domain VPS Deployment Guide**: [`VPS_DEPLOYMENT.md`](./VPS_DEPLOYMENT.md)

---

## Key Features

- **Prerequisite Skill Map (DAG)**: AI-planned or starter skill graphs with topological tiers, hard/soft prerequisites, in-place curriculum regeneration, and per-skill or full-curriculum progress reset.
- **4-Stage Socratic Tutor + Independent Critic**: Grader → Tutor Draft → Deterministic Pre-Check (1 question, zero sycophancy, zero unintroduced downstream jargon, valid KaTeX) → Independent Cross-Model Critic → Conditional Targeted Revision (max 1 retry).
- **Isolated 4-Question Placement & Mastery Oral Check**: Zero leakage from Study chat history, adaptive placement or criterion-coverage mastery checks, and declarative final verdicts with skill deltas.
- **Honest 3-Dimension Mastery Engine**: Separate `conceptual`, `applied`, and `recall` scores so flashcard drilling never inflates understanding and failed turns never promote mastery.
- **FSRS v6 Flashcards & Highlight-to-Card**: Basic & multi-cloze cards, sibling burying, leech flagging, tutor-proposed gap cards, highlight-to-card AI drafting, and manual card composer/editor.
- **SSRF-Hardened Readings & Practice**: Ingest pasted Markdown, URLs, arXiv papers (with LaTeXML math), or DOIs; generate reading quizzes, rubric-graded practice items, and Google Colab `.ipynb` exports.
- **BYOK Across 3 Providers**: Anthropic, Google Gemini API, and OpenRouter with role-based routing (`tutor`, `critic`, `generator`) and HKDF-SHA256 + AES-256-GCM encrypted key storage at rest.

---

## Monorepo Architecture

- **`packages/core`** (`@curricula/core`): Pure browser-safe domain types, Zod schemas, DAG validator/layout, 3-dimension mastery engine, FSRS v6 scheduler, deterministic Socratic checks, KaTeX/cloze validators, Colab `.ipynb` exporter, and starter curriculum.
- **`packages/ai-byok`** (`@curricula/ai-byok`): Dec 2026 BYOK model catalog, role-based cross-model router, 4-stage Socratic pipeline, 4-question Oral Check engine, and structured prompt modules.
- **`apps/server`** (`@curricula/server`): Hono HTTP API (port `8787`) backed by Node 22 built-in `node:sqlite` (WAL mode + foreign keys), Discord OAuth2 private login lock, AES-256-GCM BYOK key vault, SSRF-safe reading extractor, and static SPA serving.
- **`apps/web`** (`@curricula/web`): Vite + React 19 + Tailwind CSS + self-hosted KaTeX installable mobile-first PWA with 4 screens: **Map**, **Tutor**, **Cards**, and **Practice**.
- **`deploy/`**: Optional bare-metal Linux `systemd` service unit, host Caddyfile snippet, and repeatable deploy script.

---

## Quick Start (Local Development)

Requires **Node.js `>= 22.13`** and **pnpm `>= 9`**.

```bash
pnpm install
pnpm dev
```

- Web PWA: `http://localhost:5173`
- API Server: `http://localhost:8787`

When `DISCORD_CLIENT_ID` and `DISCORD_CLIENT_SECRET` are unset in development, the server runs automatically in single-user `local_dev` mode. Add your Anthropic, Gemini, or OpenRouter API key in **Settings** to enable AI features.

---

## Quick Deploy to a VPS with a Custom Domain (Docker + Caddy)

Point your custom domain's DNS `A` record at your VPS IP and register `https://tutor.yourdomain.com/api/auth/discord/callback` in the Discord Developer Portal, then:

```bash
cd apps/server
cp .env.example .env
chmod 600 .env
# Edit .env with APP_DOMAIN, ACME_EMAIL, PUBLIC_BASE_URL, ALLOWED_ORIGINS,
# SESSION_SECRET, ENCRYPTION_KEY, DISCORD_CLIENT_ID, DISCORD_CLIENT_SECRET,
# and DISCORD_ALLOWED_USER_IDS
docker compose up -d --build
curl -fsS https://tutor.yourdomain.com/api/health
```

See **[`VPS_DEPLOYMENT.md`](./VPS_DEPLOYMENT.md)** for full Docker, bare-metal `systemd`, existing Nginx/Caddy proxy, and SQLite migration instructions.

---

## Verification Commands

```bash
pnpm typecheck
pnpm lint
pnpm test
pnpm build
```
