import { validateAndLayoutDag } from "./dag.js";
import { createNewFsrsCardFields } from "./fsrs.js";
import { createId, type IdPrefix } from "./ids.js";
import type { Flashcard, PracticeItem, ReadingRecord, SkillEdge, SkillNode } from "./types.js";

export interface StarterCurriculumSeed {
  curriculum: {
    id: string;
    slug: string;
    title: string;
    goalPrompt: string;
    domainKind: "computational";
    targetDepth: "practical_mastery";
    assumedBackground: string[];
    createdAt: string;
    updatedAt: string;
  };
  skills: SkillNode[];
  edges: SkillEdge[];
  flashcards: Flashcard[];
  reading: ReadingRecord;
  practiceItem: PracticeItem;
}

export interface BuildStarterOptions {
  nowIso?: string | undefined;
  idFactory?: ((prefix: IdPrefix) => string) | undefined;
}

const STARTER_GOAL =
  "Understand how transformer language models implement internal algorithms — from residual stream geometry and linear superposition through logit attribution, QK/OV attention circuits, induction heads, causal activation patching, and sparse autoencoders — and apply causal interventions to verify mechanisms.";

const STARTER_READING_MD = `# Transformer Circuits: Residual Stream, QK/OV Factorization, and Induction Heads

## 1. The Residual Stream as a Shared Communication Bus
Each token position maintains a residual stream vector $x_i \\in \\mathbb{R}^{d_{\\text{model}}}$. Embeddings write the initial state, and every attention head and MLP reads via linear projections and adds its output back into the same vector space:
$$x^{(l+1)} = x^{(l)} + \\sum_{h} \\text{Attn}_h^{(l)}(x^{(l)}) + \\text{MLP}^{(l)}(x^{(l)})$$
Downstream layers can directly read outputs written by any earlier layer unless an intermediate component overwrites that subspace.

## 2. Direct Logit Attribution and the Logit Lens
The unembedding matrix $W_U \\in \\mathbb{R}^{d_{\\text{model}} \\times |V|}$ maps final residual vectors to logits. Because the residual stream is additive, each component's direct logit attribution onto $\\Delta \\ell = (W_U[:, t_+] - W_U[:, t_-])^T h_k$ can be computed independently. Applying $W_U$ to intermediate states yields the logit lens.

## 3. QK/OV Factorization & Induction Heads
Each head splits into $W_{QK} = W_Q^T W_K$ (*where* to attend) and $W_{OV} = W_O W_V$ (*what* to move). An **induction head** completes repeated patterns $[A][B]\\dots[A] \\to [B]$ via two-layer K-composition: an early **previous-token head** writes $[A]$ into position $[B]$, so the later induction head's keys match $[B]$ when $[A]$ recurs and its OV circuit boosts $[B]$.`;

const STARTER_CODE = `import numpy as np

def direct_logit_attribution(component_outputs: np.ndarray, logit_dir: np.ndarray) -> np.ndarray:
    """Project (num_components, d_model) outputs onto target-vs-foil logit_dir (d_model,)."""
    raise NotImplementedError("Implement direct_logit_attribution")

def induction_prefix_score(attn_pattern: np.ndarray, seq_len: int) -> float:
    """Mean attention weight on (q, q - seq_len + 1) across the second block of [BOS, t_1..t_L, t_1..t_L]."""
    raise NotImplementedError("Implement induction_prefix_score")
`;

const STARTER_SELF_CHECK = `rng = np.random.default_rng(42)
comps, direction = rng.normal(size=(4, 16)), rng.normal(size=(16,))
dla = direct_logit_attribution(comps, direction)
assert dla.shape == (4,) and np.isclose(dla.sum(), comps.sum(axis=0) @ direction)
L, T = 6, 13
ideal = np.zeros((T, T))
for q in range(1 + L, T - 1):
    ideal[q, q - L + 1] = 1.0
assert np.isclose(induction_prefix_score(ideal, L), 1.0)
print("Self-check passed!")
`;

type SkillSeedTuple = readonly [string, string, string, string, string];
const SKILL_SEEDS: readonly SkillSeedTuple[] = [
  [
    "residual-stream",
    "Residual Stream as a Communication Channel",
    "Model the transformer residual stream as a shared linear space where attention heads and MLPs read and write additively.",
    "Explain why late layers can read early-layer outputs directly.|Decompose the final residual state into additive component outputs.|Contrast linear subspace communication with bottlenecked state replacement.",
    "residual stream|additive composition|virtual weights|d_model",
  ],
  [
    "linear-representations",
    "Linear Representations & Superposition",
    "Understand the linear representation hypothesis, polysemantic neurons, and how sparsity enables storing more features than dimensions.",
    "Explain why feature directions matter more than single basis neurons.|Explain how feature sparsity enables superposition in low dimensions.|Analyze interference trade-offs between feature count and sparsity.",
    "linear representation hypothesis|superposition|polysemanticity|interference",
  ],
  [
    "logit-attribution",
    "Direct Logit Attribution & Logit Lens",
    "Project component outputs and intermediate residual states through W_U to measure direct contributions to target logit differences.",
    "Compute direct logit attribution onto a target-vs-foil unembedding direction.|Interpret logit lens trajectories and LayerNorm caveats.|Distinguish direct logit effects from indirect mediated effects.",
    "direct logit attribution|logit lens|W_U|logit difference",
  ],
  [
    "qk-ov-circuits",
    "QK & OV Attention Head Circuits",
    "Factorize attention heads into independent QK (routing) and OV (value-copying) bilinear circuits and trace Q-, K-, and V-composition.",
    "Write W_QK = W_Q^T W_K and W_OV = W_O W_V and explain each role.|Predict how an OV circuit transforms source embeddings into logits.|Distinguish Q-, K-, and V-composition across attention layers.",
    "QK circuit|OV circuit|K-composition|Q-composition|V-composition",
  ],
  [
    "induction-heads",
    "Induction Heads & In-Context Copying",
    "Trace how a previous-token head and an induction head compose via K-composition to perform [A][B]...[A] -> [B] copying.",
    "Explain the two-layer previous-token + induction head mechanism.|Compute the prefix-matching score on repeated random sequences.|Explain why induction heads require at least two attention layers.",
    "induction head|previous-token head|prefix-matching score|in-context copying",
  ],
  [
    "activation-patching",
    "Activation Patching & Path Patching",
    "Run causal interventions swapping clean and corrupted activations (denoising and noising) to localize necessary and sufficient circuit paths.",
    "Design clean/corrupted prompt pairs isolating a behavioral contrast.|Distinguish denoising (sufficiency) from noising (necessity) patches.|Explain how path patching isolates a specific edge between components.",
    "activation patching|path patching|denoising|noising|causal mediation",
  ],
  [
    "sparse-autoencoders",
    "Sparse Autoencoders & Feature Decomposition",
    "Train overcomplete sparse autoencoders to recover monosemantic dictionary features and validate latents causally.",
    "Formulate the SAE reconstruction + sparsity objective.|Interpret the L0 vs cross-entropy loss recovered frontier.|Validate discovered latents with causal steering or ablation.",
    "sparse autoencoder|dictionary learning|monosemantic feature|L0 sparsity",
  ],
];

const EDGE_SEEDS: readonly (readonly [string, string, "hard" | "soft"])[] = [
  ["residual-stream", "logit-attribution", "hard"],
  ["residual-stream", "qk-ov-circuits", "hard"],
  ["qk-ov-circuits", "induction-heads", "hard"],
  ["logit-attribution", "induction-heads", "soft"],
  ["residual-stream", "activation-patching", "hard"],
  ["logit-attribution", "activation-patching", "hard"],
  ["linear-representations", "sparse-autoencoders", "hard"],
  ["activation-patching", "sparse-autoencoders", "hard"],
];

type CardSeedTuple = readonly [string, "basic" | "cloze", string, string, string, number | null];
const CARD_SEEDS: readonly CardSeedTuple[] = [
  [
    "residual-stream",
    "basic",
    "Why is the transformer residual stream described as a shared communication bus?",
    "Every head and MLP reads from and writes **additively** into $\\mathbb{R}^{d_{\\text{model}}}$, letting early layers communicate directly with late layers via linear subspaces.",
    "Additive updates let downstream layers access a linear sum of all prior component outputs.",
    null,
  ],
  [
    "qk-ov-circuits",
    "basic",
    "What distinct questions do the $W_{QK}$ and $W_{OV}$ attention circuits answer?",
    "$W_{QK} = W_Q^T W_K$ determines **where** a query attends; $W_{OV} = W_O W_V$ determines **what** information moves from source to destination.",
    "QK/OV factorization separates routing patterns from value-copying transformations.",
    null,
  ],
  [
    "activation-patching",
    "basic",
    "What is the difference between **denoising** and **noising** activation patching?",
    "**Denoising** patches clean activations into a corrupted run (testing sufficiency); **noising** patches corrupted activations into a clean run (testing necessity).",
    "AND-gates surface under noising while OR-gates surface under denoising.",
    null,
  ],
  [
    "linear-representations",
    "cloze",
    "Models pack more features than dimensions via {{c1::superposition::packing mechanism}} when features activate {{c2::sparsely}}.",
    "superposition",
    "Sparse features rarely co-occur, keeping interference low across nearly orthogonal directions.",
    1,
  ],
  [
    "logit-attribution",
    "cloze",
    "Direct logit attribution projects component outputs onto a target-vs-foil direction in the {{c1::unembedding matrix $W_U$}}.",
    "unembedding matrix $W_U$",
    "Component dot products with $W_U[:, t_+] - W_U[:, t_-]$ sum to the total logit difference.",
    1,
  ],
  [
    "induction-heads",
    "cloze",
    "A two-layer induction circuit pairs an early {{c1::previous-token head}} with a later induction head via {{c2::K-composition}}.",
    "previous-token head",
    "The previous-token head writes $[A]$ into position $[B]$, letting the induction head match $[B]$ when $[A]$ recurs.",
    1,
  ],
];

/** Builds the authentic 7-skill, 4-tier Mechanistic Interpretability starter curriculum. */
export function buildMechInterpStarter(options: BuildStarterOptions = {}): StarterCurriculumSeed {
  const nowIso = options.nowIso ?? new Date().toISOString();
  const nextId = options.idFactory ?? ((prefix: IdPrefix) => createId(prefix));
  const curriculumId = nextId("cur");
  const idBySlug = new Map<string, string>(SKILL_SEEDS.map(([slug]) => [slug, nextId("sk")]));
  const sk = (slug: string): string => {
    const id = idBySlug.get(slug);
    if (!id) throw new Error(`Unknown starter skill slug: ${slug}`);
    return id;
  };

  const validated = validateAndLayoutDag(
    SKILL_SEEDS.map(([slug]) => ({ id: sk(slug) })),
    EDGE_SEEDS.map(([from, to, strength]) => ({
      fromSkillId: sk(from),
      toSkillId: sk(to),
      strength,
    })),
  );

  const skills: SkillNode[] = SKILL_SEEDS.map(([slug, title, summary, criteria, terms]) => {
    const id = sk(slug);
    return {
      id,
      curriculumId,
      slug,
      title,
      summary,
      tier: validated.tiersById[id] ?? 0,
      masteryCriteria: criteria.split("|"),
      keyTerms: terms.split("|"),
      introducedConcepts: [],
      claimedKnown: false,
      status: "unassessed",
      expertiseBand: "novice",
      conceptualScore: null,
      appliedScore: null,
      recallScore: null,
      confidence: 0,
      evidenceCount: 0,
      lastPracticedAt: null,
    };
  });

  const newFsrs = createNewFsrsCardFields(nowIso);
  const flashcards: Flashcard[] = CARD_SEEDS.map(
    ([slug, cardType, frontMd, backMd, explanationMd, clozeIndex]) => ({
      id: nextId("crd"),
      curriculumId,
      skillId: sk(slug),
      noteGroupId: nextId("not"),
      cardType,
      status: "active",
      source: "starter",
      proposalReason: null,
      misconceptionId: null,
      frontMd,
      backMd,
      explanationMd,
      clozeIndex,
      ...newFsrs,
      buriedUntil: null,
      createdAt: nowIso,
    }),
  );

  const reading: ReadingRecord = {
    id: nextId("rdg"),
    curriculumId,
    sourceKind: "pasted_text",
    title: "Transformer Circuits: Residual Stream, QK/OV Factorization, and Induction Heads",
    authors: ["Elhage et al. (Transformer Circuits Study Summary)"],
    sourceUrl: "https://transformer-circuits.pub/2021/framework/index.html",
    canonicalRef: null,
    skillIds: ["residual-stream", "logit-attribution", "qk-ov-circuits", "induction-heads"].map(sk),
    summaryMd:
      "Core mathematical framework for interpreting transformers via additive residual streams, direct logit attribution, QK/OV factorization, and induction heads.",
    contentMd: STARTER_READING_MD,
    createdAt: nowIso,
  };

  const practiceItem: PracticeItem = {
    id: nextId("prc"),
    curriculumId,
    itemKind: "exercise",
    format: "computational",
    title: "Direct Logit Attribution & Induction Prefix Score",
    promptMd:
      "Implement `direct_logit_attribution` (projecting component outputs onto a target-vs-foil unembedding direction) and `induction_prefix_score` (mean attention on the induction diagonal for `[BOS, t_1..t_L, t_1..t_L]`).",
    skillIds: [sk("logit-attribution"), sk("induction-heads")],
    rubric: [
      {
        id: "crit_dla",
        title: "Additive Logit Attribution",
        description:
          "Projects each component onto logit_dir so contributions sum to total logit diff.",
        weight: 0.35,
      },
      {
        id: "crit_prefix",
        title: "Induction Diagonal Indexing",
        description: "Extracts mean attention at (q, q - seq_len + 1) across the second block.",
        weight: 0.35,
      },
      {
        id: "crit_bounds",
        title: "Bounds & Shape Safety",
        description: "Handles BOS offset cleanly and returns a float in [0, 1].",
        weight: 0.15,
      },
      {
        id: "crit_mech",
        title: "Mechanistic Interpretation",
        description: "Explains why direct logit attribution misses indirect mediated paths.",
        weight: 0.15,
      },
    ],
    starterCode: STARTER_CODE,
    colabCells: [
      {
        id: "intro",
        cellType: "markdown",
        source:
          "# Direct Logit Attribution & Induction Prefix Score\n\nImplement both diagnostics below and run the transparent self-check cell.",
      },
      { id: "implementation", cellType: "code", source: STARTER_CODE },
      { id: "self-check", cellType: "code", source: STARTER_SELF_CHECK },
    ],
    estimatedMinutes: 25,
    createdAt: nowIso,
  };

  return {
    curriculum: {
      id: curriculumId,
      slug: "mechanistic-interpretability",
      title: "Mechanistic Interpretability",
      goalPrompt: STARTER_GOAL,
      domainKind: "computational",
      targetDepth: "practical_mastery",
      assumedBackground: [
        "Linear algebra (matrix multiplication, projections, dot products)",
        "Python & NumPy / PyTorch tensor indexing",
        "High-level transformer forward pass",
      ],
      createdAt: nowIso,
      updatedAt: nowIso,
    },
    skills,
    edges: validated.reducedEdges,
    flashcards,
    reading,
    practiceItem,
  };
}
