export * from "./auth";
export * from "./audit";
export * from "./branches";
export * from "./customers";
export * from "./discounts";
export * from "./infrastructure";
export * from "./kitchens";
export * from "./loyalty";
export * from "./menu";
export * from "./notices";
export * from "./notification-preferences";
export * from "./orders";
export * from "./outlet";
export * from "./promos";
export * from "./receipts";
export * from "./reservations";
export * from "./stock";
export * from "./staff-management";
export * from "./suppliers";
export * from "./sync";
export * from "./sync-conflicts";
export * from "./tables";

import * as auth from "./auth";
import * as audit from "./audit";
import * as branches from "./branches";
import * as customers from "./customers";
import * as discounts from "./discounts";
import * as infrastructure from "./infrastructure";
import * as kitchens from "./kitchens";
import * as loyalty from "./loyalty";
import * as menu from "./menu";
import * as notices from "./notices";
import * as notificationPreferences from "./notification-preferences";
import * as orders from "./orders";
import * as outlet from "./outlet";
import * as promos from "./promos";
import * as receipts from "./receipts";
import * as reservations from "./reservations";
import * as stock from "./stock";
import * as staffManagement from "./staff-management";
import * as suppliers from "./suppliers";
import * as sync from "./sync";
import * as syncConflicts from "./sync-conflicts";
import * as tables from "./tables";

export const schema = {
  ...auth,
  ...audit,
  ...branches,
  ...customers,
  ...discounts,
  ...infrastructure,
  ...kitchens,
  ...loyalty,
  ...menu,
  ...notices,
  ...notificationPreferences,
  ...orders,
  ...outlet,
  ...promos,
  ...receipts,
  ...reservations,
  ...stock,
  ...staffManagement,
  ...suppliers,
  ...sync,
  ...syncConflicts,
  ...tables,
};
