import { Router } from "express";
import { and, desc, eq, like, ne, or, sql } from "drizzle-orm";
import { getDb } from "../db";
import { customFields, customers, loyaltyConfig, orders, paymentModes, receipts } from "../db/schema";
import { insertAuditLog } from "../lib/audit-log";
import { sendError, sendSuccess } from "../lib/api-response";
import { toDisplayName } from "../lib/display-name";
import { checkPermission } from "../lib/permissions";
import { parseKnownNamesJson } from "../lib/customer-order-link";
import {
  PHONE_VALIDATION_MESSAGE,
  isValidPhone,
  normalizePhoneDigits,
} from "../lib/phone-validation";

/**
 * Sprint 24 (revision) — branch-scoped loyalty enabled flag for the customers list/detail
 * responses. We don't read the rate fields here; the renderer just needs to know whether
 * to render the loyalty section at all.
 */
const resolveLoyaltyEnabled = (db: ReturnType<typeof getDb>, branchId: string | null): boolean => {
  if (!branchId) return false;
  const cfg = db.select().from(loyaltyConfig).where(eq(loyaltyConfig.branchId, branchId)).get();
  return cfg?.isEnabled === 1;
};

const router = Router();

const getUserId = (req: { auth?: { sub?: string } }): number | null => {
  const raw = req.auth?.sub ? Number.parseInt(req.auth.sub, 10) : NaN;
  return Number.isFinite(raw) ? raw : null;
};

/**
 * Strip non-digits and require an exact 10-digit phone (see
 * `lib/phone-validation`). Exported for use by other routes that lookup
 * customers by phone.
 */
export const normalizePhone = (raw: string): string => normalizePhoneDigits(raw);

const isValidPhoneFormat = (normalized: string): boolean => isValidPhone(normalized);

const isValidEmailFormat = (e: string): boolean => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e.trim());

const normalizeCustomerCustomFields = (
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

const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;

const mapCustomerApi = (c: typeof customers.$inferSelect) => {
  let knownNames = parseKnownNamesJson(c.knownNames);
  if (knownNames.length === 0 && c.name?.trim()) {
    knownNames = [c.name.trim()];
  }
  return {
    id: c.id,
    name: c.name,
    phone: c.phone,
    email: c.email,
    address: c.address,
    custom_fields: (() => {
      try {
        return c.customFieldValues ? (JSON.parse(c.customFieldValues) as Record<string, unknown>) : {};
      } catch {
        return {};
      }
    })(),
    known_names: knownNames,
    loyalty_points: c.loyaltyPoints,
    total_spend: c.totalSpend,
    visit_count: c.visitCount,
    last_visit: c.lastVisit,
    birthday: c.birthday,
    anniversary: c.anniversary,
    is_active: c.isActive === 1,
    created_at: c.createdAt,
    updated_at: c.updatedAt,
  };
};

router.get("/check-phone", (req, res) => {
  if (!req.auth?.sub) {
    sendError(res, 401, "AUTH_REQUIRED", "Authentication required.");
    return;
  }
  const raw = typeof req.query.phone === "string" ? req.query.phone : "";
  const normalized = normalizePhone(raw);
  if (!normalized) {
    sendSuccess(res, { in_use: false });
    return;
  }
  const db = getDb();
  const row = db.select().from(customers).where(eq(customers.phone, normalized)).get();
  sendSuccess(res, {
    in_use: Boolean(row),
    existing_customer_name: row?.name ?? undefined,
    existing_customer_id: row?.id,
  });
});

router.get("/check-email", (req, res) => {
  if (!req.auth?.sub) {
    sendError(res, 401, "AUTH_REQUIRED", "Authentication required.");
    return;
  }
  const raw = typeof req.query.email === "string" ? req.query.email.trim().toLowerCase() : "";
  if (!raw) {
    sendSuccess(res, { in_use: false });
    return;
  }
  const db = getDb();
  const row = db.select().from(customers).where(eq(customers.email, raw)).get();
  sendSuccess(res, {
    in_use: Boolean(row),
    existing_customer_name: row?.name ?? undefined,
    existing_customer_id: row?.id,
  });
});

router.get("/", (req, res) => {
  if (!checkPermission(req, res, "ACCESS_ORDERS")) {
    return;
  }
  const searchRaw = typeof req.query.search === "string" ? req.query.search.trim() : "";
  const statusRaw = typeof req.query.status === "string" ? req.query.status.trim().toLowerCase() : "all";
  const page = Math.max(1, Number.parseInt(String(req.query.page ?? "1"), 10) || 1);
  const limit = Math.min(100, Math.max(1, Number.parseInt(String(req.query.limit ?? "25"), 10) || 25));
  const offset = (page - 1) * limit;

  const db = getDb();
  const conditions = [];

  if (statusRaw === "active") {
    conditions.push(eq(customers.isActive, 1));
  } else if (statusRaw === "inactive") {
    conditions.push(eq(customers.isActive, 0));
  }

  if (searchRaw) {
    const safe = searchRaw.replace(/[%_]/g, "");
    const term = `%${safe}%`;
    conditions.push(
      or(like(customers.name, term), like(customers.phone, term), like(customers.email, term))
    );
  }

  const whereExpr = conditions.length > 0 ? and(...conditions) : undefined;

  const countQ = db.select({ n: sql<number>`count(*)` }).from(customers);
  const countRow = (whereExpr ? countQ.where(whereExpr) : countQ).get();
  const totalCount = Number(countRow?.n ?? 0);
  const totalPages = Math.max(1, Math.ceil(totalCount / limit));

  const listQ = db.select().from(customers);
  const rows = (whereExpr ? listQ.where(whereExpr) : listQ)
    .orderBy(desc(customers.updatedAt), desc(customers.id))
    .limit(limit)
    .offset(offset)
    .all();

  // Sprint 24 (revision) — surface the loyalty enabled flag so the renderer can render
  // the loyalty section in disabled state without a second round-trip.
  const branchId = req.branch?.id ?? null;
  const loyaltyEnabled = resolveLoyaltyEnabled(db, branchId);

  sendSuccess(res, {
    customers: rows.map((r) => mapCustomerApi(r)),
    loyalty: { enabled: loyaltyEnabled },
    total_count: totalCount,
    total_pages: totalPages,
    page,
    limit,
  });
});

router.post("/", (req, res) => {
  if (!checkPermission(req, res, "CAN_CREATE_ORDER")) {
    return;
  }
  const userId = getUserId(req);
  if (userId === null) {
    sendError(res, 401, "AUTH_REQUIRED", "Invalid session.");
    return;
  }

  const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
  const nameRaw = typeof body.name === "string" ? body.name : "";
  const name = toDisplayName(nameRaw);
  if (!name) {
    sendError(res, 400, "VALIDATION_ERROR", "Name is required.");
    return;
  }

  let phone: string | null = null;
  if (body.phone != null && String(body.phone).trim() !== "") {
    const n = normalizePhone(String(body.phone));
    if (!isValidPhoneFormat(n)) {
      sendError(res, 400, "VALIDATION_ERROR", PHONE_VALIDATION_MESSAGE);
      return;
    }
    phone = n;
  }

  let email: string | null = null;
  if (body.email != null && String(body.email).trim() !== "") {
    const e = String(body.email).trim().toLowerCase();
    if (!isValidEmailFormat(e)) {
      sendError(res, 400, "VALIDATION_ERROR", "Invalid email format.");
      return;
    }
    email = e;
  }

  const address =
    body.address != null && String(body.address).trim() !== "" ? String(body.address).trim() : null;

  let birthday: string | null = null;
  if (body.birthday != null && String(body.birthday).trim() !== "") {
    const v = String(body.birthday).trim();
    if (!YMD_RE.test(v)) {
      sendError(res, 400, "VALIDATION_ERROR", "Birthday must be YYYY-MM-DD.");
      return;
    }
    if (v > new Date().toISOString().slice(0, 10)) {
      sendError(res, 400, "VALIDATION_ERROR", "Birthday cannot be in the future.");
      return;
    }
    birthday = v;
  }

  let anniversary: string | null = null;
  if (body.anniversary != null && String(body.anniversary).trim() !== "") {
    const v = String(body.anniversary).trim();
    if (!YMD_RE.test(v)) {
      sendError(res, 400, "VALIDATION_ERROR", "Anniversary must be YYYY-MM-DD.");
      return;
    }
    anniversary = v;
  }

  const db = getDb();
  const fieldDefs = db
    .select()
    .from(customFields)
    .where(and(eq(customFields.appliesTo, "CUSTOMER"), eq(customFields.isActive, 1)))
    .all();
  const customFieldsIn = normalizeCustomerCustomFields(body.custom_fields, fieldDefs);
  if (!customFieldsIn.ok) {
    sendError(res, 400, "VALIDATION_ERROR", customFieldsIn.message);
    return;
  }
  if (phone) {
    const taken = db.select().from(customers).where(eq(customers.phone, phone)).get();
    if (taken) {
      sendError(
        res,
        409,
        "DUPLICATE_PHONE",
        `A customer with this phone already exists: ${taken.name}.`
      );
      return;
    }
  }
  if (email) {
    const taken = db.select().from(customers).where(eq(customers.email, email)).get();
    if (taken) {
      sendError(
        res,
        409,
        "DUPLICATE_EMAIL",
        `A customer with this email already exists: ${taken.name}.`
      );
      return;
    }
  }

  const ins = db
    .insert(customers)
    .values({
      name,
      phone,
      email,
      address,
      birthday,
      anniversary,
      customFieldValues: JSON.stringify(customFieldsIn.data),
      loyaltyPoints: 0,
      totalSpend: 0,
      visitCount: 0,
      lastVisit: null,
      isActive: 1,
    })
    .returning()
    .get();

  if (!ins) {
    sendError(res, 500, "SERVER_ERROR", "Could not create customer.");
    return;
  }

  insertAuditLog({
    userId,
    action: "CUSTOMER_CREATED",
    entityType: "customer",
    entityId: ins.id,
    oldValue: null,
    newValue: { name: ins.name, phone: ins.phone, email: ins.email },
  });
  if (birthday) {
    insertAuditLog({
      userId,
      action: "CUSTOMER_BIRTHDAY_ADDED",
      entityType: "customer",
      entityId: ins.id,
      oldValue: null,
      newValue: { birthday },
    });
  }
  if (anniversary) {
    insertAuditLog({
      userId,
      action: "CUSTOMER_ANNIVERSARY_ADDED",
      entityType: "customer",
      entityId: ins.id,
      oldValue: null,
      newValue: { anniversary },
    });
  }

  sendSuccess(res, mapCustomerApi(ins));
});

router.get("/:id/orders", (req, res) => {
  if (!checkPermission(req, res, "ACCESS_ORDERS")) {
    return;
  }
  const customerId = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(customerId)) {
    sendError(res, 400, "INVALID_ID", "Invalid customer id.");
    return;
  }

  const db = getDb();
  const cust = db.select().from(customers).where(eq(customers.id, customerId)).get();
  if (!cust) {
    sendError(res, 404, "NOT_FOUND", "Customer not found.");
    return;
  }

  const includeVoided =
    req.query.include_voided === "true" || req.query.include_voided === "1";
  const page = Math.max(1, Number.parseInt(String(req.query.page ?? "1"), 10) || 1);
  const limit = Math.min(50, Math.max(1, Number.parseInt(String(req.query.limit ?? "10"), 10) || 10));
  const offset = (page - 1) * limit;

  const baseWhere = includeVoided
    ? eq(receipts.customerId, customerId)
    : and(eq(receipts.customerId, customerId), ne(receipts.status, "VOID"));

  const countQ = db.select({ n: sql<number>`count(*)` }).from(receipts).where(baseWhere);
  const countRow = countQ.get();
  const totalCount = Number(countRow?.n ?? 0);
  const totalPages = Math.max(1, Math.ceil(totalCount / limit));

  const rows = db
    .select({
      id: receipts.id,
      receiptNumber: receipts.receiptNumber,
      billedAt: receipts.billedAt,
      orderType: orders.orderType,
      paymentStatus: receipts.paymentStatus,
      paymentModeName: paymentModes.name,
      totalAmount: receipts.totalAmount,
      status: receipts.status,
    })
    .from(receipts)
    .innerJoin(orders, eq(receipts.orderId, orders.id))
    .leftJoin(paymentModes, eq(receipts.paymentModeId, paymentModes.id))
    .where(baseWhere)
    .orderBy(desc(receipts.billedAt), desc(receipts.id))
    .limit(limit)
    .offset(offset)
    .all();

  sendSuccess(res, {
    receipts: rows.map((r) => ({
      id: r.id,
      receipt_number: r.receiptNumber,
      billed_at: r.billedAt,
      order_type: r.orderType,
      payment_status: r.paymentStatus,
      payment_mode_name: r.paymentModeName,
      total_amount: r.totalAmount,
      status: r.status,
    })),
    total_count: totalCount,
    total_pages: totalPages,
    page,
    limit,
  });
});

router.get("/:id", (req, res) => {
  if (!checkPermission(req, res, "ACCESS_ORDERS")) {
    return;
  }
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(id)) {
    sendError(res, 400, "INVALID_ID", "Invalid customer id.");
    return;
  }
  const db = getDb();
  const row = db.select().from(customers).where(eq(customers.id, id)).get();
  if (!row) {
    sendError(res, 404, "NOT_FOUND", "Customer not found.");
    return;
  }
  const branchId = req.branch?.id ?? null;
  const loyaltyEnabled = resolveLoyaltyEnabled(db, branchId);
  const payload = mapCustomerApi(row);
  sendSuccess(res, {
    ...payload,
    loyalty: { enabled: loyaltyEnabled },
  });
});

router.put("/:id", (req, res) => {
  const userId = getUserId(req);
  if (userId === null) {
    sendError(res, 401, "AUTH_REQUIRED", "Invalid session.");
    return;
  }

  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(id)) {
    sendError(res, 400, "INVALID_ID", "Invalid customer id.");
    return;
  }

  const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
  const updatesProfile =
    body.name !== undefined ||
    body.phone !== undefined ||
    body.email !== undefined ||
    body.address !== undefined ||
    body.birthday !== undefined ||
    body.anniversary !== undefined ||
    body.custom_fields !== undefined;
  const updatesActive = body.is_active !== undefined;

  if (!updatesProfile && !updatesActive) {
    sendError(res, 400, "VALIDATION_ERROR", "No fields to update.");
    return;
  }

  if (updatesProfile && !checkPermission(req, res, "CAN_CREATE_ORDER")) {
    return;
  }
  if (updatesActive && !checkPermission(req, res, "CAN_MANAGE_STAFF")) {
    return;
  }

  const db = getDb();
  const existing = db.select().from(customers).where(eq(customers.id, id)).get();
  if (!existing) {
    sendError(res, 404, "NOT_FOUND", "Customer not found.");
    return;
  }

  const nowIso = new Date().toISOString();
  const patch: Partial<typeof customers.$inferInsert> = {
    updatedAt: nowIso,
  };

  if (body.custom_fields !== undefined) {
    const fieldDefs = db
      .select()
      .from(customFields)
      .where(and(eq(customFields.appliesTo, "CUSTOMER"), eq(customFields.isActive, 1)))
      .all();
    const cf = normalizeCustomerCustomFields(body.custom_fields, fieldDefs);
    if (!cf.ok) {
      sendError(res, 400, "VALIDATION_ERROR", cf.message);
      return;
    }
    patch.customFieldValues = JSON.stringify(cf.data);
  }

  if (body.name !== undefined) {
    const name = toDisplayName(String(body.name));
    if (!name) {
      sendError(res, 400, "VALIDATION_ERROR", "Name cannot be empty.");
      return;
    }
    patch.name = name;
  }

  if (body.phone !== undefined) {
    if (body.phone === null || String(body.phone).trim() === "") {
      patch.phone = null;
    } else {
      const n = normalizePhone(String(body.phone));
      if (!isValidPhoneFormat(n)) {
        sendError(res, 400, "VALIDATION_ERROR", PHONE_VALIDATION_MESSAGE);
        return;
      }
      const taken = db
        .select()
        .from(customers)
        .where(and(eq(customers.phone, n), ne(customers.id, id)))
        .get();
      if (taken) {
        sendError(
          res,
          409,
          "DUPLICATE_PHONE",
          `A customer with this phone already exists: ${taken.name}.`
        );
        return;
      }
      patch.phone = n;
    }
  }

  if (body.email !== undefined) {
    if (body.email === null || String(body.email).trim() === "") {
      patch.email = null;
    } else {
      const e = String(body.email).trim().toLowerCase();
      if (!isValidEmailFormat(e)) {
        sendError(res, 400, "VALIDATION_ERROR", "Invalid email format.");
        return;
      }
      const taken = db
        .select()
        .from(customers)
        .where(and(eq(customers.email, e), ne(customers.id, id)))
        .get();
      if (taken) {
        sendError(
          res,
          409,
          "DUPLICATE_EMAIL",
          `A customer with this email already exists: ${taken.name}.`
        );
        return;
      }
      patch.email = e;
    }
  }

  if (body.address !== undefined) {
    patch.address =
      body.address === null || String(body.address).trim() === "" ? null : String(body.address).trim();
  }

  if (body.birthday !== undefined) {
    if (body.birthday === null || String(body.birthday).trim() === "") {
      patch.birthday = null;
    } else {
      const v = String(body.birthday).trim();
      if (!YMD_RE.test(v)) {
        sendError(res, 400, "VALIDATION_ERROR", "Birthday must be YYYY-MM-DD.");
        return;
      }
      if (v > new Date().toISOString().slice(0, 10)) {
        sendError(res, 400, "VALIDATION_ERROR", "Birthday cannot be in the future.");
        return;
      }
      patch.birthday = v;
    }
  }

  if (body.anniversary !== undefined) {
    if (body.anniversary === null || String(body.anniversary).trim() === "") {
      patch.anniversary = null;
    } else {
      const v = String(body.anniversary).trim();
      if (!YMD_RE.test(v)) {
        sendError(res, 400, "VALIDATION_ERROR", "Anniversary must be YYYY-MM-DD.");
        return;
      }
      patch.anniversary = v;
    }
  }

  if (body.is_active !== undefined) {
    const on = body.is_active === true || body.is_active === 1 || body.is_active === "1";
    patch.isActive = on ? 1 : 0;
  }

  db.update(customers).set(patch).where(eq(customers.id, id)).run();
  const updated = db.select().from(customers).where(eq(customers.id, id)).get();
  if (!updated) {
    sendError(res, 500, "SERVER_ERROR", "Could not load customer after update.");
    return;
  }

  insertAuditLog({
    userId,
    action: "CUSTOMER_UPDATED",
    entityType: "customer",
    entityId: id,
    oldValue: { name: existing.name, phone: existing.phone, is_active: existing.isActive },
    newValue: { name: updated.name, phone: updated.phone, is_active: updated.isActive },
  });
  if (
    body.birthday !== undefined &&
    existing.birthday !== updated.birthday &&
    updated.birthday
  ) {
    insertAuditLog({
      userId,
      action: "CUSTOMER_BIRTHDAY_ADDED",
      entityType: "customer",
      entityId: id,
      oldValue: { birthday: existing.birthday },
      newValue: { birthday: updated.birthday },
    });
  }
  if (
    body.anniversary !== undefined &&
    existing.anniversary !== updated.anniversary &&
    updated.anniversary
  ) {
    insertAuditLog({
      userId,
      action: "CUSTOMER_ANNIVERSARY_ADDED",
      entityType: "customer",
      entityId: id,
      oldValue: { anniversary: existing.anniversary },
      newValue: { anniversary: updated.anniversary },
    });
  }

  sendSuccess(res, mapCustomerApi(updated));
});

router.delete("/:id", (req, res) => {
  if (!checkPermission(req, res, "CAN_MANAGE_STAFF")) {
    return;
  }
  const userId = getUserId(req);
  if (userId === null) {
    sendError(res, 401, "AUTH_REQUIRED", "Invalid session.");
    return;
  }
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(id)) {
    sendError(res, 400, "INVALID_ID", "Invalid customer id.");
    return;
  }

  const db = getDb();
  const existing = db.select().from(customers).where(eq(customers.id, id)).get();
  if (!existing) {
    sendError(res, 404, "NOT_FOUND", "Customer not found.");
    return;
  }

  const receiptCountRow = db
    .select({ n: sql<number>`count(*)` })
    .from(receipts)
    .where(eq(receipts.customerId, id))
    .get();
  const receiptCount = Number(receiptCountRow?.n ?? 0);
  if (receiptCount > 0) {
    sendError(
      res,
      409,
      "CUSTOMER_HAS_RECEIPTS",
      "This customer cannot be deleted because they have one or more receipts. Deactivate the profile instead, or contact support."
    );
    return;
  }

  const nowIso = new Date().toISOString();
  try {
    db.transaction((tx) => {
      tx.update(orders).set({ customerId: null, updatedAt: nowIso }).where(eq(orders.customerId, id)).run();
      tx.delete(customers).where(eq(customers.id, id)).run();
    });
  } catch (e) {
    console.error("[customers/delete]", e);
    sendError(res, 500, "SERVER_ERROR", "Could not delete customer.");
    return;
  }

  insertAuditLog({
    userId,
    action: "CUSTOMER_DELETED",
    entityType: "customer",
    entityId: id,
    oldValue: { name: existing.name, phone: existing.phone, email: existing.email },
    newValue: null,
  });

  sendSuccess(res, { ok: true });
});

export const customersRouter = router;
