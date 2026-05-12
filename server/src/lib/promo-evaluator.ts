import { sql, type SQL } from "drizzle-orm";
import type { SQLiteColumn } from "drizzle-orm/sqlite-core";
import { getDb } from "../db";
import {
  items as menuItems,
  promoRuleCategories,
  promoRuleItems,
  promoRules,
  variants,
} from "../db/schema";
import { outletLocalDateString } from "./outlet-time";

const DAY_CODES = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"] as const;
type DayCode = (typeof DAY_CODES)[number];

/**
 * Branch IDs are declared TEXT in schema but legacy data may still appear as `"1.0"`. Use
 * the same tolerant comparison as the rest of the routes.
 */
export const branchEqLex = (col: SQLiteColumn, branchId: string): SQL<unknown> => {
  const norm = String(branchId).replace(/\.0$/, "").trim();
  return sql`(${col} = ${norm} OR ${col} = ${`${norm}.0`})`;
};

/** Outlet-local hour:minute as "HH:MM" for the given timezone. */
export const outletLocalHHMM = (timeZone: string, date: Date = new Date()): string => {
  try {
    return new Intl.DateTimeFormat("en-GB", {
      timeZone,
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(date);
  } catch {
    return date.toISOString().slice(11, 16);
  }
};

/** Outlet-local 3-letter day code ("MON".."SUN") for the given timezone. */
export const outletLocalDayCode = (timeZone: string, date: Date = new Date()): DayCode => {
  try {
    const formatted = new Intl.DateTimeFormat("en-US", {
      timeZone,
      weekday: "short",
    }).format(date);
    const upper = formatted.slice(0, 3).toUpperCase() as DayCode;
    return DAY_CODES.includes(upper) ? upper : "MON";
  } catch {
    return DAY_CODES[date.getUTCDay()] ?? "MON";
  }
};

const parseJsonArray = (raw: string | null | undefined): string[] => {
  if (!raw || typeof raw !== "string") {
    return [];
  }
  try {
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr.map((x) => String(x).toUpperCase().trim()) : [];
  } catch {
    return [];
  }
};

/** Service-mode normalization for the order_type column (DINE_IN | TAKEAWAY | QSR | DELIVERY | CLOUD_KITCHEN). */
export const normalizeServiceMode = (raw: string | null | undefined): string => {
  const s = String(raw ?? "").trim().toUpperCase();
  if (s === "DINE_IN") return "DINE_IN";
  if (s === "TAKEAWAY" || s === "QSR") return "TAKEAWAY";
  if (s === "DELIVERY" || s === "CLOUD_KITCHEN") return "DELIVERY";
  return s;
};

const isWithinTimeWindow = (now: string, from: string | null, to: string | null): boolean => {
  if (!from && !to) return true;
  if (!from || !to) return true;
  if (from === to) return true;
  if (from <= to) {
    return now >= from && now <= to;
  }
  return now >= from || now <= to;
};

const isWithinDateRange = (today: string, from: string | null, until: string | null): boolean => {
  if (from && today < from) return false;
  if (until && today > until) return false;
  return true;
};

interface PromoRuleRow {
  id: number;
  name: string;
  ruleMode: string;
  applicableDays: string | null;
  timeFrom: string | null;
  timeTo: string | null;
  effectiveFrom: string | null;
  effectiveUntil: string | null;
  appliesTo: string;
  excludedServiceModes: string | null;
  discountType: string;
  discountValue: number;
  applicationMode: string;
  isActive: number;
}

export interface ActivePromo {
  id: number;
  name: string;
  ruleMode: string;
  appliesTo: "ALL" | "CATEGORY" | "SPECIFIC";
  discountType: "PERCENTAGE" | "FLAT";
  discountValue: number;
  applicationMode: "ONE_BILL" | "PER_LINE";
  /** Item IDs covered by this rule (`appliesTo = ALL` returns null = every active item). */
  eligibleItemIds: Set<number> | null;
}

interface EvaluateOptions {
  branchId: string;
  serviceMode: string | null;
  /** Outlet timezone; falls back to UTC if missing. */
  timeZone: string;
  now?: Date;
}

/**
 * Returns every promo rule that is currently active for the branch given the outlet-local
 * day, time, effective date range and (optional) service mode. Rules with `appliesTo` of
 * CATEGORY or SPECIFIC have their eligible item IDs resolved here so the caller can use
 * one Set lookup per item without hitting the DB again.
 */
export const evaluateActivePromos = ({
  branchId,
  serviceMode,
  timeZone,
  now,
}: EvaluateOptions): ActivePromo[] => {
  const db = getDb();
  const tz = timeZone && String(timeZone).trim() ? String(timeZone) : "UTC";
  const ref = now ?? new Date();
  const today = outletLocalDateString(tz, ref);
  const hhmm = outletLocalHHMM(tz, ref);
  const dayCode = outletLocalDayCode(tz, ref);
  const normalizedMode = serviceMode ? normalizeServiceMode(serviceMode) : null;

  const rows = db
    .select({
      id: promoRules.id,
      name: promoRules.name,
      ruleMode: promoRules.ruleMode,
      applicableDays: promoRules.applicableDays,
      timeFrom: promoRules.timeFrom,
      timeTo: promoRules.timeTo,
      effectiveFrom: promoRules.effectiveFrom,
      effectiveUntil: promoRules.effectiveUntil,
      appliesTo: promoRules.appliesTo,
      excludedServiceModes: promoRules.excludedServiceModes,
      discountType: promoRules.discountType,
      discountValue: promoRules.discountValue,
      applicationMode: promoRules.applicationMode,
      isActive: promoRules.isActive,
    })
    .from(promoRules)
    .where(sql`${branchEqLex(promoRules.branchId, branchId)} AND ${promoRules.isActive} = 1`)
    .all() as PromoRuleRow[];

  const out: ActivePromo[] = [];

  for (const r of rows) {
    if (!isWithinDateRange(today, r.effectiveFrom, r.effectiveUntil)) continue;

    if (r.ruleMode === "TIME_BASED" || r.ruleMode === "COMBINED") {
      if (!isWithinTimeWindow(hhmm, r.timeFrom, r.timeTo)) continue;
    }
    if (r.ruleMode === "DAY_BASED" || r.ruleMode === "COMBINED") {
      const days = parseJsonArray(r.applicableDays);
      if (days.length > 0 && !days.includes(dayCode)) continue;
    }

    if (normalizedMode) {
      const excluded = parseJsonArray(r.excludedServiceModes).map(normalizeServiceMode);
      if (excluded.includes(normalizedMode)) continue;
    }

    let eligibleItemIds: Set<number> | null = null;
    const appliesTo = (r.appliesTo === "CATEGORY" || r.appliesTo === "SPECIFIC" ? r.appliesTo : "ALL") as
      | "ALL"
      | "CATEGORY"
      | "SPECIFIC";

    if (appliesTo === "CATEGORY") {
      const ids = db
        .select({ itemId: menuItems.id })
        .from(promoRuleCategories)
        .innerJoin(menuItems, sql`${promoRuleCategories.categoryId} = ${menuItems.categoryId}`)
        .where(sql`${promoRuleCategories.promoRuleId} = ${r.id}`)
        .all();
      eligibleItemIds = new Set(ids.map((x) => x.itemId).filter((x): x is number => Number.isInteger(x)));
    } else if (appliesTo === "SPECIFIC") {
      const ids = db
        .select({ itemId: promoRuleItems.itemId })
        .from(promoRuleItems)
        .where(sql`${promoRuleItems.promoRuleId} = ${r.id}`)
        .all();
      eligibleItemIds = new Set(ids.map((x) => x.itemId).filter((x): x is number => Number.isInteger(x)));
    }

    out.push({
      id: r.id,
      name: r.name,
      ruleMode: r.ruleMode,
      appliesTo,
      discountType: r.discountType === "FLAT" ? "FLAT" : "PERCENTAGE",
      discountValue: r.discountValue,
      applicationMode: r.applicationMode === "PER_LINE" ? "PER_LINE" : "ONE_BILL",
      eligibleItemIds,
    });
  }

  return out;
};

export interface PromoLineInput {
  /** Variant id of the line; resolved to `itemId` when needed. */
  variantId: number;
  /** Pre-tax line total (price × qty + modifier totals). */
  lineTotalPaise: number;
}

interface InternalLine {
  itemId: number;
  lineTotalPaise: number;
}

const resolveItemIds = (variantIds: number[]): Map<number, number> => {
  if (variantIds.length === 0) return new Map();
  const db = getDb();
  const rows = db
    .select({ id: variants.id, itemId: variants.itemId })
    .from(variants)
    .where(sql`${variants.id} IN (${sql.join(variantIds, sql`, `)})`)
    .all();
  return new Map(rows.map((r) => [r.id, r.itemId]));
};

/**
 * Compute the total discount amount in paise that this promo would apply against the
 * given lines. Returns 0 if there are no eligible lines.
 *
 * For PERCENTAGE: `discountValue` is percent × 100 (e.g. 1000 = 10%).
 * For FLAT in ONE_BILL: capped to the eligible-line subtotal.
 * For FLAT in PER_LINE: applied against each eligible line, but each line is capped at
 * its own total so PER_LINE FLAT effectively equals "₹X off each matching line".
 */
export const computePromoDiscountPaise = (
  promo: ActivePromo,
  lines: PromoLineInput[]
): number => {
  if (!lines.length) return 0;
  const variantIdToItemId = resolveItemIds([...new Set(lines.map((l) => l.variantId))]);
  const eligible: InternalLine[] = [];
  for (const ln of lines) {
    const itemId = variantIdToItemId.get(ln.variantId);
    if (itemId == null) continue;
    if (promo.eligibleItemIds && !promo.eligibleItemIds.has(itemId)) continue;
    if (ln.lineTotalPaise <= 0) continue;
    eligible.push({ itemId, lineTotalPaise: ln.lineTotalPaise });
  }
  if (!eligible.length) return 0;

  if (promo.applicationMode === "PER_LINE") {
    let total = 0;
    for (const ln of eligible) {
      total +=
        promo.discountType === "PERCENTAGE"
          ? Math.floor((ln.lineTotalPaise * promo.discountValue) / 10000)
          : Math.min(promo.discountValue, ln.lineTotalPaise);
    }
    return total;
  }

  const eligibleSubtotal = eligible.reduce((s, l) => s + l.lineTotalPaise, 0);
  if (promo.discountType === "PERCENTAGE") {
    return Math.floor((eligibleSubtotal * promo.discountValue) / 10000);
  }
  return Math.min(promo.discountValue, eligibleSubtotal);
};
