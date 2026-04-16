import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { drizzle, type BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { schema } from "./schema";
import { runSeedIfNeeded } from "./seed";

export * from "./types";

export type AppDatabase = BetterSQLite3Database<typeof schema>;

type SqliteConnection = InstanceType<typeof Database>;

let sqlite: SqliteConnection | null = null;
let db: AppDatabase | null = null;
/** Electron userData directory (set in `initializeDatabase`). Used for uploads, etc. */
let userDataRoot: string | null = null;

export const getUserDataRoot = (): string => {
  if (!userDataRoot) {
    throw new Error("User data path is not initialized.");
  }
  return userDataRoot;
};

const readJournalEntryCount = (migrationsDir: string): number => {
  try {
    const raw = fs.readFileSync(path.join(migrationsDir, "meta", "_journal.json"), "utf8");
    const j = JSON.parse(raw) as { entries?: unknown[] };
    return Array.isArray(j.entries) ? j.entries.length : 0;
  } catch {
    return 0;
  }
};

/**
 * Prefer `server/migrations` when it has more applied migration tags than `dist-electron/migrations`,
 * so `npm run dev` does not run a stale copy that skips new SQL files before copy-migrations runs.
 */
const resolveMigrationsFolder = (): string => {
  const fromDist = path.join(__dirname, "../../../migrations");
  const fromSource = path.join(__dirname, "../../../../server/migrations");
  const journal = "meta/_journal.json";
  const distOk = fs.existsSync(path.join(fromDist, journal));
  const srcOk = fs.existsSync(path.join(fromSource, journal));
  if (distOk && srcOk) {
    const srcN = readJournalEntryCount(fromSource);
    const distN = readJournalEntryCount(fromDist);
    if (srcN > distN) {
      return fromSource;
    }
    return fromDist;
  }
  if (distOk) {
    return fromDist;
  }
  if (srcOk) {
    return fromSource;
  }
  return fromDist;
};

export const initializeDatabase = (userDataPath: string): AppDatabase => {
  if (db) {
    return db;
  }

  userDataRoot = userDataPath;

  const dbPath = path.join(userDataPath, "khaani-peeni.db");
  sqlite = new Database(dbPath);

  sqlite.pragma("journal_mode = WAL");
  sqlite.pragma("synchronous = NORMAL");
  sqlite.pragma("foreign_keys = ON");

  const drizzleDb = drizzle(sqlite, { schema });

  migrate(drizzleDb, { migrationsFolder: resolveMigrationsFolder() });

  runSeedIfNeeded(drizzleDb);

  db = drizzleDb;
  return db;
};

export const getSqlite = (): SqliteConnection => {
  if (!sqlite) {
    throw new Error("Database is not initialized.");
  }
  return sqlite;
};

export const getDb = (): AppDatabase => {
  if (!db) {
    throw new Error("Database is not initialized.");
  }
  return db;
};

/** True only after `initializeDatabase` succeeds (native better-sqlite3 loaded). */
export const isDatabaseReady = (): boolean => db !== null && sqlite !== null;
