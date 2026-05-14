import type { kitchens } from "../db/schema";

export type KitchenMode = "SINGULAR" | "FLOOR_LOCKED" | "UNIVERSAL";

export type KitchenRow = typeof kitchens.$inferSelect;

const MAX_FALLBACK_HOPS = 12;

/**
 * Resolve which physical kitchen receives KOTs for an item assigned to `itemKitchenId`,
 * following inactive → fallback_kitchen_id chains. Returns null if the item cannot be routed.
 */
export const resolveKotTargetKitchenId = (
  kitchenById: Map<number, KitchenRow>,
  itemKitchenId: number | null,
  mode: KitchenMode,
  mainKitchenId: number | null
): { resolvedId: number | null; usedFallbackChain: boolean; errorCode?: "MISSING" | "INACTIVE_NO_FALLBACK" } => {
  if (mode === "SINGULAR") {
    if (mainKitchenId == null) {
      return { resolvedId: null, usedFallbackChain: false, errorCode: "MISSING" };
    }
    const used = itemKitchenId != null && itemKitchenId !== mainKitchenId;
    return { resolvedId: mainKitchenId, usedFallbackChain: used };
  }

  if (itemKitchenId == null) {
    return { resolvedId: null, usedFallbackChain: false, errorCode: "MISSING" };
  }

  let current = kitchenById.get(itemKitchenId) ?? null;
  if (!current) {
    return { resolvedId: null, usedFallbackChain: false, errorCode: "MISSING" };
  }

  const startId = current.id;
  let hops = 0;
  while (current.isActive !== 1 && current.fallbackKitchenId != null && hops < MAX_FALLBACK_HOPS) {
    hops += 1;
    const nextId = current.fallbackKitchenId;
    const next = kitchenById.get(nextId) ?? null;
    if (!next || next.id === current.id) {
      break;
    }
    current = next;
  }

  const usedFallbackChain = current.id !== startId;
  if (current.isActive !== 1) {
    if (current.fallbackKitchenId == null) {
      return { resolvedId: null, usedFallbackChain, errorCode: "INACTIVE_NO_FALLBACK" };
    }
    return { resolvedId: null, usedFallbackChain, errorCode: "MISSING" };
  }

  return { resolvedId: current.id, usedFallbackChain };
};
