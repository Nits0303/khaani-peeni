import { Router } from "express";
import { and, asc, eq, or } from "drizzle-orm";
import { getDb } from "../db";
import { discounts } from "../db/schema";
import { insertAuditLog } from "../lib/audit-log";
import { sendError, sendSuccess } from "../lib/api-response";
import { checkPermission } from "../lib/permissions";

const router = Router();

const getUserId = (req: { auth?: { sub?: string } }): number | null => {
  const raw = req.auth?.sub ? Number.parseInt(req.auth.sub, 10) : NaN;
  return Number.isFinite(raw) ? raw : null;
};

const canListDiscountsForBilling = (req: { auth?: { permissions?: string[] } }): boolean => {
  const p = req.auth?.permissions ?? [];
  return p.includes("ACCESS_SETTINGS") || p.includes("CAN_MARK_ORDER_COMPLETED") || p.includes("CAN_CREATE_ORDER");
};

const canListDiscountsForManage = (req: { auth?: { permissions?: string[] } }): boolean => {
  const p = req.auth?.permissions ?? [];
  return p.includes("ACCESS_SETTINGS") || p.includes("CAN_CONFIGURE_SETTINGS");
};

const mapDiscountRow = (r: typeof discounts.$inferSelect) => ({
  id: r.id,
  name: r.name,
  discount_type: r.discountType,
  value: r.value,
  min_order_amount: r.minOrderAmount,
  max_discount_cap: r.maxDiscountCap,
  applies_to: r.appliesTo,
  is_active: r.isActive === 1,
  discount_subtype: r.discountSubtype,
  permission_level: r.permissionLevel,
  time_from: r.timeFrom,
  time_to: r.timeTo,
  applicable_days: r.applicableDays,
  bogo_buy_variant_id: r.bogoBuyVariantId,
  bogo_get_variant_id: r.bogoGetVariantId,
  bogo_get_discount_percentage: r.bogoGetDiscountPercentage,
  created_at: r.createdAt,
});

const discountAuditSnapshot = (r: typeof discounts.$inferSelect) => ({
  name: r.name,
  discount_type: r.discountType,
  value: r.value,
  min_order_amount: r.minOrderAmount,
  max_discount_cap: r.maxDiscountCap,
  applies_to: r.appliesTo,
  is_active: r.isActive === 1,
  discount_subtype: r.discountSubtype,
  permission_level: r.permissionLevel,
  time_from: r.timeFrom,
  time_to: r.timeTo,
  applicable_days: r.applicableDays,
  bogo_buy_variant_id: r.bogoBuyVariantId,
  bogo_get_variant_id: r.bogoGetVariantId,
  bogo_get_discount_percentage: r.bogoGetDiscountPercentage,
});

const parseDiscountType = (raw: unknown): "FLAT" | "PERCENTAGE" | null => {
  const s = typeof raw === "string" ? raw.trim().toUpperCase() : "";
  if (s === "FLAT" || s === "PERCENTAGE") {
    return s;
  }
  return null;
};

const parseAppliesTo = (raw: unknown): "ALL" | "DINE_IN" | "TAKEAWAY" | "DELIVERY" | null => {
  const s = typeof raw === "string" ? raw.trim().toUpperCase() : "";
  if (s === "ALL" || s === "DINE_IN" || s === "TAKEAWAY" || s === "DELIVERY") {
    return s;
  }
  return null;
};

const parseDiscountSubtype = (raw: unknown): "STANDARD" | "HAPPY_HOUR" | "BOGO" | null => {
  const s = typeof raw === "string" ? raw.trim().toUpperCase() : "STANDARD";
  if (s === "STANDARD" || s === "HAPPY_HOUR" || s === "BOGO") {
    return s;
  }
  return null;
};

const parsePermissionLevel = (raw: unknown): "ANY" | "MANAGER" | null => {
  const s = typeof raw === "string" ? raw.trim().toUpperCase() : "ANY";
  if (s === "ANY" || s === "MANAGER") {
    return s;
  }
  return null;
};

const isValidTime = (s: unknown): s is string =>
  typeof s === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(s);

const parseApplicableDays = (raw: unknown): string | null => {
  if (raw == null || raw === "") return null;
  const arr = Array.isArray(raw) ? raw : (() => {
    try {
      return JSON.parse(String(raw)) as unknown;
    } catch {
      return null;
    }
  })();
  if (!Array.isArray(arr)) return null;
  const nums = [...new Set(arr.map((x) => Number(x)))].sort((a, b) => a - b);
  if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 6)) return null;
  return JSON.stringify(nums);
};

const parseCreateDiscountBody = (
  body: Record<string, unknown>
): { ok: true; data: Record<string, unknown> } | { ok: false; message: string } => {
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!name) {
    return { ok: false, message: "name is required." };
  }
  const dtype = parseDiscountType(body.discount_type);
  if (!dtype) {
    return { ok: false, message: "discount_type must be FLAT or PERCENTAGE." };
  }
  const value = Number(body.value);
  if (!Number.isInteger(value) || value <= 0) {
    return { ok: false, message: "value must be a positive integer (stored ×100)." };
  }
  if (dtype === "PERCENTAGE" && (value < 1 || value > 10000)) {
    return { ok: false, message: "Percentage value must be between 0.01 and 100 (stored as hundredths of percent)." };
  }
  const mo = body.min_order_amount === undefined || body.min_order_amount === null ? 0 : Number(body.min_order_amount);
  if (!Number.isInteger(mo) || mo < 0) {
    return { ok: false, message: "min_order_amount must be a non-negative integer (paise)." };
  }
  let maxCap: number | null = null;
  if (dtype === "PERCENTAGE") {
    if (body.max_discount_cap === null || body.max_discount_cap === undefined || body.max_discount_cap === "") {
      maxCap = null;
    } else {
      const cap = Number(body.max_discount_cap);
      if (!Number.isInteger(cap) || cap <= 0) {
        return { ok: false, message: "max_discount_cap must be a positive integer (paise) or null." };
      }
      maxCap = cap;
    }
  }
  const ap = parseAppliesTo(body.applies_to ?? "ALL");
  if (!ap) {
    return { ok: false, message: "applies_to must be ALL, DINE_IN, TAKEAWAY, or DELIVERY." };
  }
  const subtype = parseDiscountSubtype(body.discount_subtype ?? "STANDARD");
  if (!subtype) {
    return { ok: false, message: "discount_subtype must be STANDARD, HAPPY_HOUR, or BOGO." };
  }
  const permissionLevel = parsePermissionLevel(body.permission_level ?? "ANY");
  if (!permissionLevel) {
    return { ok: false, message: "permission_level must be ANY or MANAGER." };
  }
  let timeFrom: string | null = null;
  let timeTo: string | null = null;
  let applicableDays: string | null = null;
  let bogoBuyVariantId: number | null = null;
  let bogoGetVariantId: number | null = null;
  let bogoGetDiscountPercentage = 10000;
  if (subtype === "HAPPY_HOUR") {
    if (!isValidTime(body.time_from) || !isValidTime(body.time_to)) {
      return { ok: false, message: "Happy Hour requires valid time_from and time_to in HH:MM format." };
    }
    const days = parseApplicableDays(body.applicable_days);
    if (!days) {
      return { ok: false, message: "Happy Hour requires at least one applicable day." };
    }
    timeFrom = body.time_from;
    timeTo = body.time_to;
    applicableDays = days;
  }
  if (subtype === "BOGO") {
    bogoBuyVariantId = Number(body.bogo_buy_variant_id);
    bogoGetVariantId = Number(body.bogo_get_variant_id);
    if (!Number.isInteger(bogoBuyVariantId) || bogoBuyVariantId <= 0 || !Number.isInteger(bogoGetVariantId) || bogoGetVariantId <= 0) {
      return { ok: false, message: "BOGO requires buy and get variants." };
    }
    const pct = body.bogo_get_discount_percentage === undefined ? 10000 : Number(body.bogo_get_discount_percentage);
    if (!Number.isInteger(pct) || pct < 1 || pct > 10000) {
      return { ok: false, message: "BOGO get discount percentage must be between 0.01 and 100." };
    }
    bogoGetDiscountPercentage = pct;
  }
  const isActive = body.is_active === undefined ? true : Boolean(body.is_active);
  return {
    ok: true,
    data: {
      name,
      discount_type: dtype,
      value,
      min_order_amount: mo,
      max_discount_cap: maxCap,
      applies_to: ap,
      is_active: isActive,
      discount_subtype: subtype,
      permission_level: permissionLevel,
      time_from: timeFrom,
      time_to: timeTo,
      applicable_days: applicableDays,
      bogo_buy_variant_id: bogoBuyVariantId,
      bogo_get_variant_id: bogoGetVariantId,
      bogo_get_discount_percentage: bogoGetDiscountPercentage,
    },
  };
};

router.get("/", (req, res) => {
  try {
    const manageRaw = req.query.manage;
    const manage = manageRaw === "1" || manageRaw === "true";
    if (manage) {
      if (!canListDiscountsForManage(req)) {
        sendError(res, 403, "FORBIDDEN", "You do not have permission to perform this action.");
        return;
      }
      const db = getDb();
      const rows = db.select().from(discounts).orderBy(asc(discounts.name)).all();
      sendSuccess(res, { discounts: rows.map(mapDiscountRow) });
      return;
    }

    if (!canListDiscountsForBilling(req)) {
      sendError(res, 403, "FORBIDDEN", "You do not have permission to perform this action.");
      return;
    }

    const orderType = typeof req.query.order_type === "string" ? req.query.order_type.trim().toUpperCase() : "";
    const db = getDb();

    const typeOk = orderType && ["DINE_IN", "TAKEAWAY", "DELIVERY"].includes(orderType);
    const whereExpr = typeOk
      ? and(eq(discounts.isActive, 1), or(eq(discounts.appliesTo, "ALL"), eq(discounts.appliesTo, orderType)))
      : eq(discounts.isActive, 1);

    const rows = db.select().from(discounts).where(whereExpr!).orderBy(asc(discounts.name)).all();
    sendSuccess(res, { discounts: rows.map(mapDiscountRow) });
  } catch (e) {
    console.error("[discounts/list]", e);
    sendError(res, 500, "SERVER_ERROR", "Something went wrong. Please try again.");
  }
});

router.post("/", (req, res) => {
  if (!checkPermission(req, res, "CAN_CONFIGURE_SETTINGS")) {
    return;
  }
  const userId = getUserId(req);
  const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
  const parsed = parseCreateDiscountBody(body);
  if (!parsed.ok) {
    sendError(res, 400, "VALIDATION_ERROR", parsed.message);
    return;
  }
  const d = parsed.data;
  const discountType = d.discount_type as string;

  try {
    const db = getDb();
    const ins = db
      .insert(discounts)
      .values({
        name: d.name as string,
        discountType: discountType,
        value: d.value as number,
        minOrderAmount: (d.min_order_amount as number) ?? 0,
        maxDiscountCap: discountType === "PERCENTAGE" ? (d.max_discount_cap as number | null) : null,
        appliesTo: (d.applies_to as string) ?? "ALL",
        isActive: d.is_active === false ? 0 : 1,
        discountSubtype: d.discount_subtype as string,
        permissionLevel: d.permission_level as string,
        timeFrom: d.time_from as string | null,
        timeTo: d.time_to as string | null,
        applicableDays: d.applicable_days as string | null,
        bogoBuyVariantId: d.bogo_buy_variant_id as number | null,
        bogoGetVariantId: d.bogo_get_variant_id as number | null,
        bogoGetDiscountPercentage: d.bogo_get_discount_percentage as number,
      })
      .returning()
      .get();
    if (!ins) {
      sendError(res, 500, "SERVER_ERROR", "Could not create discount.");
      return;
    }
    insertAuditLog({
      userId,
      action: "DISCOUNT_CREATED",
      entityType: "discount",
      entityId: ins.id,
      oldValue: null,
      newValue: discountAuditSnapshot(ins),
    });
    sendSuccess(res, mapDiscountRow(ins), 201);
  } catch (e) {
    console.error("[discounts/create]", e);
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
    sendError(res, 400, "INVALID_ID", "Invalid discount id.");
    return;
  }
  const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};

  try {
    const db = getDb();
    const existing = db.select().from(discounts).where(eq(discounts.id, id)).get();
    if (!existing) {
      sendError(res, 404, "NOT_FOUND", "Discount not found.");
      return;
    }

    const setObj: {
      name?: string;
      discountType?: string;
      value?: number;
      minOrderAmount?: number;
      maxDiscountCap?: number | null;
      appliesTo?: string;
      isActive?: number;
      discountSubtype?: string;
      permissionLevel?: string;
      timeFrom?: string | null;
      timeTo?: string | null;
      applicableDays?: string | null;
      bogoBuyVariantId?: number | null;
      bogoGetVariantId?: number | null;
      bogoGetDiscountPercentage?: number;
    } = {};

    if (body.name !== undefined) {
      const name = typeof body.name === "string" ? body.name.trim() : "";
      if (!name) {
        sendError(res, 400, "VALIDATION_ERROR", "name cannot be empty.");
        return;
      }
      setObj.name = name;
    }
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
    if (body.applies_to !== undefined) {
      const ap = parseAppliesTo(body.applies_to);
      if (!ap) {
        sendError(res, 400, "VALIDATION_ERROR", "applies_to must be ALL, DINE_IN, TAKEAWAY, or DELIVERY.");
        return;
      }
      setObj.appliesTo = ap;
    }
    if (body.is_active !== undefined) {
      setObj.isActive = Boolean(body.is_active) ? 1 : 0;
    }
    if (body.discount_subtype !== undefined) {
      const subtype = parseDiscountSubtype(body.discount_subtype);
      if (!subtype) {
        sendError(res, 400, "VALIDATION_ERROR", "discount_subtype must be STANDARD, HAPPY_HOUR, or BOGO.");
        return;
      }
      setObj.discountSubtype = subtype;
    }
    if (body.permission_level !== undefined) {
      const level = parsePermissionLevel(body.permission_level);
      if (!level) {
        sendError(res, 400, "VALIDATION_ERROR", "permission_level must be ANY or MANAGER.");
        return;
      }
      setObj.permissionLevel = level;
    }
    if (body.time_from !== undefined) {
      if (body.time_from == null || body.time_from === "") setObj.timeFrom = null;
      else if (isValidTime(body.time_from)) setObj.timeFrom = body.time_from;
      else {
        sendError(res, 400, "VALIDATION_ERROR", "time_from must be HH:MM.");
        return;
      }
    }
    if (body.time_to !== undefined) {
      if (body.time_to == null || body.time_to === "") setObj.timeTo = null;
      else if (isValidTime(body.time_to)) setObj.timeTo = body.time_to;
      else {
        sendError(res, 400, "VALIDATION_ERROR", "time_to must be HH:MM.");
        return;
      }
    }
    if (body.applicable_days !== undefined) {
      setObj.applicableDays = parseApplicableDays(body.applicable_days);
      if (body.applicable_days != null && body.applicable_days !== "" && !setObj.applicableDays) {
        sendError(res, 400, "VALIDATION_ERROR", "applicable_days must be day numbers 0–6.");
        return;
      }
    }
    if (body.bogo_buy_variant_id !== undefined) {
      const v = body.bogo_buy_variant_id == null || body.bogo_buy_variant_id === "" ? null : Number(body.bogo_buy_variant_id);
      if (v !== null && (!Number.isInteger(v) || v <= 0)) {
        sendError(res, 400, "VALIDATION_ERROR", "bogo_buy_variant_id must be a valid variant id.");
        return;
      }
      setObj.bogoBuyVariantId = v;
    }
    if (body.bogo_get_variant_id !== undefined) {
      const v = body.bogo_get_variant_id == null || body.bogo_get_variant_id === "" ? null : Number(body.bogo_get_variant_id);
      if (v !== null && (!Number.isInteger(v) || v <= 0)) {
        sendError(res, 400, "VALIDATION_ERROR", "bogo_get_variant_id must be a valid variant id.");
        return;
      }
      setObj.bogoGetVariantId = v;
    }
    if (body.bogo_get_discount_percentage !== undefined) {
      const pct = Number(body.bogo_get_discount_percentage);
      if (!Number.isInteger(pct) || pct < 1 || pct > 10000) {
        sendError(res, 400, "VALIDATION_ERROR", "BOGO get discount percentage must be between 0.01 and 100.");
        return;
      }
      setObj.bogoGetDiscountPercentage = pct;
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

    if (nextType === "FLAT") {
      setObj.maxDiscountCap = null;
    }

    db.update(discounts).set(setObj).where(eq(discounts.id, id)).run();
    const updated = db.select().from(discounts).where(eq(discounts.id, id)).get();
    if (!updated) {
      sendError(res, 500, "SERVER_ERROR", "Update failed.");
      return;
    }
    insertAuditLog({
      userId,
      action: "DISCOUNT_UPDATED",
      entityType: "discount",
      entityId: id,
      oldValue: discountAuditSnapshot(existing),
      newValue: discountAuditSnapshot(updated),
    });
    sendSuccess(res, mapDiscountRow(updated));
  } catch (e) {
    console.error("[discounts/update]", e);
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
    sendError(res, 400, "INVALID_ID", "Invalid discount id.");
    return;
  }
  try {
    const db = getDb();
    const existing = db.select().from(discounts).where(eq(discounts.id, id)).get();
    if (!existing) {
      sendError(res, 404, "NOT_FOUND", "Discount not found.");
      return;
    }
    db.delete(discounts).where(eq(discounts.id, id)).run();
    insertAuditLog({
      userId,
      action: "DISCOUNT_DELETED",
      entityType: "discount",
      entityId: id,
      oldValue: discountAuditSnapshot(existing),
      newValue: null,
    });
    sendSuccess(res, { ok: true });
  } catch (e) {
    console.error("[discounts/delete]", e);
    sendError(res, 500, "SERVER_ERROR", "Something went wrong. Please try again.");
  }
});

export const discountsRouter = router;
