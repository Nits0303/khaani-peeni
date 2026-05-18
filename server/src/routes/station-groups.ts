import { Router } from "express";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { getDb, getSqlite } from "../db";
import { items, kitchens, stationGroupMembers, stationGroups } from "../db/schema";
import { sendError, sendSuccess } from "../lib/api-response";
import { insertAuditLog } from "../lib/audit-log";
import { toDisplayName } from "../lib/display-name";
import { emitKitchenUpdated } from "../lib/order-events";
import { checkAnyPermission, checkPermission } from "../lib/permissions";
import { recordSyncEventFromRequest } from "../lib/sync-event";

const router = Router();

const ROUTING_STRATEGIES = new Set(["ROUND_ROBIN", "LEAST_LOADED", "MANUAL"]);

const requireBranchId = (
  req: { branch?: { id?: string } | null },
  res: Parameters<typeof sendError>[0]
): string | null => {
  const id = req.branch?.id;
  if (!id) {
    sendError(res, 400, "BRANCH_CONTEXT_REQUIRED", "Select a branch to access this module.");
    return null;
  }
  return id;
};

const getUserId = (req: { auth?: { sub?: string } }): number | null => {
  const n = req.auth?.sub ? Number.parseInt(req.auth.sub, 10) : NaN;
  return Number.isFinite(n) ? n : null;
};

const serializeGroup = (
  db: ReturnType<typeof getDb>,
  branchId: string,
  row: typeof stationGroups.$inferSelect
) => {
  const members = db
    .select({
      kitchenId: stationGroupMembers.kitchenId,
      sortOrder: stationGroupMembers.sortOrder,
      kitchenName: kitchens.name,
      floorId: kitchens.floorId,
    })
    .from(stationGroupMembers)
    .innerJoin(kitchens, eq(stationGroupMembers.kitchenId, kitchens.id))
    .where(eq(stationGroupMembers.groupId, row.id))
    .orderBy(asc(stationGroupMembers.sortOrder), asc(stationGroupMembers.id))
    .all();
  return {
    id: row.id,
    name: row.name,
    routing_strategy: row.routingStrategy,
    is_active: row.isActive === 1,
    members: members.map((m) => ({
      kitchen_id: m.kitchenId,
      kitchen_name: m.kitchenName,
      floor_id: m.floorId,
      sort_order: m.sortOrder,
    })),
    created_at: row.createdAt,
    updated_at: row.updatedAt,
  };
};

const validateKitchenIds = (
  db: ReturnType<typeof getDb>,
  branchId: string,
  kitchenIds: number[]
): { ok: true } | { ok: false; message: string } => {
  if (kitchenIds.length < 2) {
    return { ok: false, message: "At least two kitchens are required in a station group." };
  }
  const rows = db
    .select({ id: kitchens.id })
    .from(kitchens)
    .where(and(eq(kitchens.branchId, branchId), inArray(kitchens.id, kitchenIds), eq(kitchens.isActive, 1)))
    .all();
  if (rows.length !== kitchenIds.length) {
    return { ok: false, message: "One or more kitchens are invalid or inactive for this branch." };
  }
  return { ok: true };
};

router.get("/", (req, res) => {
  if (!checkAnyPermission(req, res, ["ACCESS_SETTINGS", "ACCESS_ORDERS", "ACCESS_MENU"])) {
    return;
  }
  const branchId = requireBranchId(req, res);
  if (!branchId) {
    return;
  }
  const db = getDb();
  const rows = db
    .select()
    .from(stationGroups)
    .where(eq(stationGroups.branchId, branchId))
    .orderBy(asc(stationGroups.name))
    .all();
  sendSuccess(res, { station_groups: rows.map((r) => serializeGroup(db, branchId, r)) });
});

router.post("/", (req, res) => {
  if (!checkPermission(req, res, "CAN_MANAGE_KITCHENS")) {
    return;
  }
  const branchId = requireBranchId(req, res);
  if (!branchId) {
    return;
  }
  const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
  const name = typeof body.name === "string" ? toDisplayName(body.name) : "";
  if (!name) {
    sendError(res, 400, "INVALID_NAME", "Group name is required.");
    return;
  }
  const strategy =
    typeof body.routing_strategy === "string" ? body.routing_strategy.trim().toUpperCase() : "MANUAL";
  if (!ROUTING_STRATEGIES.has(strategy)) {
    sendError(res, 400, "INVALID_STRATEGY", "routing_strategy must be ROUND_ROBIN, LEAST_LOADED, or MANUAL.");
    return;
  }
  const idsRaw = body.kitchen_ids;
  if (!Array.isArray(idsRaw)) {
    sendError(res, 400, "INVALID_BODY", "kitchen_ids must be an array.");
    return;
  }
  const kitchenIds = [...new Set(idsRaw.map((x) => Number(x)).filter((n) => Number.isInteger(n)))];
  const db = getDb();
  const v = validateKitchenIds(db, branchId, kitchenIds);
  if (!v.ok) {
    sendError(res, 400, "INVALID_KITCHENS", v.message);
    return;
  }
  const dup = db
    .select({ id: stationGroups.id })
    .from(stationGroups)
    .where(and(eq(stationGroups.branchId, branchId), eq(stationGroups.name, name)))
    .get();
  if (dup) {
    sendError(res, 400, "DUPLICATE_NAME", "A station group with this name already exists.");
    return;
  }

  const sqlite = getSqlite();
  let newId = 0;
  sqlite.transaction(() => {
    const ins = db
      .insert(stationGroups)
      .values({ branchId, name, routingStrategy: strategy })
      .returning()
      .get();
    if (!ins) {
      throw new Error("INSERT_FAILED");
    }
    newId = ins.id;
    kitchenIds.forEach((kid, idx) => {
      db.insert(stationGroupMembers)
        .values({ groupId: ins.id, kitchenId: kid, sortOrder: idx })
        .run();
    });
  })();

  const created = db.select().from(stationGroups).where(eq(stationGroups.id, newId)).get();
  if (!created) {
    sendError(res, 500, "INSERT_FAILED", "Could not create station group.");
    return;
  }

  insertAuditLog({
    userId: getUserId(req),
    branchId,
    action: "STATION_GROUP_CREATED",
    entityType: "station_group",
    entityId: newId,
    oldValue: null,
    newValue: { name, routing_strategy: strategy, kitchen_ids: kitchenIds },
  });
  recordSyncEventFromRequest(req, "KITCHEN_UPDATED", { branch_id: branchId });
  emitKitchenUpdated({ branch_id: branchId });
  sendSuccess(res, serializeGroup(db, branchId, created), 201);
});

router.put("/:id", (req, res) => {
  if (!checkPermission(req, res, "CAN_MANAGE_KITCHENS")) {
    return;
  }
  const branchId = requireBranchId(req, res);
  if (!branchId) {
    return;
  }
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(id)) {
    sendError(res, 400, "INVALID_ID", "Invalid station group id.");
    return;
  }
  const db = getDb();
  const current = db
    .select()
    .from(stationGroups)
    .where(and(eq(stationGroups.id, id), eq(stationGroups.branchId, branchId)))
    .get();
  if (!current) {
    sendError(res, 404, "NOT_FOUND", "Station group not found.");
    return;
  }
  const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
  const updates: Partial<typeof stationGroups.$inferInsert> = {};
  if (typeof body.name === "string") {
    const n = toDisplayName(body.name);
    if (!n) {
      sendError(res, 400, "INVALID_NAME", "Group name cannot be empty.");
      return;
    }
    updates.name = n;
  }
  if (typeof body.routing_strategy === "string") {
    const s = body.routing_strategy.trim().toUpperCase();
    if (!ROUTING_STRATEGIES.has(s)) {
      sendError(res, 400, "INVALID_STRATEGY", "Invalid routing strategy.");
      return;
    }
    updates.routingStrategy = s;
  }

  const idsRaw = body.kitchen_ids;
  let kitchenIds: number[] | null = null;
  if (idsRaw !== undefined) {
    if (!Array.isArray(idsRaw)) {
      sendError(res, 400, "INVALID_BODY", "kitchen_ids must be an array.");
      return;
    }
    kitchenIds = [...new Set(idsRaw.map((x) => Number(x)).filter((n) => Number.isInteger(n)))];
    const v = validateKitchenIds(db, branchId, kitchenIds);
    if (!v.ok) {
      sendError(res, 400, "INVALID_KITCHENS", v.message);
      return;
    }
  }

  const sqlite = getSqlite();
  sqlite.transaction(() => {
    if (Object.keys(updates).length > 0) {
      db.update(stationGroups)
        .set({ ...updates, updatedAt: sql`(datetime('now'))` })
        .where(eq(stationGroups.id, id))
        .run();
    }
    if (kitchenIds) {
      db.delete(stationGroupMembers).where(eq(stationGroupMembers.groupId, id)).run();
      kitchenIds.forEach((kid, idx) => {
        db.insert(stationGroupMembers)
          .values({ groupId: id, kitchenId: kid, sortOrder: idx })
          .run();
      });
    }
  })();

  const updated = db.select().from(stationGroups).where(eq(stationGroups.id, id)).get();
  if (!updated) {
    sendError(res, 500, "UPDATE_FAILED", "Could not update station group.");
    return;
  }

  insertAuditLog({
    userId: getUserId(req),
    branchId,
    action: "STATION_GROUP_UPDATED",
    entityType: "station_group",
    entityId: id,
    oldValue: { name: current.name, routing_strategy: current.routingStrategy },
    newValue: { name: updated.name, routing_strategy: updated.routingStrategy, kitchen_ids: kitchenIds },
  });
  recordSyncEventFromRequest(req, "KITCHEN_UPDATED", { branch_id: branchId });
  emitKitchenUpdated({ branch_id: branchId });
  sendSuccess(res, serializeGroup(db, branchId, updated));
});

router.delete("/:id", (req, res) => {
  if (!checkPermission(req, res, "CAN_MANAGE_KITCHENS")) {
    return;
  }
  const branchId = requireBranchId(req, res);
  if (!branchId) {
    return;
  }
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(id)) {
    sendError(res, 400, "INVALID_ID", "Invalid station group id.");
    return;
  }
  const db = getDb();
  const current = db
    .select()
    .from(stationGroups)
    .where(and(eq(stationGroups.id, id), eq(stationGroups.branchId, branchId)))
    .get();
  if (!current) {
    sendError(res, 404, "NOT_FOUND", "Station group not found.");
    return;
  }
  const assigned = db
    .select({ c: sql<number>`count(*)` })
    .from(items)
    .where(and(eq(items.branchId, branchId), eq(items.stationGroupId, id)))
    .get();
  const n = Number(assigned?.c ?? 0);
  if (n > 0) {
    sendError(res, 400, "GROUP_HAS_ITEMS", `Please reassign ${n} item(s) from this group before deleting.`, {
      assigned_item_count: n,
    });
    return;
  }

  db.delete(stationGroups).where(eq(stationGroups.id, id)).run();
  insertAuditLog({
    userId: getUserId(req),
    branchId,
    action: "STATION_GROUP_DELETED",
    entityType: "station_group",
    entityId: id,
    oldValue: { name: current.name },
    newValue: null,
  });
  recordSyncEventFromRequest(req, "KITCHEN_UPDATED", { branch_id: branchId });
  emitKitchenUpdated({ branch_id: branchId });
  sendSuccess(res, { ok: true });
});

export const stationGroupsRouter = router;
