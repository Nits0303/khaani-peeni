import { sql } from "drizzle-orm";
import { check, index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { users } from "./auth";
import { branches } from "./branches";
import { customers } from "./customers";
import { modifiers } from "./menu";
import { variants } from "./menu";
import { restaurantTables } from "./tables";
import { kitchens } from "./kitchens";

export const orders = sqliteTable(
  "orders",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    orderType: text("order_type").notNull(),
    status: text("status").notNull().default("PENDING"),
    tableId: integer("table_id").references(() => restaurantTables.id),
    customerId: integer("customer_id").references(() => customers.id),
    customerName: text("customer_name"),
    customerPhone: text("customer_phone"),
    /** JSON object from dynamic ORDER custom fields (Sprint 19). */
    customFieldValues: text("custom_field_values"),
    deliveryAddress: text("delivery_address"),
    deliveryPerson: text("delivery_person"),
    tokenNumber: integer("token_number"),
    createdBy: integer("created_by")
      .notNull()
      .references(() => users.id),
    completedAt: text("completed_at"),
    /** Set when kitchen or staff triggers "food ready at pass" (floor notification). */
    foodReadyNotifiedAt: text("food_ready_notified_at"),
    cancelledAt: text("cancelled_at"),
    cancelledBy: integer("cancelled_by").references(() => users.id),
    cancelReason: text("cancel_reason"),
    taxCalcModeSnapshot: text("tax_calc_mode_snapshot").notNull(),
    branchId: text("branch_id").notNull(),
    /** Outlet-local calendar date (YYYY-MM-DD) for daily token numbering and filtering. */
    serviceDate: text("service_date").notNull(),
    /** Sprint 21 — active banquet order link (nullable). */
    banquetBookingId: integer("banquet_booking_id"),
    /**
     * Sprint 24 (revision) — id of the loyalty deal redeemed for this order, if any. NULL
     * means no deal was applied. Only one deal can be active per order at a time; switching
     * deals removes all previous loyalty reward order_items first.
     */
    loyaltyDealId: integer("loyalty_deal_id"),
    /**
     * Sprint 25 — id of the promo rule auto/manually applied to this order. NULL means no
     * promo was applied. Only one promo can be active per order at a time and a manual
     * bill-level discount and a promo are mutually exclusive.
     */
    appliedPromoId: integer("applied_promo_id"),
    createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
    updatedAt: text("updated_at").notNull().default(sql`(datetime('now'))`),
  },
  (table) => ({
    idxOrdersStatus: index("idx_orders_status").on(table.status, table.createdAt),
    idxOrdersTable: index("idx_orders_table").on(table.tableId, table.status),
    idxOrdersLoyaltyDeal: index("idx_orders_loyalty_deal").on(table.loyaltyDealId),
    idxOrdersAppliedPromo: index("idx_orders_applied_promo").on(table.appliedPromoId),
  })
);

export const orderItems = sqliteTable(
  "order_items",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    branchId: text("branch_id"),
    orderId: integer("order_id")
      .notNull()
      .references(() => orders.id),
    variantId: integer("variant_id")
      .notNull()
      .references(() => variants.id),
    itemNameSnapshot: text("item_name_snapshot").notNull(),
    variantNameSnapshot: text("variant_name_snapshot").notNull(),
    priceSnapshot: integer("price_snapshot").notNull(),
    isTaxableSnapshot: integer("is_taxable_snapshot").notNull(),
    quantity: integer("quantity").notNull(),
    notes: text("notes"),
    kotSentAt: text("kot_sent_at"),
    isCancelled: integer("is_cancelled").notNull().default(0),
    /**
     * Per-item "Cooked — notify floor" timestamp. Set when the kitchen marks this specific
     * line as ready at the pass. Independent of `orders.foodReadyNotifiedAt` (which remains
     * for legacy/analytics use). Survives new KOTs being sent on the same order.
     */
    foodReadyNotifiedAt: text("food_ready_notified_at"),
    /**
     * Sprint 24 (revision): 1 when this row was added as part of a redeemed loyalty deal.
     * `priceSnapshot` is forced to 0 in that case; the kitchen still gets a normal KOT and
     * the printed invoice shows the line with a "(Loyalty Deal)" suffix.
     */
    isLoyaltyReward: integer("is_loyalty_reward").notNull().default(0),
    /**
     * Sprint 24 (revision): variant's price at the time the loyalty item was added. Only
     * read when `isLoyaltyReward = 1` to compute GST on the gift (per Indian GST law,
     * goods given as loyalty rewards still attract output GST). Always 0 for paid items.
     */
    loyaltyGstBasePrice: integer("loyalty_gst_base_price").notNull().default(0),
    createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
  },
  (table) => ({
    idxOrderItemsOrder: index("idx_order_items_order").on(table.orderId),
    idxOrderItemsVariant: index("idx_order_items_variant").on(table.variantId),
    orderItemsQuantityPositive: check("order_items_quantity_positive", sql`${table.quantity} > 0`),
  })
);

export const orderItemModifiers = sqliteTable("order_item_modifiers", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  orderItemId: integer("order_item_id")
    .notNull()
    .references(() => orderItems.id),
  modifierId: integer("modifier_id")
    .notNull()
    .references(() => modifiers.id),
  modifierNameSnapshot: text("modifier_name_snapshot").notNull(),
  priceSnapshot: integer("price_snapshot").notNull(),
  quantity: integer("quantity").notNull().default(1),
});

export const kotBatches = sqliteTable("kot_batches", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  branchId: text("branch_id"),
  orderId: integer("order_id")
    .notNull()
    .references(() => orders.id),
  sentBy: integer("sent_by")
    .notNull()
    .references(() => users.id),
  sentAt: text("sent_at").notNull().default(sql`(datetime('now'))`),
  deliveryStatus: text("delivery_status").notNull().default("SENT"),
  retryCount: integer("retry_count").notNull().default(0),
  kotEventId: text("kot_event_id"),
  isCancellation: integer("is_cancellation").notNull().default(0),
  /**
   * Sprint 27 follow-up — per-batch "in process" timestamp. NULL = queued
   * (kitchen hasn't started this batch yet); ISO timestamp = the moment the
   * kitchen tapped "Mark in process" on this specific batch. This is decoupled
   * from `orders.status` so that a second KOT sent to an already-IN_PROCESS
   * order shows up as a fresh queued batch, not auto-marked in process.
   */
  kitchenStartedAt: text("kitchen_started_at"),
  /**
   * Sprint 28/29 — destination kitchen for this batch. Set at creation time.
   */
  kitchenId: integer("kitchen_id").references(() => kitchens.id),
  /** Sprint 29 — original kitchen before drag-and-drop redistribution; NULL if never moved. */
  originalKitchenId: integer("original_kitchen_id").references(() => kitchens.id),
});

export const kotBatchItems = sqliteTable("kot_batch_items", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  branchId: text("branch_id"),
  kotBatchId: integer("kot_batch_id")
    .notNull()
    .references(() => kotBatches.id),
  orderItemId: integer("order_item_id")
    .notNull()
    .references(() => orderItems.id),
  /** Sprint 29 — display routing after redistribution; NULL = use batch kitchen_id. */
  currentKitchenId: integer("current_kitchen_id").references(() => kitchens.id),
  /** Sprint 29 — when kitchen marked this line cooked (Kitchen Display). */
  cookedAt: text("cooked_at"),
});

export const kotItemRedistributions = sqliteTable(
  "kot_item_redistributions",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    kotBatchItemId: integer("kot_batch_item_id")
      .notNull()
      .references(() => kotBatchItems.id),
    fromKitchenId: integer("from_kitchen_id")
      .notNull()
      .references(() => kitchens.id),
    toKitchenId: integer("to_kitchen_id")
      .notNull()
      .references(() => kitchens.id),
    redistributedBy: integer("redistributed_by")
      .notNull()
      .references(() => users.id),
    redistributedAt: text("redistributed_at").notNull(),
    branchId: text("branch_id")
      .notNull()
      .references(() => branches.id),
  },
  (t) => ({
    idxBatchItem: index("idx_redistributions_batch_item").on(t.kotBatchItemId),
  })
);
