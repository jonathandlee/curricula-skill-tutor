import { computeLayeredLayout, type SkillEdge, type SkillNode } from "@curricula/core";
import { AlertTriangle, ArrowRight, Sparkles } from "lucide-react";
import { useMemo, useState } from "react";
import { formatMasteryStatus, masteryStatusTone } from "../lib/format";

export interface PrerequisiteMapProps {
  skills: readonly SkillNode[];
  edges: readonly SkillEdge[];
  selectedSkillId: string | null;
  recommendedSkillId: string | null;
  misconceptionCountBySkill: Readonly<Record<string, number>>;
  onSelectSkill: (skillId: string) => void;
}

const TIER_NAMES = ["Foundations", "Core Ideas", "Applied Mechanisms", "Synthesis", "Frontier"];
const tierHeading = (tier: number) => TIER_NAMES[tier] ?? `Stage ${tier + 1}`;

export function PrerequisiteMap({
  skills,
  edges,
  selectedSkillId,
  recommendedSkillId,
  misconceptionCountBySkill,
  onSelectSkill,
}: PrerequisiteMapProps) {
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const skillById = useMemo(() => new Map(skills.map((s) => [s.id, s])), [skills]);

  const layout = useMemo(
    () =>
      computeLayeredLayout(
        skills.map((s) => ({ id: s.id, tier: s.tier })),
        edges,
        {
          columnWidth: 268,
          rowHeight: 118,
          nodeWidth: 226,
          nodeHeight: 96,
          paddingX: 16,
          paddingY: 46,
        },
      ),
    [skills, edges],
  );

  const prereqsBySkillId = useMemo(() => {
    const map = new Map<string, Array<{ skill: SkillNode; strength: SkillEdge["strength"] }>>();
    for (const edge of edges) {
      const parent = skillById.get(edge.fromSkillId);
      if (!parent) continue;
      const list = map.get(edge.toSkillId) ?? [];
      list.push({ skill: parent, strength: edge.strength });
      map.set(edge.toSkillId, list);
    }
    return map;
  }, [edges, skillById]);

  const activeFocusId = hoveredId ?? selectedSkillId;

  if (skills.length === 0) {
    return (
      <div className="paper-card rounded-2xl p-6 text-center text-sm text-[var(--ink-muted)]">
        No skills mapped for this curriculum yet.
      </div>
    );
  }

  return (
    <section aria-label="Prerequisite map" className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 px-0.5">
        <h2 className="font-serif text-lg font-semibold">Learning Path</h2>
        <div className="flex items-center gap-4 text-xs text-[var(--ink-muted)]">
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block h-0.5 w-4 bg-[var(--ink-muted)]" />
            Prerequisite
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block h-0.5 w-4 border-t-2 border-dashed border-[var(--ink-muted)]" />
            Helpful context
          </span>
        </div>
      </div>

      {/* Desktop: Horizontal layered columns with SVG Bezier curves */}
      <div className="paper-card hidden overflow-x-auto rounded-2xl p-3 md:block">
        <div
          className="relative mx-auto"
          style={{ width: `${layout.width}px`, height: `${layout.height}px` }}
        >
          {layout.tiers.map((tierGroup, colIdx) => (
            <div
              key={tierGroup.tier}
              className="section-label pointer-events-none absolute top-3"
              style={{ left: `${16 + colIdx * 268}px`, width: "226px" }}
            >
              {tierHeading(tierGroup.tier)}
            </div>
          ))}

          <svg
            aria-hidden="true"
            width={layout.width}
            height={layout.height}
            className="pointer-events-none absolute inset-0"
          >
            <defs>
              {(["default", "active"] as const).map((id) => (
                <marker
                  key={id}
                  id={`arrow-${id}`}
                  viewBox="0 0 10 10"
                  refX="8"
                  refY="5"
                  markerWidth="6"
                  markerHeight="6"
                  orient="auto-start-reverse"
                >
                  <path
                    d="M 1 2 L 8 5 L 1 8 z"
                    fill={id === "active" ? "var(--accent-primary)" : "var(--border-strong)"}
                  />
                </marker>
              ))}
            </defs>
            {layout.edges.map((edge) => {
              const hot =
                activeFocusId !== null &&
                (edge.fromSkillId === activeFocusId || edge.toSkillId === activeFocusId);
              const d = `M ${edge.fromX} ${edge.fromY} C ${edge.fromX + edge.controlOffsetX} ${edge.fromY}, ${edge.toX - edge.controlOffsetX} ${edge.toY}, ${edge.toX - 4} ${edge.toY}`;
              return (
                <path
                  key={`${edge.fromSkillId}->${edge.toSkillId}`}
                  d={d}
                  fill="none"
                  stroke={hot ? "var(--accent-primary)" : "var(--border-strong)"}
                  strokeWidth={hot ? 2.2 : 1.5}
                  strokeDasharray={edge.strength === "soft" ? "5 4" : undefined}
                  strokeOpacity={activeFocusId === null || hot ? 0.92 : 0.35}
                  markerEnd={hot ? "url(#arrow-active)" : "url(#arrow-default)"}
                />
              );
            })}
          </svg>

          {layout.nodes.map((node) => {
            const skill = skillById.get(node.id);
            if (!skill) return null;
            const isSelected = skill.id === selectedSkillId;
            const isRecommended = skill.id === recommendedSkillId;
            const misCount = misconceptionCountBySkill[skill.id] ?? 0;

            return (
              <button
                key={skill.id}
                type="button"
                onClick={() => onSelectSkill(skill.id)}
                onMouseEnter={() => setHoveredId(skill.id)}
                onMouseLeave={() => setHoveredId(null)}
                style={{
                  left: `${node.x}px`,
                  top: `${node.y}px`,
                  width: `${node.width}px`,
                  height: `${node.height}px`,
                }}
                className={`absolute flex flex-col justify-between rounded-xl border p-3 text-left transition-all ${
                  isSelected
                    ? "border-[var(--accent-primary)] bg-[var(--accent-primary-soft)]/50 ring-2 ring-[var(--accent-primary)]/30"
                    : isRecommended
                      ? "border-[var(--accent-primary)]/60 bg-[var(--bg-surface)] hover:border-[var(--accent-primary)]"
                      : "border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-[var(--border-strong)]"
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <span className="line-clamp-3 text-[13px] font-semibold leading-snug">
                    {skill.title}
                  </span>
                  {isRecommended ? (
                    <Sparkles
                      className="h-3.5 w-3.5 shrink-0 text-[var(--accent-primary)]"
                      aria-label="Recommended next"
                    />
                  ) : null}
                </div>
                <div className="flex items-center justify-between gap-1.5">
                  <span className={`badge py-0.5 text-[11px] ${masteryStatusTone(skill.status)}`}>
                    {formatMasteryStatus(skill.status)}
                  </span>
                  {misCount > 0 ? (
                    <span className="inline-flex items-center gap-0.5 text-[11px] font-medium text-[var(--accent-ochre)]">
                      <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                      {misCount}
                    </span>
                  ) : null}
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Mobile: Vertical tier-grouped cards */}
      <div className="space-y-5 md:hidden">
        {layout.tiers.map((tierGroup) => (
          <div key={tierGroup.tier} className="space-y-2.5">
            <div className="flex items-center gap-2 px-1">
              <span className="h-2 w-2 rounded-full bg-[var(--accent-primary)]" />
              <h3 className="section-label">{tierHeading(tierGroup.tier)}</h3>
            </div>
            <div className="space-y-2.5 border-l-2 border-[var(--border-subtle)] pl-3">
              {tierGroup.nodeIds.map((id) => {
                const skill = skillById.get(id);
                if (!skill) return null;
                const prereqs = prereqsBySkillId.get(skill.id) ?? [];
                const misCount = misconceptionCountBySkill[skill.id] ?? 0;
                return (
                  <button
                    key={skill.id}
                    type="button"
                    onClick={() => onSelectSkill(skill.id)}
                    className={`paper-card flex min-h-[56px] w-full flex-col gap-2 rounded-2xl p-3.5 text-left ${
                      skill.id === selectedSkillId
                        ? "border-[var(--accent-primary)] ring-2 ring-[var(--accent-primary)]/25"
                        : skill.id === recommendedSkillId
                          ? "border-[var(--accent-primary)]/60"
                          : ""
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span className="font-medium leading-snug">{skill.title}</span>
                      <ArrowRight
                        className="mt-0.5 h-4 w-4 shrink-0 text-[var(--ink-muted)]"
                        aria-hidden="true"
                      />
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className={`badge ${masteryStatusTone(skill.status)}`}>
                        {formatMasteryStatus(skill.status)}
                      </span>
                      {skill.id === recommendedSkillId ? (
                        <span className="badge badge-pine">
                          <Sparkles className="h-3 w-3" aria-hidden="true" />
                          Up next
                        </span>
                      ) : null}
                      {misCount > 0 ? (
                        <span className="badge badge-ochre">
                          <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                          {misCount} to clarify
                        </span>
                      ) : null}
                    </div>
                    {prereqs.length > 0 ? (
                      <div className="flex flex-wrap items-center gap-1.5 text-xs text-[var(--ink-muted)]">
                        <span>Builds on:</span>
                        {prereqs.map(({ skill: parent, strength }) => (
                          <span
                            key={parent.id}
                            className={`rounded-md px-2 py-0.5 text-[11px] ${
                              strength === "soft"
                                ? "border border-dashed border-[var(--border-strong)] bg-[var(--bg-canvas)]"
                                : "bg-[var(--bg-recessed)]"
                            }`}
                          >
                            {parent.title}
                          </span>
                        ))}
                      </div>
                    ) : null}
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
