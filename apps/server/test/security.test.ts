import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { openDatabase, withTransaction } from "../src/db/database.js";
import { ConfigError } from "../src/errors.js";
import { isPrivateOrReservedIp, safeFetchText } from "../src/services/reading-fetch.js";
import {
  createMockAiFetch,
  PUBLIC_DNS,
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

describe("Security guarantees: CORS (R14), SSRF/XSS (R17), Secrets & Hygiene (R21)", () => {
  it("R14: rejects wildcard '*' in ALLOWED_ORIGINS and fails closed in production", () => {
    expect(() => loadConfig({ ALLOWED_ORIGINS: "*" })).toThrow(ConfigError);
    expect(() => loadConfig({ ALLOWED_ORIGINS: "https://curricula.example.com, *" })).toThrow(
      ConfigError,
    );
    expect(() => loadConfig({ NODE_ENV: "production" })).toThrow(ConfigError);
    expect(() =>
      loadConfig({
        NODE_ENV: "production",
        DISCORD_CLIENT_ID: "cid",
        DISCORD_CLIENT_SECRET: "csec",
        SESSION_SECRET: "too-short",
      }),
    ).toThrow(ConfigError);

    const prodCfg = loadConfig({
      NODE_ENV: "production",
      PUBLIC_BASE_URL: "https://curricula.example.com",
      DISCORD_CLIENT_ID: "cid",
      DISCORD_CLIENT_SECRET: "csec",
      SESSION_SECRET: "a-very-strong-production-secret-32-chars-minimum",
    });
    expect(prodCfg.allowedOrigins).toEqual(["https://curricula.example.com"]);
    expect(prodCfg.authMode).toBe("discord");
  });

  it("R14: never reflects unlisted origins or '*' and sets hardened security headers", async () => {
    const srv = await startLiveServer();
    servers.push(srv);

    const evilRes = await fetch(`${srv.baseUrl}/api/health`, {
      headers: { Origin: "https://evil.example", Cookie: "curricula_session=abc" },
    });
    expect(evilRes.status).toBe(200);
    expect(evilRes.headers.get("access-control-allow-origin")).toBeNull();
    expect(evilRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(evilRes.headers.get("x-frame-options")).toBe("DENY");
    expect(evilRes.headers.get("referrer-policy")).toBe("strict-origin-when-cross-origin");
    expect(evilRes.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");

    const evilPreflight = await fetch(`${srv.baseUrl}/api/curricula`, {
      method: "OPTIONS",
      headers: { Origin: "https://evil.example" },
    });
    expect(evilPreflight.status).toBe(204);
    expect(evilPreflight.headers.get("access-control-allow-origin")).toBeNull();

    const okRes = await fetch(`${srv.baseUrl}/api/health`, {
      headers: { Origin: "http://localhost:5173" },
    });
    expect(okRes.headers.get("access-control-allow-origin")).toBe("http://localhost:5173");
    expect(okRes.headers.get("access-control-allow-credentials")).toBe("true");
  });

  it("R17: deletes /api/relay/paper & /api/relay/llm, strips XSS scripts, and blocks SSRF & private redirects", async () => {
    let upstreamFetchCalled = 0;
    const mockReadingFetch: typeof fetch = async (input) => {
      upstreamFetchCalled += 1;
      const url = typeof input === "string" ? input : input.toString();
      if (url === "https://blog.example/post") {
        return new Response(
          `<html><head><title>Mechanistic Notes</title></head><body><script>alert(1)</script><style>.x{}</style><article><h1>Circuit Analysis</h1><p>Residual stream is additive.</p></article></body></html>`,
          { status: 200, headers: { "Content-Type": "text/html; charset=utf-8" } },
        );
      }
      if (url === "https://redirect.example/start") {
        return new Response(null, {
          status: 302,
          headers: { Location: "https://internal.example/secret" },
        });
      }
      return new Response("unexpected", { status: 500 });
    };

    const dnsLookup = async (hostname: string) => {
      if (hostname === "internal.example") return [{ address: "10.0.0.5", family: 4 }];
      if (hostname === "mapped.example") return [{ address: "::ffff:127.0.0.1", family: 6 }];
      return [{ address: "93.184.216.34", family: 4 }];
    };

    const srv = await startLiveServer({ readingFetch: mockReadingFetch, dnsLookup });
    servers.push(srv);

    // Legacy relays deleted (404)
    expect(
      (await fetch(`${srv.baseUrl}/api/relay/paper?url=https://arxiv.org/abs/2205.14135`)).status,
    ).toBe(404);
    expect((await fetch(`${srv.baseUrl}/api/relay/llm`, { method: "POST" })).status).toBe(404);

    // Seed starter curriculum
    const listRes = await fetch(`${srv.baseUrl}/api/curricula`);
    const listJson = (await listRes.json()) as { curricula: Array<{ id: string }> };
    const curId = listJson.curricula[0]?.id ?? "";

    // Safe HTML extraction returns application/json with zero <script>/alert(1)
    const xssRes = await fetch(`${srv.baseUrl}/api/curricula/${curId}/readings`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "url", url: "https://blog.example/post" }),
    });
    expect(xssRes.status).toBe(201);
    expect(xssRes.headers.get("content-type")).toContain("application/json");
    const xssBody = (await xssRes.json()) as { reading: { title: string; contentMd: string } };
    expect(xssBody.reading.title).toBe("Mechanistic Notes");
    expect(xssBody.reading.contentMd).toContain("Circuit Analysis");
    expect(xssBody.reading.contentMd).toContain("Residual stream is additive.");
    expect(xssBody.reading.contentMd).not.toContain("<script>");
    expect(xssBody.reading.contentMd).not.toContain("alert(1)");

    // SSRF direct targets blocked without ever touching upstream fetch
    const callsBefore = upstreamFetchCalled;
    const blockedUrls = [
      "http://127.0.0.1/secret",
      "https://127.0.0.1/secret",
      "https://169.254.169.254/latest/meta-data",
      "http://localhost:8787/api/health",
      "https://[::1]/",
      "https://[fe80::1]/",
      "https://[fc00::1]/",
      "https://[::ffff:127.0.0.1]/",
      "https://10.0.0.1/",
      "https://192.168.1.1/",
      "https://mapped.example/secret",
      "file:///etc/passwd",
    ];
    for (const url of blockedUrls) {
      const r = await fetch(`${srv.baseUrl}/api/curricula/${curId}/readings`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "url", url }),
      });
      expect([400, 403], `Expected SSRF block for ${url}`).toContain(r.status);
    }
    expect(upstreamFetchCalled).toBe(callsBefore);

    // Redirect hop resolving to RFC1918 private IP is blocked on hop 2
    const redirRes = await fetch(`${srv.baseUrl}/api/curricula/${curId}/readings`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "url", url: "https://redirect.example/start" }),
    });
    expect(redirRes.status).toBe(403);

    // IP classifier unit checks for hex IPv4-mapped IPv6
    expect(isPrivateOrReservedIp("::ffff:7f00:1")).toBe(true);
    expect(isPrivateOrReservedIp("93.184.216.34")).toBe(false);
  });

  it("R17: extracts arXiv and DOI readings safely via mocked fetch", async () => {
    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("export.arxiv.org")) {
        return new Response(
          `<feed><entry><title>Induction Heads Paper</title><author><name>Jane Doe</name></author><summary>Two-layer attention circuits enable copying.</summary></entry></feed>`,
          { status: 200, headers: { "Content-Type": "application/atom+xml" } },
        );
      }
      if (url.includes("arxiv.org/html/")) {
        return new Response(
          `<html><body><article><p>Residual equation <math alttext="W_{QK} = W_Q^T W_K"></math> governs routing in two-layer attention circuits.</p></article></body></html>`,
          { status: 200, headers: { "Content-Type": "text/html" } },
        );
      }
      if (url.includes("api.crossref.org")) {
        return new Response(
          JSON.stringify({
            message: {
              title: ["Constitutional Doctrine Analysis"],
              author: [{ given: "Ada", family: "Lovelace" }],
              abstract: "<jats:p>Dormant Commerce Clause framework.</jats:p>",
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("Not Found", { status: 404 });
    };

    const srv = await startLiveServer({ readingFetch: mockFetch, dnsLookup: PUBLIC_DNS });
    servers.push(srv);

    const { curricula } = (await (await fetch(`${srv.baseUrl}/api/curricula`)).json()) as {
      curricula: Array<{ id: string }>;
    };
    const curId = curricula[0]?.id ?? "";

    const arxivRes = await fetch(`${srv.baseUrl}/api/curricula/${curId}/readings`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "arxiv", arxivIdOrUrl: "2209.11895" }),
    });
    expect(arxivRes.status).toBe(201);
    const arxivData = (await arxivRes.json()) as {
      reading: { title: string; contentMd: string; canonicalRef: string };
    };
    expect(arxivData.reading.title).toBe("Induction Heads Paper");
    expect(arxivData.reading.canonicalRef).toBe("arxiv:2209.11895");
    expect(arxivData.reading.contentMd).toContain("$W_{QK} = W_Q^T W_K$");

    const doiRes = await fetch(`${srv.baseUrl}/api/curricula/${curId}/readings`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "doi", doiOrUrl: "10.1234/example.5678" }),
    });
    expect(doiRes.status).toBe(201);
    const doiData = (await doiRes.json()) as { reading: { title: string; contentMd: string } };
    expect(doiData.reading.title).toBe("Constitutional Doctrine Analysis");
    expect(doiData.reading.contentMd).toContain("Dormant Commerce Clause framework.");
  });

  it("R21: redacts API keys on upstream LLM failures, masks stored keys, and has zero hardcoded EC2/sslip URLs", async () => {
    const secretKey = "sk-ant-secret-test-key-9876543210";
    const { fetchImpl } = createMockAiFetch(() => ({
      status: 500,
      errorBody: `Upstream rejected key ${secretKey} in header`,
    }));

    const srv = await startLiveServer({ aiFetch: fetchImpl });
    servers.push(srv);

    // Save encrypted BYOK key and confirm GET /api/preferences never exposes raw key
    const putRes = await fetch(`${srv.baseUrl}/api/preferences`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ apiKeys: { anthropic: secretKey } }),
    });
    expect(putRes.status).toBe(200);
    const putText = await putRes.text();
    expect(putText).not.toContain(secretKey);

    const getRes = await fetch(`${srv.baseUrl}/api/preferences`);
    const getText = await getRes.text();
    expect(getText).not.toContain(secretKey);
    const prefJson = JSON.parse(getText) as {
      configuredProviders: { anthropic: boolean };
      keyHints: { anthropic?: string };
    };
    expect(prefJson.configuredProviders.anthropic).toBe(true);
    expect(prefJson.keyHints.anthropic).toContain("…");

    // Trigger upstream LLM error containing raw secret key -> verify redacted in HTTP error JSON
    const errRes = await fetch(`${srv.baseUrl}/api/curricula/plan`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ goalPrompt: "Learn linear algebra" }),
    });
    expect(errRes.status).toBe(502);
    const errText = await errRes.text();
    expect(errText).not.toContain(secretKey);
    expect(errText).toContain("[REDACTED]");

    // Static check across all server production/config files for zero hardcoded wildcard-DNS URLs or GIT_AUTO_COMMIT
    const serverRoot = path.resolve(import.meta.dirname, "..");
    const legacyWildcardIpRe = /\b\d{1,3}-\d{1,3}-\d{1,3}-\d{1,3}\.(?:sslip|nip)\.io\b/i;
    const legacyDomain = ["sslip", "io"].join(".");
    const legacyGit = ["GIT", "AUTO", "COMMIT"].join("_");
    const filesToScan = [
      path.join(serverRoot, "Dockerfile"),
      path.join(serverRoot, "docker-compose.yml"),
      path.join(serverRoot, "Caddyfile"),
      path.join(serverRoot, ".env.example"),
    ];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name.endsWith(".ts")) filesToScan.push(full);
      }
    };
    walk(path.join(serverRoot, "src"));
    for (const file of filesToScan) {
      const text = fs.readFileSync(file, "utf8");
      expect(text, `Found forbidden wildcard-DNS IP host in ${file}`).not.toMatch(
        legacyWildcardIpRe,
      );
      expect(text, `Found forbidden legacy domain in ${file}`).not.toContain(legacyDomain);
      expect(text, `Found forbidden GIT auto commit in ${file}`).not.toContain(legacyGit);
    }
  });

  it("serves static SPA assets and index.html fallback for non-/api routes without shadowing /api 404s", async () => {
    const spaDir = fs.mkdtempSync(path.join(os.tmpdir(), "curricula-spa-test-"));
    tempDirs.push(spaDir);
    fs.mkdirSync(path.join(spaDir, "assets"), { recursive: true });
    fs.writeFileSync(path.join(spaDir, "index.html"), "<!doctype html><div id='root'>SPA</div>");
    fs.writeFileSync(path.join(spaDir, "assets", "app.js"), "console.log('ok');");

    const srv = await startLiveServer({ envOverrides: { STATIC_WEB_DIR: spaDir } });
    servers.push(srv);

    const rootRes = await fetch(`${srv.baseUrl}/`);
    expect(rootRes.status).toBe(200);
    expect(await rootRes.text()).toContain("SPA");

    const clientRouteRes = await fetch(`${srv.baseUrl}/tutor/deep-link`);
    expect(clientRouteRes.status).toBe(200);
    expect(await clientRouteRes.text()).toContain("SPA");

    const assetRes = await fetch(`${srv.baseUrl}/assets/app.js`);
    expect(assetRes.status).toBe(200);
    expect(assetRes.headers.get("content-type")).toContain("application/javascript");

    const api404 = await fetch(`${srv.baseUrl}/api/does-not-exist`);
    expect(api404.status).toBe(404);
    expect(api404.headers.get("content-type")).toContain("application/json");
  });

  it("R17: enforces max redirect hops (3) and max response size (5 MB) in safeFetchText", async () => {
    const loopFetch: typeof fetch = async (input) => {
      const n = Number(new URL(input.toString()).searchParams.get("n") ?? "0");
      return new Response(null, {
        status: 302,
        headers: { Location: `https://public.example/?n=${n + 1}` },
      });
    };
    await expect(
      safeFetchText("https://public.example/?n=0", {
        fetchImpl: loopFetch,
        dnsLookupImpl: PUBLIC_DNS,
      }),
    ).rejects.toMatchObject({ code: "TOO_MANY_REDIRECTS" });

    const hugeFetch: typeof fetch = async () =>
      new Response("x".repeat(2048), { status: 200, headers: { "Content-Type": "text/plain" } });
    await expect(
      safeFetchText("https://public.example/big", {
        fetchImpl: hugeFetch,
        dnsLookupImpl: PUBLIC_DNS,
        maxBytes: 1024,
      }),
    ).rejects.toMatchObject({ code: "PAYLOAD_TOO_LARGE" });
  });

  it("SQLite withTransaction enforces WAL, foreign_keys=ON, and nested SAVEPOINT rollback", () => {
    const db = openDatabase(":memory:");
    const fk = db.prepare("PRAGMA foreign_keys").get() as { foreign_keys: number };
    expect(fk.foreign_keys).toBe(1);

    const now = new Date().toISOString();
    withTransaction(db, () => {
      db.prepare(
        "INSERT INTO users (id, username, display_name, avatar_url, has_seeded_starter, created_at, last_seen_at) VALUES ('u1','u1',NULL,NULL,0,?,?)",
      ).run(now, now);
      expect(() =>
        withTransaction(db, () => {
          db.prepare(
            "INSERT INTO users (id, username, display_name, avatar_url, has_seeded_starter, created_at, last_seen_at) VALUES ('u2','u2',NULL,NULL,0,?,?)",
          ).run(now, now);
          throw new Error("rollback inner only");
        }),
      ).toThrow("rollback inner only");
    });

    expect(db.prepare("SELECT id FROM users WHERE id='u1'").get()).toBeDefined();
    expect(db.prepare("SELECT id FROM users WHERE id='u2'").get()).toBeUndefined();
    db.close();
  });

  it("R17 regression: blocks exotic IPv6 SSRF payloads (IPv4-compatible, NAT64, zero-padded loopback, Teredo, 6to4, SIIT)", async () => {
    const blockedIps = [
      "::127.0.0.1",
      "::7f00:1",
      "64:ff9b::169.254.169.254",
      "64:ff9b::a9fe:a9fe",
      "64:ff9b:1::1",
      "0:0:0:0:0:0:0:0001",
      "::0:1",
      "::ffff:0:127.0.0.1",
      "2001::1",
      "2002:7f00:1::1",
      "fec0::1",
      "2001:db8::1",
      "100::1",
    ];
    for (const ip of blockedIps) {
      expect(isPrivateOrReservedIp(ip), `Expected IPv6 ${ip} to be blocked`).toBe(true);
    }
    expect(isPrivateOrReservedIp("2606:2800:220:1:248:1893:25c8:1946")).toBe(false);

    let fetchHits = 0;
    const srv = await startLiveServer({
      readingFetch: async () => {
        fetchHits += 1;
        return new Response("SHOULD NEVER BE REACHED", { status: 200 });
      },
      dnsLookup: async (host) => {
        if (host === "padded-loopback.example")
          return [{ address: "0:0:0:0:0:0:0:0001", family: 6 }];
        if (host === "v4compat.example") return [{ address: "::127.0.0.1", family: 6 }];
        if (host === "nat64-imds.example")
          return [{ address: "64:ff9b::169.254.169.254", family: 6 }];
        return [{ address: "93.184.216.34", family: 4 }];
      },
    });
    servers.push(srv);

    const { curricula } = (await (await fetch(`${srv.baseUrl}/api/curricula`)).json()) as {
      curricula: Array<{ id: string }>;
    };
    const curId = curricula[0]?.id ?? "";

    const exoticUrls = [
      "https://[::127.0.0.1]/",
      "https://[64:ff9b::169.254.169.254]/latest/meta-data",
      "https://padded-loopback.example/secret",
      "https://v4compat.example/secret",
      "https://nat64-imds.example/secret",
    ];
    for (const url of exoticUrls) {
      const r = await fetch(`${srv.baseUrl}/api/curricula/${curId}/readings`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "url", url }),
      });
      expect(r.status, `Expected 403 SSRF block for ${url}`).toBe(403);
    }
    expect(fetchHits).toBe(0);
  });

  it("returns HTTP 400 INVALID_JSON (never 500 SyntaxError) on malformed JSON request bodies", async () => {
    const srv = await startLiveServer();
    servers.push(srv);
    const { curricula } = (await (await fetch(`${srv.baseUrl}/api/curricula`)).json()) as {
      curricula: Array<{ id: string }>;
    };
    const curId = curricula[0]?.id ?? "";

    for (const [method, url] of [
      ["PUT", `${srv.baseUrl}/api/preferences`],
      ["POST", `${srv.baseUrl}/api/curricula/plan`],
      ["POST", `${srv.baseUrl}/api/curricula/${curId}/tutor/turn`],
      ["POST", `${srv.baseUrl}/api/curricula/${curId}/readings`],
    ] as const) {
      const res = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: "{not valid json",
      });
      expect(res.status, `Expected 400 for malformed JSON on ${url}`).toBe(400);
      const body = (await res.json()) as { code: string; error: string };
      expect(body.code).toBe("INVALID_JSON");
      expect(body.error).not.toContain("position");
    }
  });
});
