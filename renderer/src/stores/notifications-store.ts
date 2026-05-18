import { create } from "zustand";
import type { NotificationType } from "@renderer/lib/notification-messages";
import { useAuthStore } from "@renderer/stores/auth-store";

const MAX_NOTIFICATIONS = 50;

export interface AppNotification {
  id: string;
  type: NotificationType;
  message: string;
  route: string;
  createdAt: number;
  isRead: boolean;
}

const newId = (): string =>
  typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;

const canUserSeeType = (type: NotificationType, permissions: string[]): boolean => {
  if (type === "KOT_FAILURE") {
    return permissions.includes("CAN_SEND_KOT");
  }
  if (type === "FOOD_READY_AT_PASS") {
    return permissions.includes("CAN_CREATE_ORDER") || permissions.includes("CAN_MARK_ORDER_COMPLETED");
  }
  if (type === "GENERAL") {
    return true;
  }
  if (type === "WARNING_ISSUED") {
    return true;
  }
  if (type === "LEAVE_REQUESTED") {
    return permissions.includes("CAN_MANAGE_LEAVE_REQUESTS");
  }
  if (type === "LOW_STOCK_ALERT" || type === "LOW_STOCK_ALERT_BATCH") {
    return permissions.includes("CAN_ADD_STOCK");
  }
  return permissions.includes("CAN_CONFIGURE_SETTINGS");
};

interface NotificationsState {
  notifications: AppNotification[];
  addNotification: (input: { type: NotificationType; message: string; route: string }) => void;
  markAsRead: (id: string) => void;
  markAllAsRead: () => void;
  clearAll: () => void;
}

export const useNotificationsStore = create<NotificationsState>((set) => ({
  notifications: [],

  addNotification: ({ type, message, route }) => {
    const permissions = useAuthStore.getState().permissions;
    if (!canUserSeeType(type, permissions)) {
      return;
    }
    const item: AppNotification = {
      id: newId(),
      type,
      message,
      route,
      createdAt: Date.now(),
      isRead: false,
    };
    set((s) => {
      const next = [item, ...s.notifications];
      if (next.length > MAX_NOTIFICATIONS) {
        next.length = MAX_NOTIFICATIONS;
      }
      return { notifications: next };
    });
  },

  /** Dismiss a single notification (removes it from the bell dropdown list). */
  markAsRead: (id) => {
    set((s) => ({
      notifications: s.notifications.filter((n) => n.id !== id),
    }));
  },

  /** Dismiss all notifications (clears the bell dropdown list). */
  markAllAsRead: () => {
    set({ notifications: [] });
  },

  clearAll: () => {
    set({ notifications: [] });
  },
}));
