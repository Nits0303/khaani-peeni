import { sql } from "drizzle-orm";
import { index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import { branches } from "./branches";
import { floors } from "./infrastructure";

/** Sprint 29 — one row per branch: SINGULAR | MENU | FLOOR */
export const kitchenConfig = sqliteTable(
  "kitchen_config",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    branchId: text("branch_id")
      .notNull()
      .references(() => branches.id),
    routingMode: text("routing_mode").notNull().default("SINGULAR"),
    updatedAt: text("updated_at").notNull().default(sql`(datetime('now'))`),
  },
  (t) => ({
    uqBranch: uniqueIndex("kitchen_config_branch_unique").on(t.branchId),
  })
);

/**
 * Sprint 29 — physical kitchen stations. Mandatory `floor_id`. Branch routing is
 * `kitchen_config.routing_mode`.
 */
export const kitchens = sqliteTable(
  "kitchens",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    branchId: text("branch_id")
      .notNull()
      .references(() => branches.id),
    name: text("name").notNull(),
    floorId: integer("floor_id")
      .notNull()
      .references(() => floors.id),
    isMain: integer("is_main").notNull().default(0),
    isActive: integer("is_active").notNull().default(1),
    fallbackKitchenId: integer("fallback_kitchen_id"),
    deactivatedByModeSwitch: integer("deactivated_by_mode_switch").notNull().default(0),
    createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
    updatedAt: text("updated_at").notNull().default(sql`(datetime('now'))`),
  },
  (t) => ({
    idxBranchActive: index("idx_kitchens_branch").on(t.branchId, t.isActive),
    idxFloor: index("idx_kitchens_floor").on(t.floorId),
    idxFallback: index("idx_kitchens_fallback").on(t.fallbackKitchenId),
    uqBranchName: uniqueIndex("kitchens_branch_name_unique").on(t.branchId, t.name),
  })
);

export const stationGroups = sqliteTable(
  "station_groups",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    branchId: text("branch_id")
      .notNull()
      .references(() => branches.id),
    name: text("name").notNull(),
    routingStrategy: text("routing_strategy").notNull().default("MANUAL"),
    roundRobinLastKitchenId: integer("round_robin_last_kitchen_id"),
    isActive: integer("is_active").notNull().default(1),
    createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
    updatedAt: text("updated_at").notNull().default(sql`(datetime('now'))`),
  },
  (t) => ({
    uqBranchName: uniqueIndex("station_groups_branch_name_unique").on(t.branchId, t.name),
    idxBranchActive: index("idx_station_groups_branch").on(t.branchId, t.isActive),
  })
);

export const stationGroupMembers = sqliteTable(
  "station_group_members",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    groupId: integer("group_id")
      .notNull()
      .references(() => stationGroups.id, { onDelete: "cascade" }),
    kitchenId: integer("kitchen_id")
      .notNull()
      .references(() => kitchens.id),
    sortOrder: integer("sort_order").notNull().default(0),
  },
  (t) => ({
    uqGroupKitchen: uniqueIndex("station_group_members_group_kitchen_unique").on(t.groupId, t.kitchenId),
    idxGroup: index("idx_sgm_group").on(t.groupId),
    idxKitchen: index("idx_sgm_kitchen").on(t.kitchenId),
  })
);
