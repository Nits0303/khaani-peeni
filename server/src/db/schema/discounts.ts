import { sql } from "drizzle-orm";
import { index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

export const discounts = sqliteTable("discounts", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  branchId: text("branch_id"),
  name: text("name").notNull(),
  discountType: text("discount_type").notNull(),
  value: integer("value").notNull(),
  minOrderAmount: integer("min_order_amount").notNull().default(0),
  maxDiscountCap: integer("max_discount_cap"),
  appliesTo: text("applies_to").notNull().default("ALL"),
  isActive: integer("is_active").notNull().default(1),
  /** Sprint 24 (revision): STANDARD | HAPPY_HOUR | BOGO. STANDARD keeps existing behaviour. */
  discountSubtype: text("discount_subtype").notNull().default("STANDARD"),
  /** ANY (any staff) | MANAGER (manager-or-admin PIN required at billing). */
  permissionLevel: text("permission_level").notNull().default("ANY"),
  /** Happy Hour: HH:MM start (outlet-local). NULL for non Happy-Hour discounts. */
  timeFrom: text("time_from"),
  /** Happy Hour: HH:MM end (outlet-local). NULL for non Happy-Hour discounts. */
  timeTo: text("time_to"),
  /** Happy Hour: JSON array of day numbers 0–6 (0 = Sunday). NULL = any day. */
  applicableDays: text("applicable_days"),
  /** BOGO: variant the customer must buy. NULL for non-BOGO discounts. */
  bogoBuyVariantId: integer("bogo_buy_variant_id"),
  /** BOGO: variant the customer gets discounted (free or partial). NULL for non-BOGO. */
  bogoGetVariantId: integer("bogo_get_variant_id"),
  /** BOGO: discount on the "get" item, percentage × 100 (10000 = fully free). */
  bogoGetDiscountPercentage: integer("bogo_get_discount_percentage").notNull().default(10000),
  createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
});

export const coupons = sqliteTable("coupons", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  branchId: text("branch_id"),
  code: text("code").notNull().unique(),
  discountType: text("discount_type").notNull(),
  value: integer("value").notNull(),
  minOrderAmount: integer("min_order_amount").notNull().default(0),
  maxDiscountCap: integer("max_discount_cap"),
  maxUses: integer("max_uses"),
  timesUsed: integer("times_used").notNull().default(0),
  validFrom: text("valid_from"),
  validUntil: text("valid_until"),
  isActive: integer("is_active").notNull().default(1),
  /** Sprint 24 (revision): 0 = no per-customer cap; positive = max times one customer can use. */
  perCustomerLimit: integer("per_customer_limit").notNull().default(0),
  createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
});

/**
 * Sprint 24 (revision) — per-customer usage of a coupon. UPSERTed on bill generation when
 * the coupon has `perCustomerLimit > 0` and a customer is linked to the order.
 */
export const couponCustomerUsage = sqliteTable(
  "coupon_customer_usage",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    couponId: integer("coupon_id").notNull(),
    customerId: integer("customer_id").notNull(),
    timesUsed: integer("times_used").notNull().default(0),
    updatedAt: text("updated_at").notNull().default(sql`(datetime('now'))`),
  },
  (t) => ({
    uniqueCouponCustomer: uniqueIndex("coupon_customer_usage_unique").on(t.couponId, t.customerId),
    idxCouponCustomer: index("idx_coupon_customer_usage").on(t.couponId, t.customerId),
  })
);
