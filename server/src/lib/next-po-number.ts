import { desc, like, sql } from "drizzle-orm";
import type { getDb } from "../db";
import { purchaseOrders } from "../db/schema";
import { branchEqLex } from "./promo-evaluator";

/**
 * Generates the next purchase order number for a branch in the format `PO-YYYYMM-XXXXX`
 * where XXXXX is a 5-digit zero-padded counter scoped per branch per month.
 *
 * Should be called inside a write transaction so the SELECT-then-INSERT remains
 * atomic from a business standpoint (best-effort; matches `nextDailyReceiptNumber`).
 */
export const nextPoNumber = (
  db: ReturnType<typeof getDb>,
  branchId: string,
  yearMonth: string
): string => {
  const prefix = `PO-${yearMonth}-`;
  const pattern = `${prefix}%`;
  const lastRow = db
    .select({ n: purchaseOrders.poNumber })
    .from(purchaseOrders)
    .where(sql`(${branchEqLex(purchaseOrders.branchId, branchId)}) AND ${like(purchaseOrders.poNumber, pattern)}`)
    .orderBy(desc(purchaseOrders.poNumber))
    .limit(1)
    .get();
  let next = 1;
  if (lastRow?.n) {
    const tail = lastRow.n.split("-").pop() ?? "";
    const parsed = Number.parseInt(tail, 10);
    if (Number.isInteger(parsed)) {
      next = parsed + 1;
    }
  }
  return `${prefix}${String(next).padStart(5, "0")}`;
};
