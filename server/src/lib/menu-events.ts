import { emitToAll } from "../socket/socket-registry";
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
  changeType: MenuChangeType
): void => {
  invalidatePosDataCache();
  const payload = {
    entity_type: entityType,
    entity_id: entityId,
    change_type: changeType,
  };
  emitToAll("MENU_CHANGED", payload);
  /* Sprint 18 — sync pipeline */
  recordSyncEvent({
    eventType: "MENU_CHANGED",
    payload,
    deviceId: "system",
    userId: null,
  });
};
