/**
 * Format a table name for display.
 *
 * Default-seeded tables are already named "Table 1", "Table 2", etc., so blindly
 * prefixing "Table " produces "Table Table 1". This helper prefixes only when the
 * caller's name doesn't already lead with "Table".
 */
export const formatTableLabel = (name: string | null | undefined): string => {
  const trimmed = (name ?? "").trim();
  if (!trimmed) return "Dine-in";
  return /^table\b/i.test(trimmed) ? trimmed : `Table ${trimmed}`;
};
