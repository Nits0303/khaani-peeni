import type { JwtPayload } from "jsonwebtoken";

export interface AuthPayload extends JwtPayload {
  sub: string;
  username: string;
  roleId: number;
  permissions: string[];
}

declare global {
  namespace Express {
    interface Request {
      auth?: AuthPayload;
      /** UUID from X-Device-ID or server-generated per request (Sprint 18). */
      deviceId?: string;
    }
  }
}

export {};
