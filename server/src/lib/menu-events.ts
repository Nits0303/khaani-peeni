import { emitToAll, emitToBranch } from "../socket/socket-registry";
import { invalidatePosDataCache } from "./pos-menu-cache";
import { recordSyncEvent } from "./sync-event";

export type MenuEntityType = "category" | "item" | "variant" | "modifier";

export type MenuChangeType =
  | "CREATED"
  | "UPDATED"
  | "DELETED"
  | "ENABLED"
  | "DISABLED"
  | "RECIPE_UPDATED"
  | "INGREDIENTS_UPDATED";

export const emitMenuChanged = (
  entityType: MenuEntityType,
  entityId: number,
  changeType: MenuChangeType,
  branchId?: string | null
): void => {
  if (branchId) {
    invalidatePosDataCache(branchId);
  } else {
    invalidatePosDataCache();
  }
  const payload = {
    entity_type: entityType,
    entity_id: entityId,
    change_type: changeType,
    branch_id: branchId ?? null,
  };
  if (branchId) {
    emitToBranch(branchId, "MENU_CHANGED", payload);
  } else {
    emitToAll("MENU_CHANGED", payload);
  }
  /* Sprint 18 — sync pipeline */
  recordSyncEvent({
    eventType: "MENU_CHANGED",
    payload,
    deviceId: "system",
    userId: null,
  });
};
