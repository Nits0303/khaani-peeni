import { sql } from "drizzle-orm";
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const outletConfig = sqliteTable("outlet_config", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  shopName: text("shop_name").notNull(),
  businessType: text("business_type").notNull(),
  currencySymbol: text("currency_symbol").notNull(),
  currencyCode: text("currency_code").notNull(),
  timezone: text("timezone").notNull(),
  gstin: text("gstin"),
  fssaiNumber: text("fssai_number"),
  address: text("address"),
  phone: text("phone"),
  email: text("email"),
  logoPath: text("logo_path"),
  taxMode: text("tax_mode").notNull().default("EXCLUSIVE"),
  taxCalcMode: text("tax_calc_mode").notNull().default("ON_DISCOUNTED"),
  gstRate: integer("gst_rate").notNull().default(500),
  branchId: text("branch_id").notNull(),
  setupComplete: integer("setup_complete").notNull().default(0),
  dailySalesTarget: integer("daily_sales_target"),
  /** Kitchen profile for starter packs & defaults (Sprint 14A). */
  kitchenPrimaryCuisine: text("kitchen_primary_cuisine"),
  kitchenSecondaryCuisine: text("kitchen_secondary_cuisine"),
  kitchenVegProfile: text("kitchen_veg_profile").default("mixed"),
  kitchenConceptFlags: text("kitchen_concept_flags"),
  kitchenStarterPacksAppliedAt: text("kitchen_starter_packs_applied_at"),
  updatedAt: text("updated_at").notNull().default(sql`(datetime('now'))`),
});

export const paymentModes = sqliteTable("payment_modes", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull().unique(),
  isActive: integer("is_active").notNull().default(1),
  sortOrder: integer("sort_order").notNull().default(0),
  createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
  updatedAt: text("updated_at").notNull().default(sql`(datetime('now'))`),
});

export const additionalCharges = sqliteTable("additional_charges", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  chargeType: text("charge_type").notNull(),
  value: integer("value").notNull(),
  isActive: integer("is_active").notNull().default(1),
  applyTo: text("apply_to").notNull().default("ALL"),
  createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
  updatedAt: text("updated_at").notNull().default(sql`(datetime('now'))`),
});

export const customFields = sqliteTable("custom_fields", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  fieldName: text("field_name").notNull(),
  fieldType: text("field_type").notNull(),
  appliesTo: text("applies_to").notNull(),
  isRequired: integer("is_required").notNull().default(0),
  isActive: integer("is_active").notNull().default(1),
  createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
});
