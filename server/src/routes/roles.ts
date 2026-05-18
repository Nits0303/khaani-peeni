import { Router } from "express";
import { and, eq, ne, sql } from "drizzle-orm";
import { getDb, getSqlite } from "../db";
import { rolePermissions, roles, users } from "../db/schema";
import { insertAuditLog } from "../lib/audit-log";
import { toDisplayName } from "../lib/display-name";
import { sendError, sendSuccess } from "../lib/api-response";
import { checkPermission } from "../lib/permissions";
import { emitToRole } from "../socket/socket-registry";

const router = Router();

type RoleRow = typeof roles.$inferSelect;

/** Hide legacy global default rows when a branch-scoped twin exists (e.g. duplicate Manager). */
const filterRolesForBranchDisplay = (rows: RoleRow[], branchId: string | undefined): RoleRow[] => {
  if (!branchId) {
    return rows;
  }
  return rows.filter((r) => {
    if (r.branchId === branchId) {
      return true;
    }
    if (r.branchId != null && r.branchId !== branchId) {
      return false;
    }
    const key = r.roleKey ?? null;
    if (key && rows.some((t) => t.roleKey === key && t.branchId === branchId)) {
      return false;
    }
    if (r.name === "Manager" && r.isDefault === 1) {
      return !rows.some((t) => t.roleKey === "MANAGER" && t.branchId === branchId);
    }
    return true;
  });
};

export const KNOWN_PERMISSIONS = new Set([
  "ACCESS_DASHBOARD",
  "ACCESS_ORDERS",
  "ACCESS_MENU",
  "ACCESS_STOCK",
  "ACCESS_RECEIPTS",
  "ACCESS_ANALYTICS",
  "ACCESS_SETTINGS",
  "CAN_CREATE_ORDER",
  "CAN_EDIT_ORDER",
  "CAN_CANCEL_ORDER",
  "CAN_MARK_ORDER_COMPLETED",
  "CAN_SEND_KOT",
  "CAN_REOPEN_BILLED_ORDER",
  "CAN_REFUND_RECEIPT",
  "CAN_VOID_RECEIPT",
  "CAN_PRINT_INVOICE",
  "CAN_LOG_WASTAGE",
  "CAN_ADD_STOCK",
  "CAN_MANAGE_STAFF",
  "CAN_MANAGE_ROLES",
  "CAN_CONFIGURE_SETTINGS",
  "CAN_MANAGE_STAFF_ATTENDANCE",
  "CAN_MANAGE_LEAVE_REQUESTS",
  "CAN_CREATE_WARNING",
  "CAN_MANAGE_TABLES",
  "CAN_MANAGE_NOTICES",
  "CAN_VIEW_AUDIT_LOGS",
  "CAN_MERGE_TABLES",
  "CAN_MANAGE_KITCHENS",
  "CAN_REDISTRIBUTE_KOT",
]);

const normalizePermissions = (raw: unknown): string[] | null => {
  if (!Array.isArray(raw)) {
    return null;
  }
  const out: string[] = [];
  const seen = new Set<string>();
  for (const p of raw) {
    if (typeof p !== "string") {
      return null;
    }
    if (!KNOWN_PERMISSIONS.has(p)) {
      return null;
    }
    if (!seen.has(p)) {
      seen.add(p);
      out.push(p);
    }
  }
  return out;
};

const loadRolePayload = (
  db: ReturnType<typeof getDb>,
  roleId: number
): {
  id: number;
  name: string;
  roleKey: string | null;
  isDefault: number;
  createdAt: string;
  permissions: string[];
  activeStaffCount: number;
  assignedStaffCount: number;
} | null => {
  const role = db.select().from(roles).where(eq(roles.id, roleId)).get();
  if (!role) {
    return null;
  }
  const perms = db
    .select({ p: rolePermissions.permission })
    .from(rolePermissions)
    .where(and(eq(rolePermissions.roleId, roleId), eq(rolePermissions.granted, 1)))
    .all()
    .map((r) => r.p);
  const activeStaffCount =
    db
      .select({ count: sql<number>`count(*)` })
      .from(users)
      .where(and(eq(users.roleId, roleId), eq(users.isActive, 1)))
      .get()?.count ?? 0;
  const assignedStaffCount =
    db
      .select({ count: sql<number>`count(*)` })
      .from(users)
      .where(eq(users.roleId, roleId))
      .get()?.count ?? 0;

  return {
    id: role.id,
    name: role.name,
    roleKey: role.roleKey ?? null,
    isDefault: role.isDefault,
    createdAt: role.createdAt,
    permissions: perms,
    activeStaffCount,
    assignedStaffCount,
  };
};

router.get("/", (req, res) => {
  const perms = req.auth?.permissions ?? [];
  if (!perms.includes("CAN_MANAGE_ROLES") && !perms.includes("CAN_CONFIGURE_SETTINGS")) {
    sendError(res, 403, "FORBIDDEN", "You do not have permission to perform this action.");
    return;
  }
  try {
    const db = getDb();
    const allRoles = filterRolesForBranchDisplay(
      db.select().from(roles).orderBy(roles.name).all(),
      req.branch?.id
    );
    const list = allRoles
      .map((r) => loadRolePayload(db, r.id))
      .filter((x): x is NonNullable<typeof x> => x !== null);
    sendSuccess(res, { roles: list });
  } catch (e) {
    console.error("[roles/list]", e);
    sendError(res, 500, "SERVER_ERROR", "Something went wrong. Please try again.");
  }
});

router.post("/", (req, res) => {
  if (!checkPermission(req, res, "CAN_MANAGE_ROLES")) {
    return;
  }
  try {
    const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
    const name = typeof body.name === "string" ? toDisplayName(body.name) : "";
    const permissions = normalizePermissions(body.permissions);

    if (!name) {
      sendError(res, 400, "VALIDATION_ERROR", "Role name is required.");
      return;
    }
    if (permissions === null) {
      sendError(res, 400, "VALIDATION_ERROR", "permissions must be an array of valid permission flags.");
      return;
    }

    const db = getDb();
    const dup = db.select({ id: roles.id }).from(roles).where(eq(roles.name, name)).get();
    if (dup) {
      sendError(res, 400, "DUPLICATE_NAME", "A role with this name already exists.");
      return;
    }

    const sqlite = getSqlite();
    let newId = 0;
    sqlite.transaction(() => {
      const ins = db.insert(roles).values({ name, isDefault: 0 }).run();
      newId = Number(ins.lastInsertRowid);
      for (const p of permissions) {
        db.insert(rolePermissions).values({ roleId: newId, permission: p, granted: 1 }).run();
      }
    })();

    const created = loadRolePayload(db, newId);
    if (!created) {
      sendError(res, 500, "CREATE_FAILED", "Could not load created role.");
      return;
    }

    const userId = req.auth?.sub ? Number.parseInt(req.auth.sub, 10) : null;
    insertAuditLog({
      userId: Number.isFinite(userId) ? userId : null,
      action: "ROLE_CREATED",
      entityType: "role",
      entityId: newId,
      oldValue: null,
      newValue: created,
    });

    sendSuccess(res, created);
  } catch (e) {
    console.error("[roles/create]", e);
    sendError(res, 500, "SERVER_ERROR", "Something went wrong. Please try again.");
  }
});

router.put("/:id", (req, res) => {
  if (!checkPermission(req, res, "CAN_MANAGE_ROLES")) {
    return;
  }
  try {
    const id = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(id)) {
      sendError(res, 400, "INVALID_ID", "Invalid role id.");
      return;
    }

    const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
    const name = typeof body.name === "string" ? toDisplayName(body.name) : "";
    const permissions = normalizePermissions(body.permissions);

    if (!name) {
      sendError(res, 400, "VALIDATION_ERROR", "Role name is required.");
      return;
    }
    if (permissions === null) {
      sendError(res, 400, "VALIDATION_ERROR", "permissions must be an array of valid permission flags.");
      return;
    }

    const db = getDb();
    const currentRole = db.select().from(roles).where(eq(roles.id, id)).get();
    if (!currentRole) {
      sendError(res, 404, "NOT_FOUND", "Role not found.");
      return;
    }

    const dup = db
      .select({ id: roles.id })
      .from(roles)
      .where(and(eq(roles.name, name), ne(roles.id, id)))
      .get();
    if (dup) {
      sendError(res, 400, "DUPLICATE_NAME", "A role with this name already exists.");
      return;
    }

    const before = loadRolePayload(db, id);

    const sqlite = getSqlite();
    sqlite.transaction(() => {
      db.update(roles).set({ name }).where(eq(roles.id, id)).run();
      db.delete(rolePermissions).where(eq(rolePermissions.roleId, id)).run();
      for (const p of permissions) {
        db.insert(rolePermissions).values({ roleId: id, permission: p, granted: 1 }).run();
      }
    })();

    const updated = loadRolePayload(db, id);
    if (!updated) {
      sendError(res, 500, "UPDATE_FAILED", "Could not reload role.");
      return;
    }

    const userId = req.auth?.sub ? Number.parseInt(req.auth.sub, 10) : null;
    insertAuditLog({
      userId: Number.isFinite(userId) ? userId : null,
      action: "ROLE_UPDATED",
      entityType: "role",
      entityId: id,
      oldValue: before,
      newValue: updated,
    });

    emitToRole(id, "ROLE_PERMISSIONS_UPDATED", { role_id: id, permissions });

    sendSuccess(res, updated);
  } catch (e) {
    console.error("[roles/update]", e);
    sendError(res, 500, "SERVER_ERROR", "Something went wrong. Please try again.");
  }
});

router.delete("/:id", (req, res) => {
  if (!checkPermission(req, res, "CAN_MANAGE_ROLES")) {
    return;
  }
  try {
    const id = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(id)) {
      sendError(res, 400, "INVALID_ID", "Invalid role id.");
      return;
    }

    const db = getDb();
    const currentRole = db.select().from(roles).where(eq(roles.id, id)).get();
    if (!currentRole) {
      sendError(res, 404, "NOT_FOUND", "Role not found.");
      return;
    }
    if (currentRole.isDefault === 1) {
      sendError(res, 400, "DEFAULT_ROLE", "Default roles cannot be deleted.");
      return;
    }

    const assigned =
      db
        .select({ count: sql<number>`count(*)` })
        .from(users)
        .where(eq(users.roleId, id))
        .get()?.count ?? 0;
    if (assigned > 0) {
      sendError(
        res,
        400,
        "ROLE_IN_USE",
        "This role has staff assigned and cannot be deleted."
      );
      return;
    }

    const before = loadRolePayload(db, id);

    const sqlite = getSqlite();
    sqlite.transaction(() => {
      db.delete(rolePermissions).where(eq(rolePermissions.roleId, id)).run();
      db.delete(roles).where(eq(roles.id, id)).run();
    })();

    const userId = req.auth?.sub ? Number.parseInt(req.auth.sub, 10) : null;
    insertAuditLog({
      userId: Number.isFinite(userId) ? userId : null,
      action: "ROLE_DELETED",
      entityType: "role",
      entityId: id,
      oldValue: before,
      newValue: null,
    });

    sendSuccess(res, { ok: true });
  } catch (e) {
    console.error("[roles/delete]", e);
    sendError(res, 500, "SERVER_ERROR", "Something went wrong. Please try again.");
  }
});

export const rolesRouter = router;
