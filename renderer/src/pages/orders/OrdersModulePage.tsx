import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { LayoutGrid, ShoppingBag, Truck } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import { Input } from "@renderer/components/ui/input";
import { ApiError, apiGet, apiPost, apiPut } from "@renderer/lib/api";
import type { CustomFieldDef } from "@renderer/lib/custom-fields";
import { normalizeCustomFieldValues } from "@renderer/lib/custom-fields";
import { formatMoney } from "@renderer/lib/format-money";
import {
  PHONE_VALIDATION_MESSAGE,
  isValidPhone,
  normalizePhoneDigits,
} from "@renderer/lib/phone-validation";
import { formatTableLabel } from "@renderer/lib/format-table-name";
import { ensureRealtimeConnected, subscribeRealtimeEvent } from "@renderer/lib/realtime";
import { useAuthStore } from "@renderer/stores/auth-store";
import { OrderCustomerCaptureModal } from "@renderer/pages/orders/OrderCustomerCaptureModal";
import { cn } from "@renderer/lib/utils";
import { useCustomersStore, type CustomerSearchHit } from "@renderer/stores/customers-store";
import { useOrdersStore } from "@renderer/stores/orders-store";
import { useSettingsStore } from "@renderer/stores/settings-store";
import { useToast } from "@renderer/hooks/useToast";
import { FloorPlanStage } from "@renderer/components/floor-plan/FloorPlanStage";
import type { InfrastructureLayoutResponse, LayoutFloor } from "@renderer/lib/infrastructure-layout-types";
import { KitchenView } from "@renderer/pages/orders/KitchenView";
import { PosOrderMenuView } from "@renderer/pages/orders/PosOrderMenuView";
import { formatHeldAgo, formatRunningElapsed } from "@renderer/pages/orders/elapsed-format";
import { HistoryTab } from "@renderer/pages/orders/HistoryTab";
import { OrderDetailPanel } from "@renderer/pages/orders/OrderDetailPanel";
import { ReservationsTab } from "@renderer/pages/orders/ReservationsTab";
import { orderStatusBadge } from "@renderer/lib/order-status-badge";
import * as Dialog from "@radix-ui/react-dialog";

export interface OrderRow {
  id: number;
  order_type: string;
  status: string;
  table_id: number | null;
  table_name: string | null;
  customer_id: number | null;
  customer_name: string | null;
  customer_phone: string | null;
  custom_fields?: Record<string, unknown>;
  delivery_person: string | null;
  token_number: number | null;
  created_at: string;
  total_paise: number;
  /** Non-cancelled lines persisted on the order. Staging-only items are not counted. */
  line_count?: number;
  payment_status: string | null;
}

interface OrdersListResponse {
  orders: OrderRow[];
}

interface TableRow {
  id: number;
  name: string;
  seats: number;
  isActive: boolean;
  isOccupied: boolean;
}

type OrdersTab = "ALL" | "TAKEAWAY" | "DELIVERY" | "RESERVATIONS" | "HISTORY" | "KITCHEN";

const ACTIVE = new Set(["PENDING", "IN_PROCESS", "COMPLETED", "BILLED"]);

const hasPersistedLines = (o: OrderRow): boolean =>
  typeof o.line_count === "number" ? o.line_count > 0 : o.total_paise > 0;

export const OrdersModulePage = (): JSX.Element => {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const token = useAuthStore((s) => s.token);
  const permissions = useAuthStore((s) => s.permissions);
  const user = useAuthStore((s) => s.user);
  const { showError, showSuccess } = useToast();
  const currencySymbol = useSettingsStore((s) => s.outlet.currencySymbol ?? "₹");
  const businessType = useSettingsStore((s) => s.outlet.businessType ?? "DINE_IN");
  const businessTypes = useSettingsStore((s) => s.outlet.businessTypes);
  const timezone = useSettingsStore((s) => s.outlet.timezone ?? undefined);
  const enabledTypes = businessTypes.length > 0 ? businessTypes : [businessType];
  const hasDineIn = enabledTypes.includes("DINE_IN");
  const hasTakeaway = enabledTypes.includes("QSR") || enabledTypes.includes("TAKEAWAY");
  const hasDelivery = enabledTypes.includes("CLOUD_KITCHEN") || enabledTypes.includes("DELIVERY") || hasTakeaway;

  const canCreate = permissions.includes("CAN_CREATE_ORDER");
  const canSendKot = permissions.includes("CAN_SEND_KOT");
  const canMarkOrderCompleted = permissions.includes("CAN_MARK_ORDER_COMPLETED");
  const canCancelOrder = permissions.includes("CAN_CANCEL_ORDER");
  const isKitchenOnly = !canCreate && !canSendKot;

  const posContext = useOrdersStore((s) => s.posContext);
  const setPosContext = useOrdersStore((s) => s.setPosContext);
  const ordersDetail = useOrdersStore((s) => s.ordersDetail);
  const setOrdersDetail = useOrdersStore((s) => s.setOrdersDetail);
  const clearStagedItems = useOrdersStore((s) => s.clearStagedItems);
  const resumeOrder = useOrdersStore((s) => s.resumeOrder);
  const heldAtByOrderId = useOrdersStore((s) => s.heldAtByOrderId);

  const [tab, setTab] = useState<OrdersTab>("ALL");
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [orders, setOrders] = useState<OrderRow[]>([]);
  const [tables, setTables] = useState<TableRow[]>([]);
  const [takeawayOpen, setTakeawayOpen] = useState(false);
  const [deliveryOpen, setDeliveryOpen] = useState(false);
  const [qsrOpen, setQsrOpen] = useState(false);
  const [resumeOpen, setResumeOpen] = useState(false);
  const [resumeTarget, setResumeTarget] = useState<OrderRow | null>(null);
  const [tablePickerId, setTablePickerId] = useState<number | null>(null);
  const [layout, setLayout] = useState<InfrastructureLayoutResponse | null>(null);
  const [activeFloorId, setActiveFloorId] = useState<number | null>(null);
  type ReservedInfo = {
    id: number;
    guest_name: string;
    start_time: string;
    duration_minutes: number;
    party_size: number;
    table_id: number;
    status: string;
  };
  const [reservedTableMap, setReservedTableMap] = useState<Map<number, ReservedInfo>>(
    () => new Map()
  );
  const [reservationsServiceDate, setReservationsServiceDate] = useState<string>("");
  const [captureDineIn, setCaptureDineIn] = useState<{
    tableId: number;
    tableName: string;
    /** Existing empty PENDING dine-in order — submit updates customer instead of creating a duplicate. */
    replaceOrderId?: number;
  } | null>(null);

  const showTablesTab = hasDineIn;
  const canBookBanquet = (user?.roleName ?? "").toLowerCase() === "admin" || (user?.roleName ?? "").toLowerCase() === "manager";

  const fetchOrders = useCallback(async (): Promise<void> => {
    if (!token) {
      return;
    }
    try {
      const data = await apiGet<OrdersListResponse>("/api/orders", token);
      setOrders(data.orders ?? []);
    } catch {
      /* toast on explicit actions */
    }
  }, [token]);

  const fetchTables = useCallback(async (): Promise<void> => {
    if (!token) {
      return;
    }
    try {
      const data = await apiGet<TableRow[]>("/api/tables", token);
      setTables(data.filter((t) => t.isActive));
    } catch {
      /* ignore */
    }
  }, [token]);

  const fetchLayout = useCallback(async (): Promise<void> => {
    if (!token || !showTablesTab) {
      return;
    }
    try {
      const data = await apiGet<InfrastructureLayoutResponse>("/api/infrastructure/layout", token);
      setLayout(data);
      setActiveFloorId((prev) => {
        if (prev != null && data.floors.some((f) => f.id === prev)) {
          return prev;
        }
        return data.floors[0]?.id ?? null;
      });
    } catch {
      /* non-fatal */
    }
  }, [token, showTablesTab]);

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  const fetchActiveReservations = useCallback(async (): Promise<void> => {
    if (!token || !showTablesTab) return;
    try {
      const res = await apiGet<{
        reservations: {
          id: number;
          guest_name: string;
          start_time: string;
          duration_minutes: number;
          party_size: number;
          table_id: number | null;
          status: string;
        }[];
        today: string;
      }>("/api/reservations/active-today", token);
      const map = new Map<number, ReservedInfo>();
      const list = res.reservations ?? [];
      for (const r of list) {
        if (!r.table_id) continue;
        if (r.status === "CANCELLED" || r.status === "NO_SHOW" || r.status === "COMPLETED") continue;
        map.set(r.table_id, {
          id: r.id,
          guest_name: r.guest_name,
          start_time: r.start_time,
          duration_minutes: r.duration_minutes,
          party_size: r.party_size,
          table_id: r.table_id,
          status: r.status,
        });
      }
      setReservedTableMap(map);
      setReservationsServiceDate(res.today ?? "");
    } catch {
      /* non-fatal */
    }
  }, [token, showTablesTab]);

  useEffect(() => {
    void fetchActiveReservations();
    const id = window.setInterval(() => {
      void fetchActiveReservations();
    }, 60_000);
    return () => window.clearInterval(id);
  }, [fetchActiveReservations]);

  useEffect(() => {
    ensureRealtimeConnected();
    const refresh = (): void => {
      void fetchActiveReservations();
    };
    const offs = [
      subscribeRealtimeEvent("RESERVATION_CREATED", refresh),
      subscribeRealtimeEvent("RESERVATION_UPDATED", refresh),
      subscribeRealtimeEvent("RESERVATION_CANCELLED", refresh),
    ];
    return () => offs.forEach((off) => off());
  }, [fetchActiveReservations]);

  useEffect(() => {
    const raw = searchParams.get("history_order_id");
    if (!raw) {
      return;
    }
    const oid = Number.parseInt(raw, 10);
    if (!Number.isInteger(oid)) {
      return;
    }
    setTab("HISTORY");
    setOrdersDetail({ kind: "history", orderId: oid });
    setSearchParams(
      (prev) => {
        const n = new URLSearchParams(prev);
        n.delete("history_order_id");
        return n;
      },
      { replace: true }
    );
  }, [searchParams, setSearchParams, setOrdersDetail]);

  useEffect(() => {
    if (!showTablesTab) {
      return;
    }
    const tableIdQ = searchParams.get("table_id");
    if (!tableIdQ) {
      return;
    }
    const parsed = Number.parseInt(tableIdQ, 10);
    if (Number.isInteger(parsed)) {
      setTab("ALL");
    }
  }, [searchParams, showTablesTab]);

  useEffect(() => {
    if (tab === "TAKEAWAY" && !hasTakeaway) {
      setTab("ALL");
      return;
    }
    if (tab === "DELIVERY" && !hasDelivery) {
      setTab("ALL");
    }
  }, [tab, hasTakeaway, hasDelivery]);

  useEffect(() => {
    void fetchOrders();
    void fetchTables();
    void fetchLayout();
  }, [fetchOrders, fetchTables, fetchLayout]);

  useEffect(() => {
    return () => {
      const st = useOrdersStore.getState();
      if (st.posContext) {
        st.closePosAndHold();
      }
    };
  }, []);

  /** Sprint 18 — socket audit: keep floor / tables in sync with server emits. */
  useEffect(() => {
    ensureRealtimeConnected();
    const refresh = (): void => {
      void fetchOrders();
      void fetchTables();
      void fetchLayout();
    };
    const off1 = subscribeRealtimeEvent("ORDER_CREATED", refresh);
    const off2 = subscribeRealtimeEvent("ORDER_STATUS_CHANGED", refresh);
    const off3 = subscribeRealtimeEvent("RECEIPT_GENERATED", refresh);
    const off4 = subscribeRealtimeEvent("ORDER_CANCELLED", refresh);
    const off5 = subscribeRealtimeEvent("ITEM_ADDED", refresh);
    const off6 = subscribeRealtimeEvent("ORDER_COMPLETED", refresh);
    const off7 = subscribeRealtimeEvent("INFRASTRUCTURE_UPDATED", () => {
      void fetchLayout();
    });
    const off8 = subscribeRealtimeEvent("BANQUET_UPDATED", refresh);
    const off9 = subscribeRealtimeEvent("TABLES_MERGED", refresh);
    const off10 = subscribeRealtimeEvent("TABLES_DETACHED", refresh);
    return () => {
      off1();
      off2();
      off3();
      off4();
      off5();
      off6();
      off7();
      off8();
      off9();
      off10();
    };
  }, [fetchOrders, fetchTables, fetchLayout]);

  const ordersByTable = useMemo(() => {
    const m = new Map<number, OrderRow[]>();
    for (const o of orders) {
      if (o.table_id === null || !ACTIVE.has(o.status)) {
        continue;
      }
      const list = m.get(o.table_id) ?? [];
      list.push(o);
      m.set(o.table_id, list);
    }
    for (const list of m.values()) {
      list.sort((a, b) => a.created_at.localeCompare(b.created_at));
    }
    return m;
  }, [orders]);

  const activeFloor = useMemo((): LayoutFloor | null => {
    if (!layout || activeFloorId === null) {
      return null;
    }
    return layout.floors.find((f) => f.id === activeFloorId) ?? null;
  }, [layout, activeFloorId]);

  /**
   * A table is "reservation-locked" when:
   *   - a non-cancelled reservation is on file for today, AND
   *   - we are within 15 minutes of (or past) the reservation's start time, AND
   *   - the reservation isn't already linked to an active order on the table
   *     (once "Start Order" has been hit from the Reservations tab, the order
   *      itself keeps the table occupied through to billing).
   *
   * The set is recomputed every time `nowMs` ticks (1 s) so the lock window
   * engages live without needing an explicit refetch.
   */
  const lockedReservedTableIds = useMemo(() => {
    const locked = new Set<number>();
    if (!reservationsServiceDate || reservedTableMap.size === 0) {
      return locked;
    }
    for (const [tableId, r] of reservedTableMap) {
      const hasActiveOrder = (ordersByTable.get(tableId) ?? []).some((o) =>
        ACTIVE.has(o.status)
      );
      if (hasActiveOrder) {
        continue;
      }
      // ARRIVED + LATE are already in-progress and always lock the table even
      // if Start Order hasn't materialised an order yet.
      if (r.status === "ARRIVED" || r.status === "LATE") {
        locked.add(tableId);
        continue;
      }
      if (r.status !== "PENDING" && r.status !== "CONFIRMED") {
        continue;
      }
      const startMs = Date.parse(`${reservationsServiceDate}T${r.start_time}`);
      if (!Number.isFinite(startMs)) {
        continue;
      }
      const lockFromMs = startMs - 15 * 60_000;
      const lockUntilMs = startMs + r.duration_minutes * 60_000;
      if (nowMs >= lockFromMs && nowMs <= lockUntilMs) {
        locked.add(tableId);
      }
    }
    return locked;
  }, [reservedTableMap, reservationsServiceDate, nowMs, ordersByTable]);

  const reservationLabelMap = useMemo(() => {
    const m = new Map<number, string>();
    for (const [tid, r] of reservedTableMap) {
      const lockTag = lockedReservedTableIds.has(tid) ? " · LOCKED" : "";
      m.set(
        tid,
        `${r.guest_name} · ${r.start_time} (${r.duration_minutes}m) · ${r.party_size} pax${lockTag}`
      );
    }
    return m;
  }, [reservedTableMap, lockedReservedTableIds]);

  const openPosFromOrder = useCallback(
    (o: OrderRow): void => {
      setOrdersDetail(null);
      setPosContext({
        orderId: o.id,
        orderType: o.order_type,
        tableName: o.table_name,
        customerName: o.customer_name,
        tokenNumber: o.token_number,
      });
    },
    [setPosContext, setOrdersDetail]
  );

  const openOrderDetail = useCallback(
    (o: OrderRow): void => {
      setOrdersDetail({ kind: "active", orderId: o.id });
    },
    [setOrdersDetail]
  );

  const tryOpenTableOrder = useCallback(
    (tableId: number, tableName: string): void => {
      const list = (ordersByTable.get(tableId) ?? []).filter((o) => ACTIVE.has(o.status));
      if (list.length === 0) {
        if (lockedReservedTableIds.has(tableId)) {
          const r = reservedTableMap.get(tableId);
          const who = r ? `${r.guest_name} at ${r.start_time}` : "an upcoming reservation";
          showError(
            `${tableName} is reserved for ${who}. Open it from the Reservations tab — Start Order.`
          );
          return;
        }
        if (!token || !canCreate) {
          return;
        }
        setCaptureDineIn({ tableId, tableName });
        return;
      }
      if (list.length > 1) {
        setTablePickerId(tableId);
        return;
      }
      const single = list[0]!;
      const st = useOrdersStore.getState();
      if (st.isHeld(single.id) && st.stagedCount(single.id) > 0) {
        setResumeTarget({ ...single, table_name: single.table_name ?? tableName });
        setResumeOpen(true);
        return;
      }
      if (!hasPersistedLines(single)) {
        st.clearStagedLinesOnly(single.id);
        setCaptureDineIn({
          tableId,
          tableName,
          replaceOrderId: single.id,
        });
        return;
      }
      openOrderDetail({ ...single, table_name: single.table_name ?? tableName });
    },
    [
      ordersByTable,
      lockedReservedTableIds,
      reservedTableMap,
      token,
      canCreate,
      fetchOrders,
      openPosFromOrder,
      openOrderDetail,
      showError,
      showSuccess,
      setCaptureDineIn,
    ]
  );

  const tableVisual = (tableId: number): "available" | "active" | "billing" => {
    const list = (ordersByTable.get(tableId) ?? []).filter(hasPersistedLines);
    if (list.length === 0) {
      return "available";
    }
    const hasKitchen = list.some((o) => o.status === "PENDING" || o.status === "IN_PROCESS");
    if (hasKitchen) {
      return "active";
    }
    if (list.every((o) => o.status === "COMPLETED" || o.status === "BILLED")) {
      return "billing";
    }
    return "active";
  };

  if (isKitchenOnly) {
    return <KitchenView nowMs={nowMs} />;
  }

  if (posContext) {
    return (
      <PosOrderMenuView
        canSendKot={canSendKot}
        onKotSuccess={() => {
          void fetchOrders();
          void fetchTables();
        }}
        onBack={() => {
          void fetchOrders();
          void fetchTables();
        }}
      />
    );
  }

  if (ordersDetail) {
    return (
      <div className="flex min-h-0 flex-1 gap-4">
        <nav className="flex w-48 shrink-0 flex-col gap-0.5 rounded-xl border border-bg-modal bg-bg-card p-2">
          {(
            [
              { id: "ALL" as const, label: "ALL" },
              { id: "TAKEAWAY" as const, label: "TAKEAWAY" },
              { id: "DELIVERY" as const, label: "DELIVERY" },
              { id: "HISTORY" as const, label: "HISTORY" },
              { id: "KITCHEN" as const, label: "KITCHEN" },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              className={`rounded-lg px-3 py-2.5 text-left text-sm font-medium transition-colors ${
                tab === item.id ? "border-l-4 border-accent bg-bg-modal/80 pl-2 text-fg-white" : "text-fg-muted hover:bg-bg-modal/40"
              }`}
              onClick={() => {
                setTab(item.id);
                setOrdersDetail(null);
              }}
            >
              {item.label}
            </button>
          ))}
        </nav>
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <OrderDetailPanel
            orderId={ordersDetail.orderId}
            mode={ordersDetail.kind}
            token={token}
            currencySymbol={currencySymbol}
            timezone={timezone}
            nowMs={nowMs}
            canMarkComplete={canMarkOrderCompleted}
            canCancel={canCancelOrder}
            canGenerateBill={canMarkOrderCompleted}
            onBack={() => {
              setOrdersDetail(null);
              void fetchOrders();
              void fetchTables();
            }}
            onAddItems={
              ordersDetail.kind === "active"
                ? () => {
                    const o = orders.find((x) => x.id === ordersDetail.orderId);
                    if (o) {
                      openPosFromOrder(o);
                    }
                  }
                : undefined
            }
            onUpdated={() => {
              void fetchOrders();
              void fetchTables();
            }}
            showSuccess={showSuccess}
            showError={showError}
          />
        </div>
      </div>
    );
  }

  const subNavItems: { id: OrdersTab; label: string }[] = [
    { id: "ALL", label: "ALL" },
    ...(hasTakeaway ? [{ id: "TAKEAWAY" as const, label: "TAKEAWAY" }] : []),
    ...(hasDelivery ? [{ id: "DELIVERY" as const, label: "DELIVERY" }] : []),
    { id: "RESERVATIONS", label: "RESERVATIONS" },
    { id: "HISTORY", label: "HISTORY" },
    { id: "KITCHEN", label: "KITCHEN" },
  ];

  const takeawayList = orders.filter((o) => o.order_type === "TAKEAWAY" && ACTIVE.has(o.status));
  const deliveryList = orders.filter((o) => o.order_type === "DELIVERY" && ACTIVE.has(o.status));
  const qsrOrders = hasTakeaway ? takeawayList : [];

  return (
    <div className="flex min-h-0 flex-1 gap-4">
      <nav className="flex w-48 shrink-0 flex-col gap-0.5 rounded-xl border border-bg-modal bg-bg-card p-2">
        {subNavItems.map((item) => (
          <button
            key={item.id}
            type="button"
            className={`rounded-lg px-3 py-2.5 text-left text-sm font-medium transition-colors ${
              tab === item.id ? "border-l-4 border-accent bg-bg-modal/80 pl-2 text-fg-white" : "text-fg-muted hover:bg-bg-modal/40"
            }`}
            onClick={() => setTab(item.id)}
          >
            {item.label}
          </button>
        ))}
      </nav>

      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl bg-bg-page p-1">
        {tab === "HISTORY" ? (
          <HistoryTab
            token={token}
            currencySymbol={currencySymbol}
            onOpenOrder={(id) => setOrdersDetail({ kind: "history", orderId: id })}
          />
        ) : tab === "RESERVATIONS" ? (
          <ReservationsTab />
        ) : tab === "KITCHEN" ? (
          <KitchenView nowMs={nowMs} />
        ) : tab === "TAKEAWAY" && hasTakeaway ? (
          <OrderCardsGrid
            orders={takeawayList}
            nowMs={nowMs}
            currencySymbol={currencySymbol}
            onOpen={(o) => openOrderDetail(o)}
            variant="takeaway"
          />
        ) : tab === "DELIVERY" && hasDelivery ? (
          <OrderCardsGrid
            orders={deliveryList}
            nowMs={nowMs}
            currencySymbol={currencySymbol}
            onOpen={(o) => openOrderDetail(o)}
            variant="delivery"
          />
        ) : tab === "ALL" && showTablesTab ? (
          <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3">
            <div className="overflow-x-auto py-4">
              <div className="flex w-max min-w-full flex-nowrap gap-3">
                {hasDineIn ? (
                  <button
                    type="button"
                    className="flex h-12 min-w-[148px] items-center gap-2.5 rounded-lg border-[1.5px] border-accent bg-[rgba(232,124,108,0.12)] px-4 text-fg-white transition-colors hover:bg-[rgba(232,124,108,0.12)]"
                  >
                    <LayoutGrid className="h-[18px] w-[18px] text-accent" />
                    <span className="text-[13px] font-medium text-fg-white">Dine In</span>
                  </button>
                ) : null}
                {hasTakeaway ? (
                  <button
                    type="button"
                    className="flex h-12 min-w-[148px] items-center gap-2.5 rounded-lg border-[1.5px] border-dashed border-accent bg-transparent px-4 text-fg-white transition-colors hover:bg-[rgba(232,124,108,0.08)]"
                    onClick={() => setTakeawayOpen(true)}
                  >
                    <ShoppingBag className="h-[18px] w-[18px] text-accent" />
                    <span className="text-[13px] font-medium text-fg-white">New Takeaway</span>
                  </button>
                ) : null}
                {hasDelivery ? (
                  <button
                    type="button"
                    className="flex h-12 min-w-[148px] items-center gap-2.5 rounded-lg border-[1.5px] border-dashed border-accent bg-transparent px-4 text-fg-white transition-colors hover:bg-[rgba(232,124,108,0.08)]"
                    onClick={() => setDeliveryOpen(true)}
                  >
                    <Truck className="h-[18px] w-[18px] text-accent" />
                    <span className="text-[13px] font-medium text-fg-white">New Delivery</span>
                  </button>
                ) : null}
              </div>
            </div>
            <div className="flex h-11 shrink-0 items-end gap-1 overflow-x-auto border-b border-bg-modal pb-px">
              {(layout?.floors ?? []).map((f) => (
                <button
                  key={f.id}
                  type="button"
                  className={cn(
                    "shrink-0 rounded-t-md px-4 py-2 text-sm font-medium transition-colors",
                    f.id === activeFloorId ? "bg-fg-red text-fg-white" : "text-fg-muted hover:bg-bg-modal/50"
                  )}
                  onClick={() => setActiveFloorId(f.id)}
                >
                  {f.name}
                </button>
              ))}
            </div>
            <FloorPlanStage
              floor={activeFloor}
              onTableClick={(id, name) => tryOpenTableOrder(id, name)}
              onBanquetClick={(id) => {
                if (!canBookBanquet) {
                  return;
                }
                navigate(`/orders/banquet/${id}/book`);
              }}
              loadBanquetBookings={async (banquetId) => {
                const data = await apiGet<{ bookings: { startTime: string; endTime: string }[] }>(
                  `/api/banquets/${banquetId}/bookings`,
                  token
                );
                return (data.bookings ?? []).map((b) => ({ start_time: b.startTime, end_time: b.endTime }));
              }}
              reservedTableMap={reservationLabelMap}
              lockedReservedTableIds={lockedReservedTableIds}
            />
          </div>
        ) : (
          <AllSectionGrid
            businessType={businessType}
            hasTakeaway={hasTakeaway}
            hasDelivery={hasDelivery}
            tables={tables}
            ordersByTable={ordersByTable}
            qsrOrders={qsrOrders}
            nowMs={nowMs}
            currencySymbol={currencySymbol}
            tableVisual={tableVisual}
            onTableClick={(t) => tryOpenTableOrder(t.id, t.name)}
            onNewTakeaway={() => setTakeawayOpen(true)}
            onNewDelivery={() => setDeliveryOpen(true)}
            onNewQsr={() => setQsrOpen(true)}
            onOpenTakeawayOrder={(o) => openOrderDetail(o)}
            heldAtByOrderId={heldAtByOrderId}
          />
        )}
      </div>

      <NewTakeawayModal
        open={takeawayOpen}
        token={token}
        customFieldDefs={[]}
        onClose={() => setTakeawayOpen(false)}
        onCreated={(o) => {
          setTakeawayOpen(false);
          void fetchOrders();
          openPosFromOrder(o);
        }}
        showError={showError}
      />
      <NewDeliveryModal
        open={deliveryOpen}
        token={token}
        customFieldDefs={[]}
        onClose={() => setDeliveryOpen(false)}
        onCreated={(o) => {
          setDeliveryOpen(false);
          void fetchOrders();
          openPosFromOrder(o);
        }}
        showError={showError}
      />
      <NewQsrModal
        open={qsrOpen}
        token={token}
        customFieldDefs={[]}
        onClose={() => setQsrOpen(false)}
        onCreated={(o) => {
          setQsrOpen(false);
          void fetchOrders();
          openPosFromOrder(o);
        }}
        showError={showError}
      />

      {captureDineIn ? (
        <OrderCustomerCaptureModal
          open
          onClose={() => setCaptureDineIn(null)}
          token={token}
          title={formatTableLabel(captureDineIn.tableName)}
          subtitle={
            captureDineIn.replaceOrderId != null
              ? "This table already has an empty order with no items sent. Enter customer details again to continue (or use Guest). Search by name to link an existing profile."
              : "Enter the customer’s name and phone before taking the order. Use Search customer by name to find an existing profile; each new phone number still creates a profile when you save."
          }
          confirmLabel={captureDineIn.replaceOrderId != null ? "Continue to menu" : "Start Order"}
          showError={showError}
          customFieldDefs={[]}
          onSubmit={async (p) => {
            const { tableId, tableName, replaceOrderId } = captureDineIn;
            if (replaceOrderId != null) {
              const res = await apiPut<{ order: OrderRow }>(
                `/api/orders/${replaceOrderId}/customer`,
                {
                  guest_order: p.guest_order,
                  customer_name: p.guest_order ? (p.customer_name.trim() || null) : p.customer_name,
                  customer_phone: p.guest_order ? (p.customer_phone || null) : p.customer_phone,
                  customer_id: p.customer_id,
                  custom_fields: p.custom_fields ?? {},
                },
                token
              );
              setCaptureDineIn(null);
              showSuccess("Customer details updated.");
              await fetchOrders();
              openPosFromOrder({ ...res.order, table_name: tableName });
              return;
            }
            const res = await apiPost<{ order: OrderRow }>(
              "/api/orders",
              {
                order_type: "DINE_IN",
                table_id: tableId,
                guest_order: p.guest_order,
                customer_name: p.guest_order ? (p.customer_name.trim() || null) : p.customer_name,
                customer_phone: p.guest_order ? (p.customer_phone || null) : p.customer_phone,
                customer_id: p.customer_id,
                custom_fields: p.custom_fields ?? {},
              },
              token
            );
            setCaptureDineIn(null);
            showSuccess("Order started.");
            await fetchOrders();
            openPosFromOrder({ ...res.order, table_name: tableName });
          }}
        />
      ) : null}

      <Dialog.Root open={resumeOpen} onOpenChange={(o) => !o && setResumeOpen(false)}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-[70] bg-bg-modal/60" />
          <Dialog.Content className="fixed left-1/2 top-1/2 z-[80] w-full max-w-md -translate-x-1/2 -translate-y-1/2 rounded-lg border border-bg-modal bg-bg-modal p-6 shadow-xl">
            <Dialog.Title className="text-lg font-semibold text-fg-white">Resume Order</Dialog.Title>
            <p className="mt-2 text-sm text-fg-muted">This table has a pending order.</p>
            <div className="mt-6 flex flex-col gap-2">
              <Button
                type="button"
                className="w-full bg-accent text-bg-page hover:brightness-110"
                onClick={() => {
                  if (resumeTarget) {
                    resumeOrder(resumeTarget.id);
                    openPosFromOrder(resumeTarget);
                  }
                  setResumeOpen(false);
                  setResumeTarget(null);
                }}
              >
                Resume
              </Button>
              <Button
                type="button"
                variant="secondary"
                className="w-full"
                onClick={() => {
                  if (!resumeTarget || !token) {
                    setResumeOpen(false);
                    return;
                  }
                  const tid = resumeTarget.table_id;
                  const tname = resumeTarget.table_name;
                  if (tid === null) {
                    setResumeOpen(false);
                    return;
                  }
                  clearStagedItems(resumeTarget.id);
                  resumeOrder(resumeTarget.id);
                  setResumeOpen(false);
                  setResumeTarget(null);
                  setCaptureDineIn({ tableId: tid, tableName: tname ?? `Table ${tid}` });
                }}
              >
                Start New Order
              </Button>
              <Button type="button" variant="ghost" className="w-full" onClick={() => setResumeOpen(false)}>
                Cancel
              </Button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      <Dialog.Root open={tablePickerId !== null} onOpenChange={(o) => !o && setTablePickerId(null)}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-[70] bg-bg-modal/60" />
          <Dialog.Content className="fixed left-1/2 top-1/2 z-[80] w-full max-w-sm -translate-x-1/2 -translate-y-1/2 rounded-lg border border-bg-modal bg-bg-modal p-6 shadow-xl">
            <Dialog.Title className="text-lg font-semibold text-fg-white">Select order</Dialog.Title>
            <div className="mt-4 flex flex-col gap-2">
              {tablePickerId !== null
                ? (ordersByTable.get(tablePickerId) ?? []).map((o) => (
                    <Button
                      key={o.id}
                      type="button"
                      variant="secondary"
                      className="w-full justify-start"
                      onClick={() => {
                        setTablePickerId(null);
                        const t = tables.find((x) => x.id === tablePickerId);
                        const st = useOrdersStore.getState();
                        if (st.isHeld(o.id) && st.stagedCount(o.id) > 0) {
                          setResumeTarget({ ...o, table_name: o.table_name ?? t?.name ?? null });
                          setResumeOpen(true);
                        } else if (!hasPersistedLines(o)) {
                          openPosFromOrder({ ...o, table_name: o.table_name ?? t?.name ?? null });
                        } else {
                          openOrderDetail({ ...o, table_name: o.table_name ?? t?.name ?? null });
                        }
                      }}
                    >
                      Order #{o.id} · {orderStatusBadge(o.status).label}
                    </Button>
                  ))
                : null}
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
};

function AllSectionGrid({
  businessType,
  hasTakeaway,
  hasDelivery,
  tables,
  ordersByTable,
  qsrOrders,
  nowMs,
  currencySymbol,
  tableVisual,
  onTableClick,
  onNewTakeaway,
  onNewDelivery,
  onNewQsr,
  onOpenTakeawayOrder,
  heldAtByOrderId,
}: {
  businessType: string;
  hasTakeaway: boolean;
  hasDelivery: boolean;
  tables: TableRow[];
  ordersByTable: Map<number, OrderRow[]>;
  qsrOrders: OrderRow[];
  nowMs: number;
  currencySymbol: string;
  tableVisual: (tableId: number) => "available" | "active" | "billing";
  onTableClick: (t: TableRow) => void;
  onNewTakeaway: () => void;
  onNewDelivery: () => void;
  onNewQsr: () => void;
  onOpenTakeawayOrder: (o: OrderRow) => void;
  heldAtByOrderId: Record<number, number>;
}): JSX.Element {
  const showDineInTables = businessType === "DINE_IN";
  const hasOnlyTakeaway = hasTakeaway && !hasDelivery;

  const outletCard = (
    <section className="rounded-xl border border-bg-modal bg-bg-card p-5">
      <h2 className="text-lg font-medium text-fg-white">{hasOnlyTakeaway ? "New order" : "Outlet types"}</h2>
      <p className="mt-1 text-sm text-fg-muted">
        {hasOnlyTakeaway
          ? "Start a counter order and assign a token."
          : "Start a takeaway or delivery order without a table."}
      </p>
      <div className="mt-4 flex flex-wrap gap-4">
        {hasOnlyTakeaway ? (
          <ActionCard icon={<ShoppingBag className="h-10 w-10" />} label="New Order" onClick={onNewQsr} />
        ) : (
          <>
            {hasTakeaway ? (
              <ActionCard icon={<ShoppingBag className="h-10 w-10" />} label="New Takeaway" onClick={onNewTakeaway} />
            ) : null}
            {hasDelivery ? (
              <ActionCard icon={<Truck className="h-10 w-10" />} label="New Delivery" onClick={onNewDelivery} />
            ) : null}
          </>
        )}
      </div>
    </section>
  );

  const tablesCard =
    showDineInTables && tables.length > 0 ? (
      <section className="rounded-xl border border-bg-modal bg-bg-card p-5">
        <h2 className="text-lg font-medium text-fg-white">Tables</h2>
        <p className="mt-1 text-sm text-fg-muted">Tap a table to open an order or start a new one.</p>
        <div className="mt-4 grid grid-cols-2 gap-4 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
          {tables.map((t) => {
            const list = ordersByTable.get(t.id) ?? [];
            const withLines = list.filter(hasPersistedLines);
            const vis = tableVisual(t.id);
            const border =
              vis === "available"
                ? "border-green-500/70"
                : vis === "billing"
                  ? "border-amber-500/80"
                  : "border-fg-red/70";
            const heldOrder = list.find((o) => {
              const st = useOrdersStore.getState();
              return st.isHeld(o.id) && st.stagedCount(o.id) > 0;
            });
            const primary = withLines[0];
            return (
              <div key={t.id} className={list.length > 1 ? "relative" : ""}>
                {list.length > 1 ? (
                  <span className="absolute -right-1 -top-1 z-10 rounded bg-bg-modal px-1.5 py-0.5 text-[10px] font-semibold text-fg-white shadow-md">
                    {list.length} orders
                  </span>
                ) : null}
                <button
                  type="button"
                  onClick={() => onTableClick(t)}
                  className={`relative flex min-h-[120px] w-full flex-col items-center justify-center rounded-lg border-2 bg-bg-card p-4 text-center shadow-sm transition-colors hover:brightness-110 ${border} ${
                    list.length > 1 ? "shadow-[4px_4px_0_0_rgba(0,0,0,0.25)]" : ""
                  }`}
                >
                  <span className="text-lg font-bold text-fg-white">{t.name}</span>
                  {!primary ? (
                    <span className="mt-2 text-sm text-fg-muted">Available</span>
                  ) : (
                    <>
                      <span className={`mt-2 rounded px-2 py-0.5 text-xs font-medium ${orderStatusBadge(primary.status).className}`}>
                        {orderStatusBadge(primary.status).label}
                      </span>
                      <span className="mt-1 text-xs text-fg-muted">{formatRunningElapsed(primary.created_at, nowMs)}</span>
                      {heldOrder ? (
                        <span className="mt-2 rounded bg-fg-yellow/25 px-2 py-0.5 text-xs font-medium text-fg-yellow">
                          {formatHeldAgo(heldAtByOrderId[heldOrder.id] ?? nowMs, nowMs)}
                        </span>
                      ) : null}
                    </>
                  )}
                </button>
              </div>
            );
          })}
        </div>
      </section>
    ) : null;

  const qsrOpenOrdersCard =
    hasTakeaway && !hasDelivery && qsrOrders.length > 0 ? (
      <section className="rounded-xl border border-bg-modal bg-bg-card p-5">
        <h2 className="text-lg font-medium text-fg-white">Open orders</h2>
        <p className="mt-1 text-sm text-fg-muted">Counter orders for today. Tap to open.</p>
        <div className="mt-4 grid grid-cols-2 gap-4 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
          {qsrOrders.map((o) => (
            <button
              key={o.id}
              type="button"
              onClick={() => onOpenTakeawayOrder(o)}
              className="flex min-h-[120px] flex-col items-center justify-center rounded-lg border-2 border-fg-red/60 bg-bg-card p-4 text-center transition-colors hover:border-accent"
            >
              <span className="text-2xl font-bold text-accent">Token #{o.token_number ?? "—"}</span>
              <span className="mt-2 text-xs text-fg-muted">{formatRunningElapsed(o.created_at, nowMs)}</span>
              {o.total_paise > 0 ? (
                <span className="mt-1 text-sm text-fg-muted">{formatMoney(currencySymbol, o.total_paise)}</span>
              ) : null}
            </button>
          ))}
        </div>
      </section>
    ) : hasTakeaway && !hasDelivery ? (
      <section className="rounded-xl border border-bg-modal bg-bg-card p-5">
        <h2 className="text-lg font-medium text-fg-white">Open orders</h2>
        <p className="mt-1 text-sm text-fg-muted">No active counter orders right now.</p>
      </section>
    ) : null;

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      {outletCard}
      {tablesCard}
      {qsrOpenOrdersCard}
    </div>
  );
}

function TablesOnlyGrid({
  tables,
  ordersByTable,
  nowMs,
  tableVisual,
  onTableClick,
  heldAtByOrderId,
}: {
  tables: TableRow[];
  ordersByTable: Map<number, OrderRow[]>;
  nowMs: number;
  tableVisual: (tableId: number) => "available" | "active" | "billing";
  onTableClick: (t: TableRow) => void;
  heldAtByOrderId: Record<number, number>;
}): JSX.Element {
  return (
    <div className="grid grid-cols-2 gap-4 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
      {tables.map((t) => {
        const list = ordersByTable.get(t.id) ?? [];
        const withLines = list.filter(hasPersistedLines);
        const vis = tableVisual(t.id);
        const border =
          vis === "available" ? "border-green-500/70" : vis === "billing" ? "border-amber-500/80" : "border-fg-red/70";
        const bgTint = vis === "available" ? "bg-green-500/5" : "bg-bg-card";
        const primary = withLines[0];
        const heldOrder = list.find((o) => {
          const st = useOrdersStore.getState();
          return st.isHeld(o.id) && st.stagedCount(o.id) > 0;
        });
        return (
          <button
            key={t.id}
            type="button"
            onClick={() => onTableClick(t)}
            className={`flex min-h-[120px] flex-col items-center justify-center rounded-lg border-2 p-4 text-center transition-colors hover:brightness-110 ${border} ${bgTint}`}
          >
            <span className="text-lg font-bold text-fg-white">{t.name}</span>
            <span className="mt-1 text-sm text-fg-muted">{t.seats} seats</span>
            {!primary ? (
              <span className="mt-2 text-sm text-fg-muted">Available</span>
            ) : (
              <>
                <span className={`mt-2 rounded px-2 py-0.5 text-xs font-medium ${orderStatusBadge(primary.status).className}`}>
                  {orderStatusBadge(primary.status).label}
                </span>
                <span className="mt-1 text-xs text-fg-muted">{formatRunningElapsed(primary.created_at, nowMs)}</span>
                {heldOrder ? (
                  <span className="mt-2 rounded bg-fg-yellow/25 px-2 py-0.5 text-xs text-fg-yellow">
                    {formatHeldAgo(heldAtByOrderId[heldOrder.id] ?? nowMs, nowMs)}
                  </span>
                ) : null}
              </>
            )}
          </button>
        );
      })}
    </div>
  );
}

function OrderCardsGrid({
  orders,
  nowMs,
  currencySymbol,
  onOpen,
  variant,
}: {
  orders: OrderRow[];
  nowMs: number;
  currencySymbol: string;
  onOpen: (o: OrderRow) => void;
  variant: "takeaway" | "delivery";
}): JSX.Element {
  if (orders.length === 0) {
    return <div className="py-16 text-center text-fg-muted">No active orders.</div>;
  }
  return (
    <div className="grid grid-cols-2 gap-4 md:grid-cols-3 lg:grid-cols-4">
      {orders.map((o) => {
        const sb = orderStatusBadge(o.status);
        return (
          <button
            key={o.id}
            type="button"
            onClick={() => onOpen(o)}
            className="flex min-h-[100px] flex-col items-start rounded-lg border-2 border-fg-red/60 bg-bg-card p-4 text-left hover:border-accent"
          >
            <span className="font-semibold text-fg-white">
              {o.customer_name?.trim() || o.customer_phone || `Order #${o.id}`}
            </span>
            {variant === "delivery" ? (
              <div className="mt-2 flex flex-wrap gap-2 text-xs">
                <span
                  className={`rounded px-2 py-0.5 font-medium ${
                    o.payment_status === "PAID" ? "bg-fg-green/20 text-fg-green" : "bg-fg-red/20 text-fg-red"
                  }`}
                >
                  {o.payment_status === "PAID" ? "PAID" : "NOT PAID"}
                </span>
              </div>
            ) : null}
            {o.delivery_person ? <span className="mt-1 text-sm text-fg-muted">Rider: {o.delivery_person}</span> : null}
            <span className={`mt-2 rounded px-2 py-0.5 text-xs font-medium ${sb.className}`}>{sb.label}</span>
            <span className="mt-1 text-xs text-fg-muted">{formatRunningElapsed(o.created_at, nowMs)}</span>
            {o.total_paise > 0 ? (
              <span className="mt-2 text-sm text-fg-muted">{formatMoney(currencySymbol, o.total_paise)}</span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}

function ActionCard({
  icon,
  label,
  onClick,
}: {
  icon: ReactNode;
  label: string;
  onClick: () => void;
}): JSX.Element {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex min-h-[120px] flex-col items-center justify-center gap-3 rounded-lg border-2 border-dashed border-accent bg-bg-card p-4 text-accent transition-colors hover:brightness-110"
    >
      {icon}
      <span className="text-sm font-semibold text-fg-white">{label}</span>
    </button>
  );
}

function NewTakeawayModal({
  open,
  token,
  customFieldDefs,
  onClose,
  onCreated,
  showError,
}: {
  open: boolean;
  token: string | null;
  customFieldDefs: CustomFieldDef[];
  onClose: () => void;
  onCreated: (o: OrderRow) => void;
  showError: (m: string) => void;
}): JSX.Element {
  return (
    <OrderCustomerCaptureModal
      open={open}
      onClose={onClose}
      token={token}
      title="New Takeaway Order"
      subtitle="Name and contact phone link this order to a customer profile. Search by name to pick an existing customer; new numbers create a profile when you start the order."
      confirmLabel="Start Order"
      showError={showError}
      customFieldDefs={customFieldDefs}
      onSubmit={async (p) => {
        const res = await apiPost<{ order: OrderRow }>(
          "/api/orders",
          {
            order_type: "TAKEAWAY",
            guest_order: p.guest_order,
            customer_name: p.guest_order ? (p.customer_name.trim() || null) : p.customer_name,
            customer_phone: p.guest_order ? (p.customer_phone || null) : p.customer_phone,
            customer_id: p.customer_id,
            custom_fields: p.custom_fields ?? {},
          },
          token
        );
        onCreated(res.order);
      }}
    />
  );
}

/**
 * Delivery customers must supply a phone (unless they're a guest), and like
 * every other customer-phone entry-point the rule is strict 10 digits.
 */
const deliveryPhoneValid = (s: string): boolean => isValidPhone(s);

function NewDeliveryModal({
  open,
  token,
  customFieldDefs,
  onClose,
  onCreated,
  showError,
}: {
  open: boolean;
  token: string | null;
  customFieldDefs: CustomFieldDef[];
  onClose: () => void;
  onCreated: (o: OrderRow) => void;
  showError: (m: string) => void;
}): JSX.Element {
  const currencySymbol = useSettingsStore((s) => s.outlet.currencySymbol ?? "₹");
  const setCustomerSearchResults = useCustomersStore((s) => s.setCustomerSearchResults);
  const [guest, setGuest] = useState(false);
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [address, setAddress] = useState("");
  const [rider, setRider] = useState("");
  const [customerId, setCustomerId] = useState<number | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [customerSearchQuery, setCustomerSearchQuery] = useState("");
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchHits, setSearchHits] = useState<CustomerSearchHit[]>([]);
  const [searchNoMatch, setSearchNoMatch] = useState(false);
  const [linkedFromSearch, setLinkedFromSearch] = useState(false);
  const [customValues, setCustomValues] = useState<Record<string, unknown>>({});

  useEffect(() => {
    if (!open) {
      setGuest(false);
      setName("");
      setPhone("");
      setAddress("");
      setRider("");
      setCustomerId(null);
      setSearchOpen(false);
      setCustomerSearchQuery("");
      setSearchLoading(false);
      setSearchHits([]);
      setSearchNoMatch(false);
      setLinkedFromSearch(false);
      setCustomValues({});
      setCustomerSearchResults([]);
    }
  }, [open, setCustomerSearchResults]);

  const runCustomerSearch = async (): Promise<void> => {
    if (!token || !customerSearchQuery.trim()) {
      return;
    }
    setSearchLoading(true);
    setSearchNoMatch(false);
    setSearchHits([]);
    try {
      const res = await apiGet<{
        customers: {
          id: number;
          name: string;
          phone: string | null;
          total_spend: number;
          visit_count: number;
        }[];
      }>(
        `/api/customers?search=${encodeURIComponent(customerSearchQuery.trim())}&limit=10&page=1&status=active`,
        token
      );
      const list = res.customers ?? [];
      const hits: CustomerSearchHit[] = list.map((c) => ({
        id: c.id,
        name: c.name,
        phone: c.phone,
        total_spend: c.total_spend,
        visit_count: c.visit_count,
      }));
      setCustomerSearchResults(hits);
      setSearchHits(hits);
      setSearchNoMatch(hits.length === 0);
    } catch (e) {
      showError(e instanceof ApiError ? e.message : "Search failed.");
    } finally {
      setSearchLoading(false);
    }
  };

  const useSearchHit = (c: CustomerSearchHit): void => {
    setCustomerId(c.id);
    setName(c.name);
    setPhone(c.phone ?? "");
    setLinkedFromSearch(true);
    setSearchOpen(false);
    setSearchHits([]);
    setSearchNoMatch(false);
  };

  const submit = async (): Promise<void> => {
    if (!token) {
      return;
    }
    if (!guest) {
      if (!name.trim()) {
        showError("Customer name is required.");
        return;
      }
      if (!deliveryPhoneValid(phone)) {
        showError(PHONE_VALIDATION_MESSAGE);
        return;
      }
    }
    try {
      const normalizedPhone = normalizePhoneDigits(phone);
      const res = await apiPost<{ order: OrderRow }>(
        "/api/orders",
        {
          order_type: "DELIVERY",
          guest_order: guest,
          customer_id: customerId,
          customer_name: guest ? (name.trim() || null) : name.trim(),
          customer_phone: guest ? (phone.trim() || null) : normalizedPhone,
          delivery_address: address.trim() || null,
          delivery_person: rider.trim() || null,
          custom_fields: normalizeCustomFieldValues(customFieldDefs, customValues),
        },
        token
      );
      onCreated(res.order);
    } catch (e) {
      showError(e instanceof ApiError ? e.message : "Could not create order.");
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={(o) => !o && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[70] bg-bg-modal/60" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-[80] w-full max-w-md -translate-x-1/2 -translate-y-1/2 rounded-lg border border-bg-modal bg-bg-modal p-6 shadow-xl">
          <Dialog.Title className="text-lg font-semibold text-fg-white">New Delivery Order</Dialog.Title>
          <div className="mt-4 max-h-[70vh] space-y-3 overflow-y-auto">
            <label className="flex cursor-pointer items-center gap-2 text-sm text-fg-muted">
              <input type="checkbox" checked={guest} onChange={(e) => setGuest(e.target.checked)} />
              Guest — no customer profile
            </label>
            <div className="flex flex-wrap items-center gap-2">
              <Input
                className="min-w-0 flex-1"
                placeholder={guest ? "Customer name (optional)" : "Customer name *"}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
              {linkedFromSearch ? (
                <span className="shrink-0 rounded bg-fg-green/20 px-2 py-1 text-xs text-fg-green">
                  Linked to existing customer profile.
                </span>
              ) : null}
            </div>
            <Input
              placeholder={guest ? "Phone (optional, 10 digits)" : "Contact phone * (10 digits)"}
              value={phone}
              inputMode="numeric"
              maxLength={15}
              onChange={(e) => setPhone(e.target.value)}
              className={!guest && phone.trim() && !deliveryPhoneValid(phone) ? "border-fg-red/60" : ""}
            />
            {!guest && phone.trim() && !deliveryPhoneValid(phone) ? (
              <p className="text-xs text-fg-red">{PHONE_VALIDATION_MESSAGE}</p>
            ) : null}
            <Input placeholder="Delivery address (optional)" value={address} onChange={(e) => setAddress(e.target.value)} />
            <Input placeholder="Delivery person name" value={rider} onChange={(e) => setRider(e.target.value)} />
            {customFieldDefs.length > 0 ? (
              <div className="space-y-2 rounded border border-bg-modal/70 p-3">
                <p className="text-xs uppercase tracking-wide text-fg-muted">Additional fields</p>
                {customFieldDefs.map((f) => (
                  <div key={f.id}>
                    <label className="text-xs text-fg-muted">
                      {f.field_name}
                      {f.is_required === 1 ? <span className="text-fg-red"> *</span> : null}
                    </label>
                    {f.field_type === "BOOLEAN" ? (
                      <label className="mt-1 inline-flex items-center gap-2 text-sm text-fg-white">
                        <input
                          type="checkbox"
                          checked={customValues[f.field_name] === true}
                          onChange={(e) => setCustomValues((prev) => ({ ...prev, [f.field_name]: e.target.checked }))}
                        />
                        Yes
                      </label>
                    ) : (
                      <Input
                        className="mt-1"
                        type={f.field_type === "DATE" ? "date" : f.field_type === "NUMBER" ? "number" : "text"}
                        value={String(customValues[f.field_name] ?? "")}
                        onChange={(e) =>
                          setCustomValues((prev) => ({
                            ...prev,
                            [f.field_name]: f.field_type === "NUMBER" ? Number.parseFloat(e.target.value) : e.target.value,
                          }))
                        }
                      />
                    )}
                  </div>
                ))}
              </div>
            ) : null}
            <p className="text-xs text-fg-muted">Search by name to pre-fill an existing customer.</p>
            {!searchOpen ? (
              <Button type="button" variant="secondary" size="sm" onClick={() => setSearchOpen(true)}>
                Search customer by name
              </Button>
            ) : (
              <div className="space-y-3 rounded-md border border-bg-modal/80 bg-bg-page/40 p-3">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs text-fg-muted">Search existing customers by name (optional)</p>
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    onClick={() => {
                      setSearchOpen(false);
                      setCustomerSearchQuery("");
                      setSearchHits([]);
                      setSearchNoMatch(false);
                    }}
                  >
                    Close Search
                  </Button>
                </div>
                <div className="flex gap-2">
                  <Input
                    placeholder="Type customer name…"
                    value={customerSearchQuery}
                    onChange={(e) => setCustomerSearchQuery(e.target.value)}
                  />
                  <Button type="button" variant="secondary" disabled={searchLoading} onClick={() => void runCustomerSearch()}>
                    {searchLoading ? "…" : "Search"}
                  </Button>
                </div>
                {searchHits.length > 0 ? (
                  <ul className="space-y-2">
                    {searchHits.map((c) => (
                      <li
                        key={c.id}
                        className="flex flex-wrap items-center justify-between gap-2 rounded border border-bg-modal bg-bg-card px-3 py-2"
                      >
                        <div>
                          <p className="font-medium text-fg-white">{c.name}</p>
                          {c.phone ? <p className="text-xs text-fg-muted">{c.phone}</p> : null}
                          <p className="text-xs text-fg-muted">
                            Spend {formatMoney(currencySymbol, c.total_spend)} · {c.visit_count} visits
                          </p>
                        </div>
                        <Button type="button" size="sm" className="bg-accent text-bg-page hover:brightness-110" onClick={() => useSearchHit(c)}>
                          Use This Customer
                        </Button>
                      </li>
                    ))}
                  </ul>
                ) : null}
                {searchNoMatch ? (
                  <p className="text-sm text-fg-muted">No match — enter name and phone above.</p>
                ) : null}
                <p className="text-xs text-fg-muted">You can close this panel and continue with entered details.</p>
              </div>
            )}
          </div>
          <div className="mt-6 flex gap-2">
            <Button type="button" variant="secondary" className="flex-1" onClick={onClose}>
              Cancel
            </Button>
            <Button type="button" className="flex-1 bg-accent text-bg-page hover:brightness-110" onClick={() => void submit()}>
              Start Order
            </Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function NewQsrModal({
  open,
  token,
  customFieldDefs,
  onClose,
  onCreated,
  showError,
}: {
  open: boolean;
  token: string | null;
  customFieldDefs: CustomFieldDef[];
  onClose: () => void;
  onCreated: (o: OrderRow) => void;
  showError: (m: string) => void;
}): JSX.Element {
  return (
    <OrderCustomerCaptureModal
      open={open}
      onClose={onClose}
      token={token}
      title="New Counter Order"
      subtitle="Enter customer name and phone (or Guest). Search by name to link an existing profile; new numbers create a customer record."
      confirmLabel="Start Order"
      showError={showError}
      customFieldDefs={customFieldDefs}
      onSubmit={async (p) => {
        const res = await apiPost<{ order: OrderRow }>(
          "/api/orders",
          {
            order_type: "TAKEAWAY",
            guest_order: p.guest_order,
            customer_name: p.guest_order ? (p.customer_name.trim() || null) : p.customer_name,
            customer_phone: p.guest_order ? (p.customer_phone || null) : p.customer_phone,
            customer_id: p.customer_id,
            custom_fields: p.custom_fields ?? {},
          },
          token
        );
        onCreated(res.order);
      }}
    />
  );
}
