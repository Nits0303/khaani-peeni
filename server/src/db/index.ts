import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import Database from "better-sqlite3";
import { drizzle, type BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { repairInfrastructureSchemaIfNeeded } from "./repair-infrastructure-schema";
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

const migrationSqlFilesMatch = (dir: string, count: number): boolean => {
  if (count <= 0) {
    return false;
  }
  try {
    const j = JSON.parse(fs.readFileSync(path.join(dir, "meta", "_journal.json"), "utf8")) as {
      entries?: { tag?: string }[];
    };
    const tags = Array.isArray(j.entries) ? j.entries.map((e) => e.tag).filter(Boolean) as string[] : [];
    if (tags.length !== count) {
      return false;
    }
    for (const tag of tags) {
      if (!fs.existsSync(path.join(dir, `${tag}.sql`))) {
        return false;
      }
    }
    return true;
  } catch {
    return false;
  }
};

/**
 * Prefer `server/migrations` when it has more applied migration tags than `dist-electron/migrations`,
 * so `npm run dev` does not run a stale copy that skips new SQL files before copy-migrations runs.
 * Also prefer source when journal counts match but dist is missing SQL files (stale copy-migrations).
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
    if (srcN === distN && !migrationSqlFilesMatch(fromDist, distN) && migrationSqlFilesMatch(fromSource, srcN)) {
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

const tableColumnNames = (database: InstanceType<typeof Database>, table: string): Set<string> => {
  const cols = database.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  return new Set(cols.map((c) => c.name));
};

const sqliteIndexExists = (database: InstanceType<typeof Database>, name: string): boolean =>
  database.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = ?`).get(name) !== undefined;

/**
 * Sprint 21 — idempotent canvas/FK columns + grid backfill. Kept out of 0013 SQL so a half-applied
 * migration (or a retry after a failed transaction edge case) never hits "duplicate column".
 */
const ensureSprint21InfrastructureSqlite = (database: InstanceType<typeof Database>): void => {
  const floorsExists = database
    .prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'floors'`)
    .get();
  if (!floorsExists) {
    return;
  }

  const rt = tableColumnNames(database, "restaurant_tables");
  if (!rt.has("floor_id")) {
    database.exec(`ALTER TABLE restaurant_tables ADD COLUMN floor_id integer REFERENCES floors(id)`);
  }
  if (!rt.has("section_id")) {
    database.exec(`ALTER TABLE restaurant_tables ADD COLUMN section_id integer REFERENCES sections(id)`);
  }
  if (!rt.has("canvas_x")) {
    database.exec(`ALTER TABLE restaurant_tables ADD COLUMN canvas_x real DEFAULT 100`);
  }
  if (!rt.has("canvas_y")) {
    database.exec(`ALTER TABLE restaurant_tables ADD COLUMN canvas_y real DEFAULT 100`);
  }
  if (!rt.has("shape")) {
    database.exec(`ALTER TABLE restaurant_tables ADD COLUMN shape text DEFAULT 'square'`);
  }
  if (!rt.has("canvas_width")) {
    database.exec(`ALTER TABLE restaurant_tables ADD COLUMN canvas_width real DEFAULT 120`);
  }
  if (!rt.has("canvas_height")) {
    database.exec(`ALTER TABLE restaurant_tables ADD COLUMN canvas_height real DEFAULT 120`);
  }
  if (!rt.has("seat_count")) {
    database.exec(`ALTER TABLE restaurant_tables ADD COLUMN seat_count integer DEFAULT 4`);
  }

  if (!sqliteIndexExists(database, "idx_tables_floor_section")) {
    database.exec(`CREATE INDEX idx_tables_floor_section ON restaurant_tables (floor_id, section_id)`);
  }

  database.exec(`
    UPDATE restaurant_tables SET
      floor_id = (SELECT id FROM floors WHERE name = 'Main Floor' LIMIT 1),
      section_id = (
        SELECT s.id FROM sections AS s
        INNER JOIN floors AS f ON s.floor_id = f.id
        WHERE f.name = 'Main Floor' AND s.name = 'General'
        LIMIT 1
      ),
      canvas_x = 100 + (
        (SELECT COUNT(*) FROM restaurant_tables AS t2 WHERE t2.id < restaurant_tables.id) % 5
      ) * 140,
      canvas_y = 100 + (
        (SELECT COUNT(*) FROM restaurant_tables AS t2 WHERE t2.id < restaurant_tables.id) / 5
      ) * 140,
      shape = 'square',
      canvas_width = 120,
      canvas_height = 120,
      seat_count = COALESCE(seats, 4)
    WHERE floor_id IS NULL
  `);

  const orderCols = tableColumnNames(database, "orders");
  if (!orderCols.has("banquet_booking_id")) {
    database.exec(`ALTER TABLE orders ADD COLUMN banquet_booking_id integer REFERENCES banquet_bookings(id)`);
  }
};

/** Sprint 20 — align DB with schema if a migration file was missing from dist at startup. */
const ensureOrdersFoodReadyNotifiedAtColumn = (database: InstanceType<typeof Database>): void => {
  const cols = database.prepare(`PRAGMA table_info(orders)`).all() as { name: string }[];
  if (cols.some((c) => c.name === "food_ready_notified_at")) {
    return;
  }
  database.exec(`ALTER TABLE orders ADD COLUMN food_ready_notified_at text`);
};

/** Per-item food-ready (Cooked) — column added to order_items to track per-line cooked state. */
const ensureOrderItemsFoodReadyNotifiedAtColumn = (database: InstanceType<typeof Database>): void => {
  const cols = database.prepare(`PRAGMA table_info(order_items)`).all() as { name: string }[];
  if (cols.some((c) => c.name === "food_ready_notified_at")) {
    return;
  }
  database.exec(`ALTER TABLE order_items ADD COLUMN food_ready_notified_at text`);
};

/** Sprint 27 follow-up — ensure `kot_batches.kitchen_started_at` exists on older
 *  DBs so the per-batch "Mark in process" UI works without a fresh migration run.
 *  Backfills any batch whose order is currently IN_PROCESS so live workflows
 *  don't regress when this code first runs against an existing DB. */
const ensureKotBatchKitchenStartedColumn = (database: InstanceType<typeof Database>): void => {
  const cols = tableColumnNames(database, "kot_batches");
  if (cols.size === 0) {
    return;
  }
  if (!cols.has("kitchen_started_at")) {
    database.exec(`ALTER TABLE kot_batches ADD COLUMN kitchen_started_at text`);
    database.exec(`
      UPDATE kot_batches
      SET kitchen_started_at = (datetime('now'))
      WHERE kitchen_started_at IS NULL
        AND EXISTS (
          SELECT 1 FROM orders o WHERE o.id = kot_batches.order_id AND o.status = 'IN_PROCESS'
        )
    `);
  }
};

/**
 * Sprint 29 — post-migration guard: `kitchen_config`, new `kitchens` shape (no `mode` column),
 * station group tables, KOT columns, and seeds for branches missing a Main Kitchen.
 * If `kitchens.mode` still exists, the DB is on Sprint 28 schema — run migrations first.
 */
const ensureSprint29KitchenInfrastructure = (database: InstanceType<typeof Database>): void => {
  const hasBranches = database
    .prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'branches'`)
    .get();
  if (!hasBranches) {
    return;
  }

  const kitchenCols = tableColumnNames(database, "kitchens");
  if (kitchenCols.has("mode")) {
    return;
  }

  database.exec(`
    CREATE TABLE IF NOT EXISTS kitchen_config (
      id integer PRIMARY KEY AUTOINCREMENT NOT NULL,
      branch_id text NOT NULL UNIQUE,
      routing_mode text DEFAULT 'SINGULAR' NOT NULL,
      updated_at text NOT NULL DEFAULT (datetime('now'))
    );
    CREATE UNIQUE INDEX IF NOT EXISTS kitchen_config_branch_unique ON kitchen_config (branch_id);

    CREATE TABLE IF NOT EXISTS station_groups (
      id integer PRIMARY KEY AUTOINCREMENT NOT NULL,
      branch_id text NOT NULL,
      name text NOT NULL,
      routing_strategy text DEFAULT 'MANUAL' NOT NULL,
      round_robin_last_kitchen_id integer,
      is_active integer DEFAULT 1 NOT NULL,
      created_at text NOT NULL DEFAULT (datetime('now')),
      updated_at text NOT NULL DEFAULT (datetime('now'))
    );
    CREATE UNIQUE INDEX IF NOT EXISTS station_groups_branch_name_unique ON station_groups (branch_id, name);
    CREATE INDEX IF NOT EXISTS idx_station_groups_branch ON station_groups (branch_id, is_active);

    CREATE TABLE IF NOT EXISTS station_group_members (
      id integer PRIMARY KEY AUTOINCREMENT NOT NULL,
      group_id integer NOT NULL,
      kitchen_id integer NOT NULL,
      sort_order integer DEFAULT 0 NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS station_group_members_group_kitchen_unique ON station_group_members (group_id, kitchen_id);
    CREATE INDEX IF NOT EXISTS idx_sgm_group ON station_group_members (group_id);
    CREATE INDEX IF NOT EXISTS idx_sgm_kitchen ON station_group_members (kitchen_id);

    CREATE TABLE IF NOT EXISTS kot_item_redistributions (
      id integer PRIMARY KEY AUTOINCREMENT NOT NULL,
      kot_batch_item_id integer NOT NULL,
      from_kitchen_id integer NOT NULL,
      to_kitchen_id integer NOT NULL,
      redistributed_by integer NOT NULL,
      redistributed_at text NOT NULL,
      branch_id text NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_redistributions_batch_item ON kot_item_redistributions (kot_batch_item_id);
  `);

  const addCol = (table: string, col: string, ddl: string): void => {
    const cols = tableColumnNames(database, table);
    if (cols.size > 0 && !cols.has(col)) {
      database.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
    }
  };
  addCol("items", "station_group_id", "station_group_id integer");
  addCol("kot_batches", "original_kitchen_id", "original_kitchen_id integer");
  addCol("kot_batch_items", "current_kitchen_id", "current_kitchen_id integer");
  addCol("kot_batch_items", "cooked_at", "cooked_at text");

  database.exec(`
    INSERT INTO kitchen_config (branch_id, routing_mode, updated_at)
    SELECT b.id, 'SINGULAR', datetime('now')
    FROM branches b
    WHERE NOT EXISTS (SELECT 1 FROM kitchen_config c WHERE c.branch_id = b.id);
  `);

  const kc = tableColumnNames(database, "kitchens");
  if (kc.size === 0) {
    return;
  }

  database.exec(`
    INSERT INTO kitchens (branch_id, name, floor_id, is_active, is_main, deactivated_by_mode_switch, created_at, updated_at)
    SELECT b.id, 'Main Kitchen',
      COALESCE(
        (SELECT f.id FROM floors f WHERE f.branch_id = b.id AND f.is_default = 1 ORDER BY f.id ASC LIMIT 1),
        (SELECT MIN(f2.id) FROM floors f2 WHERE f2.branch_id = b.id)
      ),
      1, 1, 0, datetime('now'), datetime('now')
    FROM branches b
    WHERE NOT EXISTS (SELECT 1 FROM kitchens k WHERE k.branch_id = b.id)
      AND EXISTS (SELECT 1 FROM floors f3 WHERE f3.branch_id = b.id);
  `);

  database.exec(`
    UPDATE kot_batches
    SET kitchen_id = (
      SELECT k.id FROM kitchens k
      WHERE k.branch_id = kot_batches.branch_id AND k.is_main = 1
      ORDER BY k.id ASC LIMIT 1
    )
    WHERE kitchen_id IS NULL;
    UPDATE kot_batches
    SET kitchen_id = (
      SELECT k.id FROM kitchens k
      WHERE k.branch_id = kot_batches.branch_id
      ORDER BY k.id ASC LIMIT 1
    )
    WHERE kitchen_id IS NULL;
  `);

  const rolesCols = tableColumnNames(database, "roles");
  if (rolesCols.has("role_key")) {
    database.exec(`
      UPDATE users
      SET kitchen_id = (
        SELECT k.id FROM kitchens k
        WHERE k.branch_id = users.branch_id
        ORDER BY k.id ASC LIMIT 1
      )
      WHERE kitchen_id IS NULL
        AND branch_id IS NOT NULL
        AND EXISTS (
          SELECT 1 FROM roles r
          WHERE r.id = users.role_id AND r.role_key = 'KITCHEN_STAFF'
        );
      INSERT INTO role_permissions (role_id, branch_id, permission, granted)
      SELECT r.id, r.branch_id, 'CAN_MANAGE_KITCHENS', 1
      FROM roles r
      WHERE r.role_key IN ('ADMIN', 'MANAGER')
        AND NOT EXISTS (
          SELECT 1 FROM role_permissions rp
          WHERE rp.role_id = r.id AND rp.permission = 'CAN_MANAGE_KITCHENS'
        );
      INSERT INTO role_permissions (role_id, branch_id, permission, granted)
      SELECT r.id, r.branch_id, 'CAN_REDISTRIBUTE_KOT', 1
      FROM roles r
      WHERE r.role_key IN ('ADMIN', 'MANAGER')
        AND NOT EXISTS (
          SELECT 1 FROM role_permissions rp
          WHERE rp.role_id = r.id AND rp.permission = 'CAN_REDISTRIBUTE_KOT'
        );
    `);
  }
};

/** Sprint 26 — ensure `merged_tables` is branch-scoped on older DBs and the supporting
 *  indexes exist. The migration runner usually handles this; this guard makes startup
 *  resilient if a dev DB predates the migrations folder. */
const ensureMergedTablesBranchColumn = (database: InstanceType<typeof Database>): void => {
  const cols = database.prepare(`PRAGMA table_info(merged_tables)`).all() as { name: string }[];
  if (cols.length === 0) {
    // merged_tables itself hasn't been created yet; the migration runner will handle it.
    return;
  }
  if (!cols.some((c) => c.name === "branch_id")) {
    database.exec(`ALTER TABLE merged_tables ADD COLUMN branch_id text`);
    database.exec(`
      UPDATE merged_tables
      SET branch_id = (SELECT o.branch_id FROM orders o WHERE o.id = merged_tables.order_id)
      WHERE branch_id IS NULL
    `);
  }
  database.exec(`CREATE INDEX IF NOT EXISTS idx_merged_tables_branch ON merged_tables (branch_id, is_active)`);
  database.exec(`CREATE INDEX IF NOT EXISTS idx_merged_members_table ON merged_table_members (table_id)`);
};

/** Sprint 21B — ensure new banquet columns exist on older local DBs. */
const ensureSprint21BBanquetColumns = (database: InstanceType<typeof Database>): void => {
  const banquetCols = tableColumnNames(database, "banquets");
  if (!banquetCols.has("capacity")) {
    database.exec(`ALTER TABLE banquets ADD COLUMN capacity integer DEFAULT 50 NOT NULL`);
  }
  const bookingCols = tableColumnNames(database, "banquet_bookings");
  if (!bookingCols.has("staff_count")) {
    database.exec(`ALTER TABLE banquet_bookings ADD COLUMN staff_count integer DEFAULT 1 NOT NULL`);
  }
};

/** Sprint 21B Patch 2 — nullable saved Konva viewport per floor. */
const ensureSprint21BFloorViewportColumns = (database: InstanceType<typeof Database>): void => {
  const floorCols = tableColumnNames(database, "floors");
  if (!floorCols.has("saved_zoom")) {
    database.exec(`ALTER TABLE floors ADD COLUMN saved_zoom real`);
  }
  if (!floorCols.has("saved_pan_x")) {
    database.exec(`ALTER TABLE floors ADD COLUMN saved_pan_x real`);
  }
  if (!floorCols.has("saved_pan_y")) {
    database.exec(`ALTER TABLE floors ADD COLUMN saved_pan_y real`);
  }
};

/** Sprint 22 — foundational Branch Management columns/tables. */
const ensureSprint22Foundation = (database: InstanceType<typeof Database>): void => {
  database.exec(`
    CREATE TABLE IF NOT EXISTS branches (
      id text PRIMARY KEY NOT NULL,
      name text NOT NULL,
      code text NOT NULL UNIQUE,
      address text,
      phone text,
      email text,
      target_sales integer DEFAULT 0 NOT NULL,
      is_active integer DEFAULT 1 NOT NULL,
      created_at text DEFAULT (datetime('now')) NOT NULL,
      updated_at text DEFAULT (datetime('now')) NOT NULL
    )
  `);

  const addCol = (table: string, col: string, ddl: string): void => {
    const cols = tableColumnNames(database, table);
    if (!cols.has(col)) {
      database.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
    }
  };

  addCol("branches", "address", "address text");
  addCol("branches", "phone", "phone text");
  addCol("branches", "email", "email text");
  addCol("branches", "target_sales", "target_sales integer DEFAULT 0 NOT NULL");
  addCol("branches", "is_active", "is_active integer DEFAULT 1 NOT NULL");
  addCol("branches", "created_at", "created_at text DEFAULT (datetime('now')) NOT NULL");
  addCol("branches", "updated_at", "updated_at text DEFAULT (datetime('now')) NOT NULL");
  addCol("users", "branch_id", "branch_id text");
  addCol("users", "is_super_admin", "is_super_admin integer DEFAULT 0 NOT NULL");
  addCol("roles", "branch_id", "branch_id text");
  addCol("roles", "role_key", "role_key text");
  addCol("role_permissions", "branch_id", "branch_id text");
  addCol("audit_logs", "branch_id", "branch_id text");

  // Sprint 22 branch scoping rollout for existing local DBs.
  addCol("orders", "branch_id", "branch_id text");
  addCol("order_items", "branch_id", "branch_id text");
  addCol("kot_batches", "branch_id", "branch_id text");
  addCol("kot_batch_items", "branch_id", "branch_id text");
  addCol("receipts", "branch_id", "branch_id text");
  addCol("receipt_versions", "branch_id", "branch_id text");

  addCol("categories", "branch_id", "branch_id text");
  addCol("items", "branch_id", "branch_id text");
  addCol("variants", "branch_id", "branch_id text");
  addCol("modifiers", "branch_id", "branch_id text");

  addCol("ingredients", "branch_id", "branch_id text");
  addCol("ingredient_categories", "supplier_id", "supplier_id integer");
  addCol("stock_ledger", "branch_id", "branch_id text");
  addCol("wastage_log", "branch_id", "branch_id text");

  addCol("customers", "branch_id", "branch_id text");

  addCol("floors", "branch_id", "branch_id text");
  addCol("sections", "branch_id", "branch_id text");
  addCol("restaurant_tables", "branch_id", "branch_id text");
  addCol("banquets", "branch_id", "branch_id text");
  addCol("banquet_bookings", "branch_id", "branch_id text");

  addCol("notices", "branch_id", "branch_id text");
  addCol("sync_events", "branch_id", "branch_id text");
  addCol("discounts", "branch_id", "branch_id text");
  addCol("coupons", "branch_id", "branch_id text");

  const branchCountRow = database.prepare(`SELECT COUNT(*) as c FROM branches`).get() as { c: number };
  const existingBranch = database
    .prepare(`SELECT id, code, name FROM branches ORDER BY created_at ASC, rowid ASC LIMIT 1`)
    .get() as { id: string | number; code: string; name: string } | undefined;
  // SQLite returns INTEGER ids as JS numbers — coerce to a clean text representation
  // so backfills don't write `"1.0"` (which happens when better-sqlite3 binds Number
  // and the TEXT column then coerces from REAL).
  let defaultBranchId: string | null =
    existingBranch?.id == null
      ? null
      : String(existingBranch.id).replace(/\.0$/, "").trim() || null;

  if ((branchCountRow?.c ?? 0) === 0) {
    defaultBranchId = randomUUID();
    database
      .prepare(
        `INSERT INTO branches (id, name, code, address, phone, email, target_sales, is_active, created_at, updated_at)
         VALUES (?, 'Main Branch', 'MAIN', NULL, NULL, NULL, 0, 1, datetime('now'), datetime('now'))`
      )
      .run(defaultBranchId);
  }

  if (defaultBranchId) {
    const backfillTables = [
      "orders",
      "order_items",
      "kot_batches",
      "kot_batch_items",
      "receipts",
      "receipt_versions",
      "categories",
      "items",
      "variants",
      "modifiers",
      "ingredients",
      "stock_ledger",
      "wastage_log",
      "customers",
      "floors",
      "sections",
      "restaurant_tables",
      "banquets",
      "banquet_bookings",
      "notices",
      "sync_events",
      "discounts",
      "coupons",
      "audit_logs",
      "roles",
      "role_permissions",
    ];
    for (const t of backfillTables) {
      if (tableColumnNames(database, t).has("branch_id")) {
        database.prepare(`UPDATE ${t} SET branch_id = ? WHERE branch_id IS NULL`).run(defaultBranchId);
        database.prepare(`UPDATE ${t} SET branch_id = ? WHERE trim(coalesce(branch_id, '')) = ''`).run(defaultBranchId);
        database
          .prepare(
            `UPDATE ${t}
             SET branch_id = ?
             WHERE branch_id IS NOT NULL
               AND trim(coalesce(branch_id, '')) <> ''
               AND NOT EXISTS (SELECT 1 FROM branches b WHERE b.id = ${t}.branch_id)`
          )
          .run(defaultBranchId);
      }
    }

    if (tableColumnNames(database, "users").has("branch_id")) {
      database
        .prepare(`UPDATE users SET branch_id = ? WHERE (is_super_admin IS NULL OR is_super_admin = 0) AND branch_id IS NULL`)
        .run(defaultBranchId);
      database
        .prepare(
          `UPDATE users
           SET branch_id = ?
           WHERE (is_super_admin IS NULL OR is_super_admin = 0)
             AND trim(coalesce(branch_id, '')) = ''`
        )
        .run(defaultBranchId);
      database
        .prepare(
          `UPDATE users
           SET branch_id = ?
           WHERE (is_super_admin IS NULL OR is_super_admin = 0)
             AND branch_id IS NOT NULL
             AND trim(coalesce(branch_id, '')) <> ''
             AND NOT EXISTS (SELECT 1 FROM branches b WHERE b.id = users.branch_id)`
        )
        .run(defaultBranchId);
    }
  }

  if (tableColumnNames(database, "users").has("is_super_admin")) {
    const hasSuperAdmin = database
      .prepare(`SELECT 1 FROM users WHERE is_super_admin = 1 LIMIT 1`)
      .get();
    if (!hasSuperAdmin) {
      const firstUser = database
        .prepare(`SELECT id FROM users ORDER BY id ASC LIMIT 1`)
        .get() as { id: number } | undefined;
      if (firstUser) {
        database.prepare(`UPDATE users SET is_super_admin = 1, branch_id = NULL WHERE id = ?`).run(firstUser.id);
      }
    }
  }

  const verifyBranches = database.prepare(`SELECT COUNT(*) as c FROM branches`).get() as { c: number };
  const usersCols = tableColumnNames(database, "users");
  const ordersCols = tableColumnNames(database, "orders");
  if ((verifyBranches?.c ?? 0) > 0 && usersCols.has("branch_id") && ordersCols.has("branch_id")) {
    console.info("[migration] Sprint 22 branch_id columns verified successfully");
  }
};

const NOTIFICATION_TYPES_SEED = [
  "LOW_STOCK_ALERT",
  "WASTAGE_LOGGED",
  "STOCK_INCONSISTENCY",
  "STOCK_REVERSAL",
  "ALL_ITEMS_COOKED",
  "KOT_REDISTRIBUTED",
  "ORDER_CANCELLED",
  "LEAVE_REQUESTED",
  "WARNING_ISSUED",
  "RECEIPT_VOIDED",
  "RECEIPT_REOPENED",
  "RESERVATION_CREATED",
  "RESERVATION_CANCELLED",
  "RESERVATION_NO_SHOW",
  "BANQUET_BOOKED",
  "BANQUET_OVERDUE",
  "CONFLICT_DETECTED",
] as const;

/** Notification preferences tables + default seed (all enabled). */
const ensureNotificationPreferences = (database: InstanceType<typeof Database>): void => {
  database.exec(`
    CREATE TABLE IF NOT EXISTS notification_preferences (
      id integer PRIMARY KEY AUTOINCREMENT NOT NULL,
      branch_id text NOT NULL,
      role_id integer NOT NULL,
      notification_type text NOT NULL,
      is_enabled integer DEFAULT 1 NOT NULL,
      FOREIGN KEY (branch_id) REFERENCES branches(id),
      FOREIGN KEY (role_id) REFERENCES roles(id)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS notification_preferences_branch_role_type_unique
      ON notification_preferences (branch_id, role_id, notification_type);
    CREATE TABLE IF NOT EXISTS notification_batch_config (
      id integer PRIMARY KEY AUTOINCREMENT NOT NULL,
      branch_id text NOT NULL,
      stock_batching_enabled integer DEFAULT 0 NOT NULL,
      stock_batch_interval_minutes integer DEFAULT 30 NOT NULL,
      updated_at text DEFAULT (datetime('now')) NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS notification_batch_config_branch_unique
      ON notification_batch_config (branch_id);
  `);
  for (const notificationType of NOTIFICATION_TYPES_SEED) {
    database
      .prepare(
        `INSERT OR IGNORE INTO notification_preferences (branch_id, role_id, notification_type, is_enabled)
         SELECT r.branch_id, r.id, ?, 1
         FROM roles r
         WHERE r.branch_id IS NOT NULL`
      )
      .run(notificationType);
  }
  database.exec(`
    INSERT OR IGNORE INTO notification_batch_config (branch_id, stock_batching_enabled, stock_batch_interval_minutes)
    SELECT id, 0, 30 FROM branches
  `);
};

export const initializeDatabase = (userDataPath: string): AppDatabase => {
  if (db) {
    return db;
  }

  userDataRoot = userDataPath;

  const dbPath = path.join(userDataPath, "khaani-peeni.db");
  console.info("[db] SQLite database file:", dbPath);
  sqlite = new Database(dbPath);

  sqlite.pragma("journal_mode = WAL");
  sqlite.pragma("synchronous = NORMAL");
  sqlite.pragma("foreign_keys = ON");

  const drizzleDb = drizzle(sqlite, { schema });

  migrate(drizzleDb, { migrationsFolder: resolveMigrationsFolder() });

  repairInfrastructureSchemaIfNeeded(sqlite);
  ensureSprint21InfrastructureSqlite(sqlite);
  ensureSprint21BBanquetColumns(sqlite);
  ensureSprint21BFloorViewportColumns(sqlite);
  ensureSprint22Foundation(sqlite);
  ensureOrdersFoodReadyNotifiedAtColumn(sqlite);
  ensureOrderItemsFoodReadyNotifiedAtColumn(sqlite);
  ensureMergedTablesBranchColumn(sqlite);
  ensureKotBatchKitchenStartedColumn(sqlite);
  ensureSprint29KitchenInfrastructure(sqlite);
  ensureNotificationPreferences(sqlite);

  runSeedIfNeeded(drizzleDb);

  db = drizzleDb;
  void import("../lib/stock-alert-batcher").then((m) => m.initStockBatchTimers());
  return db;
};

export const getSqlite = (): SqliteConnection => {
  if (!sqlite) {
    throw new Error("Database is not initialized.");
  }
  return sqlite;
};

/**
 * Run `fn` inside BEGIN IMMEDIATE … COMMIT so writers serialize and readers inside
 * the callback see a consistent snapshot (e.g. least-loaded KOT counts + inserts).
 */
export const runSqliteExclusiveTransaction = (fn: () => void): void => {
  const conn = getSqlite();
  conn.prepare("BEGIN IMMEDIATE").run();
  try {
    fn();
    conn.prepare("COMMIT").run();
  } catch (e) {
    conn.prepare("ROLLBACK").run();
    throw e;
  }
};

export const getDb = (): AppDatabase => {
  if (!db) {
    throw new Error("Database is not initialized.");
  }
  return db;
};

/** True only after `initializeDatabase` succeeds (native better-sqlite3 loaded). */
export const isDatabaseReady = (): boolean => db !== null && sqlite !== null;
