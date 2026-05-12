import { outletLocalDateString } from "./outlet-time";

const ymdCompare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * SQLite `datetime('now')` values are UTC wall time without a timezone suffix.
 * Parse as UTC so outlet-local bucketing (e.g. peak hours) matches restaurant time.
 *
 * The trailing-offset regex MUST be anchored — an unanchored `[+-]\d` would match
 * the hyphens inside the date itself (`2026-05-05`), causing the function to skip
 * appending `Z` and `Date.parse()` would then interpret the value as the *server's*
 * local time, silently shifting every analytics bucket by the server's TZ offset.
 */
const HAS_TRAILING_TZ = /[zZ]$|[+-]\d{2}:?\d{2}$/;
export const parseSqliteUtcMs = (raw: string): number => {
  const s = raw.trim();
  if (!s) {
    return NaN;
  }
  if (HAS_TRAILING_TZ.test(s)) {
    return Date.parse(s);
  }
  const withT = s.includes("T") ? s : `${s.slice(0, 10)}T${s.slice(11)}`;
  return Date.parse(HAS_TRAILING_TZ.test(withT) ? withT : `${withT}Z`);
};

/** Format for lexicographic comparison against SQLite `text` datetime columns (space separator). */
export const formatSqliteUtcComparator = (ms: number): string =>
  new Date(ms).toISOString().replace("T", " ").slice(0, 19);

/** Add `days` to a calendar YYYY-MM-DD using UTC date arithmetic (stable for filter ranges). */
export const addDaysYmd = (ymd: string, days: number): string => {
  const [y, m, d] = ymd.split("-").map((x) => Number.parseInt(x, 10));
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
};

/** Next calendar day label after `ymd` in the outlet wall-clock sense (walks local midnights). */
export const nextOutletYmd = (timeZone: string, ymd: string): string => {
  const start = outletLocalDayStartMs(timeZone, ymd);
  return outletLocalDateString(timeZone, new Date(start + 28 * 3600000));
};

/** First UTC instant when the outlet local calendar is `ymd` at 00:00. */
export const outletLocalDayStartMs = (timeZone: string, ymd: string): number => {
  const [Y, M, D] = ymd.split("-").map((x) => Number.parseInt(x, 10));
  if (!Number.isFinite(Y) || !Number.isFinite(M) || !Number.isFinite(D)) {
    throw new Error("Invalid YYYY-MM-DD");
  }
  let guess = Date.UTC(Y, M - 1, D, 12, 0, 0);
  for (let i = 0; i < 96; i++) {
    const local = outletLocalDateString(timeZone, new Date(guess));
    if (local === ymd) {
      break;
    }
    guess += ymdCompare(local, ymd) < 0 ? 3600000 : -3600000;
  }
  if (outletLocalDateString(timeZone, new Date(guess)) !== ymd) {
    return Date.UTC(Y, M - 1, D, 0, 0, 0);
  }
  let lo = guess - 36 * 3600000;
  let hi = guess;
  for (let j = 0; j < 48 && hi - lo > 1; j++) {
    const mid = Math.floor((lo + hi) / 2);
    if (outletLocalDateString(timeZone, new Date(mid)) === ymd) {
      hi = mid;
    } else {
      lo = mid;
    }
  }
  return hi;
};

export const outletLocalDayEndMs = (timeZone: string, ymd: string): number =>
  outletLocalDayStartMs(timeZone, nextOutletYmd(timeZone, ymd)) - 1;

export const rangeInclusiveDays = (fromYmd: string, toYmd: string): string[] => {
  const out: string[] = [];
  let cur = fromYmd;
  while (ymdCompare(cur, toYmd) <= 0) {
    out.push(cur);
    cur = addDaysYmd(cur, 1);
  }
  return out;
};

/** ISO week id (year may be ISO week-year) from a civil YYYY-MM-DD. */
export const isoWeekKeyFromYmd = (ymd: string): string => {
  const [y, m, d] = ymd.split("-").map((x) => Number.parseInt(x, 10));
  const utc = new Date(Date.UTC(y, m - 1, d));
  const thu = new Date(utc);
  thu.setUTCDate(utc.getUTCDate() + 4 - (utc.getUTCDay() || 7));
  const isoY = thu.getUTCFullYear();
  const yearStart = new Date(Date.UTC(isoY, 0, 1));
  const weekNo = Math.ceil(((thu.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  return `${isoY}-W${String(weekNo).padStart(2, "0")}`;
};

export const bucketLabelForWeekKey = (weekKey: string): string => {
  const m = /^(\d{4})-W(\d{2})$/.exec(weekKey);
  if (!m) {
    return weekKey;
  }
  return `Week ${m[2]}, ${m[1]}`;
};

export const outletHour0to23 = (timeZone: string, createdAtIso: string): number => {
  const ms = parseSqliteUtcMs(createdAtIso);
  const d = Number.isFinite(ms) ? new Date(ms) : new Date(createdAtIso);
  const h = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "numeric", hour12: false }).format(d);
  const n = Number.parseInt(h, 10);
  return Number.isFinite(n) ? Math.min(23, Math.max(0, n)) : 0;
};
