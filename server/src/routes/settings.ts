import { Router } from "express";
import { and, asc, eq } from "drizzle-orm";
import { getDb } from "../db";
import { customFields, outletConfig } from "../db/schema";
import { insertAuditLog } from "../lib/audit-log";
import { toDisplayName } from "../lib/display-name";
import { sendError, sendSuccess } from "../lib/api-response";
import { checkPermission } from "../lib/permissions";
import { attachBillingSettingsRoutes } from "./settings-billing";

const router = Router();

attachBillingSettingsRoutes(router);

const BUSINESS_TYPES = new Set(["DINE_IN", "QSR", "CLOUD_KITCHEN"]);
const TAX_MODES = new Set(["EXCLUSIVE", "INCLUSIVE"]);
const TAX_CALC_MODES = new Set(["ON_DISCOUNTED", "ON_ORIGINAL"]);
const FIELD_TYPES = new Set(["TEXT", "NUMBER", "DATE", "BOOLEAN"]);
const FIELD_APPLIES_TO = new Set(["ORDER", "CUSTOMER"]);

type OutletRow = typeof outletConfig.$inferSelect;

/** Parse comma-separated outlet types from DB (same format as setup wizard). */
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

const serializeOutlet = (row: OutletRow): Record<string, unknown> => {
  const { id: _id, businessType: storedBt, ...rest } = row;
  const businessTypes = parseStoredBusinessTypes(storedBt);
  return {
    ...rest,
    businessType: businessTypes[0] ?? "DINE_IN",
    businessTypes,
  };
};

const parseIntField = (v: unknown): number | undefined => {
  if (v === undefined) {
    return undefined;
  }
  if (v === null) {
    return null as unknown as undefined;
  }
  if (typeof v === "number" && Number.isFinite(v)) {
    return Math.trunc(v);
  }
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number.parseInt(v, 10);
    return Number.isFinite(n) ? n : undefined;
  }
  return undefined;
};

/** Returns parsed types, or null if key absent; empty marker [] means invalid (caller should 400). */
const normalizeBusinessTypesPayload = (
  body: Record<string, unknown>
): string[] | null | "invalid" => {
  if (!Object.prototype.hasOwnProperty.call(body, "businessTypes")) {
    return null;
  }
  const raw = body.businessTypes;
  if (!Array.isArray(raw)) {
    return "invalid";
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") {
      return "invalid";
    }
    const t = item.trim();
    if (!BUSINESS_TYPES.has(t)) {
      return "invalid";
    }
    if (!seen.has(t)) {
      seen.add(t);
      out.push(t);
    }
  }
  if (out.length === 0) {
    return "invalid";
  }
  return out;
};

router.get("/outlet", (req, res) => {
  const perms = req.auth?.permissions ?? [];
  if (!perms.includes("ACCESS_SETTINGS") && !perms.includes("ACCESS_ORDERS")) {
    sendError(res, 403, "FORBIDDEN", "You do not have permission to perform this action.");
    return;
  }
  const db = getDb();
  const row = db.select().from(outletConfig).limit(1).get();
  if (!row) {
    sendError(res, 404, "OUTLET_NOT_FOUND", "Outlet configuration is not available.");
    return;
  }
  sendSuccess(res, serializeOutlet(row));
});

router.put("/outlet", (req, res) => {
  if (!checkPermission(req, res, "CAN_CONFIGURE_SETTINGS")) {
    return;
  }
  const db = getDb();
  const current = db.select().from(outletConfig).limit(1).get();
  if (!current) {
    sendError(res, 404, "OUTLET_NOT_FOUND", "Outlet configuration is not available.");
    return;
  }

  const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
  const patch: Partial<OutletRow> = {};

  const str = (k: keyof typeof body): string | undefined => {
    const v = body[k as string];
    if (v === undefined) {
      return undefined;
    }
    if (v === null) {
      return null as unknown as undefined;
    }
    return typeof v === "string" ? v : undefined;
  };

  const assignStr = (key: keyof OutletRow, val: string | undefined): void => {
    if (val !== undefined) {
      (patch as Record<string, unknown>)[key as string] = val;
    }
  };

  {
    const v = str("shopName");
    if (v !== undefined) {
      (patch as Record<string, unknown>).shopName = toDisplayName(v);
    }
  }
  assignStr("currencySymbol", str("currencySymbol"));
  assignStr("currencyCode", str("currencyCode"));
  assignStr("timezone", str("timezone"));
  assignStr("gstin", str("gstin"));
  assignStr("fssaiNumber", str("fssaiNumber"));
  assignStr("address", str("address"));
  assignStr("phone", str("phone"));
  assignStr("email", str("email"));
  assignStr("logoPath", str("logoPath"));
  {
    const v = str("kitchenPrimaryCuisine");
    if (v !== undefined) {
      (patch as Record<string, unknown>).kitchenPrimaryCuisine = toDisplayName(v);
    }
  }
  {
    const v = str("kitchenSecondaryCuisine");
    if (v !== undefined) {
      (patch as Record<string, unknown>).kitchenSecondaryCuisine = toDisplayName(v);
    }
  }
  assignStr("kitchenVegProfile", str("kitchenVegProfile"));
  assignStr("kitchenConceptFlags", str("kitchenConceptFlags"));
  assignStr("kitchenStarterPacksAppliedAt", str("kitchenStarterPacksAppliedAt"));

  const typesFromArray = normalizeBusinessTypesPayload(body);
  if (typesFromArray === "invalid") {
    sendError(
      res,
      400,
      "INVALID_BUSINESS_TYPES",
      "businessTypes must be a non-empty array of valid outlet types (DINE_IN, QSR, CLOUD_KITCHEN)."
    );
    return;
  }
  if (typesFromArray !== null) {
    patch.businessType = typesFromArray.join(",");
  } else {
    const bt = str("businessType");
    if (bt !== undefined) {
      if (!BUSINESS_TYPES.has(bt)) {
        sendError(res, 400, "INVALID_BUSINESS_TYPE", "Invalid business type.");
        return;
      }
      patch.businessType = bt;
    }
  }

  const tm = str("taxMode");
  if (tm !== undefined) {
    if (!TAX_MODES.has(tm)) {
      sendError(res, 400, "INVALID_TAX_MODE", "Invalid tax mode.");
      return;
    }
    patch.taxMode = tm;
  }

  const tcm = str("taxCalcMode");
  if (tcm !== undefined) {
    if (!TAX_CALC_MODES.has(tcm)) {
      sendError(res, 400, "INVALID_TAX_CALC_MODE", "Invalid tax calculation mode.");
      return;
    }
    patch.taxCalcMode = tcm;
  }

  if (Object.prototype.hasOwnProperty.call(body, "dailySalesTarget")) {
    const raw = body.dailySalesTarget;
    if (raw === null) {
      patch.dailySalesTarget = null;
    } else {
      const n = parseIntField(raw);
      if (n === undefined || n < 0) {
        sendError(res, 400, "INVALID_DAILY_TARGET", "dailySalesTarget must be a non-negative integer or null.");
        return;
      }
      patch.dailySalesTarget = n;
    }
  }

  if (Object.prototype.hasOwnProperty.call(body, "gstRate")) {
    const n = parseIntField(body.gstRate);
    if (n === undefined || n < 0 || n > 10000) {
      sendError(res, 400, "INVALID_GST_RATE", "gstRate must be between 0 and 10000 (basis points).");
      return;
    }
    patch.gstRate = n;
  }

  if (Object.keys(patch).length === 0) {
    sendSuccess(res, serializeOutlet(current));
    return;
  }

  patch.updatedAt = new Date().toISOString();

  /** Identity and tax fields apply to future operations only; existing receipts keep immutable snapshots. */
  db.update(outletConfig).set(patch).where(eq(outletConfig.id, current.id)).run();
  const updated = db.select().from(outletConfig).where(eq(outletConfig.id, current.id)).get();
  if (!updated) {
    sendError(res, 500, "UPDATE_FAILED", "Could not reload outlet configuration.");
    return;
  }

  const userId = req.auth?.sub ? Number.parseInt(req.auth.sub, 10) : null;
  insertAuditLog({
    userId: Number.isFinite(userId) ? userId : null,
    action: "OUTLET_CONFIG_UPDATED",
    entityType: "outlet_config",
    entityId: null,
    oldValue: serializeOutlet(current),
    newValue: serializeOutlet(updated),
  });

  sendSuccess(res, serializeOutlet(updated));
});

router.get("/custom-fields", (req, res) => {
  const perms = req.auth?.permissions ?? [];
  if (!perms.includes("ACCESS_SETTINGS") && !perms.includes("CAN_CREATE_ORDER")) {
    sendError(res, 403, "FORBIDDEN", "You do not have permission to perform this action.");
    return;
  }
  try {
    const appliesToRaw =
      typeof req.query.applies_to === "string" ? req.query.applies_to.trim().toUpperCase() : null;
    const includeInactive =
      req.query.include_inactive === "1" || req.query.include_inactive === "true";
    if (appliesToRaw && !FIELD_APPLIES_TO.has(appliesToRaw)) {
      sendError(res, 400, "VALIDATION_ERROR", "Invalid applies_to.");
      return;
    }
    const db = getDb();
    const base = db.select().from(customFields);
    const whereExpr = appliesToRaw
      ? includeInactive
        ? eq(customFields.appliesTo, appliesToRaw)
        : and(eq(customFields.appliesTo, appliesToRaw), eq(customFields.isActive, 1))
      : includeInactive
        ? null
        : eq(customFields.isActive, 1);
    const rows = (whereExpr ? base.where(whereExpr) : base)
      .orderBy(asc(customFields.appliesTo), asc(customFields.fieldName), asc(customFields.id))
      .all();
    sendSuccess(
      res,
      rows.map((r) => ({
        id: r.id,
        field_name: r.fieldName,
        field_type: r.fieldType,
        applies_to: r.appliesTo,
        is_required: r.isRequired,
        is_active: r.isActive,
        created_at: r.createdAt,
      }))
    );
  } catch (e) {
    console.error("[custom-fields/list]", e);
    sendError(res, 500, "SERVER_ERROR", "Something went wrong. Please try again.");
  }
});

router.post("/custom-fields", (req, res) => {
  if (!checkPermission(req, res, "CAN_CONFIGURE_SETTINGS")) {
    return;
  }
  try {
    const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
    const fieldName = typeof body.field_name === "string" ? body.field_name.trim() : "";
    const fieldType = typeof body.field_type === "string" ? body.field_type.trim().toUpperCase() : "";
    const appliesTo = typeof body.applies_to === "string" ? body.applies_to.trim().toUpperCase() : "";
    const isRequired = body.is_required ? 1 : 0;
    const isActive = body.is_active === undefined ? 1 : body.is_active ? 1 : 0;
    if (!fieldName || !FIELD_TYPES.has(fieldType) || !FIELD_APPLIES_TO.has(appliesTo)) {
      sendError(res, 400, "VALIDATION_ERROR", "field_name, field_type, applies_to are required.");
      return;
    }
    const db = getDb();
    const ins = db
      .insert(customFields)
      .values({ fieldName, fieldType, appliesTo, isRequired, isActive })
      .run();
    const id = Number(ins.lastInsertRowid);
    const row = db.select().from(customFields).where(eq(customFields.id, id)).get();
    if (!row) {
      sendError(res, 500, "CREATE_FAILED", "Could not create field.");
      return;
    }
    const userId = req.auth?.sub ? Number.parseInt(req.auth.sub, 10) : null;
    insertAuditLog({
      userId: Number.isFinite(userId) ? userId : null,
      action: "CUSTOM_FIELD_CREATED",
      entityType: "custom_field",
      entityId: id,
      oldValue: null,
      newValue: row,
    });
    sendSuccess(res, {
      id: row.id,
      field_name: row.fieldName,
      field_type: row.fieldType,
      applies_to: row.appliesTo,
      is_required: row.isRequired,
      is_active: row.isActive,
      created_at: row.createdAt,
    });
  } catch (e) {
    console.error("[custom-fields/create]", e);
    sendError(res, 500, "SERVER_ERROR", "Something went wrong. Please try again.");
  }
});

router.put("/custom-fields/:id", (req, res) => {
  if (!checkPermission(req, res, "CAN_CONFIGURE_SETTINGS")) {
    return;
  }
  try {
    const id = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(id)) {
      sendError(res, 400, "INVALID_ID", "Invalid id.");
      return;
    }
    const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
    const db = getDb();
    const current = db.select().from(customFields).where(eq(customFields.id, id)).get();
    if (!current) {
      sendError(res, 404, "NOT_FOUND", "Custom field not found.");
      return;
    }
    const patch: Partial<typeof customFields.$inferInsert> = {};
    if (typeof body.field_name === "string") {
      const n = body.field_name.trim();
      if (!n) {
        sendError(res, 400, "VALIDATION_ERROR", "field_name cannot be empty.");
        return;
      }
      patch.fieldName = n;
    }
    if (typeof body.field_type === "string") {
      const t = body.field_type.trim().toUpperCase();
      if (!FIELD_TYPES.has(t)) {
        sendError(res, 400, "VALIDATION_ERROR", "Invalid field_type.");
        return;
      }
      patch.fieldType = t;
    }
    if (typeof body.applies_to === "string") {
      const a = body.applies_to.trim().toUpperCase();
      if (!FIELD_APPLIES_TO.has(a)) {
        sendError(res, 400, "VALIDATION_ERROR", "Invalid applies_to.");
        return;
      }
      patch.appliesTo = a;
    }
    if (body.is_required !== undefined) {
      patch.isRequired = body.is_required ? 1 : 0;
    }
    if (body.is_active !== undefined) {
      patch.isActive = body.is_active ? 1 : 0;
    }
    if (Object.keys(patch).length === 0) {
      sendSuccess(res, {
        id: current.id,
        field_name: current.fieldName,
        field_type: current.fieldType,
        applies_to: current.appliesTo,
        is_required: current.isRequired,
        is_active: current.isActive,
        created_at: current.createdAt,
      });
      return;
    }
    db.update(customFields).set(patch).where(eq(customFields.id, id)).run();
    const updated = db.select().from(customFields).where(eq(customFields.id, id)).get();
    if (!updated) {
      sendError(res, 500, "UPDATE_FAILED", "Could not reload custom field.");
      return;
    }
    const userId = req.auth?.sub ? Number.parseInt(req.auth.sub, 10) : null;
    insertAuditLog({
      userId: Number.isFinite(userId) ? userId : null,
      action: "CUSTOM_FIELD_UPDATED",
      entityType: "custom_field",
      entityId: id,
      oldValue: current,
      newValue: updated,
    });
    sendSuccess(res, {
      id: updated.id,
      field_name: updated.fieldName,
      field_type: updated.fieldType,
      applies_to: updated.appliesTo,
      is_required: updated.isRequired,
      is_active: updated.isActive,
      created_at: updated.createdAt,
    });
  } catch (e) {
    console.error("[custom-fields/update]", e);
    sendError(res, 500, "SERVER_ERROR", "Something went wrong. Please try again.");
  }
});

router.delete("/custom-fields/:id", (req, res) => {
  if (!checkPermission(req, res, "CAN_CONFIGURE_SETTINGS")) {
    return;
  }
  try {
    const id = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(id)) {
      sendError(res, 400, "INVALID_ID", "Invalid id.");
      return;
    }
    const db = getDb();
    const current = db.select().from(customFields).where(eq(customFields.id, id)).get();
    if (!current) {
      sendError(res, 404, "NOT_FOUND", "Custom field not found.");
      return;
    }
    db.delete(customFields).where(eq(customFields.id, id)).run();
    const userId = req.auth?.sub ? Number.parseInt(req.auth.sub, 10) : null;
    insertAuditLog({
      userId: Number.isFinite(userId) ? userId : null,
      action: "CUSTOM_FIELD_DELETED",
      entityType: "custom_field",
      entityId: id,
      oldValue: current,
      newValue: null,
    });
    sendSuccess(res, { ok: true });
  } catch (e) {
    console.error("[custom-fields/delete]", e);
    sendError(res, 500, "SERVER_ERROR", "Something went wrong. Please try again.");
  }
});

export const settingsRouter = router;
