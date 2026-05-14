import { create } from "zustand";

export interface StagedModifier {
  modifier_id: number;
  modifier_name: string;
  price_snapshot: number;
  quantity: number;
}

export interface StagedLineItem {
  local_key: string;
  order_id: number;
  variant_id: number;
  item_name: string;
  variant_name: string;
  price_snapshot: number;
  is_taxable_snapshot: boolean;
  modifiers: StagedModifier[];
  quantity: number;
  notes: string;
}

/** Same variant + modifiers + per-line notes → merge quantity in POS. */
export const stagedLineMergeSignature = (line: {
  variant_id: number;
  modifiers: StagedModifier[];
  notes: string;
}): string => {
  const modKey = [...line.modifiers]
    .map((m) => `${m.modifier_id}:${m.quantity}`)
    .sort()
    .join("|");
  return `${line.variant_id}|${modKey}|${line.notes.trim()}`;
};

export interface PosContext {
  orderId: number;
  orderType: string;
  /** Dine-in table id — used to filter POS menu items in FLOOR_LOCKED kitchen mode. */
  tableId: number | null;
  tableName: string | null;
  customerName: string | null;
  tokenNumber: number | null;
}

export type HistoryTimePreset = "today" | "past_hour" | "last_7_days" | "current_month" | "previous_month" | "custom";

export type HistoryOrderTypeFilter = "ALL" | "DINE_IN" | "TAKEAWAY" | "DELIVERY";

export type HistoryPartyPreset = "any" | "p1_2" | "p3_5" | "p6_10" | "p10p";

export interface HistoryFilters {
  timePreset: HistoryTimePreset;
  /** Additive: also require created_at in last 60 minutes. */
  pastHourAddon: boolean;
  customDateFrom: string;
  customDateTo: string;
  orderType: HistoryOrderTypeFilter;
  /** Empty = all statuses. */
  statusCodes: string[];
  partyPreset: HistoryPartyPreset;
}

export interface OrdersDetailOpen {
  kind: "active" | "history";
  orderId: number;
}

export const defaultHistoryFilters = (): HistoryFilters => ({
  timePreset: "today",
  pastHourAddon: false,
  customDateFrom: "",
  customDateTo: "",
  orderType: "ALL",
  statusCodes: [],
  partyPreset: "any",
});

interface OrdersState {
  posContext: PosContext | null;
  stagedByOrderId: Record<number, StagedLineItem[]>;
  /** ms since epoch when order was held (POS navigated away with staged lines). */
  heldAtByOrderId: Record<number, number>;
  /** Last snapshot of DB order lines per order (optional cache for Add to List). */
  sentItemsByOrderId: Record<number, unknown[]>;
  /** Draft global kitchen note per order (POS Order Panel; merged into first line on KOT). */
  globalKitchenNoteByOrderId: Record<number, string>;
  /** KOT socket idempotency (kitchen). */
  processedKotEventIds: Record<string, true>;
  setPosContext: (ctx: PosContext | null) => void;
  closePosAndHold: () => void;
  addStagedItem: (orderId: number, item: Omit<StagedLineItem, "local_key"> & { local_key?: string }) => void;
  /** Merge quantity when signature matches; returns whether merged and the affected local_key. */
  addOrMergeStagedItem: (
    orderId: number,
    item: Omit<StagedLineItem, "local_key"> & { local_key?: string }
  ) => { merged: boolean; local_key: string };
  updateStagedLine: (
    orderId: number,
    localKey: string,
    patch: Partial<
      Pick<
        StagedLineItem,
        | "item_name"
        | "variant_id"
        | "variant_name"
        | "price_snapshot"
        | "modifiers"
        | "quantity"
        | "notes"
        | "is_taxable_snapshot"
      >
    >
  ) => void;
  setOrderGlobalKitchenNote: (orderId: number, note: string) => void;
  removeStagedItem: (orderId: number, localKey: string) => void;
  updateStagedItemQuantity: (orderId: number, localKey: string, quantity: number) => void;
  updateStagedItemNote: (orderId: number, localKey: string, notes: string) => void;
  clearStagedItems: (orderId: number) => void;
  /** Remove all staged lines without affecting hold timestamps (POS clear unsent). */
  clearStagedLinesOnly: (orderId: number) => void;
  clearStagedAndSentItems: (orderId: number) => void;
  setSentItemsSnapshot: (orderId: number, items: unknown[]) => void;
  rememberKotEventId: (id: string) => void;
  hasKotEventId: (id: string) => boolean;
  seedKotEventIdsFromList: (ids: (string | null | undefined)[]) => void;
  holdOrder: (orderId: number) => void;
  resumeOrder: (orderId: number) => void;
  isHeld: (orderId: number) => boolean;
  stagedCount: (orderId: number) => number;
  historyFilters: HistoryFilters;
  setHistoryFilters: (patch: Partial<HistoryFilters>) => void;
  resetHistoryFilters: () => void;
  ordersDetail: OrdersDetailOpen | null;
  setOrdersDetail: (d: OrdersDetailOpen | null) => void;
}

const newLocalKey = (): string =>
  typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `k-${Date.now()}-${Math.random()}`;

export const useOrdersStore = create<OrdersState>((set, get) => ({
  posContext: null,
  stagedByOrderId: {},
  heldAtByOrderId: {},
  sentItemsByOrderId: {},
  globalKitchenNoteByOrderId: {},
  processedKotEventIds: {},
  historyFilters: defaultHistoryFilters(),
  ordersDetail: null,

  setHistoryFilters: (patch) => {
    set((s) => ({ historyFilters: { ...s.historyFilters, ...patch } }));
  },

  resetHistoryFilters: () => {
    set({ historyFilters: defaultHistoryFilters() });
  },

  setOrdersDetail: (d) => set({ ordersDetail: d }),

  setPosContext: (ctx) => {
    if (ctx) {
      set((s) => {
        const nextHeld = { ...s.heldAtByOrderId };
        delete nextHeld[ctx.orderId];
        return { posContext: ctx, heldAtByOrderId: nextHeld };
      });
    } else {
      set({ posContext: null });
    }
  },

  closePosAndHold: () => {
    const ctx = get().posContext;
    if (!ctx) {
      set({ posContext: null });
      return;
    }
    const staged = get().stagedByOrderId[ctx.orderId] ?? [];
    if (staged.length > 0) {
      get().holdOrder(ctx.orderId);
    }
    set({ posContext: null });
  },

  addStagedItem: (orderId, item) => {
    const local_key = item.local_key ?? newLocalKey();
    set((s) => {
      const prev = s.stagedByOrderId[orderId] ?? [];
      const nextItem: StagedLineItem = { ...item, local_key, order_id: orderId };
      return {
        stagedByOrderId: { ...s.stagedByOrderId, [orderId]: [...prev, nextItem] },
      };
    });
  },

  addOrMergeStagedItem: (orderId, item) => {
    const incomingSig = stagedLineMergeSignature({
      variant_id: item.variant_id,
      modifiers: item.modifiers,
      notes: item.notes ?? "",
    });
    const prev = get().stagedByOrderId[orderId] ?? [];
    const existing = prev.find(
      (x) =>
        stagedLineMergeSignature({
          variant_id: x.variant_id,
          modifiers: x.modifiers,
          notes: x.notes,
        }) === incomingSig
    );
    if (existing) {
      const q = existing.quantity + Math.max(1, item.quantity);
      set((s) => {
        const list = s.stagedByOrderId[orderId] ?? [];
        return {
          stagedByOrderId: {
            ...s.stagedByOrderId,
            [orderId]: list.map((x) => (x.local_key === existing.local_key ? { ...x, quantity: q } : x)),
          },
        };
      });
      return { merged: true, local_key: existing.local_key };
    }
    const newKey = item.local_key ?? newLocalKey();
    set((s) => {
      const list = s.stagedByOrderId[orderId] ?? [];
      const nextItem: StagedLineItem = { ...item, local_key: newKey, order_id: orderId };
      return {
        stagedByOrderId: { ...s.stagedByOrderId, [orderId]: [...list, nextItem] },
      };
    });
    return { merged: false, local_key: newKey };
  },

  updateStagedLine: (orderId, localKey, patch) => {
    set((s) => {
      const list = s.stagedByOrderId[orderId] ?? [];
      return {
        stagedByOrderId: {
          ...s.stagedByOrderId,
          [orderId]: list.map((x) => (x.local_key === localKey ? { ...x, ...patch } : x)),
        },
      };
    });
  },

  setOrderGlobalKitchenNote: (orderId, note) => {
    set((s) => ({
      globalKitchenNoteByOrderId: { ...s.globalKitchenNoteByOrderId, [orderId]: note },
    }));
  },

  removeStagedItem: (orderId, localKey) => {
    set((s) => {
      const prev = s.stagedByOrderId[orderId] ?? [];
      return {
        stagedByOrderId: {
          ...s.stagedByOrderId,
          [orderId]: prev.filter((x) => x.local_key !== localKey),
        },
      };
    });
  },

  updateStagedItemQuantity: (orderId, localKey, quantity) => {
    if (quantity < 1) {
      get().removeStagedItem(orderId, localKey);
      return;
    }
    set((s) => {
      const prev = s.stagedByOrderId[orderId] ?? [];
      return {
        stagedByOrderId: {
          ...s.stagedByOrderId,
          [orderId]: prev.map((x) => (x.local_key === localKey ? { ...x, quantity } : x)),
        },
      };
    });
  },

  updateStagedItemNote: (orderId, localKey, notes) => {
    set((s) => {
      const prev = s.stagedByOrderId[orderId] ?? [];
      return {
        stagedByOrderId: {
          ...s.stagedByOrderId,
          [orderId]: prev.map((x) => (x.local_key === localKey ? { ...x, notes } : x)),
        },
      };
    });
  },

  clearStagedItems: (orderId) => {
    set((s) => {
      const next = { ...s.stagedByOrderId };
      delete next[orderId];
      const h = { ...s.heldAtByOrderId };
      delete h[orderId];
      return { stagedByOrderId: next, heldAtByOrderId: h };
    });
  },

  clearStagedLinesOnly: (orderId) => {
    set((s) => ({
      stagedByOrderId: { ...s.stagedByOrderId, [orderId]: [] },
    }));
  },

  clearStagedAndSentItems: (orderId) => {
    set((s) => {
      const next = { ...s.stagedByOrderId };
      delete next[orderId];
      const sent = { ...s.sentItemsByOrderId };
      delete sent[orderId];
      const h = { ...s.heldAtByOrderId };
      delete h[orderId];
      const g = { ...s.globalKitchenNoteByOrderId };
      delete g[orderId];
      return { stagedByOrderId: next, sentItemsByOrderId: sent, heldAtByOrderId: h, globalKitchenNoteByOrderId: g };
    });
  },

  setSentItemsSnapshot: (orderId, items) => {
    set((s) => ({
      sentItemsByOrderId: { ...s.sentItemsByOrderId, [orderId]: items },
    }));
  },

  rememberKotEventId: (id) => {
    if (!id) {
      return;
    }
    set((s) => ({ processedKotEventIds: { ...s.processedKotEventIds, [id]: true } }));
  },

  hasKotEventId: (id) => Boolean(get().processedKotEventIds[id]),

  seedKotEventIdsFromList: (ids) => {
    set((s) => {
      const next = { ...s.processedKotEventIds };
      for (const id of ids) {
        if (id) {
          next[id] = true;
        }
      }
      return { processedKotEventIds: next };
    });
  },

  holdOrder: (orderId) => {
    set((s) => ({
      heldAtByOrderId: { ...s.heldAtByOrderId, [orderId]: Date.now() },
    }));
  },

  resumeOrder: (orderId) => {
    set((s) => {
      const h = { ...s.heldAtByOrderId };
      delete h[orderId];
      return { heldAtByOrderId: h };
    });
  },

  isHeld: (orderId) => orderId in get().heldAtByOrderId,

  stagedCount: (orderId) => get().stagedByOrderId[orderId]?.length ?? 0,
}));
