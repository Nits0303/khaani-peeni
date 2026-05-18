import { and, eq, or, sql } from "drizzle-orm";
import type { AppDatabase } from "../db";
import { banquetBookings } from "../db/schema";
import { branchEqLex } from "./promo-evaluator";
import { outletLocalDateString } from "./outlet-time";

/**
 * Mark `upcoming` banquet bookings whose event date is before today (outlet
 * calendar) as `completed` so they leave upcoming lists and analytics.
 */
export const expirePastUpcomingBanquetBookings = (
  db: AppDatabase,
  branchId: string,
  timezone: string
): number => {
  const today = outletLocalDateString(timezone);
  const now = new Date().toISOString();
  const result = db
    .update(banquetBookings)
    .set({ status: "completed", updatedAt: now })
    .where(
      and(
        eq(banquetBookings.status, "upcoming"),
        sql`substr(${banquetBookings.startTime}, 1, 10) < ${today}`,
        or(branchEqLex(banquetBookings.branchId, branchId), sql`${banquetBookings.branchId} IS NULL`)
      )
    )
    .run();
  return result.changes ?? 0;
};
