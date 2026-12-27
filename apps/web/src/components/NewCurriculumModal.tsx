import type { DraftCurriculumPlan, DraftReading, TargetDepth } from "@curricula/core";
import { AlertTriangle, BookOpen, Link2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ApiError, api, type CurriculumWorkspaceData } from "../lib/api";
import { formatDomainKind, formatTargetDepth } from "../lib/format";
import { Modal } from "./Modal";
import type { ToastTone } from "./Toast";
import { MissingKeyBanner, ModalFooter } from "./UiHelpers";

export interface RegenerateCurriculumTarget {
  readonly curriculumId: string;
  readonly title: string;
  readonly goalPrompt: string;
  readonly targetDepth: TargetDepth;
  readonly assumedBackground: readonly string[];
  readonly readingCount: number;
}

export interface NewCurriculumModalProps {
  open: boolean;
  onClose: () => void;
  hasAnyApiKey: boolean;
  onOpenSettings: () => void;
  onCreated: (workspace: CurriculumWorkspaceData) => void;
  regenerateTarget?: RegenerateCurriculumTarget | null | undefined;
  onRegenerated?: ((workspace: CurriculumWorkspaceData) => void) | undefined;
  onNotify: (message: string, tone?: ToastTone) => void;
}

type SourceAttachment = "none" | "text" | "url";

const DEPTH_OPTIONS: readonly { value: TargetDepth; label: string; hint: string }[] = [
  { value: "foundations", label: "Foundations", hint: "Core mental models" },
  { value: "practical_mastery", label: "Practical Mastery", hint: "Confident application" },
  { value: "research_frontier", label: "Research Frontier", hint: "Primary literature" },
];

export function NewCurriculumModal({
  open,
  onClose,
  hasAnyApiKey,
  onOpenSettings,
  onCreated,
  regenerateTarget = null,
  onRegenerated,
  onNotify,
}: NewCurriculumModalProps) {
  const [goalPrompt, setGoalPrompt] = useState("");
  const [targetDepth, setTargetDepth] = useState<TargetDepth>("practical_mastery");
  const [backgroundText, setBackgroundText] = useState("");
  const [sourceKind, setSourceKind] = useState<SourceAttachment>("none");
  const [sourceText, setSourceText] = useState("");
  const [sourceUrl, setSourceUrl] = useState("");
  const [keepReadings, setKeepReadings] = useState(true);

  const [draftPlan, setDraftPlan] = useState<DraftCurriculumPlan | null>(null);
  const [extractedReading, setExtractedReading] = useState<DraftReading | null>(null);
  const [titleOverride, setTitleOverride] = useState("");
  const [planning, setPlanning] = useState(false);
  const [creating, setCreating] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [missingKeyError, setMissingKeyError] = useState(false);
  const lastSessionKeyRef = useRef<string | null>(null);

  const isRegenerate = regenerateTarget !== null;
  const sessionKey = regenerateTarget
    ? `regen:${regenerateTarget.curriculumId}:${regenerateTarget.goalPrompt}:${regenerateTarget.targetDepth}:${regenerateTarget.readingCount}`
    : "new";

  useEffect(() => {
    if (!open) return;
    setErrorMessage(null);
    setMissingKeyError(false);
    if (lastSessionKeyRef.current !== sessionKey) {
      lastSessionKeyRef.current = sessionKey;
      if (regenerateTarget) {
        setGoalPrompt(regenerateTarget.goalPrompt);
        setTargetDepth(regenerateTarget.targetDepth);
        setBackgroundText(regenerateTarget.assumedBackground.join(", "));
        setKeepReadings(regenerateTarget.readingCount > 0);
      } else {
        setGoalPrompt("");
        setTargetDepth("practical_mastery");
        setBackgroundText("");
        setKeepReadings(true);
      }
      setSourceKind("none");
      setSourceText("");
      setSourceUrl("");
      setDraftPlan(null);
      setExtractedReading(null);
      setTitleOverride("");
    }
  }, [open, regenerateTarget, sessionKey]);

  const handleClose = () => {
    if (!planning && !creating) onClose();
  };

  const handlePlan = async () => {
    const trimmedGoal = goalPrompt.trim();
    if (!trimmedGoal) return setErrorMessage("Describe what you want to learn first.");
    setPlanning(true);
    setErrorMessage(null);
    setMissingKeyError(false);
    try {
      const background = backgroundText
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const response = await api.planCurriculum({
        goalPrompt: trimmedGoal,
        targetDepth,
        ...(background.length > 0 ? { background } : {}),
        ...(sourceKind === "text" && sourceText.trim() ? { sourceText: sourceText.trim() } : {}),
        ...(sourceKind === "url" && sourceUrl.trim() ? { sourceUrl: sourceUrl.trim() } : {}),
      });
      setDraftPlan(response.plan);
      setExtractedReading(response.extractedReading);
      setTitleOverride(response.plan.title);
    } catch (err) {
      if (
        err instanceof ApiError &&
        (err.code === "MISSING_API_KEY" || err.message.toLowerCase().includes("api key"))
      ) {
        setMissingKeyError(true);
      }
      setErrorMessage(err instanceof Error ? err.message : "Could not draft a study plan.");
    } finally {
      setPlanning(false);
    }
  };

  const handleConfirm = async () => {
    if (!draftPlan) return;
    setCreating(true);
    setErrorMessage(null);
    try {
      const finalPlan = { ...draftPlan, title: titleOverride.trim() || draftPlan.title };
      if (regenerateTarget) {
        const replaced = await api.regenerateCurriculum(regenerateTarget.curriculumId, {
          plan: finalPlan,
          initialReading: extractedReading,
          keepReadings: regenerateTarget.readingCount > 0 ? keepReadings : false,
        });
        (onRegenerated ?? onCreated)(replaced);
        onNotify(`Regenerated "${replaced.curriculum.title}".`, "success");
      } else {
        const created = await api.createCurriculum({
          plan: finalPlan,
          initialReading: extractedReading,
        });
        onCreated(created);
        onNotify(`Created "${created.curriculum.title}".`, "success");
      }
      lastSessionKeyRef.current = null;
      setGoalPrompt("");
      setBackgroundText("");
      setSourceKind("none");
      setSourceText("");
      setSourceUrl("");
      setDraftPlan(null);
      setExtractedReading(null);
      setTitleOverride("");
      onClose();
    } catch (err) {
      setErrorMessage(
        err instanceof Error
          ? err.message
          : regenerateTarget
            ? "Could not regenerate curriculum."
            : "Could not create curriculum.",
      );
    } finally {
      setCreating(false);
    }
  };

  const inReview = draftPlan !== null;

  return (
    <Modal
      open={open}
      onClose={handleClose}
      title={
        inReview
          ? isRegenerate
            ? "Review New Study Plan"
            : "Review Study Plan"
          : isRegenerate
            ? "Regenerate Curriculum"
            : "New Curriculum"
      }
      subtitle={
        inReview
          ? isRegenerate
            ? "Preview the replacement map before overwriting your current curriculum."
            : "Check the proposed skills and order before saving."
          : isRegenerate
            ? "Tweak your goal or depth to draft a fresh map. Nothing changes until you confirm."
            : "Any subject — from jazz harmony and law to mathematics or systems."
      }
      maxWidthClass="max-w-xl"
      footer={
        inReview ? (
          <ModalFooter
            key="review"
            onCancel={() => {
              setDraftPlan(null);
              setErrorMessage(null);
            }}
            cancelLabel="Back"
            onConfirm={() => void handleConfirm()}
            confirmTone={isRegenerate ? "danger" : "primary"}
            confirmLabel={
              creating
                ? isRegenerate
                  ? "Replacing..."
                  : "Creating..."
                : isRegenerate
                  ? "Replace Curriculum"
                  : "Create Curriculum"
            }
            busy={creating}
          />
        ) : (
          <ModalFooter
            key="draft"
            onCancel={handleClose}
            onConfirm={() => void handlePlan()}
            confirmLabel={
              planning ? "Drafting Plan..." : isRegenerate ? "Draft New Plan" : "Draft Study Plan"
            }
            busy={planning}
            disabled={goalPrompt.trim().length === 0}
          />
        )
      }
    >
      {!hasAnyApiKey && !inReview && !errorMessage ? (
        <MissingKeyBanner
          className="mb-4"
          text="Add an Anthropic, Gemini, or OpenRouter key in Settings to draft new plans."
          onOpenSettings={() => {
            onClose();
            onOpenSettings();
          }}
        />
      ) : null}

      {errorMessage ? (
        <div className="banner-error mb-4">
          <span>{errorMessage}</span>
          {missingKeyError ? (
            <button
              type="button"
              onClick={() => {
                onClose();
                onOpenSettings();
              }}
              className="btn-secondary min-h-[36px] px-3 text-xs"
            >
              Open Settings
            </button>
          ) : null}
        </div>
      ) : null}

      {!inReview ? (
        <div className="space-y-4">
          <div className="space-y-1.5">
            <label htmlFor="new-goal-input" className="text-sm font-medium">
              Learning goal
            </label>
            <textarea
              id="new-goal-input"
              rows={3}
              value={goalPrompt}
              onChange={(e) => setGoalPrompt(e.target.value)}
              placeholder="e.g., Master jazz ii-V-I voice leading and reharmonization, or analyze Dormant Commerce Clause doctrine"
              className="field-input w-full p-3 text-sm leading-relaxed"
            />
          </div>

          <div className="space-y-1.5">
            <span className="text-sm font-medium">Depth</span>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              {DEPTH_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => setTargetDepth(opt.value)}
                  aria-pressed={targetDepth === opt.value}
                  className={`chip-btn min-h-[48px] flex-col items-start text-left ${
                    targetDepth === opt.value ? "chip-btn-active" : ""
                  }`}
                >
                  <span className="text-xs font-semibold">{opt.label}</span>
                  <span className="text-[11px] font-normal text-[var(--ink-muted)]">
                    {opt.hint}
                  </span>
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="new-background-input" className="text-sm font-medium">
              Your background{" "}
              <span className="font-normal text-[var(--ink-muted)]">(optional)</span>
            </label>
            <input
              id="new-background-input"
              type="text"
              value={backgroundText}
              onChange={(e) => setBackgroundText(e.target.value)}
              placeholder="e.g., Basic music theory, comfortable reading charts"
              className="field-input h-11 w-full px-3 text-sm"
            />
          </div>

          <div className="space-y-2">
            <span className="text-sm font-medium">
              Starting source{" "}
              <span className="font-normal text-[var(--ink-muted)]">(optional)</span>
            </span>
            <div className="flex flex-wrap gap-2">
              {(
                [
                  { id: "none", label: "None" },
                  { id: "text", label: "Paste notes / text" },
                  { id: "url", label: "Article URL, arXiv, or DOI" },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setSourceKind(tab.id)}
                  className={`chip-btn ${sourceKind === tab.id ? "chip-btn-active" : ""}`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {sourceKind === "text" ? (
              <textarea
                rows={4}
                aria-label="Source text or notes"
                value={sourceText}
                onChange={(e) => setSourceText(e.target.value)}
                placeholder="Paste a syllabus, chapter notes, or excerpt..."
                className="field-input w-full p-3 text-sm"
              />
            ) : null}

            {sourceKind === "url" ? (
              <div className="relative">
                <Link2
                  className="pointer-events-none absolute left-3 top-3.5 h-4 w-4 text-[var(--ink-muted)]"
                  aria-hidden="true"
                />
                <input
                  type="text"
                  aria-label="Source URL, arXiv link, or DOI"
                  value={sourceUrl}
                  onChange={(e) => setSourceUrl(e.target.value)}
                  placeholder="https://..., arXiv ID (2205.14135), or DOI"
                  className="field-input h-11 w-full pl-9 pr-3 text-sm"
                />
              </div>
            ) : null}
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          {regenerateTarget ? (
            <div className="space-y-2.5">
              <div className="surface-alert-soft flex items-start gap-2.5 rounded-xl p-3 text-xs">
                <AlertTriangle
                  className="mt-0.5 h-4 w-4 shrink-0 text-[var(--status-alert)]"
                  aria-hidden="true"
                />
                <p className="leading-relaxed text-[var(--ink-secondary)]">
                  Replacing <span className="font-semibold">{regenerateTarget.title}</span> swaps in
                  this new map and clears previous skills, tutor threads, oral checks, flashcards,
                  and practice items.
                </p>
              </div>

              {regenerateTarget.readingCount > 0 ? (
                <label className="recessed-panel flex min-h-[44px] cursor-pointer items-center justify-between gap-3 px-3.5 py-2.5">
                  <div>
                    <div className="text-sm font-medium">
                      Keep existing readings ({regenerateTarget.readingCount})
                    </div>
                    <div className="text-xs text-[var(--ink-muted)]">
                      Keep saved readings in Practice; old reading quizzes are cleared.
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={keepReadings}
                    disabled={creating}
                    onChange={(e) => setKeepReadings(e.target.checked)}
                    className="h-5 w-5 shrink-0 accent-[var(--accent-primary)]"
                  />
                </label>
              ) : null}
            </div>
          ) : null}

          <div className="space-y-1.5">
            <label htmlFor="plan-title-input" className="section-label">
              Curriculum Title
            </label>
            <input
              id="plan-title-input"
              type="text"
              value={titleOverride}
              onChange={(e) => setTitleOverride(e.target.value)}
              className="field-input h-11 w-full px-3 font-serif text-base font-semibold"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <span className="badge badge-pine">{formatDomainKind(draftPlan.domainKind)}</span>
            <span className="badge badge-muted">{formatTargetDepth(draftPlan.targetDepth)}</span>
            <span className="badge badge-muted">{draftPlan.skills.length} skills</span>
          </div>

          {extractedReading ? (
            <div className="recessed-panel flex items-start gap-2.5 p-3 text-xs">
              <BookOpen
                className="mt-0.5 h-4 w-4 shrink-0 text-[var(--accent-primary)]"
                aria-hidden="true"
              />
              <div className="min-w-0">
                <div className="font-semibold">Attached reading: {extractedReading.title}</div>
                <div className="text-[var(--ink-muted)]">
                  Saved to your Readings tab automatically.
                </div>
              </div>
            </div>
          ) : null}

          <ol className="space-y-2">
            {draftPlan.skills.map((skill, idx) => {
              const prereqTitles = draftPlan.edges
                .filter((e) => e.toSlug === skill.slug)
                .map(
                  (e) => draftPlan.skills.find((s) => s.slug === e.fromSlug)?.title ?? e.fromSlug,
                );
              return (
                <li key={skill.slug} className="recessed-panel p-3">
                  <div className="flex items-baseline gap-2">
                    <span className="text-xs font-semibold text-[var(--accent-primary)]">
                      {idx + 1}.
                    </span>
                    <span className="text-sm font-semibold">{skill.title}</span>
                  </div>
                  <p className="mt-1 text-xs leading-relaxed text-[var(--ink-secondary)]">
                    {skill.summary}
                  </p>
                  {prereqTitles.length > 0 ? (
                    <div className="mt-1.5 text-[11px] text-[var(--ink-muted)]">
                      Builds on: {prereqTitles.join(" · ")}
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ol>
        </div>
      )}
    </Modal>
  );
}
