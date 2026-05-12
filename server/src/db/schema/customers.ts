import { sql } from "drizzle-orm";
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const customers = sqliteTable("customers", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  branchId: text("branch_id"),
  name: text("name").notNull(),
  phone: text("phone").unique(),
  email: text("email").unique(),
  address: text("address"),
  /** JSON object from dynamic CUSTOMER custom fields (Sprint 19). */
  customFieldValues: text("custom_field_values"),
  /** JSON array of display names ever used on orders for this phone (deduped). */
  knownNames: text("known_names"),
  /** Current redeemable loyalty points balance (Sprint 24 revision — single global column). */
  loyaltyPoints: integer("loyalty_points").notNull().default(0),
  totalSpend: integer("total_spend").notNull().default(0),
  visitCount: integer("visit_count").notNull().default(0),
  lastVisit: text("last_visit"),
  /** Sprint 25 — optional date of birth (YYYY-MM-DD). Informational only. */
  birthday: text("birthday"),
  /** Sprint 25 — optional anniversary (YYYY-MM-DD). Informational only. */
  anniversary: text("anniversary"),
  isActive: integer("is_active").notNull().default(1),
  createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
  updatedAt: text("updated_at").notNull().default(sql`(datetime('now'))`),
});
