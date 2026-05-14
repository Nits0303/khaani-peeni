import type { Response } from "express";

export interface ApiErrorBody {
  code: string;
  message: string;
  details?: unknown;
}

export const sendSuccess = <T>(res: Response, data: T, status = 200): void => {
  res.status(status).json({ success: true, data });
};

export const sendError = (
  res: Response,
  status: number,
  code: string,
  message: string,
  details?: unknown,
): void => {
  const error: ApiErrorBody = { code, message };
  if (details !== undefined) {
    error.details = details;
  }
  res.status(status).json({ success: false, error });
};
