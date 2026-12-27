import {
  classifyReadingInput,
  type MisconceptionRecord,
  type PracticeItem,
  type PracticeItemKind,
  type PracticeSubmission,
  type ReadingQuizRecord,
  type ReadingRecord,
  type ReadingSourceInput,
  type SkillNode,
} from "@curricula/core";
import {
  BookOpen,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  Download,
  ExternalLink,
  FilePlus2,
  Loader2,
  Plus,
  Sparkles,
  XCircle,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { MathMarkdown } from "../components/MathMarkdown";
import { Modal } from "../components/Modal";
import {
  type SelectionCardPayload,
  SelectionCardPopover,
} from "../components/SelectionCardPopover";
import type { ToastTone } from "../components/Toast";
import { EmptyCard, MissingKeyBanner, ModalFooter } from "../components/UiHelpers";
import { ApiError, api, type CurriculumWorkspaceData } from "../lib/api";
import { formatPracticeFormat, formatPracticeKind, formatShortDate } from "../lib/format";

export interface PracticeViewProps {
  workspace: CurriculumWorkspaceData;
  onReadingAdded: (reading: ReadingRecord) => void;
  onQuizCreated: (quiz: ReadingQuizRecord) => void;
  onQuizGraded: (
    quiz: ReadingQuizRecord,
    updatedSkills: SkillNode[],
    activeMisconceptions?: MisconceptionRecord[],
  ) => void;
  onPracticeAdded: (item: PracticeItem) => void;
  onPracticeSubmitted: (
    submission: PracticeSubmission,
    updatedSkills: SkillNode[],
    activeMisconceptions?: MisconceptionRecord[],
  ) => void;
  onMakeCardFromSelection?: ((payload: SelectionCardPayload) => void) | undefined;
  onOpenSettings: () => void;
  onNotify: (message: string, tone?: ToastTone) => void;
}

type AddReadingMode = "pasted_text" | "url" | "arxiv_doi";

function Field({
  id,
  label,
  value,
  onChange,
  placeholder,
  type = "text",
  rows,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  placeholder: string;
  type?: "text" | "url";
  rows?: number;
}) {
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="text-xs font-medium text-[var(--ink-secondary)]">
        {label}
      </label>
      {rows ? (
        <textarea
          id={id}
          rows={rows}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          className="field-input w-full p-3 text-sm"
        />
      ) : (
        <input
          id={id}
          type={type}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          className="field-input h-11 w-full px-3 text-sm"
        />
      )}
    </div>
  );
}

function SkillPicker({
  skills,
  selected,
  label,
  onToggle,
}: {
  skills: readonly SkillNode[];
  selected: readonly string[];
  label: string;
  onToggle: (id: string) => void;
}) {
  if (skills.length === 0) return null;
  return (
    <div className="space-y-1.5">
      <span className="text-xs font-medium text-[var(--ink-secondary)]">{label}</span>
      <div className="flex flex-wrap gap-1.5">
        {skills.map((s) => {
          const on = selected.includes(s.id);
          const cls = `chip-btn min-h-[36px] ${on ? "chip-btn-active" : ""}`;
          return (
            <button
              key={s.id}
              type="button"
              aria-pressed={on}
              onClick={() => onToggle(s.id)}
              className={cls}
            >
              {s.title}
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function PracticeView({
  workspace,
  onReadingAdded,
  onQuizCreated,
  onQuizGraded,
  onPracticeAdded,
  onPracticeSubmitted,
  onMakeCardFromSelection,
  onOpenSettings,
  onNotify,
}: PracticeViewProps) {
  const { curriculum, skills, readings, readingQuizzes, practiceItems, practiceSubmissions } =
    workspace;
  const readingContainerRef = useRef<HTMLElement | null>(null);
  const [subTab, setSubTab] = useState<"readings" | "projects">("readings");
  const [selectedReadingId, setSelectedReadingId] = useState(readings[0]?.id ?? "");
  const [selectedPracticeId, setSelectedPracticeId] = useState(practiceItems[0]?.id ?? "");

  const resolveReadingContext = useCallback(
    (readingId: string) => {
      const target = readings.find((r) => r.id === readingId);
      if (!target) return null;
      const firstSkill = target.skillIds[0];
      return {
        contextMd: target.contentMd.slice(0, 3500),
        ...(firstSkill ? { skillId: firstSkill } : {}),
      };
    },
    [readings],
  );

  const [readingModalOpen, setReadingModalOpen] = useState(false);
  const [addMode, setAddMode] = useState<AddReadingMode>("pasted_text");
  const [readingTitle, setReadingTitle] = useState("");
  const [readingContent, setReadingContent] = useState("");
  const [readingUrl, setReadingUrl] = useState("");
  const [readingRef, setReadingRef] = useState("");
  const [readingSkillIds, setReadingSkillIds] = useState<string[]>([]);
  const [savingReading, setSavingReading] = useState(false);

  const [draftAnswers, setDraftAnswers] = useState<Record<string, Record<string, string>>>({});
  const [generatingQuiz, setGeneratingQuiz] = useState(false);
  const [gradingQuiz, setGradingQuiz] = useState(false);

  const [practiceModalOpen, setPracticeModalOpen] = useState(false);
  const [newPracticeKind, setNewPracticeKind] = useState<PracticeItemKind>("exercise");
  const [newPracticeSkillIds, setNewPracticeSkillIds] = useState<string[]>([]);
  const [generatingPractice, setGeneratingPractice] = useState(false);

  const [draftSub, setDraftSub] = useState<Record<string, string>>({});
  const [submittingWork, setSubmittingWork] = useState(false);
  const [missingKeyBanner, setMissingKeyBanner] = useState(false);

  const skillById = useMemo(() => new Map(skills.map((s) => [s.id, s])), [skills]);

  useEffect(() => {
    if (!readings.some((r) => r.id === selectedReadingId))
      setSelectedReadingId(readings[0]?.id ?? "");
  }, [readings, selectedReadingId]);

  useEffect(() => {
    if (!practiceItems.some((p) => p.id === selectedPracticeId)) {
      setSelectedPracticeId(practiceItems[0]?.id ?? "");
    }
  }, [practiceItems, selectedPracticeId]);

  const reading = readings.find((r) => r.id === selectedReadingId) ?? readings[0] ?? null;
  const quiz = useMemo(() => {
    if (!reading) return null;
    return (
      readingQuizzes
        .filter((q) => q.readingId === reading.id)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] ?? null
    );
  }, [readingQuizzes, reading]);
  const answers = quiz ? (quiz.answers ?? draftAnswers[quiz.id] ?? {}) : {};

  const practice =
    practiceItems.find((p) => p.id === selectedPracticeId) ?? practiceItems[0] ?? null;
  const submissionText = practice ? (draftSub[practice.id] ?? "") : "";
  const submissions = useMemo(
    () =>
      practice
        ? practiceSubmissions
            .filter((s) => s.practiceItemId === practice.id)
            .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        : [],
    [practiceSubmissions, practice],
  );

  const setAnswer = (qId: string, val: string) => {
    if (quiz) setDraftAnswers((p) => ({ ...p, [quiz.id]: { ...(p[quiz.id] ?? {}), [qId]: val } }));
  };
  const setSubText = (val: string) => {
    if (practice) setDraftSub((p) => ({ ...p, [practice.id]: val }));
  };
  const toggle = (ids: string[], setIds: (n: string[]) => void, id: string) =>
    setIds(ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]);

  const onErr = (err: unknown, fallback: string) => {
    if (
      err instanceof ApiError &&
      (err.code === "MISSING_API_KEY" || err.message.toLowerCase().includes("api key"))
    ) {
      setMissingKeyBanner(true);
    }
    onNotify(err instanceof Error ? err.message : fallback, "error");
  };

  const handleAddReading = async () => {
    let payload: ReadingSourceInput;
    if (addMode === "pasted_text") {
      if (!readingTitle.trim() || !readingContent.trim())
        return onNotify("Enter a title and reading text first.", "error");
      payload = { kind: "pasted_text", title: readingTitle.trim(), content: readingContent.trim() };
    } else if (addMode === "url") {
      if (!readingUrl.trim()) return onNotify("Enter a web URL first.", "error");
      payload = {
        kind: "url",
        url: readingUrl.trim(),
        ...(readingTitle.trim() ? { title: readingTitle.trim() } : {}),
      };
    } else {
      const ref = readingRef.trim();
      if (!ref) return onNotify("Enter an arXiv ID, arXiv link, or DOI.", "error");
      payload =
        classifyReadingInput(ref).kind === "doi" || ref.startsWith("10.")
          ? { kind: "doi", doiOrUrl: ref }
          : { kind: "arxiv", arxivIdOrUrl: ref };
    }
    setSavingReading(true);
    try {
      const res = await api.createReading(curriculum.id, {
        ...payload,
        ...(readingSkillIds.length > 0 ? { skillIds: readingSkillIds } : {}),
      });
      onReadingAdded(res.reading);
      setSelectedReadingId(res.reading.id);
      setReadingModalOpen(false);
      setReadingTitle("");
      setReadingContent("");
      setReadingUrl("");
      setReadingRef("");
      setReadingSkillIds([]);
      onNotify(`Added reading "${res.reading.title}".`, "success");
    } catch (err) {
      onErr(err, "Could not add reading.");
    } finally {
      setSavingReading(false);
    }
  };

  const handleGenerateQuiz = async () => {
    if (!reading || generatingQuiz) return;
    setGeneratingQuiz(true);
    setMissingKeyBanner(false);
    try {
      const res = await api.generateReadingQuiz(curriculum.id, reading.id, 4);
      onQuizCreated(res.quiz);
      setDraftAnswers((p) => ({ ...p, [res.quiz.id]: {} }));
      onNotify("Reading quiz ready.", "success");
    } catch (err) {
      onErr(err, "Could not generate reading quiz.");
    } finally {
      setGeneratingQuiz(false);
    }
  };

  const handleGradeQuiz = async () => {
    if (!reading || !quiz || gradingQuiz) return;
    setGradingQuiz(true);
    setMissingKeyBanner(false);
    try {
      const res = await api.gradeReadingQuiz(curriculum.id, reading.id, {
        quizId: quiz.id,
        answers,
      });
      onQuizGraded(res.quiz, res.updatedSkills, res.activeMisconceptions);
      const pct = Math.round((res.quiz.score ?? 0) * 100);
      onNotify(`Quiz graded: ${pct}%.`, pct >= 70 ? "success" : "info");
    } catch (err) {
      onErr(err, "Could not grade quiz.");
    } finally {
      setGradingQuiz(false);
    }
  };

  const handleGeneratePractice = async () => {
    if (generatingPractice) return;
    setGeneratingPractice(true);
    setMissingKeyBanner(false);
    try {
      const res = await api.generatePractice(curriculum.id, {
        itemKind: newPracticeKind,
        ...(newPracticeSkillIds.length > 0 ? { skillIds: newPracticeSkillIds } : {}),
      });
      onPracticeAdded(res.item);
      setSelectedPracticeId(res.item.id);
      setPracticeModalOpen(false);
      setNewPracticeSkillIds([]);
      onNotify(
        `Created ${formatPracticeKind(res.item.itemKind).toLowerCase()}: "${res.item.title}".`,
        "success",
      );
    } catch (err) {
      onErr(err, "Could not generate practice item.");
    } finally {
      setGeneratingPractice(false);
    }
  };

  const handleSubmitPractice = async () => {
    if (!practice || submittingWork || !submissionText.trim()) return;
    setSubmittingWork(true);
    setMissingKeyBanner(false);
    try {
      const res = await api.submitPractice(curriculum.id, practice.id, submissionText.trim());
      onPracticeSubmitted(res.submission, res.updatedSkills, res.activeMisconceptions);
      setSubText("");
      onNotify(
        `Submission graded: ${Math.round(res.submission.score * 100)}%.`,
        res.submission.passed ? "success" : "info",
      );
    } catch (err) {
      onErr(err, "Could not grade submission.");
    } finally {
      setSubmittingWork(false);
    }
  };

  const tabCls = (active: boolean) =>
    `seg-btn inline-flex min-h-[40px] items-center gap-1.5 px-3 sm:px-4 ${active ? "seg-btn-active" : ""}`;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          role="tablist"
          aria-label="Practice sections"
          className="seg-group bg-[var(--bg-surface)]"
        >
          <button
            type="button"
            role="tab"
            aria-selected={subTab === "readings"}
            onClick={() => setSubTab("readings")}
            className={tabCls(subTab === "readings")}
          >
            <BookOpen className="h-4 w-4" aria-hidden="true" />
            Readings ({readings.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={subTab === "projects"}
            onClick={() => setSubTab("projects")}
            className={tabCls(subTab === "projects")}
          >
            <ClipboardCheck className="h-4 w-4" aria-hidden="true" />
            Projects &amp; Exams ({practiceItems.length})
          </button>
        </div>

        {subTab === "readings" ? (
          <button
            type="button"
            onClick={() => setReadingModalOpen(true)}
            className="btn-secondary px-4 text-sm"
          >
            <FilePlus2 className="h-4 w-4 text-[var(--accent-primary)]" aria-hidden="true" />
            Add Reading
          </button>
        ) : (
          <button
            type="button"
            onClick={() => setPracticeModalOpen(true)}
            className="btn-primary px-4 text-sm"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            Generate Practice
          </button>
        )}
      </div>

      {missingKeyBanner ? (
        <MissingKeyBanner
          text="Add an API key in Settings to generate or grade quizzes and practice items."
          onOpenSettings={onOpenSettings}
        />
      ) : null}

      {subTab === "readings" ? (
        readings.length === 0 ? (
          <EmptyCard
            title="No readings yet"
            body="Paste notes, attach a blog URL, or fetch an arXiv / DOI article to study and quiz yourself."
            action={
              <button
                type="button"
                onClick={() => setReadingModalOpen(true)}
                className="btn-primary px-5 text-sm"
              >
                <FilePlus2 className="h-4 w-4" aria-hidden="true" />
                Add Your First Reading
              </button>
            }
          />
        ) : (
          <div className="space-y-5">
            {readings.length > 1 ? (
              <nav className="flex flex-wrap gap-2" aria-label="Reading switcher">
                {readings.map((r) => {
                  const on = r.id === reading?.id;
                  return (
                    <button
                      key={r.id}
                      type="button"
                      aria-pressed={on}
                      onClick={() => setSelectedReadingId(r.id)}
                      className={`chip-btn max-w-full truncate ${on ? "chip-btn-active" : ""}`}
                    >
                      {r.title}
                    </button>
                  );
                })}
              </nav>
            ) : null}

            {reading ? (
              <>
                <article ref={readingContainerRef} className="paper-card rounded-2xl p-5 sm:p-7">
                  {onMakeCardFromSelection ? (
                    <SelectionCardPopover
                      containerRef={readingContainerRef}
                      resolveContext={resolveReadingContext}
                      onMakeCard={onMakeCardFromSelection}
                    />
                  ) : null}
                  <header className="space-y-2 border-b border-[var(--border-subtle)] pb-4">
                    <h2 className="font-serif text-xl font-semibold sm:text-2xl">
                      {reading.title}
                    </h2>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[var(--ink-muted)]">
                      {reading.authors.length > 0 ? (
                        <span>{reading.authors.join(", ")}</span>
                      ) : null}
                      {reading.canonicalRef ? (
                        <span className="font-mono">{reading.canonicalRef}</span>
                      ) : null}
                      {reading.sourceUrl && /^https?:\/\//i.test(reading.sourceUrl) ? (
                        <a
                          href={reading.sourceUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 font-medium text-[var(--accent-primary)] hover:underline"
                        >
                          Source <ExternalLink className="h-3 w-3" aria-hidden="true" />
                        </a>
                      ) : null}
                    </div>
                    {reading.skillIds.length > 0 ? (
                      <div className="flex flex-wrap gap-1.5 pt-1">
                        {reading.skillIds.map((id) => (
                          <span key={id} className="badge badge-muted text-[11px]">
                            {skillById.get(id)?.title ?? id}
                          </span>
                        ))}
                      </div>
                    ) : null}
                  </header>
                  {reading.summaryMd ? (
                    <div
                      data-card-selectable="true"
                      data-card-context-id={reading.id}
                      className="recessed-panel mt-4 p-3.5 text-sm"
                    >
                      <MathMarkdown content={reading.summaryMd} />
                    </div>
                  ) : null}
                  <div
                    data-card-selectable="true"
                    data-card-context-id={reading.id}
                    className="mt-5 max-w-prose"
                  >
                    <MathMarkdown content={reading.contentMd} />
                  </div>
                </article>

                <section aria-label="Reading quiz" className="paper-card rounded-2xl p-5 sm:p-6">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h3 className="font-serif text-lg font-semibold">Reading Check</h3>
                      <p className="text-xs text-[var(--ink-muted)]">
                        Scores and feedback persist across sessions.
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={generatingQuiz}
                      onClick={() => void handleGenerateQuiz()}
                      className="btn-secondary px-4 text-xs font-semibold"
                    >
                      {generatingQuiz ? (
                        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                      ) : (
                        <Sparkles
                          className="h-4 w-4 text-[var(--accent-primary)]"
                          aria-hidden="true"
                        />
                      )}
                      {generatingQuiz ? "Generating..." : quiz ? "New Quiz" : "Generate Quiz"}
                    </button>
                  </div>

                  {quiz ? (
                    <div className="mt-5 space-y-5">
                      {quiz.status === "graded" && quiz.grading ? (
                        <div
                          data-testid="reading-quiz-result"
                          className="rounded-xl border border-[var(--accent-primary)]/35 bg-[var(--accent-primary-soft)]/55 p-4"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="text-sm font-semibold text-[var(--accent-primary)]">
                              Saved Score: {Math.round((quiz.score ?? 0) * 100)}%
                            </span>
                            {quiz.gradedAt ? (
                              <span className="text-xs text-[var(--ink-muted)]">
                                Graded {formatShortDate(quiz.gradedAt)}
                              </span>
                            ) : null}
                          </div>
                          <div className="mt-2 text-sm">
                            <MathMarkdown content={quiz.grading.summaryMd} />
                          </div>
                        </div>
                      ) : null}

                      <ol className="space-y-4">
                        {quiz.questions.map((q, idx) => {
                          const grade = quiz.grading?.questionGrades.find(
                            (g) => g.questionId === q.id,
                          );
                          const val = answers[q.id] ?? "";
                          const graded = quiz.status === "graded";
                          return (
                            <li key={q.id} className="recessed-panel p-4">
                              <div className="mb-2 flex items-start justify-between gap-2">
                                <div className="flex min-w-0 flex-1 items-baseline gap-1.5 text-sm font-medium">
                                  <span className="shrink-0 font-semibold text-[var(--accent-primary)]">
                                    {idx + 1}.
                                  </span>
                                  <MathMarkdown
                                    content={q.promptMd}
                                    className="inline-prose min-w-0"
                                  />
                                </div>
                                {grade ? (
                                  grade.correct ? (
                                    <CheckCircle2
                                      className="h-5 w-5 shrink-0 text-[var(--status-mastered)]"
                                      aria-label="Correct"
                                    />
                                  ) : (
                                    <XCircle
                                      className="h-5 w-5 shrink-0 text-[var(--status-alert)]"
                                      aria-label="Needs review"
                                    />
                                  )
                                ) : null}
                              </div>

                              {q.kind === "mcq" && q.options ? (
                                <div className="mt-3 space-y-2">
                                  {q.options.map((opt) => (
                                    <label
                                      key={opt}
                                      className={`flex min-h-[44px] cursor-pointer items-center gap-3 rounded-xl border px-3.5 py-2 text-sm ${val === opt ? "border-[var(--accent-primary)] bg-[var(--accent-primary-soft)]/50" : "border-[var(--border-subtle)] bg-[var(--bg-surface)]"}`}
                                    >
                                      <input
                                        type="radio"
                                        name={`q-${quiz.id}-${q.id}`}
                                        disabled={graded}
                                        checked={val === opt}
                                        onChange={() => setAnswer(q.id, opt)}
                                        className="h-4 w-4 shrink-0 accent-[var(--accent-primary)]"
                                      />
                                      <MathMarkdown
                                        content={opt}
                                        className="inline-prose min-w-0 flex-1"
                                      />
                                    </label>
                                  ))}
                                </div>
                              ) : (
                                <textarea
                                  rows={3}
                                  disabled={graded}
                                  aria-label={`Answer for question ${idx + 1}`}
                                  value={val}
                                  onChange={(e) => setAnswer(q.id, e.target.value)}
                                  placeholder="Write your concise explanation..."
                                  className="field-input mt-2 w-full p-3 text-sm"
                                />
                              )}

                              {grade ? (
                                <div className="mt-3 rounded-lg bg-[var(--bg-surface)] p-3 text-xs text-[var(--ink-secondary)]">
                                  <MathMarkdown content={grade.feedbackMd} />
                                </div>
                              ) : null}
                            </li>
                          );
                        })}
                      </ol>

                      {quiz.status === "ready" ? (
                        <div className="flex justify-end">
                          <button
                            type="button"
                            disabled={gradingQuiz}
                            onClick={() => void handleGradeQuiz()}
                            className="btn-primary px-5 text-sm"
                          >
                            {gradingQuiz ? (
                              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                            ) : null}
                            {gradingQuiz ? "Grading Quiz..." : "Submit Quiz"}
                          </button>
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </section>
              </>
            ) : null}
          </div>
        )
      ) : practiceItems.length === 0 ? (
        <EmptyCard
          title="No practice items yet"
          body="Generate an exercise, project, or graded exam tailored directly to this subject."
          action={
            <button
              type="button"
              onClick={() => setPracticeModalOpen(true)}
              className="btn-primary px-5 text-sm"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              Generate Practice
            </button>
          }
        />
      ) : (
        <div className="space-y-5">
          <fieldset className="m-0 flex flex-wrap gap-2 border-0 p-0">
            <legend className="sr-only">Practice items</legend>
            {practiceItems.map((item) => {
              const on = item.id === practice?.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  aria-pressed={on}
                  onClick={() => setSelectedPracticeId(item.id)}
                  className={`chip-btn min-h-[44px] max-w-full ${on ? "chip-btn-active" : ""}`}
                >
                  <span className="rounded bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] font-semibold uppercase text-[var(--ink-muted)]">
                    {formatPracticeKind(item.itemKind)}
                  </span>
                  <span className="truncate">{item.title}</span>
                </button>
              );
            })}
          </fieldset>

          {practice ? (
            <div className="space-y-5">
              <article className="paper-card rounded-2xl p-5 sm:p-6">
                <div className="flex flex-col gap-3 border-b border-[var(--border-subtle)] pb-4 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0 flex-1 space-y-2">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="badge badge-pine">
                        {formatPracticeKind(practice.itemKind)}
                      </span>
                      <span className="badge badge-muted">
                        {formatPracticeFormat(practice.format)}
                      </span>
                      <span className="inline-flex items-center gap-1 text-[var(--ink-muted)]">
                        <Clock className="h-3.5 w-3.5" aria-hidden="true" />~
                        {practice.estimatedMinutes} min
                      </span>
                    </div>
                    <h2 className="font-serif text-xl font-semibold">{practice.title}</h2>
                  </div>

                  {/* R10: Colab (.ipynb) download renders ONLY for computational items */}
                  {practice.format === "computational" ? (
                    <a
                      href={api.practiceExportUrl(curriculum.id, practice.id)}
                      download
                      className="btn-secondary px-4 text-xs font-semibold"
                    >
                      <Download
                        className="h-4 w-4 text-[var(--accent-primary)]"
                        aria-hidden="true"
                      />
                      Download Colab (.ipynb)
                    </a>
                  ) : null}
                </div>

                <div className="mt-4">
                  <MathMarkdown content={practice.promptMd} />
                </div>

                {practice.starterCode ? (
                  <div className="mt-4">
                    <div className="section-label mb-1.5">Starter Code</div>
                    <MathMarkdown content={`\`\`\`python\n${practice.starterCode}\n\`\`\``} />
                  </div>
                ) : null}

                <div className="recessed-panel mt-5 space-y-2.5 p-4">
                  <h3 className="section-label">Grading Rubric</h3>
                  <ul className="space-y-2">
                    {practice.rubric.map((c) => (
                      <li key={c.id} className="text-sm">
                        <div className="flex items-baseline justify-between gap-2">
                          <span className="font-semibold">{c.title}</span>
                          <span className="text-xs text-[var(--ink-muted)]">
                            {Math.round(c.weight * 100)}%
                          </span>
                        </div>
                        <p className="text-xs text-[var(--ink-secondary)]">{c.description}</p>
                      </li>
                    ))}
                  </ul>
                </div>

                <div className="mt-5 space-y-3 border-t border-[var(--border-subtle)] pt-5">
                  <Field
                    id="practice-submission-input"
                    label="Your Submission"
                    rows={6}
                    value={submissionText}
                    onChange={setSubText}
                    placeholder={
                      practice.format === "computational"
                        ? "Paste your implementation, outputs, and explanation..."
                        : "Write your analysis, derivation, proof, or completed response..."
                    }
                  />
                  <div className="flex justify-end">
                    <button
                      type="button"
                      disabled={submittingWork || !submissionText.trim()}
                      onClick={() => void handleSubmitPractice()}
                      className="btn-primary px-5 text-sm"
                    >
                      {submittingWork ? (
                        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                      ) : null}
                      {submittingWork ? "Grading Submission..." : "Submit for Grading"}
                    </button>
                  </div>
                </div>
              </article>

              {submissions.length > 0 ? (
                <section aria-label="Graded submissions" className="space-y-3">
                  <h3 className="font-serif text-base font-semibold">
                    Submission History ({submissions.length})
                  </h3>
                  {submissions.map((sub) => (
                    <article key={sub.id} className="paper-card rounded-2xl p-4 sm:p-5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span
                          className={`badge ${sub.passed ? "badge-mastered" : "badge-ochre"} font-semibold`}
                        >
                          {Math.round(sub.score * 100)}% ·{" "}
                          {sub.passed ? "Passed" : "Needs revision"}
                        </span>
                        <span className="text-xs text-[var(--ink-muted)]">
                          {formatShortDate(sub.createdAt)}
                        </span>
                      </div>
                      <div className="mt-3 text-sm">
                        <MathMarkdown content={sub.feedbackMd} />
                      </div>
                      <ul className="mt-3 space-y-1.5 border-t border-[var(--border-subtle)] pt-3 text-xs">
                        {sub.criterionResults.map((cr) => {
                          const title =
                            practice.rubric.find((r) => r.id === cr.criterionId)?.title ??
                            cr.criterionId;
                          return (
                            <li key={cr.criterionId} className="flex items-start gap-2">
                              {cr.met ? (
                                <CheckCircle2
                                  className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--status-mastered)]"
                                  aria-hidden="true"
                                />
                              ) : (
                                <XCircle
                                  className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--accent-ochre)]"
                                  aria-hidden="true"
                                />
                              )}
                              <div className="min-w-0 flex-1">
                                <span className="font-semibold">
                                  {title} ({Math.round(cr.score * 100)}%)
                                </span>
                                <span className="text-[var(--ink-secondary)]">
                                  {" "}
                                  — {cr.feedbackMd}
                                </span>
                              </div>
                            </li>
                          );
                        })}
                      </ul>
                    </article>
                  ))}
                </section>
              ) : null}
            </div>
          ) : null}
        </div>
      )}

      <Modal
        open={readingModalOpen}
        onClose={() => !savingReading && setReadingModalOpen(false)}
        title="Add Reading"
        subtitle="Notes, blog articles, book excerpts, or arXiv / DOI papers"
        footer={
          <ModalFooter
            onCancel={() => setReadingModalOpen(false)}
            onConfirm={() => void handleAddReading()}
            confirmLabel={savingReading ? "Adding..." : "Save Reading"}
            busy={savingReading}
          />
        }
      >
        <div className="space-y-4">
          <div className="grid grid-cols-3 gap-2">
            {(
              [
                ["pasted_text", "Paste Text"],
                ["url", "Web URL"],
                ["arxiv_doi", "arXiv / DOI"],
              ] as const
            ).map(([id, lbl]) => (
              <button
                key={id}
                type="button"
                aria-pressed={addMode === id}
                onClick={() => setAddMode(id)}
                className={`chip-btn justify-center ${addMode === id ? "chip-btn-active" : ""}`}
              >
                {lbl}
              </button>
            ))}
          </div>
          {addMode === "pasted_text" ? (
            <>
              <Field
                id="reading-title-input"
                label="Title"
                value={readingTitle}
                onChange={setReadingTitle}
                placeholder="Chapter or note title"
              />
              <Field
                id="reading-body-input"
                label="Content"
                rows={6}
                value={readingContent}
                onChange={setReadingContent}
                placeholder="Paste the reading, article notes, or excerpt..."
              />
            </>
          ) : addMode === "url" ? (
            <>
              <Field
                id="reading-url-input"
                label="Article or blog URL"
                type="url"
                value={readingUrl}
                onChange={setReadingUrl}
                placeholder="https://transformer-circuits.pub/..."
              />
              <Field
                id="reading-url-title"
                label="Custom title (optional)"
                value={readingTitle}
                onChange={setReadingTitle}
                placeholder="Leave blank to detect automatically"
              />
            </>
          ) : (
            <Field
              id="reading-ref-input"
              label="arXiv ID, arXiv URL, or DOI"
              value={readingRef}
              onChange={setReadingRef}
              placeholder="e.g., 2205.14135 or 10.48550/arXiv.2205.14135"
            />
          )}
          <SkillPicker
            skills={skills}
            selected={readingSkillIds}
            label="Link to skills (optional)"
            onToggle={(id) => toggle(readingSkillIds, setReadingSkillIds, id)}
          />
        </div>
      </Modal>

      <Modal
        open={practiceModalOpen}
        onClose={() => !generatingPractice && setPracticeModalOpen(false)}
        title="Generate Practice"
        subtitle="Tailored to this curriculum's subject matter"
        footer={
          <ModalFooter
            onCancel={() => setPracticeModalOpen(false)}
            onConfirm={() => void handleGeneratePractice()}
            confirmLabel={generatingPractice ? "Generating..." : "Generate"}
            busy={generatingPractice}
          />
        }
      >
        <div className="space-y-4">
          <div className="grid grid-cols-3 gap-2">
            {(["exercise", "project", "exam"] as const).map((kind) => (
              <button
                key={kind}
                type="button"
                aria-pressed={newPracticeKind === kind}
                onClick={() => setNewPracticeKind(kind)}
                className={`chip-btn min-h-[44px] justify-center ${newPracticeKind === kind ? "chip-btn-active" : ""}`}
              >
                {formatPracticeKind(kind)}
              </button>
            ))}
          </div>
          <SkillPicker
            skills={skills}
            selected={newPracticeSkillIds}
            label="Focus skills (leave empty for overall coverage)"
            onToggle={(id) => toggle(newPracticeSkillIds, setNewPracticeSkillIds, id)}
          />
        </div>
      </Modal>
    </div>
  );
}
