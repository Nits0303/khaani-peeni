import { Router } from "express";
import { and, desc, eq, sql } from "drizzle-orm";
import { getDb } from "../db";
import { couponCustomerUsage, coupons, outletConfig } from "../db/schema";
import { insertAuditLog } from "../lib/audit-log";
import { sendError, sendSuccess } from "../lib/api-response";
import { checkCouponDatesInOutlet, normalizeCouponDateInput } from "../lib/coupon-dates";
import { checkPermission } from "../lib/permissions";

const router = Router();

const getUserId = (req: { auth?: { sub?: string } }): number | null => {
  const raw = req.auth?.sub ? Number.parseInt(req.auth.sub, 10) : NaN;
  return Number.isFinite(raw) ? raw : null;
};

const canAccessCouponsList = (req: { auth?: { permissions?: string[] } }): boolean => {
  const p = req.auth?.permissions ?? [];
  return p.includes("ACCESS_SETTINGS") || p.includes("CAN_CONFIGURE_SETTINGS");
};

const parseDiscountType = (raw: unknown): "FLAT" | "PERCENTAGE" | null => {
  const s = typeof raw === "string" ? raw.trim().toUpperCase() : "";
  if (s === "FLAT" || s === "PERCENTAGE") {
    return s;
  }
  return null;
};

const calcCouponDiscountPaise = (row: typeof coupons.$inferSelect, orderAmountPaise: number): number => {
  if (row.discountType === "PERCENTAGE") {
    let amt = Math.round((orderAmountPaise * row.value) / 10000);
    if (row.maxDiscountCap != null && row.maxDiscountCap > 0) {
      amt = Math.min(amt, row.maxDiscountCap);
    }
    return Math.min(amt, orderAmountPaise);
  }
  return Math.min(row.value, orderAmountPaise);
};

const mapCouponRow = (r: typeof coupons.$inferSelect) => ({
  id: r.id,
  code: r.code,
  discount_type: r.discountType,
  value: r.value,
  min_order_amount: r.minOrderAmount,
  max_discount_cap: r.maxDiscountCap,
  max_uses: r.maxUses,
  times_used: r.timesUsed,
  valid_from: r.validFrom,
  valid_until: r.validUntil,
  is_active: r.isActive === 1,
  per_customer_limit: r.perCustomerLimit,
  created_at: r.createdAt,
});

const couponAuditSnapshot = (r: typeof coupons.$inferSelect) => ({
  code: r.code,
  discount_type: r.discountType,
  value: r.value,
  min_order_amount: r.minOrderAmount,
  max_discount_cap: r.maxDiscountCap,
  max_uses: r.maxUses,
  times_used: r.timesUsed,
  valid_from: r.validFrom,
  valid_until: r.validUntil,
  is_active: r.isActive === 1,
  per_customer_limit: r.perCustomerLimit,
});

const getOutletTimezone = (): string => {
  const row = getDb().select().from(outletConfig).limit(1).get();
  return row?.timezone && String(row.timezone).trim() ? String(row.timezone) : "UTC";
};

router.get("/check-code", (req, res) => {
  if (!req.auth?.sub) {
    sendError(res, 401, "AUTH_REQUIRED", "Authentication required.");
    return;
  }
  try {
    const raw = typeof req.query.code === "string" ? req.query.code.trim().toUpperCase() : "";
    if (!raw) {
      sendSuccess(res, { in_use: false });
      return;
    }
    const db = getDb();
    const row = db.select().from(coupons).where(sql`upper(${coupons.code}) = ${raw}`).get();
    sendSuccess(res, {
      in_use: Boolean(row),
      existing_coupon_id: row?.id,
    });
  } catch (e) {
    console.error("[coupons/check-code]", e);
    sendError(res, 500, "SERVER_ERROR", "Something went wrong. Please try again.");
  }
});

router.get("/", (req, res) => {
  if (!canAccessCouponsList(req)) {
    sendError(res, 403, "FORBIDDEN", "You do not have permission to perform this action.");
    return;
  }
  try {
    const db = getDb();
    const rows = db.select().from(coupons).orderBy(desc(coupons.createdAt)).all();
    sendSuccess(res, { coupons: rows.map(mapCouponRow) });
  } catch (e) {
    console.error("[coupons/list]", e);
    sendError(res, 500, "SERVER_ERROR", "Something went wrong. Please try again.");
  }
});

router.post("/", (req, res) => {
  if (!checkPermission(req, res, "CAN_CONFIGURE_SETTINGS")) {
    return;
  }
  const userId = getUserId(req);
  const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
  const code = typeof body.code === "string" ? body.code.trim().toUpperCase() : "";
  if (!code) {
    sendError(res, 400, "VALIDATION_ERROR", "code is required.");
    return;
  }
  const dtype = parseDiscountType(body.discount_type);
  if (!dtype) {
    sendError(res, 400, "VALIDATION_ERROR", "discount_type must be FLAT or PERCENTAGE.");
    return;
  }
  const value = Number(body.value);
  if (!Number.isInteger(value) || value <= 0) {
    sendError(res, 400, "VALIDATION_ERROR", "value must be a positive integer (stored ×100).");
    return;
  }
  if (dtype === "PERCENTAGE" && (value < 1 || value > 10000)) {
    sendError(res, 400, "VALIDATION_ERROR", "Percentage value must be between 0.01 and 100 (stored as hundredths of percent).");
    return;
  }
  const mo = body.min_order_amount === undefined || body.min_order_amount === null ? 0 : Number(body.min_order_amount);
  if (!Number.isInteger(mo) || mo < 0) {
    sendError(res, 400, "VALIDATION_ERROR", "min_order_amount must be a non-negative integer (paise).");
    return;
  }
  let maxCap: number | null = null;
  if (dtype === "PERCENTAGE") {
    if (body.max_discount_cap !== null && body.max_discount_cap !== undefined && body.max_discount_cap !== "") {
      const cap = Number(body.max_discount_cap);
      if (!Number.isInteger(cap) || cap <= 0) {
        sendError(res, 400, "VALIDATION_ERROR", "max_discount_cap must be a positive integer (paise) or null.");
        return;
      }
      maxCap = cap;
    }
  }
  let maxUses: number | null = null;
  if (body.max_uses !== null && body.max_uses !== undefined && body.max_uses !== "") {
    const mu = Number(body.max_uses);
    if (!Number.isInteger(mu) || mu < 1) {
      sendError(res, 400, "VALIDATION_ERROR", "max_uses must be a positive integer or null for unlimited.");
      return;
    }
    maxUses = mu;
  }
  const vf = normalizeCouponDateInput(body.valid_from);
  const vu = normalizeCouponDateInput(body.valid_until);
  if (body.valid_from !== undefined && body.valid_from !== null && body.valid_from !== "" && vf === null) {
    sendError(res, 400, "VALIDATION_ERROR", "valid_from must be YYYY-MM-DD.");
    return;
  }
  if (body.valid_until !== undefined && body.valid_until !== null && body.valid_until !== "" && vu === null) {
    sendError(res, 400, "VALIDATION_ERROR", "valid_until must be YYYY-MM-DD.");
    return;
  }
  if (vf && vu && vf > vu) {
    sendError(res, 400, "VALIDATION_ERROR", "valid_until must be on or after valid_from.");
    return;
  }
  const perCustomerLimit = body.per_customer_limit === undefined || body.per_customer_limit === null || body.per_customer_limit === ""
    ? 0
    : Number(body.per_customer_limit);
  if (!Number.isInteger(perCustomerLimit) || perCustomerLimit < 0) {
    sendError(res, 400, "VALIDATION_ERROR", "per_customer_limit must be a non-negative integer.");
    return;
  }

  try {
    const db = getDb();
    const clash = db.select().from(coupons).where(sql`upper(${coupons.code}) = ${code}`).get();
    if (clash) {
      sendError(res, 400, "DUPLICATE_CODE", "This coupon code is already in use.");
      return;
    }
    const ins = db
      .insert(coupons)
      .values({
        code,
        discountType: dtype,
        value,
        minOrderAmount: mo,
        maxDiscountCap: dtype === "PERCENTAGE" ? maxCap : null,
        maxUses,
        timesUsed: 0,
        validFrom: vf,
        validUntil: vu,
        isActive: body.is_active === false ? 0 : 1,
        perCustomerLimit,
      })
      .returning()
      .get();
    if (!ins) {
      sendError(res, 500, "SERVER_ERROR", "Could not create coupon.");
      return;
    }
    insertAuditLog({
      userId,
      action: "COUPON_CREATED",
      entityType: "coupon",
      entityId: ins.id,
      oldValue: null,
      newValue: couponAuditSnapshot(ins),
    });
    sendSuccess(res, mapCouponRow(ins), 201);
  } catch (e) {
    console.error("[coupons/create]", e);
    sendError(res, 500, "SERVER_ERROR", "Something went wrong. Please try again.");
  }
});

router.put("/:id", (req, res) => {
  if (!checkPermission(req, res, "CAN_CONFIGURE_SETTINGS")) {
    return;
  }
  const userId = getUserId(req);
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(id)) {
    sendError(res, 400, "INVALID_ID", "Invalid coupon id.");
    return;
  }
  const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
  if (body.code !== undefined) {
    sendError(res, 400, "VALIDATION_ERROR", "code cannot be changed.");
    return;
  }

  try {
    const db = getDb();
    const existing = db.select().from(coupons).where(eq(coupons.id, id)).get();
    if (!existing) {
      sendError(res, 404, "NOT_FOUND", "Coupon not found.");
      return;
    }

    const setObj: {
      discountType?: string;
      value?: number;
      minOrderAmount?: number;
      maxDiscountCap?: number | null;
      maxUses?: number | null;
      validFrom?: string | null;
      validUntil?: string | null;
      isActive?: number;
      perCustomerLimit?: number;
    } = {};

    if (body.discount_type !== undefined) {
      const dt = parseDiscountType(body.discount_type);
      if (!dt) {
        sendError(res, 400, "VALIDATION_ERROR", "discount_type must be FLAT or PERCENTAGE.");
        return;
      }
      setObj.discountType = dt;
    }
    if (body.value !== undefined) {
      const value = Number(body.value);
      if (!Number.isInteger(value) || value <= 0) {
        sendError(res, 400, "VALIDATION_ERROR", "value must be a positive integer (stored ×100).");
        return;
      }
      setObj.value = value;
    }
    if (body.min_order_amount !== undefined) {
      const mo = Number(body.min_order_amount);
      if (!Number.isInteger(mo) || mo < 0) {
        sendError(res, 400, "VALIDATION_ERROR", "min_order_amount must be a non-negative integer (paise).");
        return;
      }
      setObj.minOrderAmount = mo;
    }
    if (body.max_discount_cap !== undefined) {
      if (body.max_discount_cap === null || body.max_discount_cap === "") {
        setObj.maxDiscountCap = null;
      } else {
        const cap = Number(body.max_discount_cap);
        if (!Number.isInteger(cap) || cap <= 0) {
          sendError(res, 400, "VALIDATION_ERROR", "max_discount_cap must be a positive integer (paise) or null.");
          return;
        }
        setObj.maxDiscountCap = cap;
      }
    }
    if (body.max_uses !== undefined) {
      if (body.max_uses === null || body.max_uses === "") {
        setObj.maxUses = null;
      } else {
        const mu = Number(body.max_uses);
        if (!Number.isInteger(mu) || mu < 1) {
          sendError(res, 400, "VALIDATION_ERROR", "max_uses must be a positive integer or null.");
          return;
        }
        setObj.maxUses = mu;
      }
    }
    if (body.valid_from !== undefined) {
      if (body.valid_from === null || body.valid_from === "") {
        setObj.validFrom = null;
      } else {
        const vf = normalizeCouponDateInput(body.valid_from);
        if (!vf) {
          sendError(res, 400, "VALIDATION_ERROR", "valid_from must be YYYY-MM-DD.");
          return;
        }
        setObj.validFrom = vf;
      }
    }
    if (body.valid_until !== undefined) {
      if (body.valid_until === null || body.valid_until === "") {
        setObj.validUntil = null;
      } else {
        const vu = normalizeCouponDateInput(body.valid_until);
        if (!vu) {
          sendError(res, 400, "VALIDATION_ERROR", "valid_until must be YYYY-MM-DD.");
          return;
        }
        setObj.validUntil = vu;
      }
    }
    if (body.is_active !== undefined) {
      setObj.isActive = Boolean(body.is_active) ? 1 : 0;
    }
    if (body.per_customer_limit !== undefined) {
      const n = body.per_customer_limit === null || body.per_customer_limit === "" ? 0 : Number(body.per_customer_limit);
      if (!Number.isInteger(n) || n < 0) {
        sendError(res, 400, "VALIDATION_ERROR", "per_customer_limit must be a non-negative integer.");
        return;
      }
      setObj.perCustomerLimit = n;
    }

    if (Object.keys(setObj).length === 0) {
      sendError(res, 400, "VALIDATION_ERROR", "No fields to update.");
      return;
    }

    const nextType = (setObj.discountType ?? existing.discountType) as string;
    const nextValue = setObj.value ?? existing.value;
    if (nextType === "PERCENTAGE" && (nextValue < 1 || nextValue > 10000)) {
      sendError(res, 400, "VALIDATION_ERROR", "Percentage value must be between 0.01 and 100 (stored as hundredths of percent).");
      return;
    }

    const nextFrom = setObj.validFrom !== undefined ? setObj.validFrom : existing.validFrom;
    const nextUntil = setObj.validUntil !== undefined ? setObj.validUntil : existing.validUntil;
    if (nextFrom && nextUntil && nextFrom > nextUntil) {
      sendError(res, 400, "VALIDATION_ERROR", "valid_until must be on or after valid_from.");
      return;
    }

    if (nextType === "FLAT") {
      setObj.maxDiscountCap = null;
    }

    let warnMaxUses = false;
    const nextMaxUses = setObj.maxUses !== undefined ? setObj.maxUses : existing.maxUses;
    if (setObj.maxUses !== undefined && nextMaxUses != null && nextMaxUses <= existing.timesUsed) {
      warnMaxUses = true;
    }

    db.update(coupons).set(setObj).where(eq(coupons.id, id)).run();
    const updated = db.select().from(coupons).where(eq(coupons.id, id)).get();
    if (!updated) {
      sendError(res, 500, "SERVER_ERROR", "Update failed.");
      return;
    }
    insertAuditLog({
      userId,
      action: "COUPON_UPDATED",
      entityType: "coupon",
      entityId: id,
      oldValue: couponAuditSnapshot(existing),
      newValue: couponAuditSnapshot(updated),
    });
    sendSuccess(
      res,
      warnMaxUses ? { ...mapCouponRow(updated), warning: "MAX_USES_AT_OR_BELOW_USAGE" } : mapCouponRow(updated)
    );
  } catch (e) {
    console.error("[coupons/update]", e);
    sendError(res, 500, "SERVER_ERROR", "Something went wrong. Please try again.");
  }
});

router.delete("/:id", (req, res) => {
  if (!checkPermission(req, res, "CAN_CONFIGURE_SETTINGS")) {
    return;
  }
  const userId = getUserId(req);
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(id)) {
    sendError(res, 400, "INVALID_ID", "Invalid coupon id.");
    return;
  }
  try {
    const db = getDb();
    const existing = db.select().from(coupons).where(eq(coupons.id, id)).get();
    if (!existing) {
      sendError(res, 404, "NOT_FOUND", "Coupon not found.");
      return;
    }
    db.delete(coupons).where(eq(coupons.id, id)).run();
    insertAuditLog({
      userId,
      action: "COUPON_DELETED",
      entityType: "coupon",
      entityId: id,
      oldValue: couponAuditSnapshot(existing),
      newValue: null,
    });
    sendSuccess(res, { ok: true });
  } catch (e) {
    console.error("[coupons/delete]", e);
    sendError(res, 500, "SERVER_ERROR", "Something went wrong. Please try again.");
  }
});

router.post("/validate", (req, res) => {
  const p = req.auth?.permissions ?? [];
  if (!p.includes("CAN_CREATE_ORDER") && !p.includes("CAN_MARK_ORDER_COMPLETED")) {
    sendError(res, 403, "FORBIDDEN", "You do not have permission to perform this action.");
    return;
  }
  try {
    const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
    const codeRaw = typeof body.code === "string" ? body.code.trim().toUpperCase() : "";
    const orderAmount = Number(body.order_amount);
    if (!codeRaw) {
      sendSuccess(res, { valid: false, error: "INVALID_CODE", message: "Invalid coupon code." });
      return;
    }
    if (!Number.isInteger(orderAmount) || orderAmount < 0) {
      sendError(res, 400, "VALIDATION_ERROR", "order_amount must be a non-negative integer (paise).");
      return;
    }
    const customerIdRaw = body.customer_id;
    const customerId =
      customerIdRaw === null || customerIdRaw === undefined || customerIdRaw === ""
        ? null
        : Number(customerIdRaw);
    if (customerId !== null && !Number.isInteger(customerId)) {
      sendError(res, 400, "VALIDATION_ERROR", "customer_id must be an integer when provided.");
      return;
    }

    const db = getDb();
    const row = db.select().from(coupons).where(sql`upper(${coupons.code}) = ${codeRaw}`).get();
    if (!row) {
      sendSuccess(res, { valid: false, error: "NOT_FOUND", message: "Invalid coupon code." });
      return;
    }
    if (row.perCustomerLimit > 0) {
      if (customerId == null) {
        sendSuccess(res, {
          valid: false,
          error: "CUSTOMER_REQUIRED",
          message: "Link a customer to use this coupon.",
        });
        return;
      }
      const usage = db
        .select()
        .from(couponCustomerUsage)
        .where(and(eq(couponCustomerUsage.couponId, row.id), eq(couponCustomerUsage.customerId, customerId)))
        .get();
      if (usage && usage.timesUsed >= row.perCustomerLimit) {
        sendSuccess(res, {
          valid: false,
          error: "PER_CUSTOMER_LIMIT",
          message: "This coupon has already been used the maximum number of times by this customer.",
        });
        return;
      }
    }
    const tz = getOutletTimezone();
    validateRow(res, row, orderAmount, tz);
  } catch (e) {
    console.error("[coupons/validate]", e);
    sendError(res, 500, "SERVER_ERROR", "Something went wrong. Please try again.");
  }
});

function validateRow(
  res: Parameters<typeof sendSuccess>[0],
  row: typeof coupons.$inferSelect,
  orderAmountPaise: number,
  timeZone: string
): void {
  if (row.isActive !== 1) {
    sendSuccess(res, { valid: false, error: "INACTIVE", message: "This coupon is no longer active." });
    return;
  }
  const dates = checkCouponDatesInOutlet(row.validFrom, row.validUntil, timeZone);
  if (!dates.ok) {
    if (dates.reason === "EXPIRED") {
      sendSuccess(res, { valid: false, error: "EXPIRED", message: "This coupon has expired." });
      return;
    }
    sendSuccess(res, { valid: false, error: "NOT_YET_ACTIVE", message: "This coupon is not yet active." });
    return;
  }
  if (row.maxUses != null && row.maxUses > 0 && row.timesUsed >= row.maxUses) {
    sendSuccess(res, { valid: false, error: "USAGE_LIMIT", message: "This coupon has reached its usage limit." });
    return;
  }
  if (orderAmountPaise < row.minOrderAmount) {
    sendSuccess(res, {
      valid: false,
      error: "MIN_ORDER",
      message: "Minimum order amount not met.",
      min_order_amount: row.minOrderAmount,
    });
    return;
  }
  const discountAmountPaise = calcCouponDiscountPaise(row, orderAmountPaise);
  sendSuccess(res, {
    valid: true,
    discount_amount_paise: discountAmountPaise,
    coupon_id: row.id,
    code: row.code,
  });
}

export const couponsRouter = router;
