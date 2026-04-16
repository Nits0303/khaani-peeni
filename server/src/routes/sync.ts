import { randomUUID } from "node:crypto";
import { Router } from "express";
import { and, asc, eq, sql } from "drizzle-orm";
import { getDb } from "../db";
import { syncConflicts, syncEvents } from "../db/schema";
import { insertAuditLog } from "../lib/audit-log";
import { sendError, sendSuccess } from "../lib/api-response";
import { checkPermission } from "../lib/permissions";
import { recordSyncEventFromRequest } from "../lib/sync-event";
import { voidLosingReceiptForOrderConflict } from "../lib/apply-conflict-resolution";
import { detectReceiptConflictsFromSyncTable } from "../lib/sync-jobs";
import { getConnectedDevicesInfo } from "../socket/socket-registry";

export const syncRouter = Router();

syncRouter.get("/status", (req, res) => {
  if (!checkPermission(req, res, "ACCESS_SETTINGS")) {
    return;
  }
  const db = getDb();
  const totalRow = db.select({ c: sql<number>`count(*)` }).from(syncEvents).get();
  const unRow = db.select({ c: sql<number>`count(*)` }).from(syncEvents).where(eq(syncEvents.processed, 0)).get();
  const oldest = db
    .select({ t: syncEvents.createdAt })
    .from(syncEvents)
    .where(eq(syncEvents.processed, 0))
    .orderBy(asc(syncEvents.createdAt))
    .limit(1)
    .get();
  const conflictRow = db
    .select({ c: sql<number>`count(*)` })
    .from(syncConflicts)
    .where(eq(syncConflicts.resolved, 0))
    .get();
  sendSuccess(res, {
    total_sync_events: Number(totalRow?.c ?? 0),
    unprocessed_count: Number(unRow?.c ?? 0),
    oldest_unprocessed_at: oldest?.t ?? null,
    pending_conflicts: Number(conflictRow?.c ?? 0),
    connected_devices: getConnectedDevicesInfo(),
  });
});

syncRouter.get("/conflicts", (req, res) => {
  if (!checkPermission(req, res, "CAN_CONFIGURE_SETTINGS")) {
    return;
  }
  const db = getDb();
  const rows = db
    .select()
    .from(syncConflicts)
    .where(eq(syncConflicts.resolved, 0))
    .orderBy(asc(syncConflicts.createdAt))
    .all();
  const out = rows.map((r) => {
    let parsed: unknown = {};
    try {
      parsed = JSON.parse(r.payload) as unknown;
    } catch {
      parsed = {};
    }
    return {
      conflict_id: r.conflictId,
      entity_type: r.entityType,
      entity_id: r.entityId,
      payload: parsed,
      created_at: r.createdAt,
    };
  });
  sendSuccess(res, { conflicts: out });
});

type ReconcileEventIn = {
  event_id?: string;
  event_type: string;
  payload: unknown;
  device_id: string;
  local_sequence_number?: number;
  created_at?: string;
};

syncRouter.post("/reconcile", (req, res) => {
  const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
  const events = body.events;
  if (!Array.isArray(events)) {
    sendError(res, 400, "VALIDATION_ERROR", "events array required.");
    return;
  }
  const db = getDb();
  let applied = 0;
  let duplicates = 0;

  const parsed: ReconcileEventIn[] = [];
  for (const e of events) {
    if (!e || typeof e !== "object") {
      continue;
    }
    const o = e as Record<string, unknown>;
    const eventType = typeof o.event_type === "string" ? o.event_type.trim() : "";
    const deviceId = typeof o.device_id === "string" ? o.device_id.trim() : "";
    if (!eventType || !deviceId) {
      continue;
    }
    parsed.push({
      event_id: typeof o.event_id === "string" ? o.event_id : undefined,
      event_type: eventType,
      payload: o.payload,
      device_id: deviceId,
      local_sequence_number: typeof o.local_sequence_number === "number" ? o.local_sequence_number : undefined,
      created_at: typeof o.created_at === "string" ? o.created_at : undefined,
    });
  }

  parsed.sort((a, b) => String(a.created_at ?? "").localeCompare(String(b.created_at ?? "")));

  const uid = req.auth?.sub ? Number.parseInt(req.auth.sub, 10) : null;
  const userId = Number.isFinite(uid ?? NaN) ? uid : null;

  for (const ev of parsed) {
    const eid = ev.event_id && /^[0-9a-f-]{36}$/i.test(ev.event_id) ? ev.event_id : randomUUID();
    const exists = db.select({ id: syncEvents.id }).from(syncEvents).where(eq(syncEvents.eventId, eid)).get();
    if (exists) {
      duplicates += 1;
      continue;
    }
    db.insert(syncEvents)
      .values({
        eventId: eid,
        eventType: ev.event_type,
        payload: JSON.stringify(ev.payload ?? {}),
        deviceId: ev.device_id,
        userId: userId ?? undefined,
        processed: 0,
        createdAt: ev.created_at ?? new Date().toISOString(),
      })
      .run();
    applied += 1;
  }

  let conflictCount = 0;
  if (applied > 0) {
    const before = db
      .select({ c: sql<number>`count(*)` })
      .from(syncConflicts)
      .where(eq(syncConflicts.resolved, 0))
      .get();
    const nBefore = Number(before?.c ?? 0);
    detectReceiptConflictsFromSyncTable();
    const after = db
      .select({ c: sql<number>`count(*)` })
      .from(syncConflicts)
      .where(eq(syncConflicts.resolved, 0))
      .get();
    conflictCount = Math.max(0, Number(after?.c ?? 0) - nBefore);
  }

  sendSuccess(res, {
    applied_count: applied,
    duplicate_count: duplicates,
    conflict_count: conflictCount,
  });
});

syncRouter.post("/resolve-conflict", (req, res) => {
  if (!checkPermission(req, res, "CAN_CONFIGURE_SETTINGS")) {
    return;
  }
  const userId = req.auth?.sub ? Number.parseInt(req.auth.sub, 10) : NaN;
  if (!Number.isFinite(userId)) {
    sendError(res, 401, "AUTH_REQUIRED", "Invalid session.");
    return;
  }
  const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
  const conflictId = typeof body.conflict_id === "string" ? body.conflict_id.trim() : "";
  const version = typeof body.selected_version === "string" ? body.selected_version.trim().toUpperCase() : "";
  if (!conflictId || (version !== "A" && version !== "B")) {
    sendError(res, 400, "VALIDATION_ERROR", "conflict_id and selected_version (A or B) required.");
    return;
  }

  const db = getDb();
  const row = db.select().from(syncConflicts).where(eq(syncConflicts.conflictId, conflictId)).get();
  if (!row || row.resolved === 1) {
    sendError(res, 404, "NOT_FOUND", "Conflict not found or already resolved.");
    return;
  }

  let parsedPayload: { version_a?: { raw?: unknown }; version_b?: { raw?: unknown } } = {};
  try {
    parsedPayload = JSON.parse(row.payload) as typeof parsedPayload;
  } catch {
    parsedPayload = {};
  }

  const apply = version === "A" || version === "B" ? version : "A";
  const { voided_receipt_id } = voidLosingReceiptForOrderConflict({
    entityType: row.entityType,
    entityId: row.entityId,
    selectedVersion: apply,
    payload: parsedPayload,
    resolvedByUserId: userId,
  });

  const now = new Date().toISOString();
  db.update(syncConflicts)
    .set({ resolved: 1, resolution: version, resolvedBy: userId, resolvedAt: now })
    .where(eq(syncConflicts.conflictId, conflictId))
    .run();

  insertAuditLog({
    userId,
    action: "CONFLICT_RESOLVED",
    entityType: "sync_conflict",
    entityId: row.id,
    oldValue: { conflict_id: conflictId, entity: row.entityType, entity_id: row.entityId },
    newValue: { selected_version: version, resolved_at: now, voided_receipt_id },
  });

  recordSyncEventFromRequest(req, "CONFLICT_RESOLVED", {
    conflict_id: conflictId,
    selected_version: version,
    voided_receipt_id,
  });

  sendSuccess(res, {
    conflict_id: conflictId,
    resolved: true,
    selected_version: version,
    voided_receipt_id,
  });
});
