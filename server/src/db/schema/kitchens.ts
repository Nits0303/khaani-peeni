import { sql } from "drizzle-orm";
import { index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import { branches } from "./branches";
import { floors } from "./infrastructure";

/**
 * Sprint 28 — physical kitchen stations a branch can route KOTs to. A branch in
 * SINGULAR mode always has exactly one Main Kitchen here; FLOOR_LOCKED and
 * UNIVERSAL mode branches can have many. The `mode` column mirrors the
 * branch-level `branch_kitchen_config.mode` value on every row for query
 * convenience — there is no per-kitchen mode override.
 */
export const kitchens = sqliteTable(
  "kitchens",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    branchId: text("branch_id")
      .notNull()
      .references(() => branches.id),
    name: text("name").notNull(),
    /** One of SINGULAR | FLOOR_LOCKED | UNIVERSAL. Mirrored from branch_kitchen_config. */
    mode: text("mode").notNull().default("SINGULAR"),
    /** Required for every kitchen (all routing modes). */
    floorId: integer("floor_id")
      .notNull()
      .references(() => floors.id),
    isActive: integer("is_active").notNull().default(1),
    /** Exactly one per branch — the seeded "Main Kitchen"; cannot be deactivated. */
    isMain: integer("is_main").notNull().default(0),
    /** When inactive with redirect deactivation, KOTs route here instead. */
    fallbackKitchenId: integer("fallback_kitchen_id"),
    /** 1 if auto-deactivated when switching branch mode to SINGULAR. */
    deactivatedByModeSwitch: integer("deactivated_by_mode_switch").notNull().default(0),
    /** 1 if created while branch was in SINGULAR (inactive until mode switch). */
    pendingSingularActivation: integer("pending_singular_activation").notNull().default(0),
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

/**
 * Sprint 28 — branch-level kitchen routing mode (one row per branch). Driving
 * source of truth for KOT routing decisions. `kitchens.mode` is denormalized
 * from here.
 */
export const branchKitchenConfig = sqliteTable(
  "branch_kitchen_config",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    branchId: text("branch_id")
      .notNull()
      .references(() => branches.id),
    mode: text("mode").notNull().default("SINGULAR"),
    updatedAt: text("updated_at").notNull().default(sql`(datetime('now'))`),
  },
  (t) => ({
    uqBranch: uniqueIndex("branch_kitchen_config_branch_unique").on(t.branchId),
  })
);
