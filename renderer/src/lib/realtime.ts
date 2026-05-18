import { io, type Socket } from "socket.io-client";
import { apiPost } from "@renderer/lib/api";
import { ensureDeviceId, getDeviceIdSync } from "@renderer/lib/device-id";
import { setIsolatedRecording, takeIsolatedEventsForReconcile } from "@renderer/lib/isolated-sync-buffer";
import { useLssConnectionStore } from "@renderer/stores/lss-connection-store";
import {
  formatNotificationMessage,
  notificationRouteForType,
  type NotificationPayload,
  type NotificationType,
} from "@renderer/lib/notification-messages";
import { useAuthStore } from "@renderer/stores/auth-store";
import { useNotificationsStore } from "@renderer/stores/notifications-store";
import { useUIStore } from "@renderer/stores/ui-store";

let socket: Socket | null = null;
let listenersAttached = false;
let lssDisconnectTimer: number | null = null;

const clearLssDisconnectTimer = (): void => {
  if (lssDisconnectTimer != null) {
    window.clearTimeout(lssDisconnectTimer);
    lssDisconnectTimer = null;
  }
};

const asRecord = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === "object" ? (v as Record<string, unknown>) : null;

const str = (v: unknown, fallback = ""): string => (typeof v === "string" ? v : fallback);
const numStr = (v: unknown): string => (typeof v === "number" ? String(v) : str(v));

const push = (payload: NotificationPayload): void => {
  useNotificationsStore.getState().addNotification({
    type: payload.type,
    message: formatNotificationMessage(payload),
    route: notificationRouteForType(payload.type),
  });
};

const attachNotificationListeners = (s: Socket): void => {
  if (listenersAttached) {
    return;
  }
  listenersAttached = true;

  s.on("LOW_STOCK_ALERT", (data: unknown) => {
    const perms = useAuthStore.getState().permissions;
    if (!perms.includes("CAN_ADD_STOCK")) {
      return;
    }
    const o = asRecord(data);
    if (!o) {
      return;
    }
    push({
      type: "LOW_STOCK_ALERT",
      ingredientName: str(o.ingredientName ?? o.ingredient_name, "Item"),
      currentStock: numStr(o.currentStock ?? o.current_stock ?? "?"),
      unit: str(o.unit, ""),
      threshold:
        typeof o.threshold === "string" || typeof o.threshold === "number"
          ? o.threshold
          : typeof o.low_stock_threshold === "string" || typeof o.low_stock_threshold === "number"
            ? o.low_stock_threshold
            : undefined,
    });
  });

  s.on("LOW_STOCK_ALERT_BATCH", (data: unknown) => {
    const perms = useAuthStore.getState().permissions;
    if (!perms.includes("CAN_ADD_STOCK")) {
      return;
    }
    const o = asRecord(data);
    const raw = o?.ingredients;
    if (!Array.isArray(raw) || raw.length === 0) {
      return;
    }
    const ingredients = raw
      .map((item) => {
        const row = asRecord(item);
        if (!row) {
          return null;
        }
        const cs = row.currentStock ?? row.current_stock;
        return {
          ingredientName: str(row.ingredientName ?? row.ingredient_name, "Item"),
          currentStock: typeof cs === "string" || typeof cs === "number" ? cs : undefined,
          unit: str(row.unit, ""),
        };
      })
      .filter((x): x is NonNullable<typeof x> => x != null);
    if (ingredients.length === 0) {
      return;
    }
    push({ type: "LOW_STOCK_ALERT_BATCH", ingredients });
  });

  s.on("WASTAGE_LOGGED", (data: unknown) => {
    const perms = useAuthStore.getState().permissions;
    if (!perms.includes("CAN_ADD_STOCK")) {
      return;
    }
    const o = asRecord(data);
    if (!o) {
      return;
    }
    push({
      type: "WASTAGE_LOGGED",
      userName: str(o.userName ?? o.user_name, "Someone"),
      quantity: numStr(o.quantity ?? "?"),
      unit: str(o.unit, ""),
      ingredientName: str(o.ingredientName ?? o.ingredient_name, "item"),
      reason: str(o.reason, "—"),
    });
  });

  s.on("STOCK_INCONSISTENCY", (data: unknown) => {
    const perms = useAuthStore.getState().permissions;
    if (!perms.includes("CAN_ADD_STOCK")) {
      return;
    }
    const o = asRecord(data);
    const cs = o?.currentStock ?? o?.current_stock;
    push({
      type: "STOCK_INCONSISTENCY",
      ingredientName: str(o?.ingredientName ?? o?.ingredient_name, "item"),
      currentStock: typeof cs === "string" || typeof cs === "number" ? cs : undefined,
      unit: str(o?.unit, ""),
    });
  });

  s.on("KOT_FAILURE", (data: unknown) => {
    const o = asRecord(data);
    if (!o) {
      return;
    }
    push({
      type: "KOT_FAILURE",
      orderType: str(o.orderType ?? o.order_type, "Order"),
      orderId: (o.orderId ?? o.order_id ?? "?") as string | number,
      tableRef: str(o.tableRef ?? o.table_ref ?? o.table ?? "—", "—"),
    });
  });

  /** Sprint 18 — server emits to originating device when kitchen display is unreachable after retries. */
  s.on("KOT_DELIVERY_FAILED", (data: unknown) => {
    const perms = useAuthStore.getState().permissions;
    if (!perms.includes("CAN_SEND_KOT")) {
      return;
    }
    const o = asRecord(data);
    if (!o) {
      return;
    }
    push({
      type: "KOT_FAILURE",
      orderType: str(o.orderType ?? o.order_type, "Order"),
      orderId: (o.orderId ?? o.order_id ?? "?") as string | number,
      tableRef: str(o.tableRef ?? o.table_ref ?? o.table ?? "—", "—"),
    });
  });

  s.on("KOT_SENT", (data: unknown) => {
    const o = asRecord(data);
    if (!o) {
      return;
    }
    const failed = o.failed === true || o.status === "failed" || o.delivery_status === "failed";
    if (!failed) {
      return;
    }
    push({
      type: "KOT_FAILURE",
      orderType: str(o.orderType ?? o.order_type, "Order"),
      orderId: (o.orderId ?? o.order_id ?? "?") as string | number,
      tableRef: str(o.tableRef ?? o.table_ref ?? o.table ?? "—", "—"),
    });
  });

  s.on("CANCELLATION_STOCK_REVERSAL", (data: unknown) => {
    const o = asRecord(data);
    if (!o) {
      return;
    }
    push({
      type: "CANCELLATION_STOCK_REVERSAL",
      ingredientName: str(o.ingredientName ?? o.ingredient_name, "item"),
      quantity: numStr(o.quantity ?? "?"),
      unit: str(o.unit, ""),
    });
  });

  s.on("FOOD_READY_AT_PASS", (data: unknown) => {
    const perms = useAuthStore.getState().permissions;
    if (!perms.includes("CAN_CREATE_ORDER") && !perms.includes("CAN_MARK_ORDER_COMPLETED")) {
      return;
    }
    const o = asRecord(data);
    if (!o) {
      return;
    }
    const oid = o.order_id ?? o.orderId;
    const orderId = typeof oid === "number" ? oid : Number.parseInt(String(oid ?? ""), 10);
    const ot = str(o.order_type ?? o.orderType, "");
    const table = str(o.table_name ?? o.tableName, "");
    const cust = str(o.customer_name ?? o.customerName, "");
    const tok = o.token_number ?? o.tokenNumber;
    let refLabel = "—";
    if (ot === "DINE_IN" && table) {
      refLabel = table;
    } else if (cust) {
      refLabel = cust;
    } else if (tok !== null && tok !== undefined && String(tok) !== "") {
      refLabel = `Token #${tok}`;
    }
    push({
      type: "FOOD_READY_AT_PASS",
      orderId: Number.isFinite(orderId) ? orderId : 0,
      refLabel,
    });
  });

  s.on("WARNING_ISSUED", (data: unknown) => {
    const o = asRecord(data);
    if (!o) {
      return;
    }
    const severityRaw = str(o.severity, "LOW").toUpperCase();
    const severity = ["LOW", "MEDIUM", "HIGH"].includes(severityRaw) ? (severityRaw as "LOW" | "MEDIUM" | "HIGH") : "LOW";
    push({
      type: "WARNING_ISSUED",
      severity,
      issuerName: str(o.issuer_name ?? o.issuerName, "Manager"),
      messagePreview: str(o.message_preview ?? o.messagePreview, ""),
    });
    // Flag the sidebar profile card with a red border until the recipient
    // opens their Profile page and scrolls down to the Warnings section.
    useUIStore.getState().setHasUnseenWarnings(true);
  });

  s.on("LEAVE_REQUESTED", (data: unknown) => {
    const o = asRecord(data);
    if (!o) {
      return;
    }
    const userIdRaw = o.user_id ?? o.userId;
    const userId = typeof userIdRaw === "number" ? userIdRaw : Number.parseInt(String(userIdRaw ?? ""), 10);
    const ltRaw = str(o.leave_type ?? o.leaveType, "FULL_DAY").toUpperCase();
    const leaveType: "FULL_DAY" | "HALF_DAY" = ltRaw === "HALF_DAY" ? "HALF_DAY" : "FULL_DAY";
    push({
      type: "LEAVE_REQUESTED",
      userId: Number.isFinite(userId) ? userId : 0,
      userName: str(o.user_name ?? o.userName, "Staff"),
      date: str(o.date, ""),
      leaveType,
    });
  });

  s.on("CONFLICT_DETECTED", (data: unknown) => {
    const o = asRecord(data);
    if (!o) {
      return;
    }
    push({
      type: "SYNC_CONFLICT",
      entityType: str(o.entityType ?? o.entity_type, "record"),
      entityId: (o.entityId ?? o.entity_id ?? "?") as string | number,
      device1: str(o.device1 ?? o.device_1 ?? "Device A", "Device A"),
      device2: str(o.device2 ?? o.device_2 ?? "Device B", "Device B"),
    });
  });
};

const authenticateSocket = async (): Promise<void> => {
  if (!socket?.connected) {
    return;
  }
  const token = useAuthStore.getState().token;
  if (!token) {
    return;
  }
  await ensureDeviceId();
  socket.emit("AUTHENTICATE", { token, device_id: getDeviceIdSync() });
};

const submitReconcileOnConnect = (): void => {
  const token = useAuthStore.getState().token;
  if (!token) {
    return;
  }
  const extra = takeIsolatedEventsForReconcile().map((e) => ({
    event_type: e.event_type,
    payload: e.payload,
    device_id: e.device_id,
    local_sequence_number: e.local_sequence_number,
    created_at: e.created_at,
    event_id: e.event_id,
  }));
  void apiPost("/api/sync/reconcile", { events: extra }, token).catch(() => {});
};

export const ensureRealtimeConnected = (): void => {
  if (typeof window === "undefined") {
    return;
  }
  const token = useAuthStore.getState().token;
  if (!token) {
    return;
  }
  const origin = window.location.origin;
  if (!socket) {
    socket = io(origin, {
      autoConnect: false,
      transports: ["websocket", "polling"],
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 10_000,
      randomizationFactor: 0.5,
    });
    attachNotificationListeners(socket);
    socket.on("connect", () => {
      clearLssDisconnectTimer();
      setIsolatedRecording(false);
      useLssConnectionStore.getState().setShowLostServerBanner(false);
      void authenticateSocket();
      submitReconcileOnConnect();
    });
    socket.on("disconnect", () => {
      clearLssDisconnectTimer();
      lssDisconnectTimer = window.setTimeout(() => {
        setIsolatedRecording(true);
        useLssConnectionStore.getState().setShowLostServerBanner(true);
      }, 10_000);
    });
    socket.on("ROLE_PERMISSIONS_UPDATED", (data: { role_id: number; permissions: string[] }) => {
      if (data && typeof data.role_id === "number" && Array.isArray(data.permissions)) {
        useAuthStore.getState().syncRolePermissions(data.role_id, data.permissions);
      }
    });
  }
  if (!socket.connected) {
    socket.connect();
  } else {
    void authenticateSocket();
  }
};

export const disconnectRealtime = (): void => {
  clearLssDisconnectTimer();
  setIsolatedRecording(false);
  useLssConnectionStore.getState().setShowLostServerBanner(false);
  socket?.disconnect();
  listenersAttached = false;
  socket = null;
};

/** Kitchen display: register this socket so KOT delivery checks see the display (Sprint 18). */
export const registerAsKitchenDisplay = (): (() => void) => {
  ensureRealtimeConnected();
  const s = socket;
  if (!s) {
    return () => {};
  }
  const reg = (): void => {
    s.emit("REGISTER_KITCHEN_DISPLAY");
  };
  s.on("connect", reg);
  if (s.connected) {
    reg();
  }
  return () => {
    s.off("connect", reg);
  };
};

/** Subscribe to a Socket.io event; cleans up on unmount when you call the returned function. */
export const subscribeRealtimeEvent = (event: string, handler: (data: unknown) => void): (() => void) => {
  ensureRealtimeConnected();
  if (!socket) {
    return () => {};
  }
  socket.on(event, handler);
  return () => {
    socket?.off(event, handler);
  };
};

/** Sprint 18 — kitchen (and others) can run logic on each successful socket reconnect. */
export const subscribeSocketConnect = (handler: () => void): (() => void) => {
  ensureRealtimeConnected();
  if (!socket) {
    return () => {};
  }
  socket.on("connect", handler);
  return () => {
    socket?.off("connect", handler);
  };
};

type DevTestNotificationArg = NotificationType | "ALL";

const samplePayload = (type: NotificationType): NotificationPayload => {
  switch (type) {
    case "LOW_STOCK_ALERT":
      return {
        type,
        ingredientName: "Tomato puree",
        currentStock: 2,
        unit: "kg",
        threshold: 5,
      };
    case "WASTAGE_LOGGED":
      return { type, userName: "Test User", quantity: 1, unit: "L", ingredientName: "Milk", reason: "spillage" };
    case "STOCK_INCONSISTENCY":
      return { type, ingredientName: "Basil", currentStock: -2, unit: "kg" };
    case "KOT_FAILURE":
      return { type, orderType: "Dine-in", orderId: 42, tableRef: "Table T4" };
    case "CANCELLATION_STOCK_REVERSAL":
      return { type, ingredientName: "Cheese", quantity: 200, unit: "g" };
    case "SYNC_CONFLICT":
      return { type, entityType: "order", entityId: 99, device1: "Counter-1", device2: "Counter-2" };
    case "GENERAL":
      return { type, message: "System maintenance completes at midnight." };
    case "WARNING_ISSUED":
      return { type, severity: "LOW", issuerName: "Admin", messagePreview: "Please follow attendance policy." };
    case "LEAVE_REQUESTED":
      return { type, userId: 1, userName: "Staff Member", date: new Date().toISOString().slice(0, 10), leaveType: "FULL_DAY" };
    default:
      return { type: "GENERAL", message: "Test notification" };
  }
};

export const attachNotificationDevHelper = (): void => {
  if (!import.meta.env.DEV) {
    return;
  }
  const w = window as unknown as {
    __pushTestNotification?: (arg?: DevTestNotificationArg) => void;
  };
  w.__pushTestNotification = (arg?: DevTestNotificationArg) => {
    const types: NotificationType[] = [
      "LOW_STOCK_ALERT",
      "WASTAGE_LOGGED",
      "STOCK_INCONSISTENCY",
      "KOT_FAILURE",
      "CANCELLATION_STOCK_REVERSAL",
      "SYNC_CONFLICT",
      "WARNING_ISSUED",
      "LEAVE_REQUESTED",
      "GENERAL",
    ];
    if (arg === "ALL") {
      for (const t of types) {
        const p = samplePayload(t);
        useNotificationsStore.getState().addNotification({
          type: p.type,
          message: formatNotificationMessage(p),
          route: notificationRouteForType(p.type),
        });
      }
      return;
    }
    const t = (arg ?? "GENERAL") as NotificationType;
    const p = samplePayload(types.includes(t) ? t : "GENERAL");
    useNotificationsStore.getState().addNotification({
      type: p.type,
      message: formatNotificationMessage(p),
      route: notificationRouteForType(p.type),
    });
  };
};
