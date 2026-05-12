import { sql } from "drizzle-orm";
import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { users } from "./auth";

export const auditLogs = sqliteTable(
  "audit_logs",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    userId: integer("user_id").references(() => users.id),
    branchId: text("branch_id"),
    action: text("action").notNull(),
    entityType: text("entity_type").notNull(),
    entityId: integer("entity_id"),
    oldValue: text("old_value"),
    newValue: text("new_value"),
    ipAddress: text("ip_address"),
    deviceId: text("device_id"),
    createdAt: text("created_at").notNull().default(sql`(datetime('now'))`),
  },
  (table) => ({
    idxAuditEntity: index("idx_audit_entity").on(table.entityType, table.entityId),
    idxAuditUser: index("idx_audit_user").on(table.userId, table.createdAt),
    idxAuditBranch: index("idx_audit_branch").on(table.branchId, table.createdAt),
  })
);
