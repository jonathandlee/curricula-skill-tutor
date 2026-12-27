import { describe, expect, it } from "vitest";
import {
  ByokVendorSchema,
  buildColabNotebook,
  ColabExportError,
  chunkTextIntoPassages,
  classifyReadingInput,
  createId,
  decodeHtmlEntities,
  defaultPracticeFormatForDomain,
  detectReadingReferences,
  ID_PREFIXES,
  isColabExportable,
  isValidPrefixedId,
  PlanCurriculumRequestSchema,
  type PracticeFormat,
  type PracticeItem,
  RoleRouteConfigSchema,
  serializeColabNotebook,
  slugify,
  stripHtmlToCleanText,
  TutorTurnRequestSchema,
  tutorScopeKey,
} from "../src/index.js";

function makePracticeItem(format: PracticeFormat): PracticeItem {
  return {
    id: "prc_01TESTPRACTICE000000000001",
    curriculumId: "cur_01TESTCUR00000000000000001",
    itemKind: "exercise",
    format,
    title: format === "computational" ? "Activation Patching Lab" : "ii-V-I Voice Leading Drill",
    promptMd: "Demonstrate mastery clearly.",
    skillIds: ["sk_01TESTSKILL00000000000001"],
    rubric: [
      { id: "r1", title: "Accuracy", description: "Correct derivation or output.", weight: 1 },
    ],
    starterCode: format === "computational" ? "def patch(x):\n    return x\n" : null,
    colabCells: null,
    estimatedMinutes: 20,
    createdAt: "2026-12-14T00:00:00.000Z",
  };
}

describe("Colab nbformat 4.5 exporter (R10)", () => {
  it("R10: refuses ALL non-computational practice formats (Jazz, Law, Math, Written)", () => {
    const nonComputational: PracticeFormat[] = [
      "written_analysis",
      "problem_set",
      "case_study",
      "applied_creative",
    ];
    for (const fmt of nonComputational) {
      const item = makePracticeItem(fmt);
      expect(isColabExportable(item)).toBe(false);
      expect(() => buildColabNotebook(item)).toThrow(ColabExportError);
    }
  });

  it("R10: exports clean nbformat 4.5 notebook for computational items with ZERO obfuscated hidden tests", () => {
    const item = makePracticeItem("computational");
    expect(isColabExportable(item)).toBe(true);
    const jsonText = serializeColabNotebook(item, { curriculumTitle: "PyTorch Patching" });
    const nb = JSON.parse(jsonText) as {
      nbformat: number;
      nbformat_minor: number;
      cells: Array<{ id: string; cell_type: string; source: string[] }>;
    };
    expect(nb.nbformat).toBe(4);
    expect(nb.nbformat_minor).toBe(5);
    expect(nb.cells.length).toBeGreaterThanOrEqual(2);
    expect(jsonText).not.toContain("_OBFUSCATED_TEST_SUITE_B64");
    expect(jsonText).not.toContain("test_hidden.py");
    expect(jsonText).not.toContain("base64.b64decode");
  });
});

describe("Readings detection, HTML sanitization, and chunking", () => {
  it("detects arXiv URLs/IDs/DataCite DOIs, standard DOIs, and generic HTTPS URLs without duplicates", () => {
    const text = [
      "Read https://arxiv.org/abs/2205.14135v2 and arXiv:2205.14135 (same paper),",
      "plus DataCite 10.48550/arXiv.2205.14135,",
      "DOI https://doi.org/10.1145/3600006.3613165,",
      "and blog https://transformer-circuits.pub/2021/framework/index.html.",
    ].join(" ");
    const refs = detectReadingReferences(text);
    expect(refs.map((r) => [r.kind, r.canonicalRef])).toEqual([
      ["arxiv", "arxiv:2205.14135"],
      ["doi", "doi:10.1145/3600006.3613165"],
      ["url", "https://transformer-circuits.pub/2021/framework/index.html"],
    ]);

    expect(classifyReadingInput("2205.14135").kind).toBe("arxiv");
    expect(classifyReadingInput("10.1145/3600006.3613165").kind).toBe("doi");
    expect(classifyReadingInput("https://transformer-circuits.pub/").kind).toBe("url");
    expect(classifyReadingInput("My lecture notes\nline 2").kind).toBe("pasted_text");
  });

  it("decodes HTML entities, strips scripts/tags cleanly, and chunks long text", () => {
    expect(decodeHtmlEntities("&alpha; &le; &#946; &amp; &#x2248;")).toBe("α ≤ β & ≈");
    const clean = stripHtmlToCleanText(
      "<html><body><script>alert(1)</script><h1>Title</h1><p>Body &amp; math.</p></body></html>",
    );
    expect(clean).toBe("Title\n\nBody & math.");
    expect(clean).not.toContain("script");
    expect(clean).not.toContain("alert");

    const longText = `${"Sentence one about residual streams. ".repeat(20)}\n\n${"Paragraph two. ".repeat(20)}`;
    const chunks = chunkTextIntoPassages(longText, 260);
    expect(chunks.length).toBeGreaterThan(2);
    for (const ch of chunks) {
      expect(ch.charLength).toBeLessThanOrEqual(260);
    }
  });
});

describe("Browser-safe IDs, canonical contracts, and helpers", () => {
  it("generates valid sortable prefixed ULIDs for all 13 prefixes including chk", () => {
    expect(ID_PREFIXES).toContain("chk");
    for (const prefix of ID_PREFIXES) {
      const id1 = createId(prefix, 1_700_000_000_000);
      const id2 = createId(prefix, 1_700_000_001_000);
      expect(isValidPrefixedId(id1, prefix)).toBe(true);
      expect(isValidPrefixedId(id2, prefix)).toBe(true);
      expect(id1 < id2).toBe(true);
    }
    expect(slugify("Mechanistic Interpretability: QK/OV!")).toBe(
      "mechanistic-interpretability-qk-ov",
    );
  });

  it("enforces canonical RoleRouteConfig { provider, model } and rejects unsupported vendors", () => {
    expect(
      RoleRouteConfigSchema.parse({ provider: "anthropic", model: "claude-sonnet-5-5" }),
    ).toEqual({ provider: "anthropic", model: "claude-sonnet-5-5" });
    expect(ByokVendorSchema.safeParse("openai").success).toBe(false);
    expect(
      RoleRouteConfigSchema.safeParse({ vendor: "anthropic", model: "claude-sonnet-5-5" }).success,
    ).toBe(false);
    expect(defaultPracticeFormatForDomain("computational")).toBe("computational");
    expect(defaultPracticeFormatForDomain("mathematical")).toBe("problem_set");
    expect(defaultPracticeFormatForDomain("conceptual_humanities", "project")).toBe("case_study");
    expect(defaultPracticeFormatForDomain("applied_creative")).toBe("applied_creative");
    expect(tutorScopeKey({ kind: "overall" })).toBe("overall");
    expect(tutorScopeKey({ kind: "skill", skillId: "sk_1" })).toBe("skill:sk_1");
  });

  it("rejects empty/whitespace tutor messages while allowing null for opening turns", () => {
    expect(
      TutorTurnRequestSchema.safeParse({
        scope: { kind: "overall" },
        mode: "study",
        message: null,
      }).success,
    ).toBe(true);
    expect(
      TutorTurnRequestSchema.safeParse({
        scope: { kind: "overall" },
        mode: "study",
        message: "Explain residual streams",
      }).success,
    ).toBe(true);
    expect(
      TutorTurnRequestSchema.safeParse({
        scope: { kind: "overall" },
        mode: "study",
        message: "",
      }).success,
    ).toBe(false);
    expect(
      TutorTurnRequestSchema.safeParse({
        scope: { kind: "overall" },
        mode: "study",
        message: "   \t\n  ",
      }).success,
    ).toBe(false);
  });

  it("accepts bare arXiv IDs, DOIs, and full URLs in PlanCurriculumRequestSchema.sourceUrl", () => {
    for (const sourceUrl of [
      "2205.14135",
      "arXiv:2205.14135v2",
      "10.1145/3600006.3613165",
      "https://transformer-circuits.pub/2021/framework/index.html",
    ]) {
      const parsed = PlanCurriculumRequestSchema.safeParse({
        goalPrompt: "Learn FlashAttention",
        sourceUrl,
      });
      expect(parsed.success, `sourceUrl=${sourceUrl}`).toBe(true);
    }
    expect(
      PlanCurriculumRequestSchema.safeParse({
        goalPrompt: "Learn FlashAttention",
        sourceUrl: "   ",
      }).success,
    ).toBe(false);
  });
});
