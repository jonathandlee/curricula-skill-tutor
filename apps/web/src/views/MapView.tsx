import {
  type MisconceptionRecord,
  type SkillNode,
  selectNextRecommendedSkillId,
} from "@curricula/core";
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Layers,
  MessageSquare,
  MoreHorizontal,
  RefreshCw,
  RotateCcw,
  Trash2,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Modal } from "../components/Modal";
import { PrerequisiteMap } from "../components/PrerequisiteMap";
import { ResetProgressModal, type ResetProgressTarget } from "../components/ResetProgressModal";
import type { ToastTone } from "../components/Toast";
import { api, type CurriculumWorkspaceData } from "../lib/api";
import {
  formatDomainKind,
  formatMasteryStatus,
  formatPercent,
  isSkillReady,
  masteryStatusTone,
} from "../lib/format";

export interface MapViewProps {
  workspace: CurriculumWorkspaceData;
  canDeleteCurriculum: boolean;
  onSkillUpdated: (skill: SkillNode, misconceptions: MisconceptionRecord[]) => void;
  onWorkspaceReset?:
    | ((workspace: CurriculumWorkspaceData, resetSkillId: string | null) => void)
    | undefined;
  onRegenerateCurriculum?: (() => void) | undefined;
  onStartOverallTutor: () => void;
  onOpenSkillTutor: (skillId: string) => void;
  onOpenSkillCards: (skillId: string) => void;
  onDeleteCurriculum: (curriculumId: string) => Promise<void>;
  onNotify: (message: string, tone?: ToastTone) => void;
}

function DimensionBar({ label, score }: { label: string; score: number | null }) {
  const pct = score === null ? 0 : Math.round(score * 100);
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between text-xs">
        <span className="font-medium text-[var(--ink-secondary)]">{label}</span>
        <span className={score === null ? "italic text-[var(--ink-muted)]" : "font-semibold"}>
          {formatPercent(score)}
        </span>
      </div>
      <div className="h-2 w-full overflow-hidden rounded-full bg-[var(--bg-recessed)]">
        {score !== null ? (
          <div
            className="h-full rounded-full bg-[var(--accent-primary)] transition-all duration-300"
            style={{ width: `${Math.max(4, pct)}%` }}
          />
        ) : null}
      </div>
    </div>
  );
}

export function MapView({
  workspace,
  canDeleteCurriculum,
  onSkillUpdated,
  onWorkspaceReset,
  onRegenerateCurriculum,
  onStartOverallTutor,
  onOpenSkillTutor,
  onOpenSkillCards,
  onDeleteCurriculum,
  onNotify,
}: MapViewProps) {
  const { curriculum, skills, edges, misconceptions } = workspace;
  const [selectedSkillId, setSelectedSkillId] = useState<string | null>(null);
  const [updatingSkill, setUpdatingSkill] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [resetTarget, setResetTarget] = useState<ResetProgressTarget | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const handlePointerDown = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        setMenuOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [menuOpen]);

  const recommendedSkillId = useMemo(
    () => selectNextRecommendedSkillId(skills, edges),
    [skills, edges],
  );
  const recommendedSkill = skills.find((s) => s.id === recommendedSkillId) ?? null;
  const selectedSkill = skills.find((s) => s.id === selectedSkillId) ?? null;

  const readyCount = skills.filter((s) => isSkillReady(s.status)).length;
  const readyPct = skills.length > 0 ? Math.round((readyCount / skills.length) * 100) : 0;

  const misconceptionCountBySkill = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const item of misconceptions) {
      if (item.status === "active" && item.skillId) {
        counts[item.skillId] = (counts[item.skillId] ?? 0) + 1;
      }
    }
    return counts;
  }, [misconceptions]);

  const activeSkillMisconceptions = selectedSkill
    ? misconceptions.filter((m) => m.status === "active" && m.skillId === selectedSkill.id)
    : [];

  const parentSkills = selectedSkill
    ? edges
        .filter((e) => e.toSkillId === selectedSkill.id)
        .map((e) => skills.find((s) => s.id === e.fromSkillId))
        .filter((s): s is SkillNode => s !== undefined)
    : [];

  const patchSkill = async (
    skill: SkillNode,
    body: { claimedKnown?: boolean; resolveMisconceptionId?: string },
    msg: string,
    tone: ToastTone,
  ) => {
    setUpdatingSkill(true);
    try {
      const res = await api.patchSkill(curriculum.id, skill.id, body);
      onSkillUpdated(res.skill, res.misconceptions);
      onNotify(msg, tone);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "Could not update skill.", "error");
    } finally {
      setUpdatingSkill(false);
    }
  };

  return (
    <div className="space-y-6">
      <section className="paper-card rounded-2xl p-5 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="badge badge-pine">{formatDomainKind(curriculum.domainKind)}</span>
              <span className="text-xs font-medium text-[var(--ink-muted)]">
                {readyCount} / {skills.length} skills ready
              </span>
            </div>
            <h1 className="font-serif text-2xl font-semibold tracking-tight sm:text-[1.7rem]">
              {curriculum.title}
            </h1>
            <p className="max-w-3xl text-sm leading-relaxed text-[var(--ink-secondary)]">
              {curriculum.goalPrompt}
            </p>
          </div>

          <div ref={menuRef} className="relative shrink-0">
            {confirmDelete ? (
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={deleting}
                  onClick={async () => {
                    setDeleting(true);
                    try {
                      await onDeleteCurriculum(curriculum.id);
                      setConfirmDelete(false);
                    } finally {
                      setDeleting(false);
                    }
                  }}
                  className="btn-danger min-h-[40px] px-3 text-xs"
                >
                  {deleting ? "Removing..." : "Confirm delete"}
                </button>
                <button
                  type="button"
                  disabled={deleting}
                  onClick={() => setConfirmDelete(false)}
                  className="btn-secondary min-h-[40px] px-3 text-xs"
                >
                  Cancel
                </button>
              </div>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => setMenuOpen((prev) => !prev)}
                  aria-label="Curriculum actions"
                  aria-haspopup="menu"
                  aria-expanded={menuOpen}
                  className="flex h-10 w-10 items-center justify-center rounded-xl text-[var(--ink-muted)] transition-colors hover:bg-[var(--bg-recessed)] hover:text-[var(--ink-primary)]"
                >
                  <MoreHorizontal className="h-5 w-5" aria-hidden="true" />
                </button>

                {menuOpen ? (
                  <div
                    role="menu"
                    aria-label="Curriculum actions"
                    className="paper-card absolute right-0 top-12 z-20 w-52 rounded-xl p-1.5 shadow-[var(--shadow-sheet)]"
                  >
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMenuOpen(false);
                        setResetTarget({
                          kind: "curriculum",
                          curriculumId: curriculum.id,
                          title: curriculum.title,
                        });
                      }}
                      className="flex min-h-[40px] w-full items-center gap-2.5 rounded-lg px-3 text-left text-sm font-medium text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-recessed)]"
                    >
                      <RotateCcw
                        className="h-4 w-4 shrink-0 text-[var(--ink-muted)]"
                        aria-hidden="true"
                      />
                      Reset progress
                    </button>

                    {onRegenerateCurriculum ? (
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setMenuOpen(false);
                          onRegenerateCurriculum();
                        }}
                        className="flex min-h-[40px] w-full items-center gap-2.5 rounded-lg px-3 text-left text-sm font-medium text-[var(--ink-primary)] transition-colors hover:bg-[var(--bg-recessed)]"
                      >
                        <RefreshCw
                          className="h-4 w-4 shrink-0 text-[var(--ink-muted)]"
                          aria-hidden="true"
                        />
                        Regenerate map
                      </button>
                    ) : null}

                    {canDeleteCurriculum ? (
                      <>
                        <div className="my-1 border-t border-[var(--border-subtle)]" />
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setMenuOpen(false);
                            setConfirmDelete(true);
                          }}
                          className="flex min-h-[40px] w-full items-center gap-2.5 rounded-lg px-3 text-left text-sm font-medium text-[var(--status-alert)] transition-colors hover:bg-[var(--status-alert-soft)]"
                        >
                          <Trash2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                          Delete curriculum
                        </button>
                      </>
                    ) : null}
                  </div>
                ) : null}
              </>
            )}
          </div>
        </div>

        <div className="mt-4 h-2 w-full overflow-hidden rounded-full bg-[var(--bg-recessed)]">
          <div
            className="h-full rounded-full bg-[var(--accent-primary)] transition-all duration-300"
            style={{ width: `${readyPct}%` }}
          />
        </div>

        <div className="mt-5 flex flex-wrap items-center gap-3">
          <button type="button" onClick={onStartOverallTutor} className="btn-primary px-4 text-sm">
            <MessageSquare className="h-4 w-4" aria-hidden="true" />
            Tutor Overall Goal
          </button>

          {recommendedSkill ? (
            <button
              type="button"
              onClick={() => onOpenSkillTutor(recommendedSkill.id)}
              className="btn-secondary max-w-full px-4 text-sm"
            >
              <span className="truncate">Continue: {recommendedSkill.title}</span>
              <ArrowRight className="h-4 w-4 shrink-0" aria-hidden="true" />
            </button>
          ) : null}
        </div>
      </section>

      <PrerequisiteMap
        skills={skills}
        edges={edges}
        selectedSkillId={selectedSkillId}
        recommendedSkillId={recommendedSkillId}
        misconceptionCountBySkill={misconceptionCountBySkill}
        onSelectSkill={setSelectedSkillId}
      />

      <Modal
        open={selectedSkill !== null && resetTarget === null}
        onClose={() => setSelectedSkillId(null)}
        title={selectedSkill?.title ?? ""}
        subtitle={
          selectedSkill
            ? `Stage ${selectedSkill.tier + 1} · ${formatMasteryStatus(selectedSkill.status)}`
            : undefined
        }
        variant="sheet"
        footer={
          selectedSkill ? (
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => {
                  const id = selectedSkill.id;
                  setSelectedSkillId(null);
                  onOpenSkillTutor(id);
                }}
                className="btn-primary px-3 text-sm"
              >
                <MessageSquare className="h-4 w-4" aria-hidden="true" />
                Tutor this Skill
              </button>
              <button
                type="button"
                onClick={() => {
                  const id = selectedSkill.id;
                  setSelectedSkillId(null);
                  onOpenSkillCards(id);
                }}
                className="btn-secondary px-3 text-sm"
              >
                <Layers className="h-4 w-4" aria-hidden="true" />
                Cards for Skill
              </button>
            </div>
          ) : null
        }
      >
        {selectedSkill ? (
          <div className="space-y-5">
            <div className="flex flex-wrap items-center gap-2">
              <span className={`badge ${masteryStatusTone(selectedSkill.status)}`}>
                {formatMasteryStatus(selectedSkill.status)}
              </span>
              {selectedSkill.evidenceCount > 0 ? (
                <span className="text-xs text-[var(--ink-muted)]">
                  {selectedSkill.evidenceCount} check{selectedSkill.evidenceCount === 1 ? "" : "s"}
                </span>
              ) : null}
            </div>

            <p className="text-sm leading-relaxed text-[var(--ink-secondary)]">
              {selectedSkill.summary}
            </p>

            <div className="recessed-panel space-y-3 p-3.5">
              <DimensionBar
                label="Conceptual understanding"
                score={selectedSkill.conceptualScore}
              />
              <DimensionBar label="Applied practice" score={selectedSkill.appliedScore} />
              <DimensionBar label="Memory recall" score={selectedSkill.recallScore} />
            </div>

            <label className="recessed-panel flex min-h-[44px] cursor-pointer items-center justify-between gap-3 px-3.5 py-2.5">
              <div>
                <div className="text-sm font-medium">Already know this</div>
                <div className="text-xs text-[var(--ink-muted)]">Unlock downstream topics now</div>
              </div>
              <input
                type="checkbox"
                disabled={updatingSkill}
                checked={selectedSkill.claimedKnown}
                onChange={() =>
                  void patchSkill(
                    selectedSkill,
                    { claimedKnown: !selectedSkill.claimedKnown },
                    selectedSkill.claimedKnown
                      ? "Returned to active study."
                      : "Marked as already known.",
                    "info",
                  )
                }
                className="h-5 w-5 accent-[var(--accent-primary)]"
              />
            </label>

            {parentSkills.length > 0 ? (
              <div className="space-y-1.5">
                <h3 className="section-label">Prerequisites</h3>
                <div className="flex flex-wrap gap-1.5">
                  {parentSkills.map((parent) => (
                    <button
                      key={parent.id}
                      type="button"
                      onClick={() => setSelectedSkillId(parent.id)}
                      className="chip-btn min-h-[34px]"
                    >
                      {parent.title}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}

            {selectedSkill.masteryCriteria.length > 0 ? (
              <div className="space-y-2">
                <h3 className="section-label">What mastery looks like</h3>
                <ul className="space-y-1.5 text-sm text-[var(--ink-secondary)]">
                  {selectedSkill.masteryCriteria.map((criterion) => (
                    <li key={criterion} className="flex items-start gap-2">
                      <CheckCircle2
                        className="mt-0.5 h-4 w-4 shrink-0 text-[var(--accent-primary)]"
                        aria-hidden="true"
                      />
                      <span>{criterion}</span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            {activeSkillMisconceptions.length > 0 ? (
              <div className="space-y-2">
                <h3 className="section-label text-[var(--accent-ochre)]">
                  Points to clarify ({activeSkillMisconceptions.length})
                </h3>
                {activeSkillMisconceptions.map((mis) => (
                  <div key={mis.id} className="surface-ochre-soft rounded-xl p-3 text-sm">
                    <div className="flex items-start gap-2">
                      <AlertTriangle
                        className="mt-0.5 h-4 w-4 shrink-0 text-[var(--accent-ochre)]"
                        aria-hidden="true"
                      />
                      <div className="min-w-0 flex-1">
                        <p>{mis.summary}</p>
                        {mis.learnerQuote ? (
                          <p className="mt-1 text-xs italic text-[var(--ink-muted)]">
                            “{mis.learnerQuote}”
                          </p>
                        ) : null}
                      </div>
                    </div>
                    <div className="mt-2 flex justify-end">
                      <button
                        type="button"
                        disabled={updatingSkill}
                        onClick={() =>
                          void patchSkill(
                            selectedSkill,
                            { resolveMisconceptionId: mis.id },
                            "Point marked resolved.",
                            "success",
                          )
                        }
                        className="btn-secondary min-h-[36px] px-3 text-xs"
                      >
                        Mark resolved
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            ) : null}

            <div className="flex items-center justify-between gap-3 border-t border-[var(--border-subtle)] pt-4">
              <div className="min-w-0">
                <div className="text-xs font-medium text-[var(--ink-secondary)]">
                  Start this skill fresh
                </div>
                <div className="text-xs text-[var(--ink-muted)]">
                  Clear mastery, tutor thread, and oral checks
                </div>
              </div>
              <button
                type="button"
                disabled={updatingSkill}
                onClick={() =>
                  setResetTarget({
                    kind: "skill",
                    curriculumId: curriculum.id,
                    skillId: selectedSkill.id,
                    title: selectedSkill.title,
                  })
                }
                className="btn-danger-subtle shrink-0 px-3 text-xs"
              >
                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                Reset skill
              </button>
            </div>
          </div>
        ) : null}
      </Modal>

      <ResetProgressModal
        target={resetTarget}
        onClose={() => setResetTarget(null)}
        onResetComplete={(updated, target) => {
          onWorkspaceReset?.(updated, target.kind === "skill" ? target.skillId : null);
        }}
        onNotify={onNotify}
      />
    </div>
  );
}
