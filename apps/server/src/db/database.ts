import fs from "node:fs";
import path from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { NotFoundError } from "../errors.js";
import { applySchema } from "./schema.js";

const txDepthByDb = new WeakMap<DatabaseSync, number>();

/** Opens Node 22 built-in `node:sqlite` DB with mandatory WAL, FK, and timeout PRAGMAs. */
export function openDatabase(dbPath: string): DatabaseSync {
  if (dbPath !== ":memory:") fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec(
    "PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;",
  );
  applySchema(db);
  return db;
}

/** Executes `fn` atomically using `BEGIN IMMEDIATE` at depth 0 and nested `SAVEPOINT sp_N`. */
export function withTransaction<T>(db: DatabaseSync, fn: () => T): T {
  const depth = txDepthByDb.get(db) ?? 0;
  const start = depth === 0 ? "BEGIN IMMEDIATE" : `SAVEPOINT sp_${depth}`;
  const commit = depth === 0 ? "COMMIT" : `RELEASE SAVEPOINT sp_${depth}`;
  const rollback =
    depth === 0 ? "ROLLBACK" : `ROLLBACK TO SAVEPOINT sp_${depth}; RELEASE SAVEPOINT sp_${depth}`;
  db.exec(start);
  txDepthByDb.set(db, depth + 1);
  try {
    const result = fn();
    db.exec(commit);
    return result;
  } catch (err) {
    try {
      db.exec(rollback);
    } catch {
      // Ignore rollback failure
    }
    throw err;
  } finally {
    txDepthByDb.set(db, depth);
  }
}

export const normalizeRow = <T extends object>(row: unknown): T | null =>
  row !== null && row !== undefined && typeof row === "object"
    ? ({ ...(row as Record<string, unknown>) } as T)
    : null;

export const queryOne = <T extends object>(
  db: DatabaseSync,
  sql: string,
  ...p: SQLInputValue[]
): T | null => normalizeRow<T>(db.prepare(sql).get(...p));

export const queryAll = <T extends object>(
  db: DatabaseSync,
  sql: string,
  ...p: SQLInputValue[]
): T[] =>
  db
    .prepare(sql)
    .all(...p)
    .map((r) => ({ ...(r as Record<string, unknown>) }) as T);

export const execSql = (db: DatabaseSync, sql: string, ...p: SQLInputValue[]) =>
  db.prepare(sql).run(...p);

const toCamel = (k: string): string => k.replace(/_([a-z])/g, (_, ch: string) => ch.toUpperCase());
const toSnake = (k: string): string => k.replace(/[A-Z]/g, (ch) => `_${ch.toLowerCase()}`);

export interface EntityCodec {
  json?: Readonly<Record<string, unknown>>;
  bools?: readonly string[];
}

export function hydrateEntity<T>(raw: Record<string, unknown>, codec: EntityCodec = {}): T {
  const out: Record<string, unknown> = {};
  const boolCols = new Set((codec.bools ?? []).map(toSnake));
  const jsonCols = new Map(
    Object.entries(codec.json ?? {}).map(([c, d]) => [`${toSnake(c)}_json`, [c, d] as const]),
  );
  for (const [k, v] of Object.entries(raw)) {
    const js = jsonCols.get(k);
    if (js) {
      try {
        out[js[0]] = typeof v === "string" && v ? JSON.parse(v) : js[1];
      } catch {
        out[js[0]] = js[1];
      }
    } else {
      out[toCamel(k)] = boolCols.has(k) ? v === 1 : v;
    }
  }
  return out as T;
}

export function insertEntity(
  db: DatabaseSync,
  table: string,
  entity: object,
  codec: EntityCodec = {},
): void {
  const jsonSet = new Set(Object.keys(codec.json ?? {}));
  const boolSet = new Set(codec.bools ?? []);
  const cols: string[] = [];
  const vals: SQLInputValue[] = [];
  for (const [k, v] of Object.entries(entity as Record<string, unknown>)) {
    if (v === undefined) continue;
    cols.push(jsonSet.has(k) ? `${toSnake(k)}_json` : toSnake(k));
    vals.push(
      jsonSet.has(k)
        ? v === null
          ? null
          : JSON.stringify(v)
        : boolSet.has(k)
          ? v
            ? 1
            : 0
          : (v as SQLInputValue),
    );
  }
  execSql(
    db,
    `INSERT INTO ${table} (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`,
    ...vals,
  );
}

export const selectEntities = <T>(
  db: DatabaseSync,
  sql: string,
  codec: EntityCodec,
  ...p: SQLInputValue[]
): T[] => queryAll<Record<string, unknown>>(db, sql, ...p).map((r) => hydrateEntity<T>(r, codec));

export function selectEntityOrThrow<T>(
  db: DatabaseSync,
  sql: string,
  codec: EntityCodec,
  msg: string,
  ...p: SQLInputValue[]
): T {
  const row = queryOne<Record<string, unknown>>(db, sql, ...p);
  if (!row) throw new NotFoundError(msg);
  return hydrateEntity<T>(row, codec);
}
