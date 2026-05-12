import { Router } from "express";
import { and, asc, desc, eq } from "drizzle-orm";
import { getDb } from "../db";
import { attendance, leaveRequests, outletConfig, users } from "../db/schema";
import { sendError, sendSuccess } from "../lib/api-response";
import { checkPermission } from "../lib/permissions";
import { outletLocalDateString } from "../lib/outlet-time";
import { insertAuditLog } from "../lib/audit-log";
import { syncLeaveOnAttendance } from "../lib/staff-attendance-sync";
import { emitToBranch } from "../socket/socket-registry";

const router = Router();
const LEAVE_TYPES = new Set(["FULL_DAY", "HALF_DAY"]);

router.get("/my", (req, res) => {
  const branchId = req.branch?.id;
  const userId = Number(req.auth?.sub ?? "");
  const page = Math.max(1, Number(req.query.page ?? 1) || 1);
  const limit = Math.min(50, Math.max(1, Number(req.query.limit ?? 10) || 10));
  if (!branchId || !Number.isInteger(userId)) {
    sendError(res, 401, "AUTH_REQUIRED", "Authentication required.");
    return;
  }
  const db = getDb();
  const rows = db
    .select({
      id: leaveRequests.id,
      userId: leaveRequests.userId,
      branchId: leaveRequests.branchId,
      date: leaveRequests.date,
      leaveType: leaveRequests.leaveType,
      status: leaveRequests.status,
      reason: leaveRequests.reason,
      reviewedBy: leaveRequests.reviewedBy,
      reviewedAt: leaveRequests.reviewedAt,
      reviewedByName: users.name,
      createdAt: leaveRequests.createdAt,
      updatedAt: leaveRequests.updatedAt,
    })
    .from(leaveRequests)
    .leftJoin(users, eq(leaveRequests.reviewedBy, users.id))
    .where(and(eq(leaveRequests.branchId, branchId), eq(leaveRequests.userId, userId)))
    .orderBy(desc(leaveRequests.date))
    .limit(limit)
    .offset((page - 1) * limit)
    .all();
  sendSuccess(res, rows);
});

router.post("/", (req, res) => {
  const branchId = req.branch?.id;
  const userId = Number(req.auth?.sub ?? "");
  const date = typeof req.body?.date === "string" ? req.body.date : "";
  const leaveType = typeof req.body?.leave_type === "string" ? req.body.leave_type : "";
  const reason = typeof req.body?.reason === "string" ? req.body.reason.trim() : null;
  if (!branchId || !Number.isInteger(userId) || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !LEAVE_TYPES.has(leaveType)) {
    sendError(res, 400, "VALIDATION_ERROR", "Invalid leave request payload.");
    return;
  }
  const db = getDb();
  const tz = db.select({ timezone: outletConfig.timezone }).from(outletConfig).limit(1).get()?.timezone ?? "UTC";
  if (date < outletLocalDateString(tz)) {
    sendError(res, 400, "VALIDATION_ERROR", "Leave date cannot be in the past.");
    return;
  }
  const dup = db.select({ id: leaveRequests.id }).from(leaveRequests).where(and(eq(leaveRequests.branchId, branchId), eq(leaveRequests.userId, userId), eq(leaveRequests.date, date))).get();
  if (dup) {
    sendError(res, 400, "DUPLICATE_LEAVE", "A leave request already exists for this date.");
    return;
  }
  const requester = db.select({ name: users.name }).from(users).where(eq(users.id, userId)).get();
  const ins = db.insert(leaveRequests).values({ userId, branchId, date, leaveType, status: "PENDING", reason }).run();
  const id = Number(ins.lastInsertRowid);
  const row = db.select().from(leaveRequests).where(eq(leaveRequests.id, id)).get();
  insertAuditLog({ userId, branchId, action: "LEAVE_REQUEST_SUBMITTED", entityType: "leave_request", entityId: id, oldValue: null, newValue: row ?? null });
  emitToBranch(branchId, "LEAVE_REQUESTED", {
    leave_request_id: id,
    user_id: userId,
    user_name: requester?.name ?? null,
    date,
    leave_type: leaveType,
    reason: reason ?? null,
    branch_id: branchId,
  });
  sendSuccess(res, row);
});

router.get("/", (req, res) => {
  if (!checkPermission(req, res, "CAN_MANAGE_LEAVE_REQUESTS")) return;
  const branchId = req.branch?.id;
  if (!branchId) return sendError(res, 400, "BRANCH_REQUIRED", "Branch context missing.");
  const page = Math.max(1, Number(req.query.page ?? 1) || 1);
  const limit = Math.min(50, Math.max(1, Number(req.query.limit ?? 10) || 10));
  const userId = req.query.user_id !== undefined ? Number(req.query.user_id) : undefined;
  const status = typeof req.query.status === "string" ? req.query.status : undefined;
  const db = getDb();
  const filters = [eq(leaveRequests.branchId, branchId)];
  if (Number.isInteger(userId)) filters.push(eq(leaveRequests.userId, userId!));
  if (status) filters.push(eq(leaveRequests.status, status));
  const rows = db
    .select({
      id: leaveRequests.id,
      userId: leaveRequests.userId,
      branchId: leaveRequests.branchId,
      date: leaveRequests.date,
      leaveType: leaveRequests.leaveType,
      status: leaveRequests.status,
      reason: leaveRequests.reason,
      reviewedBy: leaveRequests.reviewedBy,
      reviewedAt: leaveRequests.reviewedAt,
      reviewedByName: users.name,
      createdAt: leaveRequests.createdAt,
      updatedAt: leaveRequests.updatedAt,
    })
    .from(leaveRequests)
    .leftJoin(users, eq(leaveRequests.reviewedBy, users.id))
    .where(and(...filters))
    .orderBy(desc(leaveRequests.date))
    .limit(limit)
    .offset((page - 1) * limit)
    .all();
  sendSuccess(res, rows);
});

/** Pending leave requests for the active branch — used to drive the bell badge. */
router.get("/pending", (req, res) => {
  if (!checkPermission(req, res, "CAN_MANAGE_LEAVE_REQUESTS")) return;
  const branchId = req.branch?.id;
  if (!branchId) return sendError(res, 400, "BRANCH_REQUIRED", "Branch context missing.");
  const db = getDb();
  const rows = db
    .select({
      id: leaveRequests.id,
      userId: leaveRequests.userId,
      userName: users.name,
      date: leaveRequests.date,
      leaveType: leaveRequests.leaveType,
      reason: leaveRequests.reason,
      createdAt: leaveRequests.createdAt,
    })
    .from(leaveRequests)
    .innerJoin(users, eq(leaveRequests.userId, users.id))
    .where(and(eq(leaveRequests.branchId, branchId), eq(leaveRequests.status, "PENDING")))
    .orderBy(asc(leaveRequests.date))
    .all();
  sendSuccess(res, rows);
});

router.put("/:id/approve", (req, res) => {
  if (!checkPermission(req, res, "CAN_MANAGE_LEAVE_REQUESTS")) return;
  const branchId = req.branch?.id;
  const reviewerId = Number(req.auth?.sub ?? "");
  const id = Number(req.params.id);
  if (!branchId || !Number.isInteger(reviewerId) || !Number.isInteger(id)) {
    sendError(res, 400, "VALIDATION_ERROR", "Invalid request.");
    return;
  }
  const db = getDb();
  const row = db.select().from(leaveRequests).where(and(eq(leaveRequests.id, id), eq(leaveRequests.branchId, branchId))).get();
  if (!row) return sendError(res, 404, "NOT_FOUND", "Leave request not found.");
  db.transaction((tx) => {
    tx.update(leaveRequests).set({ status: "APPROVED", reviewedBy: reviewerId, reviewedAt: new Date().toISOString(), updatedAt: new Date().toISOString() }).where(eq(leaveRequests.id, id)).run();
    const existing = tx.select({ id: attendance.id }).from(attendance).where(and(eq(attendance.userId, row.userId), eq(attendance.branchId, branchId), eq(attendance.date, row.date))).get();
    if (existing) {
      tx.update(attendance).set({ status: "LEAVE", markedBy: reviewerId, updatedAt: new Date().toISOString() }).where(eq(attendance.id, existing.id)).run();
    } else {
      tx.insert(attendance).values({ userId: row.userId, branchId, date: row.date, status: "LEAVE", markedBy: reviewerId, notes: "Auto-updated from leave approval" }).run();
    }
    syncLeaveOnAttendance(row.userId, row.date, reviewerId, branchId, tx);
  });
  const updated = db.select().from(leaveRequests).where(eq(leaveRequests.id, id)).get();
  const reviewer = db.select({ name: users.name }).from(users).where(eq(users.id, reviewerId)).get();
  insertAuditLog({ userId: reviewerId, branchId, action: "LEAVE_REQUEST_APPROVED", entityType: "leave_request", entityId: id, oldValue: row, newValue: updated ?? null });
  emitToBranch(branchId, "ATTENDANCE_MARKED", {
    user_id: row.userId,
    date: row.date,
    status: "LEAVE",
    branch_id: branchId,
    marked_by: reviewerId,
    marked_by_name: reviewer?.name ?? null,
  });
  emitToBranch(branchId, "LEAVE_REQUEST_DECIDED", {
    leave_request_id: id,
    user_id: row.userId,
    date: row.date,
    decision: "APPROVED",
    branch_id: branchId,
  });
  sendSuccess(res, updated);
});

router.put("/:id/reject", (req, res) => {
  if (!checkPermission(req, res, "CAN_MANAGE_LEAVE_REQUESTS")) return;
  const branchId = req.branch?.id;
  const reviewerId = Number(req.auth?.sub ?? "");
  const id = Number(req.params.id);
  if (!branchId || !Number.isInteger(reviewerId) || !Number.isInteger(id)) {
    sendError(res, 400, "VALIDATION_ERROR", "Invalid request.");
    return;
  }
  const db = getDb();
  const row = db.select().from(leaveRequests).where(and(eq(leaveRequests.id, id), eq(leaveRequests.branchId, branchId))).get();
  if (!row) return sendError(res, 404, "NOT_FOUND", "Leave request not found.");
  db.update(leaveRequests).set({ status: "REJECTED", reviewedBy: reviewerId, reviewedAt: new Date().toISOString(), updatedAt: new Date().toISOString() }).where(eq(leaveRequests.id, id)).run();
  const updated = db.select().from(leaveRequests).where(eq(leaveRequests.id, id)).get();
  insertAuditLog({ userId: reviewerId, branchId, action: "LEAVE_REQUEST_REJECTED", entityType: "leave_request", entityId: id, oldValue: row, newValue: updated ?? null });
  emitToBranch(branchId, "LEAVE_REQUEST_DECIDED", {
    leave_request_id: id,
    user_id: row.userId,
    date: row.date,
    decision: "REJECTED",
    branch_id: branchId,
  });
  sendSuccess(res, updated);
});

export const leaveRequestsRouter = router;
