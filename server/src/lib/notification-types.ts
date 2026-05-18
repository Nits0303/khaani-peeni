/** Configurable notification keys (stored in `notification_preferences.notification_type`). */
export const NOTIFICATION_TYPES = [
  "LOW_STOCK_ALERT",
  "WASTAGE_LOGGED",
  "STOCK_INCONSISTENCY",
  "STOCK_REVERSAL",
  "ALL_ITEMS_COOKED",
  "KOT_REDISTRIBUTED",
  "ORDER_CANCELLED",
  "LEAVE_REQUESTED",
  "WARNING_ISSUED",
  "RECEIPT_VOIDED",
  "RECEIPT_REOPENED",
  "RESERVATION_CREATED",
  "RESERVATION_CANCELLED",
  "RESERVATION_NO_SHOW",
  "BANQUET_BOOKED",
  "BANQUET_OVERDUE",
  "CONFLICT_DETECTED",
] as const;

export type NotificationPreferenceType = (typeof NOTIFICATION_TYPES)[number];

/** Socket event names that should be filtered by notification preferences. */
export const FILTERED_SOCKET_EVENTS = new Set<string>([
  ...NOTIFICATION_TYPES,
  "LOW_STOCK_ALERT_BATCH",
  "CANCELLATION_STOCK_REVERSAL",
]);

/** Map socket event name → preference row key when they differ. */
export const socketEventToPreferenceType = (eventName: string): string => {
  if (eventName === "CANCELLATION_STOCK_REVERSAL") {
    return "STOCK_REVERSAL";
  }
  if (eventName === "LOW_STOCK_ALERT_BATCH") {
    return "LOW_STOCK_ALERT";
  }
  return eventName;
};

export const DEFAULT_ROLE_KEYS = [
  "ADMIN",
  "MANAGER",
  "CASHIER",
  "WAITER",
  "KITCHEN_STAFF",
] as const;

export type NotificationCategoryDef = {
  id: string;
  label: string;
  types: Array<{ type: NotificationPreferenceType; label: string; description: string }>;
};

export const NOTIFICATION_CATEGORIES: NotificationCategoryDef[] = [
  {
    id: "stock",
    label: "Stock & Inventory",
    types: [
      {
        type: "LOW_STOCK_ALERT",
        label: "Low stock alert",
        description: "An ingredient has fallen below its configured threshold.",
      },
      {
        type: "WASTAGE_LOGGED",
        label: "Wastage logged",
        description: "A kitchen staff member has logged a wastage entry.",
      },
      {
        type: "STOCK_INCONSISTENCY",
        label: "Stock inconsistency",
        description: "A receipt reopen or adjustment caused a stock inconsistency.",
      },
      {
        type: "STOCK_REVERSAL",
        label: "Stock reversal",
        description: "Stock was reversed due to an order cancellation.",
      },
    ],
  },
  {
    id: "orders",
    label: "Orders & Kitchen",
    types: [
      {
        type: "ALL_ITEMS_COOKED",
        label: "All items cooked",
        description: "All items for an order have been marked cooked (food ready for waiters).",
      },
      {
        type: "KOT_REDISTRIBUTED",
        label: "KOT redistributed",
        description: "A KOT item was moved to another kitchen on the kitchen display.",
      },
      {
        type: "ORDER_CANCELLED",
        label: "Order cancelled",
        description: "An active order was cancelled.",
      },
    ],
  },
  {
    id: "staff",
    label: "Staff & HR",
    types: [
      {
        type: "LEAVE_REQUESTED",
        label: "Leave requested",
        description: "A staff member submitted a leave request.",
      },
      {
        type: "WARNING_ISSUED",
        label: "Warning issued",
        description: "A warning was issued to a staff member.",
      },
    ],
  },
  {
    id: "financial",
    label: "Financial",
    types: [
      {
        type: "RECEIPT_VOIDED",
        label: "Receipt voided",
        description: "A receipt has been marked as void.",
      },
      {
        type: "RECEIPT_REOPENED",
        label: "Receipt reopened",
        description: "A locked receipt has been reopened for editing.",
      },
    ],
  },
  {
    id: "reservations",
    label: "Reservations",
    types: [
      {
        type: "RESERVATION_CREATED",
        label: "Reservation created",
        description: "A new reservation has been added.",
      },
      {
        type: "RESERVATION_CANCELLED",
        label: "Reservation cancelled",
        description: "A reservation was cancelled.",
      },
      {
        type: "RESERVATION_NO_SHOW",
        label: "Reservation no-show",
        description: "A guest was marked as no-show.",
      },
    ],
  },
  {
    id: "banquet",
    label: "Banquet",
    types: [
      {
        type: "BANQUET_BOOKED",
        label: "Banquet booked",
        description: "A banquet has been booked.",
      },
      {
        type: "BANQUET_OVERDUE",
        label: "Banquet overdue",
        description: "A banquet session exceeded its scheduled end time.",
      },
    ],
  },
  {
    id: "system",
    label: "System",
    types: [
      {
        type: "CONFLICT_DETECTED",
        label: "Sync conflict",
        description: "An offline sync conflict needs admin resolution.",
      },
    ],
  },
];
