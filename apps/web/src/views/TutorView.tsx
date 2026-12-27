import {
  deriveOralCheckKind,
  type Flashcard,
  type MisconceptionRecord,
  type OralCheckKind,
  type OralCheckRecord,
  type SkillEdge,
  type SkillNode,
  type TurnAssessmentOutcome,
  type TutorMode,
  type TutorScope,
  type TutorTurn,
  tutorScopeKey,
} from "@curricula/core";
import {
  AlertTriangle,
  ArrowRight,
  ListChecks,
  Loader2,
  RotateCcw,
  Send,
  ShieldAlert,
  Sparkles,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { MathMarkdown } from "../components/MathMarkdown";
import { OralCheckPanel } from "../components/OralCheckPanel";
import {
  type SelectionCardPayload,
  SelectionCardPopover,
} from "../components/SelectionCardPopover";
import type { ToastTone } from "../components/Toast";
import { ProposedCardNotice } from "../components/UiHelpers";
import { VerificationBadge } from "../components/VerificationBadge";
import { ApiError, api } from "../lib/api";
import { formatExpertiseBand, formatMasteryStatus } from "../lib/format";

export interface TutorViewProps {
  curriculumId: string;
  curriculumTitle: string;
  goalPrompt: string;
  skills: readonly SkillNode[];
  edges?: readonly SkillEdge[] | undefined;
  scope: TutorScope;
  proposedCardsById: Readonly<Record<string, Flashcard>>;
  onScopeChange: (scope: TutorScope) => void;
  onSkillUpdated: (skill: SkillNode, activeMisconceptions?: MisconceptionRecord[]) => void;
  onSkillsUpdated?:
    | ((skills: readonly SkillNode[], activeMisconceptions?: MisconceptionRecord[]) => void)
    | undefined;
  onProposedCardCreated: (card: Flashcard) => void;
  onProposedCardDecided: (card: Flashcard) => void;
  onMakeCardFromSelection?: ((payload: SelectionCardPayload) => void) | undefined;
  onOpenSettings: () => void;
  onNotify: (message: string, tone?: ToastTone) => void;
}

function formatTurnAssessment(
  outcome: TurnAssessmentOutcome,
): { label: string; tone: string } | null {
  switch (outcome) {
    case "pass":
      return { label: "Solid", tone: "badge-mastered" };
    case "partial":
      return { label: "Partial", tone: "badge-ochre" };
    case "fail":
      return { label: "Needs work", tone: "badge-alert" };
    case "not_assessed":
      return null;
  }
}

export function TutorView({
  curriculumId,
  curriculumTitle,
  goalPrompt,
  skills,
  edges = [],
  scope,
  proposedCardsById,
  onScopeChange,
  onSkillUpdated,
  onSkillsUpdated,
  onProposedCardCreated,
  onProposedCardDecided,
  onMakeCardFromSelection,
  onOpenSettings,
  onNotify,
}: TutorViewProps) {
  const [turns, setTurns] = useState<TutorTurn[]>([]);
  const [mode, setMode] = useState<TutorMode>("study");
  const [activeMisconceptions, setActiveMisconceptions] = useState<MisconceptionRecord[]>([]);
  const [loadingThread, setLoadingThread] = useState(true);
  const [sending, setSending] = useState(false);
  const [draft, setDraft] = useState("");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [missingKey, setMissingKey] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [decidingCardId, setDecidingCardId] = useState<string | null>(null);

  const [oralCheckOpen, setOralCheckOpen] = useState(false);
  const [activeOralCheck, setActiveOralCheck] = useState<OralCheckRecord | null>(null);
  const [oralCheckHistory, setOralCheckHistory] = useState<OralCheckRecord[]>([]);
  const [serverSuggestedKind, setServerSuggestedKind] = useState<OralCheckKind | null>(null);
  const [loadingOralCheck, setLoadingOralCheck] = useState(false);

  const feedContainerRef = useRef<HTMLElement | null>(null);
  const feedEndRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const skillById = useMemo(() => new Map(skills.map((s) => [s.id, s])), [skills]);
  const activeSkill = scope.kind === "skill" ? (skillById.get(scope.skillId) ?? null) : null;
  const scopeValue = scope.kind === "overall" ? "overall" : `skill:${scope.skillId}`;
  const derivedOralKind = useMemo(() => deriveOralCheckKind(scope, skills), [scope, skills]);
  const oralCheckKind: OralCheckKind = serverSuggestedKind ?? derivedOralKind;

  const resolveTurnContext = useCallback(
    (turnId: string) => {
      const turn = turns.find((t) => t.id === turnId);
      if (!turn) return null;
      const skillId =
        scope.kind === "skill" ? scope.skillId : (turn.recommendedSkillId ?? undefined);
      return {
        contextMd: turn.contentMd,
        ...(skillId ? { skillId } : {}),
      };
    },
    [turns, scope],
  );

  const skillsByTier = useMemo(() => {
    const groups = new Map<number, SkillNode[]>();
    for (const s of skills) {
      const list = groups.get(s.tier) ?? [];
      list.push(s);
      groups.set(s.tier, list);
    }
    return [...groups.entries()].sort((a, b) => a[0] - b[0]);
  }, [skills]);

  const loadThread = useCallback(async () => {
    setLoadingThread(true);
    setErrorMsg(null);
    setMissingKey(false);
    setConfirmReset(false);
    try {
      const res = await api.getTutorThread(curriculumId, scope);
      setTurns(res.turns);
      setMode(res.thread.mode);
      setActiveMisconceptions(res.activeMisconceptions);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Could not load tutor thread.");
    } finally {
      setLoadingThread(false);
    }
  }, [curriculumId, scope]);

  useEffect(() => {
    void loadThread();
  }, [loadThread]);

  useEffect(() => {
    let cancelled = false;
    setActiveOralCheck(null);
    setOralCheckHistory([]);
    setServerSuggestedKind(null);
    setLoadingOralCheck(true);
    api
      .listOralChecks(curriculumId, scope)
      .then((res) => {
        if (cancelled) return;
        setActiveOralCheck(res.activeCheck);
        setOralCheckHistory(res.history);
        setServerSuggestedKind(res.suggestedKind);
      })
      .catch(() => {
        // Keep locally derived Placement/Mastery label when oral-checks cannot be prefetched
      })
      .finally(() => {
        if (!cancelled) setLoadingOralCheck(false);
      });
    return () => {
      cancelled = true;
    };
  }, [curriculumId, scope]);

  const syncTextareaHeight = (el: HTMLTextAreaElement | null) => {
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(180, Math.max(48, el.scrollHeight))}px`;
  };

  useEffect(() => {
    if (
      !oralCheckOpen &&
      (turns.length > 0 || sending) &&
      typeof feedEndRef.current?.scrollIntoView === "function"
    ) {
      feedEndRef.current.scrollIntoView({ behavior: "smooth", block: "end" });
    }
  }, [oralCheckOpen, turns.length, sending]);

  const handleSkillsUpdated = useCallback(
    (updatedSkills: readonly SkillNode[], misconceptions?: MisconceptionRecord[]) => {
      if (onSkillsUpdated) {
        onSkillsUpdated(updatedSkills, misconceptions);
      } else {
        for (const skill of updatedSkills) onSkillUpdated(skill, misconceptions);
      }
      if (misconceptions) setActiveMisconceptions(misconceptions);
    },
    [onSkillsUpdated, onSkillUpdated],
  );

  const handleBackToStudy = useCallback(
    (targetScope?: TutorScope) => {
      setOralCheckOpen(false);
      setMode("study");
      if (targetScope && tutorScopeKey(targetScope) !== tutorScopeKey(scope)) {
        onScopeChange(targetScope);
      }
    },
    [scope, onScopeChange],
  );

  const handleSend = async (message: string | null) => {
    if (sending) return;
    if (message !== null && message.trim().length === 0) return;

    setSending(true);
    setErrorMsg(null);
    setMissingKey(false);
    const trimmed = message === null ? null : message.trim();
    if (trimmed !== null) {
      setDraft("");
      if (textareaRef.current) textareaRef.current.style.height = "48px";
    }

    try {
      const res = await api.sendTutorTurn(curriculumId, { scope, mode, message: trimmed });
      setTurns((prev) => [...prev, ...(res.userTurn ? [res.userTurn] : []), res.assistantTurn]);
      if (res.activeMisconceptions) setActiveMisconceptions(res.activeMisconceptions);
      if (res.updatedSkill) {
        setServerSuggestedKind(null);
        handleSkillsUpdated([res.updatedSkill], res.activeMisconceptions);
      }
      if (res.proposedCard) onProposedCardCreated(res.proposedCard);
    } catch (err) {
      if (trimmed !== null) setDraft(trimmed);
      if (
        err instanceof ApiError &&
        (err.code === "MISSING_API_KEY" || err.message.toLowerCase().includes("api key"))
      ) {
        setMissingKey(true);
      }
      setErrorMsg(err instanceof Error ? err.message : "Could not send message.");
    } finally {
      setSending(false);
    }
  };

  const handleResetThread = async () => {
    setResetting(true);
    try {
      await api.resetTutorThread(curriculumId, scope);
      setTurns([]);
      setConfirmReset(false);
      onNotify("Conversation reset. Your mastery progress is kept.", "info");
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "Could not reset conversation.", "error");
    } finally {
      setResetting(false);
    }
  };

  const handleProposedDecision = async (cardId: string, status: "active" | "archived") => {
    setDecidingCardId(cardId);
    try {
      const res = await api.patchFlashcard(curriculumId, cardId, { status });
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

  const styleBadge = activeSkill ? formatExpertiseBand(activeSkill.expertiseBand) : "Synthesis";
  const effectiveBtnKind = activeOralCheck?.checkKind ?? oralCheckKind;
  const oralCheckBtnTone = oralCheckOpen
    ? effectiveBtnKind === "placement"
      ? "check-btn-pine-active"
      : "check-btn-ochre-active"
    : effectiveBtnKind === "placement"
      ? "check-btn-pine"
      : "check-btn-ochre";

  return (
    <div className="flex flex-col gap-4">
      <section className="paper-card rounded-2xl p-3.5 sm:p-4">
        <div className="flex flex-col gap-2.5 lg:flex-row lg:items-center lg:justify-between">
          <div className="min-w-0 flex-1">
            <label htmlFor="tutor-scope-select" className="sr-only">
              Tutor topic
            </label>
            <select
              id="tutor-scope-select"
              aria-label="Tutor topic"
              value={scopeValue}
              onChange={(e) => {
                const val = e.target.value;
                onScopeChange(
                  val === "overall"
                    ? { kind: "overall" }
                    : { kind: "skill", skillId: val.slice(6) },
                );
              }}
              className="field-input h-11 w-full px-3 text-sm font-medium"
            >
              <option value="overall">Overall Goal — {curriculumTitle}</option>
              {skillsByTier.map(([tier, group]) => (
                <optgroup key={tier} label={`Stage ${tier + 1}`}>
                  {group.map((s) => (
                    <option key={s.id} value={`skill:${s.id}`}>
                      {s.title} ({formatMasteryStatus(s.status)})
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-1.5 sm:gap-2 lg:justify-end">
            <fieldset className="seg-group h-11 items-center">
              <legend className="sr-only">Tutor mode</legend>
              <button
                type="button"
                aria-pressed={!oralCheckOpen && mode === "study"}
                onClick={() => {
                  setOralCheckOpen(false);
                  setMode("study");
                }}
                className={`seg-btn ${!oralCheckOpen && mode === "study" ? "seg-btn-active" : ""}`}
              >
                Study
              </button>
              <button
                type="button"
                aria-pressed={!oralCheckOpen && mode === "test"}
                onClick={() => {
                  setOralCheckOpen(false);
                  setMode("test");
                }}
                className={`seg-btn ${!oralCheckOpen && mode === "test" ? "seg-btn-ochre" : ""}`}
              >
                Test
              </button>
            </fieldset>

            <div className="flex items-center gap-1.5 sm:gap-2">
              <button
                type="button"
                aria-pressed={oralCheckOpen}
                onClick={() => setOralCheckOpen((prev) => !prev)}
                className={`inline-flex h-11 min-h-[44px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl border px-2.5 text-xs font-semibold transition-colors sm:px-3 ${oralCheckBtnTone}`}
              >
                {activeOralCheck ? (
                  <>
                    <span
                      aria-hidden="true"
                      className={`h-2 w-2 shrink-0 rounded-full ${
                        oralCheckOpen
                          ? "bg-current"
                          : activeOralCheck.checkKind === "placement"
                            ? "bg-[var(--accent-primary)]"
                            : "bg-[var(--accent-ochre)]"
                      }`}
                    />
                    <span>
                      Resume Check ({activeOralCheck.answeredCount}/{activeOralCheck.totalQuestions}
                      )
                    </span>
                  </>
                ) : (
                  <>
                    <ListChecks
                      className="hidden h-3.5 w-3.5 shrink-0 sm:inline"
                      aria-hidden="true"
                    />
                    <span>
                      {oralCheckKind === "placement" ? "Placement Check" : "Mastery Check"}
                    </span>
                  </>
                )}
              </button>

              {!oralCheckOpen ? (
                confirmReset ? (
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={resetting}
                      onClick={() => void handleResetThread()}
                      className="min-h-[40px] rounded-xl bg-[var(--status-alert)] px-3 text-xs font-semibold text-white"
                    >
                      {resetting ? "..." : "Reset"}
                    </button>
                    <button
                      type="button"
                      disabled={resetting}
                      onClick={() => setConfirmReset(false)}
                      aria-label="Cancel reset"
                      className="btn-secondary h-10 min-h-[40px] w-10 p-0"
                    >
                      <X className="h-4 w-4" aria-hidden="true" />
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    disabled={turns.length === 0 || sending}
                    onClick={() => setConfirmReset(true)}
                    aria-label="Reset thread"
                    title="Reset conversation"
                    className="btn-secondary h-11 w-11 shrink-0 p-0 text-[var(--ink-muted)]"
                  >
                    <RotateCcw className="h-4 w-4" aria-hidden="true" />
                  </button>
                )
              ) : null}
            </div>
          </div>
        </div>

        {!oralCheckOpen && mode === "test" ? (
          <div className="surface-ochre-soft mt-3 flex items-center gap-2 rounded-xl px-3 py-2 text-xs font-medium text-[var(--accent-ochre)]">
            <ShieldAlert className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>Strict grading · no hints or walkthroughs</span>
          </div>
        ) : null}

        {!oralCheckOpen && activeMisconceptions.length > 0 ? (
          <div className="mt-2.5 flex items-center gap-2 text-xs text-[var(--ink-muted)]">
            <AlertTriangle
              className="h-3.5 w-3.5 shrink-0 text-[var(--accent-ochre)]"
              aria-hidden="true"
            />
            <span>
              Focusing on {activeMisconceptions.length} open point
              {activeMisconceptions.length === 1 ? "" : "s"} to clarify.
            </span>
          </div>
        ) : null}
      </section>

      {oralCheckOpen ? (
        <OralCheckPanel
          curriculumId={curriculumId}
          curriculumTitle={curriculumTitle}
          scope={scope}
          skills={skills}
          edges={edges}
          activeCheck={activeOralCheck}
          history={oralCheckHistory}
          suggestedKind={oralCheckKind}
          loading={loadingOralCheck}
          proposedCardsById={proposedCardsById}
          onCheckStateChange={(update) => {
            setActiveOralCheck(update.activeCheck);
            if (update.history) setOralCheckHistory(update.history);
            if (update.suggestedKind) setServerSuggestedKind(update.suggestedKind);
          }}
          onSkillsUpdated={handleSkillsUpdated}
          onProposedCardCreated={onProposedCardCreated}
          onProposedCardDecided={onProposedCardDecided}
          onMakeCardFromSelection={onMakeCardFromSelection}
          onBackToStudy={handleBackToStudy}
          onOpenSettings={onOpenSettings}
          onNotify={onNotify}
        />
      ) : (
        <>
          {errorMsg ? (
            <div className="banner-error">
              <span>{errorMsg}</span>
              {missingKey ? (
                <button
                  type="button"
                  onClick={onOpenSettings}
                  className="btn-secondary min-h-[38px] px-3 text-xs"
                >
                  Open Settings
                </button>
              ) : null}
            </div>
          ) : null}

          <section
            ref={feedContainerRef}
            aria-label="Tutor conversation"
            className="min-h-[300px] space-y-4"
          >
            {onMakeCardFromSelection ? (
              <SelectionCardPopover
                containerRef={feedContainerRef}
                resolveContext={resolveTurnContext}
                onMakeCard={onMakeCardFromSelection}
              />
            ) : null}
            {loadingThread ? (
              <div className="paper-card flex items-center justify-center gap-2 rounded-2xl p-10 text-sm text-[var(--ink-muted)]">
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                Loading conversation...
              </div>
            ) : turns.length === 0 ? (
              <div className="paper-card rounded-2xl p-6 text-center sm:p-8">
                <div className="mx-auto max-w-lg space-y-3">
                  <span className="badge badge-pine py-1">
                    <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                    {styleBadge} session
                  </span>
                  <h2 className="font-serif text-xl font-semibold">
                    {activeSkill ? activeSkill.title : "Overall Goal Synthesis"}
                  </h2>
                  <p className="text-sm leading-relaxed text-[var(--ink-secondary)]">
                    {activeSkill ? activeSkill.summary : goalPrompt}
                  </p>
                  <div className="pt-2">
                    <button
                      type="button"
                      disabled={sending}
                      onClick={() => void handleSend(null)}
                      className="btn-primary px-5 text-sm"
                    >
                      {sending ? (
                        <>
                          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                          Preparing opening question...
                        </>
                      ) : (
                        <>
                          Start Session
                          <ArrowRight className="h-4 w-4" aria-hidden="true" />
                        </>
                      )}
                    </button>
                  </div>
                </div>
              </div>
            ) : (
              <div className="space-y-4">
                {turns.map((turn) => {
                  if (turn.role === "user") {
                    return (
                      <div key={turn.id} className="flex justify-end">
                        <div className="max-w-[88%] rounded-2xl rounded-br-md border border-[var(--border-subtle)] bg-[var(--bg-recessed)] px-4 py-3 text-sm sm:max-w-[78%]">
                          <MathMarkdown content={turn.contentMd} />
                        </div>
                      </div>
                    );
                  }

                  const suggestedSkill = turn.recommendedSkillId
                    ? (skillById.get(turn.recommendedSkillId) ?? null)
                    : null;
                  const proposedCard = turn.proposedCardId
                    ? (proposedCardsById[turn.proposedCardId] ?? null)
                    : null;
                  const assessmentChip = turn.assessment
                    ? formatTurnAssessment(turn.assessment.outcome)
                    : null;

                  return (
                    <article key={turn.id} className="paper-card rounded-2xl p-4 sm:p-5">
                      <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--ink-muted)]">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold text-[var(--accent-primary)]">Tutor</span>
                          {assessmentChip ? (
                            <span
                              title={turn.assessment?.summary}
                              className={`badge text-[11px] ${assessmentChip.tone}`}
                            >
                              {assessmentChip.label}
                            </span>
                          ) : null}
                        </div>
                        {turn.mode === "test" ? (
                          <span className="badge badge-ochre text-[11px]">Test mode</span>
                        ) : null}
                      </div>

                      <div data-card-selectable="true" data-card-context-id={turn.id}>
                        <MathMarkdown content={turn.contentMd} />
                      </div>

                      {suggestedSkill && scope.kind === "overall" ? (
                        <div className="mt-3">
                          <button
                            type="button"
                            onClick={() =>
                              onScopeChange({ kind: "skill", skillId: suggestedSkill.id })
                            }
                            className="chip-btn chip-btn-active"
                          >
                            <span>Jump to {suggestedSkill.title}</span>
                            <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        </div>
                      ) : null}

                      {proposedCard ? (
                        <ProposedCardNotice
                          card={proposedCard}
                          deciding={decidingCardId === proposedCard.id}
                          onDecide={(id, st) => void handleProposedDecision(id, st)}
                        />
                      ) : null}

                      {turn.verification ? (
                        <VerificationBadge verification={turn.verification} />
                      ) : null}
                    </article>
                  );
                })}

                {sending ? (
                  <div
                    aria-live="polite"
                    className="paper-card flex items-center gap-2.5 rounded-2xl p-4 text-sm text-[var(--ink-muted)]"
                  >
                    <Loader2
                      className="h-4 w-4 animate-spin text-[var(--accent-primary)]"
                      aria-hidden="true"
                    />
                    <span>Evaluating &amp; verifying response...</span>
                  </div>
                ) : null}
                <div ref={feedEndRef} />
              </div>
            )}
          </section>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleSend(draft);
            }}
            className="paper-card sticky bottom-[76px] z-20 rounded-2xl p-2.5 md:bottom-4"
          >
            <div className="flex items-end gap-2">
              <textarea
                ref={textareaRef}
                rows={1}
                disabled={sending}
                value={draft}
                onChange={(e) => {
                  setDraft(e.target.value);
                  syncTextareaHeight(e.currentTarget);
                }}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                    e.preventDefault();
                    void handleSend(draft);
                  }
                }}
                aria-label="Your response"
                placeholder={
                  mode === "test"
                    ? "Write your answer without hints..."
                    : "Explain your reasoning, answer, or ask for a walkthrough..."
                }
                className="field-input max-h-44 min-h-[48px] flex-1 resize-none border-0 bg-transparent px-3 py-2.5 text-sm shadow-none focus:shadow-none"
              />
              <button
                type="submit"
                disabled={sending || draft.trim().length === 0}
                aria-label="Send message"
                data-testid="tutor-send-button"
                className="btn-primary h-11 min-w-[44px] shrink-0 px-4 text-sm"
              >
                {sending ? (
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                ) : (
                  <>
                    <Send className="h-4 w-4" aria-hidden="true" />
                    <span className="hidden sm:inline">Send</span>
                  </>
                )}
              </button>
            </div>
          </form>
        </>
      )}
    </div>
  );
}
