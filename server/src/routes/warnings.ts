import { Router } from "express";
import { and, desc, eq } from "drizzle-orm";
import { getDb } from "../db";
import { roles, users, warnings } from "../db/schema";
import { sendError, sendSuccess } from "../lib/api-response";
import { checkPermission } from "../lib/permissions";
import { insertAuditLog } from "../lib/audit-log";
import { emitToUser } from "../socket/socket-registry";

const router = Router();
const SEVERITIES = new Set(["LOW", "MEDIUM", "HIGH"]);

router.get("/", (req, res) => {
  const branchId = req.branch?.id;
  const requesterId = Number(req.auth?.sub ?? "");
  if (!branchId || !Number.isInteger(requesterId)) {
    sendError(res, 401, "AUTH_REQUIRED", "Authentication required.");
    return;
  }
  const db = getDb();
  const canCreateWarning = (req.auth?.permissions ?? []).includes("CAN_CREATE_WARNING");
  const queryUserId = Number(req.query.user_id);
  const targetUserId = canCreateWarning && Number.isInteger(queryUserId) ? queryUserId : requesterId;
  const rows = db
    .select({
      id: warnings.id,
      userId: warnings.userId,
      message: warnings.message,
      severity: warnings.severity,
      createdAt: warnings.createdAt,
      issuerName: users.name,
    })
    .from(warnings)
    .innerJoin(users, eq(warnings.createdBy, users.id))
    .where(and(eq(warnings.branchId, branchId), eq(warnings.userId, targetUserId)))
    .orderBy(desc(warnings.createdAt))
    .all();
  sendSuccess(res, rows);
});

router.post("/", (req, res) => {
  if (!checkPermission(req, res, "CAN_CREATE_WARNING")) return;
  const branchId = req.branch?.id;
  const requesterId = Number(req.auth?.sub ?? "");
  const targetUserId = Number(req.body?.user_id);
  const severity = typeof req.body?.severity === "string" ? req.body.severity : "";
  const message = typeof req.body?.message === "string" ? req.body.message.trim() : "";
  if (!branchId || !Number.isInteger(requesterId) || !Number.isInteger(targetUserId) || !SEVERITIES.has(severity) || !message) {
    sendError(res, 400, "VALIDATION_ERROR", "Invalid warning payload.");
    return;
  }
  const db = getDb();
  const requester = db.select({ roleId: users.roleId, name: users.name }).from(users).where(and(eq(users.id, requesterId), eq(users.branchId, branchId))).get();
  const target = db
    .select({ id: users.id, roleKey: roles.roleKey, name: users.name })
    .from(users)
    .innerJoin(roles, eq(users.roleId, roles.id))
    .where(and(eq(users.id, targetUserId), eq(users.branchId, branchId)))
    .get();
  if (!requester || !target) {
    sendError(res, 404, "NOT_FOUND", "Staff member not found in active branch.");
    return;
  }
  const requesterRole = db.select({ roleKey: roles.roleKey }).from(roles).where(eq(roles.id, requester.roleId)).get();
  if (requesterRole?.roleKey === "MANAGER" && target.roleKey === "ADMIN") {
    sendError(res, 403, "FORBIDDEN", "Manager cannot issue warnings to Admin.");
    return;
  }
  const ins = db.insert(warnings).values({ userId: targetUserId, branchId, message, severity, createdBy: requesterId }).run();
  const warningId = Number(ins.lastInsertRowid);
  const row = db.select().from(warnings).where(eq(warnings.id, warningId)).get();
  insertAuditLog({ userId: requesterId, branchId, action: "WARNING_ISSUED", entityType: "warning", entityId: warningId, oldValue: null, newValue: row ?? null });
  emitToUser(targetUserId, "WARNING_ISSUED", { severity, issuer_name: requester.name, message_preview: message.slice(0, 100) });
  sendSuccess(res, row);
});

router.delete("/:id", (req, res) => {
  if (!checkPermission(req, res, "CAN_MANAGE_STAFF")) return;
  const branchId = req.branch?.id;
  const requesterId = Number(req.auth?.sub ?? "");
  const id = Number(req.params.id);
  if (!branchId || !Number.isInteger(requesterId) || !Number.isInteger(id)) {
    sendError(res, 400, "VALIDATION_ERROR", "Invalid warning id.");
    return;
  }
  const db = getDb();
  const row = db.select().from(warnings).where(and(eq(warnings.id, id), eq(warnings.branchId, branchId))).get();
  if (!row) return sendError(res, 404, "NOT_FOUND", "Warning not found.");
  db.delete(warnings).where(eq(warnings.id, id)).run();
  insertAuditLog({ userId: requesterId, branchId, action: "WARNING_DELETED", entityType: "warning", entityId: id, oldValue: row, newValue: null });
  sendSuccess(res, { ok: true });
});

export const warningsRouter = router;
