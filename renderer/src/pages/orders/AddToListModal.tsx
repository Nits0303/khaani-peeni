import { useCallback, useEffect, useMemo, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { Trash2, X } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import { Input } from "@renderer/components/ui/input";
import { ConfirmationModal } from "@renderer/components/modals/ConfirmationModal";
import { ApiError, apiDelete, apiGet, apiPost, apiPut } from "@renderer/lib/api";
import { formatMoney } from "@renderer/lib/format-money";
import { formatTableLabel } from "@renderer/lib/format-table-name";
import { useOrdersStore, type PosContext, type StagedLineItem } from "@renderer/stores/orders-store";
import { useSettingsStore } from "@renderer/stores/settings-store";
import { useToast } from "@renderer/hooks/useToast";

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
    table_id: number | null;
    customer_name: string | null;
    customer_phone: string | null;
  };
  table: { id: number; name: string; seats: number } | null;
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

const lineTotalPaise = (
  variantPrice: number,
  mods: { price_snapshot: number; quantity: number }[],
  qty: number
): number => {
  let modSum = 0;
  for (const m of mods) {
    modSum += m.price_snapshot * m.quantity;
  }
  return (variantPrice + modSum) * qty;
};

export const AddToListModal = ({
  open,
  onClose,
  posContext,
  token,
  canSendKot,
  onKotSuccess,
}: {
  open: boolean;
  onClose: () => void;
  posContext: PosContext;
  token: string | null;
  canSendKot: boolean;
  onKotSuccess: () => void;
}): JSX.Element => {
  const currencySymbol = useSettingsStore((s) => s.outlet.currencySymbol ?? "₹");
  const timezone = useSettingsStore((s) => s.outlet.timezone ?? undefined);
  const { showSuccess, showError } = useToast();
  const setPosContext = useOrdersStore((s) => s.setPosContext);
  const staged = useOrdersStore((s) => s.stagedByOrderId[posContext.orderId] ?? []);
  const removeStagedItem = useOrdersStore((s) => s.removeStagedItem);
  const updateStagedQty = useOrdersStore((s) => s.updateStagedItemQuantity);
  const updateStagedNote = useOrdersStore((s) => s.updateStagedItemNote);
  const clearStagedAndSentItems = useOrdersStore((s) => s.clearStagedAndSentItems);
  const setSentItemsSnapshot = useOrdersStore((s) => s.setSentItemsSnapshot);

  const [detail, setDetail] = useState<OrderDetailResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [sending, setSending] = useState(false);
  const [splitLines, setSplitLines] = useState<SplitLine[]>([]);
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);
  const [cancelItem, setCancelItem] = useState<DbOrderItem | null>(null);
  const [clock, setClock] = useState(() => new Date());

  const orderId = posContext.orderId;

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
    if (open) {
      void loadDetail();
      setSplitLines([]);
      setConfirmRemove(null);
    }
  }, [open, loadDetail]);

  useEffect(() => {
    if (!open) {
      return;
    }
    const id = window.setInterval(() => setClock(new Date()), 1000);
    return () => window.clearInterval(id);
  }, [open]);

  const headerTitle = useMemo(() => {
    if (posContext.orderType === "DINE_IN") {
      return formatTableLabel(posContext.tableName);
    }
    if (posContext.orderType === "DELIVERY") {
      return posContext.customerName?.trim() || "Delivery Order";
    }
    return posContext.customerName?.trim() || "Takeaway Order";
  }, [posContext]);

  const timeLine = useMemo(() => {
    try {
      return new Intl.DateTimeFormat(undefined, {
        timeZone: timezone,
        dateStyle: "medium",
        timeStyle: "short",
      }).format(clock);
    } catch {
      return clock.toLocaleString();
    }
  }, [clock, timezone]);

  const dbSent = useMemo(
    () => (detail?.order_items ?? []).filter((i) => i.kot_sent_at && !i.is_cancelled),
    [detail]
  );
  const dbPending = useMemo(
    () => (detail?.order_items ?? []).filter((i) => !i.kot_sent_at && !i.is_cancelled),
    [detail]
  );

  const subtotalPaise = useMemo(() => {
    let t = 0;
    for (const i of dbSent) {
      t += lineTotalPaise(
        i.price_snapshot,
        i.modifiers.map((m) => ({ price_snapshot: m.price_snapshot, quantity: m.quantity })),
        i.quantity
      );
    }
    for (const i of dbPending) {
      t += lineTotalPaise(
        i.price_snapshot,
        i.modifiers.map((m) => ({ price_snapshot: m.price_snapshot, quantity: m.quantity })),
        i.quantity
      );
    }
    for (const s of staged) {
      t += lineTotalPaise(
        s.price_snapshot,
        s.modifiers.map((m) => ({ price_snapshot: m.price_snapshot, quantity: m.quantity })),
        s.quantity
      );
    }
    for (const sp of splitLines) {
      t += lineTotalPaise(
        sp.price_snapshot,
        sp.modifiers.map((m) => ({ price_snapshot: m.price_snapshot, quantity: m.quantity })),
        sp.quantity
      );
    }
    return t;
  }, [dbSent, dbPending, staged, splitLines]);

  const hasNewUnsent = dbPending.length > 0 || staged.length > 0 || splitLines.length > 0;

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

  const persistNoteDb = async (item: DbOrderItem, notes: string): Promise<void> => {
    if (!token) {
      return;
    }
    try {
      await apiPut(`/api/orders/${orderId}/items/${item.id}`, { notes: notes.trim() || null }, token);
      await loadDetail();
    } catch (e) {
      showError(e instanceof ApiError ? e.message : "Could not save note.");
    }
  };

  const sendKot = async (): Promise<void> => {
    if (!token || !hasNewUnsent) {
      return;
    }
    setSending(true);
    const postLines: {
      variant_id: number;
      quantity: number;
      notes: string | null;
      modifiers: { modifier_id: number; quantity: number }[];
    }[] = [];

    for (const s of staged) {
      postLines.push({
        variant_id: s.variant_id,
        quantity: s.quantity,
        notes: s.notes.trim() || null,
        modifiers: s.modifiers.map((m) => ({ modifier_id: m.modifier_id, quantity: m.quantity })),
      });
    }
    for (const sp of splitLines) {
      postLines.push({
        variant_id: sp.variant_id,
        quantity: sp.quantity,
        notes: sp.notes.trim() || null,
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
      clearStagedAndSentItems(orderId);
      setPosContext(null);
      onClose();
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

  const confirmCancelSent = async (): Promise<void> => {
    if (!token || !cancelItem) {
      return;
    }
    try {
      await apiDelete(`/api/orders/${orderId}/items/${cancelItem.id}`, token);
      showSuccess("Item cancelled.");
      setCancelItem(null);
      await loadDetail();
    } catch (e) {
      showError(e instanceof ApiError ? e.message : "Could not cancel item.");
    }
  };

  return (
    <>
      <Dialog.Root open={open} onOpenChange={(o) => !o && onClose()}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-[70] bg-bg-modal/70" />
          <Dialog.Content className="fixed left-1/2 top-1/2 z-[80] flex h-[85vh] w-full max-w-2xl -translate-x-1/2 -translate-y-1/2 flex-col rounded-xl border border-bg-modal bg-bg-modal shadow-xl focus:outline-none">
            <Dialog.Title className="sr-only">Add to List</Dialog.Title>
            <Dialog.Description className="sr-only">Review staged items and send to kitchen.</Dialog.Description>
            <header className="flex shrink-0 items-start justify-between gap-4 border-b border-bg-modal px-4 py-3">
              <div>
                <h2 className="text-xl font-bold text-fg-white">{headerTitle}</h2>
                <p className="text-sm text-fg-muted">{timeLine}</p>
              </div>
              <Button type="button" variant="ghost" size="icon" className="shrink-0 text-fg-yellow" aria-label="Close" onClick={onClose}>
                <X className="h-5 w-5" />
              </Button>
            </header>
            <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
              {loading || !detail ? (
                <p className="text-fg-muted">Loading…</p>
              ) : (
                <div className="space-y-4">
                  {dbSent.map((row) => (
                    <div key={`sent-${row.id}`} className="flex gap-3 rounded-lg border border-bg-modal/80 bg-bg-card/40 p-3">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div>
                            <p className="font-bold text-fg-white">{row.item_name_snapshot}</p>
                            <p className="text-sm text-fg-muted">({row.variant_name_snapshot})</p>
                          </div>
                          <div className="flex flex-col items-end gap-1">
                            <span className="rounded bg-fg-green/20 px-2 py-0.5 text-xs font-medium text-fg-green">Sent to Kitchen</span>
                            <span className="text-sm text-fg-white">x{row.quantity}</span>
                          </div>
                        </div>
                        <div className="mt-1 text-xs text-fg-muted">
                          {row.modifiers.map((m) => (
                            <div key={m.modifier_id}>
                              {m.modifier_name_snapshot}
                              {m.price_snapshot === 0 ? "" : ` · ${formatMoney(currencySymbol, m.price_snapshot)}`} x{m.quantity}
                            </div>
                          ))}
                        </div>
                        <Input
                          key={`db-note-${row.id}-${row.notes ?? ""}`}
                          placeholder="Add kitchen note…"
                          defaultValue={row.notes ?? ""}
                          className="mt-2 h-8 text-sm"
                          onBlur={(e) => void persistNoteDb(row, e.target.value)}
                        />
                        <div className="mt-2 flex items-center justify-between gap-2">
                          <p className="text-sm font-medium text-fg-white">
                            {formatMoney(
                              currencySymbol,
                              lineTotalPaise(
                                row.price_snapshot,
                                row.modifiers.map((m) => ({ price_snapshot: m.price_snapshot, quantity: m.quantity })),
                                row.quantity
                              )
                            )}
                          </p>
                          <div className="flex items-center gap-2">
                            <Button type="button" size="sm" variant="secondary" onClick={() => bumpSent(row)}>
                              + Add more
                            </Button>
                            <Button type="button" size="sm" variant="ghost" className="text-fg-muted" onClick={() => setCancelItem(row)}>
                              Cancel item…
                            </Button>
                          </div>
                        </div>
                      </div>
                    </div>
                  ))}

                  {dbPending.map((row) => (
                    <div key={`pend-${row.id}`} className="rounded-lg border border-amber-500/40 bg-bg-card/40 p-3">
                      <p className="text-xs text-amber-400">Waiting for kitchen (retry send)</p>
                      <p className="font-bold text-fg-white">{row.item_name_snapshot}</p>
                      <p className="text-sm text-fg-muted">x{row.quantity}</p>
                    </div>
                  ))}

                  {splitLines.map((sp) => (
                    <div key={sp.localId} className="flex gap-3 rounded-lg border border-bg-modal bg-bg-card p-3">
                      <div className="min-w-0 flex-1">
                        <p className="font-bold text-fg-white">{sp.item_name}</p>
                        <p className="text-sm text-fg-muted">({sp.variant_name})</p>
                        <div className="mt-2 flex items-center gap-2">
                          <Button
                            type="button"
                            size="icon"
                            variant="secondary"
                            className="h-8 w-8"
                            onClick={() =>
                              setSplitLines((prev) =>
                                prev.map((x) => (x.localId === sp.localId ? { ...x, quantity: Math.max(1, x.quantity - 1) } : x))
                              )
                            }
                          >
                            −
                          </Button>
                          <span className="w-6 text-center text-fg-white">{sp.quantity}</span>
                          <Button
                            type="button"
                            size="icon"
                            variant="secondary"
                            className="h-8 w-8"
                            onClick={() =>
                              setSplitLines((prev) =>
                                prev.map((x) => (x.localId === sp.localId ? { ...x, quantity: x.quantity + 1 } : x))
                              )
                            }
                          >
                            +
                          </Button>
                        </div>
                        <Input
                          placeholder="Add kitchen note…"
                          value={sp.notes}
                          className="mt-2 h-8 text-sm"
                          onChange={(e) =>
                            setSplitLines((prev) =>
                              prev.map((x) => (x.localId === sp.localId ? { ...x, notes: e.target.value } : x))
                            )
                          }
                        />
                        <p className="mt-2 text-sm text-fg-white">
                          {formatMoney(
                            currencySymbol,
                            lineTotalPaise(
                              sp.price_snapshot,
                              sp.modifiers.map((m) => ({ price_snapshot: m.price_snapshot, quantity: m.quantity })),
                              sp.quantity
                            )
                          )}
                        </p>
                      </div>
                      <Button type="button" variant="ghost" size="icon" className="text-fg-muted" onClick={() => setSplitLines((p) => p.filter((x) => x.localId !== sp.localId))}>
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </div>
                  ))}

                  {staged.map((row) => (
                    <StagedRowEditor
                      key={row.local_key}
                      row={row}
                      currencySymbol={currencySymbol}
                      confirmRemove={confirmRemove === row.local_key}
                      onToggleConfirmRemove={() => setConfirmRemove(confirmRemove === row.local_key ? null : row.local_key)}
                      onRemove={() => {
                        removeStagedItem(orderId, row.local_key);
                        setConfirmRemove(null);
                      }}
                      onQtyMinus={() => updateStagedQty(orderId, row.local_key, Math.max(1, row.quantity - 1))}
                      onQtyPlus={() => updateStagedQty(orderId, row.local_key, row.quantity + 1)}
                      onNoteChange={(notes) => updateStagedNote(orderId, row.local_key, notes)}
                    />
                  ))}
                </div>
              )}
            </div>
            <div className="shrink-0 border-t border-bg-modal px-4 py-3">
              <p className="text-fg-white">
                Subtotal: {formatMoney(currencySymbol, subtotalPaise)}
              </p>
              <p className="mt-1 text-xs text-fg-muted">Final total including tax and discounts will be calculated at billing.</p>
            </div>
            <div className="shrink-0 space-y-2 px-4 pb-4">
              {!canSendKot ? (
                <p className="text-center text-xs text-fg-muted">You don&apos;t have permission to send orders to the kitchen.</p>
              ) : null}
              <span
                title={
                  !canSendKot
                    ? "Permission required."
                    : !hasNewUnsent
                      ? "Nothing to send. Add items from the menu, or retry pending lines."
                      : undefined
                }
                className="block w-full"
              >
                <Button
                  type="button"
                  disabled={!canSendKot || !hasNewUnsent || sending || loading}
                  className="w-full bg-accent text-bg-page hover:brightness-110 disabled:opacity-50"
                  onClick={() => void sendKot()}
                >
                  {sending ? "Sending…" : "Send to Kitchen"}
                </Button>
              </span>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      <ConfirmationModal
        open={cancelItem !== null}
        title="Cancel Item"
        description="This will send a cancellation notice to the kitchen. The item will be removed from this order."
        destructive
        onCancel={() => setCancelItem(null)}
        onConfirm={() => void confirmCancelSent()}
      />
    </>
  );
};

function StagedRowEditor({
  row,
  currencySymbol,
  confirmRemove,
  onToggleConfirmRemove,
  onRemove,
  onQtyMinus,
  onQtyPlus,
  onNoteChange,
}: {
  row: StagedLineItem;
  currencySymbol: string;
  confirmRemove: boolean;
  onToggleConfirmRemove: () => void;
  onRemove: () => void;
  onQtyMinus: () => void;
  onQtyPlus: () => void;
  onNoteChange: (notes: string) => void;
}): JSX.Element {
  const total = lineTotalPaise(
    row.price_snapshot,
    row.modifiers.map((m) => ({ price_snapshot: m.price_snapshot, quantity: m.quantity })),
    row.quantity
  );
  return (
    <div className="flex gap-3 rounded-lg border border-bg-modal bg-bg-card p-3">
      <div className="min-w-0 flex-1">
        <p className="font-bold text-fg-white">{row.item_name}</p>
        <p className="text-sm text-fg-muted">({row.variant_name})</p>
        <div className="mt-1 text-xs text-fg-muted">
          {row.modifiers.map((m) => (
            <div key={m.modifier_id}>
              {m.modifier_name}
              {m.price_snapshot === 0 ? "" : ` · ${formatMoney(currencySymbol, m.price_snapshot)}`} x{m.quantity}
            </div>
          ))}
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <Button type="button" size="icon" variant="secondary" className="h-8 w-8" onClick={onQtyMinus}>
            −
          </Button>
          <span className="w-6 text-center text-fg-white">{row.quantity}</span>
          <Button type="button" size="icon" variant="secondary" className="h-8 w-8" onClick={onQtyPlus}>
            +
          </Button>
        </div>
        <Input
          placeholder="Add kitchen note…"
          value={row.notes}
          className="mt-2 h-8 text-sm"
          onChange={(e) => onNoteChange(e.target.value)}
        />
        <p className="mt-2 text-sm font-medium text-fg-white">{formatMoney(currencySymbol, total)}</p>
        {confirmRemove ? (
          <div className="mt-2 flex flex-wrap items-center gap-2 text-sm text-fg-muted">
            <span>Are you sure? Remove</span>
            <Button type="button" size="sm" className="bg-fg-red text-white hover:brightness-110" onClick={onRemove}>
              Remove
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={onToggleConfirmRemove}>
              Cancel
            </Button>
          </div>
        ) : (
          <Button type="button" variant="ghost" size="icon" className="mt-1 text-fg-muted" aria-label="Remove line" onClick={onToggleConfirmRemove}>
            <Trash2 className="h-4 w-4" />
          </Button>
        )}
      </div>
    </div>
  );
}
