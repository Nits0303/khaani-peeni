import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { getDb } from "../db";
import { syncConflicts } from "../db/schema";
import { emitToRolesWithPermission } from "../socket/socket-registry";
import { recordSyncEvent } from "./sync-event";

export const createConflictRecord = (input: {
  entityType: string;
  entityId: number;
  versionA: { device_id: string; raw: object };
  versionB: { device_id: string; raw: object };
}): string | null => {
  try {
    const db = getDb();
    const dup = db
      .select()
      .from(syncConflicts)
      .where(and(eq(syncConflicts.entityType, input.entityType), eq(syncConflicts.entityId, input.entityId), eq(syncConflicts.resolved, 0)))
      .get();
    if (dup) {
      return null;
    }
    const conflictId = randomUUID();
    const payload = {
      conflict_id: conflictId,
      entity_type: input.entityType,
      entity_id: input.entityId,
      version_a: input.versionA,
      version_b: input.versionB,
      detected_at: new Date().toISOString(),
    };
    db.insert(syncConflicts)
      .values({
        conflictId,
        entityType: input.entityType,
        entityId: input.entityId,
        payload: JSON.stringify(payload),
        resolved: 0,
      })
      .run();
    recordSyncEvent({
      eventType: "CONFLICT_DETECTED",
      payload,
      deviceId: "system",
      userId: null,
    });
    emitToRolesWithPermission("CAN_CONFIGURE_SETTINGS", "CONFLICT_DETECTED", {
      conflict_id: conflictId,
      entityType: input.entityType,
      entity_type: input.entityType,
      entityId: input.entityId,
      entity_id: input.entityId,
      device1: input.versionA.device_id.slice(0, 8),
      device2: input.versionB.device_id.slice(0, 8),
    });
    return conflictId;
  } catch (e) {
    console.error("[sync_conflict] create failed:", e);
    return null;
  }
};
