import { create } from "zustand";
import { AUTH_TOKEN_STORAGE_KEY } from "@shared/constants";
import type { UserProfile } from "@shared/types";
import { apiGet, apiPost } from "@renderer/lib/api";
import { formatNotificationMessage } from "@renderer/lib/notification-messages";
import { ensureRealtimeConnected, disconnectRealtime } from "@renderer/lib/realtime";
import { useNotificationsStore } from "@renderer/stores/notifications-store";
import { useSettingsStore } from "@renderer/stores/settings-store";

interface AuthState {
  token: string | null;
  user: UserProfile | null;
  permissions: string[];
  isLoading: boolean;
  branchId: string | null;
  branchCode: string | null;
  branchName: string | null;
  isSuperAdmin: boolean;
}

interface AuthActions {
  login: (token: string, user: UserProfile, permissions: string[]) => void;
  logout: () => void;
  hasPermission: (permission: string) => boolean;
  initializeAuth: () => Promise<void>;
  syncRolePermissions: (roleId: number, permissions: string[]) => void;
  updateUser: (patch: Partial<Pick<UserProfile, "name" | "username" | "roleName" | "roleId">>) => void;
  switchBranchContext: (data: {
    token: string;
    user: UserProfile;
    permissions: string[];
  }) => void;
}

export const useAuthStore = create<AuthState & AuthActions>((set, get) => ({
  token: null,
  user: null,
  permissions: [],
  isLoading: true,
  branchId: null,
  branchCode: null,
  branchName: null,
  isSuperAdmin: false,

  login: (token, user, permissions) => {
    localStorage.setItem(AUTH_TOKEN_STORAGE_KEY, token);
    set({
      token,
      user,
      permissions,
      branchId: user.branchId ?? null,
      branchCode: user.branchCode ?? null,
      branchName: user.branchName ?? null,
      isSuperAdmin: user.isSuperAdmin === true,
    });
    void useSettingsStore.getState().fetchOutlet(token);
    ensureRealtimeConnected();
  },

  logout: () => {
    disconnectRealtime();
    useNotificationsStore.getState().clearAll();
    useSettingsStore.getState().reset();
    localStorage.removeItem(AUTH_TOKEN_STORAGE_KEY);
    set({
      token: null,
      user: null,
      permissions: [],
      branchId: null,
      branchCode: null,
      branchName: null,
      isSuperAdmin: false,
    });
  },

  syncRolePermissions: (roleId, permissions) => {
    const u = get().user;
    if (u?.roleId === roleId) {
      set({ permissions });
    }
  },

  updateUser: (patch) => {
    set((s) => ({
      user: s.user ? { ...s.user, ...patch } : null,
    }));
  },

  switchBranchContext: ({ token, user, permissions }) => {
    localStorage.setItem(AUTH_TOKEN_STORAGE_KEY, token);
    set({
      token,
      user,
      permissions,
      branchId: user.branchId ?? null,
      branchCode: user.branchCode ?? null,
      branchName: user.branchName ?? null,
      isSuperAdmin: user.isSuperAdmin === true,
    });
  },

  hasPermission: (permission) => get().permissions.includes(permission),

  initializeAuth: async () => {
    set({ isLoading: true });
    const stored = localStorage.getItem(AUTH_TOKEN_STORAGE_KEY);
    if (!stored) {
      set({
        token: null,
        user: null,
        permissions: [],
        isLoading: false,
        branchId: null,
        branchCode: null,
        branchName: null,
        isSuperAdmin: false,
      });
      return;
    }
    try {
      const data = await apiGet<{
        user: UserProfile;
        permissions: string[];
      }>("/api/auth/me", stored);
      set({
        token: stored,
        user: data.user,
        permissions: data.permissions,
        branchId: data.user.branchId ?? null,
        branchCode: data.user.branchCode ?? null,
        branchName: data.user.branchName ?? null,
        isSuperAdmin: data.user.isSuperAdmin === true,
        isLoading: false,
      });
      void useSettingsStore.getState().fetchOutlet(stored);
      ensureRealtimeConnected();
      if (data.permissions.includes("CAN_ADD_STOCK")) {
        try {
          type StockAlertRow = {
            ingredient_id: number;
            name: string;
            unit: string;
            current_stock: number;
            low_stock_threshold: number;
          };
          const alerts = await apiGet<StockAlertRow[]>("/api/stock/alerts", stored);
          if (Array.isArray(alerts)) {
            for (const a of alerts) {
              useNotificationsStore.getState().addNotification({
                type: "LOW_STOCK_ALERT",
                message: formatNotificationMessage({
                  type: "LOW_STOCK_ALERT",
                  ingredientName: a.name,
                  currentStock: a.current_stock,
                  unit: a.unit,
                  threshold: a.low_stock_threshold,
                }),
                route: "/stock",
              });
            }
          }
        } catch {
          /* non-fatal */
        }
      }
    } catch {
      localStorage.removeItem(AUTH_TOKEN_STORAGE_KEY);
      set({
        token: null,
        user: null,
        permissions: [],
        isLoading: false,
        branchId: null,
        branchCode: null,
        branchName: null,
        isSuperAdmin: false,
      });
    }
  },
}));

export const logoutRemote = async (): Promise<void> => {
  const token = localStorage.getItem(AUTH_TOKEN_STORAGE_KEY);
  if (token) {
    try {
      await apiPost("/api/auth/logout", {}, token);
    } catch {
      /* ignore */
    }
  }
  useAuthStore.getState().logout();
};
