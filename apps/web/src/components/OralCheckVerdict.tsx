import type {
  Flashcard,
  OralCheckBreakdownStatus,
  OralCheckRecord,
  SkillNode,
  TutorScope,
} from "@curricula/core";
import {
  AlertTriangle,
  ArrowRight,
  Award,
  CheckCircle2,
  CircleDot,
  Loader2,
  RotateCcw,
} from "lucide-react";
import { formatMasteryStatus, formatShortDate, masteryStatusTone } from "../lib/format";
import { MathMarkdown } from "./MathMarkdown";
import { ProposedCardNotice } from "./UiHelpers";

export function formatVerdictOutcome(check: OralCheckRecord): { label: string; tone: string } {
  const verdict = check.verdict;
  if (!verdict) return { label: "Completed", tone: "badge-muted" };
  if (verdict.outcome === "passed") {
    if (check.checkKind === "placement") {
      const singleDelta = verdict.skillDeltas.length === 1 ? verdict.skillDeltas[0] : null;
      const placedLabel = singleDelta ? formatMasteryStatus(singleDelta.newStatus) : "Strong";
      return { label: `Placed at ${placedLabel}`, tone: "badge-mastered" };
    }
    return { label: "Mastery Verified", tone: "badge-mastered" };
  }
  if (verdict.outcome === "developing") {
    return { label: "Building", tone: "badge-ochre" };
  }
  return { label: "Needs Foundation", tone: "badge-alert" };
}

function BreakdownIcon({ status }: { status: OralCheckBreakdownStatus }) {
  if (status === "pass") {
    return (
      <CheckCircle2
        className="mt-0.5 h-4 w-4 shrink-0 text-[var(--status-mastered)]"
        aria-hidden="true"
      />
    );
  }
  if (status === "partial") {
    return (
      <CircleDot
        className="mt-0.5 h-4 w-4 shrink-0 text-[var(--accent-ochre)]"
        aria-hidden="true"
      />
    );
  }
  return (
    <AlertTriangle
      className="mt-0.5 h-4 w-4 shrink-0 text-[var(--status-alert)]"
      aria-hidden="true"
    />
  );
}

export function PastChecksList({
  history,
  activeVerdictId,
  onSelect,
}: {
  history: readonly OralCheckRecord[];
  activeVerdictId?: string | undefined;
  onSelect: (record: OralCheckRecord) => void;
}) {
  if (history.length === 0) return null;
  return (
    <section className="paper-card rounded-2xl p-4" aria-label="Past oral checks">
      <div className="section-label mb-2.5">Past checks ({history.length})</div>
      <div className="divide-y divide-[var(--border-subtle)]">
        {history.map((item) => {
          const outcome = formatVerdictOutcome(item);
          const pct = item.verdict ? `${Math.round(item.verdict.overallScore * 100)}%` : "—";
          const isCurrent = item.id === activeVerdictId;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelect(item)}
              className={`flex w-full flex-wrap items-center justify-between gap-2 py-2.5 text-left transition-colors first:pt-1 last:pb-1 ${
                isCurrent ? "past-check-active rounded-lg px-2" : "hover:opacity-80"
              }`}
            >
              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                <span
                  className={`badge text-[11px] ${
                    item.checkKind === "placement" ? "badge-pine" : "badge-ochre"
                  }`}
                >
                  {item.checkKind === "placement" ? "Placement" : "Mastery"}
                </span>
                <span className={`badge text-[11px] ${outcome.tone}`}>{outcome.label}</span>
                {item.verdict?.headline ? (
                  <span className="truncate text-xs text-[var(--ink-secondary)]">
                    {item.verdict.headline}
                  </span>
                ) : null}
              </div>
              <div className="flex shrink-0 items-center gap-2.5 text-xs">
                <span className="font-semibold tabular-nums text-[var(--ink-primary)]">{pct}</span>
                <span className="text-[var(--ink-muted)]">
                  {formatShortDate(item.completedAt ?? item.createdAt)}
                </span>
              </div>
            </button>
          );
        })}
      </div>
    </section>
  );
}

export function OralCheckVerdictCard({
  check,
  proposedCards,
  decidingCardId,
  studyGapsScope,
  nextSkill,
  busy,
  starting,
  onDecideCard,
  onBackToStudy,
  onRetake,
}: {
  check: OralCheckRecord;
  proposedCards: readonly Flashcard[];
  decidingCardId: string | null;
  studyGapsScope: TutorScope;
  nextSkill: SkillNode | null;
  busy: boolean;
  starting: boolean;
  onDecideCard: (cardId: string, status: "active" | "archived") => void;
  onBackToStudy: (targetScope?: TutorScope) => void;
  onRetake: () => void;
}) {
  const verdict = check.verdict;
  if (!verdict) return null;

  const badge = formatVerdictOutcome(check);
  const scorePct = Math.round(verdict.overallScore * 100);
  const primaryNextSkill = verdict.outcome === "passed" && Boolean(nextSkill);

  return (
    <section className="paper-card rounded-2xl p-5 sm:p-6" aria-label="Oral check verdict">
      <div className="space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[var(--border-subtle)] pb-4">
          <div className="min-w-0 flex-1 space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className={`badge py-1 font-semibold ${badge.tone}`}>
                <Award className="h-3.5 w-3.5" aria-hidden="true" />
                {badge.label}
              </span>
              <span className="text-xs text-[var(--ink-muted)]">
                {check.answeredCount} of {check.totalQuestions} answered
              </span>
            </div>
            <h2 className="font-serif text-xl font-semibold text-[var(--ink-primary)]">
              {verdict.headline}
            </h2>
          </div>
          <div className="text-right">
            <div className="font-serif text-3xl font-semibold tabular-nums text-[var(--ink-primary)]">
              {scorePct}%
            </div>
            <div className="text-[11px] text-[var(--ink-muted)]">Score</div>
          </div>
        </div>

        <MathMarkdown content={verdict.summaryMd} />

        {verdict.skillDeltas.length > 0 ? (
          <div className="space-y-2">
            <div className="section-label">Mastery progress</div>
            <div className="flex flex-wrap gap-2">
              {verdict.skillDeltas.map((delta) => (
                <div
                  key={delta.skillId}
                  className="inline-flex flex-wrap items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-1.5 text-xs"
                >
                  <span className="font-medium text-[var(--ink-primary)]">{delta.skillTitle}:</span>
                  <span className="text-[var(--ink-muted)]">
                    {formatMasteryStatus(delta.previousStatus)}
                  </span>
                  <span aria-hidden="true" className="text-[var(--ink-muted)]">
                    →
                  </span>
                  <span className={`badge text-[11px] ${masteryStatusTone(delta.newStatus)}`}>
                    {formatMasteryStatus(delta.newStatus)}
                  </span>
                </div>
              ))}
            </div>
          </div>
        ) : null}

        {verdict.breakdown.length > 0 ? (
          <div className="space-y-2">
            <div className="section-label">Breakdown</div>
            <ul className="divide-y divide-[var(--border-subtle)] rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]">
              {verdict.breakdown.map((row) => (
                <li
                  key={`${row.label}-${row.status}-${row.note.slice(0, 24)}`}
                  className="flex items-start gap-2.5 px-3.5 py-2.5 text-xs"
                >
                  <BreakdownIcon status={row.status} />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-[var(--ink-primary)]">{row.label}</span>
                      <span
                        className={`badge text-[10px] ${
                          row.status === "pass"
                            ? "badge-mastered"
                            : row.status === "partial"
                              ? "badge-ochre"
                              : "badge-alert"
                        }`}
                      >
                        {row.status === "pass"
                          ? "Pass"
                          : row.status === "partial"
                            ? "Partial"
                            : "Gap"}
                      </span>
                    </div>
                    <div className="mt-0.5">
                      <MathMarkdown content={row.note} className="inline-prose prose-xs" />
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {proposedCards.length > 0 ? (
          <div className="space-y-1">
            <div className="section-label">Flashcards from gaps</div>
            {proposedCards.map((card) => (
              <ProposedCardNotice
                key={card.id}
                card={card}
                heading="Suggested flashcard from this gap"
                deciding={decidingCardId === card.id}
                onDecide={onDecideCard}
              />
            ))}
          </div>
        ) : null}

        <div className="flex flex-wrap items-center gap-2.5 border-t border-[var(--border-subtle)] pt-4">
          <button
            type="button"
            onClick={() => onBackToStudy(studyGapsScope)}
            className={`${primaryNextSkill ? "btn-secondary" : "btn-primary"} px-4 text-sm`}
          >
            Study Gaps
          </button>

          {nextSkill ? (
            <button
              type="button"
              onClick={() => onBackToStudy({ kind: "skill", skillId: nextSkill.id })}
              title={nextSkill.title}
              className={`${primaryNextSkill ? "btn-primary" : "btn-secondary"} px-4 text-sm`}
            >
              <span>Next Skill</span>
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </button>
          ) : null}

          <button
            type="button"
            disabled={busy}
            onClick={onRetake}
            className="btn-secondary px-4 text-sm"
          >
            {starting ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            ) : (
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            Retake Check
          </button>
        </div>
      </div>
    </section>
  );
}
