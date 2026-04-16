import type { StagedModifier } from "@renderer/stores/orders-store";

export const lineTotalPaiseFromParts = (
  variantPrice: number,
  mods: { price_snapshot: number; quantity: number }[],
  qty: number
): number => {
  let modSum = 0;
  for (const m of mods) {
    modSum += m.price_snapshot * m.quantity;
  }
  return (variantPrice + modSum) * qty;
};

export const lineTotalPaiseStaged = (line: {
  price_snapshot: number;
  modifiers: StagedModifier[];
  quantity: number;
}): number =>
  lineTotalPaiseFromParts(
    line.price_snapshot,
    line.modifiers.map((m) => ({ price_snapshot: m.price_snapshot, quantity: m.quantity })),
    line.quantity
  );
