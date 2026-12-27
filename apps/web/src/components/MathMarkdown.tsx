import {
  assertNever,
  CLOZE_BLANK_SENTINEL,
  CLOZE_HINT_PREFIX,
  CLOZE_REVEALED_PREFIX,
  formatClozeBack,
  formatClozeFront,
  tokenizeInlineMath,
} from "@curricula/core";
import katex from "katex";
import { Check, Copy } from "lucide-react";
import { Fragment, type ReactNode, useState } from "react";

export interface MathMarkdownProps {
  content: string;
  clozeMode?: "none" | "hidden" | "revealed" | undefined;
  activeClozeIndex?: number | undefined;
  className?: string | undefined;
}

type ClozeSegment =
  | { readonly kind: "text"; readonly value: string }
  | { readonly kind: "blank" }
  | { readonly kind: "hint"; readonly value: string }
  | { readonly kind: "revealed"; readonly value: string };

type MarkdownBlock =
  | { readonly kind: "code"; readonly language: string; readonly code: string }
  | { readonly kind: "math_block"; readonly expr: string }
  | { readonly kind: "heading"; readonly level: 1 | 2 | 3 | 4; readonly text: string }
  | { readonly kind: "blockquote"; readonly text: string }
  | { readonly kind: "ul"; readonly items: string[] }
  | { readonly kind: "ol"; readonly items: string[] }
  | { readonly kind: "table"; readonly headers: string[]; readonly rows: string[][] }
  | { readonly kind: "hr" }
  | { readonly kind: "paragraph"; readonly text: string };

const INLINE_PATTERN =
  "(`[^`\\n]+`|\\*\\*(?:(?!\\*\\*)[^\\n])+?\\*\\*|__(?:(?!__)[^\\n])+?__|\\[[^\\]\\n]+\\]\\([^)\\n]+\\)|(?<!\\*)\\*[^*\\n]+\\*(?!\\*))";
const TABLE_DIV_RE = /^\|?(\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?$/;
const HR_RE = /^(?:-{3,}|\*{3,}|_{3,})$/;

function isSafeHref(raw: string): boolean {
  const s = raw.trim();
  if (s.startsWith("/") && !s.startsWith("//")) return true;
  try {
    const p = new URL(s).protocol;
    return p === "https:" || p === "http:" || p === "mailto:";
  } catch {
    return false;
  }
}

function keyed<T>(items: readonly T[], sig: (item: T) => string, prefix: string) {
  const seen = new Map<string, number>();
  return items.map((item) => {
    const s = sig(item);
    const n = (seen.get(s) ?? 0) + 1;
    seen.set(s, n);
    return { id: `${prefix}-${s}-${n}`, item };
  });
}

function splitClozeSentinels(text: string): ClozeSegment[] {
  const out: ClozeSegment[] = [];
  let cursor = 0;
  while (cursor < text.length) {
    const hits = [
      { kind: "blank" as const, idx: text.indexOf(CLOZE_BLANK_SENTINEL, cursor) },
      { kind: "hint" as const, idx: text.indexOf(CLOZE_HINT_PREFIX, cursor) },
      { kind: "revealed" as const, idx: text.indexOf(CLOZE_REVEALED_PREFIX, cursor) },
    ]
      .filter((h) => h.idx !== -1)
      .sort((a, b) => a.idx - b.idx);
    const first = hits[0];
    if (!first) {
      out.push({ kind: "text", value: text.slice(cursor) });
      break;
    }
    if (first.idx > cursor) out.push({ kind: "text", value: text.slice(cursor, first.idx) });
    if (first.kind === "blank") {
      out.push({ kind: "blank" });
      cursor = first.idx + CLOZE_BLANK_SENTINEL.length;
      continue;
    }
    const prefix = first.kind === "hint" ? CLOZE_HINT_PREFIX : CLOZE_REVEALED_PREFIX;
    const bodyStart = first.idx + prefix.length;
    const closeIdx = text.indexOf("]]", bodyStart);
    if (closeIdx === -1) {
      out.push({ kind: "text", value: text.slice(first.idx) });
      break;
    }
    const value = text.slice(bodyStart, closeIdx);
    out.push(first.kind === "hint" ? { kind: "hint", value } : { kind: "revealed", value });
    cursor = closeIdx + 2;
  }
  return out;
}

function KatexNode({ expr, displayMode }: { expr: string; displayMode: boolean }) {
  const html = katex.renderToString(expr, {
    displayMode,
    throwOnError: false,
    strict: "ignore",
    trust: false,
  });
  return displayMode ? (
    <div
      className="math-display-wrap"
      // biome-ignore lint/security/noDangerouslySetInnerHtml: KaTeX produces sanitized math markup with trust disabled.
      dangerouslySetInnerHTML={{ __html: html }}
    />
  ) : (
    <span
      className="math-inline-wrap"
      // biome-ignore lint/security/noDangerouslySetInnerHtml: KaTeX produces sanitized math markup with trust disabled.
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}

function renderFormattedText(text: string, prefix: string): ReactNode[] {
  const src = text.replace(/\\\$/g, "$");
  const nodes: ReactNode[] = [];
  const re = new RegExp(INLINE_PATTERN, "g");
  let last = 0;
  let seq = 0;
  for (let m = re.exec(src); m !== null; m = re.exec(src)) {
    if (m.index > last) {
      nodes.push(<Fragment key={`${prefix}-t${seq++}`}>{src.slice(last, m.index)}</Fragment>);
    }
    const raw = m[0];
    if (raw.startsWith("`")) {
      nodes.push(<code key={`${prefix}-c${seq++}`}>{raw.slice(1, -1)}</code>);
    } else if (raw.startsWith("**") || raw.startsWith("__")) {
      nodes.push(
        <strong key={`${prefix}-b${seq++}`} className="font-semibold">
          {renderFormattedText(raw.slice(2, -2), `${prefix}-bi${seq}`)}
        </strong>,
      );
    } else if (raw.startsWith("*")) {
      nodes.push(
        <em key={`${prefix}-i${seq++}`}>
          {renderFormattedText(raw.slice(1, -1), `${prefix}-ii${seq}`)}
        </em>,
      );
    } else {
      const split = raw.indexOf("](");
      const label = raw.slice(1, split);
      const href = raw.slice(split + 2, -1);
      nodes.push(
        isSafeHref(href) ? (
          <a
            key={`${prefix}-a${seq++}`}
            href={href}
            target={href.startsWith("/") ? undefined : "_blank"}
            rel={href.startsWith("/") ? undefined : "noopener noreferrer"}
          >
            {label}
          </a>
        ) : (
          <Fragment key={`${prefix}-u${seq++}`}>{label}</Fragment>
        ),
      );
    }
    last = m.index + raw.length;
  }
  if (last < src.length) nodes.push(<Fragment key={`${prefix}-e`}>{src.slice(last)}</Fragment>);
  return nodes;
}

function renderMathAndText(text: string, prefix: string): ReactNode[] {
  return keyed(tokenizeInlineMath(text), (t) => `${t.kind}:${t.value.slice(0, 20)}`, prefix).map(
    ({ id, item }) => {
      switch (item.kind) {
        case "display_math":
          return <KatexNode key={id} expr={item.value} displayMode />;
        case "inline_math":
          return <KatexNode key={id} expr={item.value} displayMode={false} />;
        case "text":
          return <Fragment key={id}>{renderFormattedText(item.value, id)}</Fragment>;
        default:
          return assertNever(item);
      }
    },
  );
}

function renderInline(text: string, prefix: string): ReactNode[] {
  return keyed(
    splitClozeSentinels(text),
    (s) => (s.kind === "blank" ? "blank" : `${s.kind}:${s.value.slice(0, 20)}`),
    prefix,
  ).map(({ id, item }) => {
    switch (item.kind) {
      case "blank":
        return (
          <span key={id} className="cloze-blank" data-cloze="blank">
            [ ... ]
          </span>
        );
      case "hint":
        return (
          <span key={id} className="cloze-blank" data-cloze="hint">
            [ {item.value} ]
          </span>
        );
      case "revealed":
        return (
          <span key={id} className="cloze-revealed" data-cloze="revealed">
            {renderMathAndText(item.value, `${id}-r`)}
          </span>
        );
      case "text":
        return <Fragment key={id}>{renderMathAndText(item.value, id)}</Fragment>;
      default:
        return assertNever(item);
    }
  });
}

const splitRow = (line: string) =>
  line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((c) => c.trim());

function parseMarkdownBlocks(input: string): MarkdownBlock[] {
  const lines = input.replace(/\r\n/g, "\n").split("\n");
  const blocks: MarkdownBlock[] = [];
  let i = 0;

  const isBlockStart = (t: string) =>
    !t ||
    t.startsWith("```") ||
    t.startsWith("$$") ||
    /^#{1,4}\s+/.test(t) ||
    t.startsWith(">") ||
    /^[-*+]\s+/.test(t) ||
    /^\d+\.\s+/.test(t) ||
    HR_RE.test(t);

  while (i < lines.length) {
    const line = lines[i] ?? "";
    const trimmed = line.trim();
    if (!trimmed) {
      i += 1;
      continue;
    }
    if (trimmed.startsWith("```")) {
      const language = trimmed.slice(3).trim();
      const buf: string[] = [];
      for (i += 1; i < lines.length && !(lines[i] ?? "").trim().startsWith("```"); i += 1)
        buf.push(lines[i] ?? "");
      if (i < lines.length) i += 1;
      blocks.push({ kind: "code", language, code: buf.join("\n") });
      continue;
    }
    if (trimmed.startsWith("$$")) {
      if (trimmed.length > 4 && trimmed.endsWith("$$")) {
        blocks.push({ kind: "math_block", expr: trimmed.slice(2, -2).trim() });
        i += 1;
        continue;
      }
      const buf: string[] = [trimmed.slice(2)];
      for (i += 1; i < lines.length; i += 1) {
        const curr = lines[i] ?? "";
        const close = curr.indexOf("$$");
        if (close !== -1) {
          buf.push(curr.slice(0, close));
          i += 1;
          break;
        }
        buf.push(curr);
      }
      blocks.push({ kind: "math_block", expr: buf.join("\n").trim() });
      continue;
    }
    if (HR_RE.test(trimmed)) {
      blocks.push({ kind: "hr" });
      i += 1;
      continue;
    }
    const h = /^(#{1,4})\s+(.+)$/.exec(trimmed);
    if (h?.[1] && h[2]) {
      blocks.push({
        kind: "heading",
        level: Math.min(4, h[1].length) as 1 | 2 | 3 | 4,
        text: h[2].trim(),
      });
      i += 1;
      continue;
    }
    if (trimmed.startsWith(">")) {
      const buf: string[] = [];
      while (i < lines.length && (lines[i] ?? "").trim().startsWith(">")) {
        buf.push((lines[i] ?? "").trim().replace(/^>\s?/, ""));
        i += 1;
      }
      blocks.push({ kind: "blockquote", text: buf.join("\n") });
      continue;
    }
    if (line.includes("|") && TABLE_DIV_RE.test((lines[i + 1] ?? "").trim())) {
      const headers = splitRow(line);
      const rows: string[][] = [];
      for (
        i += 2;
        i < lines.length && (lines[i] ?? "").includes("|") && (lines[i] ?? "").trim();
        i += 1
      ) {
        rows.push(splitRow(lines[i] ?? ""));
      }
      blocks.push({ kind: "table", headers, rows });
      continue;
    }
    if (/^[-*+]\s+/.test(trimmed) || /^\d+\.\s+/.test(trimmed)) {
      const ordered = /^\d+\.\s+/.test(trimmed);
      const re = ordered ? /^\d+\.\s+/ : /^[-*+]\s+/;
      const items: string[] = [];
      while (i < lines.length && re.test((lines[i] ?? "").trim())) {
        items.push((lines[i] ?? "").trim().replace(re, ""));
        i += 1;
      }
      blocks.push({ kind: ordered ? "ol" : "ul", items });
      continue;
    }
    const buf: string[] = [line];
    for (i += 1; i < lines.length && !isBlockStart((lines[i] ?? "").trim()); i += 1)
      buf.push(lines[i] ?? "");
    blocks.push({ kind: "paragraph", text: buf.join("\n") });
  }
  return blocks;
}

function CodeBlock({ language, code }: { language: string; code: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="my-3 overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-recessed)]">
      <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-3 py-1.5 text-xs text-[var(--ink-muted)]">
        <span className="font-mono">{language || "code"}</span>
        <button
          type="button"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(code);
              setCopied(true);
              window.setTimeout(() => setCopied(false), 1600);
            } catch {
              // Ignore clipboard restrictions
            }
          }}
          className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-[var(--ink-secondary)] hover:bg-[var(--bg-surface)]"
        >
          {copied ? (
            <Check className="h-3.5 w-3.5 text-[var(--status-mastered)]" aria-hidden="true" />
          ) : (
            <Copy className="h-3.5 w-3.5" aria-hidden="true" />
          )}
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <pre className="overflow-x-auto p-3.5 font-mono text-xs leading-relaxed">
        <code>{code}</code>
      </pre>
    </div>
  );
}

export function MathMarkdown({
  content,
  clozeMode = "none",
  activeClozeIndex = 1,
  className = "",
}: MathMarkdownProps) {
  const prepared =
    clozeMode === "hidden"
      ? formatClozeFront(content, activeClozeIndex)
      : clozeMode === "revealed"
        ? formatClozeBack(content, activeClozeIndex)
        : content;

  const blocks = keyed(
    parseMarkdownBlocks(prepared),
    (b) =>
      b.kind === "hr"
        ? "hr"
        : b.kind === "code"
          ? `code:${b.code.slice(0, 20)}`
          : b.kind === "math_block"
            ? `math:${b.expr.slice(0, 20)}`
            : b.kind === "table"
              ? `tbl:${b.headers.join("|").slice(0, 20)}`
              : b.kind === "ul" || b.kind === "ol"
                ? `${b.kind}:${(b.items[0] ?? "").slice(0, 20)}`
                : `${b.kind}:${b.text.slice(0, 20)}`,
    "b",
  );

  return (
    <div className={`prose-study ${className}`.trim()}>
      {blocks.map(({ id, item: block }) => {
        switch (block.kind) {
          case "code":
            return <CodeBlock key={id} language={block.language} code={block.code} />;
          case "math_block":
            return <KatexNode key={id} expr={block.expr} displayMode />;
          case "hr":
            return <hr key={id} className="my-4 border-[var(--border-subtle)]" />;
          case "heading": {
            const inner = renderInline(block.text, id);
            if (block.level === 1) return <h1 key={id}>{inner}</h1>;
            if (block.level === 2) return <h2 key={id}>{inner}</h2>;
            if (block.level === 3) return <h3 key={id}>{inner}</h3>;
            return <h4 key={id}>{inner}</h4>;
          }
          case "blockquote":
            return (
              <blockquote key={id}>
                {keyed(block.text.split("\n"), (l) => l.slice(0, 20), `${id}-q`).map((e) => (
                  <p key={e.id}>{renderInline(e.item, e.id)}</p>
                ))}
              </blockquote>
            );
          case "ul":
            return (
              <ul key={id}>
                {keyed(block.items, (x) => x.slice(0, 20), `${id}-u`).map((e) => (
                  <li key={e.id}>{renderInline(e.item, e.id)}</li>
                ))}
              </ul>
            );
          case "ol":
            return (
              <ol key={id}>
                {keyed(block.items, (x) => x.slice(0, 20), `${id}-o`).map((e) => (
                  <li key={e.id}>{renderInline(e.item, e.id)}</li>
                ))}
              </ol>
            );
          case "table":
            return (
              <div
                key={id}
                className="my-3 overflow-x-auto rounded-lg border border-[var(--border-subtle)]"
              >
                <table className="w-full border-collapse text-left text-sm">
                  <thead className="bg-[var(--bg-recessed)]">
                    <tr>
                      {keyed(block.headers, (h) => h.slice(0, 20), `${id}-h`).map((h) => (
                        <th
                          key={h.id}
                          className="border-b border-[var(--border-subtle)] px-3 py-2 font-semibold"
                        >
                          {renderInline(h.item, h.id)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {keyed(block.rows, (r) => r.join("|").slice(0, 24), `${id}-r`).map((r) => (
                      <tr
                        key={r.id}
                        className="border-b border-[var(--border-subtle)] last:border-b-0"
                      >
                        {keyed(r.item, (c) => c.slice(0, 20), r.id).map((c) => (
                          <td key={c.id} className="px-3 py-2">
                            {renderInline(c.item, c.id)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          case "paragraph": {
            const lines = keyed(block.text.split("\n"), (l) => l.slice(0, 20), `${id}-l`);
            const lastId = lines[lines.length - 1]?.id;
            return (
              <p key={id}>
                {lines.map((e) => (
                  <Fragment key={e.id}>
                    {renderInline(e.item, e.id)}
                    {e.id !== lastId ? <br /> : null}
                  </Fragment>
                ))}
              </p>
            );
          }
          default:
            return assertNever(block);
        }
      })}
    </div>
  );
}
