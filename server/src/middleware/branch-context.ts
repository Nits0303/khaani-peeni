import type { NextFunction, Request, Response } from "express";
import { eq } from "drizzle-orm";
import { getDb } from "../db";
import { branches } from "../db/schema";
import { sendError } from "../lib/api-response";
import type { AuthPayload } from "../types/express";

const EXEMPT_PATH_PREFIXES = ["/auth", "/branches"];
const EXEMPT_METHOD_PATHS = new Set([
  "GET /system/connectivity",
  "GET /settings/outlet",
  "PUT /settings/outlet",
  "GET /staff/check-username",
]);

export const branchContextMiddleware = (req: Request, res: Response, next: NextFunction): void => {
  if (EXEMPT_PATH_PREFIXES.some((prefix) => req.path === prefix || req.path.startsWith(`${prefix}/`))) {
    next();
    return;
  }
  if (EXEMPT_METHOD_PATHS.has(`${req.method} ${req.path}`)) {
    next();
    return;
  }

  const auth = req.auth as AuthPayload | undefined;
  if (!auth) {
    sendError(res, 401, "AUTH_REQUIRED", "Authentication required.");
    return;
  }
  if (auth.branchId == null) {
    if (!auth.isSuperAdmin) {
      sendError(res, 403, "BRANCH_CONTEXT_REQUIRED", "Select a branch to access this module.");
      return;
    }
    req.branch = null;
    next();
    return;
  }
  const db = getDb();
  const branch = db
    .select({
      id: branches.id,
      code: branches.code,
      name: branches.name,
      targetSales: branches.targetSales,
      isActive: branches.isActive,
    })
    .from(branches)
    .where(eq(branches.id, auth.branchId))
    .get();
  if (!branch) {
    sendError(res, 403, "INVALID_BRANCH_CONTEXT", "Branch context is invalid.");
    return;
  }
  if (branch.isActive !== 1) {
    sendError(res, 403, "BRANCH_INACTIVE", "Your assigned branch is currently inactive. Please contact your system administrator.");
    return;
  }
  // Normalize the id to a string with no trailing ".0". better-sqlite3 returns the
  // underlying storage type (number for integer-stored ids) and JS strict equality
  // breaks once the same id flows back to comparisons against text columns.
  req.branch = {
    ...branch,
    id: String(branch.id).replace(/\.0$/, "").trim(),
  };
  next();
};
