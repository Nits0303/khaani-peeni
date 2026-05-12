import { and, eq } from "drizzle-orm";
import type { AppDatabase } from "../db";
import { leaveRequests } from "../db/schema";

export const syncLeaveOnAttendance = (
  userId: number,
  date: string,
  reviewerId: number,
  branchId: string,
  db: AppDatabase
): void => {
  const pending = db
    .select({ id: leaveRequests.id })
    .from(leaveRequests)
    .where(
      and(
        eq(leaveRequests.userId, userId),
        eq(leaveRequests.branchId, branchId),
        eq(leaveRequests.date, date),
        eq(leaveRequests.status, "PENDING")
      )
    )
    .get();
  if (!pending) {
    return;
  }
  db
    .update(leaveRequests)
    .set({
      status: "APPROVED",
      reviewedBy: reviewerId,
      reviewedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    })
    .where(eq(leaveRequests.id, pending.id))
    .run();
};
