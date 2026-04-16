import { Router } from "express";
import { and, eq, exists, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { getDb } from "../db";
import { orderItems, orders, receipts, restaurantTables } from "../db/schema";
import { insertAuditLog } from "../lib/audit-log";
import { toDisplayName } from "../lib/display-name";
import { sendError, sendSuccess } from "../lib/api-response";
import { checkPermission } from "../lib/permissions";

const router = Router();

const ACTIVE_ORDER_STATUSES = ["PENDING", "IN_PROCESS", "COMPLETED"] as const;
const OCCUPIED_ORDER_STATUSES = ["PENDING", "IN_PROCESS", "COMPLETED", "BILLED"] as const;

type DeleteScenario = "hard" | "soft" | "blocked";

const tableDeleteScenario = (tableId: number): DeleteScenario => {
  const db = getDb();
  const rows = db
    .select({ status: orders.status })
    .from(orders)
    .where(eq(orders.tableId, tableId))
    .all();
  if (rows.length === 0) {
    return "hard";
  }
  const hasActive = rows.some((r) =>
    OCCUPIED_ORDER_STATUSES.includes(r.status as (typeof OCCUPIED_ORDER_STATUSES)[number])
  );
  if (hasActive) {
    return "blocked";
  }
  return "soft";
};

const isTableOccupied = (tableId: number): boolean => {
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
  const db = getDb();
  const tables = db.select().from(restaurantTables).all();
  const payload = tables.map((t) => ({
    id: t.id,
    name: t.name,
    seats: t.seats,
    isActive: Boolean(t.isActive),
    isOccupied: isTableOccupied(t.id),
    deleteScenario: tableDeleteScenario(t.id),
  }));
  sendSuccess(res, payload);
});

router.post("/", (req, res) => {
  if (!checkPermission(req, res, "CAN_CONFIGURE_SETTINGS")) {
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
  const result = db
    .insert(restaurantTables)
    .values({ name: nameRaw, seats, isActive: 1 })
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
  if (!checkPermission(req, res, "CAN_CONFIGURE_SETTINGS")) {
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
  const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
  const patch: { name?: string; seats?: number } = {};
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
  }
  if (Object.keys(patch).length === 0) {
    sendSuccess(res, {
      id: current.id,
      name: current.name,
      seats: current.seats,
      isActive: Boolean(current.isActive),
      isOccupied: isTableOccupied(current.id),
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
    isOccupied: isTableOccupied(updated.id),
    deleteScenario: tableDeleteScenario(updated.id),
  });
});

router.delete("/:id", (req, res) => {
  if (!checkPermission(req, res, "CAN_CONFIGURE_SETTINGS")) {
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

  const orderRows = db.select({ status: orders.status }).from(orders).where(eq(orders.tableId, id)).all();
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

  const hasActive = orderRows.some((r) =>
    OCCUPIED_ORDER_STATUSES.includes(r.status as (typeof OCCUPIED_ORDER_STATUSES)[number])
  );
  if (hasActive) {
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

export const tablesRouter = router;
