/** Stored on each ledger / wastage row so history stays readable after ingredient deletion. */
export const ingredientSnapshots = (ing: { name: string; unit: string }): {
  ingredientNameSnapshot: string;
  ingredientUnitSnapshot: string;
} => ({
  ingredientNameSnapshot: ing.name,
  ingredientUnitSnapshot: ing.unit,
});
