import { sql } from "drizzle-orm";
import { index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import { users } from "./auth";

export const syncConflicts = sqliteTable(
  "sync_conflicts",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    conflictId: text("conflict_id").notNull(),
    entityType: text("entity_type").notNull(),
    entityId: integer("entity_id").notNull(),
    payload: text("payload").notNull(),
    resolved: integer("resolved").notNull().default(0),
    resolution: text("resolution"),
    resolvedBy: integer("resolved_by").references(() => users.id),
    resolvedAt: text("resolved_at"),
    createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
  },
  (table) => ({
    conflictIdUnique: uniqueIndex("sync_conflicts_conflict_id_unique").on(table.conflictId),
    idxResolved: index("idx_sync_conflicts_resolved").on(table.resolved),
  })
);
