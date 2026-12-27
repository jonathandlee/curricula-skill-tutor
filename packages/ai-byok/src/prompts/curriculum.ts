import {
  assertNever,
  type ByokVendor,
  type DomainKind,
  DomainKindSchema,
  type DraftCurriculumPlan,
  DraftCurriculumPlanSchema,
  DraftEdgeSpecSchema,
  DraftSkillSpecSchema,
  detectCycles,
  slugify,
  type TargetDepth,
  TargetDepthSchema,
  validateDraftCurriculumDag,
} from "@curricula/core";
import { z } from "zod";
import type { AiRouter } from "../router.js";

export interface PlanCurriculumInput {
  goalPrompt: string;
  sourceText?: string | undefined;
  sourceTitle?: string | undefined;
  background?: string[] | undefined;
  targetDepth?: TargetDepth | undefined;
  signal?: AbortSignal | undefined;
}
export interface PlanCurriculumResult {
  plan: DraftCurriculumPlan;
  readingSummaryMd: string | null;
  provider: ByokVendor;
  model: string;
  costUsd: number;
}

const RawCurriculumPlanSchema = z.object({
  title: z.string().trim().min(1).max(160),
  slug: z.string().trim().min(1).max(80).optional(),
  domainKind: DomainKindSchema,
  targetDepth: TargetDepthSchema.optional(),
  assumedBackground: z.array(z.string().trim().min(1).max(200)).max(15).default([]),
  skills: z.array(DraftSkillSpecSchema).min(2).max(12),
  edges: z.array(DraftEdgeSpecSchema).max(60).default([]),
  readingSummaryMd: z.string().max(10_000).nullable().default(null),
});

function domainGuide(d: DomainKind): string {
  switch (d) {
    case "computational":
      return "computational (CS/ML/systems)";
    case "mathematical":
      return "mathematical (math/probability/physics)";
    case "conceptual_humanities":
      return "conceptual_humanities (law/history/philosophy/econ)";
    case "applied_creative":
      return "applied_creative (jazz/music/writing/design)";
    default:
      return assertNever(d);
  }
}

/** Plans a domain-agnostic prerequisite curriculum DAG (5-9 skills) from any learning goal + optional source text. */
export async function planCurriculum(
  router: AiRouter,
  input: PlanCurriculumInput,
): Promise<PlanCurriculumResult> {
  const excerpt = input.sourceText?.trim().slice(0, 18_000);
  const system = [
    "Domain-agnostic curriculum architect. Design a cycle-free prerequisite DAG of 5-9 skills progressing toward the learner's goal.",
    `Classify domainKind: ${domainGuide("computational")}; ${domainGuide("mathematical")}; ${domainGuide("conceptual_humanities")}; ${domainGuide("applied_creative")}.`,
    "Never force coding onto non-computational domains. Each skill needs kebab-case slug, title, summary, 2-4 masteryCriteria, 3-7 keyTerms; edges (`fromSlug`->`toSlug`) use 'hard'|'soft'.",
    excerpt
      ? "Ground skills in the source and provide concise readingSummaryMd."
      : "Set readingSummaryMd=null.",
  ].join("\n");

  const src = excerpt
    ? `\n\n=== SOURCE${input.sourceTitle ? ` (${input.sourceTitle})` : ""} ===\n${excerpt}`
    : "";
  const res = await router.generateStructured({
    role: "generator",
    schema: RawCurriculumPlanSchema,
    schemaName: "curriculum_plan",
    system,
    messages: [
      {
        role: "user",
        content: `Goal: ${input.goalPrompt.trim()}\nTarget Depth: ${input.targetDepth ?? "practical_mastery"}\nBackground: ${input.background?.join(", ") || "Infer baseline"}${src}`,
      },
    ],
    temperature: 0.3,
    maxTokens: 4096,
    signal: input.signal,
    label: "plan_curriculum",
  });

  const slugMap = new Map<string, string>();
  const used = new Set<string>();
  const skills = res.data.skills.map((s, idx) => {
    const base = slugify(s.slug || s.title, 64) || `skill-${idx + 1}`;
    let unique = base;
    for (let n = 2; used.has(unique); n++) unique = `${base.slice(0, 58)}-${n}`;
    used.add(unique);
    slugMap.set(s.slug, unique);
    return {
      slug: unique,
      title: s.title.trim(),
      summary: s.summary.trim(),
      masteryCriteria: s.masteryCriteria.map((c) => c.trim()).filter(Boolean),
      keyTerms: [...new Set(s.keyTerms.map((t) => t.trim()).filter(Boolean))],
    };
  });

  const order = new Map(skills.map((s, i) => [s.slug, i]));
  let edges = res.data.edges
    .map((e) => ({
      fromSlug: slugMap.get(e.fromSlug) ?? slugify(e.fromSlug, 64),
      toSlug: slugMap.get(e.toSlug) ?? slugify(e.toSlug, 64),
      strength: e.strength,
    }))
    .filter((e) => used.has(e.fromSlug) && used.has(e.toSlug) && e.fromSlug !== e.toSlug);

  if (
    detectCycles(
      skills.map((s) => s.slug),
      edges.map((e) => ({ fromSkillId: e.fromSlug, toSkillId: e.toSlug, strength: e.strength })),
      { includeSoft: true },
    ).hasCycles
  ) {
    edges = edges.filter((e) => (order.get(e.fromSlug) ?? 0) < (order.get(e.toSlug) ?? 0));
  }

  const draft = DraftCurriculumPlanSchema.parse({
    title: res.data.title.trim(),
    slug: slugify(res.data.slug || res.data.title, 64) || "curriculum",
    goalPrompt: input.goalPrompt.trim(),
    domainKind: res.data.domainKind,
    targetDepth: input.targetDepth ?? res.data.targetDepth ?? "practical_mastery",
    assumedBackground: input.background?.length ? input.background : res.data.assumedBackground,
    skills,
    edges,
  });
  const validated = validateDraftCurriculumDag(draft);

  return {
    plan: {
      ...draft,
      edges: validated.reducedEdges.map((e) => ({
        fromSlug: e.fromSkillId,
        toSlug: e.toSkillId,
        strength: e.strength,
      })),
    },
    readingSummaryMd: excerpt ? res.data.readingSummaryMd?.trim() || null : null,
    provider: res.provider,
    model: res.model,
    costUsd: res.costUsd,
  };
}
