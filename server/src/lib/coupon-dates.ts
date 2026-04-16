import { outletLocalDateString } from "./outlet-time";

/** Normalize stored coupon date for comparison: YYYY-MM-DD or derive outlet calendar day from ISO. */
export const couponDateYmdForCompare = (raw: string | null | undefined, timeZone: string): string | null => {
  if (raw == null || !String(raw).trim()) {
    return null;
  }
  const s = String(raw).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    return s;
  }
  const ms = Date.parse(s);
  if (Number.isNaN(ms)) {
    return null;
  }
  return outletLocalDateString(timeZone, new Date(ms));
};

/** Accept only YYYY-MM-DD or null from API writes. */
export const normalizeCouponDateInput = (raw: unknown): string | null => {
  if (raw === null || raw === undefined || raw === "") {
    return null;
  }
  const s = String(raw).trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
};

export type CouponDateGate = { ok: true } | { ok: false; reason: "NOT_YET_ACTIVE" | "EXPIRED" };

export const checkCouponDatesInOutlet = (
  validFrom: string | null | undefined,
  validUntil: string | null | undefined,
  timeZone: string,
  now = new Date()
): CouponDateGate => {
  const today = outletLocalDateString(timeZone, now);
  const fromYmd = couponDateYmdForCompare(validFrom ?? null, timeZone);
  const untilYmd = couponDateYmdForCompare(validUntil ?? null, timeZone);
  if (fromYmd && today < fromYmd) {
    return { ok: false, reason: "NOT_YET_ACTIVE" };
  }
  if (untilYmd && today > untilYmd) {
    return { ok: false, reason: "EXPIRED" };
  }
  return { ok: true };
};
