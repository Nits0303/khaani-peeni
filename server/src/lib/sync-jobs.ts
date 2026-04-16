import { and, asc, eq, lt } from "drizzle-orm";
import { getDb, isDatabaseReady } from "../db";
import { syncEvents } from "../db/schema";
import { createConflictRecord } from "./sync-conflict";

const PRIORITY: Record<string, number> = {
  RECEIPT_GENERATED: 1,
  RECEIPT_VOIDED: 1,
  ORDER_CREATED: 2,
  ITEM_ADDED: 2,
  KOT_SENT: 2,
  ORDER_STATUS_CHANGED: 2,
  ORDER_COMPLETED: 2,
  STOCK_DEDUCTED: 3,
  WASTAGE_LOGGED: 3,
  LOW_STOCK_ALERT: 3,
  MENU_CHANGED: 4,
  CONFLICT_DETECTED: 5,
};

const sortEventsForCloud = (
  rows: { id: number; eventType: string; createdAt: string }[]
): typeof rows => {
  return [...rows].sort((a, b) => {
    const pa = PRIORITY[a.eventType] ?? 99;
    const pb = PRIORITY[b.eventType] ?? 99;
    if (pa !== pb) {
      return pa - pb;
    }
    return a.createdAt.localeCompare(b.createdAt);
  });
};

/** Simulated cloud ack: mark stale unprocessed rows as processed. Sprint 18 v1. */
const processSimulatedCloudQueue = (): void => {
  try {
    if (!isDatabaseReady()) {
      return;
    }
    const db = getDb();
    const cutoff = new Date(Date.now() - 5000).toISOString();
    const rows = db
      .select()
      .from(syncEvents)
      .where(and(eq(syncEvents.processed, 0), lt(syncEvents.createdAt, cutoff)))
      .all();
    if (rows.length === 0) {
      console.log("[sync_jobs] unprocessed sync_events (eligible): 0");
      return;
    }
    const sorted = sortEventsForCloud(rows);
    const now = new Date().toISOString();
    for (const r of sorted) {
      db.update(syncEvents).set({ processed: 1, cloudAckedAt: now }).where(eq(syncEvents.id, r.id)).run();
    }
    console.log(`[sync_jobs] simulated cloud ack for ${sorted.length} sync_events`);
  } catch (e) {
    console.error("[sync_jobs] processor error:", e);
  }
};

export const startSyncEventBackgroundJobs = (): void => {
  setInterval(() => {
    setImmediate(processSimulatedCloudQueue);
  }, 60_000);
};

export const processReconnectionSync = (): void => {
  setImmediate(() => {
    processSimulatedCloudQueue();
    detectReceiptConflictsFromSyncTable();
  });
};

const parsePayloadOrderId = (payloadStr: string): number | null => {
  try {
    const p = JSON.parse(payloadStr) as { order_id?: unknown; orderId?: unknown };
    const v = p.order_id ?? p.orderId;
    const n = typeof v === "number" ? v : Number.parseInt(String(v ?? ""), 10);
    return Number.isFinite(n) ? n : null;
  } catch {
    return null;
  }
};

/** Detect duplicate RECEIPT_GENERATED for same order from different devices (Sprint 18). */
export const detectReceiptConflictsFromSyncTable = (): void => {
  try {
    if (!isDatabaseReady()) {
      return;
    }
    const db = getDb();
    const rows = db.select().from(syncEvents).where(eq(syncEvents.eventType, "RECEIPT_GENERATED")).all();
    const byOrder = new Map<number, { deviceId: string; eventId: string; payload: string }[]>();
    for (const r of rows) {
      const oid = parsePayloadOrderId(r.payload);
      if (oid == null) {
        continue;
      }
      const list = byOrder.get(oid) ?? [];
      list.push({ deviceId: r.deviceId, eventId: r.eventId, payload: r.payload });
      byOrder.set(oid, list);
    }
    for (const [orderId, list] of byOrder) {
      const devices = new Set(list.map((x) => x.deviceId));
      if (list.length < 2 || devices.size < 2) {
        continue;
      }
      const a = list[0]!;
      const b = list[1]!;
      createConflictRecord({
        entityType: "order",
        entityId: orderId,
        versionA: { device_id: a.deviceId, raw: JSON.parse(a.payload) as object },
        versionB: { device_id: b.deviceId, raw: JSON.parse(b.payload) as object },
      });
    }
  } catch (e) {
    console.error("[sync_jobs] conflict detection:", e);
  }
};
