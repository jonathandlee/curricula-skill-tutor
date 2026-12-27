import fs from "node:fs";
import type { DraftCurriculumPlan } from "@curricula/core";
import { afterEach, describe, expect, it } from "vitest";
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

const VALID_CRITIC_PASS = JSON.stringify({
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

describe("Preferences Model Routing (R12) & Atomic Curriculum Planning/Commit (R13)", () => {
  it("R12: persists encrypted BYOK keys + routing across DB restart and routes Tutor vs Critic cross-model (+ graceful fallbacks)", async () => {
    const { tmpDir, dbPath } = createTempDbPath();
    tempDirs.push(tmpDir);

    const mock1 = createMockAiFetch((call) => {
      if (call.provider === "gemini") return { text: VALID_CRITIC_PASS };
      return {
        text: "The residual stream acts as a shared vector space that components add to. What happens if two heads write into orthogonal subspaces?",
      };
    });

    const srv1 = await startLiveServer({ dbPath, aiFetch: mock1.fetchImpl });
    const putRes = await fetch(`${srv1.baseUrl}/api/preferences`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        theme: "dark",
        fsrsRetention: 0.92,
        dailyNewCards: 20,
        routes: {
          tutor: { provider: "anthropic", model: "claude-sonnet-5-5" },
          critic: { provider: "gemini", model: "gemini-4-neon" },
          generator: { provider: "anthropic", model: "claude-sonnet-5-5" },
        },
        apiKeys: {
          anthropic: "sk-ant-test-routing-key-11111111",
          gemini: "AIzaSyTestRoutingKey222222222222",
        },
      }),
    });
    expect(putRes.status).toBe(200);
    await srv1.close();

    // Reopen fresh server & DB on the exact same SQLite file
    const mock2 = createMockAiFetch((_call, idx) => {
      // Opening turn: Stage 2 tutor (idx 0) -> Stage 3 critic (idx 1)
      if (idx % 2 === 1) return { text: VALID_CRITIC_PASS };
      return {
        text: "Let's start with how transformer layers share state. Why does additive residual composition let late layers read early outputs directly?",
      };
    });
    const srv2 = await startLiveServer({ dbPath, aiFetch: mock2.fetchImpl });
    servers.push(srv2);

    const prefRes = await fetch(`${srv2.baseUrl}/api/preferences`);
    const pref = (await prefRes.json()) as {
      preferences: {
        theme: string;
        fsrsRetention: number;
        dailyNewCards: number;
        routes: {
          tutor: { provider: string; model: string };
          critic: { provider: string; model: string };
        };
      };
      configuredProviders: { anthropic: boolean; gemini: boolean; openrouter: boolean };
    };
    expect(pref.preferences.theme).toBe("dark");
    expect(pref.preferences.fsrsRetention).toBe(0.92);
    expect(pref.preferences.routes.tutor).toEqual({
      provider: "anthropic",
      model: "claude-sonnet-5-5",
    });
    expect(pref.preferences.routes.critic).toEqual({ provider: "gemini", model: "gemini-4-neon" });
    expect(pref.configuredProviders).toEqual({ anthropic: true, gemini: true, openrouter: false });

    // Trigger opening tutor turn -> Anthropic Tutor + Gemini Critic (cross_model = true)
    const { curricula } = (await (await fetch(`${srv2.baseUrl}/api/curricula`)).json()) as {
      curricula: Array<{ id: string }>;
    };
    const curId = curricula[0]?.id ?? "";

    const turnRes = await fetch(`${srv2.baseUrl}/api/curricula/${curId}/tutor/turn`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ scope: { kind: "overall" }, mode: "study", message: null }),
    });
    expect(turnRes.status).toBe(200);
    const turnBody = (await turnRes.json()) as {
      userTurn: unknown;
      verification: {
        tutor_provider: string;
        tutor_model: string;
        critic_provider: string;
        critic_model: string;
        cross_model: boolean;
      };
    };
    expect(turnBody.userTurn).toBeNull();
    expect(turnBody.verification.tutor_provider).toBe("anthropic");
    expect(turnBody.verification.tutor_model).toBe("claude-sonnet-5-5");
    expect(turnBody.verification.critic_provider).toBe("gemini");
    expect(turnBody.verification.critic_model).toBe("gemini-4-neon");
    expect(turnBody.verification.cross_model).toBe(true);
    expect(mock2.calls[0]?.provider).toBe("anthropic");
    expect(mock2.calls[1]?.provider).toBe("gemini");

    // Clear Gemini key -> Critic falls back cleanly to Anthropic (cross_model = false, no crash!)
    await fetch(`${srv2.baseUrl}/api/preferences`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ apiKeys: { gemini: null } }),
    });
    await fetch(`${srv2.baseUrl}/api/curricula/${curId}/tutor/thread?scope=overall`, {
      method: "DELETE",
    });
    const fbRes = await fetch(`${srv2.baseUrl}/api/curricula/${curId}/tutor/turn`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ scope: { kind: "overall" }, mode: "study", message: null }),
    });
    expect(fbRes.status).toBe(200);
    const fbBody = (await fbRes.json()) as {
      verification: { tutor_provider: string; critic_provider: string; cross_model: boolean };
    };
    expect(fbBody.verification.tutor_provider).toBe("anthropic");
    expect(fbBody.verification.critic_provider).toBe("anthropic");
    expect(fbBody.verification.cross_model).toBe(false);

    // Single OpenRouter key -> cross-family defaults (anthropic/claude-sonnet-5.5 vs google/gemini-4-neon)
    await fetch(`${srv2.baseUrl}/api/preferences`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        apiKeys: { anthropic: null, gemini: null, openrouter: "sk-or-v1-test-openrouter-key-999" },
      }),
    });
    await fetch(`${srv2.baseUrl}/api/curricula/${curId}/tutor/thread?scope=overall`, {
      method: "DELETE",
    });
    const orRes = await fetch(`${srv2.baseUrl}/api/curricula/${curId}/tutor/turn`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ scope: { kind: "overall" }, mode: "study", message: null }),
    });
    expect(orRes.status).toBe(200);
    const orBody = (await orRes.json()) as {
      verification: {
        tutor_provider: string;
        tutor_model: string;
        critic_provider: string;
        critic_model: string;
        cross_model: boolean;
      };
    };
    expect(orBody.verification.tutor_provider).toBe("openrouter");
    expect(orBody.verification.critic_provider).toBe("openrouter");
    expect(orBody.verification.cross_model).toBe(true);
  });

  it("R13: stateless /plan writes zero DB rows (even on failure) and cyclic /curricula commit rolls back with zero orphans", async () => {
    let failNext = true;
    const mock = createMockAiFetch(() => {
      if (failNext) return { status: 500, errorBody: "Upstream model overloaded" };
      return {
        text: JSON.stringify({
          title: "Jazz Harmony Foundations",
          slug: "jazz-harmony",
          domainKind: "applied_creative",
          targetDepth: "practical_mastery",
          assumedBackground: ["Major and minor scales"],
          skills: [
            {
              slug: "guide-tones",
              title: "3rds & 7ths Guide-Tone Lines",
              summary: "Connect chord tones smoothly across ii-V-I changes.",
              masteryCriteria: ["Voice-lead 7ths down by half-step to 3rds"],
              keyTerms: ["guide tones", "tritone resolution"],
            },
            {
              slug: "shell-voicings",
              title: "Rootless Shell Voicings",
              summary: "Construct compact 3-note and 4-note voicings for ii-V-I.",
              masteryCriteria: ["Play A and B rootless voicings cleanly"],
              keyTerms: ["shell voicing", "tension 9", "tension 13"],
            },
          ],
          edges: [{ fromSlug: "guide-tones", toSlug: "shell-voicings", strength: "hard" }],
          readingSummaryMd: null,
        }),
      };
    });

    const srv = await startLiveServer({ aiFetch: mock.fetchImpl });
    servers.push(srv);

    // Seed starter (1 curriculum)
    const initial = (await (await fetch(`${srv.baseUrl}/api/curricula`)).json()) as {
      curricula: Array<{ id: string }>;
    };
    expect(initial.curricula).toHaveLength(1);

    // 1. Failing /plan leaves 0 orphan rows
    const failPlanRes = await fetch(`${srv.baseUrl}/api/curricula/plan`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Anthropic-Key": "sk-ant-test-header-key-12345678",
      },
      body: JSON.stringify({ goalPrompt: "Master jazz harmony ii-V-I voice leading" }),
    });
    expect(failPlanRes.status).toBe(502);
    const afterFail = (await (await fetch(`${srv.baseUrl}/api/curricula`)).json()) as {
      curricula: Array<{ id: string }>;
    };
    expect(afterFail.curricula).toHaveLength(1);

    // 2. Successful /plan STILL writes 0 DB rows (stateless!)
    failNext = false;
    const okPlanRes = await fetch(`${srv.baseUrl}/api/curricula/plan`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Anthropic-Key": "sk-ant-test-header-key-12345678",
      },
      body: JSON.stringify({ goalPrompt: "Master jazz harmony ii-V-I voice leading" }),
    });
    expect(okPlanRes.status).toBe(200);
    const planned = (await okPlanRes.json()) as { plan: DraftCurriculumPlan };
    expect(planned.plan.domainKind).toBe("applied_creative");

    const afterPlan = (await (await fetch(`${srv.baseUrl}/api/curricula`)).json()) as {
      curricula: Array<{ id: string }>;
    };
    expect(afterPlan.curricula).toHaveLength(1);

    // 3. Invalid cyclic DAG commit returns 400 and leaves ZERO orphan rows
    const cyclicPlan: DraftCurriculumPlan = {
      ...planned.plan,
      edges: [
        { fromSlug: "guide-tones", toSlug: "shell-voicings", strength: "hard" },
        { fromSlug: "shell-voicings", toSlug: "guide-tones", strength: "hard" },
      ],
    };
    const cyclicRes = await fetch(`${srv.baseUrl}/api/curricula`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ plan: cyclicPlan }),
    });
    expect(cyclicRes.status).toBe(400);
    const afterCyclic = (await (await fetch(`${srv.baseUrl}/api/curricula`)).json()) as {
      curricula: Array<{ id: string }>;
    };
    expect(afterCyclic.curricula).toHaveLength(1);

    // 4. Valid atomic commit creates curriculum + skills + edges in 1 transaction
    const commitRes = await fetch(`${srv.baseUrl}/api/curricula`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ plan: planned.plan }),
    });
    expect(commitRes.status).toBe(201);
    const detail = (await commitRes.json()) as {
      curriculum: { id: string; domainKind: string };
      skills: Array<{ id: string; slug: string; tier: number }>;
      edges: Array<{ fromSkillId: string; toSkillId: string }>;
    };
    expect(detail.curriculum.domainKind).toBe("applied_creative");
    expect(detail.skills).toHaveLength(2);
    expect(detail.edges).toHaveLength(1);

    // 5. PATCH skill claimedKnown updates status honestly & DELETE cascades
    const firstSkillId = detail.skills[0]?.id ?? "";
    const patchRes = await fetch(
      `${srv.baseUrl}/api/curricula/${detail.curriculum.id}/skills/${firstSkillId}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ claimedKnown: true }),
      },
    );
    expect(patchRes.status).toBe(200);
    const patched = (await patchRes.json()) as { skill: { status: string; expertiseBand: string } };
    expect(patched.skill.status).toBe("claimed_known");
    expect(patched.skill.expertiseBand).toBe("developing");

    const delRes = await fetch(`${srv.baseUrl}/api/curricula/${detail.curriculum.id}`, {
      method: "DELETE",
    });
    expect(delRes.status).toBe(200);
    expect((await fetch(`${srv.baseUrl}/api/curricula/${detail.curriculum.id}`)).status).toBe(404);
  });
});
