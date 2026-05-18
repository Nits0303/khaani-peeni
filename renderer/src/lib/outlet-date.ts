/** Calendar YYYY-MM-DD for an IANA timezone at the given instant. */
export const outletTodayYmd = (timeZone: string, date = new Date()): string => {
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
