import { sql } from "drizzle-orm";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { paymentModes, rolePermissions, roles, schema } from "./schema";

type Db = BetterSQLite3Database<typeof schema>;

const ADMIN_PERMISSIONS = [
  "ACCESS_DASHBOARD",
  "ACCESS_ORDERS",
  "ACCESS_MENU",
  "ACCESS_STOCK",
  "ACCESS_RECEIPTS",
  "ACCESS_ANALYTICS",
  "ACCESS_SETTINGS",
  "CAN_CREATE_ORDER",
  "CAN_EDIT_ORDER",
  "CAN_CANCEL_ORDER",
  "CAN_MARK_ORDER_COMPLETED",
  "CAN_SEND_KOT",
  "CAN_REFUND_RECEIPT",
  "CAN_VOID_RECEIPT",
  "CAN_PRINT_INVOICE",
  "CAN_LOG_WASTAGE",
  "CAN_ADD_STOCK",
  "CAN_MANAGE_STAFF",
  "CAN_MANAGE_ROLES",
  "CAN_CONFIGURE_SETTINGS",
  "CAN_MANAGE_STAFF_ATTENDANCE",
  "CAN_MANAGE_LEAVE_REQUESTS",
  "CAN_CREATE_WARNING",
  "CAN_MANAGE_TABLES",
  "CAN_MANAGE_NOTICES",
  "CAN_VIEW_AUDIT_LOGS",
  "CAN_MANAGE_RESERVATIONS",
  "CAN_MERGE_TABLES",
  "CAN_MANAGE_KITCHENS",
] as const;

const CASHIER_PERMISSIONS = [
  "ACCESS_DASHBOARD",
  "ACCESS_ORDERS",
  "ACCESS_RECEIPTS",
  "CAN_CREATE_ORDER",
  "CAN_EDIT_ORDER",
  "CAN_CANCEL_ORDER",
  "CAN_MARK_ORDER_COMPLETED",
  "CAN_SEND_KOT",
  "CAN_PRINT_INVOICE",
  "CAN_MANAGE_RESERVATIONS",
] as const;

const WAITER_PERMISSIONS = [
  "ACCESS_ORDERS",
  "CAN_CREATE_ORDER",
  "CAN_EDIT_ORDER",
  "CAN_MARK_ORDER_COMPLETED",
  "CAN_SEND_KOT",
  "CAN_MANAGE_RESERVATIONS",
  "CAN_MERGE_TABLES",
] as const;

const KITCHEN_PERMISSIONS = ["ACCESS_ORDERS", "CAN_LOG_WASTAGE"] as const;
const MANAGER_PERMISSIONS = [
  ...CASHIER_PERMISSIONS,
  "ACCESS_SETTINGS",
  "CAN_MANAGE_STAFF",
  "CAN_MANAGE_ROLES",
  "CAN_MANAGE_STAFF_ATTENDANCE",
  "CAN_MANAGE_LEAVE_REQUESTS",
  "CAN_CREATE_WARNING",
  "CAN_MANAGE_TABLES",
  "CAN_MANAGE_NOTICES",
  "CAN_VIEW_AUDIT_LOGS",
  "CAN_MERGE_TABLES",
  "CAN_MANAGE_KITCHENS",
] as const;

export const runSeedIfNeeded = (db: Db): void => {
  const row = db
    .select({ count: sql<number>`count(*)` })
    .from(roles)
    .get();
  const roleCount = row?.count ?? 0;
  if (roleCount > 0) {
    return;
  }

  db.insert(roles)
    .values([
      { name: "Admin", isDefault: 1 },
      { name: "Cashier", isDefault: 1 },
      { name: "Waiter", isDefault: 1 },
      { name: "Kitchen Staff", isDefault: 1 },
      { name: "Manager", isDefault: 1 },
    ])
    .run();

  const allRoles = db.select().from(roles).all();
  const idByName = new Map(allRoles.map((r) => [r.name, r.id]));

  const insertPerms = (roleName: string, perms: readonly string[]): void => {
    const roleId = idByName.get(roleName);
    if (roleId === undefined) {
      throw new Error(`Seed: missing role ${roleName}`);
    }
    for (const permission of perms) {
      db.insert(rolePermissions).values({ roleId, permission, granted: 1 }).run();
    }
  };

  insertPerms("Admin", ADMIN_PERMISSIONS);
  insertPerms("Cashier", CASHIER_PERMISSIONS);
  insertPerms("Waiter", WAITER_PERMISSIONS);
  insertPerms("Kitchen Staff", KITCHEN_PERMISSIONS);
  insertPerms("Manager", MANAGER_PERMISSIONS);

  db.insert(paymentModes)
    .values([
      { name: "Cash", isActive: 1, sortOrder: 1 },
      { name: "Card", isActive: 1, sortOrder: 2 },
      { name: "UPI", isActive: 1, sortOrder: 3 },
    ])
    .run();
};
