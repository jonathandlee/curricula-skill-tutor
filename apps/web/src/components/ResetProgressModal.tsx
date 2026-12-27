import type { ResetFlashcardsMode } from "@curricula/core";
import { RotateCcw } from "lucide-react";
import { useEffect, useState } from "react";
import { api, type CurriculumWorkspaceData } from "../lib/api";
import { Modal } from "./Modal";
import type { ToastTone } from "./Toast";
import { ModalFooter } from "./UiHelpers";

export type ResetProgressTarget =
  | {
      readonly kind: "curriculum";
      readonly curriculumId: string;
      readonly title: string;
    }
  | {
      readonly kind: "skill";
      readonly curriculumId: string;
      readonly skillId: string;
      readonly title: string;
    };

export interface ResetProgressModalProps {
  target: ResetProgressTarget | null;
  onClose: () => void;
  onResetComplete: (workspace: CurriculumWorkspaceData, target: ResetProgressTarget) => void;
  onNotify: (message: string, tone?: ToastTone) => void;
}

const FLASHCARD_OPTIONS: readonly {
  value: ResetFlashcardsMode;
  label: string;
  skillLabel: string;
  hint: string;
}[] = [
  {
    value: "keep_and_reset_schedule",
    label: "Keep cards & reset schedule to New",
    skillLabel: "Keep skill cards & reset schedule to New",
    hint: "Start fresh with your existing flashcards ready to review again.",
  },
  {
    value: "keep_with_history",
    label: "Keep cards & review history",
    skillLabel: "Keep skill cards & review history",
    hint: "Preserve spaced-repetition intervals and recall progress.",
  },
  {
    value: "delete",
    label: "Delete all flashcards",
    skillLabel: "Delete cards for this skill",
    hint: "Permanently remove cards and start with an empty deck.",
  },
];

export function ResetProgressModal({
  target,
  onClose,
  onResetComplete,
  onNotify,
}: ResetProgressModalProps) {
  const [flashcardsMode, setFlashcardsMode] =
    useState<ResetFlashcardsMode>("keep_and_reset_schedule");
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const targetKey = target
    ? target.kind === "skill"
      ? `skill:${target.curriculumId}:${target.skillId}`
      : `curriculum:${target.curriculumId}`
    : null;

  useEffect(() => {
    if (!targetKey) return;
    setFlashcardsMode("keep_and_reset_schedule");
    setErrorMessage(null);
  }, [targetKey]);

  const handleClose = () => {
    if (!submitting) onClose();
  };

  const handleConfirm = async () => {
    if (!target) return;
    setSubmitting(true);
    setErrorMessage(null);
    try {
      const updated =
        target.kind === "curriculum"
          ? await api.resetCurriculum(target.curriculumId, { flashcardsMode })
          : await api.resetSkill(target.curriculumId, target.skillId, { flashcardsMode });
      onResetComplete(updated, target);
      onNotify(
        target.kind === "curriculum"
          ? `Reset progress for "${target.title}".`
          : `Reset progress for "${target.title}".`,
        "info",
      );
      onClose();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Could not reset progress.");
    } finally {
      setSubmitting(false);
    }
  };

  const isSkill = target?.kind === "skill";

  return (
    <Modal
      open={target !== null}
      onClose={handleClose}
      title={isSkill ? "Reset Skill Progress" : "Reset Curriculum Progress"}
      subtitle={target?.title}
      maxWidthClass="max-w-lg"
      footer={
        <ModalFooter
          onCancel={handleClose}
          onConfirm={() => void handleConfirm()}
          confirmTone="danger"
          confirmLabel={
            submitting ? "Resetting..." : isSkill ? "Reset Skill" : "Reset All Progress"
          }
          busy={submitting}
        />
      }
    >
      <div className="space-y-4">
        {errorMessage ? <div className="banner-error">{errorMessage}</div> : null}

        <div className="surface-alert-soft flex items-start gap-2.5 rounded-xl p-3.5 text-sm">
          <RotateCcw
            className="mt-0.5 h-4 w-4 shrink-0 text-[var(--status-alert)]"
            aria-hidden="true"
          />
          <p className="leading-relaxed text-[var(--ink-secondary)]">
            {isSkill
              ? "Resets this skill back to Not started and clears its tutor thread, oral checks, and linked points to clarify. All other skills stay untouched."
              : "Clears mastery across every skill along with tutor threads, oral checks, points to clarify, graded reading quizzes, and practice submissions. Your prerequisite map, readings, and practice prompts stay intact."}
          </p>
        </div>

        <fieldset className="space-y-2">
          <legend className="text-sm font-medium text-[var(--ink-primary)]">
            {isSkill ? "Flashcards for this skill" : "Flashcards"}
          </legend>
          <div className="space-y-2">
            {FLASHCARD_OPTIONS.map((option) => {
              const selected = flashcardsMode === option.value;
              return (
                <label
                  key={option.value}
                  className={`flex min-h-[48px] cursor-pointer items-start gap-3 rounded-xl border p-3 transition-colors ${
                    selected
                      ? "border-[var(--accent-primary)] bg-[var(--accent-primary-soft)]"
                      : "border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-recessed)]"
                  }`}
                >
                  <input
                    type="radio"
                    name="reset-flashcards-mode"
                    value={option.value}
                    checked={selected}
                    disabled={submitting}
                    onChange={() => setFlashcardsMode(option.value)}
                    className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--accent-primary)]"
                  />
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-[var(--ink-primary)]">
                      {isSkill ? option.skillLabel : option.label}
                    </div>
                    <div className="mt-0.5 text-xs leading-relaxed text-[var(--ink-muted)]">
                      {option.hint}
                    </div>
                  </div>
                </label>
              );
            })}
          </div>
        </fieldset>
      </div>
    </Modal>
  );
}
