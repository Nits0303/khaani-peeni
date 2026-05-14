import { sql } from "drizzle-orm";
import { index, integer, real, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import { users } from "./auth";
import { orders } from "./orders";
import { paymentModes } from "./outlet";
import { restaurantTables } from "./tables";

export const floors = sqliteTable("floors", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  branchId: text("branch_id"),
  name: text("name").notNull(),
  /** One per branch: canonical Main Floor; rename blocked in API. */
  isDefault: integer("is_default").notNull().default(0),
  sortOrder: integer("sort_order").notNull().default(0),
  isActive: integer("is_active").notNull().default(1),
  savedZoom: real("saved_zoom"),
  savedPanX: real("saved_pan_x"),
  savedPanY: real("saved_pan_y"),
  createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
  updatedAt: text("updated_at").notNull().default(sql`(datetime('now'))`),
});

export const sections = sqliteTable(
  "sections",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    branchId: text("branch_id"),
    floorId: integer("floor_id")
      .notNull()
      .references(() => floors.id),
    name: text("name").notNull(),
    canvasX: real("canvas_x").notNull(),
    canvasY: real("canvas_y").notNull(),
    canvasWidth: real("canvas_width").notNull(),
    canvasHeight: real("canvas_height").notNull(),
    color: text("color"),
    sortOrder: integer("sort_order").notNull().default(0),
    isActive: integer("is_active").notNull().default(1),
    createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
    updatedAt: text("updated_at").notNull().default(sql`(datetime('now'))`),
  },
  (t) => ({
    idxFloor: index("idx_sections_floor").on(t.floorId),
  })
);

export const banquets = sqliteTable(
  "banquets",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    branchId: text("branch_id"),
    floorId: integer("floor_id")
      .notNull()
      .references(() => floors.id),
    sectionId: integer("section_id")
      .notNull()
      .references(() => sections.id),
    name: text("name").notNull(),
    capacity: integer("capacity").notNull().default(50),
    canvasX: real("canvas_x").notNull(),
    canvasY: real("canvas_y").notNull(),
    canvasWidth: real("canvas_width").notNull().default(280),
    canvasHeight: real("canvas_height").notNull().default(200),
    status: text("status").notNull().default("available"),
    isActive: integer("is_active").notNull().default(1),
    createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
    updatedAt: text("updated_at").notNull().default(sql`(datetime('now'))`),
  },
  (t) => ({
    idxFloorSection: index("idx_banquets_floor").on(t.floorId, t.sectionId),
  })
);

export const banquetBookings = sqliteTable(
  "banquet_bookings",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    branchId: text("branch_id"),
    banquetId: integer("banquet_id")
      .notNull()
      .references(() => banquets.id),
    customerName: text("customer_name").notNull(),
    customerPhone: text("customer_phone"),
    customerEmail: text("customer_email"),
    eventType: text("event_type").notNull(),
    guestCount: integer("guest_count").notNull(),
    startTime: text("start_time").notNull(),
    endTime: text("end_time").notNull(),
    paymentMethodId: integer("payment_method_id").references(() => paymentModes.id),
    advanceAmount: integer("advance_amount").notNull().default(0),
    advancePaid: integer("advance_paid").notNull().default(0),
    totalAmount: integer("total_amount").notNull().default(0),
    notes: text("notes"),
    staffCount: integer("staff_count").notNull().default(1),
    status: text("status").notNull().default("upcoming"),
    createdBy: integer("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
    updatedAt: text("updated_at").notNull().default(sql`(datetime('now'))`),
  },
  (t) => ({
    idxBanquetStatus: index("idx_bookings_banquet").on(t.banquetId, t.status),
  })
);

export const banquetBookingStaff = sqliteTable(
  "banquet_booking_staff",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    bookingId: integer("booking_id")
      .notNull()
      .references(() => banquetBookings.id),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id),
  },
  (t) => ({
    uq: uniqueIndex("banquet_booking_staff_booking_user").on(t.bookingId, t.userId),
  })
);

export const banquetReceipts = sqliteTable(
  "banquet_receipts",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    bookingId: integer("booking_id")
      .notNull()
      .references(() => banquetBookings.id),
    receiptNumber: text("receipt_number").notNull(),
    amount: integer("amount").notNull(),
    paymentMethodId: integer("payment_method_id").references(() => paymentModes.id),
    paymentStatus: text("payment_status").notNull().default("paid"),
    notes: text("notes"),
    issuedBy: integer("issued_by")
      .notNull()
      .references(() => users.id),
    issuedAt: text("issued_at").notNull(),
    createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
  },
  (t) => ({
    uqNum: uniqueIndex("banquet_receipts_number").on(t.receiptNumber),
  })
);

export const mergedTables = sqliteTable(
  "merged_tables",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    /**
     * Internal owner of the merge group's shared order. Never surfaced in the UI.
     * The waiter / cashier sees the full "A + B + C" composite label everywhere.
     */
    anchorTableId: integer("anchor_table_id")
      .notNull()
      .references(() => restaurantTables.id),
    orderId: integer("order_id")
      .notNull()
      .references(() => orders.id),
    /** Sprint 26 — branch scoping; backfilled from the linked order on existing rows. */
    branchId: text("branch_id"),
    isActive: integer("is_active").notNull().default(1),
    createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
  },
  (t) => ({
    idxOrder: index("idx_merged_tables_order").on(t.orderId),
    idxBranchActive: index("idx_merged_tables_branch").on(t.branchId, t.isActive),
  })
);

export const mergedTableMembers = sqliteTable(
  "merged_table_members",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    mergeId: integer("merge_id")
      .notNull()
      .references(() => mergedTables.id),
    tableId: integer("table_id")
      .notNull()
      .references(() => restaurantTables.id),
  },
  (t) => ({
    uq: uniqueIndex("merged_table_members_merge_table").on(t.mergeId, t.tableId),
    idxTable: index("idx_merged_members_table").on(t.tableId),
  })
);
