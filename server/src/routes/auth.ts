import { createHash } from "node:crypto";
import { Router } from "express";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { and, eq } from "drizzle-orm";
import { getJwtSecret } from "../auth/jwt-secret";
import { getPermissionsForRole } from "../auth/role-permissions";
import { getDb } from "../db";
import { roles, sessions, users } from "../db/schema";
import { sendError, sendSuccess } from "../lib/api-response";
import type { AuthPayload } from "../types/express";

const hashToken = (token: string): string => createHash("sha256").update(token).digest("hex");

const signTokenAndSession = (
  userId: number,
  username: string,
  roleId: number,
  permissions: string[],
  expiresIn: "24h" | "8h"
): { token: string; expiresAt: string } => {
  const secret = getJwtSecret();
  const token = jwt.sign(
    { sub: String(userId), username, roleId, permissions },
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
    const password = typeof req.body?.password === "string" ? req.body.password : "";

    if (!username || !password) {
      sendError(res, 401, "INVALID_CREDENTIALS", "Invalid username or password. Please try again.");
      return;
    }

    const db = getDb();
    const row = db
      .select({
        id: users.id,
        name: users.name,
        username: users.username,
        roleId: users.roleId,
        passwordHash: users.passwordHash,
        isActive: users.isActive,
        roleName: roles.name,
      })
      .from(users)
      .innerJoin(roles, eq(users.roleId, roles.id))
      .where(eq(users.username, username))
      .get();

    if (!row) {
      sendError(res, 401, "INVALID_CREDENTIALS", "Invalid username or password. Please try again.");
      return;
    }

    if (row.isActive !== 1) {
      sendError(res, 401, "ACCOUNT_DEACTIVATED", "This account has been deactivated. Please contact your administrator.");
      return;
    }

    if (!bcrypt.compareSync(password, row.passwordHash)) {
      sendError(res, 401, "INVALID_CREDENTIALS", "Invalid username or password. Please try again.");
      return;
    }

    const permissions = getPermissionsForRole(row.roleId);
    const { token } = signTokenAndSession(row.id, row.username, row.roleId, permissions, "24h");

    sendSuccess(res, {
      token,
      user: {
        id: row.id,
        name: row.name,
        username: row.username,
        roleName: row.roleName,
        roleId: row.roleId,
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
        pin: users.pin,
        isActive: users.isActive,
        roleName: roles.name,
      })
      .from(users)
      .innerJoin(roles, eq(users.roleId, roles.id))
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

    const permissions = getPermissionsForRole(row.roleId);
    const { token } = signTokenAndSession(row.id, row.username, row.roleId, permissions, "8h");

    sendSuccess(res, {
      token,
      user: {
        id: row.id,
        name: row.name,
        username: row.username,
        roleName: row.roleName,
        roleId: row.roleId,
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
        isActive: users.isActive,
        roleName: roles.name,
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

    sendSuccess(res, {
      user: {
        id: row.id,
        name: row.name,
        username: row.username,
        roleName: row.roleName,
        roleId: row.roleId,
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
