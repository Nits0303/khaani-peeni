import { sql } from "drizzle-orm";
import { index, integer, real, sqliteTable, text, unique } from "drizzle-orm/sqlite-core";
import { branches } from "./branches";
import { ingredients } from "./stock";
import { users } from "./auth";

/**
 * Sprint 25 — Suppliers + Purchase Orders.
 *
 * Suppliers are vendor master data per branch. Purchase orders track ingredient
 * procurement, support partial receipt, and inward stock automatically when received
 * (re-using the same stock_ledger pattern from the manual inward path).
 */

export const suppliers = sqliteTable(
  "suppliers",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    branchId: text("branch_id")
      .notNull()
      .references(() => branches.id),
    name: text("name").notNull(),
    contactName: text("contact_name"),
    phone: text("phone"),
    email: text("email"),
    address: text("address"),
    /** Optional GSTIN (15-character alphanumeric). Validated at API layer. */
    gstNumber: text("gst_number"),
    /** Advance | Net 7 | Net 15 | Net 30 | Net 60 | COD (or NULL). */
    paymentTerms: text("payment_terms"),
    isActive: integer("is_active").notNull().default(1),
    createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
    updatedAt: text("updated_at").notNull().default(sql`(datetime('now'))`),
  },
  (t) => ({
    idxSuppliersBranch: index("idx_suppliers_branch").on(t.branchId, t.isActive),
  })
);

export const purchaseOrders = sqliteTable(
  "purchase_orders",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    branchId: text("branch_id")
      .notNull()
      .references(() => branches.id),
    /** Format: PO-YYYYMM-XXXXX (5-digit zero-padded counter scoped per branch per month). */
    poNumber: text("po_number").notNull(),
    supplierId: integer("supplier_id")
      .notNull()
      .references(() => suppliers.id),
    /** DRAFT | SENT | PARTIALLY_RECEIVED | RECEIVED | CANCELLED | CLOSED_WITH_VARIANCE */
    status: text("status").notNull().default("DRAFT"),
    /** Outlet-local YYYY-MM-DD. NULL when not yet provided. */
    expectedDelivery: text("expected_delivery"),
    notes: text("notes"),
    /** Sum of line totals in paise. Computed and stored at create/update time. */
    totalAmount: integer("total_amount").notNull().default(0),
    createdBy: integer("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
    updatedAt: text("updated_at").notNull().default(sql`(datetime('now'))`),
  },
  (t) => ({
    uqPoNumber: unique("uq_po_branch_number").on(t.branchId, t.poNumber),
    idxPoBranchStatus: index("idx_po_branch_status").on(t.branchId, t.status, t.createdAt),
    idxPoSupplier: index("idx_po_supplier").on(t.supplierId),
  })
);

export const purchaseOrderItems = sqliteTable(
  "purchase_order_items",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    poId: integer("po_id")
      .notNull()
      .references(() => purchaseOrders.id, { onDelete: "cascade" }),
    ingredientId: integer("ingredient_id")
      .notNull()
      .references(() => ingredients.id),
    quantityOrdered: real("quantity_ordered").notNull(),
    quantityReceived: real("quantity_received").notNull().default(0),
    /** Per-unit cost in paise. */
    unitCost: integer("unit_cost").notNull().default(0),
    /** quantity_ordered * unit_cost in paise — computed at create/update time. */
    lineTotal: integer("line_total").notNull().default(0),
    notes: text("notes"),
  },
  (t) => ({
    uqPoItem: unique("uq_po_item").on(t.poId, t.ingredientId),
    idxPoItemsPo: index("idx_po_items_po").on(t.poId),
  })
);
