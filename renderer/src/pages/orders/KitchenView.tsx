import { useCallback, useEffect, useMemo, useState } from "react";
import { ChefHat } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import { useToast } from "@renderer/hooks/useToast";
import { ApiError, apiGet, apiPost, apiPut } from "@renderer/lib/api";
import { formatRunningElapsed } from "@renderer/pages/orders/elapsed-format";
import { registerAsKitchenDisplay, subscribeRealtimeEvent, subscribeSocketConnect } from "@renderer/lib/realtime";
import { useAuthStore } from "@renderer/stores/auth-store";
import { useOrdersStore } from "@renderer/stores/orders-store";
import { useSettingsStore } from "@renderer/stores/settings-store";
import { kotBatchHasActionableKitchenLines } from "@shared/kot-kitchen-visibility";

export interface KotBatchPayload {
  id: number;
  order_id: number;
  kot_number: number;
  kot_event_id?: string | null;
  is_cancellation?: boolean;
  sent_at: string;
  sent_by: number;
  order_type: string;
  order_status: string;
  table_id: number | null;
  table_name: string | null;
  customer_name: string | null;
  customer_phone: string | null;
  token_number: number | null;
  items: {
    order_item_id?: number;
    quantity: number;
    item_name: string;
    variant_name: string;
    kitchen_note: string | null;
    is_cancelled_line?: boolean;
    /** Set when this specific line has been marked "Cooked" by the kitchen (sticky). */
    food_ready_notified_at?: string | null;
    modifiers: { name: string; quantity: number }[];
  }[];
}

interface KotApiResponse {
  kot_batches: KotBatchPayload[];
}

const kotAgeBorderClass = (sentAtIso: string, nowMs: number): string => {
  const sec = Math.max(0, (nowMs - new Date(sentAtIso).getTime()) / 1000);
  if (sec < 300) {
    return "border-t-fg-green";
  }
  if (sec < 900) {
    return "border-t-fg-yellow";
  }
  return "border-t-red-500";
};

const orderTypeBadgeClass = (t: string): string => {
  if (t === "DINE_IN") {
    return "bg-fg-green/20 text-fg-green";
  }
  if (t === "TAKEAWAY") {
    return "bg-blue-500/20 text-blue-300";
  }
  if (t === "DELIVERY") {
    return "bg-fg-yellow/20 text-fg-yellow";
  }
  return "bg-bg-modal text-fg-muted";
};

const formatOrderType = (t: string): string => t.replace(/_/g, " ");

export const KitchenView = ({ nowMs }: { nowMs: number }): JSX.Element => {
  const token = useAuthStore((s) => s.token);
  const timezone = useSettingsStore((s) => s.outlet.timezone ?? "UTC");
  const { showSuccess, showError } = useToast();
  const [batches, setBatches] = useState<KotBatchPayload[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [clock, setClock] = useState(() => new Date());
  /** Order-item ids the kitchen has just marked as cooked in this session (optimistic; the
   *  authoritative truth is `food_ready_notified_at` returned by the server on each line). */
  const [optimisticCookedItemIds, setOptimisticCookedItemIds] = useState<Record<number, true>>({});

  const load = useCallback(async (opts?: { showLoading?: boolean }): Promise<void> => {
    if (!token) {
      return;
    }
    const showLoading = opts?.showLoading !== false;
    if (showLoading) {
      setLoading(true);
    }
    try {
      const data = await apiGet<KotApiResponse>("/api/orders?include_kot_batches=1", token);
      const list = (data.kot_batches ?? []).filter((b) => kotBatchHasActionableKitchenLines(b.items));
      useOrdersStore.getState().seedKotEventIdsFromList(list.map((b) => b.kot_event_id));
      setBatches(list);
      setError(null);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not load kitchen display.");
    } finally {
      if (showLoading) {
        setLoading(false);
      }
    }
  }, [token]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!token) {
      return;
    }
    return registerAsKitchenDisplay();
  }, [token]);

  /** Sprint 18 — after Socket reconnect, pull QUEUED/FAILED batches; server marks them DELIVERED. */
  useEffect(() => {
    if (!token) {
      return;
    }
    const pullQueued = (): void => {
      void (async () => {
        try {
          await apiGet<KotApiResponse>("/api/orders?include_kot_batches=1&kot_status=QUEUED", token);
        } catch {
          /* ignore */
        }
        void load({ showLoading: false });
      })();
    };
    return subscribeSocketConnect(pullQueued);
  }, [token, load]);

  useEffect(() => {
    const off = subscribeRealtimeEvent("KOT_SENT", (raw) => {
      const o = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : null;
      const batch = o?.batch as KotBatchPayload | undefined;
      if (!batch || typeof batch.id !== "number") {
        return;
      }
      const eventId = typeof batch.kot_event_id === "string" && batch.kot_event_id.length > 0 ? batch.kot_event_id : null;
      const st = useOrdersStore.getState();
      if (eventId && st.hasKotEventId(eventId)) {
        return;
      }
      if (eventId) {
        st.rememberKotEventId(eventId);
      }
      void load({ showLoading: false });
    });
    return off;
  }, [load]);

  useEffect(() => {
    const id = window.setInterval(() => setClock(new Date()), 1000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    const offCancel = subscribeRealtimeEvent("ORDER_CANCELLED", (raw) => {
      const o = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : null;
      const oid = o?.order_id ?? o?.orderId;
      if (typeof oid === "number") {
        setBatches((prev) => prev.filter((b) => b.order_id !== oid));
      }
    });
    return offCancel;
  }, []);

  useEffect(() => {
    const off = subscribeRealtimeEvent("ORDER_STATUS_CHANGED", (raw) => {
      const o = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : null;
      const oid = o?.order_id ?? o?.orderId;
      const st = o?.status;
      if (typeof oid === "number" && typeof st === "string") {
        if (st === "CANCELLED") {
          setBatches((prev) => prev.filter((b) => b.order_id !== oid));
        } else {
          setBatches((prev) => prev.map((b) => (b.order_id === oid ? { ...b, order_status: st } : b)));
        }
      }
    });
    return off;
  }, []);

  const timeLine = useMemo((): string => {
    try {
      return new Intl.DateTimeFormat(undefined, {
        timeZone: timezone,
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hour12: true,
      }).format(clock);
    } catch {
      return clock.toLocaleTimeString();
    }
  }, [clock, timezone]);

  const markInProcess = async (orderId: number): Promise<void> => {
    if (!token) {
      return;
    }
    try {
      await apiPut(`/api/orders/${orderId}/status`, { status: "IN_PROCESS" }, token);
      setBatches((prev) => prev.map((b) => (b.order_id === orderId ? { ...b, order_status: "IN_PROCESS" } : b)));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Update failed.");
    }
  };

  const markItemCooked = async (orderId: number, orderItemId: number): Promise<void> => {
    if (!token) {
      return;
    }
    try {
      await apiPost<{ ok: boolean }>(`/api/orders/${orderId}/items/${orderItemId}/food-ready`, {}, token);
      showSuccess("Item marked cooked — floor notified.");
      setOptimisticCookedItemIds((prev) => ({ ...prev, [orderItemId]: true }));
    } catch (e) {
      showError(e instanceof ApiError ? e.message : "Could not mark item cooked.");
    }
  };

  if (loading) {
    return <div className="flex flex-1 items-center justify-center text-fg-muted">Loading kitchen…</div>;
  }

  if (error) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-2 text-center">
        <p className="text-fg-muted">{error}</p>
        <Button type="button" variant="secondary" onClick={() => void load()}>
          Retry
        </Button>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <header className="mb-4 flex shrink-0 flex-col gap-1 rounded-xl border border-bg-modal bg-bg-card px-4 py-3">
        <h1 className="text-lg font-semibold text-fg-yellow">Kitchen Display</h1>
        <p className="text-sm text-fg-muted">{timeLine}</p>
        <p className="text-xs text-fg-muted">
          After a KOT appears, tap <span className="text-fg-white/90">Mark in process</span> when the kitchen starts the order. Then tap{" "}
          <span className="text-fg-white/90">Cooked — notify floor</span> next to each item once it is ready at the pass — only that item is
          marked cooked. <span className="text-fg-white/90">Mark complete</span> (guest served / ready for billing) is done in Orders by
          waiters or cashiers.
        </p>
      </header>
      {batches.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 text-fg-muted">
          <ChefHat className="h-16 w-16 opacity-50" aria-hidden />
          <p>No orders yet. Waiting for orders…</p>
        </div>
      ) : (
        <div className="grid min-h-0 flex-1 grid-cols-1 gap-4 overflow-y-auto pb-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {batches.map((b) => {
            const customerLine =
              b.order_type === "DINE_IN"
                ? b.table_name ?? "Table"
                : b.customer_name?.trim() || b.customer_phone || "Walk-in";
            const inProcess = b.order_status === "IN_PROCESS";
            const hasActiveLines = kotBatchHasActionableKitchenLines(b.items);
            const showMarkInProcess = hasActiveLines && !inProcess && !b.is_cancellation;
            const canMarkLinesCooked = hasActiveLines && inProcess && !b.is_cancellation;
            return (
              <div
                key={b.id}
                className={`flex flex-col rounded-lg border border-bg-modal border-t-4 bg-bg-card ${kotAgeBorderClass(b.sent_at, nowMs)}`}
              >
                <div className="flex items-start justify-between gap-2 border-b border-bg-modal/50 px-3 py-2">
                  <div className="flex flex-col gap-1">
                    <span className="font-semibold text-fg-white">KOT #{b.kot_number}</span>
                    {b.is_cancellation ? (
                      <span className="w-fit rounded bg-fg-red/25 px-2 py-0.5 text-xs font-semibold uppercase text-fg-red">Cancellation</span>
                    ) : null}
                  </div>
                  <span className={`rounded px-2 py-0.5 text-xs font-medium ${orderTypeBadgeClass(b.order_type)}`}>
                    {formatOrderType(b.order_type)}
                  </span>
                </div>
                <div className="px-3 py-2">
                  <p className="font-bold text-fg-white">{customerLine}</p>
                  <p className="mt-1 text-sm text-accent">{formatRunningElapsed(b.sent_at, nowMs)}</p>
                </div>
                <div className="border-t border-bg-modal/50" />
                <ul className="flex-1 space-y-2 px-3 py-2">
                  {b.items.map((it, idx) => {
                    const cancelled = Boolean(it.is_cancelled_line);
                    const lineKey = it.order_item_id != null ? `oi-${it.order_item_id}` : `i-${idx}`;
                    const itemCooked = Boolean(
                      it.food_ready_notified_at || (it.order_item_id != null && optimisticCookedItemIds[it.order_item_id])
                    );
                    const canMarkThisItemCooked =
                      canMarkLinesCooked && !cancelled && !itemCooked && it.order_item_id != null;
                    return (
                      <li key={lineKey} className={`text-sm ${cancelled ? "opacity-75" : ""}`}>
                        <div className="flex flex-wrap items-baseline gap-2">
                          <span className="shrink-0 font-semibold text-accent">x{it.quantity}</span>
                          <span className={`text-fg-white ${cancelled ? "line-through" : ""}`}>
                            {it.item_name} ({it.variant_name})
                          </span>
                          {cancelled ? (
                            <span className="rounded bg-fg-muted/30 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-fg-muted">
                              Cancelled
                            </span>
                          ) : null}
                          {itemCooked && !cancelled ? (
                            <span className="rounded bg-fg-green/20 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-fg-green">
                              Cooked ✓
                            </span>
                          ) : null}
                        </div>
                        {it.modifiers.map((m, mi) => (
                          <p key={mi} className={`ml-6 text-fg-muted ${cancelled ? "line-through" : ""}`}>
                            — {m.name} x{m.quantity}
                          </p>
                        ))}
                        {it.kitchen_note ? (
                          <p className={`ml-6 text-sm text-fg-yellow ${cancelled ? "line-through" : ""}`}>NOTE: {it.kitchen_note}</p>
                        ) : null}
                        {canMarkThisItemCooked ? (
                          <div className="ml-6 mt-1">
                            <Button
                              type="button"
                              size="sm"
                              variant="secondary"
                              className="h-7 px-2 text-xs"
                              onClick={() => void markItemCooked(b.order_id, it.order_item_id!)}
                            >
                              Cooked — notify floor
                            </Button>
                          </div>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
                <div className="border-t border-bg-modal/50" />
                <div className="flex flex-col gap-2 px-3 py-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs text-fg-muted">Order #{b.order_id}</span>
                    {inProcess ? (
                      <span className="rounded bg-fg-yellow/20 px-2 py-1 text-xs font-medium text-fg-yellow">In process</span>
                    ) : null}
                  </div>
                  {showMarkInProcess ? (
                    <Button
                      type="button"
                      size="sm"
                      className="w-full bg-accent text-bg-page hover:brightness-110"
                      onClick={() => void markInProcess(b.order_id)}
                    >
                      Mark in process
                    </Button>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
