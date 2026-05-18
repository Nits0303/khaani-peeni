/** Sprint 29 DB + API mapping (branch `kitchen_config.routing_mode` ↔ legacy KOT / client modes). */

export type KitchenRoutingMode = "SINGULAR" | "MENU" | "FLOOR";

/** Used by KOT resolver (`kitchen-routing.ts`) and existing renderer payloads. */
export type LegacyKitchenApiMode = "SINGULAR" | "FLOOR_LOCKED" | "UNIVERSAL";

export function routingModeToLegacy(mode: string | null | undefined): LegacyKitchenApiMode {
  const m = String(mode ?? "SINGULAR").toUpperCase();
  if (m === "MENU") {
    return "UNIVERSAL";
  }
  if (m === "FLOOR") {
    return "FLOOR_LOCKED";
  }
  return "SINGULAR";
}

export function legacyApiModeToRouting(mode: string): KitchenRoutingMode {
  const m = mode.trim().toUpperCase();
  if (m === "FLOOR_LOCKED" || m === "FLOOR") {
    return "FLOOR";
  }
  if (m === "UNIVERSAL" || m === "MENU") {
    return "MENU";
  }
  return "SINGULAR";
}

export const LEGACY_KITCHEN_PUT_MODES = new Set<string>([
  "SINGULAR",
  "FLOOR_LOCKED",
  "UNIVERSAL",
  "MENU",
  "FLOOR",
]);
