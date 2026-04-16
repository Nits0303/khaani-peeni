export * from "./auth";
export * from "./audit";
export * from "./customers";
export * from "./discounts";
export * from "./menu";
export * from "./notices";
export * from "./orders";
export * from "./outlet";
export * from "./receipts";
export * from "./stock";
export * from "./sync";
export * from "./sync-conflicts";
export * from "./tables";

import * as auth from "./auth";
import * as audit from "./audit";
import * as customers from "./customers";
import * as discounts from "./discounts";
import * as menu from "./menu";
import * as notices from "./notices";
import * as orders from "./orders";
import * as outlet from "./outlet";
import * as receipts from "./receipts";
import * as stock from "./stock";
import * as sync from "./sync";
import * as syncConflicts from "./sync-conflicts";
import * as tables from "./tables";

export const schema = {
  ...auth,
  ...audit,
  ...customers,
  ...discounts,
  ...menu,
  ...notices,
  ...orders,
  ...outlet,
  ...receipts,
  ...stock,
  ...sync,
  ...syncConflicts,
  ...tables,
};
