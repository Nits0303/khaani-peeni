import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { ArrowLeft, MoreVertical } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import { ConfirmationModal } from "@renderer/components/modals/ConfirmationModal";
import { Input } from "@renderer/components/ui/input";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@renderer/components/ui/dropdown-menu";
import { ApiError, apiGet, apiPost, apiPut } from "@renderer/lib/api";
import { useAuthStore } from "@renderer/stores/auth-store";
import { formatMoney } from "@renderer/lib/format-money";
import { orderStatusBadge } from "@renderer/lib/order-status-badge";
import { formatRunningElapsed } from "@renderer/pages/orders/elapsed-format";
import { useOrdersStore, type StagedLineItem } from "@renderer/stores/orders-store";

interface DbMod {
  modifier_id: number;
  modifier_name_snapshot: string;
  price_snapshot: number;
  quantity: number;
}

interface DbItem {
  id: number;
  variant_id: number;
  item_name_snapshot: string;
  variant_name_snapshot: string;
  price_snapshot: number;
  quantity: number;
  notes: string | null;
  kot_sent_at: string | null;
  is_cancelled: boolean;
  modifiers: DbMod[];
}

interface KotBatchMeta {
  id: number;
  sent_at: string;
  is_cancellation?: boolean;
  order_item_ids: number[];
}

interface TimelineRow {
  type: string;
  at: string;
  title: string;
  detail: string | null;
}

interface OrderDetailResponse {
  order: {
    id: number;
    order_type: string;
    status: string;
    created_at: string;
    completed_at: string | null;
    cancelled_at: string | null;
    cancel_reason: string | null;
    created_by_name: string | null;
    cancelled_by_name: string | null;
    customer_name: string | null;
    customer_phone: string | null;
    token_number: number | null;
  };
  table: { id: number; name: string; seats: number } | null;
  order_items: DbItem[];
  kot_batches: KotBatchMeta[];
  receipt: { id: number; receipt_number: string; billed_at: string; total_amount: number } | null;
  timeline?: TimelineRow[];
}

const lineTotalPaise = (price: number, mods: DbMod[], qty: number): number => {
  let m = 0;
  for (const x of mods) {
    m += x.price_snapshot * x.quantity;
  }
  return (price + m) * qty;
};

const stagedLinePaise = (line: StagedLineItem): number => {
  let m = 0;
  for (const x of line.modifiers) {
    m += x.price_snapshot * x.quantity;
  }
  return (line.price_snapshot + m) * line.quantity;
};

const formatTs = (iso: string, timezone: string | undefined): string => {
  try {
    return new Intl.DateTimeFormat(undefined, {
      timeZone: timezone,
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    }).format(new Date(iso));
  } catch {
    return new Date(iso).toLocaleString();
  }
};

export const OrderDetailPanel = ({
  orderId,
  mode,
  token,
  currencySymbol,
  timezone,
  nowMs,
  canMarkComplete,
  canCancel,
  canGenerateBill,
  onBack,
  onAddItems,
  onUpdated,
  showSuccess,
  showError,
}: {
  orderId: number;
  mode: "active" | "history";
  token: string | null;
  currencySymbol: string;
  timezone: string | undefined;
  nowMs: number;
  canMarkComplete: boolean;
  canCancel: boolean;
  canGenerateBill: boolean;
  onBack: () => void;
  onAddItems?: () => void;
  onUpdated?: () => void;
  showSuccess: (msg: string) => void;
  showError: (msg: string) => void;
}): JSX.Element => {
  const navigate = useNavigate();
  const accessOrders = useAuthStore((s) => s.permissions.includes("ACCESS_ORDERS"));
  const stagedCount = useOrdersStore((s) => s.stagedCount(orderId));
  const stagedLines = useOrdersStore((s) => (mode === "active" ? s.stagedByOrderId[orderId] : undefined));
  const [data, setData] = useState<OrderDetailResponse | null>(null);
  const [cookedFloorNotified, setCookedFloorNotified] = useState(false);
  const [loading, setLoading] = useState(true);
  const [markOpen, setMarkOpen] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelReason, setCancelReason] = useState("");

  const load = useCallback(async (): Promise<void> => {
    if (!token) {
      return;
    }
    setLoading(true);
    try {
      const d = await apiGet<OrderDetailResponse>(`/api/orders/${orderId}`, token);
      setData(d);
    } catch (e) {
      showError(e instanceof ApiError ? e.message : "Could not load order.");
    } finally {
      setLoading(false);
    }
  }, [orderId, token, showError]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    setCookedFloorNotified(false);
  }, [orderId]);

  const subtotalPaise = useMemo(() => {
    const staged = mode === "active" ? (stagedLines ?? []) : [];
    if (!data) {
      return staged.reduce((acc, l) => acc + stagedLinePaise(l), 0);
    }
    let t = 0;
    for (const it of data.order_items) {
      if (it.is_cancelled) {
        continue;
      }
      t += lineTotalPaise(it.price_snapshot, it.modifiers, it.quantity);
    }
    for (const l of staged) {
      t += stagedLinePaise(l);
    }
    return t;
  }, [data, mode, stagedLines]);

  const hasBillableItems = useMemo(() => {
    if (!data) {
      return false;
    }
    return data.order_items.some((it) => !it.is_cancelled);
  }, [data]);

  const headerRef = useMemo(() => {
    if (!data) {
      return "";
    }
    const o = data.order;
    if (o.order_type === "DINE_IN") {
      return data.table?.name ? `Table ${data.table.name}` : "Dine-in";
    }
    if (o.order_type === "DELIVERY") {
      return o.customer_name?.trim() || "Delivery";
    }
    return o.customer_name?.trim() || (o.token_number != null ? `Token #${o.token_number}` : "Takeaway");
  }, [data]);

  const batchesSorted = useMemo(() => {
    if (!data) {
      return [];
    }
    return [...data.kot_batches].sort((a, b) => a.sent_at.localeCompare(b.sent_at));
  }, [data]);

  const itemsByBatch = useMemo(() => {
    if (!data) {
      return { grouped: [] as { batch: KotBatchMeta; items: DbItem[] }[], unbatched: [] as DbItem[] };
    }
    const used = new Set<number>();
    const grouped = batchesSorted.map((batch) => {
      const items: DbItem[] = [];
      for (const oid of batch.order_item_ids) {
        const it = data.order_items.find((x) => x.id === oid);
        if (it) {
          items.push(it);
          used.add(it.id);
        }
      }
      return { batch, items };
    });
    const unbatched = data.order_items.filter((it) => !used.has(it.id));
    return { grouped, unbatched };
  }, [data, batchesSorted]);

  const doMarkInProcess = async (): Promise<void> => {
    if (!token) {
      return;
    }
    try {
      await apiPut(`/api/orders/${orderId}/status`, { status: "IN_PROCESS" }, token);
      showSuccess("Marked in process.");
      await load();
      onUpdated?.();
    } catch (e) {
      showError(e instanceof ApiError ? e.message : "Could not update order.");
    }
  };

  const doCookedNotifyFloor = async (): Promise<void> => {
    if (!token) {
      return;
    }
    try {
      await apiPost<{ ok: boolean }>(`/api/orders/${orderId}/food-ready`, {}, token);
      showSuccess("Floor notified — food is cooked and ready at the pass.");
      setCookedFloorNotified(true);
    } catch (e) {
      showError(e instanceof ApiError ? e.message : "Could not notify floor.");
    }
  };

  const doMarkComplete = async (): Promise<void> => {
    if (!token) {
      return;
    }
    try {
      await apiPut(`/api/orders/${orderId}/status`, { status: "COMPLETED" }, token);
      showSuccess("Order marked as complete. Proceed to billing when ready.");
      setMarkOpen(false);
      await load();
      onUpdated?.();
    } catch (e) {
      showError(e instanceof ApiError ? e.message : "Could not update order.");
    }
  };

  const doCancel = async (): Promise<void> => {
    if (!token) {
      return;
    }
    try {
      await apiPost(`/api/orders/${orderId}/cancel`, { reason: cancelReason.trim() || undefined }, token);
      showSuccess("Order cancelled.");
      setCancelOpen(false);
      setCancelReason("");
      onUpdated?.();
      onBack();
    } catch (e) {
      showError(e instanceof ApiError ? e.message : "Could not cancel order.");
    }
  };

  if (loading || !data) {
    return (
      <div className="flex flex-1 items-center justify-center text-fg-muted">{loading ? "Loading…" : "Order not found."}</div>
    );
  }

  const o = data.order;
  const sb = orderStatusBadge(o.status);
  const readOnly = mode === "history";

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-bg-modal bg-bg-page">
      <header className="flex shrink-0 items-start justify-between gap-3 border-b border-bg-modal bg-bg-card px-4 py-3">
        <div className="flex min-w-0 items-start gap-3">
          <Button type="button" variant="ghost" size="icon" className="shrink-0 text-fg-yellow" aria-label="Back" onClick={onBack}>
            <ArrowLeft className="h-5 w-5" />
          </Button>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-lg font-semibold text-fg-white">{headerRef}</h1>
              <span className={`rounded px-2 py-0.5 text-xs font-medium ${sb.className}`}>{sb.label}</span>
            </div>
            <p className="mt-1 text-sm text-accent">{formatRunningElapsed(o.created_at, nowMs)}</p>
            {readOnly ? <p className="mt-1 text-xs uppercase tracking-wide text-fg-muted">Read only</p> : null}
          </div>
        </div>
        {!readOnly && canCancel ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button type="button" variant="ghost" size="icon" className="text-fg-muted" aria-label="Order actions">
                <MoreVertical className="h-5 w-5" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="border-bg-modal bg-bg-card">
              <DropdownMenuItem className="text-fg-white focus:bg-bg-modal" onClick={() => setCancelOpen(true)}>
                Cancel Order…
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
        {readOnly && data.timeline && data.timeline.length > 0 ? (
          <section className="mb-6">
            <h2 className="mb-2 text-sm font-semibold text-fg-white">Timeline</h2>
            <ul className="space-y-2 border-l-2 border-bg-modal pl-4">
              {data.timeline.map((ev, i) => (
                <li key={`${ev.type}-${ev.at}-${i}`} className="text-sm">
                  <p className="text-fg-muted">{formatTs(ev.at, timezone)}</p>
                  <p className="text-fg-white">{ev.title}</p>
                  {ev.detail ? <p className="text-xs text-fg-muted">{ev.detail}</p> : null}
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        {readOnly ? (
          <section className="mb-6 grid gap-2 text-sm">
            <p className="text-fg-muted">
              <span className="text-fg-white">Order ID:</span> #{o.id}
            </p>
            <p className="text-fg-muted">
              <span className="text-fg-white">Created:</span> {formatTs(o.created_at, timezone)}
            </p>
            {o.completed_at ? (
              <p className="text-fg-muted">
                <span className="text-fg-white">Completed:</span> {formatTs(o.completed_at, timezone)}
              </p>
            ) : null}
            {o.cancelled_at ? (
              <p className="text-fg-muted">
                <span className="text-fg-white">Cancelled:</span> {formatTs(o.cancelled_at, timezone)}
                {o.cancel_reason ? ` — ${o.cancel_reason}` : ""}
              </p>
            ) : null}
            <p className="text-fg-muted">
              <span className="text-fg-white">Created by:</span> {o.created_by_name ?? "—"}
            </p>
            {o.cancelled_by_name ? (
              <p className="text-fg-muted">
                <span className="text-fg-white">Cancelled by:</span> {o.cancelled_by_name}
              </p>
            ) : null}
          </section>
        ) : null}

        <h2 className="mb-3 text-sm font-semibold text-fg-white">Items</h2>
        <div className="space-y-6">
          {mode === "active" && (stagedLines?.length ?? 0) > 0 ? (
            <div>
              <p className="mb-2 text-xs font-medium text-fg-yellow">On this order — not sent to kitchen yet</p>
              <ul className="space-y-3">
                {(stagedLines ?? []).map((line) => (
                  <li key={line.local_key} className="rounded-lg border border-fg-yellow/25 bg-bg-card/40 p-3">
                    <div className="flex flex-wrap justify-between gap-2">
                      <div>
                        <p className="font-medium text-fg-white">
                          {line.item_name} ({line.variant_name}) ×{line.quantity}
                        </p>
                        {line.modifiers.map((m) => (
                          <p key={m.modifier_id} className="text-xs text-fg-muted">
                            {m.modifier_name} ×{m.quantity}
                            {m.price_snapshot ? ` · ${formatMoney(currencySymbol, m.price_snapshot)}` : ""}
                          </p>
                        ))}
                        {line.notes ? <p className="mt-1 text-xs text-fg-muted">Note: {line.notes}</p> : null}
                      </div>
                      <p className="text-sm text-fg-white">{formatMoney(currencySymbol, stagedLinePaise(line))}</p>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {itemsByBatch.grouped.map(({ batch, items }, bi) => (
            <div key={batch.id}>
              <p className="mb-2 text-xs text-fg-muted">
                KOT #{bi + 1} — Sent at {formatTs(batch.sent_at, timezone)}
                {batch.is_cancellation ? <span className="ml-2 text-red-400">(Cancellation)</span> : null}
              </p>
              <ul className="space-y-3">
                {items.map((it) => (
                  <li key={it.id} className={`rounded-lg border border-bg-modal/60 bg-bg-card/40 p-3 ${it.is_cancelled ? "opacity-70" : ""}`}>
                    <div className="flex flex-wrap justify-between gap-2">
                      <div>
                        <p className={`font-medium text-fg-white ${it.is_cancelled ? "line-through" : ""}`}>
                          {it.item_name_snapshot} ({it.variant_name_snapshot}) ×{it.quantity}
                        </p>
                        {it.is_cancelled ? <span className="text-xs font-semibold uppercase text-red-400">Cancelled</span> : null}
                        {it.modifiers.map((m) => (
                          <p key={m.modifier_id} className={`text-xs text-fg-muted ${it.is_cancelled ? "line-through" : ""}`}>
                            {m.modifier_name_snapshot} ×{m.quantity}
                            {m.price_snapshot ? ` · ${formatMoney(currencySymbol, m.price_snapshot)}` : ""}
                          </p>
                        ))}
                        {it.notes ? <p className="mt-1 text-xs text-fg-muted">Note: {it.notes}</p> : null}
                      </div>
                      <p className={`text-sm text-fg-white ${it.is_cancelled ? "line-through" : ""}`}>
                        {formatMoney(currencySymbol, lineTotalPaise(it.price_snapshot, it.modifiers, it.quantity))}
                      </p>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          ))}
          {itemsByBatch.unbatched.length > 0 ? (
            <div>
              <p className="mb-2 text-xs text-fg-muted">Not yet sent on a KOT batch</p>
              <ul className="space-y-3">
                {itemsByBatch.unbatched.map((it) => (
                  <li key={it.id} className={`rounded-lg border border-bg-modal/60 bg-bg-card/40 p-3 ${it.is_cancelled ? "opacity-70" : ""}`}>
                    <div className="flex flex-wrap justify-between gap-2">
                      <div>
                        <p className={`font-medium text-fg-white ${it.is_cancelled ? "line-through" : ""}`}>
                          {it.item_name_snapshot} ({it.variant_name_snapshot}) ×{it.quantity}
                        </p>
                        {it.is_cancelled ? <span className="text-xs font-semibold uppercase text-red-400">Cancelled</span> : null}
                      </div>
                      <p className="text-sm text-fg-white">{formatMoney(currencySymbol, lineTotalPaise(it.price_snapshot, it.modifiers, it.quantity))}</p>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>

        <p className="mt-6 text-fg-white">
          Subtotal: {formatMoney(currencySymbol, subtotalPaise)}
        </p>

        {readOnly && data.receipt ? (
          <button
            type="button"
            className="mt-4 text-sm font-medium text-accent hover:underline"
            onClick={() => navigate(`/receipts?receipt_id=${data.receipt!.id}`)}
          >
            View Receipt →
          </button>
        ) : null}
      </div>

      {!readOnly ? (
        <footer className="shrink-0 border-t border-bg-modal bg-bg-card px-4 py-3">
          <div className="flex flex-wrap gap-2">
            {onAddItems ? (
              <Button type="button" variant="secondary" onClick={onAddItems}>
                Add More Items
              </Button>
            ) : null}
            {accessOrders && o.status === "PENDING" ? (
              <Button
                type="button"
                className="bg-accent text-bg-page hover:brightness-110"
                onClick={() => void doMarkInProcess()}
              >
                Mark in process
              </Button>
            ) : null}
            {accessOrders && o.status === "IN_PROCESS" ? (
              <Button
                type="button"
                variant="secondary"
                disabled={cookedFloorNotified}
                onClick={() => void doCookedNotifyFloor()}
              >
                {cookedFloorNotified ? "Floor notified ✓" : "Cooked — notify floor"}
              </Button>
            ) : null}
            {(o.status === "PENDING" || o.status === "IN_PROCESS") && canMarkComplete ? (
              <Button type="button" className="bg-accent text-bg-page hover:brightness-110" onClick={() => setMarkOpen(true)}>
                Mark Complete
              </Button>
            ) : null}
            {o.status === "COMPLETED" && canGenerateBill && hasBillableItems && !data.receipt ? (
              <Button type="button" className="bg-accent text-bg-page hover:brightness-110" onClick={() => navigate(`/orders/billing/${orderId}`)}>
                Generate Bill
              </Button>
            ) : null}
          </div>
        </footer>
      ) : null}

      <ConfirmationModal
        open={markOpen}
        title="Mark Order Complete"
        description="This will mark the order as completed and ready for billing. The table will not be released until a bill is generated."
        onCancel={() => setMarkOpen(false)}
        onConfirm={() => {
          if (stagedCount > 0) {
            showError("You have unsent items. Please send them to the kitchen or remove them before marking the order complete.");
            return;
          }
          void doMarkComplete();
        }}
      />

      <ConfirmationModal
        open={cancelOpen}
        title="Cancel Order"
        description="This order and all its items will be cancelled. If this order has been sent to the kitchen, the kitchen will be notified of the cancellation. This action cannot be undone."
        destructive
        extra={
          <Input
            placeholder="Reason for cancellation (optional)"
            value={cancelReason}
            onChange={(e) => setCancelReason(e.target.value)}
            className="bg-bg-page"
          />
        }
        onCancel={() => {
          setCancelOpen(false);
          setCancelReason("");
        }}
        onConfirm={() => void doCancel()}
      />
    </div>
  );
};
