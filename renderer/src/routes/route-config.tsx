import type { LucideIcon } from "lucide-react";
import {
  BarChart2,
  Building2,
  FileText,
  LayoutDashboard,
  Package,
  Settings,
  ShoppingCart,
  Users,
  UtensilsCrossed,
} from "lucide-react";

export interface AppRoute {
  path: string;
  label: string;
  icon: LucideIcon;
  /** Single permission (use with `anyOfPermissions` unset). */
  permission?: string;
  /** If set, user needs at least one of these permissions (e.g. Stock: ACCESS_STOCK or CAN_LOG_WASTAGE). */
  anyOfPermissions?: string[];
  /** Show in nav for any logged-in user (no permission check). */
  authOnly?: boolean;
}

export const appRoutes: AppRoute[] = [
  { path: "/", label: "Dashboard", icon: LayoutDashboard, permission: "ACCESS_DASHBOARD" },
  { path: "/orders", label: "Orders", icon: ShoppingCart, permission: "ACCESS_ORDERS" },
  { path: "/infrastructure", label: "Infrastructure", icon: Building2, authOnly: true },
  { path: "/receipts", label: "Receipts", icon: FileText, permission: "ACCESS_RECEIPTS" },
  { path: "/stock", label: "Stock", icon: Package, anyOfPermissions: ["ACCESS_STOCK", "CAN_LOG_WASTAGE"] },
  { path: "/analytics", label: "Analytics", icon: BarChart2, permission: "ACCESS_ANALYTICS" },
  { path: "/menu", label: "Menu", icon: UtensilsCrossed, permission: "ACCESS_MENU" },
  { path: "/customers", label: "Customers", icon: Users, permission: "ACCESS_ORDERS" },
  { path: "/settings", label: "Restaurant Settings", icon: Settings, permission: "ACCESS_SETTINGS" },
];
