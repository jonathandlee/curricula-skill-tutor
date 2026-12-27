import type { Flashcard, FlashcardType, SkillNode } from "@curricula/core";
import { Eye, EyeOff, Loader2, RefreshCw, Sparkles, Wand2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, api } from "../lib/api";
import { MathMarkdown } from "./MathMarkdown";
import { Modal } from "./Modal";
import type { ToastTone } from "./Toast";

export type CardComposerRequest =
  | {
      readonly kind: "manual";
      readonly defaultSkillId?: string | undefined;
    }
  | {
      readonly kind: "selection";
      readonly selectedText: string;
      readonly contextMd?: string | undefined;
      readonly defaultSkillId?: string | undefined;
    }
  | {
      readonly kind: "edit";
      readonly card: Flashcard;
    };

export interface CardComposerModalProps {
  request: CardComposerRequest | null;
  curriculumId: string;
  skills: readonly SkillNode[];
  onClose: () => void;
  onSaved: (cards: Flashcard[], mode: "created" | "updated") => void;
  onOpenSettings: () => void;
  onNotify: (message: string, tone?: ToastTone) => void;
}

export function CardComposerModal({
  request,
  curriculumId,
  skills,
  onClose,
  onSaved,
  onOpenSettings,
  onNotify,
}: CardComposerModalProps) {
  const [skillId, setSkillId] = useState("");
  const [cardType, setCardType] = useState<FlashcardType>("basic");
  const [frontMd, setFrontMd] = useState("");
  const [backMd, setBackMd] = useState("");
  const [explanationMd, setExplanationMd] = useState("");
  const [showPreview, setShowPreview] = useState(false);

  const [drafting, setDrafting] = useState(false);
  const [draftNote, setDraftNote] = useState<string | null>(null);
  const [missingKey, setMissingKey] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const frontRef = useRef<HTMLTextAreaElement | null>(null);
  const draftReqIdRef = useRef(0);

  const runAiDraft = useCallback(
    async (
      selectedText: string,
      opts: {
        contextMd?: string | undefined;
        preferredSkillId?: string | undefined;
        preferredCardType?: FlashcardType | undefined;
      } = {},
    ) => {
      const reqId = ++draftReqIdRef.current;
      setDrafting(true);
      setDraftNote(null);
      setMissingKey(false);
      setErrorMsg(null);
      try {
        const res = await api.draftFlashcardFromSelection(curriculumId, {
          selectedText,
          contextMd: opts.contextMd,
          skillId: opts.preferredSkillId || undefined,
          preferredCardType: opts.preferredCardType,
        });
        if (reqId !== draftReqIdRef.current) return;
        setSkillId(res.draft.skillId);
        setCardType(res.draft.cardType);
        setFrontMd(res.draft.frontMd);
        setBackMd(res.draft.backMd);
        setExplanationMd(res.draft.explanationMd ?? "");
        setDraftNote("AI filled in a draft — edit anything before saving.");
      } catch (err) {
        if (reqId !== draftReqIdRef.current) return;
        const isNoKey =
          err instanceof ApiError &&
          (err.code === "MISSING_API_KEY" || err.message.toLowerCase().includes("api key"));
        setMissingKey(isNoKey);
        setDraftNote(
          isNoKey
            ? "Add an API key in Settings to auto-fill with AI, or write your card manually below."
            : err instanceof Error
              ? `Auto-fill failed (${err.message}). You can still write and save manually.`
              : "Auto-fill unavailable. You can still write and save manually.",
        );
      } finally {
        if (reqId === draftReqIdRef.current) setDrafting(false);
      }
    },
    [curriculumId],
  );

  useEffect(() => {
    if (!request) {
      draftReqIdRef.current += 1;
      return;
    }
    const fallbackSkill = skills[0]?.id ?? "";
    setErrorMsg(null);
    setDraftNote(null);
    setMissingKey(false);
    setShowPreview(false);

    if (request.kind === "edit") {
      setDrafting(false);
      setSkillId(request.card.skillId);
      setCardType(request.card.cardType);
      setFrontMd(request.card.frontMd);
      setBackMd(request.card.backMd);
      setExplanationMd(request.card.explanationMd ?? "");
      return;
    }

    const initialSkill =
      request.defaultSkillId && skills.some((s) => s.id === request.defaultSkillId)
        ? request.defaultSkillId
        : fallbackSkill;
    setSkillId(initialSkill);
    setCardType("basic");

    if (request.kind === "manual") {
      setDrafting(false);
      setFrontMd("");
      setBackMd("");
      setExplanationMd("");
      return;
    }

    // Highlight-to-card: prefill a usable fallback front right away while AI drafts a richer card.
    setFrontMd(`What is **${request.selectedText}**?`);
    setBackMd("");
    setExplanationMd("");
    void runAiDraft(request.selectedText, {
      contextMd: request.contextMd,
      preferredSkillId: initialSkill || undefined,
    });
  }, [request, skills, runAiDraft]);

  const handleWrapCloze = () => {
    const el = frontRef.current;
    if (!el) {
      setFrontMd((prev) => `${prev}${prev.endsWith(" ") || !prev ? "" : " "}{{c1::answer}}`);
      return;
    }
    const start = el.selectionStart ?? frontMd.length;
    const end = el.selectionEnd ?? frontMd.length;
    const chosen = frontMd.slice(start, end).trim() || "answer";
    const next = `${frontMd.slice(0, start)}{{c1::${chosen}}}${frontMd.slice(end)}`;
    setFrontMd(next);
    if (!backMd.trim() && chosen !== "answer") setBackMd(chosen);
  };

  const handleSave = async () => {
    if (!request || saving) return;
    if (!skillId) {
      setErrorMsg("Choose a skill for this card.");
      return;
    }
    if (!frontMd.trim() || !backMd.trim()) {
      setErrorMsg("Both front and back are required.");
      return;
    }

    setSaving(true);
    setErrorMsg(null);
    try {
      if (request.kind === "edit") {
        const res = await api.patchFlashcard(curriculumId, request.card.id, {
          skillId,
          frontMd: frontMd.trim(),
          backMd: backMd.trim(),
          explanationMd: explanationMd.trim() || null,
        });
        onSaved([res.card], "updated");
        onNotify("Flashcard updated.", "success");
      } else {
        const res = await api.createFlashcard(curriculumId, {
          skillId,
          cardType,
          frontMd: frontMd.trim(),
          backMd: backMd.trim(),
          explanationMd: explanationMd.trim() || null,
        });
        onSaved(res.cards, "created");
        onNotify(
          res.cards.length > 1
            ? `Added ${res.cards.length} flashcards to your study deck.`
            : "Flashcard added to your study deck.",
          "success",
        );
      }
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Could not save flashcard.");
    } finally {
      setSaving(false);
    }
  };

  const isEdit = request?.kind === "edit";
  const isSelection = request?.kind === "selection";
  const title = isEdit
    ? "Edit Flashcard"
    : isSelection
      ? "Create Card from Highlight"
      : "New Flashcard";
  const subtitle = isEdit
    ? "Update wording, LaTeX, or linked skill."
    : isSelection
      ? "AI drafts a card from your highlight — edit freely before saving."
      : "Write your own card or type a term and auto-fill with AI.";

  return (
    <Modal
      open={request !== null}
      onClose={onClose}
      title={title}
      subtitle={subtitle}
      maxWidthClass="max-w-xl"
      footer={
        <div className="flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => setShowPreview((prev) => !prev)}
            className="btn-secondary min-h-[40px] px-3 text-xs"
          >
            {showPreview ? (
              <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <Eye className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            {showPreview ? "Hide Preview" : "Preview"}
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="btn-secondary min-h-[40px] px-4 text-sm"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={saving || drafting || !frontMd.trim() || !backMd.trim()}
              onClick={() => void handleSave()}
              className="btn-primary min-h-[40px] px-5 text-sm"
            >
              {saving ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  Saving...
                </>
              ) : isEdit ? (
                "Save Changes"
              ) : (
                "Save Card"
              )}
            </button>
          </div>
        </div>
      }
    >
      <div className="space-y-4">
        {isSelection ? (
          <div className="recessed-panel flex flex-col gap-2.5 p-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0">
              <div className="section-label">Highlighted</div>
              <p className="mt-0.5 truncate text-sm font-medium text-[var(--ink-primary)]">
                &ldquo;{request.selectedText}&rdquo;
              </p>
            </div>
            <button
              type="button"
              disabled={drafting}
              onClick={() =>
                void runAiDraft(request.selectedText, {
                  contextMd: request.contextMd,
                  preferredSkillId: skillId || undefined,
                  preferredCardType: cardType,
                })
              }
              className="btn-secondary min-h-[36px] shrink-0 px-3 text-xs"
            >
              {drafting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              {drafting ? "Drafting..." : "Redraft"}
            </button>
          </div>
        ) : null}

        {drafting ? (
          <div
            aria-live="polite"
            className="flex items-center gap-2 rounded-xl border border-[var(--accent-primary)]/30 bg-[var(--accent-primary-soft)]/50 px-3.5 py-2.5 text-xs text-[var(--accent-primary)]"
          >
            <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" aria-hidden="true" />
            <span>Auto-populating card from context...</span>
          </div>
        ) : draftNote ? (
          <div
            className={
              missingKey
                ? "banner-warning text-xs"
                : "flex items-center gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-recessed)] px-3.5 py-2.5 text-xs text-[var(--ink-secondary)]"
            }
          >
            <Sparkles
              className="h-3.5 w-3.5 shrink-0 text-[var(--accent-primary)]"
              aria-hidden="true"
            />
            <span className="min-w-0 flex-1">{draftNote}</span>
            {missingKey ? (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenSettings();
                }}
                className="btn-secondary min-h-[32px] px-2.5 text-xs"
              >
                Settings
              </button>
            ) : null}
          </div>
        ) : null}

        {errorMsg ? <div className="banner-error">{errorMsg}</div> : null}

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor="card-composer-skill" className="mb-1.5 block text-xs font-medium">
              Skill
            </label>
            <select
              id="card-composer-skill"
              value={skillId}
              onChange={(e) => setSkillId(e.target.value)}
              className="field-input h-10 w-full px-3 text-sm"
            >
              {skills.map((skill) => (
                <option key={skill.id} value={skill.id}>
                  {skill.title}
                </option>
              ))}
            </select>
          </div>

          {!isEdit ? (
            <div>
              <span className="mb-1.5 block text-xs font-medium">Card style</span>
              <fieldset className="seg-group w-full">
                <legend className="sr-only">Card style</legend>
                <button
                  type="button"
                  aria-pressed={cardType === "basic"}
                  onClick={() => setCardType("basic")}
                  className={`seg-btn flex-1 ${cardType === "basic" ? "seg-btn-active" : ""}`}
                >
                  Q &amp; A
                </button>
                <button
                  type="button"
                  aria-pressed={cardType === "cloze"}
                  onClick={() => setCardType("cloze")}
                  className={`seg-btn flex-1 ${cardType === "cloze" ? "seg-btn-active" : ""}`}
                >
                  Fill in blank
                </button>
              </fieldset>
            </div>
          ) : null}
        </div>

        <div>
          <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
            <label htmlFor="card-composer-front" className="text-xs font-medium">
              {cardType === "cloze" ? "Front (use {{c1::answer}} for the blank)" : "Front"}
            </label>
            <div className="flex items-center gap-1.5">
              {cardType === "cloze" ? (
                <button
                  type="button"
                  onClick={handleWrapCloze}
                  className="chip-btn min-h-[28px] px-2.5 py-1 text-[11px]"
                >
                  + Blank selection
                </button>
              ) : null}
              {!isEdit && !isSelection ? (
                <button
                  type="button"
                  disabled={drafting || !frontMd.trim()}
                  onClick={() =>
                    void runAiDraft(frontMd.trim(), {
                      preferredSkillId: skillId || undefined,
                      preferredCardType: cardType,
                    })
                  }
                  className="chip-btn min-h-[28px] px-2.5 py-1 text-[11px]"
                >
                  <Wand2 className="h-3 w-3 text-[var(--accent-primary)]" aria-hidden="true" />
                  Auto-fill with AI
                </button>
              ) : null}
            </div>
          </div>
          <textarea
            ref={frontRef}
            id="card-composer-front"
            rows={3}
            value={frontMd}
            onChange={(e) => setFrontMd(e.target.value)}
            placeholder={
              cardType === "cloze"
                ? "Example: Causal necessity is tested by {{c1::corrupting or ablating}} a component and seeing if behavior breaks."
                : "Example: What is causal necessity in activation patching?"
            }
            className="field-input w-full px-3.5 py-2.5 text-sm"
          />
        </div>

        <div>
          <label htmlFor="card-composer-back" className="mb-1.5 block text-xs font-medium">
            {cardType === "cloze" ? "Answer" : "Back"}
          </label>
          <textarea
            id="card-composer-back"
            rows={3}
            value={backMd}
            onChange={(e) => setBackMd(e.target.value)}
            placeholder="Concise, direct answer (Markdown and $LaTeX$ supported)..."
            className="field-input w-full px-3.5 py-2.5 text-sm"
          />
        </div>

        <div>
          <label htmlFor="card-composer-explanation" className="mb-1.5 block text-xs font-medium">
            Explanation / intuition{" "}
            <span className="font-normal text-[var(--ink-muted)]">(optional)</span>
          </label>
          <textarea
            id="card-composer-explanation"
            rows={2}
            value={explanationMd}
            onChange={(e) => setExplanationMd(e.target.value)}
            placeholder="Optional contrast, example, or mental model shown after revealing..."
            className="field-input w-full px-3.5 py-2.5 text-sm"
          />
        </div>

        {showPreview ? (
          <div className="recessed-panel space-y-3 p-3.5 text-sm">
            <div className="section-label">Card Preview</div>
            <div className="rounded-xl bg-[var(--bg-surface)] p-3">
              <div className="mb-1 text-[11px] font-medium text-[var(--ink-muted)]">Front</div>
              <MathMarkdown
                content={frontMd || "_Enter front text above_"}
                clozeMode={cardType === "cloze" ? "hidden" : "none"}
                activeClozeIndex={1}
              />
            </div>
            <div className="rounded-xl bg-[var(--bg-surface)] p-3">
              <div className="mb-1 text-[11px] font-medium text-[var(--ink-muted)]">Back</div>
              <MathMarkdown content={backMd || "_Enter answer above_"} />
              {explanationMd.trim() ? (
                <div className="mt-2 border-t border-[var(--border-subtle)] pt-2 text-xs text-[var(--ink-secondary)]">
                  <MathMarkdown content={explanationMd} />
                </div>
              ) : null}
            </div>
          </div>
        ) : null}
      </div>
    </Modal>
  );
}
