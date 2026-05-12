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
