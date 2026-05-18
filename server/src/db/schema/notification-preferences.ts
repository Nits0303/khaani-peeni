import { sql } from "drizzle-orm";
import { integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import { branches } from "./branches";
import { roles } from "./auth";

export const notificationPreferences = sqliteTable(
  "notification_preferences",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    branchId: text("branch_id")
      .notNull()
      .references(() => branches.id),
    roleId: integer("role_id")
      .notNull()
      .references(() => roles.id),
    notificationType: text("notification_type").notNull(),
    isEnabled: integer("is_enabled").notNull().default(1),
  },
  (t) => ({
    branchRoleTypeUnique: uniqueIndex("notification_preferences_branch_role_type_unique").on(
      t.branchId,
      t.roleId,
      t.notificationType
    ),
  })
);

export const notificationBatchConfig = sqliteTable(
  "notification_batch_config",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    branchId: text("branch_id")
      .notNull()
      .references(() => branches.id),
    stockBatchingEnabled: integer("stock_batching_enabled").notNull().default(0),
    stockBatchIntervalMinutes: integer("stock_batch_interval_minutes").notNull().default(30),
    updatedAt: text("updated_at")
      .notNull()
      .default(sql`(datetime('now'))`),
  },
  (t) => ({
    branchUnique: uniqueIndex("notification_batch_config_branch_unique").on(t.branchId),
  })
);
