import { slugify } from "./ids.js";
import type { ColabCellSpec, PracticeItem } from "./types.js";

export class ColabExportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ColabExportError";
  }
}

export interface JupyterNotebookCell {
  id: string;
  cell_type: "markdown" | "code";
  metadata: Record<string, unknown>;
  source: string[];
  execution_count?: null;
  outputs?: unknown[];
}

export interface JupyterNotebook {
  nbformat: 4;
  nbformat_minor: 5;
  metadata: {
    kernelspec: { display_name: string; language: string; name: string };
    language_info: { name: string };
    colab: { name: string; provenance: unknown[] };
  };
  cells: JupyterNotebookCell[];
}

export interface BuildColabNotebookOptions {
  curriculumTitle?: string | undefined;
}

const sanitizeCellId = (raw: string, fallback: string): string =>
  raw
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64) || fallback;

function toLines(content: string): string[] {
  const normalized = content.replace(/\r\n/g, "\n");
  if (!normalized) return [];
  const lines = normalized.split("\n");
  return lines.map((line, i) => (i < lines.length - 1 ? `${line}\n` : line));
}

const makeCell = (id: string, type: "markdown" | "code", source: string): JupyterNotebookCell =>
  type === "markdown"
    ? { id, cell_type: "markdown", metadata: {}, source: toLines(source) }
    : {
        id,
        cell_type: "code",
        metadata: {},
        execution_count: null,
        outputs: [],
        source: toLines(source),
      };

function buildHeaderMarkdown(item: PracticeItem, curriculumTitle?: string): string {
  const rubric = item.rubric
    .map((c) => `- **${c.title}** (${Math.round(c.weight * 100)}%): ${c.description}`)
    .join("\n");
  const prefix = curriculumTitle ? `> Curriculum: **${curriculumTitle}**\n\n` : "";
  return `# ${item.title}\n\n${prefix}${item.promptMd.trim()}\n\n## Evaluation Rubric\n${rubric}`;
}

export function isColabExportable(item: Pick<PracticeItem, "format">): boolean {
  return item.format === "computational";
}

/**
 * Builds a clean nbformat 4.5 notebook strictly for `computational` practice items (R10).
 * Refuses non-computational items and never embeds base64 hidden test suites.
 */
export function buildColabNotebook(
  item: PracticeItem,
  options: BuildColabNotebookOptions = {},
): JupyterNotebook {
  if (!isColabExportable(item)) {
    throw new ColabExportError(
      `Colab notebook export is only available for computational practice items (received format "${item.format}").`,
    );
  }

  const cells: JupyterNotebookCell[] = [];
  const usedIds = new Set<string>();
  const claimId = (raw: string, fallback: string): string => {
    const base = sanitizeCellId(raw, fallback);
    let candidate = base;
    for (let n = 2; usedIds.has(candidate); n++) candidate = `${base.slice(0, 58)}-${n}`;
    usedIds.add(candidate);
    return candidate;
  };

  if (item.colabCells && item.colabCells.length > 0) {
    const first = item.colabCells[0];
    if (!(first?.cellType === "markdown" && first.source.trimStart().startsWith("# "))) {
      cells.push(
        makeCell(
          claimId("overview", "overview"),
          "markdown",
          buildHeaderMarkdown(item, options.curriculumTitle),
        ),
      );
    }
    item.colabCells.forEach((spec: ColabCellSpec, i: number) => {
      cells.push(makeCell(claimId(spec.id, `cell-${i + 1}`), spec.cellType, spec.source));
    });
  } else {
    const fn = slugify(item.title, 32).replace(/-/g, "_");
    const starter =
      item.starterCode?.trim() ||
      `# Starter code for: ${item.title}\ndef solve_${fn}():\n    raise NotImplementedError("Implement solve_${fn}")`;
    cells.push(
      makeCell(
        claimId("overview", "overview"),
        "markdown",
        buildHeaderMarkdown(item, options.curriculumTitle),
      ),
    );
    cells.push(makeCell(claimId("starter", "starter"), "code", starter));
    cells.push(
      makeCell(
        claimId("self-check", "self-check"),
        "code",
        '# Transparent self-check\nprint("Verify shapes, values, and edge cases before submitting.")',
      ),
    );
  }

  return {
    nbformat: 4,
    nbformat_minor: 5,
    metadata: {
      kernelspec: { display_name: "Python 3", language: "python", name: "python3" },
      language_info: { name: "python" },
      colab: { name: `${slugify(item.title, 48)}.ipynb`, provenance: [] },
    },
    cells,
  };
}

export function serializeColabNotebook(
  item: PracticeItem,
  options: BuildColabNotebookOptions = {},
): string {
  return `${JSON.stringify(buildColabNotebook(item, options), null, 2)}\n`;
}
