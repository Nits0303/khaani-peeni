import { sql } from "drizzle-orm";
import { check, index, integer, real, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import { users } from "./auth";
import { items, modifiers, variants } from "./menu";

export const ingredientCategories = sqliteTable("ingredient_categories", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull().unique(),
  sortOrder: integer("sort_order").notNull().default(0),
  supplierId: integer("supplier_id"),
});

export const ingredients = sqliteTable(
  "ingredients",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    branchId: text("branch_id"),
    name: text("name").notNull(),
    /** Normalized for uniqueness: trim, lowercase, collapsed spaces (see `normalizeIngredientNameKey`). */
    nameKey: text("name_key").notNull(),
    unit: text("unit").notNull(),
    categoryId: integer("category_id").references(() => ingredientCategories.id),
    currentStock: real("current_stock").notNull().default(0),
    lowStockThreshold: real("low_stock_threshold").notNull().default(0),
    isActive: integer("is_active").notNull().default(1),
    createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
    updatedAt: text("updated_at").notNull().default(sql`(datetime('now'))`),
  },
  (table) => ({
    nameKeyUnique: uniqueIndex("ingredients_name_key_unique").on(table.nameKey),
  })
);

export const recipeTemplates = sqliteTable("recipe_templates", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull().unique(),
  createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
});

export const recipeTemplateLines = sqliteTable(
  "recipe_template_lines",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    templateId: integer("template_id")
      .notNull()
      .references(() => recipeTemplates.id, { onDelete: "cascade" }),
    ingredientId: integer("ingredient_id")
      .notNull()
      .references(() => ingredients.id),
    quantity: real("quantity").notNull(),
  },
  (table) => ({
    templateLineQtyPositive: check(
      "recipe_template_lines_quantity_positive",
      sql`${table.quantity} > 0`
    ),
    templateIngredientUnique: uniqueIndex("recipe_template_lines_template_ingredient_unique").on(
      table.templateId,
      table.ingredientId
    ),
  })
);

export const recipeIngredients = sqliteTable(
  "recipe_ingredients",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    variantId: integer("variant_id")
      .notNull()
      .references(() => variants.id),
    /** Raw stock ingredient (mutually exclusive with internalItemId). */
    ingredientId: integer("ingredient_id").references(() => ingredients.id),
    /** Internal menu item (show_in_menu = 0) used as sub-recipe line. */
    internalItemId: integer("internal_item_id").references(() => items.id),
    quantity: real("quantity").notNull(),
  },
  (table) => ({
    recipeQuantityPositive: check("recipe_ingredients_quantity_positive", sql`${table.quantity} > 0`),
    recipeTargetXor: check(
      "recipe_ingredients_target_xor",
      sql`(${table.ingredientId} IS NOT NULL AND ${table.internalItemId} IS NULL) OR (${table.ingredientId} IS NULL AND ${table.internalItemId} IS NOT NULL)`
    ),
  })
);

export const modifierIngredients = sqliteTable(
  "modifier_ingredients",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    modifierId: integer("modifier_id")
      .notNull()
      .references(() => modifiers.id),
    ingredientId: integer("ingredient_id").references(() => ingredients.id),
    internalItemId: integer("internal_item_id").references(() => items.id),
    quantity: real("quantity").notNull(),
  },
  (table) => ({
    modifierQuantityPositive: check("modifier_ingredients_quantity_positive", sql`${table.quantity} > 0`),
    modifierTargetXor: check(
      "modifier_ingredients_target_xor",
      sql`(${table.ingredientId} IS NOT NULL AND ${table.internalItemId} IS NULL) OR (${table.ingredientId} IS NULL AND ${table.internalItemId} IS NOT NULL)`
    ),
  })
);

export const stockLedger = sqliteTable(
  "stock_ledger",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    branchId: text("branch_id"),
    ingredientId: integer("ingredient_id").references(() => ingredients.id, { onDelete: "set null" }),
    /** Preserved when the ingredient row is deleted (join uses live name while id is set). */
    ingredientNameSnapshot: text("ingredient_name_snapshot"),
    ingredientUnitSnapshot: text("ingredient_unit_snapshot"),
    entryType: text("entry_type").notNull(),
    quantityChange: real("quantity_change").notNull(),
    stockBefore: real("stock_before").notNull(),
    stockAfter: real("stock_after").notNull(),
    referenceType: text("reference_type"),
    referenceId: integer("reference_id"),
    performedBy: integer("performed_by")
      .notNull()
      .references(() => users.id),
    notes: text("notes"),
    createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
  },
  (table) => ({
    idxStockLedgerIngredient: index("idx_stock_ledger_ingredient").on(table.ingredientId, table.createdAt),
  })
);

export const wastageLog = sqliteTable(
  "wastage_log",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    branchId: text("branch_id"),
    ingredientId: integer("ingredient_id").references(() => ingredients.id, { onDelete: "set null" }),
    ingredientNameSnapshot: text("ingredient_name_snapshot"),
    ingredientUnitSnapshot: text("ingredient_unit_snapshot"),
    quantity: real("quantity").notNull(),
    reason: text("reason"),
    loggedBy: integer("logged_by")
      .notNull()
      .references(() => users.id),
    createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
  },
  (table) => ({
    wastageQuantityPositive: check("wastage_log_quantity_positive", sql`${table.quantity} > 0`),
  })
);
