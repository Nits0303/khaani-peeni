import { sql } from "drizzle-orm";
import { index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import { branches } from "./branches";
import { customers } from "./customers";
import { variants } from "./menu";

/**
 * Sprint 24 (revision) — branch-scoped loyalty configuration. One row per branch.
 *
 * Earn rate is "earn `earn_points` for every `earn_per_amount` paise spent". A default of
 * `earn_points = 1, earn_per_amount = 1000` means 1 point per ₹10 spent.
 */
export const loyaltyConfig = sqliteTable(
  "loyalty_config",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    branchId: text("branch_id")
      .notNull()
      .references(() => branches.id),
    isEnabled: integer("is_enabled").notNull().default(0),
    earnPoints: integer("earn_points").notNull().default(1),
    /** Threshold in paise. */
    earnPerAmount: integer("earn_per_amount").notNull().default(1000),
    updatedAt: text("updated_at").notNull().default(sql`(datetime('now'))`),
  },
  (t) => ({
    uniqueBranch: uniqueIndex("loyalty_config_branch_unique").on(t.branchId),
  })
);

/**
 * Admin-curated reward bundles. Each deal costs `pointsRequired` to redeem and includes
 * one or more menu variants (see `loyaltyDealItems`).
 */
export const loyaltyDeals = sqliteTable(
  "loyalty_deals",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    branchId: text("branch_id")
      .notNull()
      .references(() => branches.id),
    name: text("name").notNull(),
    description: text("description"),
    pointsRequired: integer("points_required").notNull(),
    isActive: integer("is_active").notNull().default(1),
    createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
    updatedAt: text("updated_at").notNull().default(sql`(datetime('now'))`),
  },
  (t) => ({
    idxBranch: index("idx_loyalty_deals_branch").on(t.branchId, t.isActive),
  })
);

export const loyaltyDealItems = sqliteTable(
  "loyalty_deal_items",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    dealId: integer("deal_id")
      .notNull()
      .references(() => loyaltyDeals.id, { onDelete: "cascade" }),
    variantId: integer("variant_id")
      .notNull()
      .references(() => variants.id),
    quantity: integer("quantity").notNull().default(1),
  },
  (t) => ({
    uniqueDealVariant: uniqueIndex("loyalty_deal_items_unique").on(t.dealId, t.variantId),
  })
);

/**
 * Immutable point-change log. `type` is one of:
 *   - EARN     — points credited from a paid bill
 *   - REDEEM   — points debited because a deal was redeemed
 *   - REVERSE  — points restored or removed because of a void / correction
 *
 * `points` is always positive — the type tells you the sign.
 */
export const loyaltyTransactions = sqliteTable(
  "loyalty_transactions",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    customerId: integer("customer_id")
      .notNull()
      .references(() => customers.id),
    branchId: text("branch_id")
      .notNull()
      .references(() => branches.id),
    type: text("type").notNull(),
    points: integer("points").notNull(),
    referenceType: text("reference_type").notNull().default("RECEIPT"),
    referenceId: integer("reference_id").notNull(),
    notes: text("notes"),
    createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
  },
  (t) => ({
    idxCustomer: index("idx_loyalty_tx_customer").on(t.customerId, t.branchId, t.createdAt),
  })
);
