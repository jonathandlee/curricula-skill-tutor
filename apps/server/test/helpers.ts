import fs from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { FetchLike } from "@curricula/ai-byok";
import { serve } from "@hono/node-server";
import { type CreateAppOptions, createApp } from "../src/app.js";
import type { DiscordFetchFn } from "../src/auth/discord.js";
import { loadConfig, type ServerConfig } from "../src/config.js";
import { openDatabase } from "../src/db/database.js";
import type { DnsLookupFn } from "../src/services/reading-fetch.js";

export interface RecordedAiCall {
  url: string;
  provider: "anthropic" | "gemini" | "openrouter";
  model: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

export interface TestServerHarness {
  baseUrl: string;
  dbPath: string;
  tmpDir: string;
  db: DatabaseSync;
  config: ServerConfig;
  close: () => Promise<void>;
}

export function createTempDbPath(): { tmpDir: string; dbPath: string } {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "curricula-server-test-"));
  return { tmpDir, dbPath: path.join(tmpDir, "curricula.db") };
}

export function createTestConfig(
  dbPath: string,
  overrides: Record<string, string | undefined> = {},
): ServerConfig {
  return loadConfig({
    NODE_ENV: "test",
    PORT: "0",
    HOST: "127.0.0.1",
    DB_PATH: dbPath,
    DATA_DIR: path.dirname(dbPath),
    STATIC_WEB_DIR: "",
    SESSION_SECRET: "test-session-secret-0123456789abcdef0123456789",
    ...overrides,
  });
}

export async function startLiveServer(
  options: {
    dbPath?: string;
    envOverrides?: Record<string, string | undefined>;
    aiFetch?: FetchLike;
    readingFetch?: typeof fetch;
    dnsLookup?: DnsLookupFn;
    discordFetch?: DiscordFetchFn;
    now?: () => Date;
  } = {},
): Promise<TestServerHarness> {
  const createdTemp = !options.dbPath;
  const { tmpDir, dbPath } = options.dbPath
    ? { tmpDir: path.dirname(options.dbPath), dbPath: options.dbPath }
    : createTempDbPath();

  const config = createTestConfig(dbPath, options.envOverrides);
  const db = openDatabase(dbPath);
  const appOptions: CreateAppOptions = {
    db,
    config,
    aiFetch: options.aiFetch,
    readingFetch: options.readingFetch,
    dnsLookup: options.dnsLookup,
    discordFetch: options.discordFetch,
    now: options.now,
  };
  const app = createApp(appOptions);

  const server = serve({
    fetch: app.fetch,
    hostname: "127.0.0.1",
    port: 0,
  });

  await new Promise<void>((resolve) => {
    if (server.listening) resolve();
    else server.once("listening", () => resolve());
  });
  const addr = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  return {
    baseUrl,
    dbPath,
    tmpDir,
    db,
    config,
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      try {
        db.close();
      } catch {
        // Already closed
      }
      if (createdTemp) {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    },
  };
}

/** Builds a mock `FetchLike` responding cleanly in Anthropic, Gemini, and OpenRouter wire formats. */
export function createMockAiFetch(
  responder: (
    call: RecordedAiCall,
    index: number,
  ) => { status?: number; text?: string; errorBody?: string },
): { fetchImpl: FetchLike; calls: RecordedAiCall[] } {
  const calls: RecordedAiCall[] = [];
  const fetchImpl: FetchLike = async (input, init) => {
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const rawHeaders = new Headers(init?.headers);
    const headers: Record<string, string> = {};
    rawHeaders.forEach((v, k) => {
      headers[k.toLowerCase()] = v;
    });
    const body =
      typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : {};

    let provider: RecordedAiCall["provider"] = "anthropic";
    let model = typeof body.model === "string" ? body.model : "";
    if (url.includes("generativelanguage.googleapis.com")) {
      provider = "gemini";
      model = url.match(/\/models\/([^:?/]+):/)?.[1] ?? "";
    } else if (url.includes("openrouter.ai")) {
      provider = "openrouter";
    }

    const call: RecordedAiCall = { url, provider, model, headers, body };
    const idx = calls.length;
    calls.push(call);
    const reply = responder(call, idx);
    const status = reply.status ?? 200;

    if (status >= 400) {
      return new Response(reply.errorBody ?? JSON.stringify({ error: "Upstream failure" }), {
        status,
        headers: { "Content-Type": "application/json" },
      });
    }

    const text = reply.text ?? "{}";
    if (provider === "anthropic") {
      return new Response(
        JSON.stringify({
          content: [{ type: "text", text }],
          stop_reason: "end_turn",
          usage: { input_tokens: 120, output_tokens: 60 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (provider === "gemini") {
      return new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text }] }, finishReason: "STOP" }],
          usageMetadata: { promptTokenCount: 110, candidatesTokenCount: 55 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    return new Response(
      JSON.stringify({
        choices: [{ message: { content: text }, finish_reason: "stop" }],
        usage: { prompt_tokens: 100, completion_tokens: 50 },
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  };
  return { fetchImpl, calls };
}

export function createMockDiscordFetch(
  user: { id: string; username: string; global_name?: string | null; avatar?: string | null },
  guilds: Array<{ id: string }> = [],
): DiscordFetchFn {
  return async (input) => {
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (url.endsWith("/oauth2/token")) {
      return new Response(JSON.stringify({ access_token: "discord_tok_mock" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (url.endsWith("/users/@me")) {
      return new Response(JSON.stringify(user), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (url.endsWith("/users/@me/guilds")) {
      return new Response(JSON.stringify(guilds), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    return new Response("Not Found", { status: 404 });
  };
}

export const PUBLIC_DNS: DnsLookupFn = async () => [{ address: "93.184.216.34", family: 4 }];
