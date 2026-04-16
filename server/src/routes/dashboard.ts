import { Router } from "express";
import { and, asc, desc, eq, exists, gte, inArray, isNotNull, isNull, lte, ne, or, sql } from "drizzle-orm";
import { getDb } from "../db";
import {
  auditLogs,
  customers,
  ingredients,
  orderItems,
  orders,
  outletConfig,
  paymentModes,
  receipts,
  restaurantTables,
  users,
} from "../db/schema";
import { sendError, sendSuccess } from "../lib/api-response";
import { outletLocalDateString } from "../lib/outlet-time";
import { outletLocalDayEndMs, outletLocalDayStartMs } from "../lib/analytics-time";
import { checkPermission } from "../lib/permissions";

export const dashboardRouter = Router();

const addDaysYmd = (ymd: string, delta: number): string => {
  const d = new Date(`${ymd}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().slice(0, 10);
};

const monthStart = (ymd: string): string => `${ymd.slice(0, 8)}01`;

const parseRange = (tz: string, q: Record<string, unknown>): { from: string; to: string } => {
  const preset = typeof q.date === "string" ? q.date.trim().toLowerCase() : "today";
  const fromQ = typeof q.date_from === "string" && /^\d{4}-\d{2}-\d{2}$/.test(q.date_from) ? q.date_from : null;
  const toQ = typeof q.date_to === "string" && /^\d{4}-\d{2}-\d{2}$/.test(q.date_to) ? q.date_to : null;
  if (fromQ && toQ) {
    return { from: fromQ <= toQ ? fromQ : toQ, to: fromQ <= toQ ? toQ : fromQ };
  }
  const today = outletLocalDateString(tz);
  if (preset === "yesterday") {
    const y = addDaysYmd(today, -1);
    return { from: y, to: y };
  }
  if (preset === "this_month") {
    return { from: monthStart(today), to: today };
  }
  if (preset === "last_month") {
    const thisMonth = monthStart(today);
    const prevMonthEnd = addDaysYmd(thisMonth, -1);
    return { from: monthStart(prevMonthEnd), to: prevMonthEnd };
  }
  return { from: today, to: today };
};

dashboardRouter.get("/summary", (req, res) => {
  if (!checkPermission(req, res, "ACCESS_DASHBOARD")) {
    return;
  }
  try {
    const db = getDb();
    const outlet = db.select().from(outletConfig).limit(1).get();
    if (!outlet) {
      sendError(res, 500, "OUTLET_MISSING", "Outlet configuration is missing.");
      return;
    }
    const range = parseRange(outlet.timezone, req.query as Record<string, unknown>);
    const todayYmd = outletLocalDateString(outlet.timezone);
    const periodStartIso = new Date(outletLocalDayStartMs(outlet.timezone, range.from)).toISOString();
    const periodEndIso = new Date(outletLocalDayEndMs(outlet.timezone, range.to)).toISOString();
    const todayStartIso = new Date(outletLocalDayStartMs(outlet.timezone, todayYmd)).toISOString();
    const todayEndIso = new Date(outletLocalDayEndMs(outlet.timezone, todayYmd)).toISOString();

    const salesTodayRow = db
      .select({ v: sql<number>`coalesce(sum(${receipts.totalAmount}), 0)` })
      .from(receipts)
      .where(
        and(
          eq(receipts.branchId, outlet.branchId),
          ne(receipts.status, "VOID"),
          gte(receipts.billedAt, todayStartIso),
          lte(receipts.billedAt, todayEndIso)
        )
      )
      .get();
    const billsTodayRow = db
      .select({ c: sql<number>`count(*)` })
      .from(receipts)
      .where(
        and(
          eq(receipts.branchId, outlet.branchId),
          isNull(receipts.voidedAt),
          eq(receipts.paymentStatus, "PAID"),
          sql`substr(${receipts.billedAt}, 1, 10) = ${todayYmd}`
        )
      )
      .get();
    const totalSalesPeriodRow = db
      .select({ v: sql<number>`coalesce(sum(${receipts.totalAmount}), 0)` })
      .from(receipts)
      .where(
        and(
          eq(receipts.branchId, outlet.branchId),
          ne(receipts.status, "VOID"),
          gte(receipts.billedAt, periodStartIso),
          lte(receipts.billedAt, periodEndIso)
        )
      )
      .get();
    const salesToday = Number(salesTodayRow?.v ?? 0);
    const billsToday = Number(billsTodayRow?.c ?? 0);
    const totalSalesPeriod = Number(totalSalesPeriodRow?.v ?? 0);

    const modes = db
      .select()
      .from(paymentModes)
      .where(eq(paymentModes.isActive, 1))
      .orderBy(asc(paymentModes.sortOrder), asc(paymentModes.id))
      .all();
    const modeTotalsRows = db
      .select({
        paymentModeId: receipts.paymentModeId,
        amount: sql<number>`coalesce(sum(${receipts.totalAmount}), 0)`,
      })
      .from(receipts)
      .where(
        and(
          eq(receipts.branchId, outlet.branchId),
          ne(receipts.status, "VOID"),
          gte(receipts.billedAt, periodStartIso),
          lte(receipts.billedAt, periodEndIso)
        )
      )
      .groupBy(receipts.paymentModeId)
      .all();
    const modeTotals = new Map<number, number>();
    let other = 0;
    for (const row of modeTotalsRows) {
      const amount = Number(row.amount ?? 0);
      if (row.paymentModeId == null) {
        other += amount;
        continue;
      }
      modeTotals.set(row.paymentModeId, amount);
    }
    const paymentBreakdown = modes.map((m) => ({
      mode_id: m.id,
      mode_name: m.name,
      total_amount: modeTotals.get(m.id) ?? 0,
    }));
    const knownModeIds = new Set(modes.map((m) => m.id));
    for (const row of modeTotalsRows) {
      if (row.paymentModeId != null && !knownModeIds.has(row.paymentModeId)) {
        other += Number(row.amount ?? 0);
      }
    }
    if (other > 0) {
      paymentBreakdown.push({ mode_id: -1, mode_name: "Other", total_amount: other });
    }

    const newCustomersToday = db
      .select({ c: sql<number>`count(*)` })
      .from(customers)
      .where(
        and(
          eq(customers.visitCount, 1),
          sql`substr(${customers.createdAt},1,10) = ${todayYmd}`
        )
      )
      .get();

    const recent = db
      .select({
        id: auditLogs.id,
        action: auditLogs.action,
        entityType: auditLogs.entityType,
        entityId: auditLogs.entityId,
        createdAt: auditLogs.createdAt,
        userName: users.name,
      })
      .from(auditLogs)
      .leftJoin(users, eq(auditLogs.userId, users.id))
      .orderBy(desc(auditLogs.createdAt), desc(auditLogs.id))
      .limit(5)
      .all()
      .map((r) => ({
        id: r.id,
        action: r.action,
        entity_type: r.entityType,
        entity_id: r.entityId,
        created_at: r.createdAt,
        user_name: r.userName ?? "System",
      }));

    const liveOrders = db
      .select({
        id: orders.id,
        tableId: orders.tableId,
        status: orders.status,
        createdAt: orders.createdAt,
        receiptPaymentStatus: receipts.paymentStatus,
      })
      .from(orders)
      .leftJoin(receipts, and(eq(receipts.orderId, orders.id), isNull(receipts.voidedAt)))
      .where(
        and(
          eq(orders.branchId, outlet.branchId),
          eq(orders.serviceDate, todayYmd),
          inArray(orders.status, ["PENDING", "IN_PROCESS", "COMPLETED", "BILLED"]),
          exists(
            db
              .select({ id: orderItems.id })
              .from(orderItems)
              .where(and(eq(orderItems.orderId, orders.id), eq(orderItems.isCancelled, 0)))
          ),
          or(ne(orders.status, "BILLED"), and(isNotNull(receipts.id), ne(receipts.paymentStatus, "PAID")))
        )
      )
      .all();
    const tableStatuses = db
      .select()
      .from(restaurantTables)
      .where(eq(restaurantTables.isActive, 1))
      .orderBy(asc(restaurantTables.name))
      .all()
      .map((t) => {
        const tableOrders = liveOrders.filter((o) => o.tableId === t.id);
        const hasKitchen = tableOrders.some((o) => o.status === "PENDING" || o.status === "IN_PROCESS");
        const hasBillingPending = tableOrders.some((o) => o.status === "COMPLETED" || o.status === "BILLED");
        const status = tableOrders.length === 0 ? "FREE" : hasKitchen ? "OCCUPIED" : hasBillingPending ? "BILLING_PENDING" : "OCCUPIED";
        const oldest = tableOrders
          .map((o) => o.createdAt)
          .sort()[0];
        return {
          table_id: t.id,
          table_name: t.name,
          status,
          occupied_since: oldest ?? null,
        };
      });

    const lowStockAlertCount = db
      .select({ c: sql<number>`count(*)` })
      .from(ingredients)
      .where(and(eq(ingredients.isActive, 1), sql`${ingredients.currentStock} <= ${ingredients.lowStockThreshold}`))
      .get();

    const todayBookingsRow = db
      .select({ c: sql<number>`count(*)` })
      .from(orders)
      .where(and(eq(orders.branchId, outlet.branchId), gte(orders.createdAt, todayStartIso), lte(orders.createdAt, todayEndIso)))
      .get();
    const todayBookings = Number(todayBookingsRow?.c ?? 0);

    sendSuccess(res, {
      sales_today: salesToday,
      bills_today: billsToday,
      new_customers_today: Number(newCustomersToday?.c ?? 0),
      payment_breakdown: paymentBreakdown,
      total_sales_period: totalSalesPeriod,
      today_bookings: todayBookings,
      recent_activity: recent,
      table_statuses: tableStatuses,
      live_order_count: liveOrders.length,
      low_stock_alert_count: Number(lowStockAlertCount?.c ?? 0),
      period: { from: range.from, to: range.to },
    });
  } catch (e) {
    console.error("[dashboard/summary]", e);
    sendError(res, 500, "SERVER_ERROR", "Something went wrong. Please try again.");
  }
});
