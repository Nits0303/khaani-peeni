/** Calendar YYYY-MM-DD for `timeZone` (IANA id) at the given instant. */
export const outletLocalDateString = (timeZone: string, date = new Date()): string => {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(date);
  } catch {
    return date.toISOString().slice(0, 10);
  }
};
