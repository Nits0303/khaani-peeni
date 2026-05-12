import type { JwtPayload } from "jsonwebtoken";

export interface AuthPayload extends JwtPayload {
  sub: string;
  username: string;
  roleId: number;
  branchId: string | null;
  branchCode: string | null;
  branchName: string | null;
  isSuperAdmin: boolean;
  permissions: string[];
}

export interface BranchPayload {
  id: string;
  code: string;
  name: string;
  targetSales: number;
  isActive: number;
}

declare global {
  namespace Express {
    interface Request {
      auth?: AuthPayload;
      branch?: BranchPayload | null;
      /** UUID from X-Device-ID or server-generated per request (Sprint 18). */
      deviceId?: string;
    }
  }
}

export {};
