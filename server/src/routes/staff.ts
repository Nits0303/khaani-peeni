import { Router } from "express";
import bcrypt from "bcryptjs";
import { and, asc, eq, ne, sql } from "drizzle-orm";
import { getDb } from "../db";
import { roles, sessions, users } from "../db/schema";
import { insertAuditLog } from "../lib/audit-log";
import { toDisplayName } from "../lib/display-name";
import { sendError, sendSuccess } from "../lib/api-response";
import { checkPermission } from "../lib/permissions";

const router = Router();

const ADMIN_ROLE_NAME = "Admin";

const serializeStaff = (row: {
  id: number;
  name: string;
  username: string;
  roleId: number;
  roleName: string;
  isActive: number;
  pin: string | null;
  createdAt: string;
  updatedAt: string;
}) => ({
  id: row.id,
  name: row.name,
  username: row.username,
  roleId: row.roleId,
  roleName: row.roleName,
  isActive: row.isActive,
  pin: row.pin,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
});

router.get("/check-username", (req, res) => {
  try {
    const raw = typeof req.query.username === "string" ? req.query.username.trim() : "";
    const excludeRaw = req.query.exclude_id;
    const excludeId =
      excludeRaw === undefined || excludeRaw === ""
        ? undefined
        : Number.parseInt(String(excludeRaw), 10);

    if (!raw) {
      sendSuccess(res, { available: false });
      return;
    }

    const db = getDb();
    const existing = db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.username, raw))
      .get();

    if (!existing) {
      sendSuccess(res, { available: true });
      return;
    }
    if (Number.isInteger(excludeId) && existing.id === excludeId) {
      sendSuccess(res, { available: true });
      return;
    }
    sendSuccess(res, { available: false });
  } catch (e) {
    console.error("[staff/check-username]", e);
    sendError(res, 500, "SERVER_ERROR", "Something went wrong. Please try again.");
  }
});

router.get("/", (req, res) => {
  const p = req.auth?.permissions ?? [];
  if (!p.includes("CAN_MANAGE_STAFF") && !p.includes("CAN_CONFIGURE_SETTINGS")) {
    sendError(res, 403, "FORBIDDEN", "You do not have permission to perform this action.");
    return;
  }
  try {
    const db = getDb();
    const rows = db
      .select({
        id: users.id,
        name: users.name,
        username: users.username,
        roleId: users.roleId,
        roleName: roles.name,
        isActive: users.isActive,
        pin: users.pin,
        createdAt: users.createdAt,
        updatedAt: users.updatedAt,
      })
      .from(users)
      .innerJoin(roles, eq(users.roleId, roles.id))
      .orderBy(asc(users.name))
      .all();

    const activeAdminCount = db
      .select({ count: sql<number>`count(*)` })
      .from(users)
      .innerJoin(roles, eq(users.roleId, roles.id))
      .where(and(eq(users.isActive, 1), eq(roles.name, ADMIN_ROLE_NAME)))
      .get()?.count ?? 0;

    sendSuccess(res, {
      staff: rows.map(serializeStaff),
      activeAdminCount,
    });
  } catch (e) {
    console.error("[staff/list]", e);
    sendError(res, 500, "SERVER_ERROR", "Something went wrong. Please try again.");
  }
});

router.post("/", (req, res) => {
  if (!checkPermission(req, res, "CAN_MANAGE_STAFF")) {
    return;
  }
  try {
    const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
    const name = typeof body.name === "string" ? toDisplayName(body.name) : "";
    const username = typeof body.username === "string" ? body.username.trim() : "";
    const password = typeof body.password === "string" ? body.password : "";
    const roleId = Number(body.role_id);
    const pinRaw = body.pin;
    const pin =
      pinRaw === undefined || pinRaw === null || pinRaw === ""
        ? null
        : typeof pinRaw === "string"
          ? pinRaw.trim()
          : null;

    if (!name || !username || !password) {
      sendError(res, 400, "VALIDATION_ERROR", "Name, username, and password are required.");
      return;
    }
    if (username.length < 4 || !/^[a-zA-Z0-9_]+$/.test(username)) {
      sendError(
        res,
        400,
        "VALIDATION_ERROR",
        "Username must be at least 4 characters and use only letters, numbers, and underscores."
      );
      return;
    }
    if (password.length < 8 || !/[a-z]/.test(password) || !/[A-Z]/.test(password) || !/\d/.test(password)) {
      sendError(res, 400, "VALIDATION_ERROR", "Password does not meet strength requirements.");
      return;
    }
    if (!Number.isInteger(roleId)) {
      sendError(res, 400, "VALIDATION_ERROR", "A valid role is required.");
      return;
    }
    if (pin !== null && pin !== "" && !/^\d{4,6}$/.test(pin)) {
      sendError(res, 400, "VALIDATION_ERROR", "PIN must be 4 to 6 digits.");
      return;
    }

    const db = getDb();
    const roleRow = db.select().from(roles).where(eq(roles.id, roleId)).get();
    if (!roleRow) {
      sendError(res, 400, "INVALID_ROLE", "Selected role does not exist.");
      return;
    }

    const taken = db.select({ id: users.id }).from(users).where(eq(users.username, username)).get();
    if (taken) {
      sendError(res, 400, "USERNAME_TAKEN", "This username is already in use.");
      return;
    }

    const passwordHash = bcrypt.hashSync(password, 12);
    const now = new Date().toISOString();
    const result = db
      .insert(users)
      .values({
        name,
        username,
        passwordHash,
        roleId,
        isActive: 1,
        pin: pin && pin.length > 0 ? pin : null,
        updatedAt: now,
      })
      .run();

    const newId = Number(result.lastInsertRowid);
    const created = db
      .select({
        id: users.id,
        name: users.name,
        username: users.username,
        roleId: users.roleId,
        roleName: roles.name,
        isActive: users.isActive,
        pin: users.pin,
        createdAt: users.createdAt,
        updatedAt: users.updatedAt,
      })
      .from(users)
      .innerJoin(roles, eq(users.roleId, roles.id))
      .where(eq(users.id, newId))
      .get();

    if (!created) {
      sendError(res, 500, "CREATE_FAILED", "Could not load created staff member.");
      return;
    }

    const userId = req.auth?.sub ? Number.parseInt(req.auth.sub, 10) : null;
    insertAuditLog({
      userId: Number.isFinite(userId) ? userId : null,
      action: "STAFF_CREATED",
      entityType: "staff",
      entityId: newId,
      oldValue: null,
      newValue: serializeStaff(created),
    });

    sendSuccess(res, serializeStaff(created));
  } catch (e) {
    console.error("[staff/create]", e);
    sendError(res, 500, "SERVER_ERROR", "Something went wrong. Please try again.");
  }
});

router.put("/:id/deactivate", (req, res) => {
  if (!checkPermission(req, res, "CAN_MANAGE_STAFF")) {
    return;
  }
  try {
    const id = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(id)) {
      sendError(res, 400, "INVALID_ID", "Invalid staff id.");
      return;
    }

    const db = getDb();
    const row = db
      .select({
        id: users.id,
        name: users.name,
        username: users.username,
        roleId: users.roleId,
        roleName: roles.name,
        isActive: users.isActive,
        pin: users.pin,
        createdAt: users.createdAt,
        updatedAt: users.updatedAt,
      })
      .from(users)
      .innerJoin(roles, eq(users.roleId, roles.id))
      .where(eq(users.id, id))
      .get();

    if (!row) {
      sendError(res, 404, "NOT_FOUND", "Staff member not found.");
      return;
    }

    if (row.isActive !== 1) {
      sendSuccess(res, serializeStaff(row));
      return;
    }

    if (row.roleName === ADMIN_ROLE_NAME) {
      const activeAdmins =
        db
          .select({ count: sql<number>`count(*)` })
          .from(users)
          .innerJoin(roles, eq(users.roleId, roles.id))
          .where(and(eq(users.isActive, 1), eq(roles.name, ADMIN_ROLE_NAME)))
          .get()?.count ?? 0;
      if (activeAdmins <= 1) {
        sendError(
          res,
          400,
          "LAST_ADMIN",
          "Cannot deactivate the last active Admin account. The system requires at least one active Admin."
        );
        return;
      }
    }

    const before = serializeStaff(row);
    const now = new Date().toISOString();
    db.update(users).set({ isActive: 0, updatedAt: now }).where(eq(users.id, id)).run();
    db.delete(sessions).where(eq(sessions.userId, id)).run();

    const updated = db
      .select({
        id: users.id,
        name: users.name,
        username: users.username,
        roleId: users.roleId,
        roleName: roles.name,
        isActive: users.isActive,
        pin: users.pin,
        createdAt: users.createdAt,
        updatedAt: users.updatedAt,
      })
      .from(users)
      .innerJoin(roles, eq(users.roleId, roles.id))
      .where(eq(users.id, id))
      .get();

    if (!updated) {
      sendError(res, 500, "UPDATE_FAILED", "Could not reload staff member.");
      return;
    }

    const userId = req.auth?.sub ? Number.parseInt(req.auth.sub, 10) : null;
    insertAuditLog({
      userId: Number.isFinite(userId) ? userId : null,
      action: "STAFF_DEACTIVATED",
      entityType: "staff",
      entityId: id,
      oldValue: before,
      newValue: serializeStaff(updated),
    });

    sendSuccess(res, serializeStaff(updated));
  } catch (e) {
    console.error("[staff/deactivate]", e);
    sendError(res, 500, "SERVER_ERROR", "Something went wrong. Please try again.");
  }
});

router.put("/:id", (req, res) => {
  if (!checkPermission(req, res, "CAN_MANAGE_STAFF")) {
    return;
  }
  try {
    const id = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(id)) {
      sendError(res, 400, "INVALID_ID", "Invalid staff id.");
      return;
    }

    const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
    const name = typeof body.name === "string" ? toDisplayName(body.name) : undefined;
    const username = typeof body.username === "string" ? body.username.trim() : undefined;
    const roleIdRaw = body.role_id;
    const roleId =
      roleIdRaw === undefined ? undefined : Number(roleIdRaw);
    const pinRaw = body.pin;
    const isActiveRaw = body.is_active;
    const newPassword = typeof body.new_password === "string" ? body.new_password : undefined;

    const db = getDb();
    const current = db
      .select({
        id: users.id,
        name: users.name,
        username: users.username,
        roleId: users.roleId,
        roleName: roles.name,
        isActive: users.isActive,
        pin: users.pin,
        passwordHash: users.passwordHash,
        createdAt: users.createdAt,
        updatedAt: users.updatedAt,
      })
      .from(users)
      .innerJoin(roles, eq(users.roleId, roles.id))
      .where(eq(users.id, id))
      .get();

    if (!current) {
      sendError(res, 404, "NOT_FOUND", "Staff member not found.");
      return;
    }

    const patch: Partial<typeof users.$inferInsert> = {};
    const now = new Date().toISOString();

    if (name !== undefined) {
      if (!name) {
        sendError(res, 400, "VALIDATION_ERROR", "Name cannot be empty.");
        return;
      }
      patch.name = name;
    }

    if (username !== undefined) {
      if (username.length < 4 || !/^[a-zA-Z0-9_]+$/.test(username)) {
        sendError(
          res,
          400,
          "VALIDATION_ERROR",
          "Username must be at least 4 characters and use only letters, numbers, and underscores."
        );
        return;
      }
      const taken = db
        .select({ id: users.id })
        .from(users)
        .where(and(eq(users.username, username), ne(users.id, id)))
        .get();
      if (taken) {
        sendError(res, 400, "USERNAME_TAKEN", "This username is already in use.");
        return;
      }
      patch.username = username;
    }

    if (roleId !== undefined) {
      if (!Number.isInteger(roleId)) {
        sendError(res, 400, "VALIDATION_ERROR", "A valid role is required.");
        return;
      }
      const roleRow = db.select().from(roles).where(eq(roles.id, roleId)).get();
      if (!roleRow) {
        sendError(res, 400, "INVALID_ROLE", "Selected role does not exist.");
        return;
      }
      patch.roleId = roleId;
    }

    if (Object.prototype.hasOwnProperty.call(body, "pin")) {
      if (pinRaw === null || pinRaw === "") {
        patch.pin = null;
      } else if (typeof pinRaw === "string") {
        const p = pinRaw.trim();
        if (p && !/^\d{4,6}$/.test(p)) {
          sendError(res, 400, "VALIDATION_ERROR", "PIN must be 4 to 6 digits.");
          return;
        }
        patch.pin = p || null;
      }
    }

    if (isActiveRaw !== undefined) {
      const v = Number(isActiveRaw);
      if (v !== 0 && v !== 1) {
        sendError(res, 400, "VALIDATION_ERROR", "is_active must be 0 or 1.");
        return;
      }
      if (v === 0) {
        sendError(res, 400, "VALIDATION_ERROR", "Use the deactivate endpoint to deactivate a staff member.");
        return;
      }
      if (v === 1 && current.isActive !== 1) {
        patch.isActive = 1;
      }
    }

    if (newPassword !== undefined) {
      if (
        newPassword.length < 8 ||
        !/[a-z]/.test(newPassword) ||
        !/[A-Z]/.test(newPassword) ||
        !/\d/.test(newPassword)
      ) {
        sendError(res, 400, "VALIDATION_ERROR", "New password does not meet strength requirements.");
        return;
      }
      patch.passwordHash = bcrypt.hashSync(newPassword, 12);
      db.delete(sessions).where(eq(sessions.userId, id)).run();
    }

    if (Object.keys(patch).length === 0) {
      const unchanged = db
        .select({
          id: users.id,
          name: users.name,
          username: users.username,
          roleId: users.roleId,
          roleName: roles.name,
          isActive: users.isActive,
          pin: users.pin,
          createdAt: users.createdAt,
          updatedAt: users.updatedAt,
        })
        .from(users)
        .innerJoin(roles, eq(users.roleId, roles.id))
        .where(eq(users.id, id))
        .get();
      sendSuccess(res, serializeStaff(unchanged!));
      return;
    }

    patch.updatedAt = now;
    const beforePublic = {
      id: current.id,
      name: current.name,
      username: current.username,
      roleId: current.roleId,
      roleName: current.roleName,
      isActive: current.isActive,
      pin: current.pin,
      createdAt: current.createdAt,
      updatedAt: current.updatedAt,
    };

    db
      .update(users)
      .set(patch)
      .where(eq(users.id, id))
      .run();

    const updated = db
      .select({
        id: users.id,
        name: users.name,
        username: users.username,
        roleId: users.roleId,
        roleName: roles.name,
        isActive: users.isActive,
        pin: users.pin,
        createdAt: users.createdAt,
        updatedAt: users.updatedAt,
      })
      .from(users)
      .innerJoin(roles, eq(users.roleId, roles.id))
      .where(eq(users.id, id))
      .get();

    if (!updated) {
      sendError(res, 500, "UPDATE_FAILED", "Could not reload staff member.");
      return;
    }

    const userId = req.auth?.sub ? Number.parseInt(req.auth.sub, 10) : null;
    const reactivated = patch.isActive === 1 && current.isActive !== 1;
    const action =
      newPassword !== undefined ? "STAFF_PASSWORD_RESET" : reactivated ? "STAFF_REACTIVATED" : "STAFF_UPDATED";
    insertAuditLog({
      userId: Number.isFinite(userId) ? userId : null,
      action,
      entityType: "staff",
      entityId: id,
      oldValue: serializeStaff(beforePublic),
      newValue: serializeStaff(updated),
    });

    sendSuccess(res, serializeStaff(updated));
  } catch (e) {
    console.error("[staff/update]", e);
    sendError(res, 500, "SERVER_ERROR", "Something went wrong. Please try again.");
  }
});

export const staffRouter = router;
