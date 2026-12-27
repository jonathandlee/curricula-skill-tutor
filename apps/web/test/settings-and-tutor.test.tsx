import type { SkillNode, TutorTurn, UserPreferences } from "@curricula/core";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SettingsModal } from "../src/components/SettingsModal";
import { api } from "../src/lib/api";
import { TutorView } from "../src/views/TutorView";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  document.documentElement.classList.remove("dark");
  delete document.documentElement.dataset.theme;
});

const DEFAULT_PREFS: UserPreferences = {
  theme: "light",
  routes: {
    tutor: { provider: "anthropic", model: "claude-sonnet-5-5" },
    critic: { provider: "gemini", model: "gemini-4-neon" },
    generator: { provider: "anthropic", model: "claude-sonnet-5-5" },
  },
  fsrsRetention: 0.9,
  dailyNewCards: 15,
  updatedAt: "2026-12-14T00:00:00.000Z",
};

const SKILL_A: SkillNode = {
  id: "sk_1",
  curriculumId: "cur_1",
  slug: "residual-stream",
  title: "Residual Stream",
  summary: "Shared additive communication bus.",
  tier: 0,
  masteryCriteria: ["Explain additive composition"],
  keyTerms: ["residual stream"],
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

describe("SettingsModal — R12 verified Dec 2026 model routing & theme toggle", () => {
  it("lists Anthropic/Gemini/OpenRouter Dec 2026 models (zero OpenAI), persists routing changes, and toggles dark theme", async () => {
    const updateSpy = vi.spyOn(api, "updatePreferences").mockImplementation(async (body) => ({
      preferences: {
        ...DEFAULT_PREFS,
        theme: body.theme ?? DEFAULT_PREFS.theme,
        routes: {
          tutor: body.routes?.tutor ?? DEFAULT_PREFS.routes.tutor,
          critic: body.routes?.critic ?? DEFAULT_PREFS.routes.critic,
          generator: body.routes?.generator ?? DEFAULT_PREFS.routes.generator,
        },
      },
      configuredProviders: { anthropic: true, gemini: true, openrouter: false },
      keyHints: { anthropic: "sk-ant-...9999", gemini: "AIza...1111" },
    }));
    const onSaved = vi.fn();
    const onClose = vi.fn();

    render(
      <SettingsModal
        open
        onClose={onClose}
        preferences={DEFAULT_PREFS}
        configuredProviders={{ anthropic: true, gemini: true, openrouter: false }}
        keyHints={{ anthropic: "sk-ant-...9999", gemini: "AIza...1111" }}
        user={{ id: "local_dev", username: "Local Learner", displayName: null, avatarUrl: null }}
        authMode="local_dev"
        onSaved={onSaved}
        onSignOut={vi.fn()}
        onNotify={vi.fn()}
      />,
    );

    // Zero OpenAI anywhere in provider selectors
    const tutorProvider = screen.getByLabelText("Tutor provider") as HTMLSelectElement;
    const providerValues = Array.from(tutorProvider.options).map((o) => o.value);
    expect(providerValues).toEqual(["anthropic", "gemini", "openrouter"]);

    // Toggle Dark theme
    fireEvent.click(screen.getByRole("button", { name: /Study Lamp/i }));
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(document.documentElement.classList.contains("dark")).toBe(true);

    // Change Tutor model to Claude Opus 5.5 and Critic model to Gemini 4 Carbon
    fireEvent.change(screen.getByLabelText("Tutor model"), {
      target: { value: "claude-opus-5-5" },
    });
    fireEvent.change(screen.getByLabelText("Critic model"), {
      target: { value: "gemini-4-carbon" },
    });

    fireEvent.click(screen.getByRole("button", { name: "Save Settings" }));
    await waitFor(() => {
      expect(updateSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({
          theme: "dark",
          routes: expect.objectContaining({
            tutor: { provider: "anthropic", model: "claude-opus-5-5" },
            critic: { provider: "gemini", model: "gemini-4-carbon" },
          }),
        }),
      );
    });
  });

  it("preserves unsaved model routing and API key drafts when toggling theme while modal stays open", async () => {
    let serverPrefs: UserPreferences = { ...DEFAULT_PREFS };
    const updateSpy = vi.spyOn(api, "updatePreferences").mockImplementation(async (body) => {
      serverPrefs = {
        ...serverPrefs,
        theme: body.theme ?? serverPrefs.theme,
        routes: {
          tutor: body.routes?.tutor ?? serverPrefs.routes.tutor,
          critic: body.routes?.critic ?? serverPrefs.routes.critic,
          generator: body.routes?.generator ?? serverPrefs.routes.generator,
        },
        updatedAt: new Date().toISOString(),
      };
      return {
        preferences: serverPrefs,
        configuredProviders: { anthropic: true, gemini: true, openrouter: false },
        keyHints: { anthropic: "sk-ant-...9999", gemini: "AIza...1111" },
      };
    });

    const onClose = vi.fn();
    const { rerender } = render(
      <SettingsModal
        open
        onClose={onClose}
        preferences={serverPrefs}
        configuredProviders={{ anthropic: true, gemini: true, openrouter: false }}
        keyHints={{ anthropic: "sk-ant-...9999", gemini: "AIza...1111" }}
        user={{ id: "local_dev", username: "Local Learner", displayName: null, avatarUrl: null }}
        authMode="local_dev"
        onSaved={(res) => {
          rerender(
            <SettingsModal
              open
              onClose={onClose}
              preferences={res.preferences}
              configuredProviders={res.configuredProviders}
              keyHints={res.keyHints}
              user={{
                id: "local_dev",
                username: "Local Learner",
                displayName: null,
                avatarUrl: null,
              }}
              authMode="local_dev"
              onSaved={() => {}}
              onSignOut={vi.fn()}
              onNotify={vi.fn()}
            />,
          );
        }}
        onSignOut={vi.fn()}
        onNotify={vi.fn()}
      />,
    );

    // 1. Edit models + enter an OpenRouter key FIRST (unsaved)
    fireEvent.change(screen.getByLabelText("Tutor model"), {
      target: { value: "claude-opus-5-5" },
    });
    fireEvent.change(screen.getByLabelText("Critic model"), {
      target: { value: "gemini-4-carbon" },
    });
    fireEvent.change(screen.getByLabelText("OpenRouter"), {
      target: { value: "sk-or-test-key-1234" },
    });

    // 2. Click Dark Theme -> triggers PUT { theme: "dark" } and parent rerender with updated preferences prop
    fireEvent.click(screen.getByRole("button", { name: /Study Lamp/i }));
    await waitFor(() => {
      expect(updateSpy).toHaveBeenCalledWith({ theme: "dark" });
    });

    // 3. Assert unsaved edits were NOT wiped by the preferences prop refresh
    expect((screen.getByLabelText("Tutor model") as HTMLSelectElement).value).toBe(
      "claude-opus-5-5",
    );
    expect((screen.getByLabelText("Critic model") as HTMLSelectElement).value).toBe(
      "gemini-4-carbon",
    );
    expect((screen.getByLabelText("OpenRouter") as HTMLInputElement).value).toBe(
      "sk-or-test-key-1234",
    );

    // 4. Click Save Settings -> sends theme + updated routes + API key together
    fireEvent.click(screen.getByRole("button", { name: "Save Settings" }));
    await waitFor(() => {
      expect(updateSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({
          theme: "dark",
          routes: expect.objectContaining({
            tutor: { provider: "anthropic", model: "claude-opus-5-5" },
            critic: { provider: "gemini", model: "gemini-4-carbon" },
          }),
          apiKeys: { openrouter: "sk-or-test-key-1234" },
        }),
      );
    });
  });
});

describe("TutorView — R19 overall/skill scope switching, Study/Test mode, & verification badge", () => {
  it("loads separate scopes, toggles Test banner, and expands cross-model Critic verification details", async () => {
    const verifiedTurn: TutorTurn = {
      id: "trn_1",
      threadId: "thr_1",
      turnIndex: 0,
      role: "assistant",
      mode: "study",
      contentMd: "How does the residual stream let later layers read earlier outputs?",
      assessment: null,
      verification: {
        status: "revised_and_verified",
        tutor_provider: "anthropic",
        tutor_model: "claude-sonnet-5-5",
        critic_provider: "gemini",
        critic_model: "gemini-4-neon",
        cross_model: true,
        checks: {
          no_unintroduced_ambush: true,
          question_well_formed_and_aligned: true,
          no_self_spoil: true,
          matches_expertise_and_mode: true,
          matches_scope: true,
          no_sycophancy: true,
        },
        revision_applied: true,
        issues_caught: ["Removed unintroduced term gate_proj"],
        remaining_flags: [],
      },
      recommendedSkillId: "sk_1",
      proposedCardId: null,
      costUsd: 0.002,
      createdAt: "2026-12-14T00:00:00.000Z",
    };

    vi.spyOn(api, "getTutorThread").mockResolvedValue({
      thread: {
        id: "thr_1",
        curriculumId: "cur_1",
        scope: { kind: "overall" },
        mode: "study",
        introducedConcepts: [],
        createdAt: "2026-12-14T00:00:00.000Z",
        updatedAt: "2026-12-14T00:00:00.000Z",
      },
      turns: [verifiedTurn],
      activeMisconceptions: [],
      skill: null,
    });

    const onScopeChange = vi.fn();

    render(
      <TutorView
        curriculumId="cur_1"
        curriculumTitle="Mechanistic Interpretability"
        goalPrompt="Understand transformer circuits."
        skills={[SKILL_A]}
        scope={{ kind: "overall" }}
        proposedCardsById={{}}
        onScopeChange={onScopeChange}
        onSkillUpdated={vi.fn()}
        onProposedCardCreated={vi.fn()}
        onProposedCardDecided={vi.fn()}
        onOpenSettings={vi.fn()}
        onNotify={vi.fn()}
      />,
    );

    const badgeBtn = await screen.findByRole("button", { name: /Revised & Verified/i });
    expect(badgeBtn.textContent).toContain("Cross-model");
    fireEvent.click(badgeBtn);
    expect(screen.getByText(/Removed unintroduced term gate_proj/i)).toBeTruthy();

    // Test mode banner
    fireEvent.click(screen.getByRole("button", { name: "Test" }));
    expect(screen.getByText(/Strict grading · no hints or walkthroughs/i)).toBeTruthy();

    // Jump to suggested skill chip switches scope cleanly
    fireEvent.click(screen.getByRole("button", { name: /Jump to Residual Stream/i }));
    expect(onScopeChange).toHaveBeenCalledWith({ kind: "skill", skillId: "sk_1" });
  });
});
