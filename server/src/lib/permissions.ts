import type { Request, Response } from "express";
import { sendError } from "./api-response";

/**
 * Call from route handlers to enforce a permission. Returns true if allowed; otherwise sends 403 and returns false.
 */
export const checkPermission = (req: Request, res: Response, permission: string): boolean => {
  if (!req.auth?.permissions?.includes(permission)) {
    sendError(res, 403, "FORBIDDEN", "You do not have permission to perform this action.");
    return false;
  }
  return true;
};

/**
 * Allow if the request has ANY of the listed permissions. Useful for sub-sections that are
 * accessible to either the catch-all admin permission or a more granular permission (e.g.,
 * Tables can be managed by `CAN_CONFIGURE_SETTINGS` or `CAN_MANAGE_TABLES`).
 */
export const checkAnyPermission = (
  req: Request,
  res: Response,
  permissions: string[]
): boolean => {
  const granted = req.auth?.permissions ?? [];
  if (!permissions.some((p) => granted.includes(p))) {
    sendError(res, 403, "FORBIDDEN", "You do not have permission to perform this action.");
    return false;
  }
  return true;
};
