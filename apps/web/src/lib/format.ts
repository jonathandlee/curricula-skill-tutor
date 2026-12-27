import {
  assertNever,
  type DomainKind,
  type ExpertiseBand,
  type MasteryStatus,
  type PracticeFormat,
  type PracticeItemKind,
  type TargetDepth,
  type ThemePreference,
} from "@curricula/core";

export function formatMasteryStatus(status: MasteryStatus): string {
  switch (status) {
    case "unassessed":
      return "Not started";
    case "claimed_known":
      return "Self-assessed";
    case "novice":
      return "Getting started";
    case "developing":
      return "Building";
    case "proficient":
      return "Strong";
    case "mastered":
      return "Mastered";
    case "rusty":
      return "Due for review";
    default:
      return assertNever(status);
  }
}

export function masteryStatusTone(status: MasteryStatus): string {
  switch (status) {
    case "mastered":
      return "bg-[var(--status-mastered-soft)] text-[var(--status-mastered)]";
    case "proficient":
      return "bg-[var(--accent-primary-soft)] text-[var(--accent-primary)]";
    case "developing":
    case "claimed_known":
      return "bg-[var(--accent-ochre-soft)] text-[var(--accent-ochre)]";
    case "rusty":
      return "bg-[var(--status-alert-soft)] text-[var(--status-alert)]";
    case "novice":
    case "unassessed":
      return "bg-[var(--bg-recessed)] text-[var(--ink-muted)]";
    default:
      return assertNever(status);
  }
}

export function formatExpertiseBand(band: ExpertiseBand): string {
  switch (band) {
    case "novice":
      return "Guided";
    case "developing":
      return "Socratic";
    case "proficient":
      return "Challenge";
    default:
      return assertNever(band);
  }
}

export function formatDomainKind(domain: DomainKind): string {
  switch (domain) {
    case "computational":
      return "Computational";
    case "mathematical":
      return "Mathematical";
    case "conceptual_humanities":
      return "Humanities & Theory";
    case "applied_creative":
      return "Applied & Creative";
    default:
      return assertNever(domain);
  }
}

export function formatTargetDepth(depth: TargetDepth): string {
  switch (depth) {
    case "foundations":
      return "Foundations";
    case "practical_mastery":
      return "Practical Mastery";
    case "research_frontier":
      return "Research Frontier";
    default:
      return assertNever(depth);
  }
}

export function formatPracticeKind(kind: PracticeItemKind): string {
  switch (kind) {
    case "exercise":
      return "Exercise";
    case "project":
      return "Project";
    case "exam":
      return "Exam";
    default:
      return assertNever(kind);
  }
}

export function formatPracticeFormat(format: PracticeFormat): string {
  switch (format) {
    case "computational":
      return "Coding Lab";
    case "written_analysis":
      return "Written Analysis";
    case "problem_set":
      return "Problem Set";
    case "case_study":
      return "Case Study";
    case "applied_creative":
      return "Applied Studio";
    default:
      return assertNever(format);
  }
}

export function formatPercent(score: number | null): string {
  if (score === null) return "Not yet assessed";
  return `${Math.round(score * 100)}%`;
}

export function formatShortDate(iso: string | null): string {
  if (!iso) return "";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "";
  const diffMin = Math.round((Date.now() - ms) / 60_000);
  if (diffMin < 1) return "Just now";
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHours = Math.round(diffMin / 60);
  if (diffHours < 24) return `${diffHours}h ago`;
  return new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export function applyThemeToDocument(theme: ThemePreference): void {
  if (typeof document === "undefined") return;
  const prefersDark =
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-color-scheme: dark)").matches;
  const isDark = theme === "dark" || (theme === "system" && prefersDark);
  const root = document.documentElement;
  root.classList.add("theme-switching");
  root.dataset.theme = isDark ? "dark" : "light";
  root.classList.toggle("dark", isDark);
  void root.offsetHeight;
  if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
    window.requestAnimationFrame(() => root.classList.remove("theme-switching"));
  } else {
    root.classList.remove("theme-switching");
  }
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) {
    meta.setAttribute("content", isDark ? "#131516" : "#f6f2ea");
  }
  try {
    window.localStorage.setItem("curricula:theme", theme);
  } catch {
    // Ignore storage access restrictions
  }
}

export function isSkillReady(status: MasteryStatus): boolean {
  return status === "proficient" || status === "mastered" || status === "claimed_known";
}
