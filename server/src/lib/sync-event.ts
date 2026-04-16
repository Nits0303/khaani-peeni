import { randomUUID } from "node:crypto";
import type { Request } from "express";
import { getDb } from "../db";
import { syncEvents } from "../db/schema";

/** Fire-and-forget sync_events insert — never blocks or fails the caller. Sprint 18. */
export const recordSyncEvent = (input: {
  eventType: string;
  payload: unknown;
  deviceId: string;
  userId: number | null;
}): void => {
  setImmediate(() => {
    try {
      const db = getDb();
      db.insert(syncEvents).values({
        eventId: randomUUID(),
        eventType: input.eventType,
        payload: JSON.stringify(input.payload ?? {}),
        deviceId: input.deviceId,
        userId: input.userId ?? undefined,
        processed: 0,
      }).run();
    } catch (e) {
      console.error("[sync_events] insert failed:", e);
    }
  });
};

export const recordSyncEventFromRequest = (req: Request, eventType: string, payload: unknown): void => {
  const deviceId = typeof req.deviceId === "string" && req.deviceId ? req.deviceId : "unknown";
  const uid = req.auth?.sub ? Number.parseInt(req.auth.sub, 10) : NaN;
  const userId = Number.isFinite(uid) ? uid : null;
  recordSyncEvent({ eventType, payload, deviceId, userId });
};
