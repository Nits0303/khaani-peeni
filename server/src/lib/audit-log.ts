import { getDb } from "../db";
import { auditLogs } from "../db/schema";

export const insertAuditLog = (params: {
  userId: number | null;
  branchId?: string | null;
  action: string;
  entityType: string;
  entityId: number | null;
  oldValue: unknown;
  newValue: unknown;
}): void => {
  const db = getDb();
  db.insert(auditLogs)
    .values({
      userId: params.userId,
      branchId: params.branchId ?? null,
      action: params.action,
      entityType: params.entityType,
      entityId: params.entityId,
      oldValue:
        params.oldValue === null || params.oldValue === undefined
          ? null
          : JSON.stringify(params.oldValue),
      newValue:
        params.newValue === null || params.newValue === undefined
          ? null
          : JSON.stringify(params.newValue),
    })
    .run();
};
