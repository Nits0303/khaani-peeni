import { sql } from "drizzle-orm";
import { check, index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

export const categories = sqliteTable(
  "categories",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    branchId: text("branch_id"),
    name: text("name").notNull(),
    sortOrder: integer("sort_order").notNull().default(0),
    isActive: integer("is_active").notNull().default(1),
    createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
    updatedAt: text("updated_at").notNull().default(sql`(datetime('now'))`),
  },
  (table) => ({
    idxCategoriesSort: index("idx_categories_sort").on(table.isActive, table.sortOrder),
  })
);

export const items = sqliteTable(
  "items",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    branchId: text("branch_id"),
    categoryId: integer("category_id")
      .notNull()
      .references(() => categories.id),
    name: text("name").notNull(),
    isTaxable: integer("is_taxable").notNull().default(1),
    showInMenu: integer("show_in_menu").notNull().default(1),
    isActive: integer("is_active").notNull().default(1),
    sortOrder: integer("sort_order").notNull().default(0),
    createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
    updatedAt: text("updated_at").notNull().default(sql`(datetime('now'))`),
  },
  (table) => ({
    idxItemsCategory: index("idx_items_category").on(table.categoryId, table.isActive),
  })
);

export const variants = sqliteTable(
  "variants",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    branchId: text("branch_id"),
    itemId: integer("item_id")
      .notNull()
      .references(() => items.id),
    name: text("name").notNull(),
    price: integer("price").notNull(),
    isActive: integer("is_active").notNull().default(1),
    sortOrder: integer("sort_order").notNull().default(0),
    hasRecipe: integer("has_recipe").notNull().default(0),
    createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
    updatedAt: text("updated_at").notNull().default(sql`(datetime('now'))`),
  },
  (table) => ({
    variantsItemNameUnique: uniqueIndex("variants_item_id_name_unique").on(table.itemId, table.name),
    variantsPricePositive: check("variants_price_positive", sql`${table.price} > 0`),
  })
);

export const modifiers = sqliteTable("modifiers", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  branchId: text("branch_id"),
  itemId: integer("item_id")
    .notNull()
    .references(() => items.id),
  name: text("name").notNull(),
  price: integer("price").notNull().default(0),
  isActive: integer("is_active").notNull().default(1),
  createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
});
