import type { Request } from "express";
import { Router } from "express";
import { and, asc, eq, exists, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { getDb } from "../db";
import { orderItems, orders, outletConfig, receipts, restaurantTables, sections, mergedTableMembers, mergedTables } from "../db/schema";
import { insertAuditLog } from "../lib/audit-log";
import { toDisplayName } from "../lib/display-name";
import { sendError, sendSuccess } from "../lib/api-response";
import { emitOrderCreated, emitTablesDetached, emitTablesMerged } from "../lib/order-events";
import { outletLocalDateString } from "../lib/outlet-time";
import { checkAnyPermission, checkPermission } from "../lib/permissions";
import { recordSyncEventFromRequest } from "../lib/sync-event";

const router = Router();

const ACTIVE_ORDER_STATUSES = ["PENDING", "IN_PROCESS", "COMPLETED"] as const;
const OCCUPIED_ORDER_STATUSES = ["PENDING", "IN_PROCESS", "COMPLETED", "BILLED"] as const;
const DELETE_BLOCK_STATUSES = ["PENDING", "IN_PROCESS"] as const;

type DeleteScenario = "hard" | "soft" | "blocked";

const tableDeleteScenario = (tableId: number): DeleteScenario => {
  const db = getDb();
  const rows = db
    .select({ id: orders.id })
    .from(orders)
    .where(eq(orders.tableId, tableId))
    .all();
  if (rows.length === 0) {
    return "hard";
  }
  const blockedByActiveInProgress = db
    .select({ one: sql<number>`1` })
    .from(orders)
    .innerJoin(orderItems, eq(orderItems.orderId, orders.id))
    .where(
      and(
        eq(orders.tableId, tableId),
        inArray(orders.status, [...DELETE_BLOCK_STATUSES]),
        eq(orderItems.isCancelled, 0)
      )
    )
    .limit(1)
    .get();
  if (blockedByActiveInProgress != null) {
    return "blocked";
  }
  return "soft";
};

const isTableOccupied = (tableId: number, branchId: string | null, serviceDate: string): boolean => {
  const db = getDb();
  const unpaidReceiptExists = exists(
    db
      .select({ id: receipts.id })
      .from(receipts)
      .where(and(eq(receipts.orderId, orders.id), isNull(receipts.voidedAt), ne(receipts.paymentStatus, "PAID")))
  );
  const row = db
    .select({ one: sql<number>`1` })
    .from(orders)
    .innerJoin(orderItems, eq(orderItems.orderId, orders.id))
    .where(
      and(
        eq(orders.tableId, tableId),
        branchId ? eq(orders.branchId, branchId) : undefined,
        eq(orders.serviceDate, serviceDate),
        inArray(orders.status, [...OCCUPIED_ORDER_STATUSES]),
        or(ne(orders.status, "BILLED"), unpaidReceiptExists),
        eq(orderItems.isCancelled, 0)
      )
    )
    .limit(1)
    .get();
  return row != null;
};

router.get("/", (req, res) => {
  if (!checkPermission(req, res, "ACCESS_ORDERS")) {
    return;
  }
  const branchId = req.branch?.id ?? null;
  const db = getDb();
  const outlet = db.select().from(outletConfig).limit(1).get();
  const serviceDate = outletLocalDateString(outlet?.timezone || "UTC");
  const tables = branchId
    ? db.select().from(restaurantTables).where(eq(restaurantTables.branchId, branchId)).all()
    : db.select().from(restaurantTables).all();
  const payload = tables.map((t) => ({
    id: t.id,
    name: t.name,
    seats: t.seats,
    seat_count: t.seatCount,
    isActive: Boolean(t.isActive),
    isOccupied: isTableOccupied(t.id, branchId, serviceDate),
    deleteScenario: tableDeleteScenario(t.id),
  }));
  sendSuccess(res, payload);
});

router.post("/", (req, res) => {
  if (!checkAnyPermission(req, res, ["CAN_CONFIGURE_SETTINGS", "CAN_MANAGE_TABLES"])) {
    return;
  }
  const nameRaw = typeof req.body?.name === "string" ? toDisplayName(req.body.name) : "";
  const seatsRaw = req.body?.seats;
  const seats =
    typeof seatsRaw === "number"
      ? Math.trunc(seatsRaw)
      : typeof seatsRaw === "string" && seatsRaw.trim() !== ""
        ? Number.parseInt(seatsRaw, 10)
        : NaN;
  if (!nameRaw) {
    sendError(res, 400, "INVALID_NAME", "Table name is required.");
    return;
  }
  if (!Number.isFinite(seats) || seats < 1 || seats > 50) {
    sendError(res, 400, "INVALID_SEATS", "Seats must be between 1 and 50.");
    return;
  }
  const db = getDb();
  const defaultSection = db.select().from(sections).orderBy(asc(sections.id)).limit(1).get();
  const result = db
    .insert(restaurantTables)
    .values({
      name: nameRaw,
      seats,
      seatCount: seats,
      isActive: 1,
      floorId: defaultSection?.floorId ?? null,
      sectionId: defaultSection?.id ?? null,
      canvasX: 100,
      canvasY: 100,
      shape: "square",
      canvasWidth: 120,
      canvasHeight: 120,
    })
    .run();
  const id = Number(result.lastInsertRowid);
  const created = db.select().from(restaurantTables).where(eq(restaurantTables.id, id)).get();
  if (!created) {
    sendError(res, 500, "CREATE_FAILED", "Could not create table.");
    return;
  }
  const userId = req.auth?.sub ? Number.parseInt(req.auth.sub, 10) : null;
  insertAuditLog({
    userId: Number.isFinite(userId) ? userId : null,
    action: "TABLE_CREATED",
    entityType: "table",
    entityId: id,
    oldValue: null,
    newValue: { id: created.id, name: created.name, seats: created.seats, isActive: Boolean(created.isActive) },
  });
  sendSuccess(res, {
    id: created.id,
    name: created.name,
    seats: created.seats,
    isActive: Boolean(created.isActive),
    isOccupied: false,
    deleteScenario: "hard" as DeleteScenario,
  });
});

router.put("/:id", (req, res) => {
  if (!checkAnyPermission(req, res, ["CAN_CONFIGURE_SETTINGS", "CAN_MANAGE_TABLES"])) {
    return;
  }
  const id = Number.parseInt(String(req.params.id), 10);
  if (!Number.isFinite(id)) {
    sendError(res, 400, "INVALID_ID", "Invalid table id.");
    return;
  }
  const db = getDb();
  const current = db.select().from(restaurantTables).where(eq(restaurantTables.id, id)).get();
  if (!current) {
    sendError(res, 404, "NOT_FOUND", "Table not found.");
    return;
  }
  const outlet = db.select().from(outletConfig).limit(1).get();
  const serviceDate = outletLocalDateString(outlet?.timezone || "UTC");
  const branchId = req.branch?.id ?? current.branchId ?? null;
  const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
  const patch: { name?: string; seats?: number; seatCount?: number } = {};
  if (typeof body.name === "string") {
    const n = toDisplayName(body.name);
    if (!n) {
      sendError(res, 400, "INVALID_NAME", "Table name cannot be empty.");
      return;
    }
    patch.name = n;
  }
  if (body.seats !== undefined) {
    const seats =
      typeof body.seats === "number"
        ? Math.trunc(body.seats)
        : typeof body.seats === "string" && body.seats.trim() !== ""
          ? Number.parseInt(body.seats, 10)
          : NaN;
    if (!Number.isFinite(seats) || seats < 1 || seats > 50) {
      sendError(res, 400, "INVALID_SEATS", "Seats must be between 1 and 50.");
      return;
    }
    patch.seats = seats;
    patch.seatCount = seats;
  }
  if (Object.keys(patch).length === 0) {
    sendSuccess(res, {
      id: current.id,
      name: current.name,
      seats: current.seats,
      isActive: Boolean(current.isActive),
      isOccupied: isTableOccupied(current.id, branchId, serviceDate),
      deleteScenario: tableDeleteScenario(current.id),
    });
    return;
  }
  db.update(restaurantTables).set(patch).where(eq(restaurantTables.id, id)).run();
  const updated = db.select().from(restaurantTables).where(eq(restaurantTables.id, id)).get();
  if (!updated) {
    sendError(res, 500, "UPDATE_FAILED", "Could not update table.");
    return;
  }
  const userId = req.auth?.sub ? Number.parseInt(req.auth.sub, 10) : null;
  insertAuditLog({
    userId: Number.isFinite(userId) ? userId : null,
    action: "TABLE_UPDATED",
    entityType: "table",
    entityId: id,
    oldValue: {
      id: current.id,
      name: current.name,
      seats: current.seats,
      isActive: Boolean(current.isActive),
    },
    newValue: {
      id: updated.id,
      name: updated.name,
      seats: updated.seats,
      isActive: Boolean(updated.isActive),
    },
  });
  sendSuccess(res, {
    id: updated.id,
    name: updated.name,
    seats: updated.seats,
    isActive: Boolean(updated.isActive),
    isOccupied: isTableOccupied(updated.id, branchId, serviceDate),
    deleteScenario: tableDeleteScenario(updated.id),
  });
});

router.delete("/:id", (req, res) => {
  if (!checkAnyPermission(req, res, ["CAN_CONFIGURE_SETTINGS", "CAN_MANAGE_TABLES"])) {
    return;
  }
  const id = Number.parseInt(String(req.params.id), 10);
  if (!Number.isFinite(id)) {
    sendError(res, 400, "INVALID_ID", "Invalid table id.");
    return;
  }
  const db = getDb();
  const current = db.select().from(restaurantTables).where(eq(restaurantTables.id, id)).get();
  if (!current) {
    sendError(res, 404, "NOT_FOUND", "Table not found.");
    return;
  }

  const orderRows = db.select({ id: orders.id }).from(orders).where(eq(orders.tableId, id)).all();
  if (orderRows.length === 0) {
    db.delete(restaurantTables).where(eq(restaurantTables.id, id)).run();
    const userId = req.auth?.sub ? Number.parseInt(req.auth.sub, 10) : null;
    insertAuditLog({
      userId: Number.isFinite(userId) ? userId : null,
      action: "TABLE_DELETED",
      entityType: "table",
      entityId: id,
      oldValue: {
        id: current.id,
        name: current.name,
        seats: current.seats,
        isActive: Boolean(current.isActive),
      },
      newValue: null,
    });
    sendSuccess(res, { outcome: "deleted" as const });
    return;
  }

  const blockedByActiveInProgress = db
    .select({ one: sql<number>`1` })
    .from(orders)
    .innerJoin(orderItems, eq(orderItems.orderId, orders.id))
    .where(
      and(
        eq(orders.tableId, id),
        inArray(orders.status, [...DELETE_BLOCK_STATUSES]),
        eq(orderItems.isCancelled, 0)
      )
    )
    .limit(1)
    .get();
  if (blockedByActiveInProgress != null) {
    sendError(
      res,
      409,
      "TABLE_HAS_ACTIVE_ORDERS",
      "This table cannot be deleted because it has active orders in progress. Please complete or cancel all active orders on this table before deleting it."
    );
    return;
  }

  db.update(restaurantTables).set({ isActive: 0 }).where(eq(restaurantTables.id, id)).run();
  const userId = req.auth?.sub ? Number.parseInt(req.auth.sub, 10) : null;
  insertAuditLog({
    userId: Number.isFinite(userId) ? userId : null,
    action: "TABLE_DISABLED",
    entityType: "table",
    entityId: id,
    oldValue: {
      id: current.id,
      name: current.name,
      seats: current.seats,
      isActive: Boolean(current.isActive),
    },
    newValue: {
      id: current.id,
      name: current.name,
      seats: current.seats,
      isActive: false,
    },
  });
  sendSuccess(res, { outcome: "disabled" as const });
});

const getUserId = (req: Request): number | null => {
  const raw = req.auth?.sub ? Number.parseInt(req.auth.sub, 10) : NaN;
  return Number.isFinite(raw) ? raw : null;
};

router.post("/merge", (req, res) => {
  if (!checkPermission(req, res, "CAN_EDIT_ORDER")) {
    return;
  }
  const userId = getUserId(req);
  if (userId === null) {
    sendError(res, 401, "AUTH_REQUIRED", "Invalid session.");
    return;
  }
  const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
  const rawIds = body.table_ids;
  if (!Array.isArray(rawIds) || rawIds.length < 2) {
    sendError(res, 400, "INVALID_BODY", "table_ids must include at least 2 tables.");
    return;
  }
  const tableIds = rawIds
    .map((x) => (typeof x === "number" ? x : Number.parseInt(String(x), 10)))
    .filter((n) => Number.isInteger(n));
  if (tableIds.length < 2) {
    sendError(res, 400, "INVALID_BODY", "table_ids must include at least 2 valid table ids.");
    return;
  }
  const unique = [...new Set(tableIds)];
  if (unique.length !== tableIds.length) {
    sendError(res, 400, "INVALID_BODY", "Duplicate table_ids.");
    return;
  }

  const db = getDb();
  const tblRows = unique.map((id) => db.select().from(restaurantTables).where(eq(restaurantTables.id, id)).get());
  if (tblRows.some((t) => !t || !t.isActive)) {
    sendError(res, 400, "INVALID_TABLE", "One or more tables are missing or inactive.");
    return;
  }
  const floorIds = tblRows.map((t) => t!.floorId);
  if (floorIds.some((x) => x == null)) {
    sendError(res, 400, "TABLE_NO_FLOOR", "All tables must be assigned to a floor.");
    return;
  }
  if (new Set(floorIds as number[]).size !== 1) {
    sendError(res, 400, "DIFFERENT_FLOORS", "Tables must be on the same floor.");
    return;
  }
  for (const tid of unique) {
    const occ = db
      .select({ id: orders.id })
      .from(orders)
      .where(and(eq(orders.tableId, tid), inArray(orders.status, [...ACTIVE_ORDER_STATUSES])))
      .limit(1)
      .get();
    if (occ) {
      sendError(res, 400, "TABLE_OCCUPIED", "All selected tables must be free of active orders.");
      return;
    }
  }

  const outlet = db.select().from(outletConfig).limit(1).get();
  const activeBranch = req.branch;
  if (!outlet) {
    sendError(res, 500, "OUTLET_MISSING", "Outlet not configured.");
    return;
  }
  if (!activeBranch) {
    sendError(res, 400, "BRANCH_CONTEXT_REQUIRED", "Select a branch to access this module.");
    return;
  }
  const serviceDate = outletLocalDateString(outlet.timezone);
  const now = new Date().toISOString();
  const anchorId = unique[0]!;

  try {
    const { mergeId, orderId } = db.transaction((tx) => {
      const orderIns = tx
        .insert(orders)
        .values({
          orderType: "DINE_IN",
          status: "PENDING",
          tableId: anchorId,
          customerId: null,
          customerName: "Merged tables",
          customerPhone: null,
          customFieldValues: "{}",
          deliveryAddress: null,
          deliveryPerson: null,
          tokenNumber: null,
          createdBy: userId,
          taxCalcModeSnapshot: outlet.taxCalcMode,
          branchId: activeBranch.id,
          serviceDate,
          createdAt: now,
          updatedAt: now,
        })
        .returning()
        .get();
      if (!orderIns) {
        throw new Error("order");
      }
      const mergeIns = tx
        .insert(mergedTables)
        .values({ anchorTableId: anchorId, orderId: orderIns.id, isActive: 1, createdAt: now })
        .returning()
        .get();
      if (!mergeIns) {
        throw new Error("merge");
      }
      for (const tid of unique) {
        tx.insert(mergedTableMembers).values({ mergeId: mergeIns.id, tableId: tid }).run();
      }
      return { mergeId: mergeIns.id, orderId: orderIns.id };
    });

    insertAuditLog({
      userId,
      action: "TABLES_MERGED",
      entityType: "merge",
      entityId: mergeId,
      oldValue: null,
      newValue: { table_ids: unique, order_id: orderId },
    });
    recordSyncEventFromRequest(req, "TABLES_MERGED", { merge_id: mergeId, order_id: orderId, table_ids: unique });
    emitOrderCreated({
      order_id: orderId,
      order_type: "DINE_IN",
      table_id: anchorId,
      created_by: userId,
      branch_id: activeBranch.id,
    });
    emitTablesMerged({ merge_id: mergeId, order_id: orderId, table_ids: unique, branch_id: activeBranch.id });
    sendSuccess(res, { merge_id: mergeId, order_id: orderId });
  } catch (e) {
    console.error("[tables/merge]", e);
    sendError(res, 500, "MERGE_FAILED", "Could not merge tables.");
  }
});

router.post("/detach", (req, res) => {
  if (!checkPermission(req, res, "CAN_EDIT_ORDER")) {
    return;
  }
  const userId = getUserId(req);
  if (userId === null) {
    sendError(res, 401, "AUTH_REQUIRED", "Invalid session.");
    return;
  }
  const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
  const mergeId = Number.parseInt(String(body.merge_id ?? ""), 10);
  const tableId = Number.parseInt(String(body.table_id ?? ""), 10);
  if (!Number.isInteger(mergeId) || !Number.isInteger(tableId)) {
    sendError(res, 400, "INVALID_BODY", "merge_id and table_id required.");
    return;
  }
  const db = getDb();
  const mergeRow = db.select().from(mergedTables).where(and(eq(mergedTables.id, mergeId), eq(mergedTables.isActive, 1))).get();
  if (!mergeRow) {
    sendError(res, 404, "NOT_FOUND", "Merge not found.");
    return;
  }
  if (tableId === mergeRow.anchorTableId) {
    sendError(res, 400, "ANCHOR_TABLE", "Cannot detach the anchor table with this action.");
    return;
  }
  const mem = db
    .select()
    .from(mergedTableMembers)
    .where(and(eq(mergedTableMembers.mergeId, mergeId), eq(mergedTableMembers.tableId, tableId)))
    .get();
  if (!mem) {
    sendError(res, 404, "NOT_FOUND", "Table is not in this merge group.");
    return;
  }

  db.delete(mergedTableMembers).where(eq(mergedTableMembers.id, mem.id)).run();
  const remaining = db.select().from(mergedTableMembers).where(eq(mergedTableMembers.mergeId, mergeId)).all();
  let dissolved = false;
  if (remaining.length <= 1) {
    db.delete(mergedTableMembers).where(eq(mergedTableMembers.mergeId, mergeId)).run();
    db.delete(mergedTables).where(eq(mergedTables.id, mergeId)).run();
    dissolved = true;
  }

  insertAuditLog({
    userId,
    action: "TABLE_DETACHED",
    entityType: "merge",
    entityId: mergeId,
    oldValue: { table_id: tableId },
    newValue: { dissolved },
  });
  recordSyncEventFromRequest(req, "TABLES_DETACHED", { merge_id: mergeId, table_id: tableId, dissolved });
  emitTablesDetached({ merge_id: mergeId, table_id: tableId, dissolved });
  sendSuccess(res, { ok: true, dissolved });
});

export const tablesRouter = router;
