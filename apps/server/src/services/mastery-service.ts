import type { DatabaseSync } from "node:sqlite";
import {
  applyMasterySignal,
  computeConfidence,
  createId,
  deriveExpertiseBand,
  deriveMasteryStatus,
  type MasterySignal,
  type MisconceptionRecord,
  type SkillNode,
} from "@curricula/core";
import { execSql, insertEntity, queryOne } from "../db/database.js";
import { getSkill } from "../db/repo.js";

export function mergeUniqueTerms(
  existing: readonly string[],
  additions: readonly string[],
): string[] {
  const seen = new Set(existing.map((s) => s.trim().toLowerCase()));
  const out = [...existing];
  for (const term of additions) {
    const clean = term.trim();
    if (clean && !seen.has(clean.toLowerCase())) {
      seen.add(clean.toLowerCase());
      out.push(clean);
    }
  }
  return out;
}

function persistSkillUpdate(
  db: DatabaseSync,
  curId: string,
  skillId: string,
  opts: {
    signal?: MasterySignal;
    nowIso?: string;
    claimedKnown?: boolean;
    addConcepts?: readonly string[];
  },
): SkillNode {
  const sk = getSkill(db, curId, skillId);
  const activeHigh = Number(
    queryOne<{ cnt: number }>(
      db,
      "SELECT COUNT(*) AS cnt FROM misconceptions WHERE curriculum_id=? AND skill_id=? AND status='active' AND severity='high'",
      curId,
      skillId,
    )?.cnt ?? 0,
  );
  const claimedKnown = opts.claimedKnown ?? sk.claimedKnown;
  let conceptual = sk.conceptualScore;
  let applied = sk.appliedScore;
  let recall = sk.recallScore;
  let evidenceCount = sk.evidenceCount;
  let status = sk.status;
  let expertiseBand = sk.expertiseBand;
  let confidence = sk.confidence;
  let lastPracticedAt = sk.lastPracticedAt;

  if (opts.signal) {
    const res = applyMasterySignal(
      {
        conceptualScore: conceptual,
        appliedScore: applied,
        recallScore: recall,
        claimedKnown,
        evidenceCount,
        activeHighMisconceptions: activeHigh,
      },
      opts.signal,
    );
    conceptual = res.conceptualScore;
    applied = res.appliedScore;
    recall = res.recallScore;
    evidenceCount = res.evidenceCount;
    status = res.status;
    expertiseBand = res.expertiseBand;
    confidence = res.confidence;
    if (
      opts.nowIso &&
      (opts.signal.kind !== "tutor_eval" || opts.signal.outcome !== "not_assessed")
    ) {
      lastPracticedAt = opts.nowIso;
    }
  } else {
    status = deriveMasteryStatus({
      conceptualScore: conceptual,
      appliedScore: applied,
      recallScore: recall,
      claimedKnown,
      activeHighMisconceptions: activeHigh,
    });
    expertiseBand = deriveExpertiseBand(status);
    confidence = computeConfidence({
      status,
      conceptualScore: conceptual,
      appliedScore: applied,
      evidenceCount,
      activeHighMisconceptions: activeHigh,
    });
  }

  const nextConcepts = opts.addConcepts?.length
    ? JSON.stringify(mergeUniqueTerms(sk.introducedConcepts, opts.addConcepts))
    : null;
  execSql(
    db,
    `UPDATE skills SET claimed_known=?, status=?, expertise_band=?, conceptual_score=?, applied_score=?,
       recall_score=?, confidence=?, evidence_count=?, last_practiced_at=?, introduced_concepts_json=COALESCE(?, introduced_concepts_json) WHERE id=?`,
    claimedKnown ? 1 : 0,
    status,
    expertiseBand,
    conceptual,
    applied,
    recall,
    confidence,
    evidenceCount,
    lastPracticedAt,
    nextConcepts,
    skillId,
  );
  return getSkill(db, curId, skillId);
}

export const applySignalToSkill = (
  db: DatabaseSync,
  curId: string,
  skillId: string,
  signal: MasterySignal,
  nowIso: string,
  addConcepts?: readonly string[],
): SkillNode =>
  persistSkillUpdate(db, curId, skillId, {
    signal,
    nowIso,
    ...(addConcepts ? { addConcepts } : {}),
  });

export const rederiveSkillStatus = (
  db: DatabaseSync,
  curId: string,
  skillId: string,
  claimedKnown?: boolean,
  addConcepts?: readonly string[],
): SkillNode =>
  persistSkillUpdate(db, curId, skillId, {
    ...(claimedKnown !== undefined ? { claimedKnown } : {}),
    ...(addConcepts ? { addConcepts } : {}),
  });

export function recordGradedMisconceptions(
  db: DatabaseSync,
  curriculumId: string,
  validSkillIds: ReadonlySet<string>,
  fallbackSkillId: string | null,
  source: MisconceptionRecord["source"],
  items: ReadonlyArray<{
    summary: string;
    severity: MisconceptionRecord["severity"];
    skillId: string | null;
    learnerQuote?: string | null;
  }>,
  nowIso: string,
): MisconceptionRecord[] {
  return items.map((m) => {
    const rec: MisconceptionRecord = {
      id: createId("mis"),
      curriculumId,
      skillId: m.skillId && validSkillIds.has(m.skillId) ? m.skillId : fallbackSkillId,
      summary: m.summary.trim(),
      learnerQuote: m.learnerQuote ?? null,
      severity: m.severity,
      source,
      status: "active",
      createdAt: nowIso,
      resolvedAt: null,
    };
    insertEntity(db, "misconceptions", rec);
    return rec;
  });
}

export const resolveMisconceptionById = (
  db: DatabaseSync,
  curId: string,
  misId: string,
  nowIso: string,
): boolean =>
  Number(
    execSql(
      db,
      "UPDATE misconceptions SET status='resolved', resolved_at=? WHERE id=? AND curriculum_id=? AND status='active'",
      nowIso,
      misId,
      curId,
    ).changes,
  ) > 0;
