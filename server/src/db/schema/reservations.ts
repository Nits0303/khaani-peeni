import { sql } from "drizzle-orm";
import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { branches } from "./branches";
import { customers } from "./customers";
import { floors } from "./infrastructure";
import { orders } from "./orders";
import { restaurantTables } from "./tables";
import { users } from "./auth";

/**
 * Sprint 25 — Table Reservations.
 *
 * A reservation can be linked to an existing customer (via phone match) or stay
 * standalone. When the cashier triggers Start Order, an order is created and linked
 * via `order_id` and the reservation status moves to ARRIVED. The canvas blocks the
 * table 30 minutes before start_time and through start_time + duration_minutes.
 */
export const reservations = sqliteTable(
  "reservations",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    branchId: text("branch_id")
      .notNull()
      .references(() => branches.id),
    guestName: text("guest_name").notNull(),
    phone: text("phone").notNull(),
    email: text("email"),
    /** Auto-linked when phone matches an existing customers row in the same branch. */
    customerId: integer("customer_id").references(() => customers.id),
    /** Outlet-local YYYY-MM-DD. */
    reservationDate: text("reservation_date").notNull(),
    /** Outlet-local HH:MM (24h). */
    startTime: text("start_time").notNull(),
    durationMinutes: integer("duration_minutes").notNull().default(60),
    partySize: integer("party_size").notNull().default(2),
    tableId: integer("table_id").references(() => restaurantTables.id),
    floorId: integer("floor_id").references(() => floors.id),
    /** PENDING | CONFIRMED | ARRIVED | CANCELLED | NO_SHOW | LATE | COMPLETED */
    status: text("status").notNull().default("PENDING"),
    specialRequests: text("special_requests"),
    /** Set when cashier triggers Start Order on this reservation. */
    orderId: integer("order_id").references(() => orders.id),
    isLateFlagged: integer("is_late_flagged").notNull().default(0),
    createdBy: integer("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
    updatedAt: text("updated_at").notNull().default(sql`(datetime('now'))`),
  },
  (t) => ({
    idxReservationsBranchDate: index("idx_reservations_branch_date").on(
      t.branchId,
      t.reservationDate,
      t.status
    ),
    idxReservationsTable: index("idx_reservations_table").on(t.tableId, t.reservationDate),
    idxReservationsCustomer: index("idx_reservations_customer").on(t.customerId),
  })
);
