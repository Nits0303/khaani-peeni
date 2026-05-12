import { createHash } from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import jwt from "jsonwebtoken";
import { and, eq, gt } from "drizzle-orm";
import { getJwtSecret } from "../auth/jwt-secret";
import { getPermissionsForRole } from "../auth/role-permissions";
import { getDb } from "../db";
import { sendError } from "../lib/api-response";
import { sessions } from "../db/schema";
import type { AuthPayload } from "../types/express";

const hashToken = (token: string): string => createHash("sha256").update(token).digest("hex");

export const authMiddleware = (req: Request, res: Response, next: NextFunction): void => {
  const authHeader = req.headers.authorization;
  if (!authHeader?.startsWith("Bearer ")) {
    sendError(res, 401, "AUTH_REQUIRED", "Authentication required.");
    return;
  }

  const token = authHeader.slice(7).trim();
  if (!token) {
    sendError(res, 401, "AUTH_REQUIRED", "Authentication required.");
    return;
  }

  let payload: AuthPayload;
  try {
    const secret = getJwtSecret();
    payload = jwt.verify(token, secret) as AuthPayload;
  } catch {
    sendError(res, 401, "SESSION_EXPIRED", "Session expired. Please log in again.");
    return;
  }

  const tokenHash = hashToken(token);
  const db = getDb();
  const now = new Date().toISOString();

  const session = db
    .select()
    .from(sessions)
    .where(and(eq(sessions.tokenHash, tokenHash), gt(sessions.expiresAt, now)))
    .get();

  if (!session) {
    sendError(res, 401, "SESSION_EXPIRED", "Session expired. Please log in again.");
    return;
  }

  const freshPermissions = getPermissionsForRole(payload.roleId);
  req.auth = {
    ...payload,
    branchId: typeof payload.branchId === "string" ? payload.branchId : null,
    branchCode: typeof payload.branchCode === "string" ? payload.branchCode : null,
    branchName: typeof payload.branchName === "string" ? payload.branchName : null,
    isSuperAdmin: payload.isSuperAdmin === true,
    permissions: freshPermissions,
  };
  next();
};
