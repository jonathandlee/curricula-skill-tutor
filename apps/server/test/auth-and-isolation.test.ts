import fs from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { createSession, SESSION_COOKIE_NAME, validateReturnTo } from "../src/auth/discord.js";
import { upsertUser } from "../src/db/repo.js";
import {
  createMockDiscordFetch,
  createTempDbPath,
  startLiveServer,
  type TestServerHarness,
} from "./helpers.js";

const servers: TestServerHarness[] = [];
const tempDirs: string[] = [];

afterEach(async () => {
  while (servers.length > 0) {
    await servers.pop()?.close();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

const DISCORD_ENV = {
  DISCORD_CLIENT_ID: "discord_client_123",
  DISCORD_CLIENT_SECRET: "discord_secret_456",
  PUBLIC_BASE_URL: "http://localhost:5173",
  SESSION_SECRET: "persistent-session-secret-0123456789abcdef",
};

describe("Auth, Persistent Logout Revocation (R15), Private Discord Lock & Isolation (R16)", () => {
  it("R15: revoked session from POST /api/auth/logout stays rejected after server & SQLite DB restart", async () => {
    const { tmpDir, dbPath } = createTempDbPath();
    tempDirs.push(tmpDir);

    const srv1 = await startLiveServer({ dbPath, envOverrides: DISCORD_ENV });
    upsertUser(
      srv1.db,
      { id: "111", username: "alice", displayName: "Alice", avatarUrl: null },
      new Date().toISOString(),
    );
    const { token } = createSession(srv1.config.sessionSecret, { id: "111", username: "alice" });
    const cookieHeader = `${SESSION_COOKIE_NAME}=${token}`;

    // Before logout: authenticated access works
    const okRes = await fetch(`${srv1.baseUrl}/api/curricula`, {
      headers: { Cookie: cookieHeader },
    });
    expect(okRes.status).toBe(200);

    // Logout revokes token in SQLite `revoked_sessions`
    const logoutRes = await fetch(`${srv1.baseUrl}/api/auth/logout`, {
      method: "POST",
      headers: { Cookie: cookieHeader },
    });
    expect(logoutRes.status).toBe(200);

    // Destroy server AND close SQLite handle completely
    await srv1.close();

    // Boot a brand-new server + DB connection on the exact same SQLite file
    const srv2 = await startLiveServer({ dbPath, envOverrides: DISCORD_ENV });
    servers.push(srv2);

    const replayRes = await fetch(`${srv2.baseUrl}/api/curricula`, {
      headers: { Cookie: cookieHeader },
    });
    expect(replayRes.status).toBe(401);
  });

  it("R16: enforces OAuth2 single-use state, allowlist on callback AND active sessions, guild lock, and 404 cross-user isolation", async () => {
    const { tmpDir, dbPath } = createTempDbPath();
    tempDirs.push(tmpDir);

    const srv = await startLiveServer({
      dbPath,
      envOverrides: {
        ...DISCORD_ENV,
        DISCORD_ALLOWED_USER_IDS: "111",
        DISCORD_REQUIRED_GUILD_ID: "guild_999",
      },
      discordFetch: createMockDiscordFetch({ id: "111", username: "alice", global_name: "Alice" }, [
        { id: "guild_999" },
      ]),
    });
    servers.push(srv);

    // 1. OAuth start sets HttpOnly state cookie and redirects to Discord
    const startRes = await fetch(`${srv.baseUrl}/api/auth/discord/start?return_to=/map`, {
      redirect: "manual",
    });
    expect(startRes.status).toBe(302);
    const authLocation = new URL(startRes.headers.get("location") ?? "");
    const stateNonce = authLocation.searchParams.get("state") ?? "";
    expect(stateNonce.length).toBeGreaterThan(10);
    const stateCookie = (startRes.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    expect(stateCookie).toContain("curricula_oauth_state=");

    // 2. Callback validates state + guild + allowlist, sets session cookie, redirects to /map
    const cbRes = await fetch(
      `${srv.baseUrl}/api/auth/discord/callback?code=mock_code&state=${encodeURIComponent(stateNonce)}`,
      { redirect: "manual", headers: { Cookie: stateCookie } },
    );
    expect(cbRes.status).toBe(302);
    expect(cbRes.headers.get("location")).toBe("/map");
    const aliceSessionCookie =
      (cbRes.headers.get("set-cookie") ?? "")
        .split(",")
        .map((s) => s.trim())
        .find((s) => s.startsWith(`${SESSION_COOKIE_NAME}=`))
        ?.split(";")[0] ?? "";
    expect(aliceSessionCookie).toContain(`${SESSION_COOKIE_NAME}=`);

    // 3. Replaying the same OAuth state fails immediately (single-use in SQLite oauth_states)
    const replayCb = await fetch(
      `${srv.baseUrl}/api/auth/discord/callback?code=mock_code&state=${encodeURIComponent(stateNonce)}`,
      { redirect: "manual", headers: { Cookie: stateCookie } },
    );
    expect(replayCb.status).toBe(400);

    // 4. Disallowed Discord user gets 403 on OAuth callback
    const srvBlocked = await startLiveServer({
      envOverrides: { ...DISCORD_ENV, DISCORD_ALLOWED_USER_IDS: "111" },
      discordFetch: createMockDiscordFetch({ id: "222", username: "bob" }),
    });
    servers.push(srvBlocked);
    const bStart = await fetch(`${srvBlocked.baseUrl}/api/auth/discord/start`, {
      redirect: "manual",
    });
    const bState = new URL(bStart.headers.get("location") ?? "").searchParams.get("state") ?? "";
    const bStateCookie = (bStart.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    const bCb = await fetch(
      `${srvBlocked.baseUrl}/api/auth/discord/callback?code=c&state=${encodeURIComponent(bState)}`,
      { redirect: "manual", headers: { Cookie: bStateCookie } },
    );
    expect(bCb.status).toBe(403);

    // 5. Previously minted session token for removed user ID is IMMEDIATELY rejected with 403 by middleware
    upsertUser(
      srv.db,
      { id: "222", username: "bob", displayName: "Bob", avatarUrl: null },
      new Date().toISOString(),
    );
    const { token: bobToken } = createSession(srv.config.sessionSecret, {
      id: "222",
      username: "bob",
    });
    const bobBlockedRes = await fetch(`${srv.baseUrl}/api/curricula`, {
      headers: { Cookie: `${SESSION_COOKIE_NAME}=${bobToken}` },
    });
    expect(bobBlockedRes.status).toBe(403);

    // 6. Strict per-user 404 isolation when both users are allowed
    const srvMulti = await startLiveServer({
      envOverrides: { ...DISCORD_ENV, DISCORD_ALLOWED_USER_IDS: "111,222" },
    });
    servers.push(srvMulti);
    const nowIso = new Date().toISOString();
    upsertUser(
      srvMulti.db,
      { id: "111", username: "alice", displayName: null, avatarUrl: null },
      nowIso,
    );
    upsertUser(
      srvMulti.db,
      { id: "222", username: "bob", displayName: null, avatarUrl: null },
      nowIso,
    );
    const aliceCookie = `${SESSION_COOKIE_NAME}=${createSession(srvMulti.config.sessionSecret, { id: "111", username: "alice" }).token}`;
    const bobCookie = `${SESSION_COOKIE_NAME}=${createSession(srvMulti.config.sessionSecret, { id: "222", username: "bob" }).token}`;

    const aliceCur = (await (
      await fetch(`${srvMulti.baseUrl}/api/curricula`, { headers: { Cookie: aliceCookie } })
    ).json()) as { curricula: Array<{ id: string }> };
    const aliceId = aliceCur.curricula[0]?.id ?? "";
    expect(aliceId).toMatch(/^cur_/);

    // Bob lists only his own curricula (zero overlap with Alice)
    const bobCur = (await (
      await fetch(`${srvMulti.baseUrl}/api/curricula`, { headers: { Cookie: bobCookie } })
    ).json()) as { curricula: Array<{ id: string }> };
    expect(bobCur.curricula.some((c) => c.id === aliceId)).toBe(false);

    // Direct access by Bob to Alice's curriculum returns 404 (never 403)
    expect(
      (
        await fetch(`${srvMulti.baseUrl}/api/curricula/${aliceId}`, {
          headers: { Cookie: bobCookie },
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await fetch(`${srvMulti.baseUrl}/api/curricula/${aliceId}`, {
          method: "DELETE",
          headers: { Cookie: bobCookie },
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await fetch(`${srvMulti.baseUrl}/api/curricula/${aliceId}/flashcards`, {
          headers: { Cookie: bobCookie },
        })
      ).status,
    ).toBe(404);

    // Legacy sync & profiles routes deleted (404)
    expect(
      (await fetch(`${srvMulti.baseUrl}/api/workspaces/demo/sync`, { method: "POST" })).status,
    ).toBe(404);
    expect((await fetch(`${srvMulti.baseUrl}/api/profiles`)).status).toBe(404);
  });

  it("local dev mode auto-authenticates as local_dev and seeds Mech Interp starter exactly once", async () => {
    const srv = await startLiveServer();
    servers.push(srv);

    const meRes = await fetch(`${srv.baseUrl}/api/auth/me`);
    const me = (await meRes.json()) as {
      authenticated: boolean;
      authMode: string;
      user: { id: string; username: string };
    };
    expect(me.authenticated).toBe(true);
    expect(me.authMode).toBe("local_dev");
    expect(me.user.id).toBe("local_dev");

    const first = (await (await fetch(`${srv.baseUrl}/api/curricula`)).json()) as {
      curricula: Array<{ id: string; title: string; skillCount: number }>;
    };
    const second = (await (await fetch(`${srv.baseUrl}/api/curricula`)).json()) as {
      curricula: Array<{ id: string; title: string; skillCount: number }>;
    };
    expect(first.curricula).toHaveLength(1);
    expect(first.curricula[0]?.title).toBe("Mechanistic Interpretability");
    expect(first.curricula[0]?.skillCount).toBe(7);
    expect(second.curricula).toHaveLength(1);
    expect(second.curricula[0]?.id).toBe(first.curricula[0]?.id);
  });

  it("R16: rejects Discord OAuth callback with 403 when user is not in DISCORD_REQUIRED_GUILD_ID", async () => {
    const srv = await startLiveServer({
      envOverrides: { ...DISCORD_ENV, DISCORD_REQUIRED_GUILD_ID: "guild_999" },
      discordFetch: createMockDiscordFetch({ id: "333", username: "outsider" }, [
        { id: "other_guild" },
      ]),
    });
    servers.push(srv);

    const startRes = await fetch(`${srv.baseUrl}/api/auth/discord/start`, { redirect: "manual" });
    const state = new URL(startRes.headers.get("location") ?? "").searchParams.get("state") ?? "";
    const stateCookie = (startRes.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    const cbRes = await fetch(
      `${srv.baseUrl}/api/auth/discord/callback?code=c&state=${encodeURIComponent(state)}`,
      { redirect: "manual", headers: { Cookie: stateCookie } },
    );
    expect(cbRes.status).toBe(403);
    expect(((await cbRes.json()) as { code: string }).code).toBe("DISCORD_GUILD_REQUIRED");
  });

  it("blocks ASCII tab/control-char/backslash open-redirect bypasses in OAuth return_to", async () => {
    for (const bad of [
      "/\t/evil.example",
      "/\n/evil.example",
      "/\r\n/evil.example",
      "/\x00/evil.example",
      "//evil.example",
      "/\\evil.example",
      "https://evil.example/phish",
      "javascript:alert(1)",
    ]) {
      expect(validateReturnTo(bad), `Expected "${bad}" to normalize to /`).toBe("/");
    }
    expect(validateReturnTo("/map?tab=1#top")).toBe("/map?tab=1#top");

    const srv = await startLiveServer({
      envOverrides: DISCORD_ENV,
      discordFetch: createMockDiscordFetch({ id: "111", username: "alice" }),
    });
    servers.push(srv);

    const startRes = await fetch(
      `${srv.baseUrl}/api/auth/discord/start?return_to=%2F%09%2Fevil.example`,
      { redirect: "manual" },
    );
    const state = new URL(startRes.headers.get("location") ?? "").searchParams.get("state") ?? "";
    const stateCookie = (startRes.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    const cbRes = await fetch(
      `${srv.baseUrl}/api/auth/discord/callback?code=ok&state=${encodeURIComponent(state)}`,
      { redirect: "manual", headers: { Cookie: stateCookie } },
    );
    expect(cbRes.status).toBe(302);
    expect(cbRes.headers.get("location")).toBe("/");
  });

  it("prefixes Discord OAuth state cleanly when DISCORD_STATE_PREFIX is configured", async () => {
    const srv = await startLiveServer({
      envOverrides: {
        ...DISCORD_ENV,
        DISCORD_STATE_PREFIX: "v2_",
      },
      discordFetch: createMockDiscordFetch({ id: "111", username: "alice" }),
    });
    servers.push(srv);

    const startRes = await fetch(`${srv.baseUrl}/api/auth/discord/start`, { redirect: "manual" });
    expect(startRes.status).toBe(302);
    const state = new URL(startRes.headers.get("location") ?? "").searchParams.get("state") ?? "";
    expect(state.startsWith("v2_")).toBe(true);
    const stateCookie = (startRes.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    const cbRes = await fetch(
      `${srv.baseUrl}/api/auth/discord/callback?code=ok&state=${encodeURIComponent(state)}`,
      { redirect: "manual", headers: { Cookie: stateCookie } },
    );
    expect(cbRes.status).toBe(302);
    expect(cbRes.headers.get("set-cookie")).toContain("curricula_session=");
  });
});
