/** Short label shown beside quantities in the UI (base unit). */
export const shortStockUnit = (unit: string): string => {
  const u = unit.trim().toLowerCase();
  if (u === "grams") {
    return "g";
  }
  if (u === "ml") {
    return "ml";
  }
  if (u === "pcs") {
    return "pcs";
  }
  if (u === "kg") {
    return "kg";
  }
  if (u === "litre" || u === "litres") {
    return "L";
  }
  return unit.trim();
};

/** Display-only conversion: base units in DB; show kg / L when large (Sprint 14). */
export const formatStockDisplay = (unit: string, baseValue: number): { valueLabel: string; unitLabel: string } => {
  const u = unit.trim().toLowerCase();
  if (u === "grams" && baseValue >= 1000) {
    const v = baseValue / 1000;
    return { valueLabel: trimFloat(v), unitLabel: "kg" };
  }
  if (u === "ml" && baseValue >= 1000) {
    const v = baseValue / 1000;
    return { valueLabel: trimFloat(v), unitLabel: "L" };
  }
  return { valueLabel: trimFloat(baseValue), unitLabel: shortStockUnit(unit) };
};

const trimFloat = (n: number): string => {
  const s = n.toFixed(3);
  return s.replace(/\.?0+$/, "");
};

export const stockStatusForRow = (
  current: number,
  threshold: number
): "CRITICAL" | "LOW" | "OK" => {
  if (current <= 0) {
    return "CRITICAL";
  }
  if (current <= threshold) {
    return "LOW";
  }
  return "OK";
};
