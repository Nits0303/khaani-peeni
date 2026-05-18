import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, ChefHat, GripVertical } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import { useToast } from "@renderer/hooks/useToast";
import { ApiError, apiGet, apiPost, apiPut } from "@renderer/lib/api";
import { cn } from "@renderer/lib/utils";
import { formatRunningElapsed } from "@renderer/pages/orders/elapsed-format";
import { registerAsKitchenDisplay, subscribeRealtimeEvent, subscribeSocketConnect } from "@renderer/lib/realtime";
import { useAuthStore } from "@renderer/stores/auth-store";
import { useSettingsStore } from "@renderer/stores/settings-store";

interface KitchenOption {
  id: number;
  name: string;
  is_active: boolean;
  floor_name?: string | null;
}

interface PendingItem {
  kot_batch_item_id: number;
  order_item_id: number;
  item_name: string;
  variant_name: string;
  quantity: number;
  kitchen_note: string | null;
  is_cancelled_line: boolean;
  cooked_at: string | null;
  modifiers: { name: string; quantity: number }[];
}

interface PendingTable {
  table_key: string;
  table_label: string;
  floor_name: string | null;
  order_id: number;
  order_type: string;
  sent_at: string;
  items: PendingItem[];
}

const recalcKitchenPendingCount = (tables: PendingTable[]): number => {
  let n = 0;
  for (const tbl of tables) {
    for (const it of tbl.items) {
      if (!it.is_cancelled_line && !it.cooked_at) {
        n += 1;
      }
    }
  }
  return n;
};

const tableFloorLabel = (tbl: PendingTable): string | null => {
  if (tbl.floor_name?.trim()) {
    return tbl.floor_name.trim();
  }
  if (tbl.order_type === "TAKEAWAY") {
    return "Takeaway";
  }
  if (tbl.order_type === "DELIVERY") {
    return "Delivery";
  }
  return null;
};

interface PendingKitchen {
  kitchen_id: number;
  kitchen_name: string;
  floor_name: string | null;
  is_active: boolean;
  pending_count: number;
  tables: PendingTable[];
}

interface PendingApiResponse {
  kitchens: PendingKitchen[];
}

export const KitchenView = ({ nowMs }: { nowMs: number }): JSX.Element => {
  const token = useAuthStore((s) => s.token);
  const user = useAuthStore((s) => s.user);
  const permissions = useAuthStore((s) => s.permissions);
  const timezone = useSettingsStore((s) => s.outlet.timezone ?? "UTC");
  const { showSuccess, showError } = useToast();
  const [kitchens, setKitchens] = useState<PendingKitchen[]>([]);
  const [kitchenOptions, setKitchenOptions] = useState<KitchenOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [clock, setClock] = useState(() => new Date());
  const [dragItemId, setDragItemId] = useState<number | null>(null);
  const [dropTargetKitchenId, setDropTargetKitchenId] = useState<number | null>(null);
  const [optimisticCooked, setOptimisticCooked] = useState<Record<number, true>>({});
  const [optimisticUncooked, setOptimisticUncooked] = useState<Record<number, true>>({});
  const [itemActionBusyId, setItemActionBusyId] = useState<number | null>(null);
  const cardsScrollRef = useRef<HTMLDivElement>(null);
  const kitchenCardRefs = useRef<Map<number, HTMLDivElement>>(new Map());

  const isKitchenStaff = user?.roleKey === "KITCHEN_STAFF";
  const canRedistribute = permissions.includes("CAN_REDISTRIBUTE_KOT");
  const assignedKitchenId = user?.kitchenId ?? null;
  const [selectedKitchenId, setSelectedKitchenId] = useState<number | "ALL">(() =>
    isKitchenStaff ? (assignedKitchenId ?? "ALL") : "ALL"
  );

  useEffect(() => {
    if (isKitchenStaff) {
      setSelectedKitchenId(assignedKitchenId ?? "ALL");
    }
  }, [isKitchenStaff, assignedKitchenId]);

  const effectiveKitchenId: number | null =
    isKitchenStaff
      ? typeof selectedKitchenId === "number"
        ? selectedKitchenId
        : null
      : typeof selectedKitchenId === "number"
        ? selectedKitchenId
        : null;

  const loadKitchenOptions = useCallback(async (): Promise<void> => {
    if (!token) return;
    try {
      const data = await apiGet<{ kitchens: KitchenOption[] }>("/api/kitchens?active_only=true", token);
      setKitchenOptions(data.kitchens);
    } catch {
      /* best-effort */
    }
  }, [token]);

  const load = useCallback(
    async (opts?: { showLoading?: boolean }): Promise<void> => {
      if (!token) return;
      if (isKitchenStaff && assignedKitchenId == null) {
        setKitchens([]);
        setLoading(false);
        return;
      }
      if (opts?.showLoading !== false) setLoading(true);
      try {
        const params = new URLSearchParams({ include_cooked: "1" });
        if (isKitchenStaff && effectiveKitchenId != null) {
          params.set("kitchen_id", String(effectiveKitchenId));
        }
        const data = await apiGet<PendingApiResponse>(`/api/kot/pending?${params.toString()}`, token);
        setKitchens(data.kitchens ?? []);
        setError(null);
      } catch (e) {
        setError(e instanceof ApiError ? e.message : "Could not load kitchen display.");
      } finally {
        if (opts?.showLoading !== false) setLoading(false);
      }
    },
    [token, isKitchenStaff, assignedKitchenId, effectiveKitchenId]
  );

  useEffect(() => {
    void loadKitchenOptions();
  }, [loadKitchenOptions]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!token) return;
    return registerAsKitchenDisplay();
  }, [token]);

  useEffect(() => {
    const id = window.setInterval(() => setClock(new Date()), 1000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    const refresh = (): void => {
      void load({ showLoading: false });
    };
    const offs = [
      subscribeRealtimeEvent("KOT_SENT", refresh),
      subscribeRealtimeEvent("KOT_REDISTRIBUTED", refresh),
      subscribeRealtimeEvent("KOT_ITEM_COOKED", refresh),
      subscribeRealtimeEvent("KITCHEN_UPDATED", () => {
        void loadKitchenOptions();
        refresh();
      }),
      subscribeRealtimeEvent("ORDER_CANCELLED", refresh),
      subscribeRealtimeEvent("ORDER_STATUS_CHANGED", refresh),
    ];
    return () => offs.forEach((off) => off());
  }, [load, loadKitchenOptions]);

  useEffect(() => {
    if (!token) return;
    return subscribeSocketConnect(() => {
      void load({ showLoading: false });
    });
  }, [token, load]);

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

  const visibleKitchens = useMemo(() => {
    if (isKitchenStaff && effectiveKitchenId != null) {
      return kitchens.filter((k) => k.kitchen_id === effectiveKitchenId);
    }
    return kitchens;
  }, [kitchens, effectiveKitchenId, isKitchenStaff]);

  const adminDisplayKitchens = useMemo((): PendingKitchen[] => {
    if (isKitchenStaff) {
      return visibleKitchens;
    }
    if (kitchenOptions.length === 0) {
      return kitchens;
    }
    const pendingById = new Map(kitchens.map((k) => [k.kitchen_id, k]));
    return kitchenOptions.map((opt) => {
      const pending = pendingById.get(opt.id);
      if (pending) {
        return pending;
      }
      return {
        kitchen_id: opt.id,
        kitchen_name: opt.name,
        floor_name: opt.floor_name ?? null,
        is_active: opt.is_active,
        pending_count: 0,
        tables: [],
      };
    });
  }, [isKitchenStaff, visibleKitchens, kitchens, kitchenOptions]);

  useEffect(() => {
    if (isKitchenStaff) {
      return;
    }
    if (selectedKitchenId === "ALL") {
      cardsScrollRef.current?.scrollTo({ left: 0, behavior: "smooth" });
      return;
    }
    const el = kitchenCardRefs.current.get(selectedKitchenId);
    el?.scrollIntoView({ behavior: "smooth", inline: "start", block: "nearest" });
  }, [selectedKitchenId, isKitchenStaff, adminDisplayKitchens.length]);

  const itemIsCooked = useCallback(
    (it: PendingItem): boolean => {
      if (optimisticUncooked[it.kot_batch_item_id]) {
        return false;
      }
      return Boolean(it.cooked_at || optimisticCooked[it.kot_batch_item_id]);
    },
    [optimisticCooked, optimisticUncooked]
  );

  const tableActionableItems = (tbl: PendingTable): PendingItem[] =>
    tbl.items.filter((it) => !it.is_cancelled_line);

  const tableAllCooked = (tbl: PendingTable): boolean => {
    const actionable = tableActionableItems(tbl);
    return actionable.length > 0 && actionable.every((it) => itemIsCooked(it));
  };

  const markCooked = async (kotBatchItemId: number): Promise<void> => {
    if (!token) return;
    await apiPut(`/api/kot/items/${kotBatchItemId}/mark-cooked`, {}, token);
    setOptimisticCooked((prev) => ({ ...prev, [kotBatchItemId]: true }));
    setOptimisticUncooked((prev) => {
      const next = { ...prev };
      delete next[kotBatchItemId];
      return next;
    });
  };

  const unmarkCooked = async (kotBatchItemId: number): Promise<void> => {
    if (!token) return;
    await apiPut(`/api/kot/items/${kotBatchItemId}/unmark-cooked`, {}, token);
    setOptimisticUncooked((prev) => ({ ...prev, [kotBatchItemId]: true }));
    setOptimisticCooked((prev) => {
      const next = { ...prev };
      delete next[kotBatchItemId];
      return next;
    });
  };

  const toggleStaffItemCooked = async (it: PendingItem): Promise<void> => {
    if (!token || it.is_cancelled_line || itemActionBusyId != null) {
      return;
    }
    const cooked = itemIsCooked(it);
    setItemActionBusyId(it.kot_batch_item_id);
    try {
      if (cooked) {
        await unmarkCooked(it.kot_batch_item_id);
        showSuccess("Marked not cooked.");
      } else {
        await markCooked(it.kot_batch_item_id);
        showSuccess("Marked cooked.");
      }
      void load({ showLoading: false });
    } catch (e) {
      showError(
        e instanceof ApiError
          ? e.message
          : cooked
            ? "Could not undo cooked status."
            : "Could not mark as cooked."
      );
    } finally {
      setItemActionBusyId(null);
    }
  };

  const markCookedLegacy = async (kotBatchItemId: number): Promise<void> => {
    try {
      await markCooked(kotBatchItemId);
      showSuccess("Item marked cooked.");
      void load({ showLoading: false });
    } catch (e) {
      showError(e instanceof ApiError ? e.message : "Could not mark item cooked.");
    }
  };

  const applyLocalRedistribute = useCallback((kotBatchItemId: number, toKitchenId: number): void => {
    setKitchens((prev) => {
      let draggedItem: PendingItem | undefined;
      let draggedTable: PendingTable | undefined;
      let fromKitchenId: number | undefined;

      const stripped = prev.map((k) => {
        const nextTables: PendingTable[] = [];
        for (const tbl of k.tables) {
          const idx = tbl.items.findIndex((i) => i.kot_batch_item_id === kotBatchItemId);
          if (idx === -1) {
            nextTables.push(tbl);
            continue;
          }
          fromKitchenId = k.kitchen_id;
          draggedItem = tbl.items[idx];
          const remainingItems = tbl.items.filter((i) => i.kot_batch_item_id !== kotBatchItemId);
          if (remainingItems.length > 0) {
            nextTables.push({ ...tbl, items: remainingItems });
          }
          draggedTable = tbl;
        }
        return {
          ...k,
          tables: nextTables,
          pending_count: recalcKitchenPendingCount(nextTables),
        };
      });

      if (!draggedItem || !draggedTable || fromKitchenId === toKitchenId) {
        return prev;
      }

      const addToKitchen = (k: PendingKitchen): PendingKitchen => {
        const tables = [...k.tables];
        const tIdx = tables.findIndex((t) => t.table_key === draggedTable!.table_key);
        if (tIdx >= 0) {
          tables[tIdx] = {
            ...tables[tIdx],
            items: [...tables[tIdx].items, draggedItem!],
          };
        } else {
          tables.push({
            table_key: draggedTable!.table_key,
            table_label: draggedTable!.table_label,
            floor_name: draggedTable!.floor_name,
            order_id: draggedTable!.order_id,
            order_type: draggedTable!.order_type,
            sent_at: draggedTable!.sent_at,
            items: [draggedItem!],
          });
        }
        return {
          ...k,
          tables,
          pending_count: recalcKitchenPendingCount(tables),
        };
      };

      const targetIdx = stripped.findIndex((k) => k.kitchen_id === toKitchenId);
      if (targetIdx >= 0) {
        return stripped.map((k) => (k.kitchen_id === toKitchenId ? addToKitchen(k) : k));
      }

      const targetMeta = kitchenOptions.find((o) => o.id === toKitchenId);
      const newKitchen: PendingKitchen = {
        kitchen_id: toKitchenId,
        kitchen_name: targetMeta?.name ?? `Kitchen #${toKitchenId}`,
        floor_name: targetMeta?.floor_name ?? null,
        is_active: targetMeta?.is_active ?? true,
        pending_count: 0,
        tables: [],
      };
      return [...stripped, addToKitchen(newKitchen)];
    });
  }, [kitchenOptions]);

  const redistributeItem = async (kotBatchItemId: number, toKitchenId: number): Promise<void> => {
    if (!token || !canRedistribute) return;
    const snapshot = kitchens;
    applyLocalRedistribute(kotBatchItemId, toKitchenId);
    try {
      await apiPost("/api/kot/redistribute-item", { kot_batch_item_id: kotBatchItemId, to_kitchen_id: toKitchenId }, token);
      showSuccess("Item moved to another kitchen.");
    } catch (e) {
      setKitchens(snapshot);
      showError(e instanceof ApiError ? e.message : "Could not move item.");
    }
  };

  const findKitchenIdForItem = (kotBatchItemId: number): number | null => {
    for (const k of kitchens) {
      for (const tbl of k.tables) {
        if (tbl.items.some((i) => i.kot_batch_item_id === kotBatchItemId)) {
          return k.kitchen_id;
        }
      }
    }
    return null;
  };

  const onDropOnKitchen = (toKitchenId: number): void => {
    if (dragItemId == null) return;
    const fromKitchenId = findKitchenIdForItem(dragItemId);
    setDragItemId(null);
    setDropTargetKitchenId(null);
    if (fromKitchenId === toKitchenId) {
      return;
    }
    void redistributeItem(dragItemId, toKitchenId);
  };

  const renderItemRow = (it: PendingItem, draggable: boolean, staffList = false): JSX.Element => {
    const cooked = itemIsCooked(it);
    const cancelled = Boolean(it.is_cancelled_line);
    const busy = itemActionBusyId === it.kot_batch_item_id;

    if (staffList) {
      return (
        <button
          key={it.kot_batch_item_id}
          type="button"
          disabled={cancelled || busy || itemActionBusyId != null}
          onClick={() => void toggleStaffItemCooked(it)}
          className={cn(
            "flex w-full items-start gap-2 rounded-lg border px-2 py-2 text-left transition-colors",
            "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent",
            cancelled && "cursor-not-allowed opacity-50",
            !cancelled && cooked && "border-fg-green/50 bg-fg-green/20",
            !cancelled && !cooked && "border-bg-modal/40 bg-bg-page/50 hover:border-accent/40 hover:bg-bg-modal/30",
            busy && "opacity-70"
          )}
        >
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span
                className={cn(
                  "font-medium",
                  cancelled && "line-through text-fg-muted",
                  cooked && "text-fg-green",
                  !cooked && !cancelled && "text-fg-white"
                )}
              >
                x{it.quantity} {it.item_name} ({it.variant_name})
              </span>
            </div>
            {it.modifiers.map((m, mi) => (
              <p key={mi} className={cn("ml-1 text-[11px]", cooked ? "text-fg-green/80" : "text-fg-muted")}>
                — {m.name} x{m.quantity}
              </p>
            ))}
            {it.kitchen_note ? <p className="text-[11px] text-fg-yellow">NOTE: {it.kitchen_note}</p> : null}
          </div>
          {!cancelled ? (
            cooked ? (
              <Check className="mt-0.5 h-5 w-5 shrink-0 text-fg-green" aria-hidden />
            ) : (
              <span className="mt-0.5 shrink-0 text-[10px] font-medium uppercase tracking-wide text-fg-muted">
                Cook
              </span>
            )
          ) : null}
        </button>
      );
    }

    return (
      <div
        key={it.kot_batch_item_id}
        draggable={draggable && !cooked && !cancelled}
        onDragStart={() => draggable && setDragItemId(it.kot_batch_item_id)}
        onDragEnd={() => {
          setDragItemId(null);
          setDropTargetKitchenId(null);
        }}
        className={cn(
          "flex items-start gap-2 rounded-md px-1 py-1.5",
          draggable && !cooked && !cancelled && "cursor-grab active:cursor-grabbing",
          cooked && "opacity-60"
        )}
      >
        {draggable && !cooked && !cancelled ? (
          <GripVertical className="mt-0.5 h-3.5 w-3.5 shrink-0 text-fg-muted" aria-hidden />
        ) : null}
        <div className="min-w-0 flex-1">
          <div
            className={cn(
              "flex flex-wrap items-center gap-2",
              staffList ? "text-sm text-fg-white" : "text-xs text-fg-white"
            )}
          >
            <span
              className={cn(
                "font-medium",
                cancelled && "line-through text-fg-muted",
                cooked && !staffList && "line-through text-fg-muted",
                cooked && staffList && "text-fg-green"
              )}
            >
              x{it.quantity} {it.item_name} ({it.variant_name})
            </span>
            {cooked && !staffList ? (
              <span className="rounded bg-fg-green/20 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-fg-green">
                Cooked ✓
              </span>
            ) : null}
          </div>
          {it.modifiers.map((m, mi) => (
            <p
              key={mi}
              className={cn("ml-1 text-[11px]", cooked && staffList ? "text-fg-green/80" : "text-fg-muted")}
            >
              — {m.name} x{m.quantity}
            </p>
          ))}
          {it.kitchen_note ? <p className="text-[11px] text-fg-yellow">NOTE: {it.kitchen_note}</p> : null}
          {!staffList && !cooked && !cancelled ? (
            <Button
              type="button"
              size="sm"
              variant="secondary"
              className="mt-1 h-7 px-2 text-xs"
              onClick={() => void markCookedLegacy(it.kot_batch_item_id)}
            >
              ✓
            </Button>
          ) : null}
        </div>
      </div>
    );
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

  if (isKitchenStaff && assignedKitchenId == null) {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-4 text-center text-fg-muted">
        <ChefHat className="h-16 w-16 opacity-50" aria-hidden />
        <p className="text-base font-medium text-fg-white">No kitchen assigned to your account</p>
        <p className="max-w-md text-sm">
          Please ask your admin to assign you to a kitchen from Business Configuration.
        </p>
      </div>
    );
  }

  const staffKitchen = visibleKitchens[0];
  const staffTables =
    staffKitchen?.tables.filter((tbl) => tableActionableItems(tbl).length > 0) ?? [];

  if (isKitchenStaff && staffKitchen) {
    return (
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <header className="shrink-0 border-b border-bg-modal px-4 py-4 text-center">
          <p className="text-xl font-bold text-fg-white">{staffKitchen.kitchen_name}</p>
          {staffKitchen.floor_name ? <p className="text-sm text-fg-muted">{staffKitchen.floor_name}</p> : null}
          <div className="mt-2 flex items-center justify-between text-sm">
            <span className="font-medium text-accent">{staffKitchen.pending_count} items pending</span>
            <span className="text-fg-muted">{timeLine}</span>
          </div>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
          {staffTables.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center gap-3 text-center">
              <Check className="h-14 w-14 text-fg-green opacity-80" />
              <p className="text-lg font-medium text-fg-white">All caught up</p>
              <p className="text-sm text-fg-muted">Waiting for new orders…</p>
            </div>
          ) : (
            <div className="mx-auto flex w-full max-w-6xl flex-col gap-4 pb-2">
              {staffTables.map((tbl) => {
                const allCooked = tableAllCooked(tbl);
                return (
                  <div
                    key={tbl.table_key}
                    className={cn(
                      "w-full rounded-xl border p-4 shadow-sm",
                      allCooked ? "border-fg-green/50 bg-fg-green/15" : "border-bg-modal bg-bg-card"
                    )}
                  >
                    <div
                      className={cn(
                        "mb-3 flex items-start justify-between gap-2 border-b pb-2",
                        allCooked ? "border-fg-green/30" : "border-bg-modal/60"
                      )}
                    >
                      <div className="min-w-0">
                        <h3 className={cn("text-base font-bold", allCooked ? "text-fg-green" : "text-fg-white")}>
                          {tbl.table_label}
                          {allCooked ? " · Cooked" : ""}
                        </h3>
                        {tableFloorLabel(tbl) ? (
                          <p className={cn("text-xs", allCooked ? "text-fg-green/80" : "text-fg-muted")}>
                            {tableFloorLabel(tbl)}
                          </p>
                        ) : null}
                      </div>
                      <span
                        className={cn(
                          "shrink-0 text-sm font-medium",
                          allCooked ? "text-fg-green" : "text-accent"
                        )}
                      >
                        {formatRunningElapsed(tbl.sent_at, nowMs)}
                      </span>
                    </div>
                    <div className="space-y-2">
                      {tbl.items.map((it) => renderItemRow(it, false, true))}
                    </div>
                    <p className="mt-2 text-[11px] text-fg-muted">Tap each line to mark cooked. Tap again to undo.</p>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <header className="mb-3 shrink-0 rounded-xl border border-bg-modal bg-bg-card px-4 py-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-lg font-bold text-fg-white">Kitchen Display</h1>
            <p className="text-xs text-fg-muted">{timeLine}</p>
            <p className="mt-1 text-xs text-fg-muted">
              Items can be dragged between kitchens. Mark individual items as cooked when ready.
            </p>
          </div>
          {kitchenOptions.length > 0 ? (
            <label className="flex items-center gap-2 text-sm text-fg-muted">
              Showing:
              <select
                className="h-9 rounded-md border border-bg-modal bg-bg-card px-3 text-sm text-fg-white focus:outline-none focus:ring-2 focus:ring-accent"
                value={selectedKitchenId === "ALL" ? "" : String(selectedKitchenId)}
                onChange={(e) => {
                  const v = e.target.value;
                  setSelectedKitchenId(v === "" ? "ALL" : Number.parseInt(v, 10));
                }}
              >
                <option value="">All Kitchens</option>
                {kitchenOptions.map((k) => (
                  <option key={k.id} value={String(k.id)}>
                    {k.name}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
        </div>
      </header>

      {adminDisplayKitchens.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 text-fg-muted">
          <ChefHat className="h-16 w-16 opacity-50" aria-hidden />
          <p>No active kitchens configured for this branch.</p>
        </div>
      ) : (
        <div
          ref={cardsScrollRef}
          className="flex h-full min-h-0 flex-1 flex-row gap-3 overflow-x-auto"
        >
          {adminDisplayKitchens.map((k) => (
            <div
              key={k.kitchen_id}
              ref={(el) => {
                if (el) {
                  kitchenCardRefs.current.set(k.kitchen_id, el);
                } else {
                  kitchenCardRefs.current.delete(k.kitchen_id);
                }
              }}
              className={cn(
                "flex h-full w-[320px] shrink-0 flex-col rounded-lg border bg-bg-card",
                dropTargetKitchenId === k.kitchen_id
                  ? "border-[#7EC8E3] ring-2 ring-[#7EC8E3]/40"
                  : "border-bg-modal"
              )}
              onDragOver={(e) => {
                if (!canRedistribute || dragItemId == null) return;
                e.preventDefault();
                setDropTargetKitchenId(k.kitchen_id);
              }}
              onDragLeave={() => setDropTargetKitchenId(null)}
              onDrop={(e) => {
                e.preventDefault();
                onDropOnKitchen(k.kitchen_id);
              }}
            >
              <div className="shrink-0 border-b border-bg-modal px-3 py-2">
                <div className="flex items-center gap-2">
                  <span
                    className={`h-2 w-2 rounded-full ${k.is_active ? "bg-fg-green" : "bg-fg-red"}`}
                    aria-hidden
                  />
                  <h2 className="text-sm font-bold text-fg-white">{k.kitchen_name}</h2>
                </div>
                {k.floor_name ? <p className="text-[11px] text-fg-muted">{k.floor_name}</p> : null}
                <p className="mt-1 text-xs font-medium text-accent">{k.pending_count} items pending</p>
              </div>
              <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
                {k.tables.filter((tbl) => tableActionableItems(tbl).length > 0).length === 0 ? (
                  <div className="flex h-full flex-col items-center justify-center gap-2 py-8 text-center">
                    <Check className="h-10 w-10 text-fg-green opacity-80" aria-hidden />
                    <p className="text-sm font-medium text-fg-white">All caught up</p>
                    <p className="text-xs text-fg-muted">Waiting for new orders…</p>
                  </div>
                ) : (
                  k.tables.map((tbl) => {
                    if (tableActionableItems(tbl).length === 0) return null;
                    const allCooked = tableAllCooked(tbl);
                    return (
                      <section
                        key={tbl.table_key}
                        className={cn(
                          "mb-4 border-b pb-3 last:border-0",
                          allCooked ? "border-fg-green/30" : "border-bg-modal/40"
                        )}
                      >
                        <div className="mb-1.5 flex items-start justify-between gap-1">
                          <div className="min-w-0">
                            <h3
                              className={cn(
                                "text-xs font-bold",
                                allCooked ? "text-fg-green" : "text-fg-white"
                              )}
                            >
                              {tbl.table_label}
                              {allCooked ? " · Cooked" : ""}
                            </h3>
                            {tableFloorLabel(tbl) ? (
                              <p className={cn("text-[10px]", allCooked ? "text-fg-green/80" : "text-fg-muted")}>
                                {tableFloorLabel(tbl)}
                              </p>
                            ) : null}
                          </div>
                          <span className={cn("shrink-0 text-[11px]", allCooked ? "text-fg-green" : "text-accent")}>
                            {formatRunningElapsed(tbl.sent_at, nowMs)}
                          </span>
                        </div>
                        <div className="space-y-0.5">
                          {tbl.items.map((it) => renderItemRow(it, canRedistribute))}
                        </div>
                      </section>
                    );
                  })
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
