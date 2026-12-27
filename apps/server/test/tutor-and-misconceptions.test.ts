import fs from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { listTutorTurns } from "../src/db/repo.js";
import {
  createMockAiFetch,
  createTempDbPath,
  startLiveServer,
  type TestServerHarness,
} from "./helpers.js";

const servers: TestServerHarness[] = [];
const tempDirs: string[] = [];

afterEach(async () => {
  while (servers.length > 0) await servers.pop()?.close();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

const CRITIC_OK = JSON.stringify({
  approved: true,
  checks: {
    no_unintroduced_ambush: true,
    question_well_formed_and_aligned: true,
    no_self_spoil: true,
    matches_expertise_and_mode: true,
    matches_scope: true,
    no_sycophancy: true,
  },
  issues: [],
  revision_instructions: "",
});

describe("Socratic Tutor: Misconceptions (R02), Single-Append (R03), Critic Revision (R18), Scopes & Modes (R19)", () => {
  it("R02 & R03: persists misconceptions across turns/restarts without wiping AND never double-appends learner messages", async () => {
    const { tmpDir, dbPath } = createTempDbPath();
    tempDirs.push(tmpDir);

    let turnPhase = 1;
    let capturedMisconceptionId = "";

    const mock = createMockAiFetch((call) => {
      const system = JSON.stringify(call.body.system ?? "");
      // Stage 1 Grader
      if (
        system.includes("Grader") ||
        system.includes("turn_evaluation") ||
        system.includes("new_misconceptions")
      ) {
        if (turnPhase === 1) {
          return {
            text: JSON.stringify({
              outcome: "fail",
              demonstrated_score: 0.2,
              walkthrough_requested: false,
              summary: "Learner thought each layer replaces the residual vector.",
              new_misconceptions: [
                {
                  summary: "Confuses additive residual updates with state replacement",
                  learner_quote: "Each layer overwrites the previous hidden vector.",
                  severity: "high",
                  skill_id: null,
                },
              ],
              resolved_misconception_ids: [],
              proposed_flashcard: {
                skill_id: null,
                card_type: "cloze",
                front_md: "Each attention head writes {{c1::additively}} into the residual stream.",
                back_md: "additively",
                explanation_md: "Additive updates preserve earlier layer outputs.",
                proposal_reason: "Addresses confusion between residual addition and replacement.",
              },
              concepts_now_introduced: ["residual stream"],
              recommended_skill_id: null,
              next_turn_plan: {
                pedagogical_move: "explain_and_check",
                concepts_to_introduce_explicitly: ["additive composition"],
                focus_objective: "Clarify x_{l+1} = x_l + f(x_l)",
              },
            }),
          };
        }
        if (turnPhase === 2) {
          return {
            text: JSON.stringify({
              outcome: "partial",
              demonstrated_score: 0.55,
              walkthrough_requested: false,
              summary: "Learner partially understood addition.",
              new_misconceptions: [],
              resolved_misconception_ids: [],
              proposed_flashcard: null,
              concepts_now_introduced: [],
              recommended_skill_id: null,
              next_turn_plan: {
                pedagogical_move: "hint_and_retry",
                concepts_to_introduce_explicitly: [],
                focus_objective: "Check orthogonal subspace preservation",
              },
            }),
          };
        }
        return {
          text: JSON.stringify({
            outcome: "pass",
            demonstrated_score: 0.9,
            walkthrough_requested: false,
            summary: "Learner accurately explained additive residual stream composition.",
            new_misconceptions: [],
            resolved_misconception_ids: [capturedMisconceptionId],
            proposed_flashcard: null,
            concepts_now_introduced: [],
            recommended_skill_id: null,
            next_turn_plan: {
              pedagogical_move: "probe_deeper",
              concepts_to_introduce_explicitly: [],
              focus_objective: "Connect to direct logit attribution",
            },
          }),
        };
      }
      // Stage 3 Critic
      if (
        system.includes("Critic") ||
        system.includes("critic_verdict") ||
        system.includes("no_unintroduced_ambush")
      ) {
        return { text: CRITIC_OK };
      }
      // Stage 2 Tutor reply
      return {
        text: "Because $x^{(l+1)} = x^{(l)} + \\text{Attn}(x^{(l)})$, earlier outputs remain in the vector unless cancelled. How can layer 8 still read what layer 1 wrote?",
      };
    });

    const srv1 = await startLiveServer({ dbPath, aiFetch: mock.fetchImpl });
    const list = (await (await fetch(`${srv1.baseUrl}/api/curricula`)).json()) as {
      curricula: Array<{ id: string }>;
    };
    const curId = list.curricula[0]?.id ?? "";
    const detail = (await (await fetch(`${srv1.baseUrl}/api/curricula/${curId}`)).json()) as {
      skills: Array<{ id: string; slug: string }>;
    };
    const skillId = detail.skills.find((s) => s.slug === "residual-stream")?.id ?? "";

    // Turn 1: sends unique learner sentence, logs high misconception + proposes flashcard
    const learnerMsg1 = "Each layer overwrites the previous hidden vector completely.";
    const t1Res = await fetch(`${srv1.baseUrl}/api/curricula/${curId}/tutor/turn`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Anthropic-Key": "sk-ant-test-key-00001111",
      },
      body: JSON.stringify({
        scope: { kind: "skill", skillId },
        mode: "study",
        message: learnerMsg1,
      }),
    });
    expect(t1Res.status).toBe(200);
    const t1 = (await t1Res.json()) as {
      userTurn: { id: string; contentMd: string };
      assistantTurn: { id: string; proposedCardId: string | null };
      proposedCard: { id: string; status: string; source: string } | null;
      activeMisconceptions: Array<{ id: string; status: string; summary: string }>;
    };
    expect(t1.userTurn.contentMd).toBe(learnerMsg1);
    expect(t1.activeMisconceptions).toHaveLength(1);
    capturedMisconceptionId = t1.activeMisconceptions[0]?.id ?? "";
    expect(t1.proposedCard?.status).toBe("proposed");
    expect(t1.proposedCard?.source).toBe("misconception");

    // R03 check 1: SQLite tutor_turns contains learnerMsg1 EXACTLY ONCE
    const threadRes = await fetch(
      `${srv1.baseUrl}/api/curricula/${curId}/tutor/thread?scope=skill&skillId=${skillId}`,
    );
    const threadData = (await threadRes.json()) as {
      thread: { id: string };
      turns: Array<{ role: string; contentMd: string }>;
    };
    const dbTurns = listTutorTurns(srv1.db, threadData.thread.id);
    expect(dbTurns.filter((t) => t.contentMd === learnerMsg1)).toHaveLength(1);

    // R03 check 2: Every LLM call's serialized messages[] mentions learnerMsg1 at most ONCE (never doubled!)
    for (const c of mock.calls) {
      const msgStr = JSON.stringify(c.body.messages ?? []);
      const occurrences = msgStr.split(learnerMsg1).length - 1;
      expect(occurrences).toBeLessThanOrEqual(1);
    }

    // R19 check: Approve proposed flashcard from 1-tap inbox -> moves to active FSRS deck
    const cardsBefore = (await (
      await fetch(`${srv1.baseUrl}/api/curricula/${curId}/flashcards`)
    ).json()) as {
      proposed: Array<{ id: string }>;
    };
    expect(cardsBefore.proposed.some((c) => c.id === t1.proposedCard?.id)).toBe(true);
    const approveRes = await fetch(
      `${srv1.baseUrl}/api/curricula/${curId}/flashcards/${t1.proposedCard?.id}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "active" }),
      },
    );
    expect(approveRes.status).toBe(200);
    expect(((await approveRes.json()) as { card: { status: string } }).card.status).toBe("active");

    // Turn 2: does NOT resolve misconception -> verify misconception is STILL active (R02 — no wipe!)
    turnPhase = 2;
    const t2Res = await fetch(`${srv1.baseUrl}/api/curricula/${curId}/tutor/turn`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Anthropic-Key": "sk-ant-test-key-00001111",
      },
      body: JSON.stringify({
        scope: { kind: "skill", skillId },
        mode: "study",
        message: "Wait, it adds rather than replaces?",
      }),
    });
    expect(t2Res.status).toBe(200);
    const t2 = (await t2Res.json()) as { activeMisconceptions: Array<{ id: string }> };
    expect(t2.activeMisconceptions.map((m) => m.id)).toContain(capturedMisconceptionId);

    // Turn 3: resolves misconception -> close & reopen DB -> verify status='resolved' persists (R02)
    turnPhase = 3;
    const t3Res = await fetch(`${srv1.baseUrl}/api/curricula/${curId}/tutor/turn`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Anthropic-Key": "sk-ant-test-key-00001111",
      },
      body: JSON.stringify({
        scope: { kind: "skill", skillId },
        mode: "study",
        message: "Each component adds its output into the shared d_model vector space.",
      }),
    });
    expect(t3Res.status).toBe(200);
    await srv1.close();

    // Fresh DB reopen check
    const srv2 = await startLiveServer({ dbPath });
    servers.push(srv2);
    const reloaded = (await (await fetch(`${srv2.baseUrl}/api/curricula/${curId}`)).json()) as {
      misconceptions: Array<{ id: string; status: string; resolvedAt: string | null }>;
    };
    const resolvedMis = reloaded.misconceptions.find((m) => m.id === capturedMisconceptionId);
    expect(resolvedMis?.status).toBe("resolved");
    expect(resolvedMis?.resolvedAt).not.toBeNull();
  });

  it("R18 & R19: Critic rejects unintroduced downstream concept ambush, triggers revision, persists verification metadata, and separates overall vs skill threads", async () => {
    let tutorGenCount = 0;
    const mock = createMockAiFetch((call) => {
      if (call.provider === "gemini") {
        return {
          text: JSON.stringify({
            approved: false,
            checks: {
              no_unintroduced_ambush: false,
              question_well_formed_and_aligned: true,
              no_self_spoil: true,
              matches_expertise_and_mode: true,
              matches_scope: true,
              no_sycophancy: true,
            },
            issues: ["Used unintroduced downstream concept 'sparse autoencoder' prematurely."],
            revision_instructions:
              "Remove sparse autoencoder jargon and ask a foundational residual stream question.",
          }),
        };
      }
      tutorGenCount += 1;
      if (tutorGenCount === 1) {
        // Draft 1 ambushes learner with downstream unintroduced term "sparse autoencoder"
        return {
          text: "How does a sparse autoencoder decompose features in the residual stream?",
        };
      }
      return {
        text: "Each attention head adds its vector output into the residual stream without erasing earlier contributions. What happens if two heads write into orthogonal directions?",
      };
    });

    const srv = await startLiveServer({ aiFetch: mock.fetchImpl });
    servers.push(srv);
    const list = (await (await fetch(`${srv.baseUrl}/api/curricula`)).json()) as {
      curricula: Array<{ id: string }>;
    };
    const curId = list.curricula[0]?.id ?? "";
    const detail = (await (await fetch(`${srv.baseUrl}/api/curricula/${curId}`)).json()) as {
      skills: Array<{ id: string; slug: string }>;
    };
    const skillId = detail.skills.find((s) => s.slug === "residual-stream")?.id ?? "";

    // Skill-scoped Test mode turn triggers Critic rejection + Stage 4 revision
    const skillTurnRes = await fetch(`${srv.baseUrl}/api/curricula/${curId}/tutor/turn`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Anthropic-Key": "sk-ant-test-r18-11111111",
        "X-Gemini-Key": "AIzaSyTestR18Key2222222222222",
      },
      body: JSON.stringify({ scope: { kind: "skill", skillId }, mode: "test", message: null }),
    });
    expect(skillTurnRes.status).toBe(200);
    const skillTurn = (await skillTurnRes.json()) as {
      assistantTurn: {
        contentMd: string;
        mode: string;
        verification: {
          status: string;
          revision_applied: boolean;
          issues_caught: string[];
          critic_model: string;
        };
      };
    };
    expect(skillTurn.assistantTurn.mode).toBe("test");
    expect(skillTurn.assistantTurn.contentMd).not.toContain("sparse autoencoder");
    expect(skillTurn.assistantTurn.verification.status).toBe("revised_and_verified");
    expect(skillTurn.assistantTurn.verification.revision_applied).toBe(true);
    expect(skillTurn.assistantTurn.verification.issues_caught.length).toBeGreaterThan(0);
    expect(skillTurn.assistantTurn.verification.critic_model).toBeTruthy();

    // Separate Overall Goal thread remains completely independent (R19)
    const overallBefore = (await (
      await fetch(`${srv.baseUrl}/api/curricula/${curId}/tutor/thread?scope=overall`)
    ).json()) as { turns: unknown[] };
    expect(overallBefore.turns).toHaveLength(0);

    const skillThread = (await (
      await fetch(
        `${srv.baseUrl}/api/curricula/${curId}/tutor/thread?scope=skill&skillId=${skillId}`,
      )
    ).json()) as { turns: Array<{ verification: { status: string } | null }> };
    expect(skillThread.turns).toHaveLength(1);
    expect(skillThread.turns[0]?.verification?.status).toBe("revised_and_verified");

    // DELETE skill thread clears turns while preserving curriculum/skill
    const delThread = await fetch(
      `${srv.baseUrl}/api/curricula/${curId}/tutor/thread?scope=skill&skillId=${skillId}`,
      { method: "DELETE" },
    );
    expect(delThread.status).toBe(200);
    const afterClear = (await (
      await fetch(
        `${srv.baseUrl}/api/curricula/${curId}/tutor/thread?scope=skill&skillId=${skillId}`,
      )
    ).json()) as { turns: unknown[] };
    expect(afterClear.turns).toHaveLength(0);
  });

  it("rejects empty and whitespace-only tutor messages with 400 VALIDATION_ERROR (null remains valid for opening turn)", async () => {
    const srv = await startLiveServer();
    servers.push(srv);
    const { curricula } = (await (await fetch(`${srv.baseUrl}/api/curricula`)).json()) as {
      curricula: Array<{ id: string }>;
    };
    const curId = curricula[0]?.id ?? "";

    for (const badMessage of ["", "   ", "\t\n"]) {
      const res = await fetch(`${srv.baseUrl}/api/curricula/${curId}/tutor/turn`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ scope: { kind: "overall" }, mode: "study", message: badMessage }),
      });
      expect(res.status, `Expected 400 for message ${JSON.stringify(badMessage)}`).toBe(400);
      expect(((await res.json()) as { code: string }).code).toBe("VALIDATION_ERROR");
    }
  });
});
