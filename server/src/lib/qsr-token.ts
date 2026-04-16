import { and, eq, isNotNull, max } from "drizzle-orm";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { orders } from "../db/schema";
import type { schema } from "../db/schema";
import { outletLocalDateString } from "./outlet-time";

type Db = BetterSQLite3Database<typeof schema>;

let memServiceDate: string | null = null;
let memNextToken: number | null = null;

const resetMemIfDateChanged = (today: string): void => {
  if (memServiceDate !== today) {
    memServiceDate = today;
    memNextToken = null;
  }
};

const maxTokenFromDb = (db: Db, branchId: string, serviceDate: string): number => {
  const row = db
    .select({ m: max(orders.tokenNumber) })
    .from(orders)
    .where(
      and(
        eq(orders.branchId, branchId),
        eq(orders.serviceDate, serviceDate),
        eq(orders.orderType, "TAKEAWAY"),
        isNotNull(orders.tokenNumber)
      )
    )
    .get();
  const v = row?.m;
  return typeof v === "number" ? v : 0;
};

/** Next daily QSR token for branch + outlet-local service date; keeps in-memory counter until date rolls. */
export const nextQsrTokenNumber = (db: Db, branchId: string, timezone: string): number => {
  const today = outletLocalDateString(timezone);
  resetMemIfDateChanged(today);
  if (memNextToken === null) {
    const fromDb = maxTokenFromDb(db, branchId, today);
    memNextToken = fromDb + 1;
  }
  const n = memNextToken;
  memNextToken = n + 1;
  return n;
};

export const startQsrTokenMidnightWatcher = (getTimezone: () => string): (() => void) => {
  const id = setInterval(() => {
    const tz = getTimezone();
    const today = outletLocalDateString(tz);
    if (memServiceDate !== null && memServiceDate !== today) {
      memServiceDate = today;
      memNextToken = null;
    }
  }, 60_000);
  return () => clearInterval(id);
};
