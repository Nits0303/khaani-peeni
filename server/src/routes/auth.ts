import { createHash } from "node:crypto";
import { Router } from "express";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { and, eq } from "drizzle-orm";
import { getJwtSecret } from "../auth/jwt-secret";
import { getPermissionsForRole } from "../auth/role-permissions";
import { getDb } from "../db";
import { branches, roles, sessions, users } from "../db/schema";
import { sendError, sendSuccess } from "../lib/api-response";
import type { AuthPayload } from "../types/express";

const hashToken = (token: string): string => createHash("sha256").update(token).digest("hex");
const verifyRateLimits = new Map<number, { count: number; resetAt: number }>();
const VERIFY_WINDOW_MS = 10 * 60 * 1000;

const isVerifyRateLimited = (userId: number): boolean => {
  const row = verifyRateLimits.get(userId);
  if (!row) return false;
  if (Date.now() > row.resetAt) {
    verifyRateLimits.delete(userId);
    return false;
  }
  return row.count >= 5;
};

const registerVerifyFailure = (userId: number): void => {
  const now = Date.now();
  const row = verifyRateLimits.get(userId);
  if (!row || now > row.resetAt) {
    verifyRateLimits.set(userId, { count: 1, resetAt: now + VERIFY_WINDOW_MS });
    return;
  }
  verifyRateLimits.set(userId, { count: row.count + 1, resetAt: row.resetAt });
};

const clearVerifyFailures = (userId: number): void => {
  verifyRateLimits.delete(userId);
};

const signTokenAndSession = (
  userId: number,
  username: string,
  roleId: number,
  branchId: string | null,
  branchCode: string | null,
  branchName: string | null,
  isSuperAdmin: boolean,
  permissions: string[],
  expiresIn: "24h" | "8h"
): { token: string; expiresAt: string } => {
  const secret = getJwtSecret();
  const token = jwt.sign(
    { sub: String(userId), username, roleId, branchId, branchCode, branchName, isSuperAdmin, permissions },
    secret,
    { expiresIn }
  ) as string;

  const ms = expiresIn === "24h" ? 24 * 60 * 60 * 1000 : 8 * 60 * 60 * 1000;
  const expiresAt = new Date(Date.now() + ms).toISOString();
  const db = getDb();
  db.insert(sessions)
    .values({
      userId,
      tokenHash: hashToken(token),
      expiresAt,
    })
    .run();

  return { token, expiresAt };
};

export const authPublicRouter = Router();

authPublicRouter.post("/login", (req, res) => {
  try {
    const username = typeof req.body?.username === "string" ? req.body.username.trim() : "";
    const branchCodeRaw = typeof req.body?.branch_code === "string" ? req.body.branch_code.trim() : "";
    const branchCode = branchCodeRaw.toUpperCase();
    const password = typeof req.body?.password === "string" ? req.body.password : "";

    if (!username || !password) {
      sendError(res, 401, "INVALID_CREDENTIALS", "Invalid username or password. Please try again.");
      return;
    }

    const db = getDb();
    const rows = db
      .select({
        id: users.id,
        name: users.name,
        username: users.username,
        roleId: users.roleId,
        branchId: users.branchId,
        isSuperAdmin: users.isSuperAdmin,
        passwordHash: users.passwordHash,
        isActive: users.isActive,
        kitchenId: users.kitchenId,
        roleName: roles.name,
        roleKey: roles.roleKey,
        branchCode: branches.code,
        branchName: branches.name,
        branchActive: branches.isActive,
      })
      .from(users)
      .innerJoin(roles, eq(users.roleId, roles.id))
      .leftJoin(branches, eq(users.branchId, branches.id))
      .where(eq(users.username, username))
      .all();

    if (rows.length === 0) {
      sendError(res, 401, "INVALID_CREDENTIALS", "Invalid username or password. Please try again.");
      return;
    }

    let row = rows[0]!;
    const superAdminRow = rows.find((r) => r.isSuperAdmin === 1);
    if (!superAdminRow) {
      if (!branchCode) {
        sendError(res, 400, "BRANCH_CODE_REQUIRED", "Branch code is required for staff login.");
        return;
      }
      const match = rows.find((r) => (r.branchCode ?? "").toUpperCase() === branchCode);
      if (!match) {
        sendError(res, 401, "INVALID_CREDENTIALS", "Invalid username or password. Please try again.");
        return;
      }
      row = match;
    } else {
      row = superAdminRow;
    }

    if (row.isActive !== 1) {
      sendError(res, 401, "ACCOUNT_DEACTIVATED", "This account has been deactivated. Please contact your administrator.");
      return;
    }

    if (!bcrypt.compareSync(password, row.passwordHash)) {
      sendError(res, 401, "INVALID_CREDENTIALS", "Invalid username or password. Please try again.");
      return;
    }

    if (row.branchId && row.branchActive !== 1) {
      sendError(res, 403, "BRANCH_INACTIVE", "This branch is currently inactive. Please contact your system administrator.");
      return;
    }

    const permissions = getPermissionsForRole(row.roleId);
    const { token } = signTokenAndSession(
      row.id,
      row.username,
      row.roleId,
      row.branchId ?? null,
      row.branchCode ?? null,
      row.branchName ?? null,
      row.isSuperAdmin === 1,
      permissions,
      "24h"
    );

    sendSuccess(res, {
      token,
      user: {
        id: row.id,
        name: row.name,
        username: row.username,
        roleName: row.roleName,
        roleId: row.roleId,
        roleKey: row.roleKey ?? null,
        kitchenId: row.kitchenId ?? null,
        branchId: row.branchId ?? null,
        branchCode: row.branchCode ?? null,
        branchName: row.branchName ?? null,
        isSuperAdmin: row.isSuperAdmin === 1,
      },
      permissions,
    });
  } catch (e) {
    console.error("[auth/login]", e);
    sendError(res, 500, "SERVER_ERROR", "Something went wrong. Please try again.");
  }
});

authPublicRouter.post("/pin-login", (req, res) => {
  try {
    const userId = Number(req.body?.user_id);
    const pin = typeof req.body?.pin === "string" ? req.body.pin : "";

    if (!Number.isInteger(userId) || !pin) {
      sendError(res, 401, "INVALID_CREDENTIALS", "Incorrect PIN. Please try again.");
      return;
    }

    const db = getDb();
    const row = db
      .select({
        id: users.id,
        name: users.name,
        username: users.username,
        roleId: users.roleId,
        branchId: users.branchId,
        isSuperAdmin: users.isSuperAdmin,
        pin: users.pin,
        isActive: users.isActive,
        kitchenId: users.kitchenId,
        roleName: roles.name,
        roleKey: roles.roleKey,
        branchCode: branches.code,
        branchName: branches.name,
        branchActive: branches.isActive,
      })
      .from(users)
      .innerJoin(roles, eq(users.roleId, roles.id))
      .leftJoin(branches, eq(users.branchId, branches.id))
      .where(eq(users.id, userId))
      .get();

    if (!row) {
      sendError(res, 401, "INVALID_CREDENTIALS", "Incorrect PIN. Please try again.");
      return;
    }

    if (row.isActive !== 1) {
      sendError(res, 401, "ACCOUNT_DEACTIVATED", "This account has been deactivated. Please contact your administrator.");
      return;
    }

    if (row.pin == null || row.pin === "") {
      sendError(res, 400, "NO_PIN_CONFIGURED", "No PIN set up for this account. Please use password login.");
      return;
    }

    if (row.pin !== pin) {
      sendError(res, 401, "INVALID_PIN", "Incorrect PIN. Please try again.");
      return;
    }

    if (row.branchId && row.branchActive !== 1) {
      sendError(res, 403, "BRANCH_INACTIVE", "This branch is currently inactive. Please contact your system administrator.");
      return;
    }

    const permissions = getPermissionsForRole(row.roleId);
    const { token } = signTokenAndSession(
      row.id,
      row.username,
      row.roleId,
      row.branchId ?? null,
      row.branchCode ?? null,
      row.branchName ?? null,
      row.isSuperAdmin === 1,
      permissions,
      "8h"
    );

    sendSuccess(res, {
      token,
      user: {
        id: row.id,
        name: row.name,
        username: row.username,
        roleName: row.roleName,
        roleId: row.roleId,
        roleKey: row.roleKey ?? null,
        kitchenId: row.kitchenId ?? null,
        branchId: row.branchId ?? null,
        branchCode: row.branchCode ?? null,
        branchName: row.branchName ?? null,
        isSuperAdmin: row.isSuperAdmin === 1,
      },
      permissions,
    });
  } catch (e) {
    console.error("[auth/pin-login]", e);
    sendError(res, 500, "SERVER_ERROR", "Something went wrong. Please try again.");
  }
});

export const authProtectedRouter = Router();

authProtectedRouter.post("/logout", (req, res) => {
  try {
    const authHeader = req.headers.authorization;
    const token = authHeader?.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
    if (!token) {
      sendError(res, 401, "AUTH_REQUIRED", "Authentication required.");
      return;
    }
    const tokenHash = hashToken(token);
    getDb().delete(sessions).where(eq(sessions.tokenHash, tokenHash)).run();
    sendSuccess(res, { ok: true });
  } catch (e) {
    console.error("[auth/logout]", e);
    sendError(res, 500, "SERVER_ERROR", "Something went wrong. Please try again.");
  }
});

authProtectedRouter.post("/switch-branch", (req, res) => {
  try {
    const auth = req.auth as AuthPayload;
    const userId = Number(auth.sub);
    const targetBranchRaw = req.body?.target_branch_id;
    const targetBranchId =
      targetBranchRaw == null
        ? null
        : String(targetBranchRaw).trim()
          ? String(targetBranchRaw).trim()
          : null;

    const db = getDb();
    const user = db
      .select({
        id: users.id,
        username: users.username,
        roleId: users.roleId,
        roleName: roles.name,
        isSuperAdmin: users.isSuperAdmin,
      })
      .from(users)
      .innerJoin(roles, eq(users.roleId, roles.id))
      .where(eq(users.id, userId))
      .get();

    if (!user || user.isSuperAdmin !== 1) {
      sendError(res, 403, "FORBIDDEN", "This action is only available to the system administrator.");
      return;
    }

    let branchCode: string | null = null;
    let branchName: string | null = null;
    if (targetBranchId) {
      const branch = db
        .select({
          id: branches.id,
          code: branches.code,
          name: branches.name,
          isActive: branches.isActive,
        })
        .from(branches)
        .where(eq(branches.id, targetBranchId))
        .get();
      if (!branch) {
        sendError(res, 404, "NOT_FOUND", "Branch not found.");
        return;
      }
      if (branch.isActive !== 1) {
        sendError(res, 400, "BRANCH_INACTIVE", "This branch is currently inactive. Please contact your system administrator.");
        return;
      }
      branchCode = branch.code;
      branchName = branch.name;
    }

    // Persist selected context so refresh/login remains in chosen branch for super-admin.
    db
      .update(users)
      .set({ branchId: targetBranchId, updatedAt: new Date().toISOString() })
      .where(eq(users.id, user.id))
      .run();

    const permissions = getPermissionsForRole(user.roleId);
    const { token } = signTokenAndSession(
      user.id,
      user.username,
      user.roleId,
      targetBranchId,
      branchCode,
      branchName,
      true,
      permissions,
      "24h"
    );

    sendSuccess(res, {
      token,
      user: {
        id: user.id,
        username: user.username,
        roleId: user.roleId,
        roleName: user.roleName,
        branchId: targetBranchId,
        branchCode,
        branchName,
        isSuperAdmin: true,
      },
      permissions,
    });
  } catch (e) {
    console.error("[auth/switch-branch]", e);
    sendError(res, 500, "SERVER_ERROR", "Something went wrong. Please try again.");
  }
});

authProtectedRouter.get("/me", (req, res) => {
  try {
    const auth = req.auth as AuthPayload;
    const userId = Number(auth.sub);
    const db = getDb();
    const row = db
      .select({
        id: users.id,
        name: users.name,
        username: users.username,
        roleId: users.roleId,
        branchId: users.branchId,
        isSuperAdmin: users.isSuperAdmin,
        isActive: users.isActive,
        kitchenId: users.kitchenId,
        roleName: roles.name,
        roleKey: roles.roleKey,
      })
      .from(users)
      .innerJoin(roles, eq(users.roleId, roles.id))
      .where(eq(users.id, userId))
      .get();

    if (!row || row.isActive !== 1) {
      sendError(res, 401, "SESSION_EXPIRED", "Session expired. Please log in again.");
      return;
    }

    const permissions = getPermissionsForRole(row.roleId);
    const contextBranchId = row.branchId ?? auth.branchId ?? null;
    const contextBranch = contextBranchId
      ? db
          .select({
            id: branches.id,
            code: branches.code,
            name: branches.name,
            isActive: branches.isActive,
          })
          .from(branches)
          .where(eq(branches.id, contextBranchId))
          .get()
      : null;

    if (contextBranchId && !contextBranch) {
      sendError(res, 401, "SESSION_EXPIRED", "Session expired. Please log in again.");
      return;
    }
    if (contextBranch?.isActive === 0) {
      sendError(res, 403, "BRANCH_INACTIVE", "This branch is currently inactive. Please contact your system administrator.");
      return;
    }

    sendSuccess(res, {
      user: {
        id: row.id,
        name: row.name,
        username: row.username,
        roleName: row.roleName,
        roleId: row.roleId,
        roleKey: row.roleKey ?? null,
        kitchenId: row.kitchenId ?? null,
        branchId: contextBranch?.id ?? null,
        branchCode: contextBranch?.code ?? null,
        branchName: contextBranch?.name ?? null,
        isSuperAdmin: row.isSuperAdmin === 1,
      },
      permissions,
      tokenPermissions: auth.permissions ?? [],
    });
  } catch (e) {
    console.error("[auth/me]", e);
    sendError(res, 500, "SERVER_ERROR", "Something went wrong. Please try again.");
  }
});

authProtectedRouter.post("/change-password", (req, res) => {
  try {
    const auth = req.auth as AuthPayload;
    const userId = Number(auth.sub);
    const currentPassword = typeof req.body?.current_password === "string" ? req.body.current_password : "";
    const newPassword = typeof req.body?.new_password === "string" ? req.body.new_password : "";
    const confirm = typeof req.body?.confirm_new_password === "string" ? req.body.confirm_new_password : "";

    if (newPassword !== confirm) {
      sendError(res, 400, "VALIDATION_ERROR", "New passwords do not match.");
      return;
    }

    if (newPassword.length < 8 || !/[a-z]/.test(newPassword) || !/[A-Z]/.test(newPassword) || !/\d/.test(newPassword)) {
      sendError(res, 400, "VALIDATION_ERROR", "New password does not meet requirements.");
      return;
    }

    const db = getDb();
    const row = db
      .select({ passwordHash: users.passwordHash })
      .from(users)
      .where(eq(users.id, userId))
      .get();

    if (!row) {
      sendError(res, 401, "SESSION_EXPIRED", "Session expired. Please log in again.");
      return;
    }

    if (!bcrypt.compareSync(currentPassword, row.passwordHash)) {
      sendError(res, 400, "INVALID_PASSWORD", "Current password is incorrect.");
      return;
    }

    const passwordHash = bcrypt.hashSync(newPassword, 12);
    db.update(users).set({ passwordHash, updatedAt: new Date().toISOString() }).where(eq(users.id, userId)).run();

    db.delete(sessions).where(eq(sessions.userId, userId)).run();

    sendSuccess(res, { ok: true });
  } catch (e) {
    console.error("[auth/change-password]", e);
    sendError(res, 500, "SERVER_ERROR", "Something went wrong. Please try again.");
  }
});

authProtectedRouter.post("/set-pin", (req, res) => {
  try {
    const auth = req.auth as AuthPayload;
    const userId = Number(auth.sub);
    const currentPassword = typeof req.body?.current_password === "string" ? req.body.current_password : "";
    const pin = typeof req.body?.pin === "string" ? req.body.pin : "";
    const confirmPin = typeof req.body?.confirm_pin === "string" ? req.body.confirm_pin : "";

    if (!currentPassword) {
      sendError(res, 400, "VALIDATION_ERROR", "Current password is required.");
      return;
    }

    if (pin !== confirmPin) {
      sendError(res, 400, "VALIDATION_ERROR", "PIN and confirmation do not match.");
      return;
    }

    if (!/^\d{4,6}$/.test(pin)) {
      sendError(res, 400, "VALIDATION_ERROR", "PIN must be 4 to 6 digits.");
      return;
    }

    const db = getDb();
    const row = db
      .select({ passwordHash: users.passwordHash })
      .from(users)
      .where(eq(users.id, userId))
      .get();

    if (!row) {
      sendError(res, 401, "SESSION_EXPIRED", "Session expired. Please log in again.");
      return;
    }

    if (!bcrypt.compareSync(currentPassword, row.passwordHash)) {
      sendError(res, 400, "INVALID_PASSWORD", "Current password is incorrect.");
      return;
    }

    db.update(users).set({ pin, updatedAt: new Date().toISOString() }).where(eq(users.id, userId)).run();

    sendSuccess(res, { ok: true });
  } catch (e) {
    console.error("[auth/set-pin]", e);
    sendError(res, 500, "SERVER_ERROR", "Something went wrong. Please try again.");
  }
});

authProtectedRouter.post("/verify-password", (req, res) => {
  const userId = Number(req.auth?.sub ?? "");
  const password = typeof req.body?.password === "string" ? req.body.password : "";
  if (!Number.isInteger(userId) || !password) {
    sendError(res, 400, "VALIDATION_ERROR", "Password is required.");
    return;
  }
  if (isVerifyRateLimited(userId)) {
    sendError(res, 429, "VERIFY_RATE_LIMITED", "Too many failed attempts. Please wait 10 minutes before trying again.");
    return;
  }
  const row = getDb().select({ passwordHash: users.passwordHash }).from(users).where(eq(users.id, userId)).get();
  if (!row || !bcrypt.compareSync(password, row.passwordHash)) {
    registerVerifyFailure(userId);
    sendError(res, 401, "INVALID_PASSWORD", "Incorrect password.");
    return;
  }
  clearVerifyFailures(userId);
  sendSuccess(res, { success: true });
});

authProtectedRouter.post("/verify-pin", (req, res) => {
  const userId = Number(req.auth?.sub ?? "");
  const pin = typeof req.body?.pin === "string" ? req.body.pin.trim() : "";
  if (!Number.isInteger(userId) || !pin) {
    sendError(res, 400, "VALIDATION_ERROR", "PIN is required.");
    return;
  }
  if (isVerifyRateLimited(userId)) {
    sendError(res, 429, "VERIFY_RATE_LIMITED", "Too many failed attempts. Please wait 10 minutes before trying again.");
    return;
  }
  const row = getDb().select({ pin: users.pin }).from(users).where(eq(users.id, userId)).get();
  if (!row) {
    sendError(res, 401, "SESSION_EXPIRED", "Session expired. Please log in again.");
    return;
  }
  if (!row.pin) {
    sendSuccess(res, { success: false, code: "NO_PIN_CONFIGURED" });
    return;
  }
  if (row.pin !== pin) {
    registerVerifyFailure(userId);
    sendError(res, 401, "INVALID_PIN", "Incorrect PIN.");
    return;
  }
  clearVerifyFailures(userId);
  sendSuccess(res, { success: true });
});

authProtectedRouter.post("/verify-manager-pin", (req, res) => {
  const userId = Number(req.auth?.sub ?? "");
  const branchId = req.branch?.id ?? null;
  const pin = typeof req.body?.pin === "string" ? req.body.pin.trim() : "";
  if (!Number.isInteger(userId) || !pin) {
    sendError(res, 400, "VALIDATION_ERROR", "PIN is required.");
    return;
  }
  if (isVerifyRateLimited(userId)) {
    sendError(res, 429, "VERIFY_RATE_LIMITED", "Too many failed attempts. Please wait 10 minutes before trying again.");
    return;
  }
  const rows = getDb()
    .select({ id: users.id, name: users.name, pin: users.pin, roleName: roles.name, roleKey: roles.roleKey })
    .from(users)
    .innerJoin(roles, eq(users.roleId, roles.id))
    .where(and(eq(users.isActive, 1), branchId ? eq(users.branchId, branchId) : eq(users.isSuperAdmin, 1)))
    .all();
  const authorized = rows.find((u) => {
    const role = (u.roleKey ?? u.roleName ?? "").toUpperCase();
    return (role === "ADMIN" || role === "MANAGER" || u.roleName === "Admin" || u.roleName === "Manager") && u.pin === pin;
  });
  if (!authorized) {
    registerVerifyFailure(userId);
    sendError(res, 401, "INVALID_PIN", "Manager/Admin PIN is incorrect.");
    return;
  }
  clearVerifyFailures(userId);
  sendSuccess(res, { success: true, approved_by: { id: authorized.id, name: authorized.name } });
});
