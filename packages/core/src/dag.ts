import type { DraftCurriculumPlan, EdgeStrength, SkillEdge, SkillNode } from "./types.js";

export class DagCycleError extends Error {
  public readonly cycles: string[][];
  constructor(cycles: string[][], message?: string) {
    super(
      message ??
        `Prerequisite graph contains ${cycles.length} cycle(s): ${cycles.map((c) => c.join(" -> ")).join("; ")}`,
    );
    this.name = "DagCycleError";
    this.cycles = cycles;
  }
}

export class DagValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DagValidationError";
  }
}

export interface CycleDetectionResult {
  hasCycles: boolean;
  cycles: string[][];
  sccs: string[][];
}
export interface TransitiveReductionResult {
  reducedEdges: SkillEdge[];
  removedEdges: SkillEdge[];
}
export interface TopologicalTierResult {
  tiersById: Record<string, number>;
  topoOrder: string[];
  maxTier: number;
}
export interface LayeredLayoutOptions {
  columnWidth?: number | undefined;
  rowHeight?: number | undefined;
  nodeWidth?: number | undefined;
  nodeHeight?: number | undefined;
  paddingX?: number | undefined;
  paddingY?: number | undefined;
}
export interface PositionedDagNode {
  id: string;
  tier: number;
  rowIndex: number;
  x: number;
  y: number;
  width: number;
  height: number;
}
export interface PositionedDagEdge {
  fromSkillId: string;
  toSkillId: string;
  strength: EdgeStrength;
  fromX: number;
  fromY: number;
  toX: number;
  toY: number;
  controlOffsetX: number;
}
export interface LayeredGraphLayout {
  width: number;
  height: number;
  maxTier: number;
  tiers: Array<{ tier: number; nodeIds: string[] }>;
  nodes: PositionedDagNode[];
  edges: PositionedDagEdge[];
}
export interface ValidatedDagResult {
  reducedEdges: SkillEdge[];
  removedEdges: SkillEdge[];
  tiersById: Record<string, number>;
  topoOrder: string[];
  maxTier: number;
  layout: LayeredGraphLayout;
}

function dedupeEdges(edges: readonly SkillEdge[]): SkillEdge[] {
  const byPair = new Map<string, SkillEdge>();
  for (const e of edges) {
    const key = `${e.fromSkillId}\0${e.toSkillId}`;
    const prev = byPair.get(key);
    if (!prev || (prev.strength === "soft" && e.strength === "hard")) {
      byPair.set(key, { fromSkillId: e.fromSkillId, toSkillId: e.toSkillId, strength: e.strength });
    }
  }
  return [...byPair.values()].sort(
    (a, b) => a.fromSkillId.localeCompare(b.fromSkillId) || a.toSkillId.localeCompare(b.toSkillId),
  );
}

function buildAdj(
  ids: readonly string[],
  edges: readonly SkillEdge[],
  reverse = false,
): Map<string, string[]> {
  const adj = new Map<string, string[]>(ids.map((id) => [id, []]));
  for (const e of edges) {
    const [src, dst] = reverse ? [e.toSkillId, e.fromSkillId] : [e.fromSkillId, e.toSkillId];
    const list = adj.get(src);
    if (list && adj.has(dst) && !list.includes(dst)) list.push(dst);
  }
  for (const list of adj.values()) list.sort();
  return adj;
}

function bfsReachable(start: string, edges: readonly SkillEdge[], reverse: boolean): string[] {
  const nextMap = new Map<string, string[]>();
  for (const e of edges) {
    const [src, dst] = reverse ? [e.toSkillId, e.fromSkillId] : [e.fromSkillId, e.toSkillId];
    const list = nextMap.get(src) ?? [];
    list.push(dst);
    nextMap.set(src, list);
  }
  const seen = new Set<string>();
  const q = [...(nextMap.get(start) ?? [])];
  for (let i = 0; i < q.length; i++) {
    const curr = q[i];
    if (curr === undefined || seen.has(curr) || curr === start) continue;
    seen.add(curr);
    for (const n of nextMap.get(curr) ?? []) if (!seen.has(n)) q.push(n);
  }
  return [...seen].sort();
}

/** Deterministic Tarjan SCC cycle detection with elementary cycle path extraction. */
export function detectCycles(
  nodeIds: readonly string[],
  edges: readonly SkillEdge[],
  options: { includeSoft?: boolean | undefined } = {},
): CycleDetectionResult {
  const sortedIds = [...new Set(nodeIds)].sort();
  const adj = buildAdj(
    sortedIds,
    (options.includeSoft ?? true) ? edges : edges.filter((e) => e.strength === "hard"),
  );
  let counter = 0;
  const idx = new Map<string, number>();
  const low = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const sccs: string[][] = [];

  const strongConnect = (v: string): void => {
    idx.set(v, counter);
    low.set(v, counter++);
    stack.push(v);
    onStack.add(v);
    for (const w of adj.get(v) ?? []) {
      if (!idx.has(w)) {
        strongConnect(w);
        low.set(v, Math.min(low.get(v) ?? 0, low.get(w) ?? 0));
      } else if (onStack.has(w)) {
        low.set(v, Math.min(low.get(v) ?? 0, idx.get(w) ?? 0));
      }
    }
    if (low.get(v) === idx.get(v)) {
      const scc: string[] = [];
      for (let w = stack.pop(); w !== undefined; w = w === v ? undefined : stack.pop()) {
        onStack.delete(w);
        scc.push(w);
      }
      scc.sort();
      const first = scc[0];
      if (scc.length > 1 || (first !== undefined && (adj.get(first) ?? []).includes(first))) {
        sccs.push(scc);
      }
    }
  };
  for (const v of sortedIds) if (!idx.has(v)) strongConnect(v);

  const cycleMap = new Map<string, string[]>();
  for (const scc of sccs) {
    if (scc.length === 1 && scc[0] !== undefined) {
      cycleMap.set(`${scc[0]}->${scc[0]}`, [scc[0], scc[0]]);
      continue;
    }
    const sccSet = new Set(scc);
    const seen = new Set<string>();
    const path: string[] = [];
    const dfs = (start: string, curr: string): void => {
      if (cycleMap.size >= 32) return;
      seen.add(curr);
      path.push(curr);
      for (const next of adj.get(curr) ?? []) {
        if (!sccSet.has(next)) continue;
        if (next === start) cycleMap.set([...path, start].join("->"), [...path, start]);
        else if (!seen.has(next) && next > start) dfs(start, next);
      }
      path.pop();
      seen.delete(curr);
    };
    for (const start of scc) dfs(start, start);
  }
  const cycles = [...cycleMap.values()].sort((a, b) => a.join("->").localeCompare(b.join("->")));
  return { hasCycles: cycles.length > 0, cycles, sccs };
}

/** Transitive reduction over `hard` edges; preserves `soft` edges intact. */
export function transitiveReduction(
  nodeIds: readonly string[],
  edges: readonly SkillEdge[],
): TransitiveReductionResult {
  const deduped = dedupeEdges(edges);
  const check = detectCycles(nodeIds, deduped, { includeSoft: false });
  if (check.hasCycles) throw new DagCycleError(check.cycles);
  const idSet = new Set(nodeIds);
  const inGraph = deduped.filter((e) => idSet.has(e.fromSkillId) && idSet.has(e.toSkillId));
  const hard = inGraph.filter((e) => e.strength === "hard");
  const soft = inGraph.filter((e) => e.strength === "soft");
  const adj = buildAdj([...idSet], hard);

  const hasAltPath = (from: string, to: string): boolean => {
    const q = (adj.get(from) ?? []).filter((n) => n !== to);
    const seen = new Set(q);
    for (let i = 0; i < q.length; i++) {
      const curr = q[i];
      if (curr === to) return true;
      for (const next of (curr !== undefined ? adj.get(curr) : undefined) ?? []) {
        if (!seen.has(next)) {
          seen.add(next);
          q.push(next);
        }
      }
    }
    return false;
  };
  const kept: SkillEdge[] = [];
  const removedEdges: SkillEdge[] = [];
  for (const e of hard) (hasAltPath(e.fromSkillId, e.toSkillId) ? removedEdges : kept).push(e);
  return { reducedEdges: dedupeEdges([...kept, ...soft]), removedEdges };
}

/** Kahn longest-path topological tiers so every edge advances to a higher tier. */
export function computeTopologicalTiers(
  nodeIds: readonly string[],
  edges: readonly SkillEdge[],
): TopologicalTierResult {
  const ids = [...new Set(nodeIds)].sort();
  const idSet = new Set(ids);
  const deduped = dedupeEdges(edges).filter(
    (e) => idSet.has(e.fromSkillId) && idSet.has(e.toSkillId),
  );
  const adj = buildAdj(ids, deduped);
  const inDeg = new Map<string, number>(ids.map((id) => [id, 0]));
  const tiersById: Record<string, number> = Object.fromEntries(ids.map((id) => [id, 0]));
  for (const e of deduped) inDeg.set(e.toSkillId, (inDeg.get(e.toSkillId) ?? 0) + 1);

  const ready = ids.filter((id) => (inDeg.get(id) ?? 0) === 0);
  const topoOrder: string[] = [];
  while (ready.length > 0) {
    const curr = ready.shift();
    if (curr === undefined) break;
    topoOrder.push(curr);
    const nextTier = (tiersById[curr] ?? 0) + 1;
    for (const next of adj.get(curr) ?? []) {
      if (nextTier > (tiersById[next] ?? 0)) tiersById[next] = nextTier;
      const deg = (inDeg.get(next) ?? 0) - 1;
      inDeg.set(next, deg);
      if (deg === 0) {
        ready.push(next);
        ready.sort();
      }
    }
  }
  if (topoOrder.length !== ids.length) {
    throw new DagCycleError(detectCycles(ids, deduped, { includeSoft: true }).cycles);
  }
  return { tiersById, topoOrder, maxTier: Math.max(0, ...Object.values(tiersById)) };
}

/** Pure deterministic layered coordinates for `PrerequisiteMap.tsx` (zero ReactFlow). */
export function computeLayeredLayout(
  nodes: readonly { id: string; tier: number }[],
  edges: readonly SkillEdge[],
  options: LayeredLayoutOptions = {},
): LayeredGraphLayout {
  const colW = options.columnWidth ?? 276;
  const rowH = options.rowHeight ?? 116;
  const nodeW = options.nodeWidth ?? 220;
  const nodeH = options.nodeHeight ?? 84;
  const padX = options.paddingX ?? 24;
  const padY = options.paddingY ?? 24;

  const byTier = new Map<number, string[]>();
  for (const n of nodes) {
    const list = byTier.get(n.tier) ?? [];
    list.push(n.id);
    byTier.set(n.tier, list);
  }
  const parents = buildAdj(
    nodes.map((n) => n.id),
    edges,
    true,
  );
  const sortedTiers = [...byTier.keys()].sort((a, b) => a - b);
  const rowIdx = new Map<string, number>();
  const tiers = sortedTiers.map((tier) => {
    const bary = (id: string): number => {
      const ps = (parents.get(id) ?? [])
        .map((p) => rowIdx.get(p))
        .filter((v): v is number => v !== undefined);
      return ps.length > 0 ? ps.reduce((a, b) => a + b, 0) / ps.length : Number.MAX_SAFE_INTEGER;
    };
    const ids = [...(byTier.get(tier) ?? [])].sort(
      (a, b) => bary(a) - bary(b) || a.localeCompare(b),
    );
    ids.forEach((id, i) => {
      rowIdx.set(id, i);
    });
    return { tier, nodeIds: ids };
  });

  const maxRows = Math.max(1, ...tiers.map((t) => t.nodeIds.length));
  const contentH = Math.max(nodeH, (maxRows - 1) * rowH + nodeH);
  const positionedNodes: PositionedDagNode[] = [];
  const posById = new Map<string, PositionedDagNode>();

  tiers.forEach((g, col) => {
    const offsetY = padY + Math.round((contentH - ((g.nodeIds.length - 1) * rowH + nodeH)) / 2);
    g.nodeIds.forEach((id, rowIndex) => {
      const pos: PositionedDagNode = {
        id,
        tier: g.tier,
        rowIndex,
        x: padX + col * colW,
        y: offsetY + rowIndex * rowH,
        width: nodeW,
        height: nodeH,
      };
      positionedNodes.push(pos);
      posById.set(id, pos);
    });
  });

  const positionedEdges: PositionedDagEdge[] = [];
  for (const e of dedupeEdges(edges)) {
    const src = posById.get(e.fromSkillId);
    const dst = posById.get(e.toSkillId);
    if (!src || !dst) continue;
    const fromX = src.x + src.width;
    positionedEdges.push({
      fromSkillId: e.fromSkillId,
      toSkillId: e.toSkillId,
      strength: e.strength,
      fromX,
      fromY: src.y + Math.round(src.height / 2),
      toX: dst.x,
      toY: dst.y + Math.round(dst.height / 2),
      controlOffsetX: Math.max(36, Math.round(Math.abs(dst.x - fromX) * 0.45)),
    });
  }

  return {
    width: padX * 2 + Math.max(0, tiers.length - 1) * colW + nodeW,
    height: contentH + padY * 2,
    maxTier: sortedTiers[sortedTiers.length - 1] ?? 0,
    tiers,
    nodes: positionedNodes,
    edges: positionedEdges,
  };
}

/** Validates endpoints & acyclicity, applies hard transitive reduction, and computes tiers & layout. */
export function validateAndLayoutDag(
  nodes: readonly { id: string }[],
  edges: readonly SkillEdge[],
  options: LayeredLayoutOptions = {},
): ValidatedDagResult {
  if (nodes.length === 0) throw new DagValidationError("Graph must contain at least one skill.");
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const n of nodes) {
    if (!n.id.trim()) throw new DagValidationError("Skill node ID cannot be empty.");
    if (seen.has(n.id)) throw new DagValidationError(`Duplicate skill node ID: "${n.id}".`);
    seen.add(n.id);
    ids.push(n.id);
  }
  for (const e of edges) {
    if (!seen.has(e.fromSkillId))
      throw new DagValidationError(`Unknown source skill "${e.fromSkillId}".`);
    if (!seen.has(e.toSkillId))
      throw new DagValidationError(`Unknown target skill "${e.toSkillId}".`);
    if (e.fromSkillId === e.toSkillId) throw new DagCycleError([[e.fromSkillId, e.fromSkillId]]);
  }
  const allCycles = detectCycles(ids, edges, { includeSoft: true });
  if (allCycles.hasCycles) throw new DagCycleError(allCycles.cycles);

  const { reducedEdges, removedEdges } = transitiveReduction(ids, edges);
  const { tiersById, topoOrder, maxTier } = computeTopologicalTiers(ids, reducedEdges);
  const layout = computeLayeredLayout(
    ids.map((id) => ({ id, tier: tiersById[id] ?? 0 })),
    reducedEdges,
    options,
  );
  return { reducedEdges, removedEdges, tiersById, topoOrder, maxTier, layout };
}

export function validateDraftCurriculumDag(plan: DraftCurriculumPlan): ValidatedDagResult {
  return validateAndLayoutDag(
    plan.skills.map((s) => ({ id: s.slug })),
    plan.edges.map((e) => ({ fromSkillId: e.fromSlug, toSkillId: e.toSlug, strength: e.strength })),
  );
}

export function getPrerequisiteSkillIds(skillId: string, edges: readonly SkillEdge[]): string[] {
  return bfsReachable(skillId, edges, true);
}

export function getDownstreamSkillIds(skillId: string, edges: readonly SkillEdge[]): string[] {
  return bfsReachable(skillId, edges, false);
}

export function selectNextRecommendedSkillId(
  skills: readonly Pick<SkillNode, "id" | "slug" | "tier" | "status">[],
  edges: readonly SkillEdge[],
): string | null {
  if (skills.length === 0) return null;
  const byId = new Map(skills.map((s) => [s.id, s]));
  const isReady = (st: SkillNode["status"]) =>
    st === "proficient" || st === "mastered" || st === "claimed_known";
  const hardParents = buildAdj(
    skills.map((s) => s.id),
    edges.filter((e) => e.strength === "hard"),
    true,
  );
  const ordered = [...skills].sort(
    (a, b) => a.tier - b.tier || a.slug.localeCompare(b.slug) || a.id.localeCompare(b.id),
  );
  const unfinished = ordered.filter((s) => s.status !== "proficient" && s.status !== "mastered");
  if (unfinished.length === 0) return ordered[0]?.id ?? null;
  const unlocked = unfinished.find((sk) =>
    (hardParents.get(sk.id) ?? []).every((pid) => {
      const parent = byId.get(pid);
      return parent ? isReady(parent.status) : true;
    }),
  );
  return (unlocked ?? unfinished[0])?.id ?? null;
}
