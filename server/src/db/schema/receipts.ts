import { sql } from "drizzle-orm";
import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { users } from "./auth";
import { customers } from "./customers";
import { orders } from "./orders";
import { paymentModes } from "./outlet";

export const receipts = sqliteTable(
  "receipts",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    receiptNumber: text("receipt_number").notNull().unique(),
    orderId: integer("order_id")
      .notNull()
      .unique()
      .references(() => orders.id),
    customerId: integer("customer_id").references(() => customers.id),
    version: integer("version").notNull().default(1),
    status: text("status").notNull().default("LOCKED"),
    paymentStatus: text("payment_status").notNull().default("NOT_PAID"),
    paymentModeId: integer("payment_mode_id").references(() => paymentModes.id),
    subtotal: integer("subtotal").notNull(),
    taxAmount: integer("tax_amount").notNull().default(0),
    /** Manual / coupon discount amount applied to this bill. */
    discountAmount: integer("discount_amount").notNull().default(0),
    discountType: text("discount_type"),
    discountValue: integer("discount_value"),
    couponCode: text("coupon_code"),
    /** Sprint 24 (revision): points deducted because a loyalty deal was redeemed on this bill. */
    loyaltyPointsDeducted: integer("loyalty_points_deducted").notNull().default(0),
    /** Sprint 24 (revision): points awarded to the customer for paying this bill. */
    loyaltyPointsEarned: integer("loyalty_points_earned").notNull().default(0),
    /** Sprint 25: id of the promo rule applied to this bill, if any. Snapshot for audits. */
    appliedPromoId: integer("applied_promo_id"),
    /** Sprint 25: human-friendly snapshot of the promo name at the time of billing. */
    appliedPromoName: text("applied_promo_name"),
    additionalChargesAmount: integer("additional_charges_amount").notNull().default(0),
    roundOffAmount: integer("round_off_amount").notNull().default(0),
    totalAmount: integer("total_amount").notNull(),
    billedBy: integer("billed_by")
      .notNull()
      .references(() => users.id),
    billedAt: text("billed_at").notNull(),
    reopenedBy: integer("reopened_by").references(() => users.id),
    reopenedAt: text("reopened_at"),
    voidedBy: integer("voided_by").references(() => users.id),
    voidedAt: text("voided_at"),
    voidReason: text("void_reason"),
    branchId: text("branch_id").notNull(),
    createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
  },
  (table) => ({
    idxReceiptsNumber: index("idx_receipts_number").on(table.receiptNumber),
    idxReceiptsCreated: index("idx_receipts_created").on(table.createdAt, table.branchId),
    idxReceiptsCustomer: index("idx_receipts_customer").on(table.customerId),
    idxReceiptsOrder: index("idx_receipts_order").on(table.orderId),
  })
);

export const receiptVersions = sqliteTable("receipt_versions", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  branchId: text("branch_id"),
  receiptId: integer("receipt_id")
    .notNull()
    .references(() => receipts.id),
  versionNumber: integer("version_number").notNull(),
  snapshotJson: text("snapshot_json").notNull(),
  lockedBy: integer("locked_by")
    .notNull()
    .references(() => users.id),
  lockedAt: text("locked_at").notNull(),
});

/** Linked refund against a finalized receipt (immutable receipt; corrections via refunds/void). */
export const receiptRefunds = sqliteTable(
  "receipt_refunds",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    receiptId: integer("receipt_id")
      .notNull()
      .references(() => receipts.id),
    amountPaise: integer("amount_paise").notNull(),
    reason: text("reason").notNull(),
    createdBy: integer("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
    branchId: text("branch_id").notNull(),
  },
  (table) => ({
    idxReceiptRefundsReceipt: index("idx_receipt_refunds_receipt").on(table.receiptId),
  })
);

/** Append-only post-finalization notes (does not change financial totals). */
export const receiptNotes = sqliteTable(
  "receipt_notes",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    receiptId: integer("receipt_id")
      .notNull()
      .references(() => receipts.id),
    body: text("body").notNull(),
    isInternal: integer("is_internal").notNull().default(1),
    createdBy: integer("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
  },
  (table) => ({
    idxReceiptNotesReceipt: index("idx_receipt_notes_receipt").on(table.receiptId),
  })
);
