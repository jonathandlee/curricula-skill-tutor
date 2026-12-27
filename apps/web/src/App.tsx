import type {
  ByokVendor,
  CurriculumSummary,
  Flashcard,
  MisconceptionRecord,
  PracticeItem,
  PracticeSubmission,
  ReadingQuizRecord,
  ReadingRecord,
  SkillNode,
  TutorScope,
  UserPreferences,
  UserProfile,
} from "@curricula/core";
import {
  BookOpen,
  ClipboardCheck,
  Compass,
  Layers,
  Loader2,
  MessageSquare,
  Plus,
  Settings,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CardComposerModal, type CardComposerRequest } from "./components/CardComposerModal";
import {
  NewCurriculumModal,
  type RegenerateCurriculumTarget,
} from "./components/NewCurriculumModal";
import type { SelectionCardPayload } from "./components/SelectionCardPopover";
import { SettingsModal } from "./components/SettingsModal";
import { type ToastItem, ToastRegion, type ToastTone } from "./components/Toast";
import {
  type AuthMode,
  api,
  type CurriculumWorkspaceData,
  type FlashcardsListResponse,
  type PreferencesResponse,
} from "./lib/api";
import { applyThemeToDocument } from "./lib/format";
import { CardsView } from "./views/CardsView";
import { MapView } from "./views/MapView";
import { PracticeView } from "./views/PracticeView";
import { TutorView } from "./views/TutorView";

type AppTab = "map" | "tutor" | "cards" | "practice";
const VALID_TABS: readonly AppTab[] = ["map", "tutor", "cards", "practice"];

const DEFAULT_PREFERENCES: UserPreferences = {
  theme: "light",
  routes: {
    tutor: { provider: "anthropic", model: "claude-sonnet-5-5" },
    critic: { provider: "gemini", model: "gemini-4-neon" },
    generator: { provider: "anthropic", model: "claude-sonnet-5-5" },
  },
  fsrsRetention: 0.9,
  dailyNewCards: 15,
  updatedAt: new Date(0).toISOString(),
};

function readInitialTab(): AppTab {
  if (typeof window === "undefined") return "map";
  const raw = window.location.hash.replace(/^#/, "");
  return VALID_TABS.includes(raw as AppTab) ? (raw as AppTab) : "map";
}

function readStoredCurriculumId(): string | null {
  try {
    return window.localStorage.getItem("curricula:active-id");
  } catch {
    return null;
  }
}

function storeCurriculumId(id: string): void {
  try {
    window.localStorage.setItem("curricula:active-id", id);
  } catch {
    // Ignore storage access restrictions
  }
}

export function App() {
  const [booting, setBooting] = useState(true);
  const [authMode, setAuthMode] = useState<AuthMode>("local_dev");
  const [authenticated, setAuthenticated] = useState(false);
  const [user, setUser] = useState<UserProfile | null>(null);

  const [preferences, setPreferences] = useState<UserPreferences>(DEFAULT_PREFERENCES);
  const [configuredProviders, setConfiguredProviders] = useState<Record<ByokVendor, boolean>>({
    anthropic: false,
    gemini: false,
    openrouter: false,
  });
  const [keyHints, setKeyHints] = useState<Partial<Record<ByokVendor, string>>>({});

  const [curricula, setCurricula] = useState<CurriculumSummary[]>([]);
  const [activeCurriculumId, setActiveCurriculumId] = useState<string | null>(null);
  const [workspace, setWorkspace] = useState<CurriculumWorkspaceData | null>(null);
  const [loadingWorkspace, setLoadingWorkspace] = useState(false);

  const [activeTab, setActiveTab] = useState<AppTab>(readInitialTab);
  const [tutorScope, setTutorScope] = useState<TutorScope>({ kind: "overall" });
  const [cardsSkillFilter, setCardsSkillFilter] = useState<string | null>(null);
  const [proposedCardsById, setProposedCardsById] = useState<Record<string, Flashcard>>({});

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [newCurriculumOpen, setNewCurriculumOpen] = useState(false);
  const [regenerateTarget, setRegenerateTarget] = useState<RegenerateCurriculumTarget | null>(null);
  const [cardComposerRequest, setCardComposerRequest] = useState<CardComposerRequest | null>(null);
  const [cardsRefreshVersion, setCardsRefreshVersion] = useState(0);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const toastSeq = useRef(0);

  const notify = useCallback((message: string, tone: ToastTone = "info") => {
    toastSeq.current += 1;
    const id = `toast-${toastSeq.current}`;
    setToasts((prev) => [...prev.slice(-2), { id, message, tone }]);
    window.setTimeout(() => setToasts((prev) => prev.filter((item) => item.id !== id)), 4200);
  }, []);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const navigateTab = useCallback((tab: AppTab) => {
    setActiveTab(tab);
    if (typeof window !== "undefined") window.history.replaceState(null, "", `#${tab}`);
  }, []);

  const applyPreferencesResponse = useCallback((res: PreferencesResponse) => {
    setPreferences(res.preferences);
    setConfiguredProviders(res.configuredProviders);
    setKeyHints(res.keyHints);
    applyThemeToDocument(res.preferences.theme);
  }, []);

  const syncCardsMetadata = useCallback((cardsRes: FlashcardsListResponse) => {
    setProposedCardsById((prev) => {
      const next: Record<string, Flashcard> = { ...prev };
      for (const c of cardsRes.all) {
        if (c.status === "proposed" || prev[c.id]) next[c.id] = c;
      }
      for (const c of cardsRes.proposed) next[c.id] = c;
      return next;
    });
    setWorkspace((prev) =>
      prev
        ? {
            ...prev,
            cardCounts: {
              total: cardsRes.all.filter((c) => c.status !== "archived").length,
              due: cardsRes.due.length,
              proposed: cardsRes.proposed.length,
            },
          }
        : prev,
    );
  }, []);

  const loadWorkspace = useCallback(
    async (curriculumId: string) => {
      setLoadingWorkspace(true);
      try {
        const [detail, cardsRes] = await Promise.all([
          api.getCurriculum(curriculumId),
          api.listFlashcards(curriculumId).catch(() => null),
        ]);
        setWorkspace(detail);
        setActiveCurriculumId(curriculumId);
        setTutorScope({ kind: "overall" });
        storeCurriculumId(curriculumId);
        const map: Record<string, Flashcard> = {};
        if (cardsRes) {
          for (const c of cardsRes.proposed) map[c.id] = c;
        }
        setProposedCardsById(map);
      } catch (err) {
        notify(err instanceof Error ? err.message : "Could not load curriculum.", "error");
      } finally {
        setLoadingWorkspace(false);
      }
    },
    [notify],
  );

  useEffect(() => {
    void (async () => {
      setBooting(true);
      try {
        const me = await api.getAuthMe();
        setAuthMode(me.authMode);
        setAuthenticated(me.authenticated);
        setUser(me.user);
        if (!me.authenticated && me.authMode === "discord") return;

        const [prefsRes, curriculaRes] = await Promise.all([
          api.getPreferences(),
          api.listCurricula(),
        ]);
        applyPreferencesResponse(prefsRes);
        setCurricula(curriculaRes.curricula);
        const storedId = readStoredCurriculumId();
        const target =
          curriculaRes.curricula.find((c) => c.id === storedId) ?? curriculaRes.curricula[0];
        if (target) await loadWorkspace(target.id);
      } catch (err) {
        notify(err instanceof Error ? err.message : "Could not connect to study server.", "error");
      } finally {
        setBooting(false);
      }
    })();
  }, [applyPreferencesResponse, loadWorkspace, notify]);

  const hasAnyApiKey =
    configuredProviders.anthropic || configuredProviders.gemini || configuredProviders.openrouter;
  const cardsBadgeCount = workspace ? workspace.cardCounts.due + workspace.cardCounts.proposed : 0;

  const updateSkills = useCallback(
    (updated: readonly SkillNode[], misconceptions?: MisconceptionRecord[]) => {
      const byId = new Map(updated.map((s) => [s.id, s]));
      setWorkspace((prev) =>
        prev
          ? {
              ...prev,
              skills: prev.skills.map((s) => byId.get(s.id) ?? s),
              ...(misconceptions !== undefined ? { misconceptions } : {}),
            }
          : prev,
      );
    },
    [],
  );

  const handleProposedCreated = useCallback((card: Flashcard) => {
    setProposedCardsById((prev) => ({ ...prev, [card.id]: card }));
    setWorkspace((prev) =>
      prev
        ? { ...prev, cardCounts: { ...prev.cardCounts, proposed: prev.cardCounts.proposed + 1 } }
        : prev,
    );
  }, []);

  const handleProposedDecided = useCallback((card: Flashcard) => {
    setProposedCardsById((prev) => ({ ...prev, [card.id]: card }));
    setWorkspace((prev) =>
      prev
        ? {
            ...prev,
            cardCounts: {
              total: card.status === "active" ? prev.cardCounts.total + 1 : prev.cardCounts.total,
              due: card.status === "active" ? prev.cardCounts.due + 1 : prev.cardCounts.due,
              proposed: Math.max(0, prev.cardCounts.proposed - 1),
            },
          }
        : prev,
    );
  }, []);

  const handleCurriculumCreated = useCallback(
    (created: CurriculumWorkspaceData) => {
      setCurricula((prev) => [
        created.curriculum,
        ...prev.filter((c) => c.id !== created.curriculum.id),
      ]);
      setWorkspace(created);
      setActiveCurriculumId(created.curriculum.id);
      setTutorScope({ kind: "overall" });
      setCardsSkillFilter(null);
      setProposedCardsById({});
      setCardsRefreshVersion((prev) => prev + 1);
      storeCurriculumId(created.curriculum.id);
      navigateTab("map");
    },
    [navigateTab],
  );

  const handleWorkspaceReset = useCallback(
    (updated: CurriculumWorkspaceData, resetSkillId: string | null) => {
      setCurricula((prev) =>
        prev.map((c) => (c.id === updated.curriculum.id ? updated.curriculum : c)),
      );
      setWorkspace(updated);
      setProposedCardsById((prev) => {
        if (resetSkillId === null) return {};
        const next: Record<string, Flashcard> = {};
        for (const [id, card] of Object.entries(prev)) {
          if (card.skillId !== resetSkillId) next[id] = card;
        }
        return next;
      });
      setCardsRefreshVersion((prev) => prev + 1);
    },
    [],
  );

  const handleCurriculumRegenerated = useCallback(
    (updated: CurriculumWorkspaceData) => {
      setCurricula((prev) =>
        prev.map((c) => (c.id === updated.curriculum.id ? updated.curriculum : c)),
      );
      setWorkspace(updated);
      setActiveCurriculumId(updated.curriculum.id);
      setTutorScope({ kind: "overall" });
      setCardsSkillFilter(null);
      setProposedCardsById({});
      setCardsRefreshVersion((prev) => prev + 1);
      setRegenerateTarget(null);
      navigateTab("map");
    },
    [navigateTab],
  );

  const handleDeleteCurriculum = useCallback(
    async (curriculumId: string) => {
      try {
        await api.deleteCurriculum(curriculumId);
        const remaining = curricula.filter((c) => c.id !== curriculumId);
        setCurricula(remaining);
        notify("Curriculum deleted.", "info");
        const next = remaining[0];
        if (next) await loadWorkspace(next.id);
        else {
          setWorkspace(null);
          setActiveCurriculumId(null);
        }
      } catch (err) {
        notify(err instanceof Error ? err.message : "Could not delete curriculum.", "error");
      }
    },
    [curricula, loadWorkspace, notify],
  );

  const handleSignOut = useCallback(async () => {
    try {
      await api.logout();
      setAuthenticated(false);
      setUser(null);
      setWorkspace(null);
      setCurricula([]);
      notify("Signed out.", "info");
    } catch (err) {
      notify(err instanceof Error ? err.message : "Could not sign out.", "error");
    }
  }, [notify]);

  const navItems = useMemo(
    () =>
      [
        { id: "map", label: "Map", icon: Compass, badge: undefined },
        { id: "tutor", label: "Tutor", icon: MessageSquare, badge: undefined },
        {
          id: "cards",
          label: "Cards",
          icon: Layers,
          badge: cardsBadgeCount > 0 ? cardsBadgeCount : undefined,
        },
        { id: "practice", label: "Practice", icon: ClipboardCheck, badge: undefined },
      ] as const,
    [cardsBadgeCount],
  );

  if (booting) {
    return (
      <div className="flex min-h-[100dvh] items-center justify-center bg-[var(--bg-canvas)] px-4">
        <div className="flex items-center gap-2.5 text-sm text-[var(--ink-muted)]">
          <Loader2
            className="h-4 w-4 animate-spin text-[var(--accent-primary)]"
            aria-hidden="true"
          />
          <span>Opening your study space...</span>
        </div>
      </div>
    );
  }

  if (authMode === "discord" && !authenticated) {
    return (
      <div className="flex min-h-[100dvh] items-center justify-center bg-[var(--bg-canvas)] px-4 py-10">
        <ToastRegion toasts={toasts} onDismiss={dismissToast} />
        <main className="paper-card w-full max-w-md rounded-3xl p-7 text-center sm:p-9">
          <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-[var(--accent-primary)] text-[var(--accent-primary-ink)] shadow-sm">
            <BookOpen className="h-7 w-7" aria-hidden="true" />
          </div>
          <h1 className="mt-5 font-serif text-2xl font-semibold tracking-tight">Curricula</h1>
          <p className="mt-2 text-sm leading-relaxed text-[var(--ink-secondary)]">
            A calm, private space for structured learning — prerequisite maps, Socratic tutoring,
            spaced recall cards, and subject-tailored practice.
          </p>
          <a
            href={api.discordLoginUrl("/")}
            className="btn-primary mt-6 min-h-[48px] w-full px-5 text-sm"
          >
            Sign in with Discord
          </a>
        </main>
      </div>
    );
  }

  return (
    <div className="flex min-h-[100dvh] flex-col bg-[var(--bg-canvas)] text-[var(--ink-primary)]">
      <ToastRegion toasts={toasts} onDismiss={dismissToast} />

      <header className="sticky top-0 z-30 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]/95 backdrop-blur-md">
        <div className="mx-auto flex h-[56px] max-w-6xl items-center justify-between gap-2 px-3 sm:px-6 md:h-14 md:gap-4">
          <div className="flex min-w-0 flex-1 items-center gap-2.5 md:flex-initial">
            <button
              type="button"
              onClick={() => navigateTab("map")}
              className="hidden shrink-0 items-center gap-2 rounded-lg px-1 py-1 text-left md:inline-flex"
            >
              <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-[var(--accent-primary)] text-[var(--accent-primary-ink)]">
                <BookOpen className="h-4 w-4" aria-hidden="true" />
              </span>
              <span className="font-serif text-lg font-semibold tracking-tight">Curricula</span>
            </button>

            <label htmlFor="curriculum-switcher" className="sr-only">
              Active curriculum
            </label>
            <select
              id="curriculum-switcher"
              aria-label="Active curriculum"
              value={activeCurriculumId ?? ""}
              onChange={(e) => {
                if (e.target.value && e.target.value !== activeCurriculumId) {
                  void loadWorkspace(e.target.value);
                }
              }}
              className="field-input h-11 min-w-0 flex-1 truncate px-2.5 text-sm font-medium md:h-10 md:w-64 md:flex-initial"
            >
              {curricula.length === 0 ? (
                <option value="">No curricula yet</option>
              ) : (
                curricula.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.title}
                  </option>
                ))
              )}
            </select>
          </div>

          <nav aria-label="Primary navigation" className="hidden items-center gap-1 md:flex">
            {navItems.map((item) => {
              const Icon = item.icon;
              const isActive = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  aria-current={isActive ? "page" : undefined}
                  onClick={() => navigateTab(item.id)}
                  className={`inline-flex h-10 items-center gap-1.5 rounded-xl px-3.5 text-sm font-medium transition-colors ${
                    isActive
                      ? "bg-[var(--accent-primary-soft)] text-[var(--accent-primary)]"
                      : "text-[var(--ink-secondary)] hover:bg-[var(--bg-recessed)]"
                  }`}
                >
                  <Icon className="h-4 w-4" aria-hidden="true" />
                  <span>{item.label}</span>
                  {item.badge !== undefined ? (
                    <span className="ml-0.5 rounded-full bg-[var(--accent-ochre)] px-1.5 text-[11px] font-semibold text-white">
                      {item.badge}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </nav>

          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                setRegenerateTarget(null);
                setNewCurriculumOpen(true);
              }}
              aria-label="New curriculum"
              className="btn-primary h-11 min-h-[44px] min-w-[44px] px-2.5 text-xs sm:px-3.5 md:h-10 md:min-h-[40px]"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              <span className="hidden sm:inline">New</span>
            </button>
            <button
              type="button"
              onClick={() => setSettingsOpen(true)}
              aria-label="Open settings"
              className="btn-secondary h-11 min-h-[44px] w-11 p-0 text-[var(--ink-secondary)] md:h-10 md:min-h-[40px] md:w-10"
            >
              <Settings className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-6xl flex-1 px-3.5 pb-24 pt-5 sm:px-6 md:pb-12 md:pt-7">
        {loadingWorkspace && !workspace ? (
          <div className="paper-card flex items-center justify-center gap-2 rounded-2xl p-10 text-sm text-[var(--ink-muted)]">
            <Loader2
              className="h-4 w-4 animate-spin text-[var(--accent-primary)]"
              aria-hidden="true"
            />
            Loading curriculum...
          </div>
        ) : !workspace ? (
          <div className="paper-card mx-auto max-w-lg rounded-2xl p-8 text-center">
            <h1 className="font-serif text-2xl font-semibold">Start your first curriculum</h1>
            <p className="mt-2 text-sm text-[var(--ink-secondary)]">
              Enter any subject, paper, or learning goal to build a personalized prerequisite map.
            </p>
            <button
              type="button"
              onClick={() => {
                setRegenerateTarget(null);
                setNewCurriculumOpen(true);
              }}
              className="btn-primary mt-5 px-5 text-sm"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              New Curriculum
            </button>
          </div>
        ) : activeTab === "map" ? (
          <MapView
            workspace={workspace}
            canDeleteCurriculum={curricula.length > 1}
            onSkillUpdated={(skill, mis) => updateSkills([skill], mis)}
            onWorkspaceReset={handleWorkspaceReset}
            onRegenerateCurriculum={() => {
              setRegenerateTarget({
                curriculumId: workspace.curriculum.id,
                title: workspace.curriculum.title,
                goalPrompt: workspace.curriculum.goalPrompt,
                targetDepth: workspace.curriculum.targetDepth,
                assumedBackground: workspace.curriculum.assumedBackground,
                readingCount: workspace.readings.length,
              });
              setNewCurriculumOpen(true);
            }}
            onStartOverallTutor={() => {
              setTutorScope({ kind: "overall" });
              navigateTab("tutor");
            }}
            onOpenSkillTutor={(skillId) => {
              setTutorScope({ kind: "skill", skillId });
              navigateTab("tutor");
            }}
            onOpenSkillCards={(skillId) => {
              setCardsSkillFilter(skillId);
              navigateTab("cards");
            }}
            onDeleteCurriculum={handleDeleteCurriculum}
            onNotify={notify}
          />
        ) : activeTab === "tutor" ? (
          <TutorView
            curriculumId={workspace.curriculum.id}
            curriculumTitle={workspace.curriculum.title}
            goalPrompt={workspace.curriculum.goalPrompt}
            skills={workspace.skills}
            edges={workspace.edges}
            scope={tutorScope}
            proposedCardsById={proposedCardsById}
            onScopeChange={setTutorScope}
            onSkillUpdated={(skill, mis) => updateSkills([skill], mis)}
            onSkillsUpdated={updateSkills}
            onProposedCardCreated={handleProposedCreated}
            onProposedCardDecided={handleProposedDecided}
            onMakeCardFromSelection={(payload: SelectionCardPayload) =>
              setCardComposerRequest({
                kind: "selection",
                selectedText: payload.selectedText,
                contextMd: payload.contextMd,
                defaultSkillId: payload.skillId,
              })
            }
            onOpenSettings={() => setSettingsOpen(true)}
            onNotify={notify}
          />
        ) : activeTab === "cards" ? (
          <CardsView
            curriculumId={workspace.curriculum.id}
            skills={workspace.skills}
            initialSkillFilter={cardsSkillFilter}
            refreshVersion={cardsRefreshVersion}
            onClearInitialSkillFilter={() => setCardsSkillFilter(null)}
            onSkillUpdated={(skill) => updateSkills([skill])}
            onCardsSynced={syncCardsMetadata}
            onOpenNewCard={(defaultSkillId) =>
              setCardComposerRequest({ kind: "manual", defaultSkillId })
            }
            onEditCard={(card) => setCardComposerRequest({ kind: "edit", card })}
            onOpenSettings={() => setSettingsOpen(true)}
            onNotify={notify}
          />
        ) : (
          <PracticeView
            workspace={workspace}
            onReadingAdded={(reading: ReadingRecord) =>
              setWorkspace((prev) =>
                prev ? { ...prev, readings: [reading, ...prev.readings] } : prev,
              )
            }
            onQuizCreated={(quiz: ReadingQuizRecord) =>
              setWorkspace((prev) =>
                prev ? { ...prev, readingQuizzes: [quiz, ...prev.readingQuizzes] } : prev,
              )
            }
            onQuizGraded={(quiz, updatedSkills, mis) => {
              updateSkills(updatedSkills, mis);
              setWorkspace((prev) =>
                prev
                  ? {
                      ...prev,
                      readingQuizzes: [
                        quiz,
                        ...prev.readingQuizzes.filter((q) => q.id !== quiz.id),
                      ],
                    }
                  : prev,
              );
            }}
            onPracticeAdded={(item: PracticeItem) =>
              setWorkspace((prev) =>
                prev ? { ...prev, practiceItems: [item, ...prev.practiceItems] } : prev,
              )
            }
            onPracticeSubmitted={(sub: PracticeSubmission, updatedSkills, mis) => {
              updateSkills(updatedSkills, mis);
              setWorkspace((prev) =>
                prev ? { ...prev, practiceSubmissions: [sub, ...prev.practiceSubmissions] } : prev,
              );
            }}
            onMakeCardFromSelection={(payload: SelectionCardPayload) =>
              setCardComposerRequest({
                kind: "selection",
                selectedText: payload.selectedText,
                contextMd: payload.contextMd,
                defaultSkillId: payload.skillId,
              })
            }
            onOpenSettings={() => setSettingsOpen(true)}
            onNotify={notify}
          />
        )}
      </main>

      <nav
        aria-label="Mobile navigation"
        className="fixed inset-x-0 bottom-0 z-30 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)]/95 pb-safe backdrop-blur-md md:hidden"
      >
        <div className="grid grid-cols-4 px-1 pt-1">
          {navItems.map((item) => {
            const Icon = item.icon;
            const isActive = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                aria-current={isActive ? "page" : undefined}
                onClick={() => navigateTab(item.id)}
                className={`flex min-h-[48px] flex-col items-center justify-center gap-0.5 rounded-xl px-1 py-1.5 text-[11px] font-medium ${
                  isActive ? "text-[var(--accent-primary)]" : "text-[var(--ink-muted)]"
                }`}
              >
                <span className="relative">
                  <Icon className="h-5 w-5" aria-hidden="true" />
                  {item.badge !== undefined ? (
                    <span className="absolute -right-2.5 -top-1.5 min-w-[16px] rounded-full bg-[var(--accent-ochre)] px-1 text-center text-[10px] font-bold leading-4 text-white">
                      {item.badge}
                    </span>
                  ) : null}
                </span>
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>
      </nav>

      <SettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        preferences={preferences}
        configuredProviders={configuredProviders}
        keyHints={keyHints}
        user={user}
        authMode={authMode}
        onSaved={applyPreferencesResponse}
        onSignOut={handleSignOut}
        onNotify={notify}
      />

      <NewCurriculumModal
        open={newCurriculumOpen}
        onClose={() => {
          setNewCurriculumOpen(false);
          setRegenerateTarget(null);
        }}
        hasAnyApiKey={hasAnyApiKey}
        onOpenSettings={() => setSettingsOpen(true)}
        onCreated={handleCurriculumCreated}
        regenerateTarget={regenerateTarget}
        onRegenerated={handleCurriculumRegenerated}
        onNotify={notify}
      />

      {workspace ? (
        <CardComposerModal
          request={cardComposerRequest}
          curriculumId={workspace.curriculum.id}
          skills={workspace.skills}
          onClose={() => setCardComposerRequest(null)}
          onSaved={(savedCards, mode) => {
            if (mode === "created") {
              setWorkspace((prev) =>
                prev
                  ? {
                      ...prev,
                      cardCounts: {
                        ...prev.cardCounts,
                        total: prev.cardCounts.total + savedCards.length,
                        due: prev.cardCounts.due + savedCards.length,
                      },
                    }
                  : prev,
              );
            }
            setCardsRefreshVersion((prev) => prev + 1);
          }}
          onOpenSettings={() => setSettingsOpen(true)}
          onNotify={notify}
        />
      ) : null}
    </div>
  );
}
