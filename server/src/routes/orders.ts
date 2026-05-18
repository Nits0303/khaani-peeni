import type { Request, Router } from "express";
import { Router as createRouter } from "express";
import { and, asc, eq, exists, inArray, isNull, ne, notExists, or, sql } from "drizzle-orm";
import { getDb } from "../db";
import {
  customFields,
  customers,
  kitchens,
  kotBatchItems,
  kotBatches,
  orderItemModifiers,
  orderItems,
  orders,
  outletConfig,
  receipts,
  restaurantTables,
} from "../db/schema";
import { insertAuditLog } from "../lib/audit-log";
import { toDisplayName } from "../lib/display-name";
import { sendError, sendSuccess } from "../lib/api-response";
import { emitOrderCompleted, emitOrderCreated, emitOrderStatusChanged } from "../lib/order-events";
import { orderTotalsSummary } from "../lib/order-totals";
import { outletLocalDateString } from "../lib/outlet-time";
import { isValidOrderPhone, normalizeOrderPhone } from "../lib/customer-order-link";
import { PHONE_VALIDATION_MESSAGE } from "../lib/phone-validation";
import { checkPermission } from "../lib/permissions";
import { recordSyncEventFromRequest } from "../lib/sync-event";
import { nextQsrTokenNumber, startQsrTokenMidnightWatcher } from "../lib/qsr-token";
import { kotBatchHasActionableKitchenLines } from "../../../shared/src/kot-kitchen-visibility";
import { handleOrdersHistoryGet } from "./orders-history";
import { registerOrdersSprint10Routes } from "./orders-sprint10";
import { registerOrdersSprint11Routes } from "./orders-sprint11";
import { registerOrdersBillingRoutes } from "./orders-billing";

const router = createRouter();

const BUSINESS_TYPES = new Set(["DINE_IN", "QSR", "CLOUD_KITCHEN"]);

const parseStoredBusinessTypes = (raw: string): string[] => {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(",")) {
    const p = part.trim();
    if (p && BUSINESS_TYPES.has(p) && !seen.has(p)) {
      seen.add(p);
      out.push(p);
    }
  }
  return out.length > 0 ? out : ["DINE_IN"];
};

const isQsrOutlet = (businessTypeRaw: string): boolean => parseStoredBusinessTypes(businessTypeRaw).includes("QSR");

const getUserId = (req: Request): number | null => {
  const raw = req.auth?.sub ? Number.parseInt(req.auth.sub, 10) : NaN;
  return Number.isFinite(raw) ? raw : null;
};

const loadOutletRow = () => getDb().select().from(outletConfig).limit(1).get();

const GRID_ACTIVE_STATUSES = ["PENDING", "IN_PROCESS", "COMPLETED"] as const;
const FLOOR_VISIBLE_STATUSES = ["PENDING", "IN_PROCESS", "COMPLETED", "BILLED"] as const;

const parseJsonObj = (raw: string | null | undefined): Record<string, unknown> => {
  if (!raw) {
    return {};
  }
  try {
    const p = JSON.parse(raw) as unknown;
    return p && typeof p === "object" && !Array.isArray(p) ? (p as Record<string, unknown>) : {};
  } catch {
    return {};
  }
};

const normalizeOrderCustomFields = (
  input: unknown,
  defs: { fieldName: string; fieldType: string; isRequired: number }[]
): { ok: true; data: Record<string, unknown> } | { ok: false; message: string } => {
  const payload =
    input && typeof input === "object" && !Array.isArray(input) ? (input as Record<string, unknown>) : {};
  const out: Record<string, unknown> = {};
  for (const d of defs) {
    const key = d.fieldName;
    const v = payload[key];
    if (v === undefined || v === null || v === "") {
      if (d.isRequired === 1) {
        return { ok: false, message: `${key} is required.` };
      }
      continue;
    }
    if (d.fieldType === "NUMBER") {
      const n = typeof v === "number" ? v : Number.parseFloat(String(v));
      if (!Number.isFinite(n)) {
        return { ok: false, message: `${key} must be a number.` };
      }
      out[key] = n;
      continue;
    }
    if (d.fieldType === "BOOLEAN") {
      out[key] = v === true || v === 1 || v === "1" || v === "true";
      continue;
    }
    if (d.fieldType === "DATE") {
      const s = String(v).trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) {
        return { ok: false, message: `${key} must be YYYY-MM-DD.` };
      }
      out[key] = s;
      continue;
    }
    out[key] = String(v);
  }
  return { ok: true, data: out };
};

const mapOrderRow = (
  db: ReturnType<typeof getDb>,
  row: typeof orders.$inferSelect,
  tableName: string | null,
  paymentStatus: string | null
) => {
  const { total_paise, line_count } = orderTotalsSummary(db, row.id);
  return {
    id: row.id,
    order_type: row.orderType,
    status: row.status,
    table_id: row.tableId,
    table_name: tableName,
    customer_id: row.customerId,
    customer_name: row.customerName,
    customer_phone: row.customerPhone,
    custom_fields: parseJsonObj(row.customFieldValues),
    delivery_address: row.deliveryAddress,
    delivery_person: row.deliveryPerson,
    token_number: row.tokenNumber,
    created_by: row.createdBy,
    created_at: row.createdAt,
    service_date: row.serviceDate,
    tax_calc_mode_snapshot: row.taxCalcModeSnapshot,
    branch_id: row.branchId,
    total_paise,
    line_count,
    payment_status: paymentStatus,
    banquet_booking_id: row.banquetBookingId ?? null,
  };
};

startQsrTokenMidnightWatcher(() => loadOutletRow()?.timezone ?? "UTC");

router.post("/", (req, res) => {
  if (!checkPermission(req, res, "CAN_CREATE_ORDER")) {
    return;
  }
  const userId = getUserId(req);
  if (userId === null) {
    sendError(res, 401, "AUTH_REQUIRED", "Invalid session.");
    return;
  }

  const outlet = loadOutletRow();
  const activeBranch = req.branch;
  if (!outlet) {
    sendError(res, 500, "OUTLET_MISSING", "Outlet configuration is missing.");
    return;
  }
  if (!activeBranch) {
    sendError(res, 400, "BRANCH_CONTEXT_REQUIRED", "Select a branch to access this module.");
    return;
  }

  const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
  const guestOrder =
    body.guest_order === true || body.guest_order === 1 || body.guest_order === "1" || body.guest_order === "true";
  const orderType = typeof body.order_type === "string" ? body.order_type.trim().toUpperCase() : "";
  if (!["DINE_IN", "TAKEAWAY", "DELIVERY"].includes(orderType)) {
    sendError(res, 400, "INVALID_ORDER_TYPE", "order_type must be DINE_IN, TAKEAWAY, or DELIVERY.");
    return;
  }

  const serviceDate = outletLocalDateString(outlet.timezone);
  const db = getDb();

  let tableId: number | null =
    typeof body.table_id === "number" && Number.isInteger(body.table_id) ? body.table_id : null;
  if (typeof body.table_id === "string" && body.table_id.trim() !== "") {
    const n = Number.parseInt(body.table_id, 10);
    if (Number.isInteger(n)) {
      tableId = n;
    }
  }

  const rawCustomerId = body.customer_id;
  let customerId: number | null = null;
  if (typeof rawCustomerId === "number" && Number.isInteger(rawCustomerId)) {
    customerId = rawCustomerId;
  } else if (typeof rawCustomerId === "string" && rawCustomerId.trim() !== "") {
    const n = Number.parseInt(rawCustomerId.trim(), 10);
    if (Number.isInteger(n)) {
      customerId = n;
    }
  }
  let customerName =
    typeof body.customer_name === "string"
      ? (() => {
          const n = toDisplayName(body.customer_name);
          return n || null;
        })()
      : null;
  let customerPhone = typeof body.customer_phone === "string" ? body.customer_phone.trim() || null : null;
  const deliveryPerson =
    typeof body.delivery_person === "string"
      ? (() => {
          const n = toDisplayName(body.delivery_person);
          return n || null;
        })()
      : null;
  const deliveryAddress = typeof body.delivery_address === "string" ? body.delivery_address.trim() || null : null;

  if (orderType === "DINE_IN") {
    if (tableId === null) {
      sendError(res, 400, "TABLE_REQUIRED", "table_id is required for dine-in orders.");
      return;
    }
    const t = db.select().from(restaurantTables).where(eq(restaurantTables.id, tableId)).get();
    if (!t || !t.isActive) {
      sendError(res, 400, "INVALID_TABLE", "Table not found or inactive.");
      return;
    }
  } else {
    tableId = null;
  }

  if (!guestOrder) {
    if (!customerName?.trim()) {
      sendError(res, 400, "CUSTOMER_NAME_REQUIRED", "Customer name is required.");
      return;
    }
    if (!customerPhone?.trim()) {
      sendError(res, 400, "CUSTOMER_PHONE_REQUIRED", "Contact phone is required (or use Guest order).");
      return;
    }
    const normalizedPhone = normalizeOrderPhone(customerPhone);
    if (!isValidOrderPhone(normalizedPhone)) {
      sendError(res, 400, "INVALID_PHONE", PHONE_VALIDATION_MESSAGE);
      return;
    }
    customerPhone = normalizedPhone;
    /** Profiles are created or updated only when a bill is generated — avoids orphan rows when orders are cancelled. */
    if (customerId != null) {
      const cust = db.select().from(customers).where(eq(customers.id, customerId)).get();
      if (!cust || cust.isActive !== 1) {
        sendError(res, 400, "INVALID_CUSTOMER", "Selected customer was not found or is inactive.");
        return;
      }
      const custPhone = normalizeOrderPhone(cust.phone ?? "");
      if (custPhone !== normalizedPhone) {
        sendError(
          res,
          400,
          "CUSTOMER_PHONE_MISMATCH",
          "Phone number does not match the selected customer profile."
        );
        return;
      }
    } else {
      customerId = null;
    }
  } else {
    customerId = null;
  }

  let tokenNumber: number | null = null;
  if (isQsrOutlet(outlet.businessType) && orderType === "TAKEAWAY") {
    tokenNumber = nextQsrTokenNumber(db, activeBranch.id, outlet.timezone);
  }

  const fieldDefs = db
    .select()
    .from(customFields)
    .where(and(eq(customFields.appliesTo, "ORDER"), eq(customFields.isActive, 1)))
    .all();
  const customFieldsIn = normalizeOrderCustomFields(body.custom_fields, fieldDefs);
  if (!customFieldsIn.ok) {
    sendError(res, 400, "VALIDATION_ERROR", customFieldsIn.message);
    return;
  }

  const insertValues = {
    orderType,
    status: "PENDING",
    tableId,
    customerId,
    customerName,
    customerPhone,
    customFieldValues: JSON.stringify(customFieldsIn.data),
    deliveryAddress,
    deliveryPerson,
    tokenNumber,
    createdBy: userId,
    taxCalcModeSnapshot: outlet.taxCalcMode,
    branchId: activeBranch.id,
    serviceDate,
  };

  const inserted = db.insert(orders).values(insertValues).returning().get();
  if (!inserted) {
    sendError(res, 500, "INSERT_FAILED", "Could not create order.");
    return;
  }

  insertAuditLog({
    userId,
    action: "ORDER_CREATED",
    entityType: "order",
    entityId: inserted.id,
    oldValue: null,
    newValue: { order_type: orderType, table_id: tableId, token_number: tokenNumber },
  });

  emitOrderCreated({
    order_id: inserted.id,
    order_type: orderType,
    table_id: tableId,
    created_by: userId,
    branch_id: inserted.branchId,
  });

  recordSyncEventFromRequest(req, "ORDER_CREATED", {
    order_id: inserted.id,
    order_type: orderType,
    table_id: tableId,
    created_by: userId,
  });

  const tname =
    inserted.tableId !== null
      ? db.select({ name: restaurantTables.name }).from(restaurantTables).where(eq(restaurantTables.id, inserted.tableId)).get()
          ?.name ?? null
      : null;

  sendSuccess(res, {
    order: mapOrderRow(db, inserted, tname, null),
  });
});

/**
 * Replace customer / guest details on an empty dine-in order (no lines yet).
 * Lets wait staff re-open the table and correct customer after leaving POS without ordering.
 */
router.put("/:id/customer", (req, res) => {
  if (!checkPermission(req, res, "CAN_EDIT_ORDER")) {
    return;
  }
  const orderId = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(orderId)) {
    sendError(res, 400, "INVALID_ID", "Invalid order id.");
    return;
  }
  const userId = getUserId(req);
  if (userId === null) {
    sendError(res, 401, "AUTH_REQUIRED", "Invalid session.");
    return;
  }

  const db = getDb();
  const orderRow = db.select().from(orders).where(eq(orders.id, orderId)).get();
  if (!orderRow) {
    sendError(res, 404, "NOT_FOUND", "Order not found.");
    return;
  }
  if (orderRow.orderType !== "DINE_IN") {
    sendError(res, 400, "NOT_DINE_IN", "Only dine-in orders support this update.");
    return;
  }
  if (orderRow.status !== "PENDING") {
    sendError(res, 400, "INVALID_STATUS", "Only pending orders with no items can change customer this way.");
    return;
  }
  const billed = db
    .select({ id: receipts.id })
    .from(receipts)
    .where(and(eq(receipts.orderId, orderId), isNull(receipts.voidedAt)))
    .get();
  if (billed) {
    sendError(res, 400, "BILLED", "This order cannot be edited.");
    return;
  }

  const lineCountRow = db
    .select({ n: sql<number>`count(*)` })
    .from(orderItems)
    .where(and(eq(orderItems.orderId, orderId), eq(orderItems.isCancelled, 0)))
    .get();
  const lineCount = Number(lineCountRow?.n ?? 0);
  if (lineCount > 0) {
    sendError(res, 400, "ORDER_NOT_EMPTY", "This order already has items; use the order screen to manage it.");
    return;
  }

  const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
  const guestOrder =
    body.guest_order === true || body.guest_order === 1 || body.guest_order === "1" || body.guest_order === "true";

  const rawCustomerId = body.customer_id;
  let customerId: number | null = null;
  if (typeof rawCustomerId === "number" && Number.isInteger(rawCustomerId)) {
    customerId = rawCustomerId;
  } else if (typeof rawCustomerId === "string" && rawCustomerId.trim() !== "") {
    const n = Number.parseInt(rawCustomerId.trim(), 10);
    if (Number.isInteger(n)) {
      customerId = n;
    }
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
      sendError(res, 400, "CUSTOMER_NAME_REQUIRED", "Customer name is required.");
      return;
    }
    if (!customerPhone?.trim()) {
      sendError(res, 400, "CUSTOMER_PHONE_REQUIRED", "Contact phone is required (or use Guest order).");
      return;
    }
    const normalizedPhone = normalizeOrderPhone(customerPhone);
    if (!isValidOrderPhone(normalizedPhone)) {
      sendError(res, 400, "INVALID_PHONE", PHONE_VALIDATION_MESSAGE);
      return;
    }
    customerPhone = normalizedPhone;
    if (customerId != null) {
      const cust = db.select().from(customers).where(eq(customers.id, customerId)).get();
      if (!cust || cust.isActive !== 1) {
        sendError(res, 400, "INVALID_CUSTOMER", "Selected customer was not found or is inactive.");
        return;
      }
      const custPhone = normalizeOrderPhone(cust.phone ?? "");
      if (custPhone !== normalizedPhone) {
        sendError(
          res,
          400,
          "CUSTOMER_PHONE_MISMATCH",
          "Phone number does not match the selected customer profile."
        );
        return;
      }
    } else {
      customerId = null;
    }
  } else {
    customerId = null;
  }

  const outlet = loadOutletRow();
  if (!outlet) {
    sendError(res, 500, "OUTLET_MISSING", "Outlet configuration is missing.");
    return;
  }
  const fieldDefs = db
    .select()
    .from(customFields)
    .where(and(eq(customFields.appliesTo, "ORDER"), eq(customFields.isActive, 1)))
    .all();
  const customFieldsIn = normalizeOrderCustomFields(body.custom_fields, fieldDefs);
  if (!customFieldsIn.ok) {
    sendError(res, 400, "VALIDATION_ERROR", customFieldsIn.message);
    return;
  }

  const now = new Date().toISOString();
  db.update(orders)
    .set({
      customerId: guestOrder ? null : customerId,
      customerName: guestOrder ? (customerName?.trim() || null) : customerName,
      customerPhone: guestOrder ? (customerPhone?.trim() || null) : customerPhone,
      customFieldValues: JSON.stringify(customFieldsIn.data),
      updatedAt: now,
    })
    .where(eq(orders.id, orderId))
    .run();

  const updated = db.select().from(orders).where(eq(orders.id, orderId)).get();
  if (!updated) {
    sendError(res, 500, "UPDATE_FAILED", "Could not update order.");
    return;
  }

  insertAuditLog({
    userId,
    action: "ORDER_UPDATED",
    entityType: "order",
    entityId: orderId,
    oldValue: { customer: "previous" },
    newValue: { guest_order: guestOrder, customer_id: updated.customerId },
  });

  emitOrderStatusChanged({
    order_id: orderId,
    status: updated.status,
    table_id: updated.tableId,
    order_type: updated.orderType,
    branch_id: updated.branchId,
  });

  recordSyncEventFromRequest(req, "ORDER_UPDATED", {
    order_id: orderId,
    field: "customer",
  });

  const tname =
    updated.tableId !== null
      ? db.select({ name: restaurantTables.name }).from(restaurantTables).where(eq(restaurantTables.id, updated.tableId)).get()
          ?.name ?? null
      : null;

  sendSuccess(res, {
    order: mapOrderRow(db, updated, tname, null),
  });
});

router.get("/", (req, res) => {
  if (!checkPermission(req, res, "ACCESS_ORDERS")) {
    return;
  }

  if (req.query.history === "1" || req.query.history === "true") {
    handleOrdersHistoryGet(req, res);
    return;
  }

  const outlet = loadOutletRow();
  const activeBranch = req.branch;
  if (!outlet) {
    sendError(res, 500, "OUTLET_MISSING", "Outlet configuration is missing.");
    return;
  }
  if (!activeBranch) {
    sendError(res, 400, "BRANCH_CONTEXT_REQUIRED", "Select a branch to access this module.");
    return;
  }

  const serviceDate =
    typeof req.query.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(req.query.date)
      ? req.query.date
      : outletLocalDateString(outlet.timezone);

  const statusParam = typeof req.query.status === "string" ? req.query.status.trim() : "";
  const statuses = statusParam
    ? statusParam
        .split(",")
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean)
    : [...FLOOR_VISIBLE_STATUSES];

  const orderTypeFilter = typeof req.query.order_type === "string" ? req.query.order_type.trim().toUpperCase() : "";
  const tableIdRaw = req.query.table_id;
  const tableIdFilter =
    typeof tableIdRaw === "string" && tableIdRaw !== ""
      ? Number.parseInt(tableIdRaw, 10)
      : typeof tableIdRaw === "number"
        ? tableIdRaw
        : null;

  const includeKot =
    req.query.include_kot_batches === "1" ||
    req.query.include_kot_batches === "true" ||
    req.query.include_kot_batches === "yes";
  /** Sprint 18 — kitchen reconnect: QUEUED returns QUEUED+FAILED batches, then marks them DELIVERED. */
  const kotStatusQ =
    typeof req.query.kot_status === "string" ? req.query.kot_status.trim().toUpperCase() : "";
  /**
   * Sprint 28 — optional `kitchen_id` filter so the kitchen display only sees
   * batches routed to its station. `null` / missing means "all kitchens", which
   * matches the legacy behaviour and is also what Admin/Manager use for the
   * "All Kitchens" view.
   */
  const kitchenIdRaw = req.query.kitchen_id;
  const kitchenIdFilter =
    typeof kitchenIdRaw === "string" && kitchenIdRaw !== ""
      ? Number.parseInt(kitchenIdRaw, 10)
      : typeof kitchenIdRaw === "number"
        ? kitchenIdRaw
        : null;

  const db = getDb();

  const noActiveReceipt = notExists(
    db.select({ id: receipts.id }).from(receipts).where(and(eq(receipts.orderId, orders.id), isNull(receipts.voidedAt)))
  );
  const hasPendingPaymentReceipt = exists(
    db
      .select({ id: receipts.id })
      .from(receipts)
      .where(and(eq(receipts.orderId, orders.id), isNull(receipts.voidedAt), eq(receipts.paymentStatus, "NOT_PAID")))
  );

  const baseConds = [
    eq(orders.branchId, activeBranch.id),
    eq(orders.serviceDate, serviceDate),
    inArray(orders.status, statuses as unknown as string[]),
    or(
      and(ne(orders.status, "BILLED"), noActiveReceipt),
      and(eq(orders.status, "BILLED"), hasPendingPaymentReceipt)
    ),
  ];
  if (orderTypeFilter) {
    baseConds.push(eq(orders.orderType, orderTypeFilter));
  }
  if (tableIdFilter !== null && Number.isInteger(tableIdFilter)) {
    baseConds.push(eq(orders.tableId, tableIdFilter));
  }

  const orderRows = db
    .select()
    .from(orders)
    .where(and(...baseConds))
    .orderBy(asc(orders.createdAt))
    .all();

  const ordersOut = orderRows.map((row) => {
    const tname =
      row.tableId !== null
        ? db.select({ name: restaurantTables.name }).from(restaurantTables).where(eq(restaurantTables.id, row.tableId)).get()
            ?.name ?? null
        : null;
    const paymentStatus =
      db
        .select({ paymentStatus: receipts.paymentStatus })
        .from(receipts)
        .where(and(eq(receipts.orderId, row.id), isNull(receipts.voidedAt)))
        .get()?.paymentStatus ?? null;
    return mapOrderRow(db, row, tname, paymentStatus);
  });

  if (!includeKot) {
    sendSuccess(res, { orders: ordersOut, service_date: serviceDate });
    return;
  }

  const kotWhereParts = [
    eq(orders.branchId, activeBranch.id),
    eq(orders.serviceDate, serviceDate),
    inArray(orders.status, [...GRID_ACTIVE_STATUSES] as unknown as string[]),
    noActiveReceipt,
    ne(kotBatches.deliveryStatus, "VOID"),
  ];
  if (kotStatusQ === "QUEUED") {
    kotWhereParts.push(inArray(kotBatches.deliveryStatus, ["QUEUED", "FAILED"]));
  }
  if (kitchenIdFilter !== null && Number.isInteger(kitchenIdFilter)) {
    kotWhereParts.push(eq(kotBatches.kitchenId, kitchenIdFilter));
  }
  const kotWhere = and(...kotWhereParts);

  const kotRows = db
    .select({
      batch: kotBatches,
      order: orders,
      tableName: restaurantTables.name,
      kitchenName: kitchens.name,
    })
    .from(kotBatches)
    .innerJoin(orders, eq(kotBatches.orderId, orders.id))
    .leftJoin(restaurantTables, eq(orders.tableId, restaurantTables.id))
    .leftJoin(kitchens, eq(kotBatches.kitchenId, kitchens.id))
    .where(kotWhere)
    .orderBy(asc(kotBatches.sentAt), asc(kotBatches.id))
    .all();

  type BuiltKot = {
    row: (typeof kotRows)[number];
    items: {
      order_item_id: number;
      quantity: number;
      item_name: string;
      variant_name: string;
      kitchen_note: string | null;
      is_cancelled_line: boolean;
      food_ready_notified_at: string | null;
      modifiers: { name: string; quantity: number }[];
    }[];
    kitchenName: string | null;
  };

  const built: BuiltKot[] = kotRows.map((r) => {
    const links = db
      .select({ orderItemId: kotBatchItems.orderItemId })
      .from(kotBatchItems)
      .where(eq(kotBatchItems.kotBatchId, r.batch.id))
      .all();
    const itemIds = links.map((l) => l.orderItemId);
    const itemsPayload: BuiltKot["items"] = [];

    for (const oiid of itemIds) {
      const it = db.select().from(orderItems).where(eq(orderItems.id, oiid)).get();
      if (!it) {
        continue;
      }
      const mods = db
        .select()
        .from(orderItemModifiers)
        .where(eq(orderItemModifiers.orderItemId, it.id))
        .all();
      itemsPayload.push({
        order_item_id: it.id,
        quantity: it.quantity,
        item_name: it.isLoyaltyReward === 1 ? `${it.itemNameSnapshot} (Loyalty)` : it.itemNameSnapshot,
        variant_name: it.variantNameSnapshot,
        kitchen_note: it.notes,
        is_cancelled_line: Boolean(it.isCancelled),
        food_ready_notified_at: it.foodReadyNotifiedAt ?? null,
        modifiers: mods.map((m) => ({ name: m.modifierNameSnapshot, quantity: m.quantity })),
      });
    }

    return { row: r, items: itemsPayload, kitchenName: r.kitchenName ?? null };
  });

  const visibleBuilt = built.filter(({ items }) => kotBatchHasActionableKitchenLines(items));

  const batchesByOrderVisible = new Map<number, BuiltKot[]>();
  for (const b of visibleBuilt) {
    const oid = b.row.order.id;
    const list = batchesByOrderVisible.get(oid) ?? [];
    list.push(b);
    batchesByOrderVisible.set(oid, list);
  }
  for (const list of batchesByOrderVisible.values()) {
    list.sort(
      (a, b) =>
        a.row.batch.sentAt.localeCompare(b.row.batch.sentAt) || a.row.batch.id - b.row.batch.id
    );
  }

  const kot_batches = visibleBuilt.map((b) => {
    const r = b.row;
    const list = batchesByOrderVisible.get(r.order.id) ?? [];
    const kot_number = list.findIndex((x) => x.row.batch.id === r.batch.id) + 1;
    return {
      id: r.batch.id,
      order_id: r.order.id,
      kot_number,
      kot_event_id: r.batch.kotEventId,
      is_cancellation: Boolean(r.batch.isCancellation),
      sent_at: r.batch.sentAt,
      sent_by: r.batch.sentBy,
      order_type: r.order.orderType,
      order_status: r.order.status,
      /**
       * Sprint 27 follow-up — per-batch "in process" flag. Independent of the
       * order's overall status so sibling batches under the same order stay
       * queued until the kitchen explicitly starts each one.
       */
      kitchen_started_at: r.batch.kitchenStartedAt ?? null,
      table_id: r.order.tableId,
      table_name: r.tableName,
      customer_name: r.order.customerName,
      customer_phone: r.order.customerPhone,
      token_number: r.order.tokenNumber,
      kitchen_id: r.batch.kitchenId ?? null,
      kitchen_name: b.kitchenName,
      items: b.items,
    };
  });

  kot_batches.sort((a, b) => a.sent_at.localeCompare(b.sent_at) || a.id - b.id);

  if (kotStatusQ === "QUEUED") {
    const toMark = new Set<number>();
    for (const b of visibleBuilt) {
      const ds = b.row.batch.deliveryStatus;
      if (ds === "QUEUED" || ds === "FAILED") {
        toMark.add(b.row.batch.id);
      }
    }
    for (const bid of toMark) {
      db.update(kotBatches).set({ deliveryStatus: "DELIVERED" }).where(eq(kotBatches.id, bid)).run();
    }
  }

  sendSuccess(res, { orders: ordersOut, kot_batches, service_date: serviceDate });
});

registerOrdersSprint10Routes(router);
registerOrdersSprint11Routes(router);
registerOrdersBillingRoutes(router);

router.put("/:id/status", (req, res) => {
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(id)) {
    sendError(res, 400, "INVALID_ID", "Invalid order id.");
    return;
  }

  const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
  const nextStatus = typeof body.status === "string" ? body.status.trim().toUpperCase() : "";
  if (!nextStatus) {
    sendError(res, 400, "INVALID_BODY", "status is required.");
    return;
  }

  const userId = getUserId(req);

  const db = getDb();
  const row = db.select().from(orders).where(eq(orders.id, id)).get();
  if (!row) {
    sendError(res, 404, "NOT_FOUND", "Order not found.");
    return;
  }

  const prev = row.status;

  if (nextStatus === "IN_PROCESS") {
    if (!checkPermission(req, res, "ACCESS_ORDERS")) {
      return;
    }
    if (prev !== "PENDING") {
      sendError(res, 400, "INVALID_TRANSITION", "Only PENDING orders can move to IN_PROCESS.");
      return;
    }
  } else if (nextStatus === "COMPLETED") {
    if (!checkPermission(req, res, "CAN_MARK_ORDER_COMPLETED")) {
      return;
    }
    if (prev !== "IN_PROCESS" && prev !== "PENDING") {
      sendError(res, 400, "INVALID_TRANSITION", "Invalid status transition to COMPLETED.");
      return;
    }
  } else {
    sendError(res, 400, "INVALID_STATUS", "Unsupported status for this endpoint.");
    return;
  }

  const now = new Date().toISOString();
  const completedAt = nextStatus === "COMPLETED" ? now : row.completedAt;

  db.update(orders)
    .set({
      status: nextStatus,
      completedAt,
      updatedAt: now,
    })
    .where(eq(orders.id, id))
    .run();

  const updated = db.select().from(orders).where(eq(orders.id, id)).get();
  if (!updated) {
    sendError(res, 500, "UPDATE_FAILED", "Could not update order.");
    return;
  }

  insertAuditLog({
    userId,
    action: "ORDER_STATUS_CHANGED",
    entityType: "order",
    entityId: id,
    oldValue: { status: prev },
    newValue: { status: nextStatus },
  });

  emitOrderStatusChanged({
    order_id: id,
    status: nextStatus,
    table_id: updated.tableId,
    order_type: updated.orderType,
    branch_id: updated.branchId,
  });

  recordSyncEventFromRequest(req, "ORDER_STATUS_CHANGED", {
    order_id: id,
    status: nextStatus,
    previous_status: prev,
    table_id: updated.tableId,
    order_type: updated.orderType,
  });
  if (nextStatus === "COMPLETED") {
    recordSyncEventFromRequest(req, "ORDER_COMPLETED", {
      order_id: id,
      table_id: updated.tableId,
      order_type: updated.orderType,
    });
    emitOrderCompleted({
      order_id: id,
      table_id: updated.tableId,
      order_type: updated.orderType,
      branch_id: updated.branchId,
    });
  }

  const tname =
    updated.tableId !== null
      ? db.select({ name: restaurantTables.name }).from(restaurantTables).where(eq(restaurantTables.id, updated.tableId)).get()
          ?.name ?? null
      : null;
  const paymentStatus =
    updated.orderType === "DELIVERY"
      ? (db.select({ paymentStatus: receipts.paymentStatus }).from(receipts).where(eq(receipts.orderId, updated.id)).get()
          ?.paymentStatus ?? "NOT_PAID")
      : null;

  sendSuccess(res, { order: mapOrderRow(db, updated, tname, paymentStatus) });
});

export const ordersRouter: Router = router;
