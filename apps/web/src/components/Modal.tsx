import { X } from "lucide-react";
import { type ReactNode, useEffect, useId } from "react";

export interface ModalProps {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string | undefined;
  variant?: "dialog" | "sheet" | undefined;
  maxWidthClass?: string | undefined;
  footer?: ReactNode | undefined;
  children: ReactNode;
}

export function Modal({
  open,
  onClose,
  title,
  subtitle,
  variant = "dialog",
  maxWidthClass = "max-w-lg",
  footer,
  children,
}: ModalProps) {
  const titleId = useId();

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [open, onClose]);

  if (!open) return null;

  const isSheet = variant === "sheet";

  return (
    <div
      className={
        isSheet
          ? "fixed inset-0 z-40 flex items-end justify-end md:items-stretch"
          : "fixed inset-0 z-40 flex items-center justify-center p-3 sm:p-5"
      }
    >
      <button
        type="button"
        aria-label="Close modal backdrop"
        data-testid="modal-backdrop"
        tabIndex={-1}
        onClick={onClose}
        className="fixed inset-0 bg-black/45 backdrop-blur-[2px] transition-opacity"
      />

      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className={
          isSheet
            ? "relative z-10 flex max-h-[90dvh] w-full flex-col rounded-t-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--ink-primary)] shadow-[var(--shadow-sheet)] md:h-full md:max-h-none md:max-w-md md:rounded-l-2xl md:rounded-tr-none"
            : `relative z-10 flex max-h-[88dvh] w-full ${maxWidthClass} max-w-[calc(100vw-1.5rem)] flex-col rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--ink-primary)] shadow-[var(--shadow-sheet)]`
        }
      >
        <header className="flex items-start justify-between gap-3 border-b border-[var(--border-subtle)] px-5 py-4">
          <div className="min-w-0">
            <h2
              id={titleId}
              className="font-serif text-lg font-semibold leading-snug text-[var(--ink-primary)]"
            >
              {title}
            </h2>
            {subtitle ? <p className="mt-0.5 text-sm text-[var(--ink-muted)]">{subtitle}</p> : null}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-[var(--ink-muted)] transition-colors hover:bg-[var(--bg-recessed)] hover:text-[var(--ink-primary)]"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">{children}</div>

        {footer ? (
          <footer className="border-t border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 px-5 py-3.5 pb-safe">
            {footer}
          </footer>
        ) : null}
      </div>
    </div>
  );
}
