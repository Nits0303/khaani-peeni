/**
 * Normalizes human-facing names: each word starts with one capital letter, rest lowercase.
 * Hyphenated segments are title-cased separately (e.g. "garam-masala" → "Garam-Masala").
 */
export const toDisplayName = (raw: string): string => {
  const trimmed = raw.trim().replace(/\s+/g, " ");
  if (!trimmed) {
    return "";
  }
  return trimmed
    .split(" ")
    .map((word) => {
      if (!word) {
        return "";
      }
      return word
        .split("-")
        .map((part) => {
          if (!part) {
            return "";
          }
          const lower = part.toLowerCase();
          return lower.charAt(0).toUpperCase() + lower.slice(1);
        })
        .join("-");
    })
    .filter(Boolean)
    .join(" ");
};
