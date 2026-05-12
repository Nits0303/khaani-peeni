import { Router, type Request } from "express";
import { and, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { getDb } from "../db";
import { notices, roles } from "../db/schema";
import { insertAuditLog } from "../lib/audit-log";
import { sendError, sendSuccess } from "../lib/api-response";
import { checkAnyPermission, checkPermission } from "../lib/permissions";
import { emitToAll, emitToBranch } from "../socket/socket-registry";

const router = Router();

const PRIORITIES = new Set(["LOW", "NORMAL", "HIGH", "URGENT"]);
const requireBranchId = (req: Request, res: Parameters<typeof sendError>[0]): string | null => {
  const branchId = req.branch?.id;
  if (!branchId) {
    sendError(res, 400, "BRANCH_CONTEXT_REQUIRED", "Select a branch to access this module.");
    return null;
  }
  return branchId;
};

const parseRoleIds = (raw: unknown): number[] | null => {
  if (!Array.isArray(raw)) {
    return null;
  }
  const out: number[] = [];
  for (const r of raw) {
    const n = typeof r === "number" ? r : Number.parseInt(String(r ?? ""), 10);
    if (!Number.isInteger(n)) {
      return null;
    }
    if (!out.includes(n)) {
      out.push(n);
    }
  }
  return out.length > 0 ? out : null;
};

const parseVisibleToRolesText = (s: string): number[] => {
  try {
    const v = JSON.parse(s) as unknown;
    return Array.isArray(v) ? v.map((x) => Number(x)).filter((x) => Number.isInteger(x)) : [];
  } catch {
    return [];
  }
};

const mapNotice = (row: typeof notices.$inferSelect) => ({
  id: row.id,
  title: row.title,
  body: row.body,
  priority: row.priority,
  visible_to_roles: parseVisibleToRolesText(row.visibleToRoles),
  is_pinned: row.isPinned === 1,
  created_by: row.createdBy,
  expires_at: row.expiresAt,
  created_at: row.createdAt,
});

const ensureValidRoles = (ids: number[]): boolean => {
  const db = getDb();
  const rows = db.select({ id: roles.id }).from(roles).where(inArray(roles.id, ids)).all();
  return rows.length === ids.length;
};

router.get("/", (req, res) => {
  const roleId = req.auth?.roleId;
  if (!Number.isInteger(roleId)) {
    sendError(res, 401, "AUTH_REQUIRED", "Invalid session.");
    return;
  }
  const branchId = requireBranchId(req, res);
  if (!branchId) {
    return;
  }
  const currentRoleId = Number(roleId);
  try {
    const db = getDb();
    const includeAll = req.query.include_all === "1" || req.query.include_all === "true";
    const grantedPerms = req.auth?.permissions ?? [];
    const canConfigure =
      grantedPerms.includes("CAN_CONFIGURE_SETTINGS") || grantedPerms.includes("CAN_MANAGE_NOTICES");
    const nowIso = new Date().toISOString();
    const rows = db
      .select()
      .from(notices)
      .where(
        and(
          eq(notices.branchId, branchId),
          includeAll && canConfigure ? undefined : or(isNull(notices.expiresAt), sql`${notices.expiresAt} > ${nowIso}`)
        )
      )
      .orderBy(desc(notices.isPinned), desc(notices.createdAt))
      .all();
    const visible = includeAll && canConfigure
      ? rows
      : rows.filter((r) => parseVisibleToRolesText(r.visibleToRoles).includes(currentRoleId));
    sendSuccess(res, { notices: visible.map(mapNotice) });
  } catch (e) {
    console.error("[notices/list]", e);
    sendError(res, 500, "SERVER_ERROR", "Something went wrong. Please try again.");
  }
});

router.post("/", (req, res) => {
    const branchId = requireBranchId(req, res);
    if (!branchId) {
      return;
    }
  if (!checkAnyPermission(req, res, ["CAN_CONFIGURE_SETTINGS", "CAN_MANAGE_NOTICES"])) {
    return;
  }
  try {
    const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
    const title = typeof body.title === "string" ? body.title.trim() : "";
    const textBody = typeof body.body === "string" ? body.body.trim() : "";
    const priorityRaw = typeof body.priority === "string" ? body.priority.trim().toUpperCase() : "NORMAL";
    const roleIds = parseRoleIds(body.visible_to_roles);
    const isPinned = body.is_pinned === true || body.is_pinned === 1 || body.is_pinned === "1";
    const expiresAt = typeof body.expires_at === "string" && body.expires_at.trim() ? body.expires_at.trim() : null;
    if (!title || !textBody || !PRIORITIES.has(priorityRaw) || !roleIds) {
      sendError(res, 400, "VALIDATION_ERROR", "title, body, priority, visible_to_roles are required.");
      return;
    }
    if (!ensureValidRoles(roleIds)) {
      sendError(res, 400, "VALIDATION_ERROR", "visible_to_roles contains invalid role IDs.");
      return;
    }
    const userId = req.auth?.sub ? Number.parseInt(req.auth.sub, 10) : NaN;
    if (!Number.isFinite(userId)) {
      sendError(res, 401, "AUTH_REQUIRED", "Invalid session.");
      return;
    }
    const db = getDb();
    const ins = db
      .insert(notices)
      .values({
        branchId,
        title,
        body: textBody,
        priority: priorityRaw,
        visibleToRoles: JSON.stringify(roleIds),
        isPinned: isPinned ? 1 : 0,
        createdBy: userId,
        expiresAt,
      })
      .run();
    const id = Number(ins.lastInsertRowid);
    const row = db.select().from(notices).where(eq(notices.id, id)).get();
    if (!row) {
      sendError(res, 500, "CREATE_FAILED", "Could not create notice.");
      return;
    }
    insertAuditLog({
      userId,
      action: "NOTICE_CREATED",
      entityType: "notice",
      entityId: id,
      oldValue: null,
      newValue: mapNotice(row),
    });
    if (req.branch?.id) {
      emitToBranch(req.branch.id, "NOTICES_UPDATED", { action: "created", notice_id: id });
    } else {
      emitToAll("NOTICES_UPDATED", { action: "created", notice_id: id });
    }
    sendSuccess(res, mapNotice(row));
  } catch (e) {
    console.error("[notices/create]", e);
    sendError(res, 500, "SERVER_ERROR", "Something went wrong. Please try again.");
  }
});

router.put("/:id", (req, res) => {
    const branchId = requireBranchId(req, res);
    if (!branchId) {
      return;
    }
  if (!checkAnyPermission(req, res, ["CAN_CONFIGURE_SETTINGS", "CAN_MANAGE_NOTICES"])) {
    return;
  }
  try {
    const id = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(id)) {
      sendError(res, 400, "INVALID_ID", "Invalid id.");
      return;
    }
    const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
    const db = getDb();
    const current = db.select().from(notices).where(and(eq(notices.id, id), eq(notices.branchId, branchId))).get();
    if (!current) {
      sendError(res, 404, "NOT_FOUND", "Notice not found.");
      return;
    }
    const patch: Partial<typeof notices.$inferInsert> = {};
    if (typeof body.title === "string") {
      const t = body.title.trim();
      if (!t) {
        sendError(res, 400, "VALIDATION_ERROR", "title cannot be empty.");
        return;
      }
      patch.title = t;
    }
    if (typeof body.body === "string") {
      const b = body.body.trim();
      if (!b) {
        sendError(res, 400, "VALIDATION_ERROR", "body cannot be empty.");
        return;
      }
      patch.body = b;
    }
    if (typeof body.priority === "string") {
      const p = body.priority.trim().toUpperCase();
      if (!PRIORITIES.has(p)) {
        sendError(res, 400, "VALIDATION_ERROR", "invalid priority.");
        return;
      }
      patch.priority = p;
    }
    if (body.visible_to_roles !== undefined) {
      const roleIds = parseRoleIds(body.visible_to_roles);
      if (!roleIds || !ensureValidRoles(roleIds)) {
        sendError(res, 400, "VALIDATION_ERROR", "visible_to_roles contains invalid role IDs.");
        return;
      }
      patch.visibleToRoles = JSON.stringify(roleIds);
    }
    if (body.is_pinned !== undefined) {
      patch.isPinned = body.is_pinned ? 1 : 0;
    }
    if (body.expires_at !== undefined) {
      patch.expiresAt = typeof body.expires_at === "string" && body.expires_at.trim() ? body.expires_at.trim() : null;
    }
    if (Object.keys(patch).length === 0) {
      sendSuccess(res, mapNotice(current));
      return;
    }
    db.update(notices).set(patch).where(and(eq(notices.id, id), eq(notices.branchId, branchId))).run();
    const updated = db.select().from(notices).where(and(eq(notices.id, id), eq(notices.branchId, branchId))).get();
    if (!updated) {
      sendError(res, 500, "UPDATE_FAILED", "Could not reload notice.");
      return;
    }
    const userId = req.auth?.sub ? Number.parseInt(req.auth.sub, 10) : null;
    insertAuditLog({
      userId: Number.isFinite(userId) ? userId : null,
      action: "NOTICE_UPDATED",
      entityType: "notice",
      entityId: id,
      oldValue: mapNotice(current),
      newValue: mapNotice(updated),
    });
    if (req.branch?.id) {
      emitToBranch(req.branch.id, "NOTICES_UPDATED", { action: "updated", notice_id: id });
    } else {
      emitToAll("NOTICES_UPDATED", { action: "updated", notice_id: id });
    }
    sendSuccess(res, mapNotice(updated));
  } catch (e) {
    console.error("[notices/update]", e);
    sendError(res, 500, "SERVER_ERROR", "Something went wrong. Please try again.");
  }
});

router.delete("/:id", (req, res) => {
    const branchId = requireBranchId(req, res);
    if (!branchId) {
      return;
    }
  if (!checkAnyPermission(req, res, ["CAN_CONFIGURE_SETTINGS", "CAN_MANAGE_NOTICES"])) {
    return;
  }
  try {
    const id = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(id)) {
      sendError(res, 400, "INVALID_ID", "Invalid id.");
      return;
    }
    const db = getDb();
    const current = db.select().from(notices).where(and(eq(notices.id, id), eq(notices.branchId, branchId))).get();
    if (!current) {
      sendError(res, 404, "NOT_FOUND", "Notice not found.");
      return;
    }
    db.delete(notices).where(and(eq(notices.id, id), eq(notices.branchId, branchId))).run();
    const userId = req.auth?.sub ? Number.parseInt(req.auth.sub, 10) : null;
    insertAuditLog({
      userId: Number.isFinite(userId) ? userId : null,
      action: "NOTICE_DELETED",
      entityType: "notice",
      entityId: id,
      oldValue: mapNotice(current),
      newValue: null,
    });
    if (req.branch?.id) {
      emitToBranch(req.branch.id, "NOTICES_UPDATED", { action: "deleted", notice_id: id });
    } else {
      emitToAll("NOTICES_UPDATED", { action: "deleted", notice_id: id });
    }
    sendSuccess(res, { ok: true });
  } catch (e) {
    console.error("[notices/delete]", e);
    sendError(res, 500, "SERVER_ERROR", "Something went wrong. Please try again.");
  }
});

export const noticesRouter = router;
