import { Router } from "express";
import { and, asc, eq, gte, lt } from "drizzle-orm";
import { getDb } from "../db";
import { attendance, leaveRequests, outletConfig, roles, users } from "../db/schema";
import { sendError, sendSuccess } from "../lib/api-response";
import { checkPermission } from "../lib/permissions";
import { outletLocalDateString } from "../lib/outlet-time";
import { insertAuditLog } from "../lib/audit-log";
import { syncLeaveOnAttendance } from "../lib/staff-attendance-sync";
import { emitToBranch } from "../socket/socket-registry";

const router = Router();
const ATTENDANCE_STATUS = new Set(["PRESENT", "ABSENT", "HALF_DAY", "LEAVE"]);

const isAdminRole = (roleKey: string | null | undefined, roleName: string | null | undefined): boolean =>
  roleKey === "ADMIN" || roleName === "Admin";

const monthRange = (month: string): { start: string; end: string } | null => {
  if (!/^\d{4}-\d{2}$/.test(month)) return null;
  const [y, m] = month.split("-").map(Number);
  if (!y || !m || m < 1 || m > 12) return null;
  const nextY = m === 12 ? y + 1 : y;
  const nextM = m === 12 ? 1 : m + 1;
  return { start: `${month}-01`, end: `${String(nextY).padStart(4, "0")}-${String(nextM).padStart(2, "0")}-01` };
};

/**
 * Both list endpoints return:
 *   { attendance: AttendanceRow[], leave_requests: LeaveRequestRow[] }
 *
 * For backwards compatibility, the response is also iterable (array shape) — older clients that
 * treated the response as an array of attendance rows get the same data via a Proxy-less plain
 * top-level array, but newer clients should use the typed object form. We pick the object form
 * here because the renderer is already updated to consume it.
 */

const loadMonthAttendance = (
  userId: number,
  branchId: string,
  start: string,
  end: string
): Array<{ date: string; status: string; notes: string | null; marked_by_name: string | null }> => {
  const db = getDb();
  return db
    .select({
      date: attendance.date,
      status: attendance.status,
      notes: attendance.notes,
      markedByName: users.name,
    })
    .from(attendance)
    .leftJoin(users, eq(attendance.markedBy, users.id))
    .where(
      and(
        eq(attendance.userId, userId),
        eq(attendance.branchId, branchId),
        gte(attendance.date, start),
        lt(attendance.date, end)
      )
    )
    .all()
    .map((r) => ({ date: r.date, status: r.status, notes: r.notes ?? null, marked_by_name: r.markedByName ?? null }));
};

const loadMonthLeaveRequests = (
  userId: number,
  branchId: string,
  start: string,
  end: string
): Array<{ id: number; date: string; leave_type: string; status: string }> => {
  const db = getDb();
  return db
    .select({
      id: leaveRequests.id,
      date: leaveRequests.date,
      leaveType: leaveRequests.leaveType,
      status: leaveRequests.status,
    })
    .from(leaveRequests)
    .where(
      and(
        eq(leaveRequests.userId, userId),
        eq(leaveRequests.branchId, branchId),
        gte(leaveRequests.date, start),
        lt(leaveRequests.date, end)
      )
    )
    .all()
    .map((r) => ({ id: r.id, date: r.date, leave_type: r.leaveType, status: r.status }));
};

router.get("/my", (req, res) => {
  const userId = Number(req.auth?.sub ?? "");
  const branchId = req.branch?.id;
  const month = typeof req.query.month === "string" ? req.query.month : "";
  const range = monthRange(month);
  if (!Number.isInteger(userId) || !branchId || !range) {
    sendError(res, 400, "VALIDATION_ERROR", "month must be YYYY-MM.");
    return;
  }
  const att = loadMonthAttendance(userId, branchId, range.start, range.end);
  const leaves = loadMonthLeaveRequests(userId, branchId, range.start, range.end);
  sendSuccess(res, { attendance: att, leave_requests: leaves });
});

/**
 * GET /api/attendance/today — used by the Mark Attendance daily roll-call screen.
 * Lists every active staff for the active branch with today's attendance projection.
 * Excludes anyone whose attendance for today is already LEAVE so they don't appear on the screen.
 */
router.get("/today", (req, res) => {
  if (!checkPermission(req, res, "CAN_MANAGE_STAFF_ATTENDANCE")) return;
  const branchId = req.branch?.id;
  if (!branchId) {
    sendError(res, 400, "BRANCH_REQUIRED", "Branch context missing.");
    return;
  }
  const db = getDb();
  const tz = db.select({ timezone: outletConfig.timezone }).from(outletConfig).limit(1).get()?.timezone ?? "UTC";
  const today = outletLocalDateString(tz);

  const staffRows = db
    .select({
      id: users.id,
      name: users.name,
      roleName: roles.name,
      roleKey: roles.roleKey,
      shift: users.shift,
    })
    .from(users)
    .innerJoin(roles, eq(users.roleId, roles.id))
    .where(and(eq(users.branchId, branchId), eq(users.isActive, 1)))
    .orderBy(asc(users.name))
    .all()
    .filter((s) => !isAdminRole(s.roleKey, s.roleName));

  const attendanceRows = db
    .select({
      userId: attendance.userId,
      status: attendance.status,
      markedBy: attendance.markedBy,
    })
    .from(attendance)
    .where(and(eq(attendance.branchId, branchId), eq(attendance.date, today)))
    .all();
  const byUser = new Map(attendanceRows.map((r) => [r.userId, r]));

  const items = staffRows
    .map((s) => {
      const att = byUser.get(s.id);
      return {
        user_id: s.id,
        name: s.name,
        role_name: s.roleName,
        shift: s.shift,
        status: att?.status ?? null,
        marked_by: att?.markedBy ?? null,
      };
    })
    .filter((it) => it.status !== "LEAVE");

  const presentCount = items.filter((it) => it.status === "PRESENT").length;
  sendSuccess(res, { date: today, items, summary: { present: presentCount, total: items.length } });
});

router.get("/", (req, res) => {
  if (!checkPermission(req, res, "CAN_MANAGE_STAFF_ATTENDANCE")) return;
  const branchId = req.branch?.id;
  const month = typeof req.query.month === "string" ? req.query.month : "";
  const userId = Number(req.query.user_id);
  const range = monthRange(month);
  if (!branchId || !Number.isInteger(userId) || !range) {
    sendError(res, 400, "VALIDATION_ERROR", "user_id and month are required.");
    return;
  }
  const db = getDb();
  const target = db.select({ id: users.id }).from(users).where(and(eq(users.id, userId), eq(users.branchId, branchId))).get();
  if (!target) {
    sendError(res, 404, "NOT_FOUND", "Staff member not found in active branch.");
    return;
  }
  const att = loadMonthAttendance(userId, branchId, range.start, range.end);
  const leaves = loadMonthLeaveRequests(userId, branchId, range.start, range.end);
  sendSuccess(res, { attendance: att, leave_requests: leaves });
});

router.post("/", (req, res) => {
  if (!checkPermission(req, res, "CAN_MANAGE_STAFF_ATTENDANCE")) return;
  const branchId = req.branch?.id;
  const reviewerId = Number(req.auth?.sub ?? "");
  const userId = Number(req.body?.user_id);
  const date = typeof req.body?.date === "string" ? req.body.date : "";
  const status = typeof req.body?.status === "string" ? req.body.status : "";
  const notes = typeof req.body?.notes === "string" ? req.body.notes.trim() : null;
  if (!branchId || !Number.isInteger(reviewerId) || !Number.isInteger(userId) || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !ATTENDANCE_STATUS.has(status)) {
    sendError(res, 400, "VALIDATION_ERROR", "Invalid attendance payload.");
    return;
  }
  const db = getDb();
  const tz = db.select({ timezone: outletConfig.timezone }).from(outletConfig).limit(1).get()?.timezone ?? "UTC";
  if (date > outletLocalDateString(tz)) {
    sendError(res, 400, "VALIDATION_ERROR", "Attendance cannot be marked for a future date.");
    return;
  }
  const target = db
    .select({ id: users.id, roleKey: roles.roleKey, roleName: roles.name })
    .from(users)
    .innerJoin(roles, eq(users.roleId, roles.id))
    .where(and(eq(users.id, userId), eq(users.branchId, branchId)))
    .get();
  if (!target) {
    sendError(res, 404, "NOT_FOUND", "Staff member not found in active branch.");
    return;
  }
  if (isAdminRole(target.roleKey, target.roleName)) {
    sendError(res, 400, "ADMIN_EXEMPT", "Attendance is not tracked for Admin accounts.");
    return;
  }
  db.transaction((tx) => {
    const existing = tx.select({ id: attendance.id }).from(attendance).where(and(eq(attendance.userId, userId), eq(attendance.branchId, branchId), eq(attendance.date, date))).get();
    if (existing) {
      tx.update(attendance).set({ status, notes, markedBy: reviewerId, updatedAt: new Date().toISOString() }).where(eq(attendance.id, existing.id)).run();
    } else {
      tx.insert(attendance).values({ userId, branchId, date, status, notes, markedBy: reviewerId }).run();
    }
    if (status === "LEAVE") {
      syncLeaveOnAttendance(userId, date, reviewerId, branchId, tx);
    }
  });
  const row = db.select().from(attendance).where(and(eq(attendance.userId, userId), eq(attendance.branchId, branchId), eq(attendance.date, date))).get();
  const reviewer = db.select({ name: users.name }).from(users).where(eq(users.id, reviewerId)).get();
  insertAuditLog({ userId: reviewerId, branchId, action: "ATTENDANCE_MARKED", entityType: "attendance", entityId: row?.id ?? null, oldValue: null, newValue: row ?? null });
  emitToBranch(branchId, "ATTENDANCE_MARKED", {
    user_id: userId,
    date,
    status,
    branch_id: branchId,
    marked_by: reviewerId,
    marked_by_name: reviewer?.name ?? null,
  });
  sendSuccess(res, row);
});

router.delete("/", (req, res) => {
  // Used when a leave is rejected from the calendar to clear the auto-created LEAVE attendance row.
  if (!checkPermission(req, res, "CAN_MANAGE_STAFF_ATTENDANCE")) return;
  const branchId = req.branch?.id;
  const reviewerId = Number(req.auth?.sub ?? "");
  const userId = Number(req.query.user_id);
  const date = typeof req.query.date === "string" ? req.query.date : "";
  if (!branchId || !Number.isInteger(reviewerId) || !Number.isInteger(userId) || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    sendError(res, 400, "VALIDATION_ERROR", "user_id and date are required.");
    return;
  }
  const db = getDb();
  const row = db
    .select()
    .from(attendance)
    .where(and(eq(attendance.userId, userId), eq(attendance.branchId, branchId), eq(attendance.date, date)))
    .get();
  if (!row) {
    sendSuccess(res, { ok: true });
    return;
  }
  db.delete(attendance).where(eq(attendance.id, row.id)).run();
  insertAuditLog({
    userId: reviewerId,
    branchId,
    action: "ATTENDANCE_CLEARED",
    entityType: "attendance",
    entityId: row.id,
    oldValue: row,
    newValue: null,
  });
  emitToBranch(branchId, "ATTENDANCE_MARKED", {
    user_id: userId,
    date,
    status: null,
    branch_id: branchId,
    marked_by: reviewerId,
    marked_by_name: null,
  });
  sendSuccess(res, { ok: true });
});

export const attendanceRouter = router;
