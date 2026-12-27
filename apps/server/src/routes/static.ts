import fs from "node:fs";
import path from "node:path";
import type { Hono } from "hono";
import type { AppEnv } from "../auth/middleware.js";

const MIME_BY_EXT: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
  ".txt": "text/plain; charset=utf-8",
};

function resolveSafeStaticFile(rootDir: string, reqPath: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(reqPath);
  } catch {
    return null;
  }
  const normalized = decoded.replace(/^\/+/, "");
  const candidate = path.resolve(rootDir, normalized);
  const rootPrefix = rootDir.endsWith(path.sep) ? rootDir : `${rootDir}${path.sep}`;
  if (candidate !== rootDir && !candidate.startsWith(rootPrefix)) return null;
  return candidate;
}

/** Mounts static SPA serving with safe path resolution and index.html fallback for non-/api GETs. */
export function mountStaticWebSpa(app: Hono<AppEnv>, staticDir: string): void {
  const rootDir = path.resolve(staticDir);
  const indexFile = path.join(rootDir, "index.html");
  if (!fs.existsSync(indexFile)) return;

  app.get("*", (c, next) => {
    if (c.req.path === "/api" || c.req.path.startsWith("/api/")) {
      return next();
    }

    const reqPath = c.req.path === "/" ? "/index.html" : c.req.path;
    const candidate = resolveSafeStaticFile(rootDir, reqPath);
    if (candidate && fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      const ext = path.extname(candidate).toLowerCase();
      const mime = MIME_BY_EXT[ext] ?? "application/octet-stream";
      const isHashedAsset = reqPath.startsWith("/assets/");
      const cacheControl =
        reqPath === "/sw.js" || ext === ".html"
          ? "no-cache"
          : isHashedAsset
            ? "public, max-age=31536000, immutable"
            : "public, max-age=3600";
      const data = fs.readFileSync(candidate);
      return c.body(data, 200, {
        "Content-Type": mime,
        "Cache-Control": cacheControl,
      });
    }

    // SPA client-side route fallback (do not intercept missing asset extensions)
    if (path.extname(reqPath)) {
      return c.text("Not Found", 404);
    }
    const html = fs.readFileSync(indexFile);
    return c.body(html, 200, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-cache",
    });
  });
}
