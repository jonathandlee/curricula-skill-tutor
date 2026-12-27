import type { TurnVerificationMeta } from "@curricula/core";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react";
import { useState } from "react";
import { formatModelLabel } from "../lib/models";

const VERIFICATION_CHECKS: ReadonlyArray<{
  key: keyof TurnVerificationMeta["checks"];
  label: string;
}> = [
  { key: "no_unintroduced_ambush", label: "Only uses introduced concepts" },
  { key: "question_well_formed_and_aligned", label: "Clear question tied to goal" },
  { key: "no_self_spoil", label: "Does not give away the answer" },
  { key: "matches_expertise_and_mode", label: "Matches level & mode" },
  { key: "matches_scope", label: "Matches selected topic scope" },
  { key: "no_sycophancy", label: "Direct & honest tone" },
];

export function VerificationBadge({ verification }: { verification: TurnVerificationMeta }) {
  const [expanded, setExpanded] = useState(false);
  const flagged = verification.status === "flagged";
  const label =
    verification.status === "verified"
      ? "Verified"
      : verification.status === "revised_and_verified"
        ? "Revised & Verified"
        : "Flagged";

  return (
    <div className="mt-3 border-t border-[var(--border-subtle)] pt-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => setExpanded((prev) => !prev)}
          aria-expanded={expanded}
          className={`badge py-1 ${
            flagged ? "badge-ochre badge-ochre-outlined" : "badge-mastered badge-mastered-outlined"
          }`}
        >
          {flagged ? (
            <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />
          ) : (
            <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
          )}
          <span>{label}</span>
          {verification.cross_model ? (
            <span className="badge-pill-surface rounded-full px-1.5 text-[10px] font-semibold text-[var(--ink-secondary)]">
              Cross-model
            </span>
          ) : null}
          {expanded ? (
            <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
          ) : (
            <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
          )}
        </button>

        <span className="text-[11px] text-[var(--ink-muted)]">
          Checked by {formatModelLabel(verification.critic_provider, verification.critic_model)}
        </span>
      </div>

      {expanded ? (
        <div className="recessed-panel mt-2.5 space-y-2.5 p-3 text-xs">
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-[var(--ink-muted)]">
            <span>
              Tutor:{" "}
              <strong className="font-medium text-[var(--ink-primary)]">
                {formatModelLabel(verification.tutor_provider, verification.tutor_model)}
              </strong>
            </span>
            <span>
              Critic:{" "}
              <strong className="font-medium text-[var(--ink-primary)]">
                {formatModelLabel(verification.critic_provider, verification.critic_model)}
              </strong>
            </span>
          </div>

          <ul className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
            {VERIFICATION_CHECKS.map(({ key, label: checkLabel }) => (
              <li key={key} className="flex items-center gap-1.5 text-[var(--ink-secondary)]">
                {verification.checks[key] ? (
                  <CheckCircle2
                    className="h-3.5 w-3.5 shrink-0 text-[var(--status-mastered)]"
                    aria-hidden="true"
                  />
                ) : (
                  <AlertTriangle
                    className="h-3.5 w-3.5 shrink-0 text-[var(--accent-ochre)]"
                    aria-hidden="true"
                  />
                )}
                <span>{checkLabel}</span>
              </li>
            ))}
          </ul>

          {verification.issues_caught.length > 0 ? (
            <div className="space-y-1">
              <div className="font-semibold text-[var(--ink-secondary)]">
                Caught before showing:
              </div>
              <ul className="list-disc space-y-0.5 pl-4 text-[var(--ink-muted)]">
                {verification.issues_caught.map((issue) => (
                  <li key={issue}>{issue}</li>
                ))}
              </ul>
            </div>
          ) : null}

          {verification.remaining_flags.length > 0 ? (
            <div className="space-y-1">
              <div className="font-semibold text-[var(--accent-ochre)]">Open notes:</div>
              <ul className="list-disc space-y-0.5 pl-4 text-[var(--accent-ochre)]">
                {verification.remaining_flags.map((flag) => (
                  <li key={flag}>{flag}</li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
