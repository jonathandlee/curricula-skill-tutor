import {
  deriveOralCheckKind,
  type Flashcard,
  type MisconceptionRecord,
  type OralCheckKind,
  type OralCheckRecord,
  type SkillEdge,
  type SkillNode,
  selectNextRecommendedSkillId,
  type TutorScope,
  tutorScopeKey,
} from "@curricula/core";
import { ArrowLeft, ArrowRight, Loader2, Send, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiError, api } from "../lib/api";
import { MathMarkdown } from "./MathMarkdown";
import { OralCheckVerdictCard, PastChecksList } from "./OralCheckVerdict";
import { type SelectionCardPayload, SelectionCardPopover } from "./SelectionCardPopover";
import type { ToastTone } from "./Toast";
import { MissingKeyBanner, ProposedCardNotice } from "./UiHelpers";
import { VerificationBadge } from "./VerificationBadge";

export interface OralCheckPanelProps {
  curriculumId: string;
  curriculumTitle: string;
  scope: TutorScope;
  skills: readonly SkillNode[];
  edges?: readonly SkillEdge[] | undefined;
  activeCheck: OralCheckRecord | null;
  history: readonly OralCheckRecord[];
  suggestedKind?: OralCheckKind | undefined;
  loading?: boolean | undefined;
  proposedCardsById: Readonly<Record<string, Flashcard>>;
  onCheckStateChange?:
    | ((update: {
        activeCheck: OralCheckRecord | null;
        history?: OralCheckRecord[];
        suggestedKind?: OralCheckKind;
      }) => void)
    | undefined;
  onSkillsUpdated: (
    updatedSkills: readonly SkillNode[],
    activeMisconceptions?: MisconceptionRecord[],
  ) => void;
  onProposedCardCreated: (card: Flashcard) => void;
  onProposedCardDecided: (card: Flashcard) => void;
  onMakeCardFromSelection?: ((payload: SelectionCardPayload) => void) | undefined;
  onBackToStudy: (targetScope?: TutorScope) => void;
  onOpenSettings: () => void;
  onNotify: (message: string, tone?: ToastTone) => void;
}

const PROGRESS_SLOTS = ["q1", "q2", "q3", "q4", "q5", "q6"] as const;

function isMissingKeyError(err: unknown): boolean {
  return (
    err instanceof ApiError &&
    (err.code === "MISSING_API_KEY" || err.message.toLowerCase().includes("api key"))
  );
}

function formatAnswerOutcome(outcome: "pass" | "partial" | "fail"): {
  label: string;
  tone: string;
  segmentTone: string;
} {
  if (outcome === "pass") {
    return { label: "Solid", tone: "badge-mastered", segmentTone: "bg-[var(--status-mastered)]" };
  }
  if (outcome === "partial") {
    return { label: "Partial", tone: "badge-ochre", segmentTone: "bg-[var(--accent-ochre)]" };
  }
  return { label: "Gap", tone: "badge-alert", segmentTone: "bg-[var(--status-alert)]" };
}

export function OralCheckPanel({
  curriculumId,
  curriculumTitle,
  scope,
  skills,
  edges = [],
  activeCheck: activeCheckProp,
  history: historyProp,
  suggestedKind: suggestedKindProp,
  loading = false,
  proposedCardsById,
  onCheckStateChange,
  onSkillsUpdated,
  onProposedCardCreated,
  onProposedCardDecided,
  onMakeCardFromSelection,
  onBackToStudy,
  onOpenSettings,
  onNotify,
}: OralCheckPanelProps) {
  const [activeCheck, setActiveCheck] = useState<OralCheckRecord | null>(activeCheckProp);
  const [historyList, setHistoryList] = useState<OralCheckRecord[]>([...historyProp]);
  const [viewedVerdict, setViewedVerdict] = useState<OralCheckRecord | null>(null);
  const [localCards, setLocalCards] = useState<Record<string, Flashcard>>({});
  const [answerDraft, setAnswerDraft] = useState("");
  const [starting, setStarting] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [finishing, setFinishing] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [decidingCardId, setDecidingCardId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [missingKey, setMissingKey] = useState(false);

  const feedContainerRef = useRef<HTMLElement | null>(null);
  const feedEndRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const scopeKey = tutorScopeKey(scope);

  const historySig = historyProp.map((h) => `${h.id}:${h.updatedAt}`).join("|");
  const historyPropRef = useRef(historyProp);
  historyPropRef.current = historyProp;

  useEffect(() => {
    setActiveCheck(activeCheckProp);
  }, [activeCheckProp]);

  useEffect(() => {
    void historySig;
    setHistoryList([...historyPropRef.current]);
  }, [historySig]);

  useEffect(() => {
    void scopeKey;
    setViewedVerdict(null);
    setAnswerDraft("");
    setConfirmCancel(false);
    setErrorMsg(null);
    setMissingKey(false);
  }, [scopeKey]);

  const skillById = useMemo(() => new Map(skills.map((s) => [s.id, s])), [skills]);
  const activeSkill = scope.kind === "skill" ? (skillById.get(scope.skillId) ?? null) : null;
  const targetTitle = activeSkill ? activeSkill.title : curriculumTitle;
  const fallbackKind = useMemo(() => deriveOralCheckKind(scope, skills), [scope, skills]);
  const effectiveSuggestedKind = suggestedKindProp ?? fallbackKind;
  const displayKind: OralCheckKind =
    activeCheck?.checkKind ?? viewedVerdict?.checkKind ?? effectiveSuggestedKind;

  const allProposedCards = useMemo(
    () => ({ ...proposedCardsById, ...localCards }),
    [proposedCardsById, localCards],
  );

  const resolveItemContext = useCallback(
    (contextId: string) => {
      const idx = Number(contextId);
      const item = activeCheck?.items.find((q) => q.questionIndex === idx);
      if (!item) return null;
      const skillId = item.targetSkillId ?? (scope.kind === "skill" ? scope.skillId : undefined);
      return { contextMd: item.questionMd, ...(skillId ? { skillId } : {}) };
    },
    [activeCheck, scope],
  );

  useEffect(() => {
    if (
      activeCheck &&
      (activeCheck.items.length > 0 || submitting || finishing) &&
      typeof feedEndRef.current?.scrollIntoView === "function"
    ) {
      feedEndRef.current.scrollIntoView({ behavior: "smooth", block: "end" });
    }
  }, [activeCheck, submitting, finishing]);

  const syncTextareaHeight = (el: HTMLTextAreaElement | null) => {
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(180, Math.max(48, el.scrollHeight))}px`;
  };

  const applyCompletedCheck = (
    completed: OralCheckRecord,
    updatedSkills: SkillNode[],
    activeMisconceptions: MisconceptionRecord[],
  ) => {
    const updatedById = new Map(updatedSkills.map((s) => [s.id, s]));
    const mergedSkills = skills.map((s) => updatedById.get(s.id) ?? s);
    const nextHistory = [completed, ...historyList.filter((h) => h.id !== completed.id)];
    const nextKind = deriveOralCheckKind(scope, mergedSkills);
    setActiveCheck(null);
    setViewedVerdict(completed);
    setHistoryList(nextHistory);
    setConfirmCancel(false);
    if (updatedSkills.length > 0 || activeMisconceptions.length > 0) {
      onSkillsUpdated(updatedSkills, activeMisconceptions);
    }
    onCheckStateChange?.({ activeCheck: null, history: nextHistory, suggestedKind: nextKind });
  };

  const handleApiError = (err: unknown, fallback: string) => {
    setMissingKey(isMissingKeyError(err));
    setErrorMsg(err instanceof Error ? err.message : fallback);
  };

  const handleStartCheck = async (restart = false) => {
    if (starting) return;
    setStarting(true);
    setErrorMsg(null);
    setMissingKey(false);
    try {
      const res = await api.startOralCheck(curriculumId, {
        scope,
        totalQuestions: 4,
        checkKind: effectiveSuggestedKind,
        ...(restart ? { restart: true } : {}),
      });
      setActiveCheck(res.check);
      setViewedVerdict(null);
      setAnswerDraft("");
      onCheckStateChange?.({ activeCheck: res.check });
    } catch (err) {
      handleApiError(err, "Could not start oral check.");
    } finally {
      setStarting(false);
    }
  };

  const handleSubmitAnswer = async () => {
    if (!activeCheck || submitting || finishing || cancelling) return;
    const trimmed = answerDraft.trim();
    if (!trimmed) return;
    setSubmitting(true);
    setErrorMsg(null);
    setMissingKey(false);
    setAnswerDraft("");
    if (textareaRef.current) textareaRef.current.style.height = "48px";
    try {
      const res = await api.answerOralCheck(curriculumId, activeCheck.id, trimmed);
      const proposed = res.proposedCard;
      if (proposed) {
        setLocalCards((prev) => ({ ...prev, [proposed.id]: proposed }));
        onProposedCardCreated(proposed);
      }
      if (res.completed || res.check.status === "completed") {
        applyCompletedCheck(res.check, res.updatedSkills, res.activeMisconceptions);
      } else {
        setActiveCheck(res.check);
        if (res.updatedSkills.length > 0 || res.activeMisconceptions.length > 0) {
          onSkillsUpdated(res.updatedSkills, res.activeMisconceptions);
        }
        onCheckStateChange?.({ activeCheck: res.check });
      }
    } catch (err) {
      setAnswerDraft(trimmed);
      handleApiError(err, "Could not submit your answer.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleFinishEarly = async () => {
    if (!activeCheck || activeCheck.answeredCount < 1 || finishing || submitting || cancelling) {
      return;
    }
    setFinishing(true);
    setErrorMsg(null);
    setMissingKey(false);
    try {
      const res = await api.finishOralCheck(curriculumId, activeCheck.id);
      applyCompletedCheck(res.check, res.updatedSkills, res.activeMisconceptions);
    } catch (err) {
      handleApiError(err, "Could not finish oral check.");
    } finally {
      setFinishing(false);
    }
  };

  const handleCancelCheck = async () => {
    if (!activeCheck || cancelling || submitting || finishing) return;
    setCancelling(true);
    setErrorMsg(null);
    setMissingKey(false);
    try {
      await api.cancelOralCheck(curriculumId, activeCheck.id);
      setActiveCheck(null);
      setConfirmCancel(false);
      setAnswerDraft("");
      onCheckStateChange?.({ activeCheck: null });
      onNotify("Oral check cancelled.", "info");
    } catch (err) {
      handleApiError(err, "Could not cancel oral check.");
    } finally {
      setCancelling(false);
    }
  };

  const handleCardDecision = async (cardId: string, status: "active" | "archived") => {
    setDecidingCardId(cardId);
    try {
      const res = await api.patchFlashcard(curriculumId, cardId, { status });
      setLocalCards((prev) => ({ ...prev, [res.card.id]: res.card }));
      onProposedCardDecided(res.card);
      onNotify(
        status === "active" ? "Added card to your study deck." : "Dismissed card suggestion.",
        status === "active" ? "success" : "info",
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "Could not update card.", "error");
    } finally {
      setDecidingCardId(null);
    }
  };

  const busy = starting || submitting || finishing || cancelling;
  const inProgress = activeCheck && activeCheck.status === "in_progress" ? activeCheck : null;
  const verdictCheck =
    !inProgress && viewedVerdict && viewedVerdict.status === "completed" && viewedVerdict.verdict
      ? viewedVerdict
      : null;

  const verdictNextSkill = useMemo(() => {
    if (!verdictCheck?.verdict) return null;
    const recId = verdictCheck.verdict.recommendedSkillId;
    if (recId && (scope.kind === "overall" || recId !== scope.skillId)) {
      const matched = skillById.get(recId);
      if (matched) return matched;
    }
    const frontierId = selectNextRecommendedSkillId(skills, edges);
    if (frontierId && (scope.kind === "overall" || frontierId !== scope.skillId)) {
      return skillById.get(frontierId) ?? null;
    }
    if (scope.kind === "skill") {
      return (
        skills.find(
          (s) => s.id !== scope.skillId && s.status !== "mastered" && s.status !== "proficient",
        ) ?? null
      );
    }
    return null;
  }, [verdictCheck, scope, skillById, skills, edges]);

  const verdictStudyGapsScope: TutorScope = useMemo(() => {
    if (!verdictCheck?.verdict) return scope;
    if (scope.kind === "skill") return scope;
    const gapId =
      verdictCheck.verdict.recommendedSkillId ??
      verdictCheck.verdict.breakdown.find((b) => b.status === "gap" && b.skillId)?.skillId ??
      verdictCheck.verdict.breakdown.find((b) => b.status === "partial" && b.skillId)?.skillId ??
      null;
    return gapId ? { kind: "skill", skillId: gapId } : scope;
  }, [verdictCheck, scope]);

  const verdictProposedCards = useMemo(() => {
    if (!verdictCheck) return [];
    const seen = new Set<string>();
    const cards: Flashcard[] = [];
    for (const item of verdictCheck.items) {
      if (!item.proposedCardId || seen.has(item.proposedCardId)) continue;
      const card = allProposedCards[item.proposedCardId];
      if (card) {
        seen.add(item.proposedCardId);
        cards.push(card);
      }
    }
    return cards;
  }, [verdictCheck, allProposedCards]);

  return (
    <div className="flex flex-col gap-4">
      <div className="paper-card flex flex-wrap items-center justify-between gap-2.5 rounded-2xl px-3.5 py-2.5 sm:px-4">
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => onBackToStudy()}
            className="btn-secondary min-h-[36px] px-3 text-xs"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            Back to Study
          </button>
          <span
            className={`badge py-1 ${displayKind === "placement" ? "badge-pine" : "badge-ochre"}`}
          >
            {displayKind === "placement" ? "Placement Check" : "Mastery Check"}
          </span>
        </div>
        <span className="text-xs text-[var(--ink-muted)]">
          Isolated from recent study hints · No hints
        </span>
      </div>

      {errorMsg ? (
        missingKey ? (
          <MissingKeyBanner text={errorMsg} onOpenSettings={onOpenSettings} />
        ) : (
          <div className="banner-error">
            <span>{errorMsg}</span>
          </div>
        )
      ) : null}

      {loading && !inProgress && !verdictCheck ? (
        <div className="paper-card flex items-center justify-center gap-2 rounded-2xl p-10 text-sm text-[var(--ink-muted)]">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          Loading check...
        </div>
      ) : inProgress ? (
        <>
          <section className="paper-card rounded-2xl p-3.5 sm:p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-sm font-semibold text-[var(--ink-primary)]">
                Question {Math.min(inProgress.totalQuestions, inProgress.answeredCount + 1)} of{" "}
                {inProgress.totalQuestions}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={inProgress.answeredCount < 1 || busy}
                  onClick={() => void handleFinishEarly()}
                  className="btn-secondary min-h-[36px] px-3 text-xs"
                >
                  {finishing ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                      Building verdict...
                    </>
                  ) : (
                    "Finish early"
                  )}
                </button>

                {confirmCancel ? (
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleCancelCheck()}
                      className="min-h-[36px] rounded-xl bg-[var(--status-alert)] px-3 text-xs font-semibold text-white"
                    >
                      {cancelling ? "..." : "Discard"}
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => setConfirmCancel(false)}
                      aria-label="Keep oral check"
                      className="btn-secondary h-9 min-h-[36px] w-9 p-0"
                    >
                      <X className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setConfirmCancel(true)}
                    className="btn-secondary min-h-[36px] px-3 text-xs text-[var(--ink-muted)]"
                  >
                    Cancel
                  </button>
                )}
              </div>
            </div>

            <div
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={inProgress.totalQuestions}
              aria-valuenow={inProgress.answeredCount}
              aria-label={`Question ${Math.min(inProgress.totalQuestions, inProgress.answeredCount + 1)} of ${inProgress.totalQuestions}`}
              className="mt-3 grid gap-1.5"
              style={{
                gridTemplateColumns: `repeat(${inProgress.totalQuestions}, minmax(0, 1fr))`,
              }}
            >
              {PROGRESS_SLOTS.slice(0, inProgress.totalQuestions).map((slotKey, idx) => {
                const itemEval = inProgress.items[idx]?.evaluation ?? null;
                const isCurrent = idx === inProgress.answeredCount;
                const tone = itemEval
                  ? formatAnswerOutcome(itemEval.outcome).segmentTone
                  : isCurrent
                    ? inProgress.checkKind === "placement"
                      ? "progress-seg-current-pine"
                      : "progress-seg-current-ochre"
                    : "bg-[var(--bg-recessed)]";
                return (
                  <div key={slotKey} className={`h-2 rounded-full transition-colors ${tone}`} />
                );
              })}
            </div>
          </section>

          <section
            ref={feedContainerRef}
            aria-label="Oral check questions"
            className="min-h-[260px] space-y-4"
          >
            {onMakeCardFromSelection ? (
              <SelectionCardPopover
                containerRef={feedContainerRef}
                resolveContext={resolveItemContext}
                onMakeCard={onMakeCardFromSelection}
              />
            ) : null}

            {inProgress.items.map((item) => {
              const isAnswered = item.answerMd !== null || item.evaluation !== null;
              const evalMeta = item.evaluation
                ? formatAnswerOutcome(item.evaluation.outcome)
                : null;
              const itemSkill = item.targetSkillId
                ? (skillById.get(item.targetSkillId) ?? null)
                : null;
              const proposedCard = item.proposedCardId
                ? (allProposedCards[item.proposedCardId] ?? null)
                : null;

              return (
                <div key={item.questionIndex} className="space-y-3">
                  <article className="paper-card rounded-2xl p-4 sm:p-5">
                    <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--ink-muted)]">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-[var(--accent-primary)]">
                          Question {item.questionIndex + 1}
                        </span>
                        {itemSkill ? (
                          <span className="badge badge-muted text-[11px]">{itemSkill.title}</span>
                        ) : null}
                        {item.criterionLabel ? (
                          <span className="text-[11px] text-[var(--ink-muted)]">
                            {item.criterionLabel}
                          </span>
                        ) : null}
                      </div>
                      {evalMeta ? (
                        <span className={`badge text-[11px] ${evalMeta.tone}`}>
                          {evalMeta.label}
                        </span>
                      ) : null}
                    </div>

                    <div
                      data-card-selectable="true"
                      data-card-context-id={String(item.questionIndex)}
                    >
                      <MathMarkdown content={item.questionMd} />
                    </div>

                    {!isAnswered ? <VerificationBadge verification={item.verification} /> : null}
                  </article>

                  {isAnswered ? (
                    <>
                      <div className="flex justify-end">
                        <div className="max-w-[88%] rounded-2xl rounded-br-md border border-[var(--border-subtle)] bg-[var(--bg-recessed)] px-4 py-3 text-sm sm:max-w-[78%]">
                          <MathMarkdown content={item.answerMd ?? ""} />
                        </div>
                      </div>

                      {item.evaluation ? (
                        <div className="recessed-panel px-4 py-3 text-xs">
                          <div className="flex flex-wrap items-start gap-2">
                            {evalMeta ? (
                              <span className={`badge shrink-0 text-[11px] ${evalMeta.tone}`}>
                                {evalMeta.label}
                              </span>
                            ) : null}
                            <MathMarkdown
                              content={item.evaluation.feedback}
                              className="inline-prose prose-xs min-w-0 flex-1"
                            />
                          </div>
                          {proposedCard ? (
                            <ProposedCardNotice
                              card={proposedCard}
                              heading="Suggested flashcard from this gap"
                              deciding={decidingCardId === proposedCard.id}
                              onDecide={(id, st) => void handleCardDecision(id, st)}
                            />
                          ) : null}
                        </div>
                      ) : null}
                    </>
                  ) : null}
                </div>
              );
            })}

            {submitting || finishing ? (
              <div
                aria-live="polite"
                className="paper-card flex items-center gap-2.5 rounded-2xl p-4 text-sm text-[var(--ink-muted)]"
              >
                <Loader2
                  className="h-4 w-4 animate-spin text-[var(--accent-primary)]"
                  aria-hidden="true"
                />
                <span>
                  {finishing
                    ? "Building your verdict..."
                    : inProgress.answeredCount + 1 >= inProgress.totalQuestions
                      ? "Grading & building your verdict..."
                      : `Grading & preparing question ${inProgress.answeredCount + 2} of ${inProgress.totalQuestions}...`}
                </span>
              </div>
            ) : null}
            <div ref={feedEndRef} />
          </section>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleSubmitAnswer();
            }}
            className="paper-card sticky bottom-[76px] z-20 rounded-2xl p-2.5 md:bottom-4"
          >
            <div className="flex items-end gap-2">
              <textarea
                ref={textareaRef}
                rows={1}
                disabled={busy}
                value={answerDraft}
                onChange={(e) => {
                  setAnswerDraft(e.target.value);
                  syncTextareaHeight(e.currentTarget);
                }}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                    e.preventDefault();
                    void handleSubmitAnswer();
                  }
                }}
                aria-label="Your check answer"
                placeholder="Write your unassisted answer..."
                className="field-input max-h-44 min-h-[48px] flex-1 resize-none border-0 bg-transparent px-3 py-2.5 text-sm shadow-none focus:shadow-none"
              />
              <button
                type="submit"
                disabled={busy || answerDraft.trim().length === 0}
                aria-label="Submit answer"
                className="btn-primary h-11 shrink-0 px-3 text-sm sm:px-4"
              >
                {submitting ? (
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                ) : (
                  <>
                    <Send className="h-4 w-4" aria-hidden="true" />
                    <span className="sm:hidden">Submit</span>
                    <span className="hidden sm:inline">Submit Answer</span>
                  </>
                )}
              </button>
            </div>
          </form>
        </>
      ) : verdictCheck ? (
        <>
          <OralCheckVerdictCard
            check={verdictCheck}
            proposedCards={verdictProposedCards}
            decidingCardId={decidingCardId}
            studyGapsScope={verdictStudyGapsScope}
            nextSkill={verdictNextSkill}
            busy={busy}
            starting={starting}
            onDecideCard={(id, st) => void handleCardDecision(id, st)}
            onBackToStudy={onBackToStudy}
            onRetake={() => void handleStartCheck(true)}
          />
          {historyList.length > 1 ? (
            <PastChecksList
              history={historyList}
              activeVerdictId={verdictCheck.id}
              onSelect={(rec) => setViewedVerdict(rec)}
            />
          ) : null}
        </>
      ) : (
        <>
          <section className="paper-card rounded-2xl p-6 text-center sm:p-8">
            <div className="mx-auto max-w-lg space-y-3">
              <span
                className={`badge py-1 ${
                  effectiveSuggestedKind === "placement" ? "badge-pine" : "badge-ochre"
                }`}
              >
                {effectiveSuggestedKind === "placement" ? "Placement Check" : "Mastery Check"}
              </span>
              <h2 className="font-serif text-xl font-semibold">{targetTitle}</h2>
              <p className="text-sm leading-relaxed text-[var(--ink-secondary)]">
                {effectiveSuggestedKind === "placement"
                  ? `4 unassisted questions isolated from study hints to find your starting level on ${targetTitle}.`
                  : `4 unassisted questions isolated from recent study hints to verify your mastery of ${targetTitle}.`}
              </p>
              <div className="pt-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleStartCheck(false)}
                  className="btn-primary px-5 text-sm"
                >
                  {starting ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                      Preparing question 1 of 4...
                    </>
                  ) : (
                    <>
                      {effectiveSuggestedKind === "placement"
                        ? "Start Placement Check"
                        : "Start Mastery Check"}
                      <ArrowRight className="h-4 w-4" aria-hidden="true" />
                    </>
                  )}
                </button>
              </div>
            </div>
          </section>

          <PastChecksList history={historyList} onSelect={(rec) => setViewedVerdict(rec)} />
        </>
      )}
    </div>
  );
}
