import { Router } from "express";
import bcrypt from "bcryptjs";
import { and, asc, eq, ne, sql } from "drizzle-orm";
import { getDb } from "../db";
import { attendance, kitchens, outletConfig, roles, sessions, users } from "../db/schema";
import { insertAuditLog } from "../lib/audit-log";
import { toDisplayName } from "../lib/display-name";
import { sendError, sendSuccess } from "../lib/api-response";
import { emitKitchenUpdated } from "../lib/order-events";
import { checkPermission } from "../lib/permissions";
import { outletLocalDateString } from "../lib/outlet-time";
import { recordSyncEventFromRequest } from "../lib/sync-event";

const router = Router();

const ADMIN_ROLE_NAME = "Admin";

const serializeStaff = (row: {
  id: number;
  name: string;
  username: string;
  roleId: number;
  roleName: string;
  roleKey?: string | null;
  isActive: number;
  pin: string | null;
  shift?: string | null;
  kitchenId?: number | null;
  kitchenName?: string | null;
  createdAt: string;
  updatedAt: string;
}) => ({
  id: row.id,
  name: row.name,
  username: row.username,
  roleId: row.roleId,
  roleName: row.roleName,
  roleKey: row.roleKey ?? null,
  isActive: row.isActive,
  pin: row.pin,
  shift: row.shift ?? null,
  kitchenId: row.kitchenId ?? null,
  kitchenName: row.kitchenName ?? null,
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
  if (
    !p.includes("CAN_MANAGE_STAFF") &&
    !p.includes("CAN_CONFIGURE_SETTINGS") &&
    !p.includes("CAN_MANAGE_STAFF_ATTENDANCE") &&
    !p.includes("CAN_CREATE_WARNING")
  ) {
    sendError(res, 403, "FORBIDDEN", "You do not have permission to perform this action.");
    return;
  }
  try {
    const db = getDb();
    const branchId = req.branch?.id ?? null;
    const rows = db
      .select({
        id: users.id,
        name: users.name,
        username: users.username,
        roleId: users.roleId,
        roleName: roles.name,
        roleKey: roles.roleKey,
        isActive: users.isActive,
        pin: users.pin,
        shift: users.shift,
        kitchenId: users.kitchenId,
        kitchenName: kitchens.name,
        createdAt: users.createdAt,
        updatedAt: users.updatedAt,
      })
      .from(users)
      .innerJoin(roles, eq(users.roleId, roles.id))
      .leftJoin(kitchens, eq(users.kitchenId, kitchens.id))
      .where(branchId ? eq(users.branchId, branchId) : sql`1 = 1`)
      .orderBy(asc(users.name))
      .all();

    // Today (outlet-local) for the today_attendance projection.
    const tz = db.select({ timezone: outletConfig.timezone }).from(outletConfig).limit(1).get()?.timezone ?? "UTC";
    const today = outletLocalDateString(tz);
    const attendanceRows = branchId
      ? db
          .select({
            userId: attendance.userId,
            status: attendance.status,
            markedBy: attendance.markedBy,
            markedByName: users.name,
          })
          .from(attendance)
          .leftJoin(users, eq(attendance.markedBy, users.id))
          .where(and(eq(attendance.branchId, branchId), eq(attendance.date, today)))
          .all()
      : [];
    const attendanceByUser = new Map(attendanceRows.map((r) => [r.userId, r]));

    const activeAdminCount = db
      .select({ count: sql<number>`count(*)` })
      .from(users)
      .innerJoin(roles, eq(users.roleId, roles.id))
      .where(and(eq(users.isActive, 1), eq(roles.name, ADMIN_ROLE_NAME)))
      .get()?.count ?? 0;

    sendSuccess(res, {
      staff: rows.map((row) => {
        const today = attendanceByUser.get(row.id);
        return {
          ...serializeStaff(row),
          today_attendance: today
            ? { status: today.status, marked_by: today.markedBy, marked_by_name: today.markedByName ?? null }
            : null,
        };
      }),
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
    // Branch context is required so the new user is scoped to a single branch. Without
    // this, downstream branch-aware queries (loyalty, menu, etc.) silently break for
    // the user because their `branch_id` would be null after creation.
    const activeBranchId =
      typeof req.branch?.id === "string" || typeof req.branch?.id === "number"
        ? String(req.branch.id).replace(/\.0$/, "")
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

    // Sprint 28 — only Kitchen Staff users can carry a kitchen_id. For other roles
    // the value is ignored entirely.
    let kitchenIdToSet: number | null = null;
    if (roleRow.roleKey === "KITCHEN_STAFF" && Object.prototype.hasOwnProperty.call(body, "kitchen_id")) {
      const raw = body.kitchen_id;
      if (raw !== null && raw !== undefined && raw !== "") {
        const parsed = typeof raw === "number" ? raw : Number.parseInt(String(raw), 10);
        if (!Number.isInteger(parsed)) {
          sendError(res, 400, "INVALID_KITCHEN", "kitchen_id must be an integer or null.");
          return;
        }
        if (!activeBranchId) {
          sendError(res, 400, "BRANCH_CONTEXT_REQUIRED", "A branch context is required to assign a kitchen.");
          return;
        }
        const kitchen = db
          .select({ id: kitchens.id, isActive: kitchens.isActive })
          .from(kitchens)
          .where(and(eq(kitchens.id, parsed), eq(kitchens.branchId, activeBranchId)))
          .get();
        if (!kitchen) {
          sendError(res, 400, "INVALID_KITCHEN", "Selected kitchen does not exist for this branch.");
          return;
        }
        if (kitchen.isActive !== 1) {
          sendError(res, 400, "KITCHEN_INACTIVE", "Selected kitchen is inactive.");
          return;
        }
        kitchenIdToSet = parsed;
      }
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
        branchId: activeBranchId,
        isActive: 1,
        pin: pin && pin.length > 0 ? pin : null,
        kitchenId: kitchenIdToSet,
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
        roleKey: roles.roleKey,
        isActive: users.isActive,
        pin: users.pin,
        shift: users.shift,
        kitchenId: users.kitchenId,
        kitchenName: kitchens.name,
        createdAt: users.createdAt,
        updatedAt: users.updatedAt,
      })
      .from(users)
      .innerJoin(roles, eq(users.roleId, roles.id))
      .leftJoin(kitchens, eq(users.kitchenId, kitchens.id))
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
        roleKey: roles.roleKey,
        isActive: users.isActive,
        pin: users.pin,
        shift: users.shift,
        kitchenId: users.kitchenId,
        kitchenName: kitchens.name,
        createdAt: users.createdAt,
        updatedAt: users.updatedAt,
      })
      .from(users)
      .innerJoin(roles, eq(users.roleId, roles.id))
      .leftJoin(kitchens, eq(users.kitchenId, kitchens.id))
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
        roleKey: roles.roleKey,
        isActive: users.isActive,
        pin: users.pin,
        shift: users.shift,
        kitchenId: users.kitchenId,
        kitchenName: kitchens.name,
        createdAt: users.createdAt,
        updatedAt: users.updatedAt,
      })
      .from(users)
      .innerJoin(roles, eq(users.roleId, roles.id))
      .leftJoin(kitchens, eq(users.kitchenId, kitchens.id))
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
        roleKey: roles.roleKey,
        isActive: users.isActive,
        pin: users.pin,
        passwordHash: users.passwordHash,
        branchId: users.branchId,
        kitchenId: users.kitchenId,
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

    // Track the resolved final role for downstream kitchen_id validation. Either the
    // incoming role_id (when changed) or the user's current role.
    let resolvedRoleKey: string | null = current.roleKey ?? null;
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
      resolvedRoleKey = roleRow.roleKey ?? null;
    }

    // Sprint 28 — kitchen assignment via Staff Management. Only valid for Kitchen
    // Staff. When a user's role changes away from KITCHEN_STAFF we clear any
    // stale kitchen_id automatically so old assignments don't leak to other roles.
    let kitchenIdChanged = false;
    if (Object.prototype.hasOwnProperty.call(body, "kitchen_id")) {
      const raw = body.kitchen_id;
      if (resolvedRoleKey !== "KITCHEN_STAFF") {
        sendError(
          res,
          400,
          "INVALID_KITCHEN",
          "Kitchen assignment is only available for Kitchen Staff users."
        );
        return;
      }
      if (raw === null || raw === undefined || raw === "") {
        patch.kitchenId = null;
        kitchenIdChanged = (current.kitchenId ?? null) !== null;
      } else {
        const parsed = typeof raw === "number" ? raw : Number.parseInt(String(raw), 10);
        if (!Number.isInteger(parsed)) {
          sendError(res, 400, "INVALID_KITCHEN", "kitchen_id must be an integer or null.");
          return;
        }
        if (!current.branchId) {
          sendError(res, 400, "BRANCH_CONTEXT_REQUIRED", "User has no branch — cannot assign a kitchen.");
          return;
        }
        const kitchen = db
          .select({ id: kitchens.id, isActive: kitchens.isActive })
          .from(kitchens)
          .where(and(eq(kitchens.id, parsed), eq(kitchens.branchId, current.branchId)))
          .get();
        if (!kitchen) {
          sendError(res, 400, "INVALID_KITCHEN", "Selected kitchen does not exist for this branch.");
          return;
        }
        if (kitchen.isActive !== 1) {
          sendError(res, 400, "KITCHEN_INACTIVE", "Selected kitchen is inactive.");
          return;
        }
        patch.kitchenId = parsed;
        kitchenIdChanged = (current.kitchenId ?? null) !== parsed;
      }
    } else if (roleId !== undefined && resolvedRoleKey !== "KITCHEN_STAFF" && current.kitchenId != null) {
      // Role moved away from Kitchen Staff — clear any stale assignment automatically.
      patch.kitchenId = null;
      kitchenIdChanged = true;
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
          roleKey: roles.roleKey,
          isActive: users.isActive,
          pin: users.pin,
          shift: users.shift,
          kitchenId: users.kitchenId,
          kitchenName: kitchens.name,
          createdAt: users.createdAt,
          updatedAt: users.updatedAt,
        })
        .from(users)
        .innerJoin(roles, eq(users.roleId, roles.id))
        .leftJoin(kitchens, eq(users.kitchenId, kitchens.id))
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
        roleKey: roles.roleKey,
        isActive: users.isActive,
        pin: users.pin,
        shift: users.shift,
        kitchenId: users.kitchenId,
        kitchenName: kitchens.name,
        createdAt: users.createdAt,
        updatedAt: users.updatedAt,
      })
      .from(users)
      .innerJoin(roles, eq(users.roleId, roles.id))
      .leftJoin(kitchens, eq(users.kitchenId, kitchens.id))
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

    if (kitchenIdChanged) {
      insertAuditLog({
        userId: Number.isFinite(userId) ? userId : null,
        branchId: current.branchId,
        action: "STAFF_KITCHEN_ASSIGNED",
        entityType: "staff",
        entityId: id,
        oldValue: { kitchen_id: current.kitchenId ?? null },
        newValue: { kitchen_id: updated.kitchenId ?? null },
      });
      if (current.branchId) {
        recordSyncEventFromRequest(req, "KITCHEN_UPDATED", {
          branch_id: current.branchId,
          staff_id: id,
          kitchen_id: updated.kitchenId ?? null,
        });
        emitKitchenUpdated({ branch_id: current.branchId, staff_id: id, kitchen_id: updated.kitchenId ?? null });
      }
    }

    sendSuccess(res, serializeStaff(updated));
  } catch (e) {
    console.error("[staff/update]", e);
    sendError(res, 500, "SERVER_ERROR", "Something went wrong. Please try again.");
  }
});

router.get("/:id/salary", (req, res) => {
  try {
    const branchId = req.branch?.id;
    const id = Number(req.params.id);
    if (!branchId || !Number.isInteger(id)) {
      sendError(res, 400, "VALIDATION_ERROR", "Invalid staff id.");
      return;
    }
    const row = getDb()
      .select({ salary: users.baseSalary })
      .from(users)
      .where(and(eq(users.id, id), eq(users.branchId, branchId)))
      .get();
    if (!row) {
      sendError(res, 404, "NOT_FOUND", "Staff member not found.");
      return;
    }
    sendSuccess(res, { salary: row.salary ?? 0 });
  } catch (e) {
    console.error("[staff/salary]", e);
    sendError(res, 500, "SERVER_ERROR", "Something went wrong. Please try again.");
  }
});

router.put("/:id/salary-shift", (req, res) => {
  try {
    const branchId = req.branch?.id;
    const requesterId = Number(req.auth?.sub ?? "");
    const id = Number(req.params.id);
    if (!branchId || !Number.isInteger(requesterId) || !Number.isInteger(id)) {
      sendError(res, 400, "VALIDATION_ERROR", "Invalid staff id.");
      return;
    }
    const canManage = (req.auth?.permissions ?? []).includes("CAN_MANAGE_STAFF");
    if (requesterId !== id && !canManage) {
      sendError(res, 403, "FORBIDDEN", "You can only update your own shift.");
      return;
    }

    const patch: Partial<typeof users.$inferInsert> = { updatedAt: new Date().toISOString() };
    const hasSalary = Object.prototype.hasOwnProperty.call(req.body ?? {}, "base_salary");
    const hasShift = Object.prototype.hasOwnProperty.call(req.body ?? {}, "shift");
    if (hasSalary) {
      if (!canManage) {
        sendError(res, 403, "FORBIDDEN", "You do not have permission to update salary.");
        return;
      }
      const salary = Number(req.body?.base_salary);
      if (!Number.isFinite(salary) || salary < 0) {
        sendError(res, 400, "VALIDATION_ERROR", "base_salary must be a non-negative number.");
        return;
      }
      patch.baseSalary = Math.trunc(salary);
    }
    if (hasShift) {
      const shift = req.body?.shift;
      if (shift == null || shift === "") {
        patch.shift = null;
      } else if (
        typeof shift === "string" &&
        ["MORNING", "AFTERNOON", "EVENING", "NIGHT", "FULL_DAY", "SPLIT_SHIFT"].includes(shift)
      ) {
        patch.shift = shift;
      } else {
        sendError(
          res,
          400,
          "VALIDATION_ERROR",
          "shift must be one of MORNING, AFTERNOON, EVENING, NIGHT, FULL_DAY, SPLIT_SHIFT, or null."
        );
        return;
      }
    }
    if (!hasSalary && !hasShift) {
      sendError(res, 400, "VALIDATION_ERROR", "No updatable fields were provided.");
      return;
    }
    const db = getDb();
    const before = db
      .select({ id: users.id, baseSalary: users.baseSalary, shift: users.shift })
      .from(users)
      .where(and(eq(users.id, id), eq(users.branchId, branchId)))
      .get();
    if (!before) {
      sendError(res, 404, "NOT_FOUND", "Staff member not found.");
      return;
    }
    db.update(users).set(patch).where(eq(users.id, id)).run();
    const updated = db
      .select({
        id: users.id,
        name: users.name,
        username: users.username,
        roleId: users.roleId,
        isActive: users.isActive,
        shift: users.shift,
        createdAt: users.createdAt,
        updatedAt: users.updatedAt,
      })
      .from(users)
      .where(eq(users.id, id))
      .get();
    if (hasSalary) {
      insertAuditLog({
        userId: requesterId,
        branchId,
        action: "STAFF_SALARY_UPDATED",
        entityType: "staff",
        entityId: id,
        oldValue: { base_salary: before.baseSalary },
        newValue: { base_salary: patch.baseSalary ?? before.baseSalary },
      });
    }
    if (hasShift) {
      insertAuditLog({
        userId: requesterId,
        branchId,
        action: "STAFF_SHIFT_UPDATED",
        entityType: "staff",
        entityId: id,
        oldValue: { shift: before.shift },
        newValue: { shift: patch.shift ?? null },
      });
    }
    sendSuccess(res, updated);
  } catch (e) {
    console.error("[staff/salary-shift]", e);
    sendError(res, 500, "SERVER_ERROR", "Something went wrong. Please try again.");
  }
});

export const staffRouter = router;
