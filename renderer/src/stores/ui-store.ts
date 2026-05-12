import { create } from "zustand";

export type ToastType = "success" | "error" | "warning" | "info";

export interface ToastAction {
  label: string;
  onClick: (dismiss: () => void) => void;
}

export interface ToastItem {
  id: string;
  type: ToastType;
  message: string;
  /** If true, toast stays until the user dismisses it (no auto-hide). */
  persistent?: boolean;
  action?: ToastAction;
}

export interface IngredientUsageModalState {
  ingredientId: number;
  ingredientName: string;
}

interface UIState {
  isSidebarCollapsed: boolean;
  /** When true, main sidebar shows icons only (POS menu view). */
  posMenuSidebarIconsOnly: boolean;
  activeModal: string | null;
  toasts: ToastItem[];
  ingredientUsageModal: IngredientUsageModalState | null;
  /**
   * True when the current user has at least one warning on record that they
   * haven't acknowledged yet (by visiting the Warnings section of their
   * Profile page). Used to paint a red border around the sidebar profile card.
   */
  hasUnseenWarnings: boolean;
}

interface UIActions {
  setPosMenuSidebarIconsOnly: (value: boolean) => void;
  setHasUnseenWarnings: (value: boolean) => void;
  addToast: (
    type: ToastType,
    message: string,
    options?: { persistent?: boolean; action?: ToastAction; durationMs?: number }
  ) => void;
  removeToast: (id: string) => void;
  openIngredientUsageModal: (payload: IngredientUsageModalState) => void;
  closeIngredientUsageModal: () => void;
}

const toastDurationMs = (type: ToastType): number =>
  type === "error" || type === "warning" ? 6000 : 4000;

export const useUIStore = create<UIState & UIActions>((set, get) => ({
  isSidebarCollapsed: false,
  posMenuSidebarIconsOnly: false,
  activeModal: null,
  toasts: [],
  ingredientUsageModal: null,
  hasUnseenWarnings: false,

  setPosMenuSidebarIconsOnly: (value) => set({ posMenuSidebarIconsOnly: value }),

  setHasUnseenWarnings: (value) => set({ hasUnseenWarnings: value }),

  addToast: (type, message, options) => {
    const id =
      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const persistent = options?.persistent === true || options?.action != null;
    set((s) => ({
      toasts: [...s.toasts, { id, type, message, persistent, action: options?.action }],
    }));
    if (!persistent) {
      const ms = typeof options?.durationMs === "number" ? options.durationMs : toastDurationMs(type);
      window.setTimeout(() => {
        get().removeToast(id);
      }, ms);
    }
  },

  removeToast: (id) => {
    set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
  },

  openIngredientUsageModal: (payload) => {
    set({ ingredientUsageModal: payload });
  },

  closeIngredientUsageModal: () => {
    set({ ingredientUsageModal: null });
  },
}));
