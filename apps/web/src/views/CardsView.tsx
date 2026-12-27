import {
  type Flashcard,
  type FlashcardRating,
  previewReviewIntervals,
  type ReviewIntervalSet,
  type SkillNode,
} from "@curricula/core";
import {
  Check,
  Eye,
  Inbox,
  Loader2,
  PauseCircle,
  Pencil,
  PlayCircle,
  Plus,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { MathMarkdown } from "../components/MathMarkdown";
import type { ToastTone } from "../components/Toast";
import { EmptyCard, MissingKeyBanner } from "../components/UiHelpers";
import { ApiError, api, type FlashcardsListResponse } from "../lib/api";

export interface CardsViewProps {
  curriculumId: string;
  skills: readonly SkillNode[];
  initialSkillFilter: string | null;
  refreshVersion?: number | undefined;
  onClearInitialSkillFilter: () => void;
  onSkillUpdated: (skill: SkillNode) => void;
  onCardsSynced: (data: FlashcardsListResponse) => void;
  onOpenNewCard?: ((defaultSkillId?: string) => void) | undefined;
  onEditCard?: ((card: Flashcard) => void) | undefined;
  onOpenSettings: () => void;
  onNotify: (message: string, tone?: ToastTone) => void;
}

const RATING_BUTTONS: ReadonlyArray<{
  rating: FlashcardRating;
  key: keyof ReviewIntervalSet;
  label: string;
  toneClass: string;
}> = [
  {
    rating: 1,
    key: "again",
    label: "Again",
    toneClass:
      "border-[var(--status-alert)]/40 text-[var(--status-alert)] hover:bg-[var(--status-alert-soft)]",
  },
  {
    rating: 2,
    key: "hard",
    label: "Hard",
    toneClass:
      "border-[var(--accent-ochre)]/40 text-[var(--accent-ochre)] hover:bg-[var(--accent-ochre-soft)]",
  },
  {
    rating: 3,
    key: "good",
    label: "Good",
    toneClass:
      "border-[var(--accent-primary)]/45 bg-[var(--accent-primary-soft)]/70 text-[var(--accent-primary)] hover:bg-[var(--accent-primary-soft)]",
  },
  {
    rating: 4,
    key: "easy",
    label: "Easy",
    toneClass:
      "border-[var(--status-mastered)]/40 text-[var(--status-mastered)] hover:bg-[var(--status-mastered-soft)]",
  },
];

export function CardsView({
  curriculumId,
  skills,
  initialSkillFilter,
  refreshVersion = 0,
  onClearInitialSkillFilter,
  onSkillUpdated,
  onCardsSynced,
  onOpenNewCard,
  onEditCard,
  onOpenSettings,
  onNotify,
}: CardsViewProps) {
  const [data, setData] = useState<FlashcardsListResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [viewMode, setViewMode] = useState<"study" | "browse">("study");
  const [skillFilter, setSkillFilter] = useState<string>(initialSkillFilter ?? "all");
  const [revealedCardId, setRevealedCardId] = useState<string | null>(null);
  const [submittingRating, setSubmittingRating] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [busyCardId, setBusyCardId] = useState<string | null>(null);
  const [missingKey, setMissingKey] = useState(false);

  const skillById = useMemo(() => new Map(skills.map((s) => [s.id, s])), [skills]);

  useEffect(() => {
    if (initialSkillFilter) {
      setSkillFilter(initialSkillFilter);
      onClearInitialSkillFilter();
    }
  }, [initialSkillFilter, onClearInitialSkillFilter]);

  const loadCards = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.listFlashcards(curriculumId);
      setData(res);
      onCardsSynced(res);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "Could not load flashcards.", "error");
    } finally {
      setLoading(false);
    }
  }, [curriculumId, onCardsSynced, onNotify]);

  useEffect(() => {
    void refreshVersion;
    void loadCards();
  }, [loadCards, refreshVersion]);

  const filterBySkill = useCallback(
    (cards: readonly Flashcard[]) =>
      skillFilter === "all" ? cards : cards.filter((c) => c.skillId === skillFilter),
    [skillFilter],
  );

  const proposedCards = useMemo(() => filterBySkill(data?.proposed ?? []), [data, filterBySkill]);
  const dueQueue = useMemo(() => filterBySkill(data?.due ?? []), [data, filterBySkill]);
  const browseCards = useMemo(
    () =>
      filterBySkill(
        (data?.all ?? []).filter((c) => c.status !== "archived" && c.status !== "proposed"),
      ),
    [data, filterBySkill],
  );

  const currentCard: Flashcard | null = dueQueue[0] ?? null;
  const revealed = currentCard !== null && revealedCardId === currentCard.id;

  const activeIntervals: ReviewIntervalSet | null = useMemo(() => {
    if (!currentCard) return null;
    return (
      data?.intervalsByCardId[currentCard.id] ??
      previewReviewIntervals(currentCard, new Date().toISOString())
    );
  }, [currentCard, data]);

  const handleRate = useCallback(
    async (rating: FlashcardRating) => {
      if (!currentCard || submittingRating) return;
      setSubmittingRating(true);
      try {
        const res = await api.reviewFlashcard(curriculumId, currentCard.id, rating);
        onSkillUpdated(res.updatedSkill);
        setRevealedCardId(null);
        const refreshed = await api.listFlashcards(curriculumId);
        setData(refreshed);
        onCardsSynced(refreshed);
      } catch (err) {
        onNotify(err instanceof Error ? err.message : "Could not record review.", "error");
      } finally {
        setSubmittingRating(false);
      }
    },
    [curriculumId, currentCard, onCardsSynced, onNotify, onSkillUpdated, submittingRating],
  );

  useEffect(() => {
    if (viewMode !== "study" || !currentCard) return;
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      if (event.code === "Space" && !revealed) {
        event.preventDefault();
        setRevealedCardId(currentCard.id);
        return;
      }
      if (revealed && !submittingRating) {
        if (event.key === "1") void handleRate(1);
        else if (event.key === "2") void handleRate(2);
        else if (event.key === "3") void handleRate(3);
        else if (event.key === "4") void handleRate(4);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [viewMode, currentCard, revealed, submittingRating, handleRate]);

  const handleCardStatus = async (
    cardId: string,
    status: "active" | "suspended" | "archived",
    message: string,
  ) => {
    setBusyCardId(cardId);
    try {
      await api.patchFlashcard(curriculumId, cardId, { status });
      const refreshed = await api.listFlashcards(curriculumId);
      setData(refreshed);
      onCardsSynced(refreshed);
      onNotify(message, status === "active" ? "success" : "info");
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "Could not update flashcard.", "error");
    } finally {
      setBusyCardId(null);
    }
  };

  const handleGenerate = async () => {
    if (generating) return;
    setGenerating(true);
    setMissingKey(false);
    try {
      const targetSkillIds =
        skillFilter !== "all" ? [skillFilter] : skills.slice(0, 3).map((s) => s.id);
      const res = await api.generateFlashcards(curriculumId, {
        skillIds: targetSkillIds,
        countPerSkill: 2,
      });
      const refreshed = await api.listFlashcards(curriculumId);
      setData(refreshed);
      onCardsSynced(refreshed);
      onNotify(
        `Generated ${res.cards.length} new flashcard${res.cards.length === 1 ? "" : "s"}.`,
        "success",
      );
    } catch (err) {
      if (
        err instanceof ApiError &&
        (err.code === "MISSING_API_KEY" || err.message.toLowerCase().includes("api key"))
      ) {
        setMissingKey(true);
      }
      onNotify(err instanceof Error ? err.message : "Could not generate cards.", "error");
    } finally {
      setGenerating(false);
    }
  };

  return (
    <div className="space-y-5">
      {proposedCards.length > 0 ? (
        <section
          aria-label="Suggested flashcards"
          className="rounded-2xl border border-[var(--accent-ochre)]/35 bg-[var(--accent-ochre-soft)]/55 p-4 sm:p-5"
        >
          <div className="mb-3 flex items-center gap-2">
            <Inbox className="h-4 w-4 text-[var(--accent-ochre)]" aria-hidden="true" />
            <h2 className="font-serif text-base font-semibold">
              Suggested from your sessions ({proposedCards.length})
            </h2>
          </div>

          <div className="space-y-3">
            {proposedCards.map((card) => {
              const isBusy = busyCardId === card.id;
              return (
                <div key={card.id} className="paper-card rounded-xl p-3.5">
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <span className="badge badge-muted">
                          {skillById.get(card.skillId)?.title ?? "Skill"}
                        </span>
                        {card.proposalReason ? (
                          <span className="text-[var(--accent-ochre)]">{card.proposalReason}</span>
                        ) : null}
                      </div>
                      <MathMarkdown
                        content={card.frontMd}
                        clozeMode="hidden"
                        activeClozeIndex={card.clozeIndex ?? 1}
                      />
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() =>
                          void handleCardStatus(card.id, "active", "Card added to your study deck.")
                        }
                        className="btn-primary px-3.5 text-xs"
                      >
                        <Check className="h-4 w-4" aria-hidden="true" />
                        Approve
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() =>
                          void handleCardStatus(card.id, "archived", "Suggestion dismissed.")
                        }
                        className="btn-secondary px-3 text-xs"
                      >
                        <X className="h-4 w-4" aria-hidden="true" />
                        Dismiss
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      ) : null}

      <section className="paper-card flex flex-col gap-2.5 rounded-2xl p-3.5 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0 flex-1">
          <label htmlFor="cards-skill-filter" className="sr-only">
            Filter cards by skill
          </label>
          <select
            id="cards-skill-filter"
            aria-label="Filter cards by skill"
            value={skillFilter}
            onChange={(e) => setSkillFilter(e.target.value)}
            className="field-input h-11 w-full px-3 text-sm sm:max-w-xs"
          >
            <option value="all">All skills ({data?.due.length ?? 0} due)</option>
            {skills.map((skill) => (
              <option key={skill.id} value={skill.id}>
                {skill.title}
              </option>
            ))}
          </select>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <fieldset className="seg-group">
            <legend className="sr-only">Cards view mode</legend>
            <button
              type="button"
              aria-pressed={viewMode === "study"}
              onClick={() => setViewMode("study")}
              className={`seg-btn ${viewMode === "study" ? "seg-btn-active" : ""}`}
            >
              Study ({dueQueue.length})
            </button>
            <button
              type="button"
              aria-pressed={viewMode === "browse"}
              onClick={() => setViewMode("browse")}
              className={`seg-btn ${viewMode === "browse" ? "seg-btn-active" : ""}`}
            >
              Browse ({browseCards.length})
            </button>
          </fieldset>

          {onOpenNewCard ? (
            <button
              type="button"
              onClick={() => onOpenNewCard(skillFilter !== "all" ? skillFilter : undefined)}
              className="btn-primary px-3.5 text-xs font-semibold"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              Add Card
            </button>
          ) : null}

          <button
            type="button"
            disabled={generating}
            onClick={() => void handleGenerate()}
            className="btn-secondary px-3.5 text-xs font-semibold"
          >
            {generating ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            ) : (
              <Sparkles className="h-4 w-4 text-[var(--accent-primary)]" aria-hidden="true" />
            )}
            {generating ? "Generating..." : "Generate Cards"}
          </button>
        </div>
      </section>

      {missingKey ? (
        <MissingKeyBanner
          text="Add an API key in Settings to generate new cards."
          onOpenSettings={onOpenSettings}
        />
      ) : null}

      {loading ? (
        <div className="paper-card flex items-center justify-center gap-2 rounded-2xl p-10 text-sm text-[var(--ink-muted)]">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          Loading flashcards...
        </div>
      ) : viewMode === "study" ? (
        currentCard ? (
          <section aria-label="Active flashcard" className="mx-auto max-w-2xl space-y-4">
            <div className="flex items-center justify-between px-1 text-xs text-[var(--ink-muted)]">
              <span className="font-medium text-[var(--ink-secondary)]">
                {skillById.get(currentCard.skillId)?.title ?? "Study Card"}
              </span>
              <span>
                1 of {dueQueue.length} due ·{" "}
                {currentCard.cardType === "cloze" ? "Fill in the blank" : "Question"}
              </span>
            </div>

            <div className="paper-card rounded-2xl p-6 sm:p-8">
              <div data-testid="flashcard-front" className="min-h-[100px] text-base">
                <MathMarkdown
                  content={currentCard.frontMd}
                  clozeMode={revealed ? "revealed" : "hidden"}
                  activeClozeIndex={currentCard.clozeIndex ?? 1}
                />
              </div>

              {!revealed ? (
                <div className="mt-8 border-t border-[var(--border-subtle)] pt-5">
                  <button
                    type="button"
                    onClick={() => setRevealedCardId(currentCard.id)}
                    className="btn-primary min-h-[48px] w-full px-5 text-sm"
                  >
                    <Eye className="h-4 w-4" aria-hidden="true" />
                    Show Answer
                    <span className="hidden text-xs opacity-75 sm:inline">(Space)</span>
                  </button>
                </div>
              ) : (
                <div className="mt-6 space-y-5 border-t border-[var(--border-subtle)] pt-5">
                  <div data-testid="flashcard-back" className="space-y-2">
                    <div className="section-label">Answer</div>
                    <MathMarkdown content={currentCard.backMd} />
                  </div>

                  {currentCard.explanationMd ? (
                    <div className="recessed-panel p-3.5 text-sm text-[var(--ink-secondary)]">
                      <MathMarkdown content={currentCard.explanationMd} />
                    </div>
                  ) : null}

                  <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                    {RATING_BUTTONS.map((btn) => (
                      <button
                        key={btn.rating}
                        type="button"
                        disabled={submittingRating}
                        onClick={() => void handleRate(btn.rating)}
                        className={`flex min-h-[54px] flex-col items-center justify-center rounded-xl border px-3 py-2 transition-colors ${btn.toneClass}`}
                      >
                        <span className="text-sm font-semibold">{btn.label}</span>
                        <span className="mt-0.5 text-[11px] opacity-80">
                          {activeIntervals ? activeIntervals[btn.key].label : ""}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </section>
        ) : (
          <EmptyCard
            title="All caught up"
            body={`No cards are due right now${skillFilter !== "all" ? " for this skill" : ""}. Add your own card, generate fresh cards, or return to the Tutor.`}
            action={
              onOpenNewCard ? (
                <button
                  type="button"
                  onClick={() => onOpenNewCard(skillFilter !== "all" ? skillFilter : undefined)}
                  className="btn-primary px-4 text-sm"
                >
                  <Plus className="h-4 w-4" aria-hidden="true" />
                  Add Card
                </button>
              ) : undefined
            }
          />
        )
      ) : (
        <section aria-label="Browse cards" className="space-y-2.5">
          {browseCards.length === 0 ? (
            <div className="paper-card rounded-2xl p-8 text-center text-sm text-[var(--ink-muted)]">
              No active flashcards yet.
            </div>
          ) : (
            browseCards.map((card) => {
              const isBusy = busyCardId === card.id;
              return (
                <article key={card.id} className="paper-card rounded-2xl p-4">
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                    <div className="min-w-0 flex-1 space-y-2">
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <span className="badge badge-muted">
                          {skillById.get(card.skillId)?.title ?? "Skill"}
                        </span>
                        <span className="text-[var(--ink-muted)]">
                          {card.status === "suspended"
                            ? "Paused"
                            : card.fsrsState === "New"
                              ? "New"
                              : `${card.reps} review${card.reps === 1 ? "" : "s"}`}
                        </span>
                      </div>
                      <MathMarkdown
                        content={card.frontMd}
                        clozeMode="revealed"
                        activeClozeIndex={card.clozeIndex ?? 1}
                      />
                    </div>

                    <div className="flex items-center gap-1.5">
                      {onEditCard ? (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => onEditCard(card)}
                          aria-label="Edit card"
                          className="btn-secondary h-10 w-10 min-h-[40px] p-0"
                        >
                          <Pencil
                            className="h-4 w-4 text-[var(--ink-secondary)]"
                            aria-hidden="true"
                          />
                        </button>
                      ) : null}
                      {card.status === "suspended" ? (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleCardStatus(card.id, "active", "Card resumed.")}
                          aria-label="Resume card"
                          className="btn-secondary h-10 w-10 min-h-[40px] p-0"
                        >
                          <PlayCircle
                            className="h-4 w-4 text-[var(--accent-primary)]"
                            aria-hidden="true"
                          />
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() =>
                            void handleCardStatus(card.id, "suspended", "Card paused.")
                          }
                          aria-label="Pause card"
                          className="btn-secondary h-10 w-10 min-h-[40px] p-0"
                        >
                          <PauseCircle
                            className="h-4 w-4 text-[var(--ink-muted)]"
                            aria-hidden="true"
                          />
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleCardStatus(card.id, "archived", "Card archived.")}
                        aria-label="Archive card"
                        className="btn-secondary h-10 w-10 min-h-[40px] p-0 hover:text-[var(--status-alert)]"
                      >
                        <Trash2 className="h-4 w-4" aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                </article>
              );
            })
          )}
        </section>
      )}
    </div>
  );
}
