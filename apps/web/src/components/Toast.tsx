import { AlertCircle, CheckCircle2, Info, X } from "lucide-react";

export type ToastTone = "info" | "success" | "error";

export interface ToastItem {
  readonly id: string;
  readonly message: string;
  readonly tone: ToastTone;
}

export interface ToastRegionProps {
  toasts: readonly ToastItem[];
  onDismiss: (id: string) => void;
}

export function ToastRegion({ toasts, onDismiss }: ToastRegionProps) {
  if (toasts.length === 0) return null;

  return (
    <div
      aria-live="polite"
      className="pointer-events-none fixed left-1/2 top-16 z-50 flex w-[min(24rem,calc(100vw-1.5rem))] -translate-x-1/2 flex-col gap-2 md:left-auto md:right-5 md:translate-x-0"
    >
      {toasts.map((toast) => {
        const icon =
          toast.tone === "success" ? (
            <CheckCircle2
              className="h-4 w-4 shrink-0 text-[var(--status-mastered)]"
              aria-hidden="true"
            />
          ) : toast.tone === "error" ? (
            <AlertCircle
              className="h-4 w-4 shrink-0 text-[var(--status-alert)]"
              aria-hidden="true"
            />
          ) : (
            <Info className="h-4 w-4 shrink-0 text-[var(--accent-primary)]" aria-hidden="true" />
          );

        const borderClass =
          toast.tone === "error"
            ? "border-[var(--status-alert)]/40"
            : toast.tone === "success"
              ? "border-[var(--status-mastered)]/40"
              : "border-[var(--border-strong)]";

        return (
          <div
            key={toast.id}
            role="status"
            className={`pointer-events-auto flex items-center gap-2.5 rounded-xl border ${borderClass} bg-[var(--bg-surface)] px-3.5 py-2.5 text-sm text-[var(--ink-primary)] shadow-[var(--shadow-sheet)]`}
          >
            {icon}
            <span className="min-w-0 flex-1 leading-snug">{toast.message}</span>
            <button
              type="button"
              onClick={() => onDismiss(toast.id)}
              aria-label="Dismiss notification"
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[var(--ink-muted)] hover:bg-[var(--bg-recessed)] hover:text-[var(--ink-primary)]"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
