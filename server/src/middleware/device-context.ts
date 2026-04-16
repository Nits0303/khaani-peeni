import { randomUUID } from "node:crypto";
import type { NextFunction, Request, Response } from "express";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Sprint 18 — X-Device-ID on every authenticated API request. */
export const deviceContextMiddleware = (req: Request, _res: Response, next: NextFunction): void => {
  const raw = req.headers["x-device-id"];
  const s = typeof raw === "string" ? raw.trim() : "";
  req.deviceId = UUID_RE.test(s) ? s : randomUUID();
  next();
};
