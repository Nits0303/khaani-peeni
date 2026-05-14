import type { Request } from "express";
import { Router } from "express";
import { and, asc, eq, exists, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { getDb } from "../db";
import {
  customFields,
  customers,
  kotBatches,
  orderItems,
  orders,
  outletConfig,
  receipts,
  restaurantTables,
  reservations,
  sections,
  mergedTableMembers,
  mergedTables,
} from "../db/schema";
import { insertAuditLog } from "../lib/audit-log";
import { isValidOrderPhone, normalizeOrderPhone } from "../lib/customer-order-link";
import { toDisplayName } from "../lib/display-name";
import { sendError, sendSuccess } from "../lib/api-response";
import {
  emitOrderCreated,
  emitTableTransferMerged,
  emitTableTransferred,
  emitTablesMerged,
  emitTablesUnmerged,
} from "../lib/order-events";
import { outletLocalDateString } from "../lib/outlet-time";
import { PHONE_VALIDATION_MESSAGE } from "../lib/phone-validation";
import { checkAnyPermission, checkPermission } from "../lib/permissions";
import { recordSyncEventFromRequest } from "../lib/sync-event";

const router = Router();

const OCCUPIED_ORDER_STATUSES = ["PENDING", "IN_PROCESS", "COMPLETED", "BILLED"] as const;
const DELETE_BLOCK_STATUSES = ["PENDING", "IN_PROCESS"] as const;

/** Sprint 26 — customer-info validator for the merge endpoint, mirroring the
 *  shape used by POST /api/orders. The returned shape is ready to feed into
 *  the new shared order row. */
const validateMergeCustomerInput = (
  body: Record<string, unknown>
):
  | { ok: true; guestOrder: boolean; customerId: number | null; customerName: string | null; customerPhone: string | null; customFields: Record<string, unknown> }
  | { ok: false; status: number; code: string; message: string } => {
  const guestOrder =
    body.guest_order === true || body.guest_order === 1 || body.guest_order === "1" || body.guest_order === "true";
  let customerId: number | null = null;
  const rawCustomerId = body.customer_id;
  if (typeof rawCustomerId === "number" && Number.isInteger(rawCustomerId)) {
    customerId = rawCustomerId;
  } else if (typeof rawCustomerId === "string" && rawCustomerId.trim() !== "") {
    const n = Number.parseInt(rawCustomerId.trim(), 10);
    if (Number.isInteger(n)) customerId = n;
  }
  let customerName =
    typeof body.customer_name === "string"
      ? (() => {
          const n = toDisplayName(body.customer_name);
          return n || null;
        })()
      : null;
  let customerPhone = typeof body.customer_phone === "string" ? body.customer_phone.trim() || null : null;

  if (!guestOrder) {
    if (!customerName?.trim()) {
      return { ok: false, status: 400, code: "CUSTOMER_NAME_REQUIRED", message: "Customer name is required." };
    }
    if (!customerPhone?.trim()) {
      return { ok: false, status: 400, code: "CUSTOMER_PHONE_REQUIRED", message: "Contact phone is required (or use Guest order)." };
    }
    const normalizedPhone = normalizeOrderPhone(customerPhone);
    if (!isValidOrderPhone(normalizedPhone)) {
      return { ok: false, status: 400, code: "INVALID_PHONE", message: PHONE_VALIDATION_MESSAGE };
    }
    customerPhone = normalizedPhone;
    if (customerId != null) {
      const db = getDb();
      const cust = db.select().from(customers).where(eq(customers.id, customerId)).get();
      if (!cust || cust.isActive !== 1) {
        return { ok: false, status: 400, code: "INVALID_CUSTOMER", message: "Selected customer was not found or is inactive." };
      }
      const custPhone = normalizeOrderPhone(cust.phone ?? "");
      if (custPhone !== normalizedPhone) {
        return {
          ok: false,
          status: 400,
          code: "CUSTOMER_PHONE_MISMATCH",
          message: "Phone number does not match the selected customer profile.",
        };
      }
    }
  } else {
    customerId = null;
    customerName = customerName?.trim() ? customerName : null;
    customerPhone = customerPhone?.trim() ? customerPhone : null;
  }

  const db = getDb();
  const fieldDefs = db
    .select()
    .from(customFields)
    .where(and(eq(customFields.appliesTo, "ORDER"), eq(customFields.isActive, 1)))
    .all();
  const payload =
    body.custom_fields && typeof body.custom_fields === "object" && !Array.isArray(body.custom_fields)
      ? (body.custom_fields as Record<string, unknown>)
      : {};
  const out: Record<string, unknown> = {};
  for (const d of fieldDefs) {
    const v = payload[d.fieldName];
    if (v === undefined || v === null || v === "") {
      if (d.isRequired === 1) {
        return { ok: false, status: 400, code: "VALIDATION_ERROR", message: `${d.fieldName} is required.` };
      }
      continue;
    }
    if (d.fieldType === "NUMBER") {
      const n = typeof v === "number" ? v : Number.parseFloat(String(v));
      if (!Number.isFinite(n)) {
        return { ok: false, status: 400, code: "VALIDATION_ERROR", message: `${d.fieldName} must be a number.` };
      }
      out[d.fieldName] = n;
      continue;
    }
    if (d.fieldType === "BOOLEAN") {
      out[d.fieldName] = v === true || v === 1 || v === "1" || v === "true";
      continue;
    }
    if (d.fieldType === "DATE") {
      const s = String(v).trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) {
        return { ok: false, status: 400, code: "VALIDATION_ERROR", message: `${d.fieldName} must be YYYY-MM-DD.` };
      }
      out[d.fieldName] = s;
      continue;
    }
    out[d.fieldName] = String(v);
  }

  return { ok: true, guestOrder, customerId, customerName, customerPhone, customFields: out };
};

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

/* ------------------------------------------------------------------ *
 *  Sprint 26 — Merge Tables
 * ------------------------------------------------------------------ */

const RESERVATION_LOCK_MINUTES = 40;

/** Local-time HH:MM string parsed as minutes-since-midnight. Returns NaN if invalid. */
const hhmmToMinutes = (s: string): number => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(s.trim());
  if (!m) {
    return Number.NaN;
  }
  return Number.parseInt(m[1]!, 10) * 60 + Number.parseInt(m[2]!, 10);
};

/** Get outlet-local "HH:MM" right now for the given IANA timezone. */
const outletLocalNowMinutes = (tz: string): number => {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: tz,
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(new Date());
  const h = Number.parseInt(parts.find((p) => p.type === "hour")?.value ?? "0", 10);
  const m = Number.parseInt(parts.find((p) => p.type === "minute")?.value ?? "0", 10);
  return h * 60 + m;
};

/**
 * Returns the first reservation that blocks merging this table — a PENDING / CONFIRMED
 * reservation on the outlet-local calendar today, scheduled to start within the next
 * `RESERVATION_LOCK_MINUTES` from "now" (outlet-local). Returns null if no conflict.
 */
const findBlockingReservation = (
  tableId: number,
  branchId: string,
  tz: string,
  serviceDate: string
): { id: number; startTime: string } | null => {
  const db = getDb();
  const rows = db
    .select({ id: reservations.id, startTime: reservations.startTime })
    .from(reservations)
    .where(
      and(
        eq(reservations.tableId, tableId),
        eq(reservations.branchId, branchId),
        eq(reservations.reservationDate, serviceDate),
        inArray(reservations.status, ["PENDING", "CONFIRMED"])
      )
    )
    .all();
  if (rows.length === 0) {
    return null;
  }
  const nowMin = outletLocalNowMinutes(tz);
  const horizonMin = nowMin + RESERVATION_LOCK_MINUTES;
  for (const r of rows) {
    const startMin = hhmmToMinutes(r.startTime);
    if (!Number.isFinite(startMin)) {
      continue;
    }
    if (startMin >= nowMin && startMin <= horizonMin) {
      return { id: r.id, startTime: r.startTime };
    }
  }
  return null;
};

/** Returns map of table_id → active merge_id for the given branch. */
const getActiveMergeMembership = (branchId: string): Map<number, number> => {
  const db = getDb();
  const rows = db
    .select({ tableId: mergedTableMembers.tableId, mergeId: mergedTableMembers.mergeId })
    .from(mergedTableMembers)
    .innerJoin(mergedTables, eq(mergedTableMembers.mergeId, mergedTables.id))
    .where(and(eq(mergedTables.isActive, 1), eq(mergedTables.branchId, branchId)))
    .all();
  return new Map(rows.map((r) => [r.tableId, r.mergeId]));
};

/** Returns ordered list of member tables for a merge group, with id + name + floorId. */
const loadMergeMembers = (mergeId: number): { id: number; name: string; floorId: number | null }[] => {
  const db = getDb();
  return db
    .select({
      id: restaurantTables.id,
      name: restaurantTables.name,
      floorId: restaurantTables.floorId,
    })
    .from(mergedTableMembers)
    .innerJoin(restaurantTables, eq(mergedTableMembers.tableId, restaurantTables.id))
    .where(eq(mergedTableMembers.mergeId, mergeId))
    .orderBy(asc(mergedTableMembers.id))
    .all();
};

router.post("/merge", (req, res) => {
  if (!checkPermission(req, res, "CAN_MERGE_TABLES")) {
    return;
  }
  const userId = getUserId(req);
  if (userId === null) {
    sendError(res, 401, "AUTH_REQUIRED", "Invalid session.");
    return;
  }
  const activeBranch = req.branch;
  if (!activeBranch) {
    sendError(res, 400, "BRANCH_CONTEXT_REQUIRED", "Select a branch to access this module.");
    return;
  }
  const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
  const rawIds = body.table_ids;
  if (!Array.isArray(rawIds) || rawIds.length < 2) {
    sendError(res, 400, "INVALID_BODY", "Select at least 2 tables to create a merge group.");
    return;
  }
  const tableIds = rawIds
    .map((x) => (typeof x === "number" ? x : Number.parseInt(String(x), 10)))
    .filter((n) => Number.isInteger(n));
  const unique = [...new Set(tableIds)];
  if (unique.length < 2) {
    sendError(res, 400, "INVALID_BODY", "Select at least 2 distinct tables to create a merge group.");
    return;
  }

  const db = getDb();

  // Rule 1 + 2 — same active branch, all on same floor.
  const tblRows = unique
    .map((id) => db.select().from(restaurantTables).where(eq(restaurantTables.id, id)).get())
    .filter((t): t is NonNullable<typeof t> => Boolean(t));
  if (tblRows.length !== unique.length || tblRows.some((t) => !t.isActive)) {
    sendError(res, 400, "INVALID_TABLE", "One or more tables are missing or inactive.");
    return;
  }
  if (tblRows.some((t) => t.branchId !== activeBranch.id)) {
    sendError(res, 400, "WRONG_BRANCH", "All selected tables must belong to the active branch.");
    return;
  }
  const floorIds = tblRows.map((t) => t.floorId);
  if (floorIds.some((x) => x == null)) {
    sendError(res, 400, "TABLE_NO_FLOOR", "All selected tables must be assigned to a floor.");
    return;
  }
  if (new Set(floorIds as number[]).size !== 1) {
    sendError(res, 400, "DIFFERENT_FLOORS", "Tables must be on the same floor to merge.");
    return;
  }

  // Rule 6 — none of the tables already belongs to an active merge group.
  const existingMembership = getActiveMergeMembership(activeBranch.id);
  if (unique.some((tid) => existingMembership.has(tid))) {
    sendError(
      res,
      400,
      "TABLE_ALREADY_MERGED",
      "One or more selected tables already belong to a merge group. Use the extend endpoint to add tables to an existing group."
    );
    return;
  }

  // Rule 3 — (intentionally relaxed) tables with active orders are allowed to merge.
  // The merge endpoint creates a brand-new shared order; existing per-table orders on
  // the selected tables remain in place. The canvas paints those tables as "merged"
  // because membership in `merged_table_members` short-circuits the status colour.

  // Rule 4 — no reservation within RESERVATION_LOCK_MINUTES on any selected table.
  const outlet = db.select().from(outletConfig).limit(1).get();
  if (!outlet) {
    sendError(res, 500, "OUTLET_MISSING", "Outlet not configured.");
    return;
  }
  const tz = outlet.timezone || "UTC";
  const serviceDate = outletLocalDateString(tz);
  for (const t of tblRows) {
    const conflict = findBlockingReservation(t.id, activeBranch.id, tz, serviceDate);
    if (conflict) {
      sendError(
        res,
        400,
        "RESERVATION_CONFLICT",
        `Table ${t.name} has a reservation within ${RESERVATION_LOCK_MINUTES} minutes and cannot be merged.`
      );
      return;
    }
  }

  // Sprint 26 follow-up — accept the same customer-capture payload that the
  // individual dine-in flow uses so the shared order is owned by a real person
  // (or an explicit Guest), not a faceless empty shell.
  const customer = validateMergeCustomerInput(body);
  if (!customer.ok) {
    sendError(res, customer.status, customer.code, customer.message);
    return;
  }

  const now = new Date().toISOString();
  const anchorId = unique[0]!;
  const tableNamesById = new Map(tblRows.map((t) => [t.id, t.name]));
  const compositeTableName = unique.map((id) => tableNamesById.get(id) ?? `Table ${id}`).join(" + ");

  try {
    const { mergeId, orderId } = db.transaction((tx) => {
      const orderIns = tx
        .insert(orders)
        .values({
          orderType: "DINE_IN",
          status: "PENDING",
          tableId: anchorId,
          customerId: customer.customerId,
          customerName: customer.customerName,
          customerPhone: customer.customerPhone,
          customFieldValues: JSON.stringify(customer.customFields),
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
        .values({
          anchorTableId: anchorId,
          orderId: orderIns.id,
          branchId: activeBranch.id,
          isActive: 1,
          createdAt: now,
        })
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
      branchId: activeBranch.id,
      action: "TABLES_MERGED",
      entityType: "merge",
      entityId: mergeId,
      oldValue: null,
      newValue: {
        table_ids: unique,
        order_id: orderId,
        guest_order: customer.guestOrder,
        customer_id: customer.customerId,
      },
    });
    recordSyncEventFromRequest(req, "TABLES_MERGED", {
      merge_id: mergeId,
      order_id: orderId,
      table_ids: unique,
      branch_id: activeBranch.id,
    });
    emitOrderCreated({
      order_id: orderId,
      order_type: "DINE_IN",
      table_id: anchorId,
      created_by: userId,
      branch_id: activeBranch.id,
    });
    emitTablesMerged({ merge_id: mergeId, order_id: orderId, table_ids: unique, branch_id: activeBranch.id });
    sendSuccess(res, {
      merge_id: mergeId,
      order_id: orderId,
      table_ids: unique,
      table_name: compositeTableName,
      customer_name: customer.customerName,
    });
  } catch (e) {
    console.error("[tables/merge]", e);
    sendError(res, 500, "MERGE_FAILED", "Could not merge tables.");
  }
});

router.post("/merge/:mergeId/extend", (req, res) => {
  if (!checkPermission(req, res, "CAN_MERGE_TABLES")) {
    return;
  }
  const userId = getUserId(req);
  if (userId === null) {
    sendError(res, 401, "AUTH_REQUIRED", "Invalid session.");
    return;
  }
  const activeBranch = req.branch;
  if (!activeBranch) {
    sendError(res, 400, "BRANCH_CONTEXT_REQUIRED", "Select a branch to access this module.");
    return;
  }
  const mergeId = Number.parseInt(String(req.params.mergeId ?? ""), 10);
  const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
  const tableIdRaw = body.table_id;
  const tableId =
    typeof tableIdRaw === "number" ? tableIdRaw : Number.parseInt(String(tableIdRaw ?? ""), 10);
  if (!Number.isInteger(mergeId) || !Number.isInteger(tableId)) {
    sendError(res, 400, "INVALID_BODY", "merge_id and table_id are required.");
    return;
  }
  const db = getDb();
  const mergeRow = db
    .select()
    .from(mergedTables)
    .where(and(eq(mergedTables.id, mergeId), eq(mergedTables.isActive, 1)))
    .get();
  if (!mergeRow) {
    sendError(res, 404, "NOT_FOUND", "Merge group not found or already dissolved.");
    return;
  }
  if (mergeRow.branchId && mergeRow.branchId !== activeBranch.id) {
    sendError(res, 403, "FORBIDDEN", "Merge group does not belong to this branch.");
    return;
  }
  const newTable = db.select().from(restaurantTables).where(eq(restaurantTables.id, tableId)).get();
  if (!newTable || !newTable.isActive) {
    sendError(res, 400, "INVALID_TABLE", "Table is missing or inactive.");
    return;
  }
  if (newTable.branchId !== activeBranch.id) {
    sendError(res, 400, "WRONG_BRANCH", "Table must belong to the active branch.");
    return;
  }
  if (newTable.floorId == null) {
    sendError(res, 400, "TABLE_NO_FLOOR", "Table must be assigned to a floor.");
    return;
  }

  // Same-floor check against the group's anchor.
  const anchorTable = db
    .select({ floorId: restaurantTables.floorId })
    .from(restaurantTables)
    .where(eq(restaurantTables.id, mergeRow.anchorTableId))
    .get();
  if (!anchorTable || anchorTable.floorId !== newTable.floorId) {
    sendError(res, 400, "DIFFERENT_FLOORS", "Tables must be on the same floor to merge.");
    return;
  }

  // Not already in any active group (including this one).
  const membership = getActiveMergeMembership(activeBranch.id);
  if (membership.has(tableId)) {
    sendError(
      res,
      400,
      "TABLE_ALREADY_MERGED",
      "Table already belongs to a merge group."
    );
    return;
  }

  // (intentionally relaxed) tables with active orders may also be added to a group.

  const outlet = db.select().from(outletConfig).limit(1).get();
  if (!outlet) {
    sendError(res, 500, "OUTLET_MISSING", "Outlet not configured.");
    return;
  }
  const tz = outlet.timezone || "UTC";
  const serviceDate = outletLocalDateString(tz);
  const conflict = findBlockingReservation(tableId, activeBranch.id, tz, serviceDate);
  if (conflict) {
    sendError(
      res,
      400,
      "RESERVATION_CONFLICT",
      `Table ${newTable.name} has a reservation within ${RESERVATION_LOCK_MINUTES} minutes and cannot be merged.`
    );
    return;
  }

  db.insert(mergedTableMembers).values({ mergeId, tableId }).run();
  const members = loadMergeMembers(mergeId);
  const allIds = members.map((m) => m.id);

  insertAuditLog({
    userId,
    branchId: activeBranch.id,
    action: "TABLE_MERGE_EXTENDED",
    entityType: "merge",
    entityId: mergeId,
    oldValue: null,
    newValue: { added_table_id: tableId, table_ids: allIds },
  });
  recordSyncEventFromRequest(req, "TABLES_MERGED", {
    merge_id: mergeId,
    order_id: mergeRow.orderId,
    table_ids: allIds,
    branch_id: activeBranch.id,
  });
  emitTablesMerged({
    merge_id: mergeId,
    order_id: mergeRow.orderId,
    table_ids: allIds,
    branch_id: activeBranch.id,
  });
  sendSuccess(res, {
    merge_id: mergeId,
    order_id: mergeRow.orderId,
    table_ids: allIds,
    table_names: members.map((m) => m.name),
  });
});

router.post("/unmerge", (req, res) => {
  try {
    if (!checkPermission(req, res, "CAN_MERGE_TABLES")) {
      return;
    }
    const userId = getUserId(req);
    if (userId === null) {
      sendError(res, 401, "AUTH_REQUIRED", "Invalid session.");
      return;
    }
    const activeBranch = req.branch;
    if (!activeBranch) {
      sendError(res, 400, "BRANCH_CONTEXT_REQUIRED", "Select a branch to access this module.");
      return;
    }
    const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
    const mergeId = Number.parseInt(String(body.merge_id ?? ""), 10);
    if (!Number.isInteger(mergeId)) {
      sendError(res, 400, "INVALID_BODY", "merge_id is required.");
      return;
    }
    const tableIdRaw = body.table_id;
    const removeTableId =
      tableIdRaw === undefined || tableIdRaw === null || tableIdRaw === ""
        ? null
        : typeof tableIdRaw === "number"
          ? tableIdRaw
          : Number.parseInt(String(tableIdRaw), 10);
    if (removeTableId !== null && !Number.isInteger(removeTableId)) {
      sendError(res, 400, "INVALID_BODY", "table_id must be a valid id when provided.");
      return;
    }

    const db = getDb();
    const mergeRow = db
      .select()
      .from(mergedTables)
      .where(and(eq(mergedTables.id, mergeId), eq(mergedTables.isActive, 1)))
      .get();
    if (!mergeRow) {
      sendError(res, 404, "NOT_FOUND", "Merge group not found or already dissolved.");
      return;
    }
    if (mergeRow.branchId && mergeRow.branchId !== activeBranch.id) {
      sendError(res, 403, "FORBIDDEN", "Merge group does not belong to this branch.");
      return;
    }

    const beforeMembers = loadMergeMembers(mergeId);
    const beforeIds = beforeMembers.map((m) => m.id);

    // Decide flow: remove one table vs. dissolve fully.
    let affectedTableIds: number[] = [];
    let dissolved = false;

    if (removeTableId !== null) {
      const present = beforeMembers.some((m) => m.id === removeTableId);
      if (!present) {
        sendError(res, 404, "NOT_FOUND", "Table is not in this merge group.");
        return;
      }
      // Part 14 — staff treat every member as equal; "anchor" is an internal detail.
      // If the user happens to remove the anchor while >1 members remain, hand the
      // anchor role to the next member so the shared order keeps a real table_id.
      const removingAnchor = removeTableId === mergeRow.anchorTableId;
      db.delete(mergedTableMembers)
        .where(and(eq(mergedTableMembers.mergeId, mergeId), eq(mergedTableMembers.tableId, removeTableId)))
        .run();
      affectedTableIds = [removeTableId];
      const remaining = loadMergeMembers(mergeId);
      if (remaining.length <= 1) {
        // Dissolve fully — the order continues on whatever member is left, or the
        // original anchor if the survivor was the one just removed.
        const survivor = remaining[0];
        if (removingAnchor && survivor) {
          db.update(orders).set({ tableId: survivor.id }).where(eq(orders.id, mergeRow.orderId)).run();
        }
        db.delete(mergedTableMembers).where(eq(mergedTableMembers.mergeId, mergeId)).run();
        db.update(mergedTables).set({ isActive: 0 }).where(eq(mergedTables.id, mergeId)).run();
        dissolved = true;
        affectedTableIds = beforeIds;
      } else if (removingAnchor) {
        const newAnchor = remaining[0]!;
        db.update(mergedTables).set({ anchorTableId: newAnchor.id }).where(eq(mergedTables.id, mergeId)).run();
        db.update(orders).set({ tableId: newAnchor.id }).where(eq(orders.id, mergeRow.orderId)).run();
        // Both the removed table and the new anchor need a colour refresh on the canvas.
        affectedTableIds = [removeTableId, newAnchor.id];
      }
    } else {
      db.delete(mergedTableMembers).where(eq(mergedTableMembers.mergeId, mergeId)).run();
      db.update(mergedTables).set({ isActive: 0 }).where(eq(mergedTables.id, mergeId)).run();
      dissolved = true;
      affectedTableIds = beforeIds;
    }

    // If the merge group dissolves and the shared order is only an empty shell, drop it.
    // Orders with real items continue on the anchor/survivor table as requested.
    if (dissolved) {
      const hasLine = db
        .select({ id: orderItems.id })
        .from(orderItems)
        .where(eq(orderItems.orderId, mergeRow.orderId))
        .limit(1)
        .get();
      if (!hasLine) {
        try {
          db.delete(orders).where(eq(orders.id, mergeRow.orderId)).run();
        } catch (error) {
          console.error("[tables/unmerge] failed to delete empty merge order:", error);
        }
      }
    }

    try {
      insertAuditLog({
        userId,
        branchId: activeBranch.id,
        action: "TABLES_UNMERGED",
        entityType: "merge",
        entityId: mergeId,
        oldValue: { table_ids: beforeIds },
        newValue: {
          removed_table_id: removeTableId,
          dissolved,
          remaining_table_ids: dissolved ? [] : beforeIds.filter((id) => id !== removeTableId),
        },
      });
    } catch (error) {
      console.error("[tables/unmerge] failed to write audit log:", error);
    }

    const eventPayload = {
      merge_id: mergeId,
      affected_table_ids: affectedTableIds,
      branch_id: activeBranch.id,
    };
    try {
      recordSyncEventFromRequest(req, "TABLES_UNMERGED", eventPayload);
    } catch (error) {
      console.error("[tables/unmerge] failed to record sync event:", error);
    }
    try {
      emitTablesUnmerged(eventPayload);
    } catch (error) {
      console.error("[tables/unmerge] failed to emit TABLES_UNMERGED:", error);
    }

    sendSuccess(res, { success: true, dissolved });
  } catch (error) {
    console.error("[tables/unmerge] failed:", error);
    if (!res.headersSent) {
      sendError(res, 500, "UNMERGE_FAILED", "Could not update merge group.");
    }
  }
});

router.get("/merge-groups", (req, res) => {
  if (!checkPermission(req, res, "ACCESS_ORDERS")) {
    return;
  }
  const activeBranch = req.branch;
  if (!activeBranch) {
    sendError(res, 400, "BRANCH_CONTEXT_REQUIRED", "Select a branch to access this module.");
    return;
  }
  const db = getDb();
  const groups = db
    .select()
    .from(mergedTables)
    .where(and(eq(mergedTables.isActive, 1), eq(mergedTables.branchId, activeBranch.id)))
    .orderBy(asc(mergedTables.id))
    .all();
  const payload = groups.map((g) => {
    const members = loadMergeMembers(g.id);
    return {
      merge_id: g.id,
      order_id: g.orderId,
      anchor_table_id: g.anchorTableId,
      table_ids: members.map((m) => m.id),
      table_names: members.map((m) => m.name),
      floor_id: members[0]?.floorId ?? null,
      created_at: g.createdAt,
    };
  });
  sendSuccess(res, { groups: payload });
});

/* ------------------------------------------------------------------ *
 *  Sprint 27 — Transfer Table
 * ------------------------------------------------------------------ */

const TRANSFER_ACTIVE_STATUSES = ["PENDING", "IN_PROCESS", "COMPLETED"] as const;

type TransferValidationFailure = {
  ok: false;
  status: number;
  code: string;
  message: string;
};
type TransferOrderRow = { id: number; status: string };
type TransferValidationContext = {
  ok: true;
  branchId: string;
  sourceTable: { id: number; name: string; floorId: number | null };
  destinationTable: { id: number; name: string; floorId: number | null };
  /** All active orders on the source table (PENDING/IN_PROCESS/COMPLETED, oldest first). */
  sourceOrders: TransferOrderRow[];
  /** All active orders on the destination table (oldest first). Empty for Flow 1. */
  destinationOrders: TransferOrderRow[];
};

/**
 * Runs every Part 3 validation rule for both transfer endpoints. Returns the
 * fully-loaded source/destination rows + the source's active order on success
 * so the caller doesn't have to re-fetch.
 */
const validateTransfer = (
  branchId: string,
  body: Record<string, unknown>
): TransferValidationContext | TransferValidationFailure => {
  const sourceTableId = Number.parseInt(String(body.source_table_id ?? ""), 10);
  const destinationTableId = Number.parseInt(String(body.destination_table_id ?? ""), 10);
  if (!Number.isInteger(sourceTableId) || !Number.isInteger(destinationTableId)) {
    return { ok: false, status: 400, code: "INVALID_BODY", message: "source_table_id and destination_table_id are required." };
  }
  if (sourceTableId === destinationTableId) {
    return { ok: false, status: 400, code: "SAME_TABLE", message: "Source and destination must be different tables." };
  }
  const db = getDb();
  const sourceTable = db.select().from(restaurantTables).where(eq(restaurantTables.id, sourceTableId)).get();
  if (!sourceTable || !sourceTable.isActive) {
    return { ok: false, status: 400, code: "INVALID_SOURCE", message: "Source table is missing or inactive." };
  }
  if (sourceTable.branchId !== branchId) {
    return { ok: false, status: 400, code: "WRONG_BRANCH", message: "Source table must belong to the active branch." };
  }
  const destinationTable = db
    .select()
    .from(restaurantTables)
    .where(eq(restaurantTables.id, destinationTableId))
    .get();
  if (!destinationTable || !destinationTable.isActive) {
    return { ok: false, status: 400, code: "INVALID_DESTINATION", message: "Destination table is missing or inactive." };
  }
  if (destinationTable.branchId !== branchId) {
    return { ok: false, status: 400, code: "WRONG_BRANCH", message: "Destination table must belong to the active branch." };
  }

  // Rule 4 — same floor.
  if (sourceTable.floorId == null || destinationTable.floorId == null) {
    return { ok: false, status: 400, code: "TABLE_NO_FLOOR", message: "Both tables must be assigned to a floor." };
  }
  if (sourceTable.floorId !== destinationTable.floorId) {
    return { ok: false, status: 400, code: "DIFFERENT_FLOORS", message: "Transfer is only allowed between tables on the same floor." };
  }

  // Rules 3 + 6 — neither table is part of an active merge group.
  const membership = getActiveMergeMembership(branchId);
  if (membership.has(sourceTableId)) {
    return {
      ok: false,
      status: 400,
      code: "SOURCE_IN_MERGE_GROUP",
      message:
        "This table is part of a merge group and cannot be transferred individually. Please unmerge the tables first.",
    };
  }
  if (membership.has(destinationTableId)) {
    return {
      ok: false,
      status: 400,
      code: "DESTINATION_IN_MERGE_GROUP",
      message:
        "The destination table is part of a merge group. Please unmerge it first before transferring to it.",
    };
  }

  // Rule 2 — source must have at least one active order. Multiple are allowed:
  // empty / phantom PENDING orders from earlier merge-unmerge cycles can co-exist
  // with the real one. Flow 1 simply moves them all; Flow 2 picks the latest as
  // master and absorbs the rest. The previous "exactly one" gate annoyed real
  // staff (it surfaced as "multiple active orders" toasts) without protecting
  // anything useful.
  const sourceOrders = db
    .select({ id: orders.id, status: orders.status })
    .from(orders)
    .where(
      and(
        eq(orders.tableId, sourceTableId),
        eq(orders.branchId, branchId),
        inArray(orders.status, [...TRANSFER_ACTIVE_STATUSES])
      )
    )
    .orderBy(asc(orders.id))
    .all();
  if (sourceOrders.length === 0) {
    return { ok: false, status: 400, code: "NO_SOURCE_ORDER", message: "Source table has no active order to transfer." };
  }

  // Destination's active orders. Empty list ⇒ Flow 1 (simple transfer). Non-empty
  // ⇒ Flow 2 (occupied destination → 409 from /transfer, full merge from /transfer-merge).
  const destinationOrders = db
    .select({ id: orders.id, status: orders.status })
    .from(orders)
    .where(
      and(
        eq(orders.tableId, destinationTableId),
        eq(orders.branchId, branchId),
        inArray(orders.status, [...TRANSFER_ACTIVE_STATUSES])
      )
    )
    .orderBy(asc(orders.id))
    .all();

  // Rule 5 — reservation lock on the destination only.
  const outlet = db.select().from(outletConfig).limit(1).get();
  if (!outlet) {
    return { ok: false, status: 500, code: "OUTLET_MISSING", message: "Outlet not configured." };
  }
  const tz = outlet.timezone || "UTC";
  const serviceDate = outletLocalDateString(tz);
  const conflict = findBlockingReservation(destinationTableId, branchId, tz, serviceDate);
  if (conflict) {
    return {
      ok: false,
      status: 400,
      code: "RESERVATION_CONFLICT",
      message: `${destinationTable.name} has a reservation within ${RESERVATION_LOCK_MINUTES} minutes and cannot be used as a transfer destination.`,
    };
  }

  return {
    ok: true,
    branchId,
    sourceTable: { id: sourceTable.id, name: sourceTable.name, floorId: sourceTable.floorId },
    destinationTable: { id: destinationTable.id, name: destinationTable.name, floorId: destinationTable.floorId },
    sourceOrders,
    destinationOrders,
  };
};

/**
 * Sprint 27 — pick the "master" order to keep when multiple active orders exist
 * on a table. We prefer the one with the most non-cancelled line items (the
 * "real" customer order); on a tie we take the most-recently-created (highest id).
 * Phantom empty orders thus sort to the end and get absorbed.
 */
const pickMasterOrder = (rows: TransferOrderRow[]): TransferOrderRow => {
  if (rows.length === 1) return rows[0]!;
  const db = getDb();
  const ids = rows.map((r) => r.id);
  const lineCounts = db
    .select({ orderId: orderItems.orderId, id: orderItems.id })
    .from(orderItems)
    .where(and(inArray(orderItems.orderId, ids), eq(orderItems.isCancelled, 0)))
    .all();
  const countMap = new Map<number, number>();
  for (const r of lineCounts) {
    countMap.set(r.orderId, (countMap.get(r.orderId) ?? 0) + 1);
  }
  const sorted = [...rows].sort((a, b) => {
    const ca = countMap.get(a.id) ?? 0;
    const cb = countMap.get(b.id) ?? 0;
    if (ca !== cb) return cb - ca; // more items first
    return b.id - a.id; // newer first
  });
  return sorted[0]!;
};

router.post("/transfer", (req, res) => {
  try {
    if (!checkPermission(req, res, "CAN_MERGE_TABLES")) {
      return;
    }
    const userId = getUserId(req);
    if (userId === null) {
      sendError(res, 401, "AUTH_REQUIRED", "Invalid session.");
      return;
    }
    const activeBranch = req.branch;
    if (!activeBranch) {
      sendError(res, 400, "BRANCH_CONTEXT_REQUIRED", "Select a branch to access this module.");
      return;
    }
    const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
    const ctx = validateTransfer(activeBranch.id, body);
    if (!ctx.ok) {
      sendError(res, ctx.status, ctx.code, ctx.message);
      return;
    }

    // Occupied destination → 409 so the client shows the merge confirmation modal.
    // No database changes are made; the merge happens via /transfer-merge after staff
    // confirmation (and the validations are re-run there from scratch).
    if (ctx.destinationOrders.length > 0) {
      const sourceMaster = pickMasterOrder(ctx.sourceOrders);
      const destinationMaster = pickMasterOrder(ctx.destinationOrders);
      res.status(409).json({
        conflict: true,
        source_table_id: ctx.sourceTable.id,
        source_table_name: ctx.sourceTable.name,
        source_order_id: sourceMaster.id,
        destination_table_id: ctx.destinationTable.id,
        destination_table_name: ctx.destinationTable.name,
        destination_order_id: destinationMaster.id,
      });
      return;
    }

    // Flow 1 — Simple Transfer. Every active order on the source moves to the
    // destination via a single atomic UPDATE. Order ids and all history (items,
    // KOT batches, KOT batch items) stay untouched. Multiple source orders is
    // fine — phantom empty PENDINGs from earlier sessions ride along harmlessly.
    const db = getDb();
    const sourceOrderIds = ctx.sourceOrders.map((o) => o.id);
    db.update(orders)
      .set({ tableId: ctx.destinationTable.id, updatedAt: new Date().toISOString() })
      .where(and(inArray(orders.id, sourceOrderIds), eq(orders.branchId, activeBranch.id)))
      .run();

    const primaryOrderId = pickMasterOrder(ctx.sourceOrders).id;

    try {
      insertAuditLog({
        userId,
        branchId: activeBranch.id,
        action: "TABLE_TRANSFERRED",
        entityType: "order",
        entityId: primaryOrderId,
        oldValue: { table_id: ctx.sourceTable.id, order_ids: sourceOrderIds },
        newValue: {
          old_table_id: ctx.sourceTable.id,
          new_table_id: ctx.destinationTable.id,
          order_id: primaryOrderId,
          order_ids: sourceOrderIds,
        },
      });
    } catch (error) {
      console.error("[tables/transfer] failed to write audit log:", error);
    }
    try {
      recordSyncEventFromRequest(req, "TABLE_TRANSFERRED", {
        order_id: primaryOrderId,
        order_ids: sourceOrderIds,
        source_table_id: ctx.sourceTable.id,
        destination_table_id: ctx.destinationTable.id,
        branch_id: activeBranch.id,
      });
    } catch (error) {
      console.error("[tables/transfer] failed to record sync event:", error);
    }
    try {
      emitTableTransferred({
        order_id: primaryOrderId,
        source_table_id: ctx.sourceTable.id,
        destination_table_id: ctx.destinationTable.id,
        branch_id: activeBranch.id,
      });
    } catch (error) {
      console.error("[tables/transfer] failed to emit TABLE_TRANSFERRED:", error);
    }

    sendSuccess(res, {
      success: true,
      order_id: primaryOrderId,
      order_ids: sourceOrderIds,
      source_table_id: ctx.sourceTable.id,
      destination_table_id: ctx.destinationTable.id,
    });
  } catch (error) {
    console.error("[tables/transfer] failed:", error);
    if (!res.headersSent) {
      sendError(res, 500, "TRANSFER_FAILED", "Could not transfer the table.");
    }
  }
});

router.post("/transfer-merge", (req, res) => {
  try {
    if (!checkPermission(req, res, "CAN_MERGE_TABLES")) {
      return;
    }
    const userId = getUserId(req);
    if (userId === null) {
      sendError(res, 401, "AUTH_REQUIRED", "Invalid session.");
      return;
    }
    const activeBranch = req.branch;
    if (!activeBranch) {
      sendError(res, 400, "BRANCH_CONTEXT_REQUIRED", "Select a branch to access this module.");
      return;
    }
    const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};

    // Re-run every Part 3 rule — the world may have changed between the 409 and
    // the staff tapping "Yes, Merge Orders".
    const ctx = validateTransfer(activeBranch.id, body);
    if (!ctx.ok) {
      sendError(res, ctx.status, ctx.code, ctx.message);
      return;
    }
    if (ctx.destinationOrders.length === 0) {
      sendError(
        res,
        400,
        "DESTINATION_NOW_EMPTY",
        "Destination table no longer has an active order. Try a simple transfer instead."
      );
      return;
    }

    const db = getDb();
    const now = new Date().toISOString();
    // Order A (master) = the source-side order with the most line items. Any
    // other active orders on either table get absorbed into Order A in the same
    // transaction, then soft-cancelled with a merge-reason note.
    const sourceMaster = pickMasterOrder(ctx.sourceOrders);
    const orderAId = sourceMaster.id;
    const absorbedSourceIds = ctx.sourceOrders.map((o) => o.id).filter((id) => id !== orderAId);
    const absorbedDestinationIds = ctx.destinationOrders.map((o) => o.id);
    const allAbsorbedIds = [...absorbedSourceIds, ...absorbedDestinationIds];
    const primaryAbsorbedId = absorbedDestinationIds[0] ?? absorbedSourceIds[0] ?? orderAId;

    const { mergeId, tableIds } = db.transaction((tx) => {
      if (allAbsorbedIds.length > 0) {
        // Move every line item from every absorbed order into Order A.
        // kot_batch_items reference order_item_id so they ride along automatically.
        tx.update(orderItems)
          .set({ orderId: orderAId })
          .where(inArray(orderItems.orderId, allAbsorbedIds))
          .run();
        // Move every KOT batch header into Order A — preserves delivery_status,
        // retry_count, sent_at timestamps so the kitchen view shows the original
        // history without re-sending anything.
        tx.update(kotBatches)
          .set({ orderId: orderAId })
          .where(inArray(kotBatches.orderId, allAbsorbedIds))
          .run();
        // Soft-cancel every absorbed order. They are never hard-deleted so the
        // audit trail (and any historical receipts/refs) survives.
        tx.update(orders)
          .set({
            status: "CANCELLED",
            cancelReason: `Merged into Order #${orderAId} via table transfer`,
            cancelledBy: userId,
            cancelledAt: now,
            updatedAt: now,
          })
          .where(inArray(orders.id, allAbsorbedIds))
          .run();
      }
      // Create the merge group. anchor = source (Order A's home table).
      const mergeIns = tx
        .insert(mergedTables)
        .values({
          anchorTableId: ctx.sourceTable.id,
          orderId: orderAId,
          branchId: activeBranch.id,
          isActive: 1,
          createdAt: now,
        })
        .returning()
        .get();
      if (!mergeIns) {
        throw new Error("merge_insert_failed");
      }
      tx.insert(mergedTableMembers).values({ mergeId: mergeIns.id, tableId: ctx.sourceTable.id }).run();
      tx.insert(mergedTableMembers).values({ mergeId: mergeIns.id, tableId: ctx.destinationTable.id }).run();
      // Ensure Order A is now anchored on the source (it already should be —
      // safety belt for any odd legacy state where table_id drifted).
      tx.update(orders).set({ tableId: ctx.sourceTable.id, updatedAt: now }).where(eq(orders.id, orderAId)).run();
      return {
        mergeId: mergeIns.id,
        tableIds: [ctx.sourceTable.id, ctx.destinationTable.id],
      };
    });

    try {
      insertAuditLog({
        userId,
        branchId: activeBranch.id,
        action: "TABLE_TRANSFER_MERGED",
        entityType: "merge",
        entityId: mergeId,
        oldValue: { absorbed_order_ids: allAbsorbedIds },
        newValue: {
          source_table_id: ctx.sourceTable.id,
          destination_table_id: ctx.destinationTable.id,
          master_order_id: orderAId,
          absorbed_order_id: primaryAbsorbedId,
          absorbed_order_ids: allAbsorbedIds,
          table_ids: tableIds,
        },
      });
    } catch (error) {
      console.error("[tables/transfer-merge] failed to write audit log:", error);
    }
    try {
      recordSyncEventFromRequest(req, "TABLE_TRANSFER_MERGED", {
        merge_id: mergeId,
        table_ids: tableIds,
        order_id: orderAId,
        absorbed_order_id: primaryAbsorbedId,
        absorbed_order_ids: allAbsorbedIds,
        branch_id: activeBranch.id,
      });
    } catch (error) {
      console.error("[tables/transfer-merge] failed to record sync event:", error);
    }
    try {
      emitTableTransferMerged({
        merge_id: mergeId,
        table_ids: tableIds,
        order_id: orderAId,
        absorbed_order_id: primaryAbsorbedId,
        branch_id: activeBranch.id,
      });
    } catch (error) {
      console.error("[tables/transfer-merge] failed to emit TABLE_TRANSFER_MERGED:", error);
    }

    sendSuccess(res, {
      merge_id: mergeId,
      order_id: orderAId,
      absorbed_order_id: primaryAbsorbedId,
      absorbed_order_ids: allAbsorbedIds,
      table_ids: tableIds,
    });
  } catch (error) {
    console.error("[tables/transfer-merge] failed:", error);
    if (!res.headersSent) {
      sendError(res, 500, "TRANSFER_MERGE_FAILED", "Could not merge orders during transfer.");
    }
  }
});

export const tablesRouter = router;
