/**
 * Server-side mirror of the renderer's phone validation rule. A customer phone
 * must be exactly 10 digits once non-digit characters (spaces, dashes, parens,
 * leading `+`, etc.) have been stripped. Routes that accept customer phones
 * (orders, reservations, banquets, direct customer create/update, etc.) all
 * funnel through these helpers so the rule stays in one place.
 */

/** Strip every non-digit so the value can be uniformly stored and compared. */
export const normalizePhoneDigits = (raw: string | null | undefined): string =>
  String(raw ?? "").replace(/[^0-9]/g, "");

/** True when the (normalised) input is exactly 10 digits. Blank input → false. */
export const isValidPhone = (raw: string | null | undefined): boolean => {
  const digits = normalizePhoneDigits(raw);
  return digits.length === 10;
};

/** User-facing error message for failed phone validation. */
export const PHONE_VALIDATION_MESSAGE = "Phone number must be exactly 10 digits.";
