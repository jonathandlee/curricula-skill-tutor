import {
  type Card,
  createEmptyCard,
  fsrs,
  type Grade,
  generatorParameters,
  Rating,
  State,
} from "ts-fsrs";
import type {
  Flashcard,
  FlashcardRating,
  FsrsStateName,
  ReviewIntervalPreview,
  ReviewIntervalSet,
} from "./types.js";

export const LEECH_LAPSE_THRESHOLD = 6;
export const DEFAULT_FSRS_RETENTION = 0.9;

export interface FsrsCardFields {
  fsrsState: FsrsStateName;
  dueAt: string;
  stability: number;
  difficulty: number;
  scheduledDays: number;
  learningSteps: number;
  reps: number;
  lapses: number;
  lastReviewAt: string | null;
}

export interface StudyQueueOptions {
  skillId?: string | undefined;
  dailyNewLimit?: number | undefined;
  skillTierById?: Readonly<Record<string, number>> | undefined;
}

export interface StudyQueueResult {
  due: Flashcard[];
  dueReviews: Flashcard[];
  unlockedNew: Flashcard[];
  buriedCardIds: string[];
  leechCardIds: string[];
}

const STATE_TO_NUM: Record<FsrsStateName, State> = {
  New: State.New,
  Learning: State.Learning,
  Review: State.Review,
  Relearning: State.Relearning,
};
const NUM_TO_STATE: Record<number, FsrsStateName> = {
  [State.New]: "New",
  [State.Learning]: "Learning",
  [State.Review]: "Review",
  [State.Relearning]: "Relearning",
};
const RATING_TO_GRADE: Record<FlashcardRating, Grade> = {
  1: Rating.Again,
  2: Rating.Hard,
  3: Rating.Good,
  4: Rating.Easy,
};

const createScheduler = (retention: number) =>
  fsrs(
    generatorParameters({
      request_retention: Math.min(0.98, Math.max(0.7, retention)),
      enable_fuzz: false,
    }),
  );

function toTsFsrsCard(fields: FsrsCardFields): Card {
  return {
    due: new Date(fields.dueAt),
    stability: fields.stability,
    difficulty: fields.difficulty,
    scheduled_days: fields.scheduledDays,
    learning_steps: fields.learningSteps,
    reps: fields.reps,
    lapses: fields.lapses,
    state: STATE_TO_NUM[fields.fsrsState],
    ...(fields.lastReviewAt !== null ? { last_review: new Date(fields.lastReviewAt) } : {}),
  };
}

/** Start of the next UTC calendar day (ISO-8601) for sibling burying. */
export function nextUtcDayIso(tsIso: string): string {
  const d = new Date(tsIso);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1)).toISOString();
}

/** Formats duration ms into compact button labels (`1m`, `6h`, `4d`, `1.5mo`). */
export function formatDurationLabel(intervalMs: number): string {
  const mins = Math.max(1, Math.round(intervalMs / 60_000));
  if (mins < 60) return `${mins}m`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.round(hours / 24);
  return days < 30 ? `${days}d` : `${Number((days / 30).toFixed(1))}mo`;
}

export function createNewFsrsCardFields(nowIso: string): FsrsCardFields {
  return {
    fsrsState: "New",
    dueAt: nowIso,
    stability: 0,
    difficulty: 0,
    scheduledDays: 0,
    learningSteps: 0,
    reps: 0,
    lapses: 0,
    lastReviewAt: null,
  };
}

/** Advances a single flashcard through FSRS v6 given rating 1..4. */
export function scheduleFsrsReview(
  card: FsrsCardFields,
  rating: FlashcardRating,
  nowIso: string,
  requestRetention = DEFAULT_FSRS_RETENTION,
): FsrsCardFields {
  const now = new Date(nowIso);
  const base =
    card.fsrsState === "New" && card.reps === 0 ? createEmptyCard(now) : toTsFsrsCard(card);
  const { card: next } = createScheduler(requestRetention).next(base, now, RATING_TO_GRADE[rating]);
  return {
    fsrsState: NUM_TO_STATE[next.state] ?? "New",
    dueAt: next.due.toISOString(),
    stability: next.stability,
    difficulty: next.difficulty,
    scheduledDays: next.scheduled_days,
    learningSteps: next.learning_steps,
    reps: next.reps,
    lapses: next.lapses,
    lastReviewAt: next.last_review ? next.last_review.toISOString() : now.toISOString(),
  };
}

/** Retrievability in [0, 1] for a reviewed card, or `null` if unreviewed (`New`). */
export function computeCardRetrievability(
  card: FsrsCardFields,
  nowIso: string,
  requestRetention = DEFAULT_FSRS_RETENTION,
): number | null {
  if (
    card.fsrsState === "New" ||
    card.lastReviewAt === null ||
    card.stability <= 0 ||
    card.reps <= 0
  ) {
    return null;
  }
  const r = createScheduler(requestRetention).retrievability(toTsFsrsCard(card), new Date(nowIso));
  return Number.isFinite(r) ? Math.round(Math.min(1, Math.max(0, r)) * 10_000) / 10_000 : null;
}

/** Averages retrievability ONLY over reviewed active cards; returns `null` if none (R04). */
export function computeSkillRecallReadiness(
  cards: readonly (FsrsCardFields & Pick<Flashcard, "status">)[],
  nowIso: string,
  requestRetention = DEFAULT_FSRS_RETENTION,
): number | null {
  let sum = 0;
  let count = 0;
  for (const card of cards) {
    if (card.status !== "active") continue;
    const r = computeCardRetrievability(card, nowIso, requestRetention);
    if (r !== null) {
      sum += r;
      count += 1;
    }
  }
  return count === 0 ? null : Math.round((sum / count) * 10_000) / 10_000;
}

/** Previews next intervals for Again / Hard / Good / Easy. */
export function previewReviewIntervals(
  card: FsrsCardFields | null,
  nowIso: string,
  requestRetention = DEFAULT_FSRS_RETENTION,
): ReviewIntervalSet {
  const now = new Date(nowIso);
  const base =
    card === null || (card.fsrsState === "New" && card.reps === 0)
      ? createEmptyCard(now)
      : toTsFsrsCard(card);
  const repeated = createScheduler(requestRetention).repeat(base, now);
  const toPreview = (rating: FlashcardRating): ReviewIntervalPreview => {
    const next = repeated[RATING_TO_GRADE[rating]].card;
    const intervalMs = Math.max(0, next.due.getTime() - now.getTime());
    return {
      rating,
      dueAt: next.due.toISOString(),
      scheduledDays: next.scheduled_days,
      intervalMs,
      label: formatDurationLabel(intervalMs),
    };
  };
  return { again: toPreview(1), hard: toPreview(2), good: toPreview(3), easy: toPreview(4) };
}

/** Builds due review + tier-ordered new card study queue with sibling burying. */
export function buildStudyQueue(
  cards: readonly Flashcard[],
  nowIso: string,
  options: StudyQueueOptions = {},
): StudyQueueResult {
  const nowMs = Date.parse(nowIso);
  const dailyNewLimit = Math.max(0, options.dailyNewLimit ?? 15);
  const tierById = options.skillTierById ?? {};
  const dueReviews: Array<{ card: Flashcard; dueMs: number }> = [];
  const candidateNew: Array<{ card: Flashcard; tier: number }> = [];
  const buriedCardIds: string[] = [];
  const leechCardIds: string[] = [];

  for (const card of cards) {
    if (card.status !== "active") continue;
    if (options.skillId !== undefined && card.skillId !== options.skillId) continue;
    if (card.lapses >= LEECH_LAPSE_THRESHOLD) leechCardIds.push(card.id);
    if (card.buriedUntil !== null && Date.parse(card.buriedUntil) > nowMs) {
      buriedCardIds.push(card.id);
      continue;
    }
    if (card.fsrsState === "New" && card.reps === 0) {
      candidateNew.push({ card, tier: tierById[card.skillId] ?? 0 });
    } else {
      const dueMs = Date.parse(card.dueAt);
      if (dueMs <= nowMs) dueReviews.push({ card, dueMs });
    }
  }

  dueReviews.sort((a, b) => a.dueMs - b.dueMs || a.card.id.localeCompare(b.card.id));
  candidateNew.sort(
    (a, b) =>
      a.tier - b.tier ||
      a.card.createdAt.localeCompare(b.card.createdAt) ||
      a.card.id.localeCompare(b.card.id),
  );
  const sortedDue = dueReviews.map((x) => x.card);
  const unlockedNew = candidateNew.slice(0, dailyNewLimit).map((x) => x.card);
  return {
    due: [...sortedDue, ...unlockedNew],
    dueReviews: sortedDue,
    unlockedNew,
    buriedCardIds: buriedCardIds.sort(),
    leechCardIds: leechCardIds.sort(),
  };
}
