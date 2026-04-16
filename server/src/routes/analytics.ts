import type { Request, Response } from "express";
import { Router } from "express";
import { and, asc, desc, eq, gte, gt, inArray, isNotNull, lte, ne, or, sql } from "drizzle-orm";
import { getDb } from "../db";
import {
  ingredients,
  orderItems,
  orders,
  outletConfig,
  receipts,
  stockLedger,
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
  isoWeekKeyFromYmd,
  outletHour0to23,
  outletLocalDayEndMs,
  outletLocalDayStartMs,
  rangeInclusiveDays,
} from "../lib/analytics-time";
import { outletLocalDateString } from "../lib/outlet-time";
import { checkPermission } from "../lib/permissions";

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

const cacheKeyMain = (p: Parsed, segment: string): string =>
  `${p.dateFrom}_${p.dateTo}_${p.orderType}_${p.paymentStatus}_${segment}`;

const cacheKeyInv = (dateFrom: string, dateTo: string): string => `${dateFrom}_${dateTo}_INV`;

const wantRefresh = (req: Request): boolean => {
  const r = req.query.refresh;
  return r === "1" || r === "true" || r === "yes";
};

const getOutlet = () => {
  const db = getDb();
  return db.select().from(outletConfig).limit(1).get();
};

const receiptSalesJoinWhere = (
  branchId: string,
  startIso: string,
  endIso: string,
  f: Parsed,
  extra?: ReturnType<typeof and>
) => {
  const parts = [
    eq(receipts.branchId, branchId),
    ne(receipts.status, "VOID"),
    gte(receipts.billedAt, startIso),
    lte(receipts.billedAt, endIso),
    eq(orders.branchId, branchId),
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

const reopenedPredicate = or(
  gt(receipts.version, 1),
  isNotNull(receipts.reopenedAt),
  eq(receipts.status, "REOPENED")
);

const useWeekBuckets = (dateFrom: string, dateTo: string): boolean =>
  rangeInclusiveDays(dateFrom, dateTo).length > 31;

const bucketForReceipt = (tz: string, billedAt: string, weekMode: boolean): string => {
  const ymd = outletLocalDateString(tz, new Date(billedAt));
  return weekMode ? isoWeekKeyFromYmd(ymd) : ymd;
};

const bucketForInstant = (tz: string, iso: string, weekMode: boolean): string => {
  const ymd = outletLocalDateString(tz, new Date(iso));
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
        eq(orders.branchId, branchId),
        inArray(orders.status, ["PENDING", "IN_PROCESS", "COMPLETED", "BILLED"]),
        gte(orders.createdAt, startIso),
        lte(orders.createdAt, endIso),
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

  const voidParts = [
    eq(receipts.branchId, branchId),
    eq(receipts.status, "VOID"),
    isNotNull(receipts.voidedAt),
    gte(receipts.voidedAt, startIso),
    lte(receipts.voidedAt, endIso),
    eq(orders.branchId, branchId),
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

  const aovPaise = totalOrders > 0 ? Math.round(totalSalesPaise / totalOrders) : 0;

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

const buildSales = (branchId: string, startIso: string, endIso: string, tz: string, f: Parsed) => {
  const db = getDb();
  const weekMode = useWeekBuckets(f.dateFrom, f.dateTo);

  const recRows = db
    .select({
      billedAt: receipts.billedAt,
      total: receipts.totalAmount,
      createdAt: orders.createdAt,
    })
    .from(receipts)
    .innerJoin(orders, eq(receipts.orderId, orders.id))
    .where(receiptSalesJoinWhere(branchId, startIso, endIso, f))
    .all();

  const revMap = new Map<string, number>();
  for (const r of recRows) {
    const bk = bucketForReceipt(tz, r.billedAt, weekMode);
    revMap.set(bk, (revMap.get(bk) ?? 0) + r.total);
  }

  const orderRows = db
    .select({ createdAt: orders.createdAt })
    .from(orders)
    .where(
      and(
        eq(orders.branchId, branchId),
        inArray(orders.status, ["PENDING", "IN_PROCESS", "COMPLETED", "BILLED"]),
        gte(orders.createdAt, startIso),
        lte(orders.createdAt, endIso),
        f.orderType === "ALL" ? undefined : eq(orders.orderType, f.orderType)
      )
    )
    .all();
  const volMap2 = new Map<string, number>();
  for (const r of orderRows) {
    const bk = bucketForInstant(tz, r.createdAt, weekMode);
    volMap2.set(bk, (volMap2.get(bk) ?? 0) + 1);
  }

  const axisKeys = weekMode
    ? allWeekKeysBetween(tz, f.dateFrom, f.dateTo)
    : rangeInclusiveDays(f.dateFrom, f.dateTo);

  const revenue_trend = fillTrend(axisKeys, revMap, weekMode).map((x) => ({
    bucket: x.bucket,
    label: x.label,
    revenue_paise: x.value,
  }));
  const order_volume_trend = fillTrend(axisKeys, volMap2, weekMode).map((x) => ({
    bucket: x.bucket,
    label: x.label,
    order_count: x.value,
  }));

  const distRows = db
    .select({
      t: orders.orderType,
      c: sql<number>`count(*)`,
    })
    .from(orders)
    .where(
      and(
        eq(orders.branchId, branchId),
        inArray(orders.status, ["PENDING", "IN_PROCESS", "COMPLETED", "BILLED"]),
        gte(orders.createdAt, startIso),
        lte(orders.createdAt, endIso)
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
    revenue_trend,
    order_volume_trend,
    order_type_distribution,
    order_type_filter_active: f.orderType !== "ALL",
  };
};

const buildTopItems = (branchId: string, startIso: string, endIso: string, f: Parsed, by: "quantity" | "revenue") => {
  const db = getDb();
  const baseWhere = and(
    eq(orders.branchId, branchId),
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
              eq(receipts.branchId, branchId),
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

  const compRows = db
    .select({
      secs: sql<number>`(julianday(${orders.completedAt}) - julianday(${orders.createdAt})) * 86400.0`,
    })
    .from(orders)
    .where(
      and(
        eq(orders.branchId, branchId),
        isNotNull(orders.completedAt),
        gte(orders.createdAt, startIso),
        lte(orders.createdAt, endIso),
        f.orderType === "ALL" ? undefined : eq(orders.orderType, f.orderType)
      )
    )
    .all();
  const secsList = compRows.map((r) => Number(r.secs)).filter((s) => Number.isFinite(s) && s >= 0);
  const average_completion_time_seconds =
    secsList.length > 0 ? Math.round(secsList.reduce((a, b) => a + b, 0) / secsList.length) : null;

  let average_table_turnaround_seconds: number | null = null;
  if (businessType === "DINE_IN") {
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
          eq(orders.branchId, branchId),
          eq(orders.orderType, "DINE_IN"),
          isNotNull(orders.tableId),
          ne(receipts.status, "VOID"),
          gte(receipts.billedAt, startIso),
          lte(receipts.billedAt, endIso)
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
        eq(orders.branchId, branchId),
        inArray(orders.status, ["PENDING", "IN_PROCESS", "COMPLETED", "BILLED"]),
        gte(orders.createdAt, startIso),
        lte(orders.createdAt, endIso),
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
  const minCreated = Math.min(...chunk.map((c) => new Date(c.createdAt).getTime()));
  const maxBilled = Math.max(...chunk.map((c) => new Date(c.billedAt).getTime()));
  const sec = (maxBilled - minCreated) / 1000;
  if (sec >= 0) {
    out.push(sec);
  }
};

const buildFinancialRisk = (branchId: string, startIso: string, endIso: string, tz: string, f: Parsed) => {
  const db = getDb();
  const weekMode = useWeekBuckets(f.dateFrom, f.dateTo);
  const axisKeys = weekMode
    ? allWeekKeysBetween(tz, f.dateFrom, f.dateTo)
    : rangeInclusiveDays(f.dateFrom, f.dateTo);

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

  const reopenedRows = db
    .select({
      t: sql<string>`coalesce(${receipts.reopenedAt}, ${receipts.billedAt})`,
    })
    .from(receipts)
    .innerJoin(orders, eq(receipts.orderId, orders.id))
    .where(and(base, reopenedPredicate))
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
        eq(receipts.branchId, branchId),
        eq(receipts.status, "VOID"),
        isNotNull(receipts.voidedAt),
        gte(receipts.voidedAt, startIso),
        lte(receipts.voidedAt, endIso),
        eq(orders.branchId, branchId),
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
    consumption_by_ingredient: consRows.map((r) => ({
      ingredient_id: r.iid,
      name: r.name,
      unit: r.unit,
      total_quantity: Number(r.q),
    })),
    wastage_by_ingredient: wastRows.map((r) => ({
      ingredient_id: r.iid,
      name: r.name,
      unit: r.unit,
      total_quantity: Number(r.q),
    })),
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
  if (!outlet) {
    sendError(res, 500, "SERVER_ERROR", "Outlet not configured.");
    return;
  }
  const tz = outlet.timezone || "UTC";
  const startIso = new Date(outletLocalDayStartMs(tz, parsed.dateFrom)).toISOString();
  const endIso = new Date(outletLocalDayEndMs(tz, parsed.dateTo)).toISOString();
  const key = cacheKeyMain(parsed, "overview");
  if (wantRefresh(req)) {
    invalidateAnalyticsCache();
  } else if (serveCached(res, key)) {
    return;
  }
  const payload = {
    ...buildOverview(outlet.branchId, startIso, endIso, tz, parsed),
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
  if (!outlet) {
    sendError(res, 500, "SERVER_ERROR", "Outlet not configured.");
    return;
  }
  const tz = outlet.timezone || "UTC";
  const startIso = new Date(outletLocalDayStartMs(tz, parsed.dateFrom)).toISOString();
  const endIso = new Date(outletLocalDayEndMs(tz, parsed.dateTo)).toISOString();
  const key = cacheKeyMain(parsed, "sales");
  if (wantRefresh(req)) {
    invalidateAnalyticsCache();
  } else if (serveCached(res, key)) {
    return;
  }
  const payload = buildSales(outlet.branchId, startIso, endIso, tz, parsed);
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
      .where(eq(orders.branchId, outlet.branchId))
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
  const startIso = new Date(outletLocalDayStartMs(tz, parsed.dateFrom)).toISOString();
  const endIso = new Date(outletLocalDayEndMs(tz, parsed.dateTo)).toISOString();
  const key = cacheKeyMain(parsed, `top-${by}`);
  if (wantRefresh(req)) {
    invalidateAnalyticsCache();
  } else if (serveCached(res, key)) {
    return;
  }
  const payload = buildTopItems(outlet.branchId, startIso, endIso, parsed, by);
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
  if (!outlet) {
    sendError(res, 500, "SERVER_ERROR", "Outlet not configured.");
    return;
  }
  const tz = outlet.timezone || "UTC";
  const startIso = new Date(outletLocalDayStartMs(tz, parsed.dateFrom)).toISOString();
  const endIso = new Date(outletLocalDayEndMs(tz, parsed.dateTo)).toISOString();
  const key = cacheKeyMain(parsed, "operational");
  if (wantRefresh(req)) {
    invalidateAnalyticsCache();
  } else if (serveCached(res, key)) {
    return;
  }
  const payload = buildOperational(outlet.branchId, startIso, endIso, tz, parsed, outlet.businessType);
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
  if (!outlet) {
    sendError(res, 500, "SERVER_ERROR", "Outlet not configured.");
    return;
  }
  const tz = outlet.timezone || "UTC";
  const startIso = new Date(outletLocalDayStartMs(tz, parsed.dateFrom)).toISOString();
  const endIso = new Date(outletLocalDayEndMs(tz, parsed.dateTo)).toISOString();
  const key = cacheKeyMain(parsed, "financial");
  if (wantRefresh(req)) {
    invalidateAnalyticsCache();
  } else if (serveCached(res, key)) {
    return;
  }
  const payload = buildFinancialRisk(outlet.branchId, startIso, endIso, tz, parsed);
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
  if (!outlet) {
    sendError(res, 500, "SERVER_ERROR", "Outlet not configured.");
    return;
  }
  const tz = outlet.timezone || "UTC";
  const startIso = new Date(outletLocalDayStartMs(tz, dateFrom)).toISOString();
  const endIso = new Date(outletLocalDayEndMs(tz, dateTo)).toISOString();
  const key = cacheKeyInv(dateFrom, dateTo);
  if (wantRefresh(req)) {
    invalidateAnalyticsCache();
  } else if (serveCached(res, key)) {
    return;
  }
  const payload = buildInventory(outlet.branchId, startIso, endIso);
  const computedAtMs = Date.now();
  analyticsCacheSet(key, payload, computedAtMs);
  sendSuccess(res, { ...payload, computed_at: new Date(computedAtMs).toISOString() });
});
