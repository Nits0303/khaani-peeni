import { Router } from "express";
import { asc, eq } from "drizzle-orm";
import { getDb } from "../db";
import { outletConfig } from "../db/schema";
import { insertAuditLog } from "../lib/audit-log";
import { toDisplayName } from "../lib/display-name";
import { sendError, sendSuccess } from "../lib/api-response";
import { checkPermission } from "../lib/permissions";
import { attachBillingSettingsRoutes } from "./settings-billing";
import { attachLoyaltyConfigRoutes } from "./settings-loyalty-v2";
import { attachNotificationSettingsRoutes } from "./settings-notifications";

const router = Router();

attachBillingSettingsRoutes(router);
attachLoyaltyConfigRoutes(router);
attachNotificationSettingsRoutes(router);

const BUSINESS_TYPES = new Set(["DINE_IN", "QSR", "CLOUD_KITCHEN"]);
const TAX_MODES = new Set(["EXCLUSIVE", "INCLUSIVE"]);
const TAX_CALC_MODES = new Set(["ON_DISCOUNTED", "ON_ORIGINAL"]);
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

export const settingsRouter = router;
