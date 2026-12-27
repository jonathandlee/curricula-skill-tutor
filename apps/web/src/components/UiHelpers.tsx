import type { Flashcard } from "@curricula/core";
import { AlertCircle, Check, Loader2 } from "lucide-react";
import type { ReactNode } from "react";
import { MathMarkdown } from "./MathMarkdown";

export function MissingKeyBanner({
  text,
  onOpenSettings,
  className = "",
}: {
  text: string;
  onOpenSettings: () => void;
  className?: string | undefined;
}) {
  return (
    <div className={`banner-warn ${className}`.trim()}>
      <div className="flex items-start gap-2">
        <AlertCircle
          className="mt-0.5 h-4 w-4 shrink-0 text-[var(--accent-ochre)]"
          aria-hidden="true"
        />
        <span>{text}</span>
      </div>
      <button
        type="button"
        onClick={onOpenSettings}
        className="btn-secondary min-h-[38px] px-3 text-xs font-semibold"
      >
        Open Settings
      </button>
    </div>
  );
}

export function ProposedCardNotice({
  card,
  heading = "Suggested flashcard from this turn",
  deciding,
  onDecide,
}: {
  card: Flashcard;
  heading?: string | undefined;
  deciding: boolean;
  onDecide: (cardId: string, status: "active" | "archived") => void;
}) {
  return (
    <div className="surface-ochre-soft mt-3 rounded-xl p-3">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="text-xs font-semibold text-[var(--accent-ochre)]">{heading}</div>
          {card.proposalReason ? (
            <MathMarkdown content={card.proposalReason} className="inline-prose prose-xs block" />
          ) : null}
          <div className="rounded-lg bg-[var(--bg-surface)] px-3 py-2 text-sm">
            <MathMarkdown
              content={card.frontMd}
              clozeMode="hidden"
              activeClozeIndex={card.clozeIndex ?? 1}
            />
          </div>
        </div>

        {card.status === "proposed" ? (
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              disabled={deciding}
              onClick={() => onDecide(card.id, "active")}
              className="btn-primary min-h-[40px] px-3 text-xs"
            >
              <Check className="h-3.5 w-3.5" aria-hidden="true" />
              Approve
            </button>
            <button
              type="button"
              disabled={deciding}
              onClick={() => onDecide(card.id, "archived")}
              className="btn-secondary min-h-[40px] px-3 text-xs"
            >
              Dismiss
            </button>
          </div>
        ) : (
          <span className="badge badge-muted shrink-0">
            {card.status === "active" ? "Added to Cards" : "Dismissed"}
          </span>
        )}
      </div>
    </div>
  );
}

export function ModalFooter({
  onCancel,
  onConfirm,
  confirmLabel,
  confirmTone = "primary",
  busy = false,
  disabled = false,
  cancelLabel = "Cancel",
  leading,
}: {
  onCancel: () => void;
  onConfirm: () => void;
  confirmLabel: string;
  confirmTone?: "primary" | "danger" | undefined;
  busy?: boolean | undefined;
  disabled?: boolean | undefined;
  cancelLabel?: string | undefined;
  leading?: ReactNode | undefined;
}) {
  return (
    <div className="flex items-center justify-between gap-2.5">
      <div>{leading}</div>
      <div className="flex items-center gap-2.5">
        <button
          type="button"
          disabled={busy}
          onClick={onCancel}
          className="btn-secondary px-4 text-sm"
        >
          {cancelLabel}
        </button>
        <button
          type="button"
          disabled={busy || disabled}
          onClick={onConfirm}
          className={`${confirmTone === "danger" ? "btn-danger" : "btn-primary"} px-5 text-sm`}
        >
          {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : null}
          {confirmLabel}
        </button>
      </div>
    </div>
  );
}

export function EmptyCard({
  title,
  body,
  action,
}: {
  title: string;
  body: string;
  action?: ReactNode | undefined;
}) {
  return (
    <div className="paper-card mx-auto max-w-xl rounded-2xl p-8 text-center">
      <h2 className="font-serif text-xl font-semibold">{title}</h2>
      <p className="mt-2 text-sm text-[var(--ink-secondary)]">{body}</p>
      {action ? <div className="mt-4 flex justify-center">{action}</div> : null}
    </div>
  );
}
