import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Pencil, Trash2 } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import { Input } from "@renderer/components/ui/input";
import { ConfirmationModal } from "@renderer/components/modals/ConfirmationModal";
import { PosItemEditPopover } from "@renderer/components/orders/PosItemEditPopover";
import { lineTotalPaiseFromParts, lineTotalPaiseStaged } from "@renderer/components/orders/line-total";
import { ApiError, apiDelete, apiGet, apiPost } from "@renderer/lib/api";
import { formatMoney } from "@renderer/lib/format-money";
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
  modifiers: DbModifier[];
}

interface OrderDetailResponse {
  order: {
    id: number;
    order_type: string;
    status: string;
  };
  order_items: DbOrderItem[];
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

  const hasNewUnsent = dbPending.length > 0 || staged.length > 0 || splitLines.length > 0;

  const headerContext = useMemo(() => {
    if (posContext.orderType === "DINE_IN") {
      return posContext.tableName ? `Table ${posContext.tableName}` : "Dine-in";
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
      <div className="flex h-[52px] shrink-0 items-center justify-between border-b border-black/20 bg-[#363334] px-3">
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
                  <p className="text-[10px] text-amber-400">Waiting for kitchen</p>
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
            !canSendKot ? "Permission required." : !hasNewUnsent ? "No new items to send" : undefined
          }
          className="block h-full"
        >
          <Button
            type="button"
            disabled={!canSendKot || !hasNewUnsent || sending || loading}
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
