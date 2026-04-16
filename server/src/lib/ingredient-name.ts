/**
 * Canonical key for ingredient de-duplication (case- and spacing-insensitive for typical typos).
 * Used for DB `name_key` unique index and starter-pack merges.
 */
export const normalizeIngredientNameKey = (raw: string): string => {
  const s = raw.trim().replace(/\s+/g, " ").toLowerCase();
  return s;
};
