import { sql } from "drizzle-orm";
import { index, integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { branches } from "./branches";
import { categories, items } from "./menu";

/**
 * Sprint 25 — Promo Rules. Time/day/effective-date scoped automatic discounts that can
 * target the entire menu, a set of categories, or specific items, optionally exclude
 * service modes (DINE_IN / TAKEAWAY / DELIVERY), and apply either as a single bill-level
 * discount or per matching line.
 *
 * Coexists with the existing `discounts` table — promo rules are auto-applied (with
 * cashier override) on the right panel, while the legacy HAPPY_HOUR / BOGO subtypes
 * remain available as cashier-picked manual discounts.
 *
 * `discount_value` follows the same convention as `discounts.bogoGetDiscountPercentage`:
 *   - PERCENTAGE: percent × 100 (e.g. 10% = 1000, 50% = 5000)
 *   - FLAT:       paise (e.g. ₹100 = 10000)
 */
export const promoRules = sqliteTable(
  "promo_rules",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    branchId: text("branch_id")
      .notNull()
      .references(() => branches.id),
    name: text("name").notNull(),
    /** TIME_BASED | DAY_BASED | COMBINED */
    ruleMode: text("rule_mode").notNull().default("COMBINED"),
    /** JSON array of day codes "MON".."SUN". NULL or "[]" when rule_mode = TIME_BASED. */
    applicableDays: text("applicable_days"),
    /** Outlet-local HH:MM start. NULL when rule_mode = DAY_BASED. */
    timeFrom: text("time_from"),
    /** Outlet-local HH:MM end. NULL when rule_mode = DAY_BASED. */
    timeTo: text("time_to"),
    /** YYYY-MM-DD outlet-local start of effective range. NULL = no lower bound. */
    effectiveFrom: text("effective_from"),
    /** YYYY-MM-DD outlet-local end of effective range. NULL = no upper bound. */
    effectiveUntil: text("effective_until"),
    /** ALL | CATEGORY | SPECIFIC */
    appliesTo: text("applies_to").notNull().default("ALL"),
    /** JSON array of "DINE_IN" / "TAKEAWAY" / "DELIVERY" modes EXCLUDED from this promo. */
    excludedServiceModes: text("excluded_service_modes"),
    /** PERCENTAGE | FLAT */
    discountType: text("discount_type").notNull().default("PERCENTAGE"),
    /** Percentage × 100 OR paise depending on discount_type. */
    discountValue: integer("discount_value").notNull(),
    /** ONE_BILL | PER_LINE */
    applicationMode: text("application_mode").notNull().default("ONE_BILL"),
    isActive: integer("is_active").notNull().default(1),
    createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
    updatedAt: text("updated_at").notNull().default(sql`(datetime('now'))`),
  },
  (t) => ({
    idxPromoBranch: index("idx_promo_rules_branch").on(t.branchId, t.isActive),
  })
);

/** Categories targeted when applies_to = CATEGORY. */
export const promoRuleCategories = sqliteTable(
  "promo_rule_categories",
  {
    promoRuleId: integer("promo_rule_id")
      .notNull()
      .references(() => promoRules.id, { onDelete: "cascade" }),
    categoryId: integer("category_id")
      .notNull()
      .references(() => categories.id),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.promoRuleId, t.categoryId] }),
    idxPromoCat: index("idx_promo_rule_categories_promo").on(t.promoRuleId),
  })
);

/** Items targeted when applies_to = SPECIFIC. */
export const promoRuleItems = sqliteTable(
  "promo_rule_items",
  {
    promoRuleId: integer("promo_rule_id")
      .notNull()
      .references(() => promoRules.id, { onDelete: "cascade" }),
    itemId: integer("item_id")
      .notNull()
      .references(() => items.id),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.promoRuleId, t.itemId] }),
    idxPromoItems: index("idx_promo_rule_items_promo").on(t.promoRuleId),
  })
);
