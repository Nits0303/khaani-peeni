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
}

export interface AppNotification {
  id: string;
  title: string;
  message: string;
  createdAt: string;
  read: boolean;
}
