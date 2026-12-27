import { pathToFileURL } from "node:url";
import { serve } from "@hono/node-server";
import { createApp, SERVER_VERSION } from "./app.js";
import { loadConfig } from "./config.js";
import { openDatabase } from "./db/database.js";

export { type CreateAppOptions, createApp, SERVER_VERSION } from "./app.js";
export { type AuthMode, loadConfig, type ServerConfig } from "./config.js";
export { openDatabase, withTransaction } from "./db/database.js";
export { AppError, ConfigError, redactSecrets } from "./errors.js";

function isDirectEntrypoint(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  return import.meta.url === pathToFileURL(entry).href;
}

if (isDirectEntrypoint()) {
  const config = loadConfig();
  const db = openDatabase(config.dbPath);
  const app = createApp({ db, config });

  const server = serve({
    fetch: app.fetch,
    hostname: config.host,
    port: config.port,
  });

  console.log(
    `[curricula-server v${SERVER_VERSION}] listening on http://${config.host}:${config.port} (auth=${config.authMode}, db=${config.dbPath}${config.staticWebDir ? `, spa=${config.staticWebDir}` : ""})`,
  );

  const shutdown = (): void => {
    server.close(() => {
      try {
        db.close();
      } catch {
        // Ignore close errors on shutdown
      }
      process.exit(0);
    });
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}
