import type { Request, Response } from "express";
import { eq } from "drizzle-orm";
import { getDb, getSqlite } from "../db";
import { outletConfig, roles, users } from "../db/schema";
import { sendError, sendSuccess } from "../lib/api-response";
import { orderTotalPaise } from "../lib/order-totals";
import { checkPermission } from "../lib/permissions";
import { outletLocalDateString } from "../lib/outlet-time";

const getUserId = (req: Request): number | null => {
  const raw = req.auth?.sub ? Number.parseInt(req.auth.sub, 10) : NaN;
  return Number.isFinite(raw) ? raw : null;
};

const roleNameForUser = (userId: number): string | null => {
  const db = getDb();
  const row = db
    .select({ name: roles.name })
    .from(users)
    .innerJoin(roles, eq(users.roleId, roles.id))
    .where(eq(users.id, userId))
    .get();
  return row?.name ?? null;
};

const serviceDateBounds = (outletTz: string, preset: string): { from: string; to: string } | null => {
  const today = outletLocalDateString(outletTz);
  const [y, m, d] = today.split("-").map((x) => Number.parseInt(x, 10));
  if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(d)) {
    return null;
  }
  if (preset === "today") {
    return { from: today, to: today };
  }
  if (preset === "last_7_days") {
    const start = new Date(Date.UTC(y, m - 1, d));
    start.setUTCDate(start.getUTCDate() - 6);
    const from = start.toISOString().slice(0, 10);
    return { from, to: today };
  }
  if (preset === "current_month") {
    const from = `${y}-${String(m).padStart(2, "0")}-01`;
    return { from, to: today };
  }
  if (preset === "previous_month") {
    const pm = m === 1 ? 12 : m - 1;
    const py = m === 1 ? y - 1 : y;
    const lastDay = new Date(Date.UTC(py, pm, 0)).getUTCDate();
    const from = `${py}-${String(pm).padStart(2, "0")}-01`;
    const to = `${py}-${String(pm).padStart(2, "0")}-${String(lastDay).padStart(2, "0")}`;
    return { from, to };
  }
  return null;
};

const effectiveStatusCase = `(
  CASE
    WHEN o.status = 'CANCELLED' THEN 'CANCELLED'
    WHEN EXISTS (
      SELECT 1 FROM receipts r
      WHERE r.order_id = o.id AND r.voided_at IS NULL
    ) THEN 'BILLED'
    ELSE o.status
  END
)`;

/**
 * GET /api/orders?history=1 — paginated history with filters (Sprint 11).
 */
export const handleOrdersHistoryGet = (req: Request, res: Response): void => {
  if (!checkPermission(req, res, "ACCESS_ORDERS")) {
    return;
  }
  const perms = req.auth?.permissions ?? [];
  const isKitchenOnly = !perms.includes("CAN_CREATE_ORDER") && !perms.includes("CAN_SEND_KOT");
  if (isKitchenOnly) {
    sendError(res, 403, "FORBIDDEN", "History is not available for this role.");
    return;
  }

  const userId = getUserId(req);
  if (userId === null) {
    sendError(res, 401, "AUTH_REQUIRED", "Invalid session.");
    return;
  }

  const roleName = roleNameForUser(userId) ?? "";
  const isAdmin = roleName === "Admin";
  const maxRangeDays = isAdmin ? 365 : 31;

  const outlet = getDb().select().from(outletConfig).limit(1).get();
  const activeBranch = req.branch;
  if (!outlet) {
    sendError(res, 500, "OUTLET_MISSING", "Outlet configuration is missing.");
    return;
  }

  const db = getDb();
  const sqlite = getSqlite();
  if (!activeBranch) {
    sendError(res, 400, "BRANCH_CONTEXT_REQUIRED", "Select a branch to access this module.");
    return;
  }
  const branchId = activeBranch.id;
  const tz = outlet.timezone ?? "UTC";

  const searchRaw = typeof req.query.search === "string" ? req.query.search.trim() : "";
  const timePreset = typeof req.query.time_preset === "string" ? req.query.time_preset.trim() : "today";
  const dateFromQ = typeof req.query.date_from === "string" ? req.query.date_from.trim() : "";
  const dateToQ = typeof req.query.date_to === "string" ? req.query.date_to.trim() : "";
  const orderTypeQ = typeof req.query.order_type === "string" ? req.query.order_type.trim().toUpperCase() : "";
  const partyPreset = typeof req.query.party_preset === "string" ? req.query.party_preset.trim() : "any";
  const statusParam = typeof req.query.status === "string" ? req.query.status.trim() : "";
  const pastHourAddon = req.query.past_hour === "1" || req.query.past_hour === "true";
  const segmentRaw = typeof req.query.segment === "string" ? req.query.segment.trim().toLowerCase() : "";
  const segment: "active" | "past" | "" =
    segmentRaw === "active" || segmentRaw === "past" ? segmentRaw : "";

  const page = Math.max(1, Number.parseInt(String(req.query.page ?? "1"), 10) || 1);
  const limit = Math.min(100, Math.max(1, Number.parseInt(String(req.query.limit ?? "25"), 10) || 25));
  const offset = (page - 1) * limit;

  const isPastHourPreset = timePreset === "past_hour";
  let serviceFrom = "";
  let serviceTo = "";

  if (timePreset === "custom") {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateFromQ) || !/^\d{4}-\d{2}-\d{2}$/.test(dateToQ)) {
      sendError(res, 400, "INVALID_RANGE", "date_from and date_to must be YYYY-MM-DD for custom range.");
      return;
    }
    if (dateFromQ > dateToQ) {
      sendError(res, 400, "INVALID_RANGE", "date_from must be on or before date_to.");
      return;
    }
    const df = new Date(`${dateFromQ}T00:00:00Z`);
    const dt = new Date(`${dateToQ}T00:00:00Z`);
    const diffDays = Math.ceil((dt.getTime() - df.getTime()) / 86400000) + 1;
    if (diffDays > maxRangeDays) {
      sendError(res, 400, "RANGE_TOO_WIDE", `Date range cannot exceed ${maxRangeDays} days for your role.`);
      return;
    }
    serviceFrom = dateFromQ;
    serviceTo = dateToQ;
  } else if (!isPastHourPreset) {
    const bounds = serviceDateBounds(tz, timePreset);
    if (!bounds) {
      sendError(res, 400, "INVALID_PRESET", "Invalid time preset.");
      return;
    }
    serviceFrom = bounds.from;
    serviceTo = bounds.to;
    const df = new Date(`${serviceFrom}T00:00:00Z`);
    const dt = new Date(`${serviceTo}T00:00:00Z`);
    const diffDays = Math.ceil((dt.getTime() - df.getTime()) / 86400000) + 1;
    if (diffDays > maxRangeDays) {
      sendError(res, 400, "RANGE_TOO_WIDE", `Date range cannot exceed ${maxRangeDays} days for your role.`);
      return;
    }
  }

  const statusFilters = statusParam
    ? statusParam
        .split(",")
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean)
    : [];

  const whereParts: string[] = ["o.branch_id = ?"];
  const params: unknown[] = [branchId];

  const useServiceDate = !isPastHourPreset;
  if (useServiceDate) {
    whereParts.push("o.service_date >= ? AND o.service_date <= ?");
    params.push(serviceFrom, serviceTo);
  }

  if (pastHourAddon || isPastHourPreset) {
    whereParts.push("o.created_at >= datetime('now', '-1 hour')");
  }

  if (roleName === "Waiter") {
    whereParts.push("o.created_by = ?");
    params.push(userId);
  }

  if (orderTypeQ && ["DINE_IN", "TAKEAWAY", "DELIVERY"].includes(orderTypeQ)) {
    whereParts.push("o.order_type = ?");
    params.push(orderTypeQ);
  }

  const partyDisabled = orderTypeQ === "TAKEAWAY" || orderTypeQ === "DELIVERY";
  if (!partyDisabled && partyPreset !== "any") {
    if (partyPreset === "p1_2") {
      whereParts.push(
        "(o.order_type != 'DINE_IN' OR EXISTS (SELECT 1 FROM restaurant_tables t WHERE t.id = o.table_id AND t.seats >= 1 AND t.seats <= 2))"
      );
    } else if (partyPreset === "p3_5") {
      whereParts.push(
        "(o.order_type != 'DINE_IN' OR EXISTS (SELECT 1 FROM restaurant_tables t WHERE t.id = o.table_id AND t.seats >= 3 AND t.seats <= 5))"
      );
    } else if (partyPreset === "p6_10") {
      whereParts.push(
        "(o.order_type != 'DINE_IN' OR EXISTS (SELECT 1 FROM restaurant_tables t WHERE t.id = o.table_id AND t.seats >= 6 AND t.seats <= 10))"
      );
    } else if (partyPreset === "p10p") {
      whereParts.push(
        "(o.order_type != 'DINE_IN' OR EXISTS (SELECT 1 FROM restaurant_tables t WHERE t.id = o.table_id AND t.seats > 10))"
      );
    }
  }

  if (statusFilters.length > 0) {
    const ph = statusFilters.map(() => "?").join(", ");
    whereParts.push(`${effectiveStatusCase} IN (${ph})`);
    params.push(...statusFilters);
  }

  // Sprint 28b — split active vs past so the History view can present two tables.
  // Active = the order is still progressing (no bill, not cancelled).
  // Past   = the order is finalized (BILLED or CANCELLED).
  if (segment === "active") {
    whereParts.push(`${effectiveStatusCase} IN ('PENDING', 'IN_PROCESS', 'COMPLETED')`);
  } else if (segment === "past") {
    whereParts.push(`${effectiveStatusCase} IN ('BILLED', 'CANCELLED')`);
  }

  if (searchRaw.length > 0) {
    const term = `%${searchRaw}%`;
    whereParts.push(`(
      CAST(o.id AS TEXT) LIKE ?
      OR o.customer_name LIKE ?
      OR EXISTS (SELECT 1 FROM restaurant_tables t WHERE t.id = o.table_id AND t.name LIKE ?)
      OR EXISTS (SELECT 1 FROM users u WHERE u.id = o.created_by AND u.name LIKE ?)
    )`);
    params.push(term, term, term, term);
  }

  // Bare PENDING shells (customer captured, no items/KOT yet) are not real orders for history.
  whereParts.push(`(
    EXISTS (
      SELECT 1 FROM order_items oi
      WHERE oi.order_id = o.id AND oi.is_cancelled = 0
    )
    OR EXISTS (
      SELECT 1 FROM kot_batches kb
      WHERE kb.order_id = o.id
    )
  )`);

  const whereSql = whereParts.join(" AND ");

  const countSql = `SELECT COUNT(*) AS c FROM orders o WHERE ${whereSql}`;
  const countRow = sqlite.prepare(countSql).get(...params) as { c: number };
  const totalCount = Number(countRow?.c ?? 0);
  const totalPages = Math.max(1, Math.ceil(totalCount / limit));

  const listSql = `
    SELECT
      o.id,
      o.order_type,
      o.status AS db_status,
      o.table_id,
      o.customer_name,
      o.customer_phone,
      o.created_at,
      o.completed_at,
      o.cancelled_at,
      o.created_by,
      t.name AS table_name,
      creator.name AS created_by_name,
      r.id AS receipt_id,
      r.total_amount AS receipt_total_paise,
      r.billed_at,
      ${effectiveStatusCase} AS display_status
    FROM orders o
    LEFT JOIN restaurant_tables t ON t.id = o.table_id
    LEFT JOIN users creator ON creator.id = o.created_by
    LEFT JOIN receipts r ON r.order_id = o.id AND r.voided_at IS NULL
    WHERE ${whereSql}
    ORDER BY o.created_at DESC
    LIMIT ? OFFSET ?
  `;

  const listParams = [...params, limit, offset];
  const rows = sqlite.prepare(listSql).all(...listParams) as Record<string, unknown>[];

  const ordersOut = rows.map((row) => {
    const id = row.id as number;
    const displayStatus = String(row.display_status ?? "");
    const dbStatus = String(row.db_status ?? "");
    const receiptId = row.receipt_id != null ? Number(row.receipt_id) : null;
    const subtotal = orderTotalPaise(db, id);
    const totalPaise = receiptId != null && row.receipt_total_paise != null ? Number(row.receipt_total_paise) : subtotal;

    return {
      id,
      order_type: row.order_type,
      status: displayStatus,
      db_status: dbStatus,
      table_id: row.table_id,
      table_name: row.table_name ?? null,
      customer_name: row.customer_name ?? null,
      customer_phone: row.customer_phone ?? null,
      created_at: row.created_at,
      completed_at: row.completed_at ?? null,
      cancelled_at: row.cancelled_at ?? null,
      billed_at: row.billed_at ?? null,
      created_by: row.created_by,
      created_by_name: row.created_by_name ?? null,
      receipt_id: receiptId,
      total_paise: totalPaise,
      subtotal_paise: subtotal,
    };
  });

  sendSuccess(res, {
    orders: ordersOut,
    total_count: totalCount,
    total_pages: totalPages,
    page,
    limit,
  });
};
