import { sql } from "drizzle-orm";
import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { users } from "./auth";

export const syncEvents = sqliteTable(
  "sync_events",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    branchId: text("branch_id"),
    eventId: text("event_id").notNull().unique(),
    eventType: text("event_type").notNull(),
    payload: text("payload").notNull(),
    deviceId: text("device_id").notNull(),
    userId: integer("user_id").references(() => users.id),
    processed: integer("processed").notNull().default(0),
    cloudAckedAt: text("cloud_acked_at"),
    createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
  },
  (table) => ({
    idxSyncEventsProcessed: index("idx_sync_events_processed").on(table.processed, table.createdAt),
  })
);
