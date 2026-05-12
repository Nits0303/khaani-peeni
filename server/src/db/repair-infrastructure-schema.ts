import Database from "better-sqlite3";

type SqliteDb = InstanceType<typeof Database>;

type TableInfoRow = { name: string; pk: number };

const REBUILD_SUFFIX = "__kp_rebuild";

function tableExists(db: SqliteDb, name: string): boolean {
  return db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(name) !== undefined;
}

function tableInfo(db: SqliteDb, table: string): TableInfoRow[] {
  return db.prepare(`PRAGMA table_info(${table})`).all() as TableInfoRow[];
}

/** Drizzle expects integer `id` as the sole PRIMARY KEY (autoincrement). */
function idIsPrimaryKey(db: SqliteDb, table: string): boolean {
  const rows = tableInfo(db, table);
  const id = rows.find((r) => r.name === "id");
  return !!id && id.pk === 1;
}

function expectedColumnsPresent(db: SqliteDb, table: string, required: string[]): boolean {
  const names = new Set(tableInfo(db, table).map((r) => r.name));
  return required.every((c) => names.has(c));
}

function remapForeignKeys(db: SqliteDb, childTable: string, fkColumn: string, oldToNew: Map<number, number>): void {
  if (oldToNew.size === 0) {
    return;
  }
  const stmt = db.prepare(`UPDATE "${childTable}" SET "${fkColumn}" = @n WHERE "${fkColumn}" = @o`);
  for (const [o, n] of oldToNew) {
    stmt.run({ o, n });
  }
}

/** Map SQLite rowid and, if present, a legacy numeric `id` column to the new PK. */
function registerOldKeys(row: Record<string, unknown>, rowid: number, newId: number, into: Map<number, number>): void {
  into.set(rowid, newId);
  const legacy = row.id;
  if (legacy != null && legacy !== "") {
    const n = Number(legacy);
    if (!Number.isNaN(n)) {
      into.set(n, newId);
    }
  }
}

function dropTableIfExists(db: SqliteDb, name: string): void {
  db.exec(`DROP TABLE IF EXISTS "${name}"`);
}

function assertForeignKeysOk(db: SqliteDb): void {
  const bad = db.prepare(`PRAGMA foreign_key_check`).all() as { table: string; rowid: number; parent: string; fkid: number }[];
  if (bad.length > 0) {
    console.warn("[db] foreign_key_check reported issues after infrastructure repair:", bad.slice(0, 5));
  }
}

/**
 * `CREATE TABLE IF NOT EXISTS` leaves a wrong-shaped table in place. Rebuild with correct DDL and
 * remap FKs that pointed at old `rowid` values (or stale ids) to new autoincrement ids.
 */
function repairFloorsTable(db: SqliteDb): void {
  if (!tableExists(db, "floors")) {
    return;
  }
  const required = ["name", "sort_order", "is_active", "created_at", "updated_at"];
  if (idIsPrimaryKey(db, "floors") && expectedColumnsPresent(db, "floors", required)) {
    return;
  }

  const oldRows = db.prepare(`SELECT rowid AS __oid, * FROM "floors"`).all() as Record<string, unknown>[];
  const tmp = `floors${REBUILD_SUFFIX}`;
  dropTableIfExists(db, tmp);

  db.exec(`
    CREATE TABLE "${tmp}" (
      "id" integer PRIMARY KEY AUTOINCREMENT NOT NULL,
      "name" text NOT NULL,
      "sort_order" integer DEFAULT 0 NOT NULL,
      "is_active" integer DEFAULT 1 NOT NULL,
      "created_at" text DEFAULT (datetime('now')) NOT NULL,
      "updated_at" text DEFAULT (datetime('now')) NOT NULL
    )
  `);

  const ins = db.prepare(`
    INSERT INTO "${tmp}" ("name", "sort_order", "is_active", "created_at", "updated_at")
    VALUES (@name, @sortOrder, @isActive, @createdAt, @updatedAt)
  `);

  const oldToNew = new Map<number, number>();
  for (const r of oldRows) {
    const oid = Number(r.__oid);
    const name = String(r.name ?? "Unnamed");
    const sortOrder = Number(r.sort_order ?? 0);
    const isActive = Number(r.is_active ?? 1);
    const createdAt = String(r.created_at ?? new Date().toISOString());
    const updatedAt = String(r.updated_at ?? r.created_at ?? new Date().toISOString());
    const { lastInsertRowid } = ins.run({ name, sortOrder, isActive, createdAt, updatedAt });
    const nid = Number(lastInsertRowid);
    registerOldKeys(r, oid, nid, oldToNew);
  }

  remapForeignKeys(db, "sections", "floor_id", oldToNew);
  remapForeignKeys(db, "banquets", "floor_id", oldToNew);
  if (tableExists(db, "restaurant_tables")) {
    remapForeignKeys(db, "restaurant_tables", "floor_id", oldToNew);
  }

  db.exec(`DROP TABLE "floors"`);
  db.exec(`ALTER TABLE "${tmp}" RENAME TO "floors"`);

  console.info(`[db] repaired table "floors" (aligned with Drizzle; ${oldRows.length} row(s) preserved).`);
}

function repairSectionsTable(db: SqliteDb): void {
  if (!tableExists(db, "sections")) {
    return;
  }
  const required = [
    "floor_id",
    "name",
    "canvas_x",
    "canvas_y",
    "canvas_width",
    "canvas_height",
    "sort_order",
    "is_active",
    "created_at",
    "updated_at",
  ];
  if (idIsPrimaryKey(db, "sections") && expectedColumnsPresent(db, "sections", required)) {
    return;
  }

  const oldRows = db.prepare(`SELECT rowid AS __oid, * FROM "sections"`).all() as Record<string, unknown>[];
  const tmp = `sections${REBUILD_SUFFIX}`;
  dropTableIfExists(db, tmp);

  db.exec(`
    CREATE TABLE "${tmp}" (
      "id" integer PRIMARY KEY AUTOINCREMENT NOT NULL,
      "floor_id" integer NOT NULL,
      "name" text NOT NULL,
      "canvas_x" real NOT NULL,
      "canvas_y" real NOT NULL,
      "canvas_width" real NOT NULL,
      "canvas_height" real NOT NULL,
      "color" text,
      "sort_order" integer DEFAULT 0 NOT NULL,
      "is_active" integer DEFAULT 1 NOT NULL,
      "created_at" text DEFAULT (datetime('now')) NOT NULL,
      "updated_at" text DEFAULT (datetime('now')) NOT NULL,
      FOREIGN KEY ("floor_id") REFERENCES "floors"("id") ON UPDATE NO ACTION ON DELETE NO ACTION
    )
  `);

  const ins = db.prepare(`
    INSERT INTO "${tmp}"
      ("floor_id", "name", "canvas_x", "canvas_y", "canvas_width", "canvas_height", "color", "sort_order", "is_active", "created_at", "updated_at")
    VALUES (@floorId, @name, @canvasX, @canvasY, @canvasW, @canvasH, @color, @sortOrder, @isActive, @createdAt, @updatedAt)
  `);

  const oldToNew = new Map<number, number>();
  for (const r of oldRows) {
    const oid = Number(r.__oid);
    const floorId = Number(r.floor_id ?? 0);
    const name = String(r.name ?? "Section");
    const canvasX = Number(r.canvas_x ?? 0);
    const canvasY = Number(r.canvas_y ?? 0);
    const canvasW = Number(r.canvas_width ?? 100);
    const canvasH = Number(r.canvas_height ?? 100);
    const color = r.color == null ? null : String(r.color);
    const sortOrder = Number(r.sort_order ?? 0);
    const isActive = Number(r.is_active ?? 1);
    const createdAt = String(r.created_at ?? new Date().toISOString());
    const updatedAt = String(r.updated_at ?? r.created_at ?? new Date().toISOString());
    const { lastInsertRowid } = ins.run({
      floorId,
      name,
      canvasX,
      canvasY,
      canvasW,
      canvasH,
      color,
      sortOrder,
      isActive,
      createdAt,
      updatedAt,
    });
    const nid = Number(lastInsertRowid);
    registerOldKeys(r, oid, nid, oldToNew);
  }

  remapForeignKeys(db, "banquets", "section_id", oldToNew);
  if (tableExists(db, "restaurant_tables")) {
    remapForeignKeys(db, "restaurant_tables", "section_id", oldToNew);
  }

  db.exec(`DROP INDEX IF EXISTS "idx_sections_floor"`);
  db.exec(`DROP TABLE "sections"`);
  db.exec(`ALTER TABLE "${tmp}" RENAME TO "sections"`);
  db.exec(`CREATE INDEX IF NOT EXISTS "idx_sections_floor" ON "sections" ("floor_id")`);

  console.info(`[db] repaired table "sections" (aligned with Drizzle; ${oldRows.length} row(s) preserved).`);
}

function repairBanquetsTable(db: SqliteDb): void {
  if (!tableExists(db, "banquets")) {
    return;
  }
  const required = [
    "floor_id",
    "section_id",
    "name",
    "capacity",
    "canvas_x",
    "canvas_y",
    "canvas_width",
    "canvas_height",
    "status",
    "is_active",
    "created_at",
    "updated_at",
  ];
  if (idIsPrimaryKey(db, "banquets") && expectedColumnsPresent(db, "banquets", required)) {
    return;
  }

  const oldRows = db.prepare(`SELECT rowid AS __oid, * FROM "banquets"`).all() as Record<string, unknown>[];
  const tmp = `banquets${REBUILD_SUFFIX}`;
  dropTableIfExists(db, tmp);

  db.exec(`
    CREATE TABLE "${tmp}" (
      "id" integer PRIMARY KEY AUTOINCREMENT NOT NULL,
      "floor_id" integer NOT NULL,
      "section_id" integer NOT NULL,
      "name" text NOT NULL,
      "capacity" integer DEFAULT 50 NOT NULL,
      "canvas_x" real NOT NULL,
      "canvas_y" real NOT NULL,
      "canvas_width" real DEFAULT 280 NOT NULL,
      "canvas_height" real DEFAULT 200 NOT NULL,
      "status" text DEFAULT 'available' NOT NULL,
      "is_active" integer DEFAULT 1 NOT NULL,
      "created_at" text DEFAULT (datetime('now')) NOT NULL,
      "updated_at" text DEFAULT (datetime('now')) NOT NULL,
      FOREIGN KEY ("floor_id") REFERENCES "floors"("id") ON UPDATE NO ACTION ON DELETE NO ACTION,
      FOREIGN KEY ("section_id") REFERENCES "sections"("id") ON UPDATE NO ACTION ON DELETE NO ACTION
    )
  `);

  const ins = db.prepare(`
    INSERT INTO "${tmp}"
      ("floor_id", "section_id", "name", "capacity", "canvas_x", "canvas_y", "canvas_width", "canvas_height", "status", "is_active", "created_at", "updated_at")
    VALUES (@floorId, @sectionId, @name, @capacity, @cx, @cy, @cw, @ch, @status, @isActive, @createdAt, @updatedAt)
  `);

  const oldToNew = new Map<number, number>();
  for (const r of oldRows) {
    const oid = Number(r.__oid);
    const { lastInsertRowid } = ins.run({
      floorId: Number(r.floor_id ?? 0),
      sectionId: Number(r.section_id ?? 0),
      name: String(r.name ?? "Banquet"),
      capacity: Math.max(1, Number(r.capacity ?? 50)),
      cx: Number(r.canvas_x ?? 0),
      cy: Number(r.canvas_y ?? 0),
      cw: Number(r.canvas_width ?? 280),
      ch: Number(r.canvas_height ?? 200),
      status: String(r.status ?? "available"),
      isActive: Number(r.is_active ?? 1),
      createdAt: String(r.created_at ?? new Date().toISOString()),
      updatedAt: String(r.updated_at ?? r.created_at ?? new Date().toISOString()),
    });
    const nid = Number(lastInsertRowid);
    registerOldKeys(r, oid, nid, oldToNew);
  }

  remapForeignKeys(db, "banquet_bookings", "banquet_id", oldToNew);

  db.exec(`DROP INDEX IF EXISTS "idx_banquets_floor"`);
  db.exec(`DROP TABLE "banquets"`);
  db.exec(`ALTER TABLE "${tmp}" RENAME TO "banquets"`);
  db.exec(`CREATE INDEX IF NOT EXISTS "idx_banquets_floor" ON "banquets" ("floor_id", "section_id")`);

  console.info(`[db] repaired table "banquets" (aligned with Drizzle; ${oldRows.length} row(s) preserved).`);
}

function repairBanquetBookingsTable(db: SqliteDb): void {
  if (!tableExists(db, "banquet_bookings")) {
    return;
  }
  const required = [
    "banquet_id",
    "customer_name",
    "event_type",
    "guest_count",
    "start_time",
    "end_time",
    "staff_count",
    "status",
    "created_by",
    "created_at",
    "updated_at",
    "total_amount",
  ];
  if (idIsPrimaryKey(db, "banquet_bookings") && expectedColumnsPresent(db, "banquet_bookings", required)) {
    return;
  }

  const oldRows = db.prepare(`SELECT rowid AS __oid, * FROM "banquet_bookings"`).all() as Record<string, unknown>[];
  const tmp = `banquet_bookings${REBUILD_SUFFIX}`;
  dropTableIfExists(db, tmp);

  db.exec(`
    CREATE TABLE "${tmp}" (
      "id" integer PRIMARY KEY AUTOINCREMENT NOT NULL,
      "banquet_id" integer NOT NULL,
      "customer_name" text NOT NULL,
      "customer_phone" text,
      "customer_email" text,
      "event_type" text NOT NULL,
      "guest_count" integer NOT NULL,
      "start_time" text NOT NULL,
      "end_time" text NOT NULL,
      "payment_method_id" integer,
      "advance_amount" integer DEFAULT 0 NOT NULL,
      "advance_paid" integer DEFAULT 0 NOT NULL,
      "total_amount" integer DEFAULT 0 NOT NULL,
      "notes" text,
      "staff_count" integer DEFAULT 1 NOT NULL,
      "status" text DEFAULT 'upcoming' NOT NULL,
      "created_by" integer NOT NULL,
      "created_at" text DEFAULT (datetime('now')) NOT NULL,
      "updated_at" text DEFAULT (datetime('now')) NOT NULL,
      FOREIGN KEY ("banquet_id") REFERENCES "banquets"("id") ON UPDATE NO ACTION ON DELETE NO ACTION,
      FOREIGN KEY ("payment_method_id") REFERENCES "payment_modes"("id") ON UPDATE NO ACTION ON DELETE NO ACTION,
      FOREIGN KEY ("created_by") REFERENCES "users"("id") ON UPDATE NO ACTION ON DELETE NO ACTION
    )
  `);

  const ins = db.prepare(`
    INSERT INTO "${tmp}"
      ("banquet_id", "customer_name", "customer_phone", "customer_email", "event_type", "guest_count",
       "start_time", "end_time", "payment_method_id", "advance_amount", "advance_paid", "total_amount",
       "notes", "staff_count", "status", "created_by", "created_at", "updated_at")
    VALUES (@banquetId, @customerName, @phone, @email, @eventType, @guestCount,
            @startTime, @endTime, @paymentMethodId, @advanceAmount, @advancePaid, @totalAmount,
            @notes, @staffCount, @status, @createdBy, @createdAt, @updatedAt)
  `);

  const oldToNew = new Map<number, number>();
  for (const r of oldRows) {
    const oid = Number(r.__oid);
    const { lastInsertRowid } = ins.run({
      banquetId: Number(r.banquet_id ?? 0),
      customerName: String(r.customer_name ?? ""),
      phone: r.customer_phone == null ? null : String(r.customer_phone),
      email: r.customer_email == null ? null : String(r.customer_email),
      eventType: String(r.event_type ?? ""),
      guestCount: Number(r.guest_count ?? 0),
      startTime: String(r.start_time ?? ""),
      endTime: String(r.end_time ?? ""),
      paymentMethodId: r.payment_method_id == null ? null : Number(r.payment_method_id),
      advanceAmount: Number(r.advance_amount ?? 0),
      advancePaid: Number(r.advance_paid ?? 0),
      totalAmount: Math.max(Number(r.total_amount ?? 0), Number(r.advance_amount ?? 0)),
      notes: r.notes == null ? null : String(r.notes),
      staffCount: Math.max(0, Number(r.staff_count ?? 1)),
      status: String(r.status ?? "upcoming"),
      createdBy: Number(r.created_by ?? 0),
      createdAt: String(r.created_at ?? new Date().toISOString()),
      updatedAt: String(r.updated_at ?? r.created_at ?? new Date().toISOString()),
    });
    const nid = Number(lastInsertRowid);
    registerOldKeys(r, oid, nid, oldToNew);
  }

  remapForeignKeys(db, "banquet_booking_staff", "booking_id", oldToNew);
  remapForeignKeys(db, "banquet_receipts", "booking_id", oldToNew);
  if (tableExists(db, "orders") && tableInfo(db, "orders").some((c) => c.name === "banquet_booking_id")) {
    remapForeignKeys(db, "orders", "banquet_booking_id", oldToNew);
  }

  db.exec(`DROP INDEX IF EXISTS "idx_bookings_banquet"`);
  db.exec(`DROP TABLE "banquet_bookings"`);
  db.exec(`ALTER TABLE "${tmp}" RENAME TO "banquet_bookings"`);
  db.exec(`CREATE INDEX IF NOT EXISTS "idx_bookings_banquet" ON "banquet_bookings" ("banquet_id", "status")`);

  console.info(`[db] repaired table "banquet_bookings" (aligned with Drizzle; ${oldRows.length} row(s) preserved).`);
}

function repairMergedTables(db: SqliteDb): void {
  if (!tableExists(db, "merged_tables")) {
    return;
  }
  if (idIsPrimaryKey(db, "merged_tables") && expectedColumnsPresent(db, "merged_tables", ["anchor_table_id", "order_id", "is_active", "created_at"])) {
    return;
  }

  const oldRows = db.prepare(`SELECT rowid AS __oid, * FROM "merged_tables"`).all() as Record<string, unknown>[];
  const tmp = `merged_tables${REBUILD_SUFFIX}`;
  dropTableIfExists(db, tmp);

  db.exec(`
    CREATE TABLE "${tmp}" (
      "id" integer PRIMARY KEY AUTOINCREMENT NOT NULL,
      "anchor_table_id" integer NOT NULL,
      "order_id" integer NOT NULL,
      "is_active" integer DEFAULT 1 NOT NULL,
      "created_at" text DEFAULT (datetime('now')) NOT NULL,
      FOREIGN KEY ("anchor_table_id") REFERENCES "restaurant_tables"("id") ON UPDATE NO ACTION ON DELETE NO ACTION,
      FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON UPDATE NO ACTION ON DELETE NO ACTION
    )
  `);

  const ins = db.prepare(`
    INSERT INTO "${tmp}" ("anchor_table_id", "order_id", "is_active", "created_at")
    VALUES (@anchor, @orderId, @isActive, @createdAt)
  `);

  const oldToNew = new Map<number, number>();
  for (const r of oldRows) {
    const oid = Number(r.__oid);
    const { lastInsertRowid } = ins.run({
      anchor: Number(r.anchor_table_id ?? 0),
      orderId: Number(r.order_id ?? 0),
      isActive: Number(r.is_active ?? 1),
      createdAt: String(r.created_at ?? new Date().toISOString()),
    });
    const nid = Number(lastInsertRowid);
    registerOldKeys(r, oid, nid, oldToNew);
  }

  remapForeignKeys(db, "merged_table_members", "merge_id", oldToNew);

  db.exec(`DROP INDEX IF EXISTS "idx_merged_tables_order"`);
  db.exec(`DROP TABLE "merged_tables"`);
  db.exec(`ALTER TABLE "${tmp}" RENAME TO "merged_tables"`);
  db.exec(`CREATE INDEX IF NOT EXISTS "idx_merged_tables_order" ON "merged_tables" ("order_id")`);

  console.info(`[db] repaired table "merged_tables" (aligned with Drizzle; ${oldRows.length} row(s) preserved).`);
}

function repairMergedTableMembers(db: SqliteDb): void {
  if (!tableExists(db, "merged_table_members")) {
    return;
  }
  if (
    idIsPrimaryKey(db, "merged_table_members") &&
    expectedColumnsPresent(db, "merged_table_members", ["merge_id", "table_id"])
  ) {
    return;
  }

  const oldRows = db.prepare(`SELECT rowid AS __oid, * FROM "merged_table_members"`).all() as Record<string, unknown>[];
  const tmp = `merged_table_members${REBUILD_SUFFIX}`;
  dropTableIfExists(db, tmp);

  db.exec(`
    CREATE TABLE "${tmp}" (
      "id" integer PRIMARY KEY AUTOINCREMENT NOT NULL,
      "merge_id" integer NOT NULL,
      "table_id" integer NOT NULL,
      FOREIGN KEY ("merge_id") REFERENCES "merged_tables"("id") ON UPDATE NO ACTION ON DELETE NO ACTION,
      FOREIGN KEY ("table_id") REFERENCES "restaurant_tables"("id") ON UPDATE NO ACTION ON DELETE NO ACTION
    )
  `);

  const ins = db.prepare(`INSERT INTO "${tmp}" ("merge_id", "table_id") VALUES (@m, @t)`);
  for (const r of oldRows) {
    ins.run({ m: Number(r.merge_id ?? 0), t: Number(r.table_id ?? 0) });
  }

  db.exec(`DROP INDEX IF EXISTS "merged_table_members_merge_table"`);
  db.exec(`DROP TABLE "merged_table_members"`);
  db.exec(`ALTER TABLE "${tmp}" RENAME TO "merged_table_members"`);
  db.exec(
    `CREATE UNIQUE INDEX IF NOT EXISTS "merged_table_members_merge_table" ON "merged_table_members" ("merge_id", "table_id")`
  );

  console.info(`[db] repaired table "merged_table_members" (aligned with Drizzle; ${oldRows.length} row(s) preserved).`);
}

function repairBanquetBookingStaff(db: SqliteDb): void {
  if (!tableExists(db, "banquet_booking_staff")) {
    return;
  }
  if (idIsPrimaryKey(db, "banquet_booking_staff") && expectedColumnsPresent(db, "banquet_booking_staff", ["booking_id", "user_id"])) {
    return;
  }

  const oldRows = db.prepare(`SELECT rowid AS __oid, * FROM "banquet_booking_staff"`).all() as Record<string, unknown>[];
  const tmp = `banquet_booking_staff${REBUILD_SUFFIX}`;
  dropTableIfExists(db, tmp);

  db.exec(`
    CREATE TABLE "${tmp}" (
      "id" integer PRIMARY KEY AUTOINCREMENT NOT NULL,
      "booking_id" integer NOT NULL,
      "user_id" integer NOT NULL,
      FOREIGN KEY ("booking_id") REFERENCES "banquet_bookings"("id") ON UPDATE NO ACTION ON DELETE NO ACTION,
      FOREIGN KEY ("user_id") REFERENCES "users"("id") ON UPDATE NO ACTION ON DELETE NO ACTION
    )
  `);

  const ins = db.prepare(`INSERT INTO "${tmp}" ("booking_id", "user_id") VALUES (@b, @u)`);
  for (const r of oldRows) {
    ins.run({ b: Number(r.booking_id ?? 0), u: Number(r.user_id ?? 0) });
  }

  db.exec(`DROP INDEX IF EXISTS "banquet_booking_staff_booking_user"`);
  db.exec(`DROP TABLE "banquet_booking_staff"`);
  db.exec(`ALTER TABLE "${tmp}" RENAME TO "banquet_booking_staff"`);
  db.exec(
    `CREATE UNIQUE INDEX IF NOT EXISTS "banquet_booking_staff_booking_user" ON "banquet_booking_staff" ("booking_id", "user_id")`
  );

  console.info(`[db] repaired table "banquet_booking_staff" (aligned with Drizzle; ${oldRows.length} row(s) preserved).`);
}

function repairBanquetReceipts(db: SqliteDb): void {
  if (!tableExists(db, "banquet_receipts")) {
    return;
  }
  if (
    idIsPrimaryKey(db, "banquet_receipts") &&
    expectedColumnsPresent(db, "banquet_receipts", ["booking_id", "receipt_number", "amount", "issued_by", "issued_at"])
  ) {
    return;
  }

  const oldRows = db.prepare(`SELECT rowid AS __oid, * FROM "banquet_receipts"`).all() as Record<string, unknown>[];
  const tmp = `banquet_receipts${REBUILD_SUFFIX}`;
  dropTableIfExists(db, tmp);

  db.exec(`
    CREATE TABLE "${tmp}" (
      "id" integer PRIMARY KEY AUTOINCREMENT NOT NULL,
      "booking_id" integer NOT NULL,
      "receipt_number" text NOT NULL,
      "amount" integer NOT NULL,
      "payment_method_id" integer,
      "payment_status" text DEFAULT 'paid' NOT NULL,
      "notes" text,
      "issued_by" integer NOT NULL,
      "issued_at" text NOT NULL,
      "created_at" text DEFAULT (datetime('now')) NOT NULL,
      FOREIGN KEY ("booking_id") REFERENCES "banquet_bookings"("id") ON UPDATE NO ACTION ON DELETE NO ACTION,
      FOREIGN KEY ("payment_method_id") REFERENCES "payment_modes"("id") ON UPDATE NO ACTION ON DELETE NO ACTION,
      FOREIGN KEY ("issued_by") REFERENCES "users"("id") ON UPDATE NO ACTION ON DELETE NO ACTION
    )
  `);

  const ins = db.prepare(`
    INSERT INTO "${tmp}"
      ("booking_id", "receipt_number", "amount", "payment_method_id", "payment_status", "notes", "issued_by", "issued_at", "created_at")
    VALUES (@bookingId, @num, @amount, @pm, @ps, @notes, @issuedBy, @issuedAt, @createdAt)
  `);

  for (const r of oldRows) {
    ins.run({
      bookingId: Number(r.booking_id ?? 0),
      num: String(r.receipt_number ?? ""),
      amount: Number(r.amount ?? 0),
      pm: r.payment_method_id == null ? null : Number(r.payment_method_id),
      ps: String(r.payment_status ?? "paid"),
      notes: r.notes == null ? null : String(r.notes),
      issuedBy: Number(r.issued_by ?? 0),
      issuedAt: String(r.issued_at ?? ""),
      createdAt: String(r.created_at ?? new Date().toISOString()),
    });
  }

  db.exec(`DROP INDEX IF EXISTS "banquet_receipts_number"`);
  db.exec(`DROP TABLE "banquet_receipts"`);
  db.exec(`ALTER TABLE "${tmp}" RENAME TO "banquet_receipts"`);
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS "banquet_receipts_number" ON "banquet_receipts" ("receipt_number")`);

  console.info(`[db] repaired table "banquet_receipts" (aligned with Drizzle; ${oldRows.length} row(s) preserved).`);
}

/**
 * Fix tables left in a wrong shape when `CREATE TABLE IF NOT EXISTS` skipped DDL because a legacy
 * or hand-made table already used the name. Runs after Drizzle `migrate()`, before ORM queries.
 */
export function repairInfrastructureSchemaIfNeeded(db: SqliteDb): void {
  db.pragma("foreign_keys = OFF");
  try {
    repairFloorsTable(db);
    repairSectionsTable(db);
    repairBanquetsTable(db);
    repairBanquetBookingsTable(db);
    repairBanquetBookingStaff(db);
    repairBanquetReceipts(db);
    repairMergedTables(db);
    repairMergedTableMembers(db);
  } finally {
    db.pragma("foreign_keys = ON");
  }
  assertForeignKeysOk(db);
}
