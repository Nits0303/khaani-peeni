import { Router } from "express";
import type { Request } from "express";
import { and, asc, eq, like, notInArray, or, sql } from "drizzle-orm";
import { getDb } from "../db";
import { purchaseOrders, suppliers } from "../db/schema";
import { sendError, sendSuccess } from "../lib/api-response";
import { insertAuditLog } from "../lib/audit-log";
import { checkPermission } from "../lib/permissions";
import { branchEqLex } from "../lib/promo-evaluator";

/**
 * Sprint 25 — Suppliers CRUD.
 * All endpoints branch-scoped via `req.branch?.id` and gated by CAN_ADD_STOCK.
 */

const router = Router();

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

/** GSTIN — 15-character pattern: 2 digits state, 5 letters PAN, 4 digits PAN, 1 letter PAN, 1 entity, "Z" check, 1 alphanumeric. */
const GSTIN_REGEX = /^\d{2}[A-Z]{5}\d{4}[A-Z]\dZ[A-Z0-9]$/;

const PAYMENT_TERMS_VALID = ["Advance", "Net 7", "Net 15", "Net 30", "Net 60", "COD"] as const;

/** Statuses considered "active" for the purposes of blocking supplier deactivation. */
const ACTIVE_PO_STATUSES = ["DRAFT", "SENT", "PARTIALLY_RECEIVED"] as const;

const trimOrNull = (v: unknown): string | null => {
  if (typeof v !== "string") return null;
  const s = v.trim();
  return s ? s : null;
};

const validatePaymentTerms = (raw: unknown): { ok: true; value: string | null } | { ok: false; message: string } => {
  if (raw === null || raw === undefined || raw === "") {
    return { ok: true, value: null };
  }
  const v = String(raw).trim();
  if (!PAYMENT_TERMS_VALID.includes(v as (typeof PAYMENT_TERMS_VALID)[number])) {
    return {
      ok: false,
      message: `Invalid payment terms. Allowed: ${PAYMENT_TERMS_VALID.join(", ")}.`,
    };
  }
  return { ok: true, value: v };
};

const validateGstin = (raw: unknown): { ok: true; value: string | null } | { ok: false; message: string } => {
  if (raw === null || raw === undefined || raw === "") {
    return { ok: true, value: null };
  }
  const v = String(raw).trim().toUpperCase();
  if (!GSTIN_REGEX.test(v)) {
    return { ok: false, message: "Invalid GSTIN format." };
  }
  return { ok: true, value: v };
};

const serializeSupplier = (
  s: typeof suppliers.$inferSelect,
  activeOrdersCount: number
): Record<string, unknown> => ({
  id: s.id,
  branch_id: s.branchId,
  name: s.name,
  contact_name: s.contactName,
  phone: s.phone,
  email: s.email,
  address: s.address,
  gst_number: s.gstNumber,
  payment_terms: s.paymentTerms,
  is_active: s.isActive === 1,
  active_orders_count: activeOrdersCount,
  created_at: s.createdAt,
  updated_at: s.updatedAt,
});

/** Returns a Map of supplierId -> count of POs whose status is one of the "active" statuses. */
const computeActiveOrdersCounts = (branchId: string, supplierIds: number[]): Map<number, number> => {
  const map = new Map<number, number>();
  if (supplierIds.length === 0) return map;
  const db = getDb();
  const rows = db
    .select({ supplierId: purchaseOrders.supplierId, n: sql<number>`count(*)` })
    .from(purchaseOrders)
    .where(
      and(
        branchEqLex(purchaseOrders.branchId, branchId),
        sql`${purchaseOrders.status} IN ('DRAFT','SENT','PARTIALLY_RECEIVED')`
      )
    )
    .groupBy(purchaseOrders.supplierId)
    .all();
  for (const r of rows) {
    if (r.supplierId !== null) {
      map.set(r.supplierId, Number(r.n ?? 0));
    }
  }
  return map;
};

router.get("/", (req, res) => {
  if (!checkPermission(req, res, "CAN_ADD_STOCK")) return;
  const branchId = requireBranchId(req, res);
  if (!branchId) return;

  const activeOnlyRaw = String(req.query.active_only ?? "true").toLowerCase();
  const activeOnly = activeOnlyRaw !== "false" && activeOnlyRaw !== "0";
  const search = typeof req.query.search === "string" ? req.query.search.trim() : "";

  const db = getDb();
  const conditions = [branchEqLex(suppliers.branchId, branchId)];
  if (activeOnly) {
    conditions.push(eq(suppliers.isActive, 1));
  }
  if (search) {
    const safe = search.replace(/[%_]/g, "");
    const term = `%${safe}%`;
    conditions.push(
      or(
        like(suppliers.name, term),
        like(suppliers.contactName, term),
        like(suppliers.phone, term),
        like(suppliers.email, term),
        like(suppliers.gstNumber, term)
      )!
    );
  }
  const rows = db
    .select()
    .from(suppliers)
    .where(and(...conditions))
    .orderBy(asc(suppliers.name))
    .all();

  const counts = computeActiveOrdersCounts(branchId, rows.map((r) => r.id));
  sendSuccess(res, {
    suppliers: rows.map((r) => serializeSupplier(r, counts.get(r.id) ?? 0)),
  });
});

router.get("/:id", (req, res) => {
  if (!checkPermission(req, res, "CAN_ADD_STOCK")) return;
  const branchId = requireBranchId(req, res);
  if (!branchId) return;
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(id)) {
    sendError(res, 400, "INVALID_ID", "Invalid supplier id.");
    return;
  }
  const db = getDb();
  const row = db
    .select()
    .from(suppliers)
    .where(and(eq(suppliers.id, id), branchEqLex(suppliers.branchId, branchId)))
    .get();
  if (!row) {
    sendError(res, 404, "NOT_FOUND", "Supplier not found.");
    return;
  }
  const counts = computeActiveOrdersCounts(branchId, [id]);
  sendSuccess(res, serializeSupplier(row, counts.get(id) ?? 0));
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
  const name = trimOrNull(body.name);
  if (!name) {
    sendError(res, 400, "VALIDATION_ERROR", "Name is required.");
    return;
  }
  const gst = validateGstin(body.gst_number);
  if (!gst.ok) {
    sendError(res, 400, "VALIDATION_ERROR", gst.message);
    return;
  }
  const pt = validatePaymentTerms(body.payment_terms);
  if (!pt.ok) {
    sendError(res, 400, "VALIDATION_ERROR", pt.message);
    return;
  }

  const db = getDb();
  const ins = db
    .insert(suppliers)
    .values({
      branchId,
      name,
      contactName: trimOrNull(body.contact_name),
      phone: trimOrNull(body.phone),
      email: trimOrNull(body.email),
      address: trimOrNull(body.address),
      gstNumber: gst.value,
      paymentTerms: pt.value,
      isActive: 1,
    })
    .returning()
    .get();
  if (!ins) {
    sendError(res, 500, "SERVER_ERROR", "Could not create supplier.");
    return;
  }

  insertAuditLog({
    userId,
    branchId,
    action: "SUPPLIER_CREATED",
    entityType: "supplier",
    entityId: ins.id,
    oldValue: null,
    newValue: { name: ins.name, contact_name: ins.contactName, phone: ins.phone, gst_number: ins.gstNumber },
  });

  sendSuccess(res, serializeSupplier(ins, 0));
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
    sendError(res, 400, "INVALID_ID", "Invalid supplier id.");
    return;
  }
  const db = getDb();
  const existing = db
    .select()
    .from(suppliers)
    .where(and(eq(suppliers.id, id), branchEqLex(suppliers.branchId, branchId)))
    .get();
  if (!existing) {
    sendError(res, 404, "NOT_FOUND", "Supplier not found.");
    return;
  }
  const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
  const patch: Partial<typeof suppliers.$inferInsert> = { updatedAt: new Date().toISOString() };

  if (body.name !== undefined) {
    const v = trimOrNull(body.name);
    if (!v) {
      sendError(res, 400, "VALIDATION_ERROR", "Name cannot be empty.");
      return;
    }
    patch.name = v;
  }
  if (body.contact_name !== undefined) patch.contactName = trimOrNull(body.contact_name);
  if (body.phone !== undefined) patch.phone = trimOrNull(body.phone);
  if (body.email !== undefined) patch.email = trimOrNull(body.email);
  if (body.address !== undefined) patch.address = trimOrNull(body.address);
  if (body.gst_number !== undefined) {
    const r = validateGstin(body.gst_number);
    if (!r.ok) {
      sendError(res, 400, "VALIDATION_ERROR", r.message);
      return;
    }
    patch.gstNumber = r.value;
  }
  if (body.payment_terms !== undefined) {
    const r = validatePaymentTerms(body.payment_terms);
    if (!r.ok) {
      sendError(res, 400, "VALIDATION_ERROR", r.message);
      return;
    }
    patch.paymentTerms = r.value;
  }

  db.update(suppliers).set(patch).where(eq(suppliers.id, id)).run();
  const updated = db.select().from(suppliers).where(eq(suppliers.id, id)).get();
  if (!updated) {
    sendError(res, 500, "SERVER_ERROR", "Could not load supplier after update.");
    return;
  }

  insertAuditLog({
    userId,
    branchId,
    action: "SUPPLIER_UPDATED",
    entityType: "supplier",
    entityId: id,
    oldValue: { name: existing.name, gst_number: existing.gstNumber, payment_terms: existing.paymentTerms },
    newValue: { name: updated.name, gst_number: updated.gstNumber, payment_terms: updated.paymentTerms },
  });

  const counts = computeActiveOrdersCounts(branchId, [id]);
  sendSuccess(res, serializeSupplier(updated, counts.get(id) ?? 0));
});

router.put("/:id/deactivate", (req, res) => {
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
    sendError(res, 400, "INVALID_ID", "Invalid supplier id.");
    return;
  }
  const db = getDb();
  const existing = db
    .select()
    .from(suppliers)
    .where(and(eq(suppliers.id, id), branchEqLex(suppliers.branchId, branchId)))
    .get();
  if (!existing) {
    sendError(res, 404, "NOT_FOUND", "Supplier not found.");
    return;
  }
  if (existing.isActive === 0) {
    sendSuccess(res, serializeSupplier(existing, 0));
    return;
  }
  const activePos = db
    .select({ n: sql<number>`count(*)` })
    .from(purchaseOrders)
    .where(
      and(
        eq(purchaseOrders.supplierId, id),
        branchEqLex(purchaseOrders.branchId, branchId),
        sql`${purchaseOrders.status} IN ('DRAFT','SENT','PARTIALLY_RECEIVED')`
      )
    )
    .get();
  const activeCount = Number(activePos?.n ?? 0);
  if (activeCount > 0) {
    sendError(
      res,
      400,
      "SUPPLIER_HAS_ACTIVE_POS",
      "This supplier has active purchase orders. Please resolve them before deactivating."
    );
    return;
  }
  db.update(suppliers)
    .set({ isActive: 0, updatedAt: new Date().toISOString() })
    .where(eq(suppliers.id, id))
    .run();
  const updated = db.select().from(suppliers).where(eq(suppliers.id, id)).get();
  if (!updated) {
    sendError(res, 500, "SERVER_ERROR", "Could not load supplier after deactivation.");
    return;
  }

  insertAuditLog({
    userId,
    branchId,
    action: "SUPPLIER_DEACTIVATED",
    entityType: "supplier",
    entityId: id,
    oldValue: { is_active: 1 },
    newValue: { is_active: 0 },
  });

  sendSuccess(res, serializeSupplier(updated, 0));
});

router.put("/:id/reactivate", (req, res) => {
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
    sendError(res, 400, "INVALID_ID", "Invalid supplier id.");
    return;
  }
  const db = getDb();
  const existing = db
    .select()
    .from(suppliers)
    .where(and(eq(suppliers.id, id), branchEqLex(suppliers.branchId, branchId)))
    .get();
  if (!existing) {
    sendError(res, 404, "NOT_FOUND", "Supplier not found.");
    return;
  }
  if (existing.isActive === 1) {
    const counts = computeActiveOrdersCounts(branchId, [id]);
    sendSuccess(res, serializeSupplier(existing, counts.get(id) ?? 0));
    return;
  }
  db.update(suppliers)
    .set({ isActive: 1, updatedAt: new Date().toISOString() })
    .where(eq(suppliers.id, id))
    .run();
  const updated = db.select().from(suppliers).where(eq(suppliers.id, id)).get();
  if (!updated) {
    sendError(res, 500, "SERVER_ERROR", "Could not load supplier after reactivation.");
    return;
  }

  insertAuditLog({
    userId,
    branchId,
    action: "SUPPLIER_REACTIVATED",
    entityType: "supplier",
    entityId: id,
    oldValue: { is_active: 0 },
    newValue: { is_active: 1 },
  });

  const counts = computeActiveOrdersCounts(branchId, [id]);
  sendSuccess(res, serializeSupplier(updated, counts.get(id) ?? 0));
});

// Reference the constant so unused-import linting doesn't trip.
void ACTIVE_PO_STATUSES;
void notInArray;

export const stockSuppliersRouter = router;
