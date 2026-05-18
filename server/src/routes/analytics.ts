import type { Request, Response } from "express";
import { Router } from "express";
import { and, asc, desc, eq, gte, gt, inArray, isNotNull, lte, ne, or, sql, type SQL } from "drizzle-orm";
import type { SQLiteColumn } from "drizzle-orm/sqlite-core";
import { getDb } from "../db";
import {
  banquets,
  banquetBookings,
  banquetReceipts,
  ingredients,
  orderItems,
  orders,
  outletConfig,
  paymentModes,
  receipts,
  stockLedger,
  users,
} from "../db/schema";
import { sendError, sendSuccess } from "../lib/api-response";
import {
  ANALYTICS_CACHE_TTL_MS,
  analyticsCacheGet,
  analyticsCacheSet,
  invalidateAnalyticsCache,
} from "../lib/analytics-cache";
import {
  bucketLabelForWeekKey,
  formatSqliteUtcComparator,
  isoWeekKeyFromYmd,
  outletHour0to23,
  outletLocalDayEndMs,
  outletLocalDayStartMs,
  parseSqliteUtcMs,
  rangeInclusiveDays,
} from "../lib/analytics-time";
import { expirePastUpcomingBanquetBookings } from "../lib/expire-banquet-bookings";
import { outletLocalDateString } from "../lib/outlet-time";
import { checkPermission } from "../lib/permissions";
import { receiptBilledAtLexUtc } from "../lib/receipt-billed-at-lex";

type OrderTypeF = "ALL" | "DINE_IN" | "TAKEAWAY" | "DELIVERY";
type PayF = "ALL" | "PAID" | "NOT_PAID";

type Parsed = {
  dateFrom: string;
  dateTo: string;
  orderType: OrderTypeF;
  paymentStatus: PayF;
};

const MS_4H = 4 * 60 * 60 * 1000;

const parseYmd = (raw: unknown): string | null => {
  if (typeof raw !== "string") {
    return null;
  }
  const s = raw.trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
};

const parseFilters = (req: Request): Parsed | null => {
  const dateFrom = parseYmd(req.query.date_from);
  const dateTo = parseYmd(req.query.date_to);
  if (!dateFrom || !dateTo) {
    return null;
  }
  if (dateFrom > dateTo) {
    return null;
  }
  const days = rangeInclusiveDays(dateFrom, dateTo).length;
  if (days > 366) {
    return null;
  }
  const otRaw = typeof req.query.order_type === "string" ? req.query.order_type.trim().toUpperCase() : "ALL";
  const orderType: OrderTypeF =
    otRaw === "DINE_IN" || otRaw === "TAKEAWAY" || otRaw === "DELIVERY" ? (otRaw as OrderTypeF) : "ALL";
  const psRaw =
    typeof req.query.payment_status === "string" ? req.query.payment_status.trim().toUpperCase() : "ALL";
  const paymentStatus: PayF = psRaw === "PAID" || psRaw === "NOT_PAID" ? (psRaw as PayF) : "ALL";
  return { dateFrom, dateTo, orderType, paymentStatus };
};

const cacheKeyMain = (branchId: string, p: Parsed, segment: string): string =>
  `${branchId}_${p.dateFrom}_${p.dateTo}_${p.orderType}_${p.paymentStatus}_${segment}`;

const cacheKeyInv = (branchId: string, dateFrom: string, dateTo: string): string =>
  `${branchId}_${dateFrom}_${dateTo}_INV`;

const cacheKeyBanquetTrends = (branchId: string, dateFrom: string, dateTo: string): string =>
  `${branchId}_${dateFrom}_${dateTo}_BANQ_TRENDS`;

const wantRefresh = (req: Request): boolean => {
  const r = req.query.refresh;
  return r === "1" || r === "true" || r === "yes";
};

const getOutlet = () => {
  const db = getDb();
  return db.select().from(outletConfig).limit(1).get();
};

/**
 * Some legacy / mis-typed inserts wrote `branch_id` as `"1.0"` (REAL coerced to TEXT)
 * even though the canonical value is `"1"`. Use trimmed-trailing-".0" comparison so
 * analytics rows never silently disappear when the DB has both forms.
 */
const branchEqLex = (col: SQLiteColumn, branchId: string): SQL<unknown> => {
  const norm = String(branchId).replace(/\.0$/, "").trim();
  return sql`(${col} = ${norm} OR ${col} = ${`${norm}.0`})`;
};

const receiptSalesJoinWhere = (
  branchId: string,
  startIso: string,
  endIso: string,
  f: Parsed,
  extra?: ReturnType<typeof and>
) => {
  const parts = [
    branchEqLex(receipts.branchId, branchId),
    ne(receipts.status, "VOID"),
    gte(receiptBilledAtLexUtc(receipts.billedAt), startIso),
    lte(receiptBilledAtLexUtc(receipts.billedAt), endIso),
    branchEqLex(orders.branchId, branchId),
  ];
  if (f.orderType !== "ALL") {
    parts.push(eq(orders.orderType, f.orderType));
  }
  if (f.paymentStatus === "PAID") {
    parts.push(eq(receipts.paymentStatus, "PAID"));
  }
  if (f.paymentStatus === "NOT_PAID") {
    parts.push(eq(receipts.paymentStatus, "NOT_PAID"));
  }
  if (extra) {
    parts.push(extra);
  }
  return and(...parts);
};

/**
 * For order-list aggregations: we count an order as "real" only if it has at least
 * one persisted (non-cancelled) line. PENDING orders that were started and abandoned
 * with no items are invisible to the user in the orders list, so they shouldn't
 * inflate Total Orders / Order Volume / Distribution / Peak Hours either.
 */
const ordersHasPersistedLineSql = sql`EXISTS (
  SELECT 1
  FROM ${orderItems}
  WHERE ${orderItems.orderId} = ${orders.id}
    AND ${orderItems.isCancelled} = 0
)`;

/**
 * When daily granularity, ensure the chart axis covers at least 5 calendar days
 * ending at `dateTo`. The frontend visually pads to a 5-day window for readability,
 * so the backend must populate trend data over the same window or padded days
 * silently render as 0 even when they actually had revenue / orders.
 */
const chartAxisRange = (dateFrom: string, dateTo: string, weekMode: boolean): { from: string; to: string } => {
  if (weekMode) {
    return { from: dateFrom, to: dateTo };
  }
  const span = rangeInclusiveDays(dateFrom, dateTo).length;
  if (span >= 5) {
    return { from: dateFrom, to: dateTo };
  }
  // Walk back 4 days from dateTo (inclusive end) to give a 5-day floor.
  const [y, m, d] = dateTo.split("-").map((x) => Number.parseInt(x, 10));
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() - 4);
  const padded = dt.toISOString().slice(0, 10);
  return { from: padded < dateFrom ? padded : dateFrom, to: dateTo };
};

const reopenedPredicate = or(
  gt(receipts.version, 1),
  isNotNull(receipts.reopenedAt),
  eq(receipts.status, "REOPENED")
);

const useWeekBuckets = (dateFrom: string, dateTo: string): boolean =>
  rangeInclusiveDays(dateFrom, dateTo).length > 31;

const bucketForReceipt = (tz: string, billedAt: string, weekMode: boolean): string => {
  const ms = parseSqliteUtcMs(billedAt);
  const ymd = outletLocalDateString(tz, Number.isFinite(ms) ? new Date(ms) : new Date(billedAt));
  return weekMode ? isoWeekKeyFromYmd(ymd) : ymd;
};

const bucketForInstant = (tz: string, iso: string, weekMode: boolean): string => {
  const ms = parseSqliteUtcMs(iso);
  const ymd = outletLocalDateString(tz, Number.isFinite(ms) ? new Date(ms) : new Date(iso));
  return weekMode ? isoWeekKeyFromYmd(ymd) : ymd;
};

const fillTrend = (
  keys: string[],
  map: Map<string, number>,
  weekMode: boolean
): { bucket: string; label: string; value: number }[] =>
  keys.map((k) => ({
    bucket: k,
    label: weekMode ? bucketLabelForWeekKey(k) : k,
    value: map.get(k) ?? 0,
  }));

const allWeekKeysBetween = (tz: string, fromYmd: string, toYmd: string): string[] => {
  const seen = new Set<string>();
  for (const ymd of rangeInclusiveDays(fromYmd, toYmd)) {
    const start = outletLocalDayStartMs(tz, ymd);
    seen.add(isoWeekKeyFromYmd(outletLocalDateString(tz, new Date(start))));
  }
  return [...seen].sort();
};

const serveCached = (res: Response, key: string): boolean => {
  const hit = analyticsCacheGet(key);
  if (!hit) {
    return false;
  }
  if (Date.now() - hit.computedAtMs >= ANALYTICS_CACHE_TTL_MS) {
    return false;
  }
  sendSuccess(res, { ...(hit.payload as object), computed_at: new Date(hit.computedAtMs).toISOString() });
  return true;
};

const buildOverview = (branchId: string, startIso: string, endIso: string, _tz: string, f: Parsed) => {
  const db = getDb();

  const totalSalesRow = db
    .select({ v: sql<number>`coalesce(sum(${receipts.totalAmount}), 0)` })
    .from(receipts)
    .innerJoin(orders, eq(receipts.orderId, orders.id))
    .where(receiptSalesJoinWhere(branchId, startIso, endIso, f))
    .get();
  const totalSalesPaise = Number(totalSalesRow?.v ?? 0);

  const totalOrdersRow = db
    .select({ c: sql<number>`count(*)` })
    .from(orders)
    .where(
      and(
        branchEqLex(orders.branchId, branchId),
        inArray(orders.status, ["PENDING", "IN_PROCESS", "COMPLETED", "BILLED"]),
        gte(orders.createdAt, startIso),
        lte(orders.createdAt, endIso),
        ordersHasPersistedLineSql,
        f.orderType === "ALL" ? undefined : eq(orders.orderType, f.orderType)
      )
    )
    .get();
  const totalOrders = Number(totalOrdersRow?.c ?? 0);

  const payBase = receiptSalesJoinWhere(branchId, startIso, endIso, { ...f, paymentStatus: "ALL" });
  const paidRow = db
    .select({ c: sql<number>`count(*)` })
    .from(receipts)
    .innerJoin(orders, eq(receipts.orderId, orders.id))
    .where(and(payBase, eq(receipts.paymentStatus, "PAID")))
    .get();
  const unpaidRow = db
    .select({ c: sql<number>`count(*)` })
    .from(receipts)
    .innerJoin(orders, eq(receipts.orderId, orders.id))
    .where(and(payBase, eq(receipts.paymentStatus, "NOT_PAID")))
    .get();
  const paidCount = Number(paidRow?.c ?? 0);
  const unpaidCount = Number(unpaidRow?.c ?? 0);
  const denom = paidCount + unpaidCount;
  const paymentRatePercent = denom > 0 ? Math.round((paidCount / denom) * 1000) / 10 : 0;

  const reopenedRow = db
    .select({ c: sql<number>`count(*)` })
    .from(receipts)
    .innerJoin(orders, eq(receipts.orderId, orders.id))
    .where(and(receiptSalesJoinWhere(branchId, startIso, endIso, f), reopenedPredicate))
    .get();
  const reopenedCount = Number(reopenedRow?.c ?? 0);

  const voidParts: SQL<unknown>[] = [
    branchEqLex(receipts.branchId, branchId),
    eq(receipts.status, "VOID"),
    isNotNull(receipts.voidedAt),
    gte(receipts.voidedAt, startIso),
    lte(receipts.voidedAt, endIso),
    branchEqLex(orders.branchId, branchId),
  ];
  if (f.orderType !== "ALL") {
    voidParts.push(eq(orders.orderType, f.orderType));
  }
  const voidRow = db
    .select({ c: sql<number>`count(*)` })
    .from(receipts)
    .innerJoin(orders, eq(receipts.orderId, orders.id))
    .where(and(...voidParts))
    .get();
  const voidedCount = Number(voidRow?.c ?? 0);

  // AOV is the average bill value, so divide by the number of receipts produced (paid +
  // unpaid) — not the broader `total_orders`, which counts in-progress orders that
  // never produced a receipt and would skew the average down.
  const receiptCount = paidCount + unpaidCount;
  const aovPaise = receiptCount > 0 ? Math.round(totalSalesPaise / receiptCount) : 0;

  return {
    total_sales_paise: totalSalesPaise,
    total_orders: totalOrders,
    average_order_value_paise: aovPaise,
    paid_count: paidCount,
    unpaid_count: unpaidCount,
    payment_rate_percent: paymentRatePercent,
    reopened_receipts_count: reopenedCount,
    voided_receipts_count: voidedCount,
  };
};

const buildSales = (
  branchId: string,
  startIso: string,
  endIso: string,
  tz: string,
  f: Parsed,
  axis: { fromYmd: string; toYmd: string; startIso: string; endIso: string }
) => {
  const db = getDb();
  const weekMode = useWeekBuckets(f.dateFrom, f.dateTo);

  // Trend queries use the (possibly padded) axis range so the chart's visual window
  // shows real data on every day, not silent zeros for days outside the user filter.
  const recRows = db
    .select({
      billedAt: receipts.billedAt,
      total: receipts.totalAmount,
      createdAt: orders.createdAt,
    })
    .from(receipts)
    .innerJoin(orders, eq(receipts.orderId, orders.id))
    .where(receiptSalesJoinWhere(branchId, axis.startIso, axis.endIso, f))
    .all();

  const outletRows = db
    .select({
      billedAt: receipts.billedAt,
      total: receipts.totalAmount,
      orderType: orders.orderType,
    })
    .from(receipts)
    .innerJoin(orders, eq(receipts.orderId, orders.id))
    .where(receiptSalesJoinWhere(branchId, axis.startIso, axis.endIso, { ...f, orderType: "ALL" }))
    .all();

  const revMap = new Map<string, number>();
  for (const r of recRows) {
    const bk = bucketForReceipt(tz, r.billedAt, weekMode);
    revMap.set(bk, (revMap.get(bk) ?? 0) + r.total);
  }

  const outletSalesMap = new Map<
    string,
    { total: number; dineIn: number; takeaway: number; delivery: number }
  >();
  for (const r of outletRows) {
    const bk = bucketForReceipt(tz, r.billedAt, weekMode);
    const current = outletSalesMap.get(bk) ?? { total: 0, dineIn: 0, takeaway: 0, delivery: 0 };
    current.total += r.total;
    if (r.orderType === "DINE_IN") {
      current.dineIn += r.total;
    } else if (r.orderType === "TAKEAWAY") {
      current.takeaway += r.total;
    } else if (r.orderType === "DELIVERY") {
      current.delivery += r.total;
    }
    outletSalesMap.set(bk, current);
  }

  // Order Volume mirrors Revenue Trend: both come from the same non-void receipts set
  // bucketed by `billedAt`, so a day with zero revenue can never show phantom orders.
  // (Previously this counted PENDING/IN_PROCESS orders straight from the orders table,
  // which produced "1 order, 0 revenue" days when an order was still mid-flight or its
  // receipt had been voided — inconsistent with the revenue chart sitting just above.)
  const volMap2 = new Map<string, number>();
  for (const r of recRows) {
    const bk = bucketForReceipt(tz, r.billedAt, weekMode);
    volMap2.set(bk, (volMap2.get(bk) ?? 0) + 1);
  }

  const axisKeys = weekMode
    ? allWeekKeysBetween(tz, f.dateFrom, f.dateTo)
    : rangeInclusiveDays(axis.fromYmd, axis.toYmd);

  const revenue_trend = fillTrend(axisKeys, revMap, weekMode).map((x) => ({
    bucket: x.bucket,
    label: x.label,
    revenue_paise: x.value,
  }));
  const outlet_sales_trend = axisKeys.map((k) => {
    const row = outletSalesMap.get(k) ?? { total: 0, dineIn: 0, takeaway: 0, delivery: 0 };
    return {
      bucket: k,
      label: weekMode ? bucketLabelForWeekKey(k) : k,
      total_sales_paise: row.total,
      dine_in_paise: row.dineIn,
      takeaway_paise: row.takeaway,
      delivery_paise: row.delivery,
    };
  });
  const order_volume_trend = fillTrend(axisKeys, volMap2, weekMode).map((x) => ({
    bucket: x.bucket,
    label: x.label,
    order_count: x.value,
  }));

  // Distribution stays scoped to the user-selected range (it's a KPI, not a chart).
  const distRows = db
    .select({
      t: orders.orderType,
      c: sql<number>`count(*)`,
    })
    .from(orders)
    .where(
      and(
        branchEqLex(orders.branchId, branchId),
        inArray(orders.status, ["PENDING", "IN_PROCESS", "COMPLETED", "BILLED"]),
        gte(orders.createdAt, startIso),
        lte(orders.createdAt, endIso),
        ordersHasPersistedLineSql
      )
    )
    .groupBy(orders.orderType)
    .all();

  const order_type_distribution = {
    dine_in: 0,
    takeaway: 0,
    delivery: 0,
    total: 0,
  };
  for (const row of distRows) {
    const n = Number(row.c);
    if (row.t === "DINE_IN") {
      order_type_distribution.dine_in = n;
    } else if (row.t === "TAKEAWAY") {
      order_type_distribution.takeaway = n;
    } else if (row.t === "DELIVERY") {
      order_type_distribution.delivery = n;
    }
    order_type_distribution.total += n;
  }

  return {
    granularity: weekMode ? "week" : "day",
    outlet_sales_trend,
    revenue_trend,
    order_volume_trend,
    order_type_distribution,
    order_type_filter_active: f.orderType !== "ALL",
  };
};

/**
 * Aggregates banquet revenue (from `banquet_receipts.amount`) alongside the
 * regular non-banquet receipt revenue, bucketed by `banquet_receipts.issued_at`
 * and `receipts.billed_at` respectively. Used by the Banquet Bookings analytics
 * tab to render:
 *   1. An "Outlet sales comparison" line chart that overlays banquet revenue,
 *      non-banquet (dine-in + takeaway + delivery) revenue, and the combined
 *      total on the same time axis.
 *   2. A "Revenue trend" line chart that shows the banquet revenue series on
 *      its own.
 */
const buildBanquetTrends = (
  branchId: string,
  dateFrom: string,
  dateTo: string,
  tz: string,
  axis: { fromYmd: string; toYmd: string; startIso: string; endIso: string }
) => {
  const db = getDb();
  const weekMode = useWeekBuckets(dateFrom, dateTo);

  // Banquet revenue is collected against `banquet_bookings`, which carries the
  // branch link. Join through to filter by branch and tolerate legacy rows
  // where `banquet_bookings.branch_id` is null but the parent `banquets` row
  // is branch-scoped (mirroring the existing `/banquet-bookings` endpoint).
  const banquetRows = db
    .select({
      amount: banquetReceipts.amount,
      issuedAt: banquetReceipts.issuedAt,
    })
    .from(banquetReceipts)
    .innerJoin(banquetBookings, eq(banquetReceipts.bookingId, banquetBookings.id))
    .innerJoin(banquets, eq(banquets.id, banquetBookings.banquetId))
    .where(
      and(
        or(branchEqLex(banquetBookings.branchId, branchId), sql`${banquetBookings.branchId} IS NULL`),
        branchEqLex(banquets.branchId, branchId),
        // `banquet_receipts.issued_at` is a `T`-separated ISO string while the
        // analytics axis comparator uses a space; normalise on the SQL side
        // before lex-compare, then bucket precisely on the JS side.
        sql`replace(${banquetReceipts.issuedAt}, 'T', ' ') >= ${axis.startIso}`,
        sql`replace(${banquetReceipts.issuedAt}, 'T', ' ') <= ${axis.endIso}`
      )
    )
    .all();

  const nonBanquetRows = db
    .select({
      billedAt: receipts.billedAt,
      total: receipts.totalAmount,
    })
    .from(receipts)
    .innerJoin(orders, eq(receipts.orderId, orders.id))
    .where(
      receiptSalesJoinWhere(branchId, axis.startIso, axis.endIso, {
        dateFrom,
        dateTo,
        orderType: "ALL",
        paymentStatus: "ALL",
      })
    )
    .all();

  const banquetMap = new Map<string, number>();
  for (const r of banquetRows) {
    const bk = bucketForInstant(tz, r.issuedAt, weekMode);
    banquetMap.set(bk, (banquetMap.get(bk) ?? 0) + Number(r.amount ?? 0));
  }

  const nonBanquetMap = new Map<string, number>();
  for (const r of nonBanquetRows) {
    const bk = bucketForReceipt(tz, r.billedAt, weekMode);
    nonBanquetMap.set(bk, (nonBanquetMap.get(bk) ?? 0) + Number(r.total ?? 0));
  }

  const axisKeys = weekMode
    ? allWeekKeysBetween(tz, dateFrom, dateTo)
    : rangeInclusiveDays(axis.fromYmd, axis.toYmd);

  const outlet_sales_trend = axisKeys.map((k) => {
    const banquet = banquetMap.get(k) ?? 0;
    const nonBanquet = nonBanquetMap.get(k) ?? 0;
    return {
      bucket: k,
      label: weekMode ? bucketLabelForWeekKey(k) : k,
      banquet_paise: banquet,
      non_banquet_paise: nonBanquet,
      total_paise: banquet + nonBanquet,
    };
  });

  const revenue_trend = fillTrend(axisKeys, banquetMap, weekMode).map((x) => ({
    bucket: x.bucket,
    label: x.label,
    banquet_paise: x.value,
  }));

  return {
    granularity: weekMode ? "week" : "day",
    outlet_sales_trend,
    revenue_trend,
  };
};

const buildTopItems = (branchId: string, startIso: string, endIso: string, f: Parsed, by: "quantity" | "revenue") => {
  const db = getDb();
  const baseWhere = and(
    branchEqLex(orders.branchId, branchId),
    ne(orders.status, "CANCELLED"),
    eq(orderItems.isCancelled, 0),
    gte(orders.createdAt, startIso),
    lte(orders.createdAt, endIso),
    f.orderType === "ALL" ? undefined : eq(orders.orderType, f.orderType)
  );
  const orderSql =
    by === "quantity"
      ? sql`sum(${orderItems.quantity}) desc`
      : sql`sum(${orderItems.priceSnapshot} * ${orderItems.quantity}) desc`;

  const rows =
    f.paymentStatus === "ALL"
      ? db
          .select({
            name: orderItems.itemNameSnapshot,
            qty: sql<number>`sum(${orderItems.quantity})`,
            rev: sql<number>`sum(${orderItems.priceSnapshot} * ${orderItems.quantity})`,
          })
          .from(orderItems)
          .innerJoin(orders, eq(orderItems.orderId, orders.id))
          .where(baseWhere)
          .groupBy(orderItems.itemNameSnapshot)
          .orderBy(orderSql)
          .limit(10)
          .all()
      : db
          .select({
            name: orderItems.itemNameSnapshot,
            qty: sql<number>`sum(${orderItems.quantity})`,
            rev: sql<number>`sum(${orderItems.priceSnapshot} * ${orderItems.quantity})`,
          })
          .from(orderItems)
          .innerJoin(orders, eq(orderItems.orderId, orders.id))
          .innerJoin(
            receipts,
            and(
              eq(receipts.orderId, orders.id),
              branchEqLex(receipts.branchId, branchId),
              ne(receipts.status, "VOID"),
              eq(receipts.paymentStatus, f.paymentStatus)
            )
          )
          .where(baseWhere)
          .groupBy(orderItems.itemNameSnapshot)
          .orderBy(orderSql)
          .limit(10)
          .all();

  return {
    by,
    items: rows.map((r) => ({
      item_name: r.name,
      quantity: Number(r.qty),
      revenue_paise: Number(r.rev),
    })),
  };
};

const buildOperational = (branchId: string, startIso: string, endIso: string, tz: string, f: Parsed, businessType: string) => {
  const db = getDb();

  // CANCELLED orders set `completed_at` too (the cancel flow stamps it). If we don't
  // exclude them, the avg completion time is dragged toward "instant cancel" times.
  // Also gate on persisted lines so abandoned phantom orders don't count.
  const compRows = db
    .select({
      secs: sql<number>`(julianday(${orders.completedAt}) - julianday(${orders.createdAt})) * 86400.0`,
    })
    .from(orders)
    .where(
      and(
        branchEqLex(orders.branchId, branchId),
        ne(orders.status, "CANCELLED"),
        isNotNull(orders.completedAt),
        gte(orders.createdAt, startIso),
        lte(orders.createdAt, endIso),
        ordersHasPersistedLineSql,
        f.orderType === "ALL" ? undefined : eq(orders.orderType, f.orderType)
      )
    )
    .all();
  const secsList = compRows.map((r) => Number(r.secs)).filter((s) => Number.isFinite(s) && s >= 0);
  const average_completion_time_seconds =
    secsList.length > 0 ? Math.round(secsList.reduce((a, b) => a + b, 0) / secsList.length) : null;

  // `business_type` is now stored as a comma-joined list of selected modes (e.g.
  // "DINE_IN,QSR"). Use substring inclusion so dine-in turnaround is computed for any
  // outlet that has dine-in enabled, not just outlets that *only* have dine-in.
  const hasDineIn = (businessType || "")
    .split(",")
    .map((s) => s.trim().toUpperCase())
    .includes("DINE_IN");

  let average_table_turnaround_seconds: number | null = null;
  if (hasDineIn) {
    const rows = db
      .select({
        tableId: orders.tableId,
        createdAt: orders.createdAt,
        billedAt: receipts.billedAt,
      })
      .from(orders)
      .innerJoin(receipts, eq(receipts.orderId, orders.id))
      .where(
        and(
          branchEqLex(orders.branchId, branchId),
          eq(orders.orderType, "DINE_IN"),
          isNotNull(orders.tableId),
          ne(receipts.status, "VOID"),
          gte(receiptBilledAtLexUtc(receipts.billedAt), startIso),
          lte(receiptBilledAtLexUtc(receipts.billedAt), endIso)
        )
      )
      .orderBy(asc(orders.tableId), asc(receipts.billedAt))
      .all();

    const byTable = new Map<number, { createdAt: string; billedAt: string }[]>();
    for (const r of rows) {
      if (r.tableId == null) {
        continue;
      }
      const list = byTable.get(r.tableId) ?? [];
      list.push({ createdAt: r.createdAt, billedAt: r.billedAt });
      byTable.set(r.tableId, list);
    }
    const turnSecs: number[] = [];
    for (const list of byTable.values()) {
      list.sort((a, b) => a.billedAt.localeCompare(b.billedAt));
      let clusterStart = 0;
      for (let i = 0; i < list.length; i++) {
        if (i > 0) {
          const prev = new Date(list[i - 1]!.billedAt).getTime();
          const cur = new Date(list[i]!.billedAt).getTime();
          if (cur - prev > MS_4H) {
            const chunk = list.slice(clusterStart, i);
            pushTurnaround(chunk, turnSecs);
            clusterStart = i;
          }
        }
      }
      pushTurnaround(list.slice(clusterStart), turnSecs);
    }
    average_table_turnaround_seconds =
      turnSecs.length > 0 ? Math.round(turnSecs.reduce((a, b) => a + b, 0) / turnSecs.length) : null;
  }

  const peakRows = db
    .select({ createdAt: orders.createdAt })
    .from(orders)
    .where(
      and(
        branchEqLex(orders.branchId, branchId),
        inArray(orders.status, ["PENDING", "IN_PROCESS", "COMPLETED", "BILLED"]),
        gte(orders.createdAt, startIso),
        lte(orders.createdAt, endIso),
        ordersHasPersistedLineSql,
        f.orderType === "ALL" ? undefined : eq(orders.orderType, f.orderType)
      )
    )
    .all();
  const hourCounts = new Array(24).fill(0) as number[];
  for (const r of peakRows) {
    const h = outletHour0to23(tz, r.createdAt);
    hourCounts[h] += 1;
  }
  const peak_hours_data = hourCounts.map((count, hour) => ({ hour, order_count: count }));

  return {
    average_completion_time_seconds,
    average_table_turnaround_seconds,
    peak_hours_data,
    outlet_business_type: businessType,
  };
};

const pushTurnaround = (chunk: { createdAt: string; billedAt: string }[], out: number[]): void => {
  if (chunk.length === 0) {
    return;
  }
  const minCreated = Math.min(...chunk.map((c) => parseSqliteUtcMs(c.createdAt)).filter((t) => Number.isFinite(t)));
  const maxBilled = Math.max(...chunk.map((c) => parseSqliteUtcMs(c.billedAt)).filter((t) => Number.isFinite(t)));
  const sec = (maxBilled - minCreated) / 1000;
  if (sec >= 0) {
    out.push(sec);
  }
};

const buildFinancialRisk = (
  branchId: string,
  startIso: string,
  endIso: string,
  tz: string,
  f: Parsed,
  axis: { fromYmd: string; toYmd: string; startIso: string; endIso: string }
) => {
  const db = getDb();
  const weekMode = useWeekBuckets(f.dateFrom, f.dateTo);
  const axisKeys = weekMode
    ? allWeekKeysBetween(tz, f.dateFrom, f.dateTo)
    : rangeInclusiveDays(axis.fromYmd, axis.toYmd);

  // Payment status counts stay on the user-selected range (KPI semantics).
  const base = receiptSalesJoinWhere(branchId, startIso, endIso, f);
  const paidRow = db
    .select({
      c: sql<number>`count(*)`,
      amt: sql<number>`coalesce(sum(${receipts.totalAmount}), 0)`,
    })
    .from(receipts)
    .innerJoin(orders, eq(receipts.orderId, orders.id))
    .where(and(base, eq(receipts.paymentStatus, "PAID")))
    .get();
  const unpaidRow = db
    .select({
      c: sql<number>`count(*)`,
      amt: sql<number>`coalesce(sum(${receipts.totalAmount}), 0)`,
    })
    .from(receipts)
    .innerJoin(orders, eq(receipts.orderId, orders.id))
    .where(and(base, eq(receipts.paymentStatus, "NOT_PAID")))
    .get();

  // Trends use the (possibly padded) axis range so a 1-day filter still renders the
  // last 5 days with real values (zeros only where there really were none).
  const trendBase = receiptSalesJoinWhere(branchId, axis.startIso, axis.endIso, f);
  const reopenedRows = db
    .select({
      t: sql<string>`coalesce(${receipts.reopenedAt}, ${receipts.billedAt})`,
    })
    .from(receipts)
    .innerJoin(orders, eq(receipts.orderId, orders.id))
    .where(and(trendBase, reopenedPredicate))
    .all();
  const reopenMap = new Map<string, number>();
  for (const r of reopenedRows) {
    const bk = bucketForInstant(tz, r.t, weekMode);
    reopenMap.set(bk, (reopenMap.get(bk) ?? 0) + 1);
  }

  const voidRows = db
    .select({ t: receipts.voidedAt })
    .from(receipts)
    .innerJoin(orders, eq(receipts.orderId, orders.id))
    .where(
      and(
        branchEqLex(receipts.branchId, branchId),
        eq(receipts.status, "VOID"),
        isNotNull(receipts.voidedAt),
        gte(receipts.voidedAt, axis.startIso),
        lte(receipts.voidedAt, axis.endIso),
        branchEqLex(orders.branchId, branchId),
        f.orderType === "ALL" ? undefined : eq(orders.orderType, f.orderType)
      )
    )
    .all();
  const voidMap = new Map<string, number>();
  for (const r of voidRows) {
    if (!r.t) {
      continue;
    }
    const bk = bucketForInstant(tz, r.t, weekMode);
    voidMap.set(bk, (voidMap.get(bk) ?? 0) + 1);
  }

  const discBase = receiptSalesJoinWhere(branchId, startIso, endIso, f);
  const discAgg = db
    .select({
      totalDisc: sql<number>`coalesce(sum(${receipts.discountAmount}), 0)`,
      cnt: sql<number>`sum(case when ${receipts.discountAmount} > 0 then 1 else 0 end)`,
    })
    .from(receipts)
    .innerJoin(orders, eq(receipts.orderId, orders.id))
    .where(discBase)
    .get();
  const totalDiscountPaise = Number(discAgg?.totalDisc ?? 0);
  const discountedBills = Number(discAgg?.cnt ?? 0);
  const salesForPct = db
    .select({ v: sql<number>`coalesce(sum(${receipts.totalAmount}), 0)` })
    .from(receipts)
    .innerJoin(orders, eq(receipts.orderId, orders.id))
    .where(discBase)
    .get();
  const totalSalesPaise = Number(salesForPct?.v ?? 0);
  const denom = totalSalesPaise + totalDiscountPaise;
  const discount_percentage_of_revenue =
    denom > 0 ? Math.round((totalDiscountPaise / denom) * 1000) / 10 : 0;
  const average_discount_paise =
    discountedBills > 0 ? Math.round(totalDiscountPaise / discountedBills) : 0;

  return {
    granularity: weekMode ? "week" : "day",
    payment_status_distribution: {
      paid_count: Number(paidRow?.c ?? 0),
      paid_amount_paise: Number(paidRow?.amt ?? 0),
      not_paid_count: Number(unpaidRow?.c ?? 0),
      not_paid_amount_paise: Number(unpaidRow?.amt ?? 0),
    },
    reopened_receipts_trend: fillTrend(axisKeys, reopenMap, weekMode).map((x) => ({
      bucket: x.bucket,
      label: x.label,
      count: x.value,
    })),
    voided_receipts_trend: fillTrend(axisKeys, voidMap, weekMode).map((x) => ({
      bucket: x.bucket,
      label: x.label,
      count: x.value,
    })),
    discount_impact: {
      total_discount_paise: totalDiscountPaise,
      discounted_bills_count: discountedBills,
      average_discount_paise,
      discount_percentage_of_revenue,
    },
  };
};

const buildInventory = (branchId: string, startIso: string, endIso: string) => {
  const db = getDb();

  // Inventory analytics MUST be branch-scoped — without this, consumption from one
  // branch leaks into another branch's report. We use `branchEqLex` to also tolerate
  // legacy rows whose branch_id was stored as `"1.0"` instead of `"1"`.
  const consRows = db
    .select({
      iid: stockLedger.ingredientId,
      name: sql<string>`coalesce(${ingredients.name}, ${stockLedger.ingredientNameSnapshot}, 'Unknown')`,
      unit: sql<string>`coalesce(${ingredients.unit}, ${stockLedger.ingredientUnitSnapshot}, '')`,
      q: sql<number>`sum(abs(${stockLedger.quantityChange}))`,
    })
    .from(stockLedger)
    .leftJoin(ingredients, eq(stockLedger.ingredientId, ingredients.id))
    .where(
      and(
        branchEqLex(stockLedger.branchId, branchId),
        eq(stockLedger.entryType, "DEDUCTION"),
        eq(stockLedger.referenceType, "ORDER"),
        gte(stockLedger.createdAt, startIso),
        lte(stockLedger.createdAt, endIso)
      )
    )
    .groupBy(stockLedger.ingredientId, ingredients.name, stockLedger.ingredientNameSnapshot, ingredients.unit, stockLedger.ingredientUnitSnapshot)
    .orderBy(desc(sql`sum(abs(${stockLedger.quantityChange}))`))
    .limit(10)
    .all();

  const wastRows = db
    .select({
      iid: stockLedger.ingredientId,
      name: sql<string>`coalesce(${ingredients.name}, ${stockLedger.ingredientNameSnapshot}, 'Unknown')`,
      unit: sql<string>`coalesce(${ingredients.unit}, ${stockLedger.ingredientUnitSnapshot}, '')`,
      q: sql<number>`sum(abs(${stockLedger.quantityChange}))`,
    })
    .from(stockLedger)
    .leftJoin(ingredients, eq(stockLedger.ingredientId, ingredients.id))
    .where(
      and(
        branchEqLex(stockLedger.branchId, branchId),
        eq(stockLedger.entryType, "WASTAGE"),
        gte(stockLedger.createdAt, startIso),
        lte(stockLedger.createdAt, endIso)
      )
    )
    .groupBy(stockLedger.ingredientId, ingredients.name, stockLedger.ingredientNameSnapshot, ingredients.unit, stockLedger.ingredientUnitSnapshot)
    .orderBy(desc(sql`sum(abs(${stockLedger.quantityChange}))`))
    .limit(10)
    .all();

  return {
    consumption_by_ingredient: consRows
      .map((r) => ({
        ingredient_id: r.iid,
        name: r.name,
        unit: r.unit,
        total_quantity: Number(r.q),
      }))
      .slice(0, 10),
    wastage_by_ingredient: wastRows
      .map((r) => ({
        ingredient_id: r.iid,
        name: r.name,
        unit: r.unit,
        total_quantity: Number(r.q),
      }))
      .slice(0, 10),
  };
};

export const analyticsRouter = Router();

analyticsRouter.get("/overview", (req, res) => {
  if (!checkPermission(req, res, "ACCESS_ANALYTICS")) {
    return;
  }
  const parsed = parseFilters(req);
  if (!parsed) {
    sendError(res, 400, "VALIDATION_ERROR", "Invalid or missing date_from / date_to (max 366 days).");
    return;
  }
  const outlet = getOutlet();
  const branchId = req.branch?.id;
  if (!branchId) {
    sendError(res, 400, "BRANCH_CONTEXT_REQUIRED", "Select a branch to access this module.");
    return;
  }
  if (!outlet) {
    sendError(res, 500, "SERVER_ERROR", "Outlet not configured.");
    return;
  }
  const tz = outlet.timezone || "UTC";
  const startIso = formatSqliteUtcComparator(outletLocalDayStartMs(tz, parsed.dateFrom));
  const endIso = formatSqliteUtcComparator(outletLocalDayEndMs(tz, parsed.dateTo));
  const key = cacheKeyMain(branchId, parsed, "overview");
  if (wantRefresh(req)) {
    invalidateAnalyticsCache();
  } else if (serveCached(res, key)) {
    return;
  }
  const payload = {
    ...buildOverview(branchId, startIso, endIso, tz, parsed),
    currency_symbol: outlet.currencySymbol,
  };
  const computedAtMs = Date.now();
  analyticsCacheSet(key, payload, computedAtMs);
  sendSuccess(res, { ...payload, computed_at: new Date(computedAtMs).toISOString() });
});

analyticsRouter.get("/sales", (req, res) => {
  if (!checkPermission(req, res, "ACCESS_ANALYTICS")) {
    return;
  }
  const parsed = parseFilters(req);
  if (!parsed) {
    sendError(res, 400, "VALIDATION_ERROR", "Invalid or missing date_from / date_to (max 366 days).");
    return;
  }
  const outlet = getOutlet();
  const branchId = req.branch?.id;
  if (!branchId) {
    sendError(res, 400, "BRANCH_CONTEXT_REQUIRED", "Select a branch to access this module.");
    return;
  }
  if (!outlet) {
    sendError(res, 500, "SERVER_ERROR", "Outlet not configured.");
    return;
  }
  const tz = outlet.timezone || "UTC";
  const startIso = formatSqliteUtcComparator(outletLocalDayStartMs(tz, parsed.dateFrom));
  const endIso = formatSqliteUtcComparator(outletLocalDayEndMs(tz, parsed.dateTo));
  const weekMode = useWeekBuckets(parsed.dateFrom, parsed.dateTo);
  const axisRange = chartAxisRange(parsed.dateFrom, parsed.dateTo, weekMode);
  const axis = {
    fromYmd: axisRange.from,
    toYmd: axisRange.to,
    startIso: formatSqliteUtcComparator(outletLocalDayStartMs(tz, axisRange.from)),
    endIso: formatSqliteUtcComparator(outletLocalDayEndMs(tz, axisRange.to)),
  };
  const key = cacheKeyMain(branchId, parsed, "sales");
  if (wantRefresh(req)) {
    invalidateAnalyticsCache();
  } else if (serveCached(res, key)) {
    return;
  }
  const payload = buildSales(branchId, startIso, endIso, tz, parsed, axis);
  const computedAtMs = Date.now();
  analyticsCacheSet(key, payload, computedAtMs);
  sendSuccess(res, { ...payload, computed_at: new Date(computedAtMs).toISOString() });
});

analyticsRouter.get("/top-items", (req, res) => {
  if (!checkPermission(req, res, "ACCESS_ANALYTICS")) {
    return;
  }
  const byRaw = typeof req.query.by === "string" ? req.query.by.trim().toLowerCase() : "quantity";
  const by = byRaw === "revenue" ? "revenue" : "quantity";
  const allTime = req.query.all_time === "1" || req.query.all_time === "true" || req.query.all_time === "yes";
  const outlet = getOutlet();
  const branchId = req.branch?.id;
  if (!branchId) {
    sendError(res, 400, "BRANCH_CONTEXT_REQUIRED", "Select a branch to access this module.");
    return;
  }
  if (!outlet) {
    sendError(res, 500, "SERVER_ERROR", "Outlet not configured.");
    return;
  }
  let parsed = parseFilters(req);
  if (!parsed && allTime) {
    const db = getDb();
    const todayYmd = outletLocalDateString(outlet.timezone || "UTC");
    const oldestOrderRow = db
      .select({ d: sql<string>`substr(min(${orders.createdAt}), 1, 10)` })
      .from(orders)
      .where(branchEqLex(orders.branchId, branchId))
      .get();
    const dateFrom = oldestOrderRow?.d && /^\d{4}-\d{2}-\d{2}$/.test(oldestOrderRow.d) ? oldestOrderRow.d : todayYmd;
    const otRaw = typeof req.query.order_type === "string" ? req.query.order_type.trim().toUpperCase() : "ALL";
    const orderType: OrderTypeF =
      otRaw === "DINE_IN" || otRaw === "TAKEAWAY" || otRaw === "DELIVERY" ? (otRaw as OrderTypeF) : "ALL";
    const psRaw = typeof req.query.payment_status === "string" ? req.query.payment_status.trim().toUpperCase() : "ALL";
    const paymentStatus: PayF = psRaw === "PAID" || psRaw === "NOT_PAID" ? (psRaw as PayF) : "ALL";
    parsed = { dateFrom, dateTo: todayYmd, orderType, paymentStatus };
  }
  if (!parsed) {
    sendError(res, 400, "VALIDATION_ERROR", "Invalid or missing date_from / date_to (max 366 days).");
    return;
  }
  const tz = outlet.timezone || "UTC";
  const startIso = formatSqliteUtcComparator(outletLocalDayStartMs(tz, parsed.dateFrom));
  const endIso = formatSqliteUtcComparator(outletLocalDayEndMs(tz, parsed.dateTo));
  const key = cacheKeyMain(branchId, parsed, `top-${by}`);
  if (wantRefresh(req)) {
    invalidateAnalyticsCache();
  } else if (serveCached(res, key)) {
    return;
  }
  const payload = buildTopItems(branchId, startIso, endIso, parsed, by);
  const computedAtMs = Date.now();
  analyticsCacheSet(key, payload, computedAtMs);
  sendSuccess(res, { ...payload, computed_at: new Date(computedAtMs).toISOString() });
});

analyticsRouter.get("/operational", (req, res) => {
  if (!checkPermission(req, res, "ACCESS_ANALYTICS")) {
    return;
  }
  const parsed = parseFilters(req);
  if (!parsed) {
    sendError(res, 400, "VALIDATION_ERROR", "Invalid or missing date_from / date_to (max 366 days).");
    return;
  }
  const outlet = getOutlet();
  const branchId = req.branch?.id;
  if (!branchId) {
    sendError(res, 400, "BRANCH_CONTEXT_REQUIRED", "Select a branch to access this module.");
    return;
  }
  if (!outlet) {
    sendError(res, 500, "SERVER_ERROR", "Outlet not configured.");
    return;
  }
  const tz = outlet.timezone || "UTC";
  const startIso = formatSqliteUtcComparator(outletLocalDayStartMs(tz, parsed.dateFrom));
  const endIso = formatSqliteUtcComparator(outletLocalDayEndMs(tz, parsed.dateTo));
  const key = cacheKeyMain(branchId, parsed, "operational");
  if (wantRefresh(req)) {
    invalidateAnalyticsCache();
  } else if (serveCached(res, key)) {
    return;
  }
  const payload = buildOperational(branchId, startIso, endIso, tz, parsed, outlet.businessType);
  const computedAtMs = Date.now();
  analyticsCacheSet(key, payload, computedAtMs);
  sendSuccess(res, { ...payload, computed_at: new Date(computedAtMs).toISOString() });
});

analyticsRouter.get("/financial-risk", (req, res) => {
  if (!checkPermission(req, res, "ACCESS_ANALYTICS")) {
    return;
  }
  const parsed = parseFilters(req);
  if (!parsed) {
    sendError(res, 400, "VALIDATION_ERROR", "Invalid or missing date_from / date_to (max 366 days).");
    return;
  }
  const outlet = getOutlet();
  const branchId = req.branch?.id;
  if (!branchId) {
    sendError(res, 400, "BRANCH_CONTEXT_REQUIRED", "Select a branch to access this module.");
    return;
  }
  if (!outlet) {
    sendError(res, 500, "SERVER_ERROR", "Outlet not configured.");
    return;
  }
  const tz = outlet.timezone || "UTC";
  const startIso = formatSqliteUtcComparator(outletLocalDayStartMs(tz, parsed.dateFrom));
  const endIso = formatSqliteUtcComparator(outletLocalDayEndMs(tz, parsed.dateTo));
  const weekMode = useWeekBuckets(parsed.dateFrom, parsed.dateTo);
  const axisRange = chartAxisRange(parsed.dateFrom, parsed.dateTo, weekMode);
  const axis = {
    fromYmd: axisRange.from,
    toYmd: axisRange.to,
    startIso: formatSqliteUtcComparator(outletLocalDayStartMs(tz, axisRange.from)),
    endIso: formatSqliteUtcComparator(outletLocalDayEndMs(tz, axisRange.to)),
  };
  const key = cacheKeyMain(branchId, parsed, "financial");
  if (wantRefresh(req)) {
    invalidateAnalyticsCache();
  } else if (serveCached(res, key)) {
    return;
  }
  const payload = buildFinancialRisk(branchId, startIso, endIso, tz, parsed, axis);
  const computedAtMs = Date.now();
  analyticsCacheSet(key, payload, computedAtMs);
  sendSuccess(res, { ...payload, computed_at: new Date(computedAtMs).toISOString() });
});

analyticsRouter.get("/inventory", (req, res) => {
  if (!checkPermission(req, res, "ACCESS_ANALYTICS")) {
    return;
  }
  const dateFrom = parseYmd(req.query.date_from);
  const dateTo = parseYmd(req.query.date_to);
  if (!dateFrom || !dateTo || dateFrom > dateTo || rangeInclusiveDays(dateFrom, dateTo).length > 366) {
    sendError(res, 400, "VALIDATION_ERROR", "Invalid or missing date_from / date_to (max 366 days).");
    return;
  }
  const outlet = getOutlet();
  const branchId = req.branch?.id;
  if (!branchId) {
    sendError(res, 400, "BRANCH_CONTEXT_REQUIRED", "Select a branch to access this module.");
    return;
  }
  if (!outlet) {
    sendError(res, 500, "SERVER_ERROR", "Outlet not configured.");
    return;
  }
  const tz = outlet.timezone || "UTC";
  const startIso = formatSqliteUtcComparator(outletLocalDayStartMs(tz, dateFrom));
  const endIso = formatSqliteUtcComparator(outletLocalDayEndMs(tz, dateTo));
  const key = cacheKeyInv(branchId, dateFrom, dateTo);
  if (wantRefresh(req)) {
    invalidateAnalyticsCache();
  } else if (serveCached(res, key)) {
    return;
  }
  const payload = buildInventory(branchId, startIso, endIso);
  const computedAtMs = Date.now();
  analyticsCacheSet(key, payload, computedAtMs);
  sendSuccess(res, { ...payload, computed_at: new Date(computedAtMs).toISOString() });
});

analyticsRouter.get("/banquet-bookings", (req, res) => {
  if (!checkPermission(req, res, "ACCESS_ANALYTICS")) {
    return;
  }
  const dateFrom = parseYmd(req.query.date_from);
  const dateTo = parseYmd(req.query.date_to);
  if (!dateFrom || !dateTo || dateFrom > dateTo || rangeInclusiveDays(dateFrom, dateTo).length > 366) {
    sendError(res, 400, "VALIDATION_ERROR", "Invalid or missing date_from / date_to (max 366 days).");
    return;
  }
  const outlet = getOutlet();
  const branchId = req.branch?.id;
  if (!branchId) {
    sendError(res, 400, "BRANCH_CONTEXT_REQUIRED", "Select a branch to access this module.");
    return;
  }
  if (!outlet) {
    sendError(res, 500, "SERVER_ERROR", "Outlet not configured.");
    return;
  }
  const tz = outlet.timezone || "UTC";
  const startIso = formatSqliteUtcComparator(outletLocalDayStartMs(tz, dateFrom));
  const endIso = formatSqliteUtcComparator(outletLocalDayEndMs(tz, dateTo));
  const db = getDb();
  expirePastUpcomingBanquetBookings(db, branchId, tz);
  const todayYmd = outletLocalDateString(tz);
  // Subquery for the running paid_so_far per booking so the list view can show
  // Total / Paid / Outstanding in one shot without N+1 lookups.
  const paidExpr = sql<number>`coalesce((select sum(amount) from banquet_receipts where banquet_receipts.booking_id = ${banquetBookings.id}), 0)`;
  const futureRows = db
    .select({
      id: banquetBookings.id,
      banquetId: banquetBookings.banquetId,
      customerName: banquetBookings.customerName,
      customerPhone: banquetBookings.customerPhone,
      eventType: banquetBookings.eventType,
      guestCount: banquetBookings.guestCount,
      startTime: banquetBookings.startTime,
      endTime: banquetBookings.endTime,
      advancePaid: banquetBookings.advancePaid,
      advanceAmount: banquetBookings.advanceAmount,
      totalAmount: banquetBookings.totalAmount,
      paidSoFar: paidExpr,
      paymentMethodId: banquetBookings.paymentMethodId,
      paymentModeName: paymentModes.name,
      staffCount: banquetBookings.staffCount,
      status: banquetBookings.status,
      createdBy: banquetBookings.createdBy,
      createdByName: users.name,
      createdAt: banquetBookings.createdAt,
      banquetName: banquets.name,
    })
    .from(banquetBookings)
    .innerJoin(banquets, eq(banquets.id, banquetBookings.banquetId))
    .leftJoin(paymentModes, eq(paymentModes.id, banquetBookings.paymentMethodId))
    .leftJoin(users, eq(users.id, banquetBookings.createdBy))
    .where(
      and(
        or(branchEqLex(banquetBookings.branchId, branchId), sql`${banquetBookings.branchId} IS NULL`),
        branchEqLex(banquets.branchId, branchId),
        inArray(banquetBookings.status, ["upcoming", "active"]),
        sql`substr(${banquetBookings.startTime}, 1, 10) >= ${todayYmd}`
      )
    )
    .orderBy(asc(banquetBookings.startTime))
    .all();

  const past = db
    .select({
      id: banquetBookings.id,
      banquetId: banquetBookings.banquetId,
      customerName: banquetBookings.customerName,
      customerPhone: banquetBookings.customerPhone,
      eventType: banquetBookings.eventType,
      guestCount: banquetBookings.guestCount,
      startTime: banquetBookings.startTime,
      endTime: banquetBookings.endTime,
      advancePaid: banquetBookings.advancePaid,
      advanceAmount: banquetBookings.advanceAmount,
      totalAmount: banquetBookings.totalAmount,
      paidSoFar: paidExpr,
      paymentMethodId: banquetBookings.paymentMethodId,
      paymentModeName: paymentModes.name,
      staffCount: banquetBookings.staffCount,
      status: banquetBookings.status,
      createdBy: banquetBookings.createdBy,
      createdByName: users.name,
      createdAt: banquetBookings.createdAt,
      banquetName: banquets.name,
    })
    .from(banquetBookings)
    .innerJoin(banquets, eq(banquets.id, banquetBookings.banquetId))
    .leftJoin(paymentModes, eq(paymentModes.id, banquetBookings.paymentMethodId))
    .leftJoin(users, eq(users.id, banquetBookings.createdBy))
    .where(
      and(
        or(branchEqLex(banquetBookings.branchId, branchId), sql`${banquetBookings.branchId} IS NULL`),
        branchEqLex(banquets.branchId, branchId),
        sql`replace(${banquetBookings.startTime}, 'T', ' ') >= ${startIso}`,
        sql`replace(${banquetBookings.startTime}, 'T', ' ') <= ${endIso}`,
        sql`${banquetBookings.status} NOT IN ('upcoming', 'active')`
      )
    )
    .orderBy(desc(banquetBookings.startTime))
    .all();
  const future = futureRows;
  sendSuccess(res, { future, past });
});

analyticsRouter.get("/banquet-trends", (req, res) => {
  if (!checkPermission(req, res, "ACCESS_ANALYTICS")) {
    return;
  }
  const dateFrom = parseYmd(req.query.date_from);
  const dateTo = parseYmd(req.query.date_to);
  if (!dateFrom || !dateTo || dateFrom > dateTo || rangeInclusiveDays(dateFrom, dateTo).length > 366) {
    sendError(res, 400, "VALIDATION_ERROR", "Invalid or missing date_from / date_to (max 366 days).");
    return;
  }
  const outlet = getOutlet();
  const branchId = req.branch?.id;
  if (!branchId) {
    sendError(res, 400, "BRANCH_CONTEXT_REQUIRED", "Select a branch to access this module.");
    return;
  }
  if (!outlet) {
    sendError(res, 500, "SERVER_ERROR", "Outlet not configured.");
    return;
  }
  const tz = outlet.timezone || "UTC";
  const weekMode = useWeekBuckets(dateFrom, dateTo);
  const axisRange = chartAxisRange(dateFrom, dateTo, weekMode);
  const axis = {
    fromYmd: axisRange.from,
    toYmd: axisRange.to,
    startIso: formatSqliteUtcComparator(outletLocalDayStartMs(tz, axisRange.from)),
    endIso: formatSqliteUtcComparator(outletLocalDayEndMs(tz, axisRange.to)),
  };
  const key = cacheKeyBanquetTrends(branchId, dateFrom, dateTo);
  if (wantRefresh(req)) {
    invalidateAnalyticsCache();
  } else if (serveCached(res, key)) {
    return;
  }
  const payload = buildBanquetTrends(branchId, dateFrom, dateTo, tz, axis);
  const computedAtMs = Date.now();
  analyticsCacheSet(key, payload, computedAtMs);
  sendSuccess(res, { ...payload, computed_at: new Date(computedAtMs).toISOString() });
});
