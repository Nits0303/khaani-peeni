/** User-facing labels for legacy API kitchen modes (UNIVERSAL = MENU, FLOOR_LOCKED = FLOOR). */

export type LegacyKitchenApiMode = "SINGULAR" | "FLOOR_LOCKED" | "UNIVERSAL";

export const KITCHEN_MODE_LABEL: Record<LegacyKitchenApiMode, string> = {
  SINGULAR: "Singular",
  UNIVERSAL: "Menu Mode",
  FLOOR_LOCKED: "Floor Mode",
};

export const KITCHEN_MODE_DESCRIPTION: Record<LegacyKitchenApiMode, string> = {
  SINGULAR: "One kitchen handles all KOTs. No routing needed. Best for small restaurants.",
  UNIVERSAL:
    "Multiple kitchens. Items are assigned to specific kitchens or station groups. Tables on any floor can send to any kitchen. No floor restrictions.",
  FLOOR_LOCKED:
    "Multiple kitchens locked to floors. Tables on a floor send KOTs to kitchens on that floor. Manual cross-floor redistribution available in the Kitchen Display.",
};

export const kitchenModeLabel = (mode: string | null | undefined): string => {
  const key = String(mode ?? "SINGULAR").toUpperCase();
  if (key === "MENU") return KITCHEN_MODE_LABEL.UNIVERSAL;
  if (key === "FLOOR") return KITCHEN_MODE_LABEL.FLOOR_LOCKED;
  if (key in KITCHEN_MODE_LABEL) return KITCHEN_MODE_LABEL[key as LegacyKitchenApiMode];
  return KITCHEN_MODE_LABEL.SINGULAR;
};
