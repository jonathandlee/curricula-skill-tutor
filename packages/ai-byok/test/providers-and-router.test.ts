import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  AnthropicAdapter,
  buildCompactSchemaHint,
  buildDefaultModelRoutes,
  COMPACT_SCHEMA_HINT_MAX_CHARS,
  createAiRouter,
  createProviderAdapter,
  estimateCostUsd,
  extractJsonFromText,
  GeminiAdapter,
  getModelPricing,
  isCrossModelPair,
  MissingApiKeyError,
  MODEL_CATALOG,
  migrateModelId,
  migrateModelRoutingPreferences,
  normalizeChatMessages,
  OpenRouterAdapter,
  PracticeItemDraftSchema,
  ProviderHttpError,
  resolveRoleRoute,
  StructuredOutputError,
  TurnEvaluationSchema,
  UnsupportedProviderError,
} from "../src/index.js";

const PROBLEMATIC_MESSAGES = [
  { role: "assistant" as const, content: "Q1: What is the residual stream?" },
  { role: "user" as const, content: "It is the shared highway." },
  { role: "user" as const, content: "Now explain direct logit attribution." },
];

describe("R11: Role alternation normalization, adaptive-thinking safeguards & compact schemas", () => {
  it("normalizes [assistant, user, user] and empty messages into strict user-first alternating turns", () => {
    const normalized = normalizeChatMessages([
      { role: "assistant", content: "   " },
      ...PROBLEMATIC_MESSAGES,
    ]);
    expect(normalized.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
    expect(normalized[2]?.content).toBe(
      "It is the shared highway.\n\nNow explain direct logit attribution.",
    );

    const empty = normalizeChatMessages([{ role: "user", content: "   " }]);
    expect(empty).toHaveLength(1);
    expect(empty[0]?.role).toBe("user");
  });

  it("GeminiAdapter fixes [model, user, user], uses x-goog-api-key, filters thoughts, and counts thoughtsTokenCount", async () => {
    let capturedUrl = "";
    let capturedHeaders: Record<string, string> = {};
    let capturedBody: Record<string, unknown> = {};

    const adapter = new GeminiAdapter({
      apiKey: "AIzaSyTestSecretKey1234567890",
      fetchImpl: async (input, init) => {
        capturedUrl = String(input);
        capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
        capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    { text: "internal reasoning should be dropped", thought: true },
                    { text: "Visible answer" },
                  ],
                },
                finishReason: "STOP",
              },
            ],
            usageMetadata: {
              promptTokenCount: 100,
              cachedContentTokenCount: 20,
              candidatesTokenCount: 40,
              thoughtsTokenCount: 60,
            },
          }),
          { status: 200 },
        );
      },
    });

    const res = await adapter.complete({
      model: "gemini-4-neon",
      system: "Be concise.",
      messages: PROBLEMATIC_MESSAGES,
      maxTokens: 512,
    });

    expect(capturedUrl).not.toContain("AIzaSy");
    expect(capturedHeaders["x-goog-api-key"]).toBe("AIzaSyTestSecretKey1234567890");
    const contents = capturedBody.contents as Array<{ role: string }>;
    expect(contents.map((c) => c.role)).toEqual(["user", "model", "user"]);
    const genCfg = capturedBody.generationConfig as { maxOutputTokens: number };
    expect(genCfg.maxOutputTokens).toBeGreaterThanOrEqual(2048);
    expect(res.text).toBe("Visible answer");
    expect(res.usage).toEqual({
      input_tokens: 100,
      cached_input_tokens: 20,
      output_tokens: 100, // 40 candidates + 60 thoughts
    });
  });

  it("AnthropicAdapter normalizes roles, enforces max_tokens >= 2048, and ignores thinking blocks", async () => {
    let capturedBody: Record<string, unknown> = {};

    const adapter = new AnthropicAdapter({
      apiKey: "sk-ant-test-secret-key",
      fetchImpl: async (_input, init) => {
        capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return new Response(
          JSON.stringify({
            content: [
              { type: "thinking", text: "hidden thought" },
              { type: "redacted_thinking", text: "redacted" },
              { type: "text", text: "Clean response" },
            ],
            stop_reason: "end_turn",
            usage: {
              input_tokens: 50,
              cache_read_input_tokens: 30,
              cache_creation_input_tokens: 20,
              output_tokens: 45,
            },
          }),
          { status: 200 },
        );
      },
    });

    const res = await adapter.complete({
      model: "claude-opus-5-5",
      system: "Tutor system.",
      messages: PROBLEMATIC_MESSAGES,
      maxTokens: 400,
    });

    const msgs = capturedBody.messages as Array<{ role: string }>;
    expect(msgs.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
    expect(capturedBody.max_tokens).toBeGreaterThanOrEqual(2048);
    expect(res.text).toBe("Clean response");
    expect(res.usage).toEqual({
      input_tokens: 100,
      cached_input_tokens: 30,
      output_tokens: 45,
    });
  });

  it("OpenRouterAdapter normalizes roles and falls back cleanly on HTTP 400 response_format rejection", async () => {
    const sentBodies: Array<Record<string, unknown>> = [];
    let callNum = 0;

    const adapter = new OpenRouterAdapter({
      apiKey: "sk-or-v1-test-key",
      fetchImpl: async (_input, init) => {
        callNum += 1;
        sentBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        if (callNum === 1) {
          return new Response("response_format json_object unsupported", { status: 400 });
        }
        return new Response(
          JSON.stringify({
            model: "anthropic/claude-sonnet-5.5",
            choices: [{ message: { content: '{"ok":true}' }, finish_reason: "stop" }],
            usage: {
              prompt_tokens: 80,
              completion_tokens: 20,
              prompt_tokens_details: { cached_tokens: 10 },
            },
          }),
          { status: 200 },
        );
      },
    });

    const res = await adapter.complete({
      model: "anthropic/claude-sonnet-5.5",
      system: "Return JSON.",
      messages: PROBLEMATIC_MESSAGES,
      jsonMode: true,
    });

    expect(callNum).toBe(2);
    expect(sentBodies[0]?.response_format).toEqual({ type: "json_object" });
    expect(sentBodies[1]?.response_format).toBeUndefined();
    const msgs = sentBodies[0]?.messages as Array<{ role: string }>;
    expect(msgs.map((m) => m.role)).toEqual(["system", "user", "assistant", "user"]);
    expect(res.usage.cached_input_tokens).toBe(10);
  });

  it("never dumps 7KB raw JSON Schema into system prompts (uses Gemini responseJsonSchema & compact <=1200-char hint)", async () => {
    const complexHint = buildCompactSchemaHint(PracticeItemDraftSchema);
    expect(complexHint.length).toBeLessThanOrEqual(COMPACT_SCHEMA_HINT_MAX_CHARS);
    expect(buildCompactSchemaHint(TurnEvaluationSchema).length).toBeLessThanOrEqual(
      COMPACT_SCHEMA_HINT_MAX_CHARS,
    );

    let geminiCaptured: Record<string, unknown> = {};
    const geminiRouter = createAiRouter({
      apiKeys: { gemini: "AIzaSyTestKey1234567890" },
      fetchImpl: async (_url, init) => {
        geminiCaptured = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        itemKind: "exercise",
                        format: "computational",
                        title: "Logit Lens",
                        promptMd: "Implement logit lens.",
                        skillIds: ["sk_1"],
                        rubric: [
                          {
                            id: "c1",
                            title: "Correctness",
                            description: "Matches ref",
                            weight: 0.5,
                          },
                          { id: "c2", title: "Clarity", description: "Clean code", weight: 0.5 },
                        ],
                        starterCode: "def logit_lens(): pass",
                        colabCells: null,
                        estimatedMinutes: 25,
                      }),
                    },
                  ],
                },
              },
            ],
            usageMetadata: { promptTokenCount: 200, candidatesTokenCount: 150 },
          }),
          { status: 200 },
        );
      },
    });

    await geminiRouter.generateStructured({
      role: "generator",
      schema: PracticeItemDraftSchema,
      schemaName: "practice_item",
      system: "Generate a practice item.",
      messages: [{ role: "user", content: "Make an exercise." }],
    });

    const sysInstruction = geminiCaptured.systemInstruction as { parts: Array<{ text: string }> };
    const sysText = sysInstruction.parts.map((p) => p.text).join("\n");
    expect(sysText.length).toBeLessThan(300);
    expect(sysText).not.toContain('"$schema"');
    const genCfg = geminiCaptured.generationConfig as {
      responseMimeType?: string;
      responseJsonSchema?: Record<string, unknown>;
    };
    expect(genCfg.responseMimeType).toBe("application/json");
    expect(genCfg.responseJsonSchema).toBeDefined();
    expect(genCfg.responseJsonSchema?.$schema).toBeUndefined();

    // Verify Anthropic compact hint + Zod repair retry
    let anthropicCalls = 0;
    let anthropicSysLength = 0;
    const anthropicRouter = createAiRouter({
      apiKeys: { anthropic: "sk-ant-test-key" },
      fetchImpl: async (_url, init) => {
        anthropicCalls += 1;
        const body = JSON.parse(String(init?.body)) as {
          system: Array<{ text: string }>;
        };
        anthropicSysLength = body.system.map((s) => s.text).join("\n").length;
        const text =
          anthropicCalls === 1
            ? '{"itemKind":"exercise"}' // invalid (missing fields) -> triggers repair retry
            : JSON.stringify({
                itemKind: "exercise",
                format: "written_analysis",
                title: "Brief",
                promptMd: "Analyze the case.",
                skillIds: ["sk_1"],
                rubric: [
                  { id: "c1", title: "Issue", description: "Spots issue", weight: 0.5 },
                  { id: "c2", title: "Rule", description: "States rule", weight: 0.5 },
                ],
                starterCode: null,
                colabCells: null,
                estimatedMinutes: 20,
              });
        return new Response(
          JSON.stringify({
            content: [{ type: "text", text }],
            usage: { input_tokens: 150, output_tokens: 90 },
          }),
          { status: 200 },
        );
      },
    });

    const repaired = await anthropicRouter.generateStructured({
      role: "generator",
      schema: PracticeItemDraftSchema,
      schemaName: "practice_item",
      system: "Generate a practice item.",
      messages: [{ role: "user", content: "Make a brief." }],
    });

    expect(anthropicCalls).toBe(2);
    expect(repaired.attempts).toBe(2);
    expect(anthropicSysLength).toBeLessThan(1500);
  });

  it("redacts API keys in ProviderHttpError messages", () => {
    const err = new ProviderHttpError(
      "anthropic",
      401,
      "Invalid key sk-ant-api03-SECRETVALUE12345 and Bearer eyJhbGciOiJIUzI1NiJ9",
    );
    expect(err.message).not.toContain("SECRETVALUE12345");
    expect(err.message).not.toContain("eyJhbGciOiJIUzI1NiJ9");
    expect(err.message).toContain("[REDACTED]");
  });
});

describe("R12: Cross-model routing, saved preferences, fallbacks, catalog & pricing", () => {
  it("defaults to cross-model Critic for Anthropic+Gemini and single OpenRouter key, with graceful single-direct-key fallback", () => {
    const dual = buildDefaultModelRoutes({
      anthropic: "sk-ant-1",
      gemini: "AIzaSy-1",
    });
    expect(dual.tutor).toEqual({ provider: "anthropic", model: "claude-sonnet-5-5" });
    expect(dual.critic).toEqual({ provider: "gemini", model: "gemini-4-neon" });
    expect(isCrossModelPair(dual.tutor, dual.critic)).toBe(true);

    const openrouterOnly = buildDefaultModelRoutes({ openrouter: "sk-or-v1-1" });
    expect(openrouterOnly.tutor).toEqual({
      provider: "openrouter",
      model: "anthropic/claude-sonnet-5.5",
    });
    expect(openrouterOnly.critic).toEqual({
      provider: "openrouter",
      model: "google/gemini-4-neon",
    });
    expect(isCrossModelPair(openrouterOnly.tutor, openrouterOnly.critic)).toBe(true);

    const anthropicOnly = buildDefaultModelRoutes({ anthropic: "sk-ant-1" });
    expect(anthropicOnly.tutor.provider).toBe("anthropic");
    expect(anthropicOnly.critic.provider).toBe("anthropic");
    expect(isCrossModelPair(anthropicOnly.tutor, anthropicOnly.critic)).toBe(false);

    const geminiOnly = buildDefaultModelRoutes({ gemini: "AIzaSy-1" });
    expect(geminiOnly.tutor.provider).toBe("gemini");
    expect(geminiOnly.critic.provider).toBe("gemini");
    expect(isCrossModelPair(geminiOnly.tutor, geminiOnly.critic)).toBe(false);
  });

  it("respects saved role preferences, falls back cleanly when key is missing, and rejects openai", () => {
    const resolved = resolveRoleRoute(
      "critic",
      { anthropic: "sk-ant-1", gemini: "AIzaSy-1" },
      {
        tutor: { provider: "anthropic", model: "claude-sonnet-5-5" },
        critic: { provider: "gemini", model: "gemini-4-carbon" },
      },
    );
    expect(resolved.provider).toBe("gemini");
    expect(resolved.model).toBe("gemini-4-carbon");
    expect(resolved.fallbackApplied).toBe(false);

    // Preferred gemini critic without gemini key -> graceful fallback to anthropic
    const fallback = resolveRoleRoute(
      "critic",
      { anthropic: "sk-ant-1" },
      { critic: { provider: "gemini", model: "gemini-4-neon" } },
    );
    expect(fallback.provider).toBe("anthropic");
    expect(fallback.fallbackApplied).toBe(true);

    // Reject openai everywhere
    expect(() => resolveRoleRoute("tutor", { openai: "sk-openai-123" })).toThrow(
      UnsupportedProviderError,
    );
    expect(() =>
      resolveRoleRoute(
        "tutor",
        { anthropic: "sk-ant-1" },
        { tutor: { provider: "openai" as unknown as "anthropic", model: "gpt-4o" } },
      ),
    ).toThrow(UnsupportedProviderError);
    expect(() => createProviderAdapter("openai", "sk-openai-123")).toThrow(
      UnsupportedProviderError,
    );
    expect(() => resolveRoleRoute("tutor", {})).toThrow(MissingApiKeyError);
  });

  it("preserves Dec 2026 model catalog, migrates retired model IDs, and estimates cached pricing", () => {
    expect(MODEL_CATALOG.anthropic.map((m) => m.id)).toEqual([
      "claude-haiku-5-5",
      "claude-sonnet-5-5",
      "claude-opus-5-5",
      "claude-fable-5-2",
    ]);
    expect(MODEL_CATALOG.gemini.map((m) => m.id)).toEqual([
      "gemini-3.5-flash-lite",
      "gemini-3.8-flash",
      "gemini-4-hydrogen",
      "gemini-4-neon",
      "gemini-4-carbon",
    ]);
    expect(migrateModelId("anthropic", "claude-sonnet-4-5-20250929")).toBe("claude-sonnet-5-5");
    expect(migrateModelId("openrouter", "anthropic/claude-sonnet-4-5")).toBe(
      "anthropic/claude-sonnet-5.5",
    );
    expect(migrateModelId("gemini", "models/gemini-2.5-pro")).toBe("gemini-4-neon");

    const pricing = getModelPricing("openrouter", "anthropic/claude-sonnet-5.5");
    expect(pricing.inputPer1M).toBe(2.0);
    const cost = estimateCostUsd("anthropic", "claude-sonnet-5-5", {
      input_tokens: 1_000_000,
      cached_input_tokens: 500_000,
      output_tokens: 100_000,
    });
    // 0.5M * $2 + 0.5M * $0.1 + 0.1M * $10 = $1 + $0.05 + $1 = $2.05
    expect(cost).toBe(2.05);

    const migrated = migrateModelRoutingPreferences({
      tutor: { provider: "anthropic", model: "claude-sonnet-4-5" },
      critic: { provider: "gemini", model: "gemini-2.5-pro" },
      generator: { provider: "openrouter", model: "anthropic/claude-haiku-4-5" },
    });
    expect(migrated).toEqual({
      tutor: { provider: "anthropic", model: "claude-sonnet-5-5" },
      critic: { provider: "gemini", model: "gemini-4-neon" },
      generator: { provider: "openrouter", model: "anthropic/claude-haiku-5.5" },
    });
  });

  it("extractJsonFromText handles fenced/prose JSON and generateStructured throws StructuredOutputError after retries", async () => {
    expect(extractJsonFromText('Here you go:\n```json\n{"a":1,"b":"ok"}\n```')).toBe(
      '{"a":1,"b":"ok"}',
    );
    expect(extractJsonFromText('Prefix text {"nested":{"x":[1,2]}} trailing')).toBe(
      '{"nested":{"x":[1,2]}}',
    );

    const failingRouter = createAiRouter({
      apiKeys: { anthropic: "sk-ant-test" },
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            content: [{ type: "text", text: "not json at all" }],
            usage: { input_tokens: 50, output_tokens: 10 },
          }),
          { status: 200 },
        ),
    });

    await expect(
      failingRouter.generateStructured({
        role: "generator",
        schema: z.object({ ok: z.boolean() }),
        schemaName: "simple",
        messages: [{ role: "user", content: "Return JSON" }],
        maxRetries: 1,
      }),
    ).rejects.toThrow(StructuredOutputError);
  });
});
