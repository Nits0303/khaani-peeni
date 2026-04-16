export const CURRENCIES = [
  { label: "Indian Rupee (₹ — INR)", symbol: "₹", code: "INR" },
  { label: "US Dollar ($ — USD)", symbol: "$", code: "USD" },
  { label: "Euro (€ — EUR)", symbol: "€", code: "EUR" },
  { label: "British Pound (£ — GBP)", symbol: "£", code: "GBP" },
  { label: "UAE Dirham (AED)", symbol: "د.إ", code: "AED" },
  { label: "Singapore Dollar (SGD)", symbol: "S$", code: "SGD" },
] as const;

export const TIMEZONES = [
  "Asia/Kolkata (UTC+05:30)",
  "Asia/Delhi (UTC+05:30)",
  "Asia/Calcutta (UTC+05:30)",
  "Asia/Chennai (UTC+05:30)",
  "Asia/Mumbai (UTC+05:30)",
  "Asia/Dubai (UTC+04:00)",
  "Asia/Singapore (UTC+08:00)",
  "Asia/Tokyo (UTC+09:00)",
  "Asia/Shanghai (UTC+08:00)",
  "Asia/Hong_Kong (UTC+08:00)",
  "Europe/London (UTC±00:00)",
  "Europe/Paris (UTC+01:00)",
  "Europe/Berlin (UTC+01:00)",
  "America/New_York (UTC-05:00)",
  "America/Chicago (UTC-06:00)",
  "America/Denver (UTC-07:00)",
  "America/Los_Angeles (UTC-08:00)",
  "Australia/Sydney (UTC+10:00)",
  "Pacific/Auckland (UTC+12:00)",
] as const;

export const OUTLET_TYPE_OPTIONS = [
  {
    value: "DINE_IN",
    title: "Dine-in",
    description: "Customers are served at tables. Table assignment and floor service apply.",
  },
  {
    value: "QSR",
    title: "QSR (Quick Service Restaurant)",
    description: "Counter-based service with no table assignments — fast pickup and tokens.",
  },
  {
    value: "CLOUD_KITCHEN",
    title: "Cloud Kitchen",
    description: "Delivery and takeaway only — no dine-in on the premises.",
  },
] as const;

export const extractTzId = (display: string): string => display.split(" (")[0] ?? display;

export const timezoneDisplayForId = (tzId: string): string => {
  const match = TIMEZONES.find((t) => extractTzId(t) === tzId);
  return match ?? tzId;
};
