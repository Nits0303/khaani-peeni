export type NotificationType =
  | "LOW_STOCK_ALERT"
  | "LOW_STOCK_ALERT_BATCH"
  | "WASTAGE_LOGGED"
  | "STOCK_INCONSISTENCY"
  | "KOT_FAILURE"
  | "CANCELLATION_STOCK_REVERSAL"
  | "SYNC_CONFLICT"
  | "FOOD_READY_AT_PASS"
  | "WARNING_ISSUED"
  | "LEAVE_REQUESTED"
  | "GENERAL";

export type NotificationPayload =
  | {
      type: "LOW_STOCK_ALERT";
      ingredientName: string;
      currentStock: string | number;
      unit: string;
      threshold?: string | number;
    }
  | {
      type: "LOW_STOCK_ALERT_BATCH";
      ingredients: Array<{
        ingredientName: string;
        ingredient_name?: string;
        currentStock?: string | number;
        current_stock?: string | number;
        unit?: string;
      }>;
    }
  | {
      type: "WASTAGE_LOGGED";
      userName: string;
      quantity: string | number;
      unit: string;
      ingredientName: string;
      reason: string;
    }
  | {
      type: "STOCK_INCONSISTENCY";
      ingredientName: string;
      currentStock?: string | number;
      unit?: string;
    }
  | {
      type: "KOT_FAILURE";
      orderType: string;
      orderId: string | number;
      tableRef: string;
    }
  | {
      type: "CANCELLATION_STOCK_REVERSAL";
      ingredientName: string;
      quantity: string | number;
      unit: string;
    }
  | {
      type: "SYNC_CONFLICT";
      entityType: string;
      entityId: string | number;
      device1: string;
      device2: string;
    }
  | {
      type: "FOOD_READY_AT_PASS";
      orderId: number;
      refLabel: string;
    }
  | {
      type: "WARNING_ISSUED";
      severity: "LOW" | "MEDIUM" | "HIGH";
      issuerName: string;
      messagePreview: string;
    }
  | {
      type: "LEAVE_REQUESTED";
      userId: number;
      userName: string;
      date: string;
      leaveType: "FULL_DAY" | "HALF_DAY";
    }
  | {
      type: "GENERAL";
      message: string;
    };

export const formatNotificationMessage = (payload: NotificationPayload): string => {
  switch (payload.type) {
    case "LOW_STOCK_ALERT":
      if (payload.threshold !== undefined && payload.threshold !== "") {
        return `${payload.ingredientName} is running low — ${payload.currentStock} ${payload.unit} remaining (threshold: ${payload.threshold} ${payload.unit}).`;
      }
      return `${payload.ingredientName} is running low — ${payload.currentStock} ${payload.unit} remaining.`;
    case "LOW_STOCK_ALERT_BATCH": {
      const names = payload.ingredients.map(
        (i) => i.ingredientName ?? i.ingredient_name ?? "Item"
      );
      const count = names.length;
      if (count === 0) {
        return "Multiple ingredients are running low.";
      }
      if (count === 1) {
        return `${names[0]} is running low.`;
      }
      if (count === 2) {
        return `2 ingredients are running low — ${names[0]}, ${names[1]}.`;
      }
      return `${count} ingredients are running low — ${names[0]}, ${names[1]}, and ${count - 2} more.`;
    }
    case "WASTAGE_LOGGED":
      return `${payload.userName} logged wastage: ${payload.quantity} ${payload.unit} of ${payload.ingredientName} (${payload.reason}).`;
    case "STOCK_INCONSISTENCY": {
      const v = payload.currentStock !== undefined && payload.currentStock !== "" ? String(payload.currentStock) : null;
      const u = payload.unit ?? "";
      if (v != null) {
        return `Stock inconsistency detected for ${payload.ingredientName}. Current stock is ${v} ${u}. Manual review may be required.`;
      }
      return `Stock inconsistency detected for ${payload.ingredientName}. Manual review may be required.`;
    }
    case "KOT_FAILURE":
      return `KOT could not be delivered for ${payload.orderType} Order #${payload.orderId} — ${payload.tableRef}. Please check kitchen display connectivity.`;
    case "CANCELLATION_STOCK_REVERSAL":
      return `Stock reversed for ${payload.ingredientName} — ${payload.quantity} ${payload.unit} restored due to order cancellation.`;
    case "SYNC_CONFLICT":
      return `Sync conflict detected for ${payload.entityType} #${payload.entityId} between ${payload.device1} and ${payload.device2}. Admin resolution required.`;
    case "FOOD_READY_AT_PASS":
      return `Food ready — Order #${payload.orderId} (${payload.refLabel}).`;
    case "WARNING_ISSUED":
      return `[${payload.severity}] warning issued by ${payload.issuerName}: ${payload.messagePreview}`;
    case "LEAVE_REQUESTED": {
      const dt = (() => {
        const d = new Date(payload.date);
        if (Number.isNaN(d.getTime())) return payload.date;
        return `${String(d.getDate()).padStart(2, "0")} ${d.toLocaleString("default", { month: "short" })} ${d.getFullYear()}`;
      })();
      const lt = payload.leaveType === "FULL_DAY" ? "Full Day" : "Half Day";
      return `${payload.userName} requested ${lt} leave for ${dt}.`;
    }
    case "GENERAL":
      return payload.message;
    default:
      return "Notification";
  }
};

export const notificationRouteForType = (type: NotificationType): string => {
  switch (type) {
    case "LOW_STOCK_ALERT":
    case "LOW_STOCK_ALERT_BATCH":
    case "WASTAGE_LOGGED":
    case "STOCK_INCONSISTENCY":
    case "CANCELLATION_STOCK_REVERSAL":
      return "/stock";
    case "KOT_FAILURE":
    case "FOOD_READY_AT_PASS":
      return "/orders";
    case "SYNC_CONFLICT":
      return "/settings/system";
    case "WARNING_ISSUED":
      return "/profile?tab=warnings";
    case "LEAVE_REQUESTED":
      return "/settings/staff";
    case "GENERAL":
      return "/";
    default:
      return "/";
  }
};
