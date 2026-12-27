import { validateKatexSyntax } from "../math.js";

export type DraftCheckViolationCode =
  | "MISSING_QUESTION"
  | "MULTI_QUESTION"
  | "TRAILING_TEXT_AFTER_QUESTION"
  | "SYCOPHANCY_OPENER"
  | "FORBIDDEN_UNINTRODUCED_TERM"
  | "INVALID_KATEX";

export interface DraftCheckViolation {
  code: DraftCheckViolationCode;
  message: string;
  matched?: string | undefined;
}

export interface DeterministicDraftCheckInput {
  draftMd: string;
  forbiddenTerms?: readonly string[] | undefined;
  introducedConcepts?: readonly string[] | undefined;
  requireSingleQuestion?: boolean | undefined;
  maxQuestions?: number | undefined;
}

export interface DeterministicDraftCheckResult {
  passed: boolean;
  violations: DraftCheckViolation[];
  questionCount: number;
}

const QUESTION_RE = /[?\uFF1F\u061F]/g;
const CJK_OR_THAI_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u;
const SYCOPHANCY_RE =
  /^\s*(?:exactly\s+right|spot\s+on|great\s+(?:job|try|work|thinking|point|catch|effort|answer|intuition)|awesome(?:\s+(?:job|try|work))?|nice\s+(?:job|try|work|catch)|good\s+(?:job|try|work|thinking|effort|catch)|excellent(?:\s+(?:job|work|point))?|brilliant|fantastic|well\s+done|wonderful|amazing|perfect|bravo|you(?:'re|\s+are)\s+(?:so\s+close|almost\s+there|nailing\s+it|on\s+the\s+right\s+track)|love\s+that\s+thinking)\b[!.,:\-—\s]*/i;

const stripNonProse = (text: string): string =>
  text
    .replace(/```[\s\S]*?```/g, " [CODE_BLOCK] ")
    .replace(/https?:\/\/\S+/g, "[URL]")
    .replace(/`[^`]*`/g, (m) => m.replace(QUESTION_RE, ""));

/** Counts `?`, CJK `？` (`\uFF1F`), and Arabic `؟` (`\u061F`) outside code/URLs (R09). */
export function countQuestions(text: string): number {
  return stripNonProse(text).match(QUESTION_RE)?.length ?? 0;
}

/** Unicode-aware term matcher using `(?<![\p{L}\p{N}_])` for spaced scripts and substring for CJK (R09). */
export function containsUnicodeTerm(text: string, term: string): boolean {
  const clean = term.trim();
  if (!clean) return false;
  if (CJK_OR_THAI_RE.test(clean)) return text.toLowerCase().includes(clean.toLowerCase());
  const escaped = clean.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![\\p{L}\\p{N}_])${escaped}(?![\\p{L}\\p{N}_])`, "iu").test(text);
}

/** Deterministic Socratic draft guard run before Critic & after Revision (R08, R09). */
export function runDeterministicDraftChecks(
  input: DeterministicDraftCheckInput,
): DeterministicDraftCheckResult {
  const trimmed = input.draftMd.trim();
  const violations: DraftCheckViolation[] = [];
  const prose = stripNonProse(trimmed);
  const questionCount = prose.match(QUESTION_RE)?.length ?? 0;
  const maxQ = input.maxQuestions ?? 1;

  if (input.requireSingleQuestion ?? true) {
    if (questionCount === 0) {
      violations.push({
        code: "MISSING_QUESTION",
        message: "Tutor draft must end with a question.",
      });
    } else if (questionCount > maxQ) {
      violations.push({
        code: "MULTI_QUESTION",
        message: `Found ${questionCount} questions; at most ${maxQ} allowed per turn.`,
      });
    } else {
      let lastQ = -1;
      for (let i = prose.length - 1; i >= 0; i--) {
        if (prose[i] === "?" || prose[i] === "\uFF1F" || prose[i] === "\u061F") {
          lastQ = i;
          break;
        }
      }
      const trailing = lastQ >= 0 ? prose.slice(lastQ + 1) : "";
      if (trailing.replace(/["'”’»」』*_\s)\].,。!！]+/g, "").length > 0) {
        violations.push({
          code: "TRAILING_TEXT_AFTER_QUESTION",
          message: "Draft contains trailing commentary after the final question mark.",
          matched: trailing.trim().slice(0, 80),
        });
      }
    }
  }

  const praise = SYCOPHANCY_RE.exec(trimmed);
  if (praise) {
    violations.push({
      code: "SYCOPHANCY_OPENER",
      message: "Avoid hollow praise or sycophantic openers.",
      matched: praise[0].trim(),
    });
  }

  const introduced = new Set(
    (input.introducedConcepts ?? []).map((t) => t.trim().toLowerCase()).filter(Boolean),
  );
  for (const term of input.forbiddenTerms ?? []) {
    const norm = term.trim().toLowerCase();
    if (norm && !introduced.has(norm) && containsUnicodeTerm(trimmed, term)) {
      violations.push({
        code: "FORBIDDEN_UNINTRODUCED_TERM",
        message: `Used unintroduced downstream concept "${term}".`,
        matched: term,
      });
    }
  }

  for (const issue of validateKatexSyntax(trimmed)) {
    violations.push({ code: "INVALID_KATEX", message: issue.message, matched: issue.code });
  }

  return { passed: violations.length === 0, violations, questionCount };
}
