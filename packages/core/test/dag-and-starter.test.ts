import { describe, expect, it } from "vitest";
import {
  buildColabNotebook,
  buildMechInterpStarter,
  computeLayeredLayout,
  DagCycleError,
  DagValidationError,
  detectCycles,
  getDownstreamSkillIds,
  getPrerequisiteSkillIds,
  selectNextRecommendedSkillId,
  transitiveReduction,
  validateAndLayoutDag,
  validateClozeSyntax,
  validateKatexSyntax,
} from "../src/index.js";

describe("DAG cycle detection, transitive reduction, tiers, and layout", () => {
  it("rejects cycles (2-node, 3-node, self-loop, soft-edge cycle) via Tarjan SCC", () => {
    const cycleRes = detectCycles(
      ["a", "b", "c"],
      [
        { fromSkillId: "a", toSkillId: "b", strength: "hard" },
        { fromSkillId: "b", toSkillId: "c", strength: "hard" },
        { fromSkillId: "c", toSkillId: "a", strength: "hard" },
      ],
    );
    expect(cycleRes.hasCycles).toBe(true);
    expect(cycleRes.sccs).toEqual([["a", "b", "c"]]);

    expect(() =>
      validateAndLayoutDag(
        [{ id: "a" }, { id: "b" }],
        [
          { fromSkillId: "a", toSkillId: "b", strength: "hard" },
          { fromSkillId: "b", toSkillId: "a", strength: "soft" },
        ],
      ),
    ).toThrow(DagCycleError);

    expect(() =>
      validateAndLayoutDag([{ id: "a" }], [{ fromSkillId: "a", toSkillId: "a", strength: "hard" }]),
    ).toThrow(DagCycleError);

    expect(() =>
      validateAndLayoutDag(
        [{ id: "a" }],
        [{ fromSkillId: "a", toSkillId: "missing", strength: "hard" }],
      ),
    ).toThrow(DagValidationError);
  });

  it("applies transitive reduction on hard edges while preserving soft edges", () => {
    const result = transitiveReduction(
      ["a", "b", "c"],
      [
        { fromSkillId: "a", toSkillId: "b", strength: "hard" },
        { fromSkillId: "b", toSkillId: "c", strength: "hard" },
        { fromSkillId: "a", toSkillId: "c", strength: "hard" }, // redundant shortcut
        { fromSkillId: "a", toSkillId: "c", strength: "soft" }, // deduped with hard -> removed with hard
      ],
    );
    expect(result.removedEdges).toEqual([{ fromSkillId: "a", toSkillId: "c", strength: "hard" }]);
    expect(result.reducedEdges).toEqual([
      { fromSkillId: "a", toSkillId: "b", strength: "hard" },
      { fromSkillId: "b", toSkillId: "c", strength: "hard" },
    ]);

    // Soft shortcut without hard duplicate is preserved
    const withSoft = transitiveReduction(
      ["a", "b", "c", "d"],
      [
        { fromSkillId: "a", toSkillId: "b", strength: "hard" },
        { fromSkillId: "b", toSkillId: "c", strength: "hard" },
        { fromSkillId: "a", toSkillId: "d", strength: "soft" },
      ],
    );
    expect(withSoft.reducedEdges).toContainEqual({
      fromSkillId: "a",
      toSkillId: "d",
      strength: "soft",
    });
  });

  it("computes deterministic topological tiers, layered coordinates, and upstream/downstream traversal", () => {
    const validated = validateAndLayoutDag(
      [{ id: "s0" }, { id: "s1" }, { id: "s2" }, { id: "s3" }],
      [
        { fromSkillId: "s0", toSkillId: "s1", strength: "hard" },
        { fromSkillId: "s0", toSkillId: "s2", strength: "hard" },
        { fromSkillId: "s1", toSkillId: "s3", strength: "hard" },
        { fromSkillId: "s2", toSkillId: "s3", strength: "soft" },
      ],
    );
    expect(validated.tiersById).toEqual({ s0: 0, s1: 1, s2: 1, s3: 2 });
    expect(validated.maxTier).toBe(2);
    expect(validated.layout.tiers).toHaveLength(3);
    expect(validated.layout.nodes).toHaveLength(4);
    expect(validated.layout.edges).toHaveLength(4);

    // Layout is 100% deterministic
    const layoutAgain = computeLayeredLayout(
      [
        { id: "s3", tier: 2 },
        { id: "s2", tier: 1 },
        { id: "s1", tier: 1 },
        { id: "s0", tier: 0 },
      ],
      validated.reducedEdges,
    );
    expect(layoutAgain).toEqual(validated.layout);

    expect(getPrerequisiteSkillIds("s3", validated.reducedEdges)).toEqual(["s0", "s1", "s2"]);
    expect(getDownstreamSkillIds("s0", validated.reducedEdges)).toEqual(["s1", "s2", "s3"]);

    const nextSkill = selectNextRecommendedSkillId(
      [
        { id: "s0", slug: "s0", tier: 0, status: "mastered" },
        { id: "s1", slug: "s1", tier: 1, status: "unassessed" },
        { id: "s2", slug: "s2", tier: 1, status: "unassessed" },
        { id: "s3", slug: "s3", tier: 2, status: "unassessed" },
      ],
      validated.reducedEdges,
    );
    expect(nextSkill).toBe("s1");
  });
});

describe("Mechanistic Interpretability starter curriculum validity", () => {
  it("builds a valid 7-skill, 4-tier curriculum with 6 New flashcards, 1 reading, and 1 Colab-ready exercise", () => {
    const starter = buildMechInterpStarter({ nowIso: "2026-12-14T00:00:00.000Z" });
    expect(starter.curriculum.title).toBe("Mechanistic Interpretability");
    expect(starter.curriculum.domainKind).toBe("computational");
    expect(starter.skills).toHaveLength(7);

    // 4 tiers (0..3) and acyclic validated DAG
    const tiers = new Set(starter.skills.map((s) => s.tier));
    expect([...tiers].sort()).toEqual([0, 1, 2, 3]);
    expect(() => validateAndLayoutDag(starter.skills, starter.edges)).not.toThrow();

    // All skills start honestly unassessed
    for (const skill of starter.skills) {
      expect(skill.status).toBe("unassessed");
      expect(skill.conceptualScore).toBeNull();
      expect(skill.appliedScore).toBeNull();
      expect(skill.recallScore).toBeNull();
    }

    // 6 starter flashcards: 3 basic + 3 cloze, all New, all passing KaTeX + cloze validators
    expect(starter.flashcards).toHaveLength(6);
    expect(starter.flashcards.filter((c) => c.cardType === "basic")).toHaveLength(3);
    expect(starter.flashcards.filter((c) => c.cardType === "cloze")).toHaveLength(3);
    for (const card of starter.flashcards) {
      expect(card.fsrsState).toBe("New");
      expect(card.status).toBe("active");
      expect(validateKatexSyntax(card.frontMd)).toEqual([]);
      expect(validateKatexSyntax(card.backMd)).toEqual([]);
      if (card.cardType === "cloze") {
        expect(validateClozeSyntax(card.frontMd)).toEqual([]);
      }
    }

    // Starter reading & computational practice item
    expect(starter.reading.title).toContain("Transformer Circuits");
    expect(validateKatexSyntax(starter.reading.contentMd)).toEqual([]);
    expect(starter.practiceItem.format).toBe("computational");
    const nb = buildColabNotebook(starter.practiceItem, {
      curriculumTitle: starter.curriculum.title,
    });
    expect(nb.nbformat).toBe(4);
    expect(nb.nbformat_minor).toBe(5);
    expect(nb.cells.length).toBeGreaterThanOrEqual(3);
  });
});
