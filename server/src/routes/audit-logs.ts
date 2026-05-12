import { Router } from "express";
import type { Request } from "express";
import { type SQL, and, desc, eq, inArray, like, or, sql } from "drizzle-orm";
import { getDb } from "../db";
import { auditLogs, users } from "../db/schema";
import { sendError, sendSuccess } from "../lib/api-response";
import { checkAnyPermission } from "../lib/permissions";
import { insertAuditLog } from "../lib/audit-log";

const router = Router();

const ACTION_CATEGORIES: Record<string, readonly string[]> = {
  SETTINGS: [
    "OUTLET_CONFIG_UPDATED",
    "TABLE_CREATED",
    "TABLE_UPDATED",
    "TABLE_DELETED",
    "TABLE_DISABLED",
    "LOYALTY_CONFIG_UPDATED",
    "LOYALTY_DEAL_CREATED",
    "LOYALTY_DEAL_UPDATED",
    "LOYALTY_DEAL_DELETED",
  ],
  STAFF: ["STAFF_CREATED", "STAFF_UPDATED", "STAFF_DEACTIVATED", "STAFF_REACTIVATED", "STAFF_PASSWORD_RESET"],
  ROLE: ["ROLE_CREATED", "ROLE_UPDATED", "ROLE_DELETED"],
  MENU: [
    "CATEGORY_CREATED",
    "CATEGORY_UPDATED",
    "CATEGORY_DISABLED",
    "CATEGORY_ENABLED",
    "CATEGORY_DELETED",
    "ITEM_CREATED",
    "ITEM_UPDATED",
    "ITEM_DISABLED",
    "ITEM_ENABLED",
    "ITEM_DELETED",
    "VARIANT_CREATED",
    "VARIANT_UPDATED",
    "VARIANT_PRICE_CHANGED",
    "VARIANT_DISABLED",
    "VARIANT_ENABLED",
    "VARIANT_DELETED",
    "MODIFIER_CREATED",
    "MODIFIER_UPDATED",
    "MODIFIER_DELETED",
    "BULK_AVAILABILITY_TOGGLE",
    "BULK_PRICE_UPDATE",
    "VARIANT_RECIPE_UPDATED",
    "MODIFIER_INGREDIENTS_UPDATED",
  ],
  ORDER: [
    "ORDER_CREATED",
    "ORDER_UPDATED",
    "ORDER_CANCELLED",
    "ORDER_STATUS_CHANGED",
    "CUSTOMER_CREATED",
    "CUSTOMER_UPDATED",
    "CUSTOMER_DELETED",
    // Sprint 24 (revision) — per-order loyalty actions during order taking.
    "LOYALTY_DEAL_APPLIED",
    "LOYALTY_DEAL_REMOVED",
  ],
  RECEIPT: [
    "RECEIPT_CREATED",
    "RECEIPT_GENERATED",
    "RECEIPT_VOIDED",
    "CONFLICT_RESOLVED",
    // Sprint 24 (revision) — loyalty events live alongside receipts since they're per-bill side effects.
    "LOYALTY_VOID_REVERSED",
  ],
  STOCK: [
    "STOCK_ADDED",
    "STOCK_WASTAGE_LOGGED",
    "INGREDIENT_CREATED",
    "INGREDIENT_UPDATED",
    "INGREDIENT_DELETED",
    "INGREDIENT_STRIPPED_FROM_MENUS",
    "STOCK_INWARD",
  ],
  BILLING: [
    "PAYMENT_MODE_CREATED",
    "PAYMENT_MODE_UPDATED",
    "PAYMENT_MODE_DELETED",
    "PAYMENT_MODES_REORDERED",
    "ADDITIONAL_CHARGE_CREATED",
    "ADDITIONAL_CHARGE_UPDATED",
    "ADDITIONAL_CHARGE_DELETED",
    "DISCOUNT_CREATED",
    "DISCOUNT_UPDATED",
    "DISCOUNT_DELETED",
    "COUPON_CREATED",
    "COUPON_UPDATED",
    "COUPON_DELETED",
  ],
  EXPORTS: [
    "ANALYTICS_EXPORTED_CSV",
    "ANALYTICS_EXPORTED_PDF",
    "RECEIPT_DOWNLOADED_PDF",
    "BANQUET_RECEIPT_DOWNLOADED_PDF",
  ],
};

const ALLOWED_EXPORT_ACTIONS = new Set<string>([
  "ANALYTICS_EXPORTED_CSV",
  "ANALYTICS_EXPORTED_PDF",
  "RECEIPT_DOWNLOADED_PDF",
  "BANQUET_RECEIPT_DOWNLOADED_PDF",
]);

const ALLOWED_EXPORT_ENTITY_TYPES = new Set<string>(["analytics", "receipt", "banquet_receipt"]);

const getUserId = (req: Request): number | null => {
  const raw = req.auth?.sub ? Number.parseInt(req.auth.sub, 10) : NaN;
  return Number.isFinite(raw) ? raw : null;
};

router.get("/", (req, res) => {
  if (!checkAnyPermission(req, res, ["CAN_CONFIGURE_SETTINGS", "CAN_VIEW_AUDIT_LOGS"])) {
    return;
  }
  try {
    const db = getDb();
    const searchRaw = typeof req.query.search === "string" ? req.query.search.trim() : "";
    const userIdRaw = req.query.user_id;
    const userIdFilter =
      userIdRaw === undefined || userIdRaw === "" || userIdRaw === "all"
        ? null
        : Number.parseInt(String(userIdRaw), 10);
    const categoryRaw = typeof req.query.action_category === "string" ? req.query.action_category.trim() : "";
    const dateFrom = typeof req.query.date_from === "string" ? req.query.date_from.trim() : "";
    const dateTo = typeof req.query.date_to === "string" ? req.query.date_to.trim() : "";
    const page = Math.max(1, Number.parseInt(String(req.query.page ?? "1"), 10) || 1);
    const limit = Math.min(100, Math.max(1, Number.parseInt(String(req.query.limit ?? "25"), 10) || 25));
    const offset = (page - 1) * limit;

    const conditions: SQL[] = [];

    if (searchRaw) {
      const pattern = `%${searchRaw}%`;
      const searchCond = or(like(auditLogs.action, pattern), like(auditLogs.entityType, pattern));
      if (searchCond) {
        conditions.push(searchCond);
      }
    }

    if (userIdFilter !== null && Number.isInteger(userIdFilter)) {
      conditions.push(eq(auditLogs.userId, userIdFilter));
    }

    if (categoryRaw && categoryRaw !== "ALL" && ACTION_CATEGORIES[categoryRaw]) {
      conditions.push(inArray(auditLogs.action, [...ACTION_CATEGORIES[categoryRaw]]));
    }

    const ymdRe = /^\d{4}-\d{2}-\d{2}$/;
    if (dateFrom && ymdRe.test(dateFrom)) {
      conditions.push(sql`date(${auditLogs.createdAt}) >= ${dateFrom}`);
    }
    if (dateTo && ymdRe.test(dateTo)) {
      conditions.push(sql`date(${auditLogs.createdAt}) <= ${dateTo}`);
    }

    const whereClause =
      conditions.length === 0 ? undefined : conditions.length === 1 ? conditions[0] : and(...conditions);

    const countRow = db
      .select({ count: sql<number>`count(*)` })
      .from(auditLogs)
      .where(whereClause)
      .get();
    const total = countRow?.count ?? 0;
    const totalPages = Math.max(1, Math.ceil(total / limit));

    const rows = db
      .select({
        id: auditLogs.id,
        userId: auditLogs.userId,
        userName: users.name,
        action: auditLogs.action,
        entityType: auditLogs.entityType,
        entityId: auditLogs.entityId,
        oldValue: auditLogs.oldValue,
        newValue: auditLogs.newValue,
        createdAt: auditLogs.createdAt,
      })
      .from(auditLogs)
      .leftJoin(users, eq(auditLogs.userId, users.id))
      .where(whereClause)
      .orderBy(desc(auditLogs.createdAt))
      .limit(limit)
      .offset(offset)
      .all();

    sendSuccess(res, {
      logs: rows.map((r) => ({
        id: r.id,
        userId: r.userId,
        userName: r.userName,
        action: r.action,
        entityType: r.entityType,
        entityId: r.entityId,
        oldValue: r.oldValue,
        newValue: r.newValue,
        createdAt: r.createdAt,
      })),
      total,
      page,
      limit,
      totalPages,
    });
  } catch (e) {
    console.error("[audit-logs]", e);
    sendError(res, 500, "SERVER_ERROR", "Something went wrong. Please try again.");
  }
});

router.post("/export-event", (req, res) => {
  if (!req.auth) {
    sendError(res, 401, "UNAUTHORIZED", "Authentication required.");
    return;
  }
  const body = (req.body ?? {}) as Record<string, unknown>;
  const action = typeof body.action === "string" ? body.action : "";
  const entityType = typeof body.entity_type === "string" ? body.entity_type : "";
  const newValue =
    body.new_value && typeof body.new_value === "object" ? (body.new_value as Record<string, unknown>) : {};
  const rawEntityId = body.entity_id;
  const entityId =
    typeof rawEntityId === "number" && Number.isInteger(rawEntityId) ? rawEntityId : null;

  if (!ALLOWED_EXPORT_ACTIONS.has(action)) {
    sendError(res, 400, "INVALID_ACTION", "Unknown export action.");
    return;
  }
  if (!ALLOWED_EXPORT_ENTITY_TYPES.has(entityType)) {
    sendError(res, 400, "INVALID_ENTITY_TYPE", "Unknown entity type.");
    return;
  }

  try {
    insertAuditLog({
      userId: getUserId(req),
      branchId: req.branch?.id ?? null,
      action,
      entityType,
      entityId,
      oldValue: null,
      newValue,
    });
    sendSuccess(res, { ok: true });
  } catch (e) {
    console.error("[audit-logs:export-event]", e);
    sendError(res, 500, "SERVER_ERROR", "Could not record export event.");
  }
});

export const auditLogsRouter = router;
