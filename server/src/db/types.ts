import {
  additionalCharges,
  auditLogs,
  categories,
  coupons,
  customers,
  customFields,
  discounts,
  ingredients,
  items,
  kotBatchItems,
  kotBatches,
  modifierIngredients,
  modifiers,
  notices,
  orderItemModifiers,
  orderItems,
  orders,
  outletConfig,
  paymentModes,
  receiptVersions,
  receipts,
  recipeIngredients,
  restaurantTables,
  rolePermissions,
  roles,
  sessions,
  stockLedger,
  syncEvents,
  users,
  variants,
  wastageLog,
} from "./schema";

export type UserSelect = typeof users.$inferSelect;
export type UserInsert = typeof users.$inferInsert;

export type RoleSelect = typeof roles.$inferSelect;
export type RoleInsert = typeof roles.$inferInsert;

export type RolePermissionSelect = typeof rolePermissions.$inferSelect;
export type RolePermissionInsert = typeof rolePermissions.$inferInsert;

export type SessionSelect = typeof sessions.$inferSelect;
export type SessionInsert = typeof sessions.$inferInsert;

export type OutletConfigSelect = typeof outletConfig.$inferSelect;
export type OutletConfigInsert = typeof outletConfig.$inferInsert;

export type PaymentModeSelect = typeof paymentModes.$inferSelect;
export type PaymentModeInsert = typeof paymentModes.$inferInsert;

export type AdditionalChargeSelect = typeof additionalCharges.$inferSelect;
export type AdditionalChargeInsert = typeof additionalCharges.$inferInsert;

export type CustomFieldSelect = typeof customFields.$inferSelect;
export type CustomFieldInsert = typeof customFields.$inferInsert;

export type RestaurantTableSelect = typeof restaurantTables.$inferSelect;
export type RestaurantTableInsert = typeof restaurantTables.$inferInsert;

export type CategorySelect = typeof categories.$inferSelect;
export type CategoryInsert = typeof categories.$inferInsert;

export type ItemSelect = typeof items.$inferSelect;
export type ItemInsert = typeof items.$inferInsert;

export type VariantSelect = typeof variants.$inferSelect;
export type VariantInsert = typeof variants.$inferInsert;

export type ModifierSelect = typeof modifiers.$inferSelect;
export type ModifierInsert = typeof modifiers.$inferInsert;

export type IngredientSelect = typeof ingredients.$inferSelect;
export type IngredientInsert = typeof ingredients.$inferInsert;

export type RecipeIngredientSelect = typeof recipeIngredients.$inferSelect;
export type RecipeIngredientInsert = typeof recipeIngredients.$inferInsert;

export type ModifierIngredientSelect = typeof modifierIngredients.$inferSelect;
export type ModifierIngredientInsert = typeof modifierIngredients.$inferInsert;

export type StockLedgerSelect = typeof stockLedger.$inferSelect;
export type StockLedgerInsert = typeof stockLedger.$inferInsert;

export type WastageLogSelect = typeof wastageLog.$inferSelect;
export type WastageLogInsert = typeof wastageLog.$inferInsert;

export type OrderSelect = typeof orders.$inferSelect;
export type OrderInsert = typeof orders.$inferInsert;

export type OrderItemSelect = typeof orderItems.$inferSelect;
export type OrderItemInsert = typeof orderItems.$inferInsert;

export type OrderItemModifierSelect = typeof orderItemModifiers.$inferSelect;
export type OrderItemModifierInsert = typeof orderItemModifiers.$inferInsert;

export type KotBatchSelect = typeof kotBatches.$inferSelect;
export type KotBatchInsert = typeof kotBatches.$inferInsert;

export type KotBatchItemSelect = typeof kotBatchItems.$inferSelect;
export type KotBatchItemInsert = typeof kotBatchItems.$inferInsert;

export type ReceiptSelect = typeof receipts.$inferSelect;
export type ReceiptInsert = typeof receipts.$inferInsert;

export type ReceiptVersionSelect = typeof receiptVersions.$inferSelect;
export type ReceiptVersionInsert = typeof receiptVersions.$inferInsert;

export type DiscountSelect = typeof discounts.$inferSelect;
export type DiscountInsert = typeof discounts.$inferInsert;

export type CouponSelect = typeof coupons.$inferSelect;
export type CouponInsert = typeof coupons.$inferInsert;

export type CustomerSelect = typeof customers.$inferSelect;
export type CustomerInsert = typeof customers.$inferInsert;

export type NoticeSelect = typeof notices.$inferSelect;
export type NoticeInsert = typeof notices.$inferInsert;

export type AuditLogSelect = typeof auditLogs.$inferSelect;
export type AuditLogInsert = typeof auditLogs.$inferInsert;

export type SyncEventSelect = typeof syncEvents.$inferSelect;
export type SyncEventInsert = typeof syncEvents.$inferInsert;
