import type {
  ByokVendor,
  CurriculumDetail,
  CurriculumSummary,
  DraftCurriculumPlan,
  DraftReading,
  Flashcard,
  FlashcardRating,
  MisconceptionRecord,
  ModelRoutingPreferences,
  OralCheckKind,
  OralCheckRecord,
  PracticeItem,
  PracticeItemKind,
  PracticeSubmission,
  ReadingQuizRecord,
  ReadingRecord,
  ReadingSourceInput,
  ResetFlashcardsMode,
  ReviewIntervalSet,
  SkillNode,
  TargetDepth,
  ThemePreference,
  TurnVerificationMeta,
  TutorMode,
  TutorScope,
  TutorThread,
  TutorTurn,
  UserPreferences,
  UserProfile,
} from "@curricula/core";

export type AuthMode = "discord" | "local_dev";

export interface AuthMeResponse {
  authenticated: boolean;
  authMode: AuthMode;
  user: UserProfile | null;
}

export interface PreferencesResponse {
  preferences: UserPreferences;
  configuredProviders: Record<ByokVendor, boolean>;
  keyHints: Partial<Record<ByokVendor, string>>;
}

export interface UpdatePreferencesBody {
  theme?: ThemePreference | undefined;
  routes?: Partial<ModelRoutingPreferences> | undefined;
  fsrsRetention?: number | undefined;
  dailyNewCards?: number | undefined;
  apiKeys?: Partial<Record<ByokVendor, string | null>> | undefined;
}

export interface CurriculumWorkspaceData extends CurriculumDetail {
  readingQuizzes: ReadingQuizRecord[];
  practiceSubmissions: PracticeSubmission[];
}

export interface TutorThreadResponse {
  thread: TutorThread;
  turns: TutorTurn[];
  activeMisconceptions: MisconceptionRecord[];
  skill: SkillNode | null;
}

export interface TutorTurnResponse {
  userTurn: TutorTurn | null;
  assistantTurn: TutorTurn;
  updatedSkill: SkillNode | null;
  proposedCard: Flashcard | null;
  verification: TurnVerificationMeta;
  activeMisconceptions?: MisconceptionRecord[] | undefined;
  costUsd: number;
}

export interface OralCheckListResponse {
  activeCheck: OralCheckRecord | null;
  history: OralCheckRecord[];
  suggestedKind: OralCheckKind;
}

export interface StartOralCheckResponse {
  check: OralCheckRecord;
  resumed: boolean;
  costUsd: number;
}

export interface AnswerOralCheckResponse {
  check: OralCheckRecord;
  completed: boolean;
  proposedCard: Flashcard | null;
  updatedSkills: SkillNode[];
  activeMisconceptions: MisconceptionRecord[];
  costUsd: number;
}

export interface FinishOralCheckResponse {
  check: OralCheckRecord;
  completed: true;
  updatedSkills: SkillNode[];
  activeMisconceptions: MisconceptionRecord[];
  costUsd: number;
}

export interface FlashcardsListResponse {
  proposed: Flashcard[];
  due: Flashcard[];
  all: Flashcard[];
  intervalsByCardId: Record<string, ReviewIntervalSet>;
}

export class ApiError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly details?: unknown;
  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

const enc = encodeURIComponent;

async function req<T>(path: string, method = "GET", body?: unknown): Promise<T> {
  const response = await fetch(path, {
    method,
    credentials: "include",
    ...(body !== undefined
      ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }
      : {}),
  });
  const text = await response.text();
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text) as unknown;
    } catch {
      parsed = null;
    }
  }
  if (!response.ok) {
    const obj = parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
    const msg =
      typeof obj?.error === "string" && obj.error.trim()
        ? obj.error
        : `Request failed (${response.status})`;
    throw new ApiError(
      response.status,
      typeof obj?.code === "string" ? obj.code : "REQUEST_FAILED",
      msg,
      obj?.details,
    );
  }
  return parsed as T;
}

const normalizeWs = (raw: CurriculumWorkspaceData): CurriculumWorkspaceData => ({
  ...raw,
  readingQuizzes: Array.isArray(raw.readingQuizzes) ? raw.readingQuizzes : [],
  practiceSubmissions: Array.isArray(raw.practiceSubmissions) ? raw.practiceSubmissions : [],
});

const scopeQs = (scope: TutorScope) =>
  scope.kind === "overall" ? "scope=overall" : `scope=skill&skillId=${enc(scope.skillId)}`;

export const api = {
  getHealth: () =>
    req<{ ok: boolean; version: string; db: string; authMode: AuthMode }>("/api/health"),
  getAuthMe: () => req<AuthMeResponse>("/api/auth/me"),
  logout: () => req<{ ok: boolean }>("/api/auth/logout", "POST"),
  discordLoginUrl: (returnTo = "/") => `/api/auth/discord/start?return_to=${enc(returnTo)}`,

  getPreferences: () => req<PreferencesResponse>("/api/preferences"),
  updatePreferences: (body: UpdatePreferencesBody) =>
    req<PreferencesResponse>("/api/preferences", "PUT", body),

  listCurricula: () => req<{ curricula: CurriculumSummary[] }>("/api/curricula"),
  planCurriculum: (body: {
    goalPrompt: string;
    sourceText?: string | undefined;
    sourceUrl?: string | undefined;
    background?: string[] | undefined;
    targetDepth?: TargetDepth | undefined;
  }) =>
    req<{ plan: DraftCurriculumPlan; extractedReading: DraftReading | null; costUsd: number }>(
      "/api/curricula/plan",
      "POST",
      body,
    ),
  createCurriculum: async (body: {
    plan: DraftCurriculumPlan;
    initialReading?: DraftReading | null | undefined;
  }) => normalizeWs(await req<CurriculumWorkspaceData>("/api/curricula", "POST", body)),
  getCurriculum: async (id: string) =>
    normalizeWs(await req<CurriculumWorkspaceData>(`/api/curricula/${enc(id)}`)),
  resetCurriculum: async (id: string, body: { flashcardsMode: ResetFlashcardsMode }) =>
    normalizeWs(
      await req<CurriculumWorkspaceData>(`/api/curricula/${enc(id)}/reset`, "POST", body),
    ),
  regenerateCurriculum: async (
    id: string,
    body: {
      plan: DraftCurriculumPlan;
      initialReading?: DraftReading | null | undefined;
      keepReadings?: boolean | undefined;
    },
  ) =>
    normalizeWs(
      await req<CurriculumWorkspaceData>(`/api/curricula/${enc(id)}/regenerate`, "POST", body),
    ),
  deleteCurriculum: (id: string) => req<{ ok: boolean }>(`/api/curricula/${enc(id)}`, "DELETE"),
  patchSkill: (
    cid: string,
    skillId: string,
    body: { claimedKnown?: boolean | undefined; resolveMisconceptionId?: string | undefined },
  ) =>
    req<{ skill: SkillNode; misconceptions: MisconceptionRecord[] }>(
      `/api/curricula/${enc(cid)}/skills/${enc(skillId)}`,
      "PATCH",
      body,
    ),
  resetSkill: async (cid: string, skillId: string, body: { flashcardsMode: ResetFlashcardsMode }) =>
    normalizeWs(
      await req<CurriculumWorkspaceData>(
        `/api/curricula/${enc(cid)}/skills/${enc(skillId)}/reset`,
        "POST",
        body,
      ),
    ),

  getTutorThread: (cid: string, scope: TutorScope) =>
    req<TutorThreadResponse>(`/api/curricula/${enc(cid)}/tutor/thread?${scopeQs(scope)}`),
  sendTutorTurn: (
    cid: string,
    body: { scope: TutorScope; mode: TutorMode; message: string | null },
  ) => req<TutorTurnResponse>(`/api/curricula/${enc(cid)}/tutor/turn`, "POST", body),
  resetTutorThread: (cid: string, scope: TutorScope) =>
    req<{ ok: boolean }>(`/api/curricula/${enc(cid)}/tutor/thread?${scopeQs(scope)}`, "DELETE"),

  listOralChecks: (cid: string, scope: TutorScope) =>
    req<OralCheckListResponse>(`/api/curricula/${enc(cid)}/oral-checks?${scopeQs(scope)}`),
  startOralCheck: (
    cid: string,
    body: {
      scope: TutorScope;
      totalQuestions?: number | undefined;
      restart?: boolean | undefined;
      checkKind?: OralCheckKind | undefined;
    },
  ) => req<StartOralCheckResponse>(`/api/curricula/${enc(cid)}/oral-checks/start`, "POST", body),
  answerOralCheck: (cid: string, checkId: string, answer: string) =>
    req<AnswerOralCheckResponse>(
      `/api/curricula/${enc(cid)}/oral-checks/${enc(checkId)}/answer`,
      "POST",
      { answer },
    ),
  finishOralCheck: (cid: string, checkId: string) =>
    req<FinishOralCheckResponse>(
      `/api/curricula/${enc(cid)}/oral-checks/${enc(checkId)}/finish`,
      "POST",
    ),
  cancelOralCheck: (cid: string, checkId: string) =>
    req<{ ok: boolean }>(`/api/curricula/${enc(cid)}/oral-checks/${enc(checkId)}`, "DELETE"),

  listFlashcards: (cid: string, skillId?: string) =>
    req<FlashcardsListResponse>(
      `/api/curricula/${enc(cid)}/flashcards${skillId ? `?skillId=${enc(skillId)}` : ""}`,
    ),
  createFlashcard: (
    cid: string,
    body: {
      skillId: string;
      cardType: "basic" | "cloze";
      frontMd: string;
      backMd: string;
      explanationMd?: string | null | undefined;
    },
  ) =>
    req<{ card: Flashcard; cards: Flashcard[] }>(
      `/api/curricula/${enc(cid)}/flashcards`,
      "POST",
      body,
    ),
  draftFlashcardFromSelection: (
    cid: string,
    body: {
      selectedText: string;
      contextMd?: string | undefined;
      skillId?: string | undefined;
      preferredCardType?: "basic" | "cloze" | undefined;
    },
  ) =>
    req<{
      draft: {
        skillId: string;
        cardType: "basic" | "cloze";
        frontMd: string;
        backMd: string;
        explanationMd: string | null;
      };
      provider: ByokVendor;
      model: string;
      costUsd: number;
    }>(`/api/curricula/${enc(cid)}/flashcards/draft`, "POST", body),
  generateFlashcards: (
    cid: string,
    body: { skillIds?: string[] | undefined; countPerSkill?: number | undefined },
  ) =>
    req<{ cards: Flashcard[]; costUsd: number }>(
      `/api/curricula/${enc(cid)}/flashcards/generate`,
      "POST",
      body,
    ),
  patchFlashcard: (
    cid: string,
    cardId: string,
    body: {
      status?: "active" | "suspended" | "archived" | undefined;
      skillId?: string | undefined;
      frontMd?: string | undefined;
      backMd?: string | undefined;
      explanationMd?: string | null | undefined;
    },
  ) =>
    req<{ card: Flashcard }>(`/api/curricula/${enc(cid)}/flashcards/${enc(cardId)}`, "PATCH", body),
  reviewFlashcard: (cid: string, cardId: string, rating: FlashcardRating) =>
    req<{ card: Flashcard; updatedSkill: SkillNode; nextIntervals: ReviewIntervalSet }>(
      `/api/curricula/${enc(cid)}/flashcards/${enc(cardId)}/review`,
      "POST",
      { rating },
    ),

  createReading: (cid: string, body: ReadingSourceInput & { skillIds?: string[] | undefined }) =>
    req<{ reading: ReadingRecord }>(`/api/curricula/${enc(cid)}/readings`, "POST", body),
  generateReadingQuiz: (cid: string, readingId: string, questionCount = 4) =>
    req<{ quiz: ReadingQuizRecord; costUsd: number }>(
      `/api/curricula/${enc(cid)}/readings/${enc(readingId)}/quiz`,
      "POST",
      { questionCount },
    ),
  gradeReadingQuiz: (
    cid: string,
    readingId: string,
    body: { quizId: string; answers: Record<string, string> },
  ) =>
    req<{
      quiz: ReadingQuizRecord;
      updatedSkills: SkillNode[];
      activeMisconceptions?: MisconceptionRecord[] | undefined;
      costUsd: number;
    }>(`/api/curricula/${enc(cid)}/readings/${enc(readingId)}/quiz/grade`, "POST", body),

  generatePractice: (
    cid: string,
    body: { itemKind: PracticeItemKind; skillIds?: string[] | undefined },
  ) =>
    req<{ item: PracticeItem; costUsd: number }>(
      `/api/curricula/${enc(cid)}/practice/generate`,
      "POST",
      body,
    ),
  submitPractice: (cid: string, itemId: string, submissionText: string) =>
    req<{
      submission: PracticeSubmission;
      updatedSkills: SkillNode[];
      activeMisconceptions?: MisconceptionRecord[] | undefined;
      costUsd: number;
    }>(`/api/curricula/${enc(cid)}/practice/${enc(itemId)}/submit`, "POST", { submissionText }),
  practiceExportUrl: (cid: string, itemId: string) =>
    `/api/curricula/${enc(cid)}/practice/${enc(itemId)}/export.ipynb`,
};
