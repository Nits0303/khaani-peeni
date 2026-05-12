import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Coins, Gift, Pencil, Tag, Trash2, X } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import { Input } from "@renderer/components/ui/input";
import { ConfirmationModal } from "@renderer/components/modals/ConfirmationModal";
import { PosItemEditPopover } from "@renderer/components/orders/PosItemEditPopover";
import { lineTotalPaiseFromParts, lineTotalPaiseStaged } from "@renderer/components/orders/line-total";
import { ApiError, apiDelete, apiGet, apiPost } from "@renderer/lib/api";
import { formatMoney } from "@renderer/lib/format-money";
import { formatTableLabel } from "@renderer/lib/format-table-name";
import { cn } from "@renderer/lib/utils";
import { useToast } from "@renderer/hooks/useToast";
import type { PosCategory, PosItem } from "@renderer/pages/orders/pos-menu-types";
import { useOrdersStore, type PosContext, type StagedLineItem, type StagedModifier } from "@renderer/stores/orders-store";

interface DbModifier {
  modifier_id: number;
  modifier_name_snapshot: string;
  price_snapshot: number;
  quantity: number;
}

interface DbOrderItem {
  id: number;
  variant_id: number;
  item_name_snapshot: string;
  variant_name_snapshot: string;
  price_snapshot: number;
  is_taxable_snapshot: boolean;
  quantity: number;
  notes: string | null;
  kot_sent_at: string | null;
  is_cancelled: boolean;
  is_loyalty_reward?: boolean;
  loyalty_gst_base_price?: number;
  modifiers: DbModifier[];
}

interface OrderDetailResponse {
  order: {
    id: number;
    order_type: string;
    status: string;
    customer_id: number | null;
    customer_name: string | null;
    loyalty_deal_id: number | null;
    applied_promo_id: number | null;
    banquet_booking_status?: string | null;
  };
  order_items: DbOrderItem[];
}

interface ActivePromo {
  id: number;
  name: string;
  rule_mode: string;
  applies_to: "ALL" | "CATEGORY" | "SPECIFIC";
  discount_type: "PERCENTAGE" | "FLAT";
  discount_value: number;
  application_mode: "ONE_BILL" | "PER_LINE";
  /** Null when applies_to = ALL (every active item is eligible). */
  eligible_item_ids: number[] | null;
}

interface ActivePromosResponse {
  promos: ActivePromo[];
}

interface LoyaltyDealItem {
  id?: number;
  variant_id: number;
  variant_name: string;
  item_name: string;
  quantity: number;
  current_price_paise: number;
}

interface LoyaltyDeal {
  id: number;
  name: string;
  description: string | null;
  points_required: number;
  is_active: boolean;
  items: LoyaltyDealItem[];
}

interface LoyaltyEligibleResponse {
  enabled: boolean;
  loyalty_points: number;
  eligible_deals: LoyaltyDeal[];
  next_deal_gap: { deal_id: number; deal_name: string; points_required: number; gap: number } | null;
}

interface SplitLine {
  localId: string;
  variant_id: number;
  item_name: string;
  variant_name: string;
  price_snapshot: number;
  modifiers: { modifier_id: number; modifier_name: string; price_snapshot: number; quantity: number }[];
  quantity: number;
  notes: string;
  fromDbItemId: number;
}

const findMenuItemByVariantId = (categories: PosCategory[], variantId: number): PosItem | null => {
  for (const c of categories) {
    for (const it of c.items) {
      if (it.variants.some((v) => v.id === variantId)) {
        return it;
      }
    }
  }
  return null;
};

const dbModsToStaged = (mods: DbModifier[]): StagedModifier[] =>
  mods.map((m) => ({
    modifier_id: m.modifier_id,
    modifier_name: m.modifier_name_snapshot,
    price_snapshot: m.price_snapshot,
    quantity: m.quantity,
  }));

const modsSignatureFromDb = (mods: DbModifier[]): string =>
  [...mods]
    .map((m) => `${m.modifier_id}:${m.quantity}`)
    .sort()
    .join("|");

const modsSignatureFromStaged = (mods: StagedModifier[]): string =>
  [...mods]
    .map((m) => `${m.modifier_id}:${m.quantity}`)
    .sort()
    .join("|");

export const PosOrderPanel = ({
  posContext,
  token,
  categories,
  currencySymbol,
  canSendKot,
  onKotSuccess,
}: {
  posContext: PosContext;
  token: string | null;
  categories: PosCategory[];
  currencySymbol: string;
  canSendKot: boolean;
  onKotSuccess: () => void;
}): JSX.Element => {
  const { showError, showSuccess } = useToast();
  const orderId = posContext.orderId;

  const staged = useOrdersStore((s) => s.stagedByOrderId[orderId] ?? []);
  const removeStagedItem = useOrdersStore((s) => s.removeStagedItem);
  const updateStagedQty = useOrdersStore((s) => s.updateStagedItemQuantity);
  const updateStagedLine = useOrdersStore((s) => s.updateStagedLine);
  const clearStagedLinesOnly = useOrdersStore((s) => s.clearStagedLinesOnly);
  const setSentItemsSnapshot = useOrdersStore((s) => s.setSentItemsSnapshot);
  const globalNote = useOrdersStore((s) => s.globalKitchenNoteByOrderId[orderId] ?? "");
  const setOrderGlobalKitchenNote = useOrdersStore((s) => s.setOrderGlobalKitchenNote);

  const [detail, setDetail] = useState<OrderDetailResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [splitLines, setSplitLines] = useState<SplitLine[]>([]);
  const [sending, setSending] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [flashRemoveKey, setFlashRemoveKey] = useState<string | null>(null);
  const [loyalty, setLoyalty] = useState<LoyaltyEligibleResponse | null>(null);
  const [loyaltyBusy, setLoyaltyBusy] = useState(false);
  const [activePromos, setActivePromos] = useState<ActivePromo[]>([]);
  const [promoBusy, setPromoBusy] = useState(false);

  const banquetKotBlocked =
    detail?.order.order_type === "BANQUET" && detail?.order.banquet_booking_status !== "active";
  const [slideInKey, setSlideInKey] = useState<string | null>(null);
  const prevStagedLen = useRef(staged.length);
  const panelRef = useRef<HTMLDivElement>(null);
  const [panelWidth, setPanelWidth] = useState(400);

  type EditState = {
    anchor: DOMRect;
    source: "staged" | "split" | "db";
    stagedKey?: string;
    splitLocalId?: string;
    dbItem?: DbOrderItem;
  };
  const [edit, setEdit] = useState<EditState | null>(null);

  const loadDetail = useCallback(async (): Promise<void> => {
    if (!token) {
      return;
    }
    setLoading(true);
    try {
      const data = await apiGet<OrderDetailResponse>(`/api/orders/${orderId}`, token);
      setDetail(data);
      setSentItemsSnapshot(orderId, data.order_items);
    } catch (e) {
      showError(e instanceof ApiError ? e.message : "Could not load order.");
    } finally {
      setLoading(false);
    }
  }, [orderId, token, setSentItemsSnapshot, showError]);

  useEffect(() => {
    void loadDetail();
  }, [loadDetail]);

  const linkedCustomerId = detail?.order.customer_id ?? null;
  const appliedLoyaltyDealId = detail?.order.loyalty_deal_id ?? null;
  const appliedPromoId = detail?.order.applied_promo_id ?? null;

  const loadLoyalty = useCallback(async (): Promise<void> => {
    if (!token || linkedCustomerId == null) {
      setLoyalty(null);
      return;
    }
    try {
      const res = await apiGet<LoyaltyEligibleResponse>(
        `/api/loyalty/eligible-deals/${linkedCustomerId}`,
        token
      );
      setLoyalty(res);
    } catch (e) {
      console.error("[pos-order-panel] loyalty eligibility failed", e);
      setLoyalty(null);
    }
  }, [linkedCustomerId, token]);

  useEffect(() => {
    void loadLoyalty();
  }, [loadLoyalty, appliedLoyaltyDealId]);

  useLayoutEffect(() => {
    const el = panelRef.current;
    if (!el) {
      return;
    }
    const ro = new ResizeObserver(() => {
      setPanelWidth(el.getBoundingClientRect().width);
    });
    ro.observe(el);
    setPanelWidth(el.getBoundingClientRect().width);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    if (staged.length > prevStagedLen.current) {
      const last = staged[staged.length - 1];
      if (last) {
        setSlideInKey(last.local_key);
        window.setTimeout(() => setSlideInKey(null), 400);
      }
    }
    prevStagedLen.current = staged.length;
  }, [staged]);

  const orderStatus = detail?.order.status ?? "PENDING";

  const dbSent = useMemo(
    () => (detail?.order_items ?? []).filter((i) => i.kot_sent_at && !i.is_cancelled),
    [detail]
  );
  const dbPending = useMemo(
    () => (detail?.order_items ?? []).filter((i) => !i.kot_sent_at && !i.is_cancelled),
    [detail]
  );

  /** Build the working line set used for promo eligibility: every billable line on the
   * order (sent + pending + staged + split). Loyalty reward rows are excluded because
   * they are gifted at zero and shouldn't count toward the promo discount base. */
  const promoLines = useMemo(() => {
    type Line = { variantId: number; itemId: number | null; lineTotalPaise: number };
    const out: Line[] = [];
    const variantToItem = (variantId: number): number | null => {
      const m = findMenuItemByVariantId(categories, variantId);
      return m?.id ?? null;
    };
    const allDb = [...dbSent, ...dbPending];
    for (const it of allDb) {
      if (it.is_loyalty_reward) continue;
      const total = lineTotalPaiseFromParts(
        it.price_snapshot,
        it.modifiers.map((m) => ({ price_snapshot: m.price_snapshot, quantity: m.quantity })),
        it.quantity
      );
      if (total <= 0) continue;
      out.push({ variantId: it.variant_id, itemId: variantToItem(it.variant_id), lineTotalPaise: total });
    }
    for (const s of staged) {
      const total = lineTotalPaiseStaged(s);
      if (total <= 0) continue;
      out.push({ variantId: s.variant_id, itemId: variantToItem(s.variant_id), lineTotalPaise: total });
    }
    for (const sp of splitLines) {
      const total = lineTotalPaiseFromParts(
        sp.price_snapshot,
        sp.modifiers.map((m) => ({ price_snapshot: m.price_snapshot, quantity: m.quantity })),
        sp.quantity
      );
      if (total <= 0) continue;
      out.push({ variantId: sp.variant_id, itemId: variantToItem(sp.variant_id), lineTotalPaise: total });
    }
    return out;
  }, [dbSent, dbPending, staged, splitLines, categories]);

  const computePromoDiscountForLines = useCallback(
    (promo: ActivePromo, lines: { itemId: number | null; lineTotalPaise: number }[]): number => {
      const eligibleSet = promo.eligible_item_ids == null ? null : new Set(promo.eligible_item_ids);
      const matches = lines.filter((ln) => {
        if (ln.itemId == null) return false;
        if (eligibleSet && !eligibleSet.has(ln.itemId)) return false;
        return true;
      });
      if (matches.length === 0) return 0;
      if (promo.application_mode === "PER_LINE") {
        let total = 0;
        for (const ln of matches) {
          total +=
            promo.discount_type === "PERCENTAGE"
              ? Math.floor((ln.lineTotalPaise * promo.discount_value) / 10000)
              : Math.min(promo.discount_value, ln.lineTotalPaise);
        }
        return total;
      }
      const subtotal = matches.reduce((s, l) => s + l.lineTotalPaise, 0);
      if (promo.discount_type === "PERCENTAGE") {
        return Math.floor((subtotal * promo.discount_value) / 10000);
      }
      return Math.min(promo.discount_value, subtotal);
    },
    []
  );

  /** Active promos that actually have eligible lines on this order, with their
   * computed discount paise so the cashier can pick the best one. */
  const eligiblePromos = useMemo(() => {
    return activePromos
      .map((p) => ({ promo: p, discountPaise: computePromoDiscountForLines(p, promoLines) }))
      .filter((x) => x.discountPaise > 0)
      .sort((a, b) => b.discountPaise - a.discountPaise);
  }, [activePromos, promoLines, computePromoDiscountForLines]);

  const appliedPromoEntry = useMemo(
    () => eligiblePromos.find((x) => x.promo.id === appliedPromoId) ?? null,
    [eligiblePromos, appliedPromoId]
  );

  /** Hybrid auto-apply: if no promo is applied, and at least one is eligible, apply the
   * best one automatically. Cashier can switch or remove from the dropdown.  */
  useEffect(() => {
    if (orderStatus === "BILLED" || orderStatus === "CANCELLED") return;
    if (appliedPromoId != null) return;
    if (promoBusy) return;
    if (eligiblePromos.length === 0) return;
    const best = eligiblePromos[0];
    if (!best) return;
    void applyPromo(best.promo.id);
    // applyPromo is stable inside this component (no deps). Including it would cause
    // a re-fire loop because applyPromo's identity depends on token/orderId.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [eligiblePromos, appliedPromoId, orderStatus, promoBusy]);

  const hasNewUnsent = dbPending.length > 0 || staged.length > 0 || splitLines.length > 0;

  const headerContext = useMemo(() => {
    if (posContext.orderType === "DINE_IN") {
      return formatTableLabel(posContext.tableName);
    }
    if (posContext.orderType === "DELIVERY") {
      return "Delivery";
    }
    return "Takeaway";
  }, [posContext]);

  const totalUnsentLines = staged.length + splitLines.length + dbPending.length;
  const itemCountLabel = useMemo(() => {
    const sent = dbSent.length;
    const all = sent + totalUnsentLines;
    if (all === 0) {
      return "Empty";
    }
    return `${all} ${all === 1 ? "item" : "items"}`;
  }, [dbSent.length, totalUnsentLines]);

  const bumpSent = (row: DbOrderItem): void => {
    setSplitLines((prev) => [
      ...prev,
      {
        localId: `split-${Date.now()}-${Math.random()}`,
        variant_id: row.variant_id,
        item_name: row.item_name_snapshot,
        variant_name: row.variant_name_snapshot,
        price_snapshot: row.price_snapshot,
        modifiers: row.modifiers.map((m) => ({
          modifier_id: m.modifier_id,
          modifier_name: m.modifier_name_snapshot,
          price_snapshot: m.price_snapshot,
          quantity: m.quantity,
        })),
        quantity: 1,
        notes: "",
        fromDbItemId: row.id,
      },
    ]);
  };

  const applyLoyaltyDeal = async (dealId: number): Promise<void> => {
    if (!token || loyaltyBusy) {
      return;
    }
    setLoyaltyBusy(true);
    try {
      await apiPost(`/api/orders/${orderId}/loyalty-deal`, { deal_id: dealId }, token);
      await loadDetail();
      await loadLoyalty();
      showSuccess("Loyalty deal added to this order.");
      onKotSuccess();
    } catch (e) {
      showError(e instanceof ApiError ? e.message : "Could not apply loyalty deal.");
    } finally {
      setLoyaltyBusy(false);
    }
  };

  const removeLoyaltyDeal = async (): Promise<void> => {
    if (!token || loyaltyBusy) {
      return;
    }
    setLoyaltyBusy(true);
    try {
      await apiDelete(`/api/orders/${orderId}/loyalty-deal`, token);
      await loadDetail();
      await loadLoyalty();
      showSuccess("Loyalty deal removed from this order.");
      onKotSuccess();
    } catch (e) {
      showError(e instanceof ApiError ? e.message : "Could not remove loyalty deal.");
    } finally {
      setLoyaltyBusy(false);
    }
  };

  const loadActivePromos = useCallback(async (): Promise<void> => {
    if (!token) {
      setActivePromos([]);
      return;
    }
    try {
      const orderType = detail?.order.order_type ?? posContext.orderType;
      const qs = orderType ? `?service_mode=${encodeURIComponent(orderType)}` : "";
      const res = await apiGet<ActivePromosResponse>(`/api/promos/eligible${qs}`, token);
      setActivePromos(res.promos ?? []);
    } catch (e) {
      console.error("[pos-order-panel] active promos failed", e);
      setActivePromos([]);
    }
  }, [token, detail?.order.order_type, posContext.orderType]);

  useEffect(() => {
    void loadActivePromos();
  }, [loadActivePromos]);

  const applyPromo = async (promoId: number): Promise<void> => {
    if (!token || promoBusy) return;
    setPromoBusy(true);
    try {
      await apiPost(`/api/orders/${orderId}/promo`, { promo_id: promoId }, token);
      await loadDetail();
      showSuccess("Promo applied to this order.");
    } catch (e) {
      showError(e instanceof ApiError ? e.message : "Could not apply promo.");
    } finally {
      setPromoBusy(false);
    }
  };

  const removePromo = async (): Promise<void> => {
    if (!token || promoBusy) return;
    setPromoBusy(true);
    try {
      await apiDelete(`/api/orders/${orderId}/promo`, token);
      await loadDetail();
      showSuccess("Promo removed from this order.");
    } catch (e) {
      showError(e instanceof ApiError ? e.message : "Could not remove promo.");
    } finally {
      setPromoBusy(false);
    }
  };

  const sendKot = async (): Promise<void> => {
    if (!token || !hasNewUnsent) {
      return;
    }
    setSending(true);
    const global = globalNote.trim();
    const postLines: {
      variant_id: number;
      quantity: number;
      notes: string | null;
      modifiers: { modifier_id: number; quantity: number }[];
    }[] = [];

    let attachGlobalToNext = global.length > 0;
    const mergeGlobalIntoNotes = (lineNotes: string | null): string | null => {
      const base = lineNotes?.trim() || null;
      if (!attachGlobalToNext) {
        return base;
      }
      attachGlobalToNext = false;
      if (global && base) {
        return `${global}\n\n${base}`;
      }
      return global || base;
    };

    for (const s of staged) {
      postLines.push({
        variant_id: s.variant_id,
        quantity: s.quantity,
        notes: mergeGlobalIntoNotes(s.notes),
        modifiers: s.modifiers.map((m) => ({ modifier_id: m.modifier_id, quantity: m.quantity })),
      });
    }
    for (const sp of splitLines) {
      postLines.push({
        variant_id: sp.variant_id,
        quantity: sp.quantity,
        notes: mergeGlobalIntoNotes(sp.notes),
        modifiers: sp.modifiers.map((m) => ({ modifier_id: m.modifier_id, quantity: m.quantity })),
      });
    }

    const pendingIds = dbPending.map((i) => i.id);
    let newIds: number[] = [];

    try {
      if (postLines.length > 0) {
        const res = await apiPost<{ order_item_ids: number[] }>(
          `/api/orders/${orderId}/items`,
          { items: postLines },
          token
        );
        newIds = res.order_item_ids ?? [];
        for (const s of staged) {
          removeStagedItem(orderId, s.local_key);
        }
        setSplitLines([]);
        await loadDetail();
      }

      const kotIds = [...pendingIds, ...newIds];
      if (kotIds.length === 0) {
        showError("No items to send.");
        setSending(false);
        return;
      }

      await apiPost(`/api/orders/${orderId}/kot`, { order_item_ids: kotIds }, token);
      if (globalNote.trim()) {
        setOrderGlobalKitchenNote(orderId, "");
      }
      await loadDetail();
      showSuccess("Order sent to kitchen.");
      onKotSuccess();
    } catch (e) {
      const msg = e instanceof ApiError ? e.message : "Request failed.";
      if (postLines.length > 0 && newIds.length > 0) {
        showError("Failed to send order to kitchen. Please try again.");
      } else if (postLines.length > 0) {
        showError(
          e instanceof ApiError && e.code === "ITEMS_UNAVAILABLE"
            ? msg
            : "One or more items are no longer available. Please review your order."
        );
      } else {
        showError("Failed to send order to kitchen. Please try again.");
      }
    } finally {
      setSending(false);
    }
  };

  const onQtyMinusStaged = (row: StagedLineItem): void => {
    if (row.quantity <= 1) {
      setFlashRemoveKey(row.local_key);
      window.setTimeout(() => {
        removeStagedItem(orderId, row.local_key);
        setFlashRemoveKey(null);
      }, 400);
      return;
    }
    updateStagedQty(orderId, row.local_key, row.quantity - 1);
  };

  const openEdit = (anchor: DOMRect, payload: Omit<EditState, "anchor">): void => {
    setEdit({ ...payload, anchor });
  };

  const closeEdit = (): void => setEdit(null);

  const resolveEditItem = (): PosItem | null => {
    if (!edit) {
      return null;
    }
    if (edit.source === "db" && edit.dbItem) {
      return findMenuItemByVariantId(categories, edit.dbItem.variant_id);
    }
    if (edit.source === "staged" && edit.stagedKey) {
      const row = staged.find((s) => s.local_key === edit.stagedKey);
      return row ? findMenuItemByVariantId(categories, row.variant_id) : null;
    }
    if (edit.source === "split" && edit.splitLocalId) {
      const row = splitLines.find((s) => s.localId === edit.splitLocalId);
      return row ? findMenuItemByVariantId(categories, row.variant_id) : null;
    }
    return null;
  };

  const applyEdit = async (payload: { variantId: number; modifierQty: Record<number, number> }): Promise<void> => {
    if (!edit || !token) {
      return;
    }
    const menuItem = resolveEditItem();
    if (!menuItem) {
      showError("Menu item not found for edit.");
      return;
    }
    const variant = menuItem.variants.find((v) => v.id === payload.variantId);
    if (!variant) {
      return;
    }
    const mods: StagedModifier[] = [];
    for (const m of menuItem.modifiers) {
      const q = payload.modifierQty[m.id] ?? 0;
      if (q > 0) {
        mods.push({ modifier_id: m.id, modifier_name: m.name, price_snapshot: m.price, quantity: q });
      }
    }

    if (edit.source === "staged" && edit.stagedKey) {
      updateStagedLine(orderId, edit.stagedKey, {
        item_name: menuItem.name,
        variant_id: variant.id,
        variant_name: variant.name,
        price_snapshot: variant.price,
        modifiers: mods,
        is_taxable_snapshot: menuItem.is_taxable,
      });
      return;
    }

    if (edit.source === "split" && edit.splitLocalId) {
      setSplitLines((prev) =>
        prev.map((sp) =>
          sp.localId === edit.splitLocalId
            ? {
                ...sp,
                item_name: menuItem.name,
                variant_id: variant.id,
                variant_name: variant.name,
                price_snapshot: variant.price,
                modifiers: mods.map((m) => ({
                  modifier_id: m.modifier_id,
                  modifier_name: m.modifier_name,
                  price_snapshot: m.price_snapshot,
                  quantity: m.quantity,
                })),
              }
            : sp
        )
      );
      return;
    }

    if (edit.source === "db" && edit.dbItem) {
      const row = edit.dbItem;
      const variantChanged = row.variant_id !== variant.id;
      const modsChanged = modsSignatureFromDb(row.modifiers) !== modsSignatureFromStaged(mods);
      if (!variantChanged && !modsChanged) {
        return;
      }
      if (row.kot_sent_at && !row.is_cancelled) {
        try {
          await apiDelete(`/api/orders/${orderId}/items/${row.id}`, token);
          await apiPost<{ order_item_ids: number[] }>(
            `/api/orders/${orderId}/items`,
            {
              items: [
                {
                  variant_id: variant.id,
                  quantity: row.quantity,
                  notes: row.notes?.trim() || null,
                  modifiers: mods.map((m) => ({ modifier_id: m.modifier_id, quantity: m.quantity })),
                },
              ],
            },
            token
          );
          await loadDetail();
          showSuccess("Item updated for kitchen.");
        } catch (e) {
          showError(e instanceof ApiError ? e.message : "Could not update item.");
        }
        return;
      }
    }
  };

  const discardEdit = (): void => {
    /* popover resets draft internally on reopen */
  };

  const unsentCount = staged.length + splitLines.length + dbPending.length;

  const panelInnerMax = Math.max(200, panelWidth - 24);

  const showEditIconForDb = (row: DbOrderItem): boolean => {
    if (!row.kot_sent_at) {
      return false;
    }
    if (row.is_cancelled) {
      return false;
    }
    return orderStatus !== "COMPLETED" && orderStatus !== "BILLED";
  };

  return (
    <div
      ref={panelRef}
      className="flex h-full min-h-0 min-w-0 flex-[0_1_35%] max-w-[480px] shrink-0 flex-col border-l border-bg-modal bg-bg-card"
    >
      <div className="flex h-[52px] shrink-0 items-center justify-between border-b border-black/20 bg-fg-red px-3">
        <div className="min-w-0">
          <p className="truncate text-sm font-bold text-fg-white">{headerContext}</p>
          <p className="text-[11px] text-fg-muted">{itemCountLabel}</p>
        </div>
        {(staged.length > 0 || splitLines.length > 0) && (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-8 w-8 text-fg-muted hover:text-fg-red"
            aria-label="Clear unsent items"
            onClick={() => setConfirmClear(true)}
          >
            <Trash2 className="h-4 w-4" />
          </Button>
        )}
      </div>

      {loyalty?.enabled &&
      linkedCustomerId != null &&
      orderStatus !== "BILLED" &&
      orderStatus !== "CANCELLED" ? (
        <div className="shrink-0 border-b border-bg-page/30 bg-accent/5 p-3">
          <div className="mb-2 flex items-center justify-between gap-2">
            <div className="min-w-0">
              <p className="flex items-center gap-1.5 text-[12px] font-semibold text-accent">
                <Gift className="h-3.5 w-3.5" aria-hidden />
                Loyalty Deals
              </p>
              <p className="mt-0.5 flex items-center gap-1 text-[11px] text-fg-muted">
                <Coins className="h-3.5 w-3.5 text-accent" aria-hidden />
                {detail?.order.customer_name?.trim() || "Customer"} has {loyalty.loyalty_points} pts
              </p>
            </div>
            {appliedLoyaltyDealId != null ? (
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="h-7 w-7 shrink-0 text-fg-muted hover:text-fg-white"
                aria-label="Remove loyalty deal"
                disabled={loyaltyBusy}
                onClick={() => void removeLoyaltyDeal()}
              >
                <X className="h-4 w-4" />
              </Button>
            ) : null}
          </div>

          {appliedLoyaltyDealId != null ? (
            <div className="rounded-md border border-accent/30 bg-bg-page/40 px-3 py-2 text-xs">
              <p className="font-medium text-fg-white">
                {loyalty.eligible_deals.find((deal) => deal.id === appliedLoyaltyDealId)?.name ??
                  "Loyalty deal applied"}
              </p>
              <p className="mt-0.5 text-[11px] text-fg-muted">
                Reward items are in the order list below and will be sent with the KOT.
              </p>
            </div>
          ) : loyalty.eligible_deals.length > 0 ? (
            <select
              className="h-9 w-full rounded-md border border-bg-modal bg-bg-card px-3 text-xs text-fg-white focus:outline-none focus:ring-1 focus:ring-accent"
              value=""
              disabled={loyaltyBusy}
              onChange={(e) => {
                const dealId = Number.parseInt(e.target.value, 10);
                if (Number.isInteger(dealId)) {
                  void applyLoyaltyDeal(dealId);
                }
              }}
            >
              <option value="">Select loyalty deal to add to KOT</option>
              {loyalty.eligible_deals.map((deal) => (
                <option key={deal.id} value={deal.id}>
                  {deal.name} — {deal.points_required} pts
                </option>
              ))}
            </select>
          ) : (
            <select
              className="h-9 w-full rounded-md border border-bg-modal bg-bg-card px-3 text-xs text-fg-muted"
              disabled
              value=""
              onChange={() => undefined}
            >
              <option>
                {loyalty.next_deal_gap
                  ? `${loyalty.next_deal_gap.gap} more pts needed for ${loyalty.next_deal_gap.deal_name}`
                  : "No loyalty deals configured"}
              </option>
            </select>
          )}
        </div>
      ) : null}

      {orderStatus !== "BILLED" && orderStatus !== "CANCELLED" && eligiblePromos.length > 0 ? (
        <div className="shrink-0 border-b border-bg-page/30 bg-fg-yellow/5 p-3">
          <div className="mb-2 flex items-center justify-between gap-2">
            <div className="min-w-0">
              <p className="flex items-center gap-1.5 text-[12px] font-semibold text-fg-yellow">
                <Tag className="h-3.5 w-3.5" aria-hidden />
                Promo Rules
              </p>
              <p className="mt-0.5 text-[11px] text-fg-muted">
                {appliedPromoEntry
                  ? `Saving ${formatMoney(currencySymbol, appliedPromoEntry.discountPaise)} on this order.`
                  : "Best matching promo will be auto-applied."}
              </p>
            </div>
            {appliedPromoId != null ? (
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="h-7 w-7 shrink-0 text-fg-muted hover:text-fg-white"
                aria-label="Remove promo"
                disabled={promoBusy}
                onClick={() => void removePromo()}
              >
                <X className="h-4 w-4" />
              </Button>
            ) : null}
          </div>

          {appliedPromoEntry ? (
            <div className="rounded-md border border-fg-yellow/30 bg-bg-page/40 px-3 py-2 text-xs">
              <p className="font-medium text-fg-white">{appliedPromoEntry.promo.name}</p>
              <p className="mt-0.5 text-[11px] text-fg-muted">
                {appliedPromoEntry.promo.discount_type === "PERCENTAGE"
                  ? `${appliedPromoEntry.promo.discount_value / 100}% off`
                  : `${formatMoney(currencySymbol, appliedPromoEntry.promo.discount_value)} off`}
                {" \u2022 "}
                {appliedPromoEntry.promo.application_mode === "ONE_BILL"
                  ? "One bill discount"
                  : "Per matching line"}
              </p>
            </div>
          ) : null}

          {eligiblePromos.length > 1 ? (
            <select
              className="mt-2 h-9 w-full rounded-md border border-bg-modal bg-bg-card px-3 text-xs text-fg-white focus:outline-none focus:ring-1 focus:ring-fg-yellow"
              value={appliedPromoId ?? ""}
              disabled={promoBusy}
              onChange={(e) => {
                const id = Number.parseInt(e.target.value, 10);
                if (Number.isInteger(id) && id !== appliedPromoId) {
                  void applyPromo(id);
                }
              }}
            >
              {eligiblePromos.map(({ promo, discountPaise }) => (
                <option key={promo.id} value={promo.id}>
                  {promo.name} \u2014 {formatMoney(currencySymbol, discountPaise)} off
                </option>
              ))}
            </select>
          ) : null}
        </div>
      ) : null}

      <div className="min-h-0 flex-1 overflow-y-auto">
        {loading && !detail ? (
          <p className="p-3 text-xs text-fg-muted">Loading order…</p>
        ) : (
          <ul className="divide-y divide-bg-page/40">
            {dbSent.map((row) => {
              const total = lineTotalPaiseFromParts(
                row.price_snapshot,
                row.modifiers.map((m) => ({ price_snapshot: m.price_snapshot, quantity: m.quantity })),
                row.quantity
              );
              const modSummary = row.modifiers
                .filter((m) => m.quantity > 0)
                .map((m) => (m.quantity > 1 ? `${m.modifier_name_snapshot} +${m.quantity}` : m.modifier_name_snapshot))
                .join(", ");
              return (
                <li key={`sent-${row.id}`} className="px-3 py-2.5">
                  <div className="flex items-start gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="text-[13px] font-bold text-fg-white">{row.item_name_snapshot}</p>
                        <span className="rounded-full bg-fg-green/20 px-2 py-0.5 text-[10px] font-medium text-fg-green">Sent</span>
                        {row.is_loyalty_reward ? (
                          <span className="rounded-full bg-accent/20 px-2 py-0.5 text-[10px] font-medium text-accent">
                            Loyalty
                          </span>
                        ) : null}
                      </div>
                      <p className="text-[11px] text-fg-muted">{row.variant_name_snapshot}</p>
                      {modSummary ? (
                        <p className="truncate text-[11px] text-fg-muted" title={modSummary}>
                          {modSummary}
                        </p>
                      ) : null}
                    </div>
                    <div className="flex shrink-0 flex-col items-end gap-1">
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          disabled
                          className="flex h-6 w-6 cursor-not-allowed items-center justify-center rounded-full bg-bg-modal/50 text-xs text-fg-muted"
                        >
                          −
                        </button>
                        <span className="w-5 text-center text-[13px] tabular-nums text-fg-white">{row.quantity}</span>
                        <button
                          type="button"
                          className="flex h-6 w-6 items-center justify-center rounded-full bg-bg-modal text-xs text-fg-white hover:brightness-110"
                          onClick={() => bumpSent(row)}
                        >
                          +
                        </button>
                      </div>
                      <div className="flex items-center gap-1">
                        <span className="text-[13px] tabular-nums text-fg-white">{formatMoney(currencySymbol, total)}</span>
                        {showEditIconForDb(row) ? (
                          <button
                            type="button"
                            className="p-0.5 text-fg-muted hover:text-fg-white"
                            aria-label="Edit item"
                            onClick={(e) => {
                              const r = (e.currentTarget.closest("li") ?? e.currentTarget).getBoundingClientRect();
                              openEdit(r, { source: "db", dbItem: row });
                            }}
                          >
                            <Pencil className="h-4 w-4" />
                          </button>
                        ) : null}
                      </div>
                    </div>
                  </div>
                </li>
              );
            })}
            {dbPending.map((row) => {
              const total = lineTotalPaiseFromParts(
                row.price_snapshot,
                row.modifiers.map((m) => ({ price_snapshot: m.price_snapshot, quantity: m.quantity })),
                row.quantity
              );
              return (
                <li key={`pend-${row.id}`} className="bg-amber-500/10 px-3 py-2.5">
                  <div className="flex items-center gap-2">
                    <p className="text-[10px] text-amber-400">Waiting for kitchen</p>
                    {row.is_loyalty_reward ? (
                      <span className="rounded-full bg-accent/20 px-2 py-0.5 text-[10px] font-medium text-accent">
                        Loyalty
                      </span>
                    ) : null}
                  </div>
                  <p className="text-[13px] font-bold text-fg-white">{row.item_name_snapshot}</p>
                  <p className="text-xs text-fg-muted">×{row.quantity}</p>
                  <p className="text-[13px] text-fg-white">{formatMoney(currencySymbol, total)}</p>
                </li>
              );
            })}
            {splitLines.map((sp) => {
              const total = lineTotalPaiseFromParts(
                sp.price_snapshot,
                sp.modifiers.map((m) => ({ price_snapshot: m.price_snapshot, quantity: m.quantity })),
                sp.quantity
              );
              const modSummary = sp.modifiers
                .filter((m) => m.quantity > 0)
                .map((m) => (m.quantity > 1 ? `${m.modifier_name} +${m.quantity}` : m.modifier_name))
                .join(", ");
              return (
                <li
                  key={sp.localId}
                  className={cn(
                    "px-3 py-2.5 transition-colors duration-300",
                    slideInKey === sp.localId && "pos-order-row-slide-in",
                    flashRemoveKey === sp.localId && "bg-fg-red/20"
                  )}
                >
                  <div className="flex items-start gap-2">
                    <div className="min-w-0 flex-1">
                      <p className="text-[13px] font-bold text-fg-white">{sp.item_name}</p>
                      <p className="text-[11px] text-fg-muted">{sp.variant_name}</p>
                      {modSummary ? (
                        <p className="truncate text-[11px] text-fg-muted" title={modSummary}>
                          {modSummary}
                        </p>
                      ) : null}
                    </div>
                    <div className="flex shrink-0 flex-col items-end gap-1">
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          className="flex h-6 w-6 items-center justify-center rounded-full bg-bg-modal text-xs text-fg-white hover:brightness-110"
                          onClick={() => {
                            if (sp.quantity <= 1) {
                              setFlashRemoveKey(sp.localId);
                              window.setTimeout(() => {
                                setSplitLines((p) => p.filter((x) => x.localId !== sp.localId));
                                setFlashRemoveKey(null);
                              }, 400);
                              return;
                            }
                            setSplitLines((p) =>
                              p.map((x) => (x.localId === sp.localId ? { ...x, quantity: x.quantity - 1 } : x))
                            );
                          }}
                        >
                          −
                        </button>
                        <span className="w-5 text-center text-[13px] tabular-nums text-fg-white">{sp.quantity}</span>
                        <button
                          type="button"
                          className="flex h-6 w-6 items-center justify-center rounded-full bg-bg-modal text-xs text-fg-white hover:brightness-110"
                          onClick={() =>
                            setSplitLines((p) => p.map((x) => (x.localId === sp.localId ? { ...x, quantity: x.quantity + 1 } : x)))
                          }
                        >
                          +
                        </button>
                      </div>
                      <div className="flex items-center gap-1">
                        <span className="text-[13px] tabular-nums text-fg-white">{formatMoney(currencySymbol, total)}</span>
                        <button
                          type="button"
                          className="p-0.5 text-fg-muted hover:text-fg-white"
                          aria-label="Edit item"
                          onClick={(e) => {
                            const r = (e.currentTarget.closest("li") ?? e.currentTarget).getBoundingClientRect();
                            openEdit(r, { source: "split", splitLocalId: sp.localId });
                          }}
                        >
                          <Pencil className="h-4 w-4" />
                        </button>
                      </div>
                    </div>
                  </div>
                </li>
              );
            })}
            {staged.map((row) => {
              const total = lineTotalPaiseStaged(row);
              const modSummary = row.modifiers
                .filter((m) => m.quantity > 0)
                .map((m) => (m.quantity > 1 ? `${m.modifier_name} +${m.quantity}` : m.modifier_name))
                .join(", ");
              return (
                <li
                  key={row.local_key}
                  className={cn(
                    "px-3 py-2.5 transition-colors duration-300",
                    slideInKey === row.local_key && "pos-order-row-slide-in",
                    flashRemoveKey === row.local_key && "bg-fg-red/20"
                  )}
                >
                  <div className="flex items-start gap-2">
                    <div className="min-w-0 flex-1">
                      <p className="text-[13px] font-bold text-fg-white">{row.item_name}</p>
                      <p className="text-[11px] text-fg-muted">{row.variant_name}</p>
                      {modSummary ? (
                        <p className="truncate text-[11px] text-fg-muted" title={modSummary}>
                          {modSummary}
                        </p>
                      ) : null}
                    </div>
                    <div className="flex shrink-0 flex-col items-end gap-1">
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          className="flex h-6 w-6 items-center justify-center rounded-full bg-bg-modal text-xs text-fg-white hover:brightness-110"
                          onClick={() => onQtyMinusStaged(row)}
                        >
                          −
                        </button>
                        <span className="w-5 text-center text-[13px] tabular-nums text-fg-white">{row.quantity}</span>
                        <button
                          type="button"
                          className="flex h-6 w-6 items-center justify-center rounded-full bg-bg-modal text-xs text-fg-white hover:brightness-110"
                          onClick={() => updateStagedQty(orderId, row.local_key, row.quantity + 1)}
                        >
                          +
                        </button>
                      </div>
                      <div className="flex items-center gap-1">
                        <span className="text-[13px] tabular-nums text-fg-white">{formatMoney(currencySymbol, total)}</span>
                        <button
                          type="button"
                          className="p-0.5 text-fg-muted hover:text-fg-white"
                          aria-label="Edit item"
                          onClick={(e) => {
                            const r = (e.currentTarget.closest("li") ?? e.currentTarget).getBoundingClientRect();
                            openEdit(r, { source: "staged", stagedKey: row.local_key });
                          }}
                        >
                          <Pencil className="h-4 w-4" />
                        </button>
                      </div>
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <div className="shrink-0 border-t border-bg-page/30 px-3 py-2">
        <label className="mb-1 block text-[11px] text-fg-muted" htmlFor="pos-global-kitchen-notes">
          Order Notes (Kitchen)
        </label>
        <Input
          id="pos-global-kitchen-notes"
          value={globalNote}
          onChange={(e) => setOrderGlobalKitchenNote(orderId, e.target.value)}
          onKeyDown={(e) => e.stopPropagation()}
          placeholder="Add general kitchen notes for this order…"
          className="h-9 border-bg-modal bg-bg-modal text-sm text-fg-white placeholder:text-fg-muted"
        />
      </div>

      <div className="h-14 shrink-0 border-t border-bg-page/30 p-2">
        <span
          title={
            !canSendKot
              ? "Permission required."
              : banquetKotBlocked
                ? "KOT can only be sent once the banquet is active."
                : !hasNewUnsent
                  ? "No new items to send"
                  : undefined
          }
          className="block h-full"
        >
          <Button
            type="button"
            disabled={!canSendKot || banquetKotBlocked || !hasNewUnsent || sending || loading}
            className="h-full w-full bg-accent text-sm font-bold text-bg-page hover:brightness-110 disabled:opacity-50"
            onClick={() => void sendKot()}
          >
            {sending ? "Sending…" : hasNewUnsent ? `Send to Kitchen (${unsentCount})` : "Send to Kitchen"}
          </Button>
        </span>
      </div>

      <ConfirmationModal
        open={confirmClear}
        title="Clear Order"
        description="All unsent items will be removed from the order list. Items already sent to the kitchen will not be affected."
        destructive
        onCancel={() => setConfirmClear(false)}
        onConfirm={() => {
          clearStagedLinesOnly(orderId);
          setSplitLines([]);
          setConfirmClear(false);
        }}
      />

      {edit ? (
        (() => {
          const item = resolveEditItem();
          if (!item) {
            return null;
          }
          let initialVariantId = item.variants[0]?.id ?? 0;
          let initialModQty: Record<number, number> = {};
          if (edit.source === "staged" && edit.stagedKey) {
            const s = staged.find((x) => x.local_key === edit.stagedKey);
            if (s) {
              initialVariantId = s.variant_id;
              initialModQty = Object.fromEntries(item.modifiers.map((m) => [m.id, 0]));
              for (const sm of s.modifiers) {
                initialModQty[sm.modifier_id] = sm.quantity;
              }
            }
          } else if (edit.source === "split" && edit.splitLocalId) {
            const sp = splitLines.find((x) => x.localId === edit.splitLocalId);
            if (sp) {
              initialVariantId = sp.variant_id;
              initialModQty = Object.fromEntries(item.modifiers.map((m) => [m.id, 0]));
              for (const sm of sp.modifiers) {
                initialModQty[sm.modifier_id] = sm.quantity;
              }
            }
          } else if (edit.source === "db" && edit.dbItem) {
            initialVariantId = edit.dbItem.variant_id;
            initialModQty = Object.fromEntries(item.modifiers.map((m) => [m.id, 0]));
            for (const sm of edit.dbItem.modifiers) {
              initialModQty[sm.modifier_id] = sm.quantity;
            }
          }
          return (
            <PosItemEditPopover
              open
              anchorRect={edit.anchor}
              maxWidthPx={panelInnerMax}
              currencySymbol={currencySymbol}
              itemName={item.name}
              variants={item.variants.map((v) => ({ id: v.id, name: v.name, price: v.price }))}
              modifiers={item.modifiers.map((m) => ({ id: m.id, name: m.name, price: m.price }))}
              initialVariantId={initialVariantId}
              initialModifierQty={initialModQty}
              lineIsSent={edit.source === "db" && Boolean(edit.dbItem?.kot_sent_at)}
              orderStatus={orderStatus}
              onClose={closeEdit}
              onApply={async (p) => {
                await applyEdit(p);
              }}
              onDiscard={discardEdit}
            />
          );
        })()
      ) : null}
    </div>
  );
};
