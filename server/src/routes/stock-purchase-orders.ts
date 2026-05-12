import { Router } from "express";
import type { Request } from "express";
import { and, asc, desc, eq, gte, inArray, lte, sql } from "drizzle-orm";
import { getDb } from "../db";
import {
  ingredients,
  outletConfig,
  purchaseOrderItems,
  purchaseOrders,
  stockLedger,
  suppliers,
  users,
} from "../db/schema";
import { sendError, sendSuccess } from "../lib/api-response";
import { insertAuditLog } from "../lib/audit-log";
import { checkPermission } from "../lib/permissions";
import { branchEqLex } from "../lib/promo-evaluator";
import { nextPoNumber } from "../lib/next-po-number";
import { outletLocalDateString } from "../lib/outlet-time";
import { ingredientSnapshots } from "../lib/stock-ledger-snapshot";

/**
 * Sprint 25 — Purchase Orders.
 * All endpoints branch-scoped via `req.branch?.id` and gated by CAN_ADD_STOCK.
 *
 * Status transitions (validated server-side):
 *   DRAFT -> SENT | CANCELLED
 *   SENT -> PARTIALLY_RECEIVED | RECEIVED | CANCELLED | CLOSED_WITH_VARIANCE
 *   PARTIALLY_RECEIVED -> RECEIVED | CLOSED_WITH_VARIANCE | CANCELLED
 *   RECEIVED, CLOSED_WITH_VARIANCE, CANCELLED -> terminal
 */

const router = Router();

const VALID_STATUSES = [
  "DRAFT",
  "SENT",
  "PARTIALLY_RECEIVED",
  "RECEIVED",
  "CANCELLED",
  "CLOSED_WITH_VARIANCE",
] as const;
type PoStatus = (typeof VALID_STATUSES)[number];

const ALLOWED_TRANSITIONS: Record<PoStatus, PoStatus[]> = {
  DRAFT: ["SENT", "CANCELLED"],
  SENT: ["PARTIALLY_RECEIVED", "RECEIVED", "CANCELLED", "CLOSED_WITH_VARIANCE"],
  PARTIALLY_RECEIVED: ["RECEIVED", "CLOSED_WITH_VARIANCE", "CANCELLED"],
  RECEIVED: [],
  CANCELLED: [],
  CLOSED_WITH_VARIANCE: [],
};

const getUserId = (req: Request): number | null => {
  const raw = req.auth?.sub ? Number.parseInt(req.auth.sub, 10) : NaN;
  return Number.isFinite(raw) ? raw : null;
};

const requireBranchId = (req: Request, res: Parameters<typeof sendError>[0]): string | null => {
  const branchId = req.branch?.id;
  if (!branchId) {
    sendError(res, 400, "BRANCH_CONTEXT_REQUIRED", "Select a branch to access this module.");
    return null;
  }
  return branchId;
};

const getOutletTimezone = (branchId: string): string => {
  const db = getDb();
  const cfg = db
    .select({ timezone: outletConfig.timezone })
    .from(outletConfig)
    .where(branchEqLex(outletConfig.branchId, branchId))
    .get();
  return cfg?.timezone || "UTC";
};

interface PoLineInput {
  ingredient_id: number;
  quantity_ordered: number;
  unit_cost_paise: number;
  notes?: string | null;
}

const parseLineItems = (raw: unknown): { ok: true; lines: PoLineInput[] } | { ok: false; message: string } => {
  if (!Array.isArray(raw)) {
    return { ok: false, message: "line_items must be an array." };
  }
  if (raw.length === 0) {
    return { ok: false, message: "At least one line item is required." };
  }
  const out: PoLineInput[] = [];
  const seen = new Set<number>();
  for (let i = 0; i < raw.length; i++) {
    const r = raw[i];
    if (!r || typeof r !== "object") {
      return { ok: false, message: `Line ${i + 1} is invalid.` };
    }
    const item = r as Record<string, unknown>;
    const ingredientId = Number(item.ingredient_id);
    const qty = Number(item.quantity_ordered ?? item.quantity);
    const unitCostPaiseRaw =
      item.unit_cost_paise !== undefined
        ? Number(item.unit_cost_paise)
        : item.unit_cost !== undefined
          ? Math.round(Number(item.unit_cost) * 100)
          : 0;
    if (!Number.isInteger(ingredientId) || ingredientId <= 0) {
      return { ok: false, message: `Line ${i + 1}: invalid ingredient.` };
    }
    if (!Number.isFinite(qty) || qty <= 0) {
      return { ok: false, message: `Line ${i + 1}: quantity must be greater than zero.` };
    }
    const unitCost = Number.isFinite(unitCostPaiseRaw) && unitCostPaiseRaw >= 0 ? Math.round(unitCostPaiseRaw) : 0;
    if (seen.has(ingredientId)) {
      return { ok: false, message: `Line ${i + 1}: ingredient appears more than once.` };
    }
    seen.add(ingredientId);
    out.push({
      ingredient_id: ingredientId,
      quantity_ordered: qty,
      unit_cost_paise: unitCost,
      notes: typeof item.notes === "string" ? item.notes.trim() || null : null,
    });
  }
  return { ok: true, lines: out };
};

const ensureIngredientsBelongToBranch = (
  branchId: string,
  ingredientIds: number[]
): { ok: true; rows: (typeof ingredients.$inferSelect)[] } | { ok: false; message: string } => {
  if (ingredientIds.length === 0) return { ok: true, rows: [] };
  const db = getDb();
  const rows = db
    .select()
    .from(ingredients)
    .where(and(inArray(ingredients.id, ingredientIds), branchEqLex(ingredients.branchId, branchId)))
    .all();
  if (rows.length !== ingredientIds.length) {
    return {
      ok: false,
      message: "One or more ingredients do not belong to this branch.",
    };
  }
  return { ok: true, rows };
};

const serializePoListRow = (
  row: typeof purchaseOrders.$inferSelect & { supplier_name: string | null; item_count: number }
): Record<string, unknown> => ({
  id: row.id,
  po_number: row.poNumber,
  supplier_id: row.supplierId,
  supplier_name: row.supplier_name,
  status: row.status,
  expected_delivery: row.expectedDelivery,
  total_amount: row.totalAmount,
  item_count: row.item_count,
  notes: row.notes,
  created_at: row.createdAt,
  updated_at: row.updatedAt,
});

const serializePoDetail = (
  po: typeof purchaseOrders.$inferSelect,
  supplier: typeof suppliers.$inferSelect | null,
  lines: (typeof purchaseOrderItems.$inferSelect & {
    ingredient_name: string;
    ingredient_unit: string;
  })[],
  createdByName: string | null
): Record<string, unknown> => ({
  id: po.id,
  branch_id: po.branchId,
  po_number: po.poNumber,
  status: po.status,
  expected_delivery: po.expectedDelivery,
  notes: po.notes,
  total_amount: po.totalAmount,
  created_by: po.createdBy,
  created_by_name: createdByName,
  created_at: po.createdAt,
  updated_at: po.updatedAt,
  supplier: supplier
    ? {
        id: supplier.id,
        name: supplier.name,
        contact_name: supplier.contactName,
        phone: supplier.phone,
        email: supplier.email,
        gst_number: supplier.gstNumber,
        payment_terms: supplier.paymentTerms,
        is_active: supplier.isActive === 1,
      }
    : null,
  items: lines.map((l) => ({
    id: l.id,
    ingredient_id: l.ingredientId,
    ingredient_name: l.ingredient_name,
    ingredient_unit: l.ingredient_unit,
    quantity_ordered: l.quantityOrdered,
    quantity_received: l.quantityReceived,
    unit_cost: l.unitCost,
    line_total: l.lineTotal,
    notes: l.notes,
  })),
});

router.get("/", (req, res) => {
  if (!checkPermission(req, res, "CAN_ADD_STOCK")) return;
  const branchId = requireBranchId(req, res);
  if (!branchId) return;

  const db = getDb();
  const conditions = [branchEqLex(purchaseOrders.branchId, branchId)];

  const statusRaw = typeof req.query.status === "string" ? req.query.status.trim().toUpperCase() : "";
  if (statusRaw && (VALID_STATUSES as readonly string[]).includes(statusRaw)) {
    conditions.push(eq(purchaseOrders.status, statusRaw));
  }
  const supplierIdRaw = Number(req.query.supplier_id);
  if (Number.isInteger(supplierIdRaw) && supplierIdRaw > 0) {
    conditions.push(eq(purchaseOrders.supplierId, supplierIdRaw));
  }
  const createdFrom = typeof req.query.created_from === "string" ? req.query.created_from.trim() : "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(createdFrom)) {
    conditions.push(gte(purchaseOrders.createdAt, `${createdFrom} 00:00:00`));
  }
  const createdTo = typeof req.query.created_to === "string" ? req.query.created_to.trim() : "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(createdTo)) {
    conditions.push(lte(purchaseOrders.createdAt, `${createdTo} 23:59:59`));
  }
  const deliveryFrom = typeof req.query.delivery_from === "string" ? req.query.delivery_from.trim() : "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(deliveryFrom)) {
    conditions.push(gte(purchaseOrders.expectedDelivery, deliveryFrom));
  }
  const deliveryTo = typeof req.query.delivery_to === "string" ? req.query.delivery_to.trim() : "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(deliveryTo)) {
    conditions.push(lte(purchaseOrders.expectedDelivery, deliveryTo));
  }

  const page = Math.max(1, Number.parseInt(String(req.query.page ?? "1"), 10) || 1);
  const limit = Math.min(100, Math.max(1, Number.parseInt(String(req.query.limit ?? "20"), 10) || 20));
  const offset = (page - 1) * limit;

  const whereExpr = and(...conditions);

  const totalRow = db
    .select({ n: sql<number>`count(*)` })
    .from(purchaseOrders)
    .where(whereExpr)
    .get();
  const totalCount = Number(totalRow?.n ?? 0);

  const rawRows = db
    .select({
      id: purchaseOrders.id,
      branchId: purchaseOrders.branchId,
      poNumber: purchaseOrders.poNumber,
      supplierId: purchaseOrders.supplierId,
      supplier_name: suppliers.name,
      status: purchaseOrders.status,
      expectedDelivery: purchaseOrders.expectedDelivery,
      notes: purchaseOrders.notes,
      totalAmount: purchaseOrders.totalAmount,
      createdBy: purchaseOrders.createdBy,
      createdAt: purchaseOrders.createdAt,
      updatedAt: purchaseOrders.updatedAt,
      item_count: sql<number>`(SELECT COUNT(*) FROM ${purchaseOrderItems} WHERE ${purchaseOrderItems.poId} = ${purchaseOrders.id})`,
    })
    .from(purchaseOrders)
    .leftJoin(suppliers, eq(suppliers.id, purchaseOrders.supplierId))
    .where(whereExpr)
    .orderBy(desc(purchaseOrders.createdAt), desc(purchaseOrders.id))
    .limit(limit)
    .offset(offset)
    .all();

  sendSuccess(res, {
    purchase_orders: rawRows.map((r) =>
      serializePoListRow({
        id: r.id,
        branchId: r.branchId,
        poNumber: r.poNumber,
        supplierId: r.supplierId,
        supplier_name: r.supplier_name,
        status: r.status,
        expectedDelivery: r.expectedDelivery,
        notes: r.notes,
        totalAmount: r.totalAmount,
        createdBy: r.createdBy,
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
        item_count: Number(r.item_count ?? 0),
      })
    ),
    total_count: totalCount,
    total_pages: Math.max(1, Math.ceil(totalCount / limit)),
    page,
    limit,
  });
});

const loadPoDetail = (
  branchId: string,
  poId: number
): {
  po: typeof purchaseOrders.$inferSelect;
  supplier: typeof suppliers.$inferSelect | null;
  lines: (typeof purchaseOrderItems.$inferSelect & {
    ingredient_name: string;
    ingredient_unit: string;
  })[];
  createdByName: string | null;
} | null => {
  const db = getDb();
  const po = db
    .select()
    .from(purchaseOrders)
    .where(and(eq(purchaseOrders.id, poId), branchEqLex(purchaseOrders.branchId, branchId)))
    .get();
  if (!po) return null;
  const supplier = db.select().from(suppliers).where(eq(suppliers.id, po.supplierId)).get() ?? null;
  const lines = db
    .select({
      id: purchaseOrderItems.id,
      poId: purchaseOrderItems.poId,
      ingredientId: purchaseOrderItems.ingredientId,
      quantityOrdered: purchaseOrderItems.quantityOrdered,
      quantityReceived: purchaseOrderItems.quantityReceived,
      unitCost: purchaseOrderItems.unitCost,
      lineTotal: purchaseOrderItems.lineTotal,
      notes: purchaseOrderItems.notes,
      ingredient_name: ingredients.name,
      ingredient_unit: ingredients.unit,
    })
    .from(purchaseOrderItems)
    .leftJoin(ingredients, eq(ingredients.id, purchaseOrderItems.ingredientId))
    .where(eq(purchaseOrderItems.poId, poId))
    .orderBy(asc(purchaseOrderItems.id))
    .all();
  const creatorRow = db
    .select({ name: users.name })
    .from(users)
    .where(eq(users.id, po.createdBy))
    .get();
  return {
    po,
    supplier,
    lines: lines.map((l) => ({
      id: l.id,
      poId: l.poId,
      ingredientId: l.ingredientId,
      quantityOrdered: l.quantityOrdered,
      quantityReceived: l.quantityReceived,
      unitCost: l.unitCost,
      lineTotal: l.lineTotal,
      notes: l.notes,
      ingredient_name: l.ingredient_name ?? "",
      ingredient_unit: l.ingredient_unit ?? "",
    })),
    createdByName: creatorRow?.name ?? null,
  };
};

router.get("/:id", (req, res) => {
  if (!checkPermission(req, res, "CAN_ADD_STOCK")) return;
  const branchId = requireBranchId(req, res);
  if (!branchId) return;
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(id)) {
    sendError(res, 400, "INVALID_ID", "Invalid PO id.");
    return;
  }
  const detail = loadPoDetail(branchId, id);
  if (!detail) {
    sendError(res, 404, "NOT_FOUND", "Purchase order not found.");
    return;
  }
  sendSuccess(res, serializePoDetail(detail.po, detail.supplier, detail.lines, detail.createdByName));
});

router.post("/", (req, res) => {
  if (!checkPermission(req, res, "CAN_ADD_STOCK")) return;
  const branchId = requireBranchId(req, res);
  if (!branchId) return;
  const userId = getUserId(req);
  if (userId === null) {
    sendError(res, 401, "AUTH_REQUIRED", "Invalid session.");
    return;
  }

  const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
  const supplierId = Number(body.supplier_id);
  if (!Number.isInteger(supplierId) || supplierId <= 0) {
    sendError(res, 400, "VALIDATION_ERROR", "Supplier is required.");
    return;
  }
  const expectedDeliveryRaw = typeof body.expected_delivery === "string" ? body.expected_delivery.trim() : "";
  let expectedDelivery: string | null = null;
  if (expectedDeliveryRaw) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(expectedDeliveryRaw)) {
      sendError(res, 400, "VALIDATION_ERROR", "Expected delivery must be YYYY-MM-DD.");
      return;
    }
    expectedDelivery = expectedDeliveryRaw;
  }
  const notes = typeof body.notes === "string" ? body.notes.trim() || null : null;

  const lineParse = parseLineItems(body.line_items);
  if (!lineParse.ok) {
    sendError(res, 400, "VALIDATION_ERROR", lineParse.message);
    return;
  }
  const lines = lineParse.lines;

  const db = getDb();

  const supplierRow = db
    .select()
    .from(suppliers)
    .where(and(eq(suppliers.id, supplierId), branchEqLex(suppliers.branchId, branchId)))
    .get();
  if (!supplierRow) {
    sendError(res, 400, "VALIDATION_ERROR", "Supplier not found in this branch.");
    return;
  }
  if (supplierRow.isActive !== 1) {
    sendError(res, 400, "SUPPLIER_INACTIVE", "Supplier is inactive.");
    return;
  }

  const ingrCheck = ensureIngredientsBelongToBranch(branchId, lines.map((l) => l.ingredient_id));
  if (!ingrCheck.ok) {
    sendError(res, 400, "VALIDATION_ERROR", ingrCheck.message);
    return;
  }

  const tz = getOutletTimezone(branchId);
  const localDate = outletLocalDateString(tz);
  const yearMonth = `${localDate.slice(0, 4)}${localDate.slice(5, 7)}`;

  try {
    const created = db.transaction((tx) => {
      const poNumber = nextPoNumber(tx as unknown as ReturnType<typeof getDb>, branchId, yearMonth);
      const totalAmount = lines.reduce(
        (sum, l) => sum + Math.round(l.quantity_ordered * l.unit_cost_paise),
        0
      );
      const ins = tx
        .insert(purchaseOrders)
        .values({
          branchId,
          poNumber,
          supplierId,
          status: "DRAFT",
          expectedDelivery,
          notes,
          totalAmount,
          createdBy: userId,
        })
        .returning()
        .get();
      if (!ins) throw new Error("PO_INSERT_FAILED");

      for (const l of lines) {
        const lineTotal = Math.round(l.quantity_ordered * l.unit_cost_paise);
        tx.insert(purchaseOrderItems)
          .values({
            poId: ins.id,
            ingredientId: l.ingredient_id,
            quantityOrdered: l.quantity_ordered,
            quantityReceived: 0,
            unitCost: l.unit_cost_paise,
            lineTotal,
            notes: l.notes ?? null,
          })
          .run();
      }
      return ins;
    });

    insertAuditLog({
      userId,
      branchId,
      action: "PO_CREATED",
      entityType: "purchase_order",
      entityId: created.id,
      oldValue: null,
      newValue: {
        po_number: created.poNumber,
        supplier_id: supplierId,
        line_count: lines.length,
        total_amount: created.totalAmount,
      },
    });

    const detail = loadPoDetail(branchId, created.id);
    if (!detail) {
      sendError(res, 500, "SERVER_ERROR", "Could not load PO after create.");
      return;
    }
    sendSuccess(res, serializePoDetail(detail.po, detail.supplier, detail.lines, detail.createdByName));
  } catch (e) {
    console.error("[stock-purchase-orders/create]", e);
    sendError(res, 500, "SERVER_ERROR", "Could not create purchase order.");
  }
});

router.put("/:id", (req, res) => {
  if (!checkPermission(req, res, "CAN_ADD_STOCK")) return;
  const branchId = requireBranchId(req, res);
  if (!branchId) return;
  const userId = getUserId(req);
  if (userId === null) {
    sendError(res, 401, "AUTH_REQUIRED", "Invalid session.");
    return;
  }
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(id)) {
    sendError(res, 400, "INVALID_ID", "Invalid PO id.");
    return;
  }

  const db = getDb();
  const existing = db
    .select()
    .from(purchaseOrders)
    .where(and(eq(purchaseOrders.id, id), branchEqLex(purchaseOrders.branchId, branchId)))
    .get();
  if (!existing) {
    sendError(res, 404, "NOT_FOUND", "Purchase order not found.");
    return;
  }
  if (existing.status !== "DRAFT") {
    sendError(res, 400, "PO_LOCKED", "Only DRAFT purchase orders can be edited.");
    return;
  }

  const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
  const patch: Partial<typeof purchaseOrders.$inferInsert> = { updatedAt: new Date().toISOString() };
  let supplierId = existing.supplierId;

  if (body.supplier_id !== undefined) {
    const sid = Number(body.supplier_id);
    if (!Number.isInteger(sid) || sid <= 0) {
      sendError(res, 400, "VALIDATION_ERROR", "Invalid supplier.");
      return;
    }
    const sRow = db
      .select()
      .from(suppliers)
      .where(and(eq(suppliers.id, sid), branchEqLex(suppliers.branchId, branchId)))
      .get();
    if (!sRow) {
      sendError(res, 400, "VALIDATION_ERROR", "Supplier not found in this branch.");
      return;
    }
    patch.supplierId = sid;
    supplierId = sid;
  }
  if (body.expected_delivery !== undefined) {
    const v = body.expected_delivery;
    if (v === null || v === "") {
      patch.expectedDelivery = null;
    } else {
      const s = String(v).trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) {
        sendError(res, 400, "VALIDATION_ERROR", "Expected delivery must be YYYY-MM-DD.");
        return;
      }
      patch.expectedDelivery = s;
    }
  }
  if (body.notes !== undefined) {
    patch.notes = typeof body.notes === "string" ? body.notes.trim() || null : null;
  }

  let lines: PoLineInput[] | null = null;
  if (body.line_items !== undefined) {
    const r = parseLineItems(body.line_items);
    if (!r.ok) {
      sendError(res, 400, "VALIDATION_ERROR", r.message);
      return;
    }
    const ingrCheck = ensureIngredientsBelongToBranch(branchId, r.lines.map((l) => l.ingredient_id));
    if (!ingrCheck.ok) {
      sendError(res, 400, "VALIDATION_ERROR", ingrCheck.message);
      return;
    }
    lines = r.lines;
  }

  try {
    db.transaction((tx) => {
      tx.update(purchaseOrders).set(patch).where(eq(purchaseOrders.id, id)).run();
      if (lines) {
        tx.delete(purchaseOrderItems).where(eq(purchaseOrderItems.poId, id)).run();
        let total = 0;
        for (const l of lines) {
          const lineTotal = Math.round(l.quantity_ordered * l.unit_cost_paise);
          total += lineTotal;
          tx.insert(purchaseOrderItems)
            .values({
              poId: id,
              ingredientId: l.ingredient_id,
              quantityOrdered: l.quantity_ordered,
              quantityReceived: 0,
              unitCost: l.unit_cost_paise,
              lineTotal,
              notes: l.notes ?? null,
            })
            .run();
        }
        tx.update(purchaseOrders).set({ totalAmount: total }).where(eq(purchaseOrders.id, id)).run();
      }
    });

    insertAuditLog({
      userId,
      branchId,
      action: "PO_UPDATED",
      entityType: "purchase_order",
      entityId: id,
      oldValue: { supplier_id: existing.supplierId, total_amount: existing.totalAmount },
      newValue: { supplier_id: supplierId, lines_changed: Boolean(lines) },
    });

    const detail = loadPoDetail(branchId, id);
    if (!detail) {
      sendError(res, 500, "SERVER_ERROR", "Could not load PO after update.");
      return;
    }
    sendSuccess(res, serializePoDetail(detail.po, detail.supplier, detail.lines, detail.createdByName));
  } catch (e) {
    console.error("[stock-purchase-orders/update]", e);
    sendError(res, 500, "SERVER_ERROR", "Could not update purchase order.");
  }
});

const auditActionForTransition = (target: PoStatus): string => {
  switch (target) {
    case "SENT":
      return "PO_SENT";
    case "PARTIALLY_RECEIVED":
      return "PO_PARTIALLY_RECEIVED";
    case "RECEIVED":
      return "PO_RECEIVED";
    case "CLOSED_WITH_VARIANCE":
      return "PO_CLOSED_WITH_VARIANCE";
    case "CANCELLED":
      return "PO_CANCELLED";
    default:
      return "PO_UPDATED";
  }
};

router.put("/:id/status", (req, res) => {
  if (!checkPermission(req, res, "CAN_ADD_STOCK")) return;
  const branchId = requireBranchId(req, res);
  if (!branchId) return;
  const userId = getUserId(req);
  if (userId === null) {
    sendError(res, 401, "AUTH_REQUIRED", "Invalid session.");
    return;
  }
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(id)) {
    sendError(res, 400, "INVALID_ID", "Invalid PO id.");
    return;
  }
  const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
  const targetRaw = typeof body.status === "string" ? body.status.trim().toUpperCase() : "";
  if (!(VALID_STATUSES as readonly string[]).includes(targetRaw)) {
    sendError(res, 400, "VALIDATION_ERROR", "Invalid target status.");
    return;
  }
  const target = targetRaw as PoStatus;

  const db = getDb();
  const existing = db
    .select()
    .from(purchaseOrders)
    .where(and(eq(purchaseOrders.id, id), branchEqLex(purchaseOrders.branchId, branchId)))
    .get();
  if (!existing) {
    sendError(res, 404, "NOT_FOUND", "Purchase order not found.");
    return;
  }
  const currentStatus = existing.status as PoStatus;
  const allowed = ALLOWED_TRANSITIONS[currentStatus] ?? [];
  if (!allowed.includes(target)) {
    sendError(
      res,
      400,
      "INVALID_TRANSITION",
      `Cannot transition from ${currentStatus} to ${target}.`
    );
    return;
  }

  // For RECEIVED / PARTIALLY_RECEIVED / CLOSED_WITH_VARIANCE we expect received_items.
  const requiresReceipts = target === "RECEIVED" || target === "PARTIALLY_RECEIVED" || target === "CLOSED_WITH_VARIANCE";
  let receivedItemsRaw: { ingredient_id: number; quantity_received: number }[] = [];
  if (requiresReceipts) {
    const arr = body.received_items;
    if (!Array.isArray(arr) || arr.length === 0) {
      sendError(res, 400, "VALIDATION_ERROR", "received_items is required for this status.");
      return;
    }
    for (let i = 0; i < arr.length; i++) {
      const r = arr[i];
      if (!r || typeof r !== "object") {
        sendError(res, 400, "VALIDATION_ERROR", `Received line ${i + 1} is invalid.`);
        return;
      }
      const ingId = Number((r as Record<string, unknown>).ingredient_id);
      const qty = Number((r as Record<string, unknown>).quantity_received);
      if (!Number.isInteger(ingId) || ingId <= 0) {
        sendError(res, 400, "VALIDATION_ERROR", `Received line ${i + 1}: invalid ingredient.`);
        return;
      }
      if (!Number.isFinite(qty) || qty < 0) {
        sendError(res, 400, "VALIDATION_ERROR", `Received line ${i + 1}: quantity_received must be >= 0.`);
        return;
      }
      receivedItemsRaw.push({ ingredient_id: ingId, quantity_received: qty });
    }
  }

  try {
    const finalStatus: PoStatus = db.transaction((tx) => {
      let resolvedTarget: PoStatus = target;

      if (requiresReceipts) {
        const lines = tx
          .select()
          .from(purchaseOrderItems)
          .where(eq(purchaseOrderItems.poId, id))
          .all();
        const lineByIng = new Map(lines.map((l) => [l.ingredientId, l]));

        // Detect variance — any received != ordered (including zero)
        let anyVariance = false;
        let anyReceived = false;

        for (const r of receivedItemsRaw) {
          const line = lineByIng.get(r.ingredient_id);
          if (!line) {
            throw new Error("PO_LINE_MISSING");
          }
          if (r.quantity_received !== line.quantityOrdered) {
            anyVariance = true;
          }
          if (r.quantity_received > 0) {
            anyReceived = true;
          }
        }

        // Resolve target if user said RECEIVED but values vary, auto-bump to CLOSED_WITH_VARIANCE.
        if (target === "RECEIVED" && anyVariance) {
          resolvedTarget = "CLOSED_WITH_VARIANCE";
        }

        // Update each line's quantity_received and perform stock inward where qty > 0.
        for (const r of receivedItemsRaw) {
          const line = lineByIng.get(r.ingredient_id);
          if (!line) continue;
          tx.update(purchaseOrderItems)
            .set({ quantityReceived: r.quantity_received })
            .where(eq(purchaseOrderItems.id, line.id))
            .run();
          if (r.quantity_received <= 0) continue;
          const ingRow = tx
            .select()
            .from(ingredients)
            .where(eq(ingredients.id, r.ingredient_id))
            .get();
          if (!ingRow) continue;
          const before = ingRow.currentStock;
          const after = before + r.quantity_received;
          tx.update(ingredients)
            .set({ currentStock: after, updatedAt: new Date().toISOString() })
            .where(eq(ingredients.id, ingRow.id))
            .run();
          tx.insert(stockLedger)
            .values({
              branchId,
              ingredientId: ingRow.id,
              ...ingredientSnapshots(ingRow),
              entryType: "INWARD",
              quantityChange: r.quantity_received,
              stockBefore: before,
              stockAfter: after,
              referenceType: "PURCHASE_ORDER",
              referenceId: id,
              performedBy: userId,
              notes: `PO ${existing.poNumber}`,
            })
            .run();
        }

        if (target === "PARTIALLY_RECEIVED" && !anyReceived) {
          throw new Error("PO_NO_RECEIPTS");
        }
      }

      tx.update(purchaseOrders)
        .set({ status: resolvedTarget, updatedAt: new Date().toISOString() })
        .where(eq(purchaseOrders.id, id))
        .run();

      return resolvedTarget;
    });

    insertAuditLog({
      userId,
      branchId,
      action: auditActionForTransition(finalStatus),
      entityType: "purchase_order",
      entityId: id,
      oldValue: { status: currentStatus },
      newValue: { status: finalStatus, received_items: receivedItemsRaw.length },
    });

    const detail = loadPoDetail(branchId, id);
    if (!detail) {
      sendError(res, 500, "SERVER_ERROR", "Could not load PO after status update.");
      return;
    }
    sendSuccess(res, serializePoDetail(detail.po, detail.supplier, detail.lines, detail.createdByName));
  } catch (e) {
    const msg = e instanceof Error ? e.message : "";
    if (msg === "PO_LINE_MISSING") {
      sendError(res, 400, "VALIDATION_ERROR", "Received item references a line that is not in this PO.");
      return;
    }
    if (msg === "PO_NO_RECEIPTS") {
      sendError(
        res,
        400,
        "VALIDATION_ERROR",
        "PARTIALLY_RECEIVED requires at least one line with quantity_received > 0."
      );
      return;
    }
    console.error("[stock-purchase-orders/status]", e);
    sendError(res, 500, "SERVER_ERROR", "Could not update purchase order status.");
  }
});

export const stockPurchaseOrdersRouter = router;
