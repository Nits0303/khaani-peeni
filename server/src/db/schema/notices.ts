import { sql } from "drizzle-orm";
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { users } from "./auth";

export const notices = sqliteTable("notices", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  branchId: text("branch_id"),
  title: text("title").notNull(),
  body: text("body").notNull(),
  priority: text("priority").notNull().default("NORMAL"),
  visibleToRoles: text("visible_to_roles").notNull(),
  isPinned: integer("is_pinned").notNull().default(0),
  createdBy: integer("created_by")
    .notNull()
    .references(() => users.id),
  expiresAt: text("expires_at"),
  createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
});
