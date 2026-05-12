/**
 * Single source of truth for customer phone validation across the renderer.
 *
 * Business rule (app-wide): a customer phone is only acceptable when it is
 * exactly **10 digits** once non-digit characters (spaces, dashes, parens,
 * leading `+`, etc.) are stripped. The helpers below let every entry-point —
 * order capture, reservations, banquet bookings, customer profiles — share
 * the same trim/normalise + check pipeline so there is no drift.
 */

/** Strip every non-digit so the value can be uniformly stored and compared. */
export const normalizePhoneDigits = (raw: string | null | undefined): string =>
  String(raw ?? "").replace(/[^0-9]/g, "");

/**
 * True when the (normalised) input is exactly 10 digits.
 *
 * Empty / whitespace-only inputs return `false` because every customer-facing
 * flow either treats the phone as required or already short-circuits the
 * empty case before calling us.
 */
export const isValidPhone = (raw: string | null | undefined): boolean => {
  const digits = normalizePhoneDigits(raw);
  return digits.length === 10;
};

/**
 * Same as {@link isValidPhone} but treats a blank input as valid. Use this for
 * "optional phone" fields (e.g. customer profile edits without a phone) so the
 * user can clear the value but cannot save a partial/over-long number.
 */
export const isValidPhoneOrBlank = (raw: string | null | undefined): boolean => {
  const trimmed = String(raw ?? "").trim();
  if (trimmed === "") {
    return true;
  }
  return isValidPhone(trimmed);
};

/** User-facing message shown next to invalid phone inputs. */
export const PHONE_VALIDATION_MESSAGE = "Phone number must be exactly 10 digits.";
