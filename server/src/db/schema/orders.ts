import { sql } from "drizzle-orm";
import { check, index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { users } from "./auth";
import { customers } from "./customers";
import { modifiers } from "./menu";
import { variants } from "./menu";
import { restaurantTables } from "./tables";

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
    cancelledAt: text("cancelled_at"),
    cancelledBy: integer("cancelled_by").references(() => users.id),
    cancelReason: text("cancel_reason"),
    taxCalcModeSnapshot: text("tax_calc_mode_snapshot").notNull(),
    branchId: text("branch_id").notNull(),
    /** Outlet-local calendar date (YYYY-MM-DD) for daily token numbering and filtering. */
    serviceDate: text("service_date").notNull(),
    createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
    updatedAt: text("updated_at").notNull().default(sql`(datetime('now'))`),
  },
  (table) => ({
    idxOrdersStatus: index("idx_orders_status").on(table.status, table.createdAt),
    idxOrdersTable: index("idx_orders_table").on(table.tableId, table.status),
  })
);

export const orderItems = sqliteTable(
  "order_items",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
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
});

export const kotBatchItems = sqliteTable("kot_batch_items", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  kotBatchId: integer("kot_batch_id")
    .notNull()
    .references(() => kotBatches.id),
  orderItemId: integer("order_item_id")
    .notNull()
    .references(() => orderItems.id),
});
