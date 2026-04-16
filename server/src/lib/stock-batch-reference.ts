/** Recipe scaling: quantities in DB are per this many base units for grams/ml (Sprint 14). */
export const batchReferenceSizeForUnit = (unit: string): number => {
  const u = unit.trim().toLowerCase();
  if (u === "grams" || u === "ml") {
    return 1000;
  }
  return 1;
};
