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
