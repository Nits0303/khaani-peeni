export type SidebarRouteKey =
  | "dashboard"
  | "orders"
  | "receipts"
  | "stock"
  | "analytics"
  | "menu"
  | "customers"
  | "settings";

export interface UserProfile {
  id: number;
  name: string;
  username: string;
  roleName: string;
  roleId: number;
  /** Sprint 28 — role identifier from the DB so the client can branch on role kind. */
  roleKey?: string | null;
  /** Sprint 28 — for Kitchen Staff, the kitchen they should see on the Kitchen Display. */
  kitchenId?: number | null;
  branchId?: string | null;
  branchCode?: string | null;
  branchName?: string | null;
  isSuperAdmin?: boolean;
}

export interface AppNotification {
  id: string;
  title: string;
  message: string;
  createdAt: string;
  read: boolean;
}
