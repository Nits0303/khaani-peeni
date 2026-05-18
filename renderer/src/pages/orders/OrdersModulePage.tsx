import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { ArrowRightLeft, GitMerge, LayoutGrid, ShoppingBag, Truck, X } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import { Input } from "@renderer/components/ui/input";
import { ApiError, apiGet, apiPost, apiPut } from "@renderer/lib/api";
import { ensureDeviceId, getDeviceIdSync } from "@renderer/lib/device-id";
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
import { FloorPlanStage, type FloorPlanViewport } from "@renderer/components/floor-plan/FloorPlanStage";
import {
  clearOrdersCanvasViewport,
  loadOrdersCanvasViewport,
  saveOrdersCanvasViewport,
} from "@renderer/lib/orders-canvas-viewport";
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
  const branchId = useAuthStore((s) => s.branchId);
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

  /* ----- Sprint 26 — Merge Tables state ----- */
  type MergeGroup = {
    merge_id: number;
    order_id: number;
    anchor_table_id: number;
    table_ids: number[];
    table_names: string[];
    floor_id: number | null;
    created_at: string;
  };
  const canMergeTables = permissions.includes("CAN_MERGE_TABLES");
  const [mergeGroups, setMergeGroups] = useState<MergeGroup[]>([]);
  const [mergeMode, setMergeMode] = useState(false);
  const [mergeSelectedIds, setMergeSelectedIds] = useState<Set<number>>(() => new Set());
  /** Active-group target when entering the "extend an existing group" flow. */
  const [mergeExtendTarget, setMergeExtendTarget] = useState<MergeGroup | null>(null);
  /** Shown on entry to merge mode if any active groups already exist on the current floor. */
  const [mergeChooserOpen, setMergeChooserOpen] = useState(false);
  const [mergeSubmitting, setMergeSubmitting] = useState(false);
  /** Order panel's "Unmerge" menu drives this — null means closed. */
  const [unmergeTargetGroupId, setUnmergeTargetGroupId] = useState<number | null>(null);
  const [unmergeSubmitting, setUnmergeSubmitting] = useState(false);
  /** Dissolve confirmation — Part 9 of the spec. */
  const [dissolveConfirmId, setDissolveConfirmId] = useState<number | null>(null);
  const [dissolveSubmitting, setDissolveSubmitting] = useState(false);
  /** Sprint 26 follow-up — customer capture for a brand-new merge. The user
   *  fills the same form that the individual dine-in flow uses and the new
   *  shared order is created with their details. */
  const [mergeCapture, setMergeCapture] = useState<{
    tableIds: number[];
    tableNames: string[];
  } | null>(null);

  /* ----- Sprint 27 — Transfer Table state ----- */
  /** True while the staff is mid-transfer. Mutually exclusive with mergeMode. */
  const [transferMode, setTransferMode] = useState(false);
  /** Step 1 selection. null = waiting for source pick; numeric = step 2 (destination). */
  const [transferSourceId, setTransferSourceId] = useState<number | null>(null);
  const [transferSourceName, setTransferSourceName] = useState<string | null>(null);
  /** Step 2 confirmation panel — set when destination is empty. */
  const [transferConfirm, setTransferConfirm] = useState<{
    destinationId: number;
    destinationName: string;
  } | null>(null);
  /** Step 2 occupied warning modal — set when the API replies with a 409 conflict. */
  const [transferOccupiedConflict, setTransferOccupiedConflict] = useState<{
    source_table_id: number;
    source_table_name: string;
    source_order_id: number;
    destination_table_id: number;
    destination_table_name: string;
    destination_order_id: number;
  } | null>(null);
  const [transferSubmitting, setTransferSubmitting] = useState(false);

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

  /** Sprint 26 — live list of active merge groups for the current branch. */
  const fetchMergeGroups = useCallback(async (): Promise<void> => {
    if (!token || !showTablesTab) {
      return;
    }
    try {
      const data = await apiGet<{ groups: MergeGroup[] }>("/api/tables/merge-groups", token);
      setMergeGroups(data.groups ?? []);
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
    void fetchMergeGroups();
  }, [fetchOrders, fetchTables, fetchLayout, fetchMergeGroups]);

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
      void fetchMergeGroups();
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
    const off10 = subscribeRealtimeEvent("TABLES_UNMERGED", refresh);
    // Sprint 27 — Transfer Table events. Both flows refresh everything because
    // the canvas, orders list, merge groups, and tables list can all change.
    const off11 = subscribeRealtimeEvent("TABLE_TRANSFERRED", refresh);
    const off12 = subscribeRealtimeEvent("TABLE_TRANSFER_MERGED", refresh);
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
      off11();
      off12();
    };
  }, [fetchOrders, fetchTables, fetchLayout, fetchMergeGroups]);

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

  const activeFloors = useMemo(
    () => (layout?.floors ?? []).filter((f) => f.is_active),
    [layout]
  );

  const activeFloor = useMemo((): LayoutFloor | null => {
    if (!layout || activeFloorId === null) {
      return null;
    }
    return layout.floors.find((f) => f.id === activeFloorId) ?? null;
  }, [layout, activeFloorId]);

  /** `undefined` = load from localStorage; `null` = cleared (auto-fit after reset). */
  const [ordersViewportOverride, setOrdersViewportOverride] = useState<FloorPlanViewport | null | undefined>(
    undefined
  );

  useEffect(() => {
    setOrdersViewportOverride(undefined);
  }, [activeFloorId]);

  const ordersCanvasInitialViewport = useMemo((): FloorPlanViewport | undefined => {
    if (ordersViewportOverride === null) {
      return undefined;
    }
    if (ordersViewportOverride != null) {
      return ordersViewportOverride;
    }
    return loadOrdersCanvasViewport(branchId, activeFloorId);
  }, [branchId, activeFloorId, ordersViewportOverride]);

  const handleOrdersCanvasViewportChange = useCallback(
    (viewport: FloorPlanViewport): void => {
      saveOrdersCanvasViewport(branchId, activeFloorId, viewport);
    },
    [branchId, activeFloorId]
  );

  const handleOrdersCanvasResetView = useCallback((): void => {
    clearOrdersCanvasViewport(branchId, activeFloorId);
    setOrdersViewportOverride(null);
  }, [branchId, activeFloorId]);

  useEffect(() => {
    if (activeFloorId === null) {
      return;
    }
    const stillVisible = activeFloors.some((f) => f.id === activeFloorId);
    if (!stillVisible) {
      setActiveFloorId(activeFloors[0]?.id ?? null);
    }
  }, [activeFloorId, activeFloors]);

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

  /* ----- Sprint 26 — merge-derived state ----- */

  /** Map of every table_id that already lives in an active merge group → that group. */
  const mergeGroupByTableId = useMemo(() => {
    const m = new Map<number, MergeGroup>();
    for (const g of mergeGroups) {
      for (const id of g.table_ids) {
        m.set(id, g);
      }
    }
    return m;
  }, [mergeGroups]);

  /** Active groups whose member tables are on the current floor (Part 7 of the spec). */
  const activeFloorMergeGroups = useMemo(() => {
    if (!activeFloorId) {
      return [] as MergeGroup[];
    }
    return mergeGroups.filter((g) => g.floor_id === activeFloorId);
  }, [mergeGroups, activeFloorId]);

  /**
   * Tables on the active floor that the staff can pick in Merge Mode. Tables with
   * active orders are intentionally allowed (the server no longer blocks them);
   * we only exclude inactive/locked tables, tables held by an upcoming reservation,
   * and tables that already belong to another active merge group.
   */
  const mergeSelectableIds = useMemo(() => {
    const set = new Set<number>();
    if (!activeFloor) {
      return set;
    }
    for (const s of activeFloor.sections) {
      for (const t of s.tables) {
        if (!t.is_active) continue;
        if (t.canvas_status === "locked") continue;
        if (reservedTableMap.has(t.id)) continue;
        if (mergeGroupByTableId.has(t.id)) continue;
        set.add(t.id);
      }
    }
    return set;
  }, [activeFloor, reservedTableMap, mergeGroupByTableId]);

  /**
   * Sprint 27 — selectable sets for Transfer Mode. Step 1 (pre-source) only allows
   * occupied tables that are NOT in an active merge group. Step 2 (post-source) allows
   * any other table on the floor that is NOT in an active merge group (the destination
   * can be either empty for a simple transfer or occupied for the order-merge flow).
   */
  const transferSelectableIds = useMemo(() => {
    const set = new Set<number>();
    if (!activeFloor) return set;
    if (transferSourceId === null) {
      // Step 1 — only tables with an active order that aren't merged.
      for (const s of activeFloor.sections) {
        for (const t of s.tables) {
          if (!t.is_active) continue;
          if (mergeGroupByTableId.has(t.id)) continue;
          const list = (ordersByTable.get(t.id) ?? []).filter((o) => ACTIVE.has(o.status));
          if (list.length === 0) continue;
          set.add(t.id);
        }
      }
      return set;
    }
    // Step 2 — every active table on the floor except the source and except
    // tables that already live in another merge group.
    for (const s of activeFloor.sections) {
      for (const t of s.tables) {
        if (!t.is_active) continue;
        if (t.id === transferSourceId) continue;
        if (mergeGroupByTableId.has(t.id)) continue;
        set.add(t.id);
      }
    }
    return set;
  }, [activeFloor, transferSourceId, ordersByTable, mergeGroupByTableId]);

  const exitMergeMode = useCallback((): void => {
    setMergeMode(false);
    setMergeChooserOpen(false);
    setMergeExtendTarget(null);
    setMergeSelectedIds(new Set());
    setMergeSubmitting(false);
  }, []);

  const exitTransferMode = useCallback((): void => {
    setTransferMode(false);
    setTransferSourceId(null);
    setTransferSourceName(null);
    setTransferConfirm(null);
    setTransferOccupiedConflict(null);
    setTransferSubmitting(false);
  }, []);

  const enterMergeMode = useCallback((): void => {
    // Sprint 27 — Merge and Transfer modes are mutually exclusive.
    setTransferMode(false);
    setTransferSourceId(null);
    setTransferSourceName(null);
    setTransferConfirm(null);
    setTransferOccupiedConflict(null);
    setMergeSelectedIds(new Set());
    setMergeExtendTarget(null);
    if (activeFloorMergeGroups.length > 0) {
      setMergeMode(false);
      setMergeChooserOpen(true);
    } else {
      setMergeChooserOpen(false);
      setMergeMode(true);
    }
  }, [activeFloorMergeGroups.length]);

  const enterTransferMode = useCallback((): void => {
    // Mutually exclusive with Merge Mode.
    setMergeMode(false);
    setMergeChooserOpen(false);
    setMergeExtendTarget(null);
    setMergeSelectedIds(new Set());
    setTransferConfirm(null);
    setTransferOccupiedConflict(null);
    setTransferSourceId(null);
    setTransferSourceName(null);
    setTransferMode(true);
  }, []);

  const beginNewMergeFlow = useCallback((): void => {
    setMergeExtendTarget(null);
    setMergeSelectedIds(new Set());
    setMergeChooserOpen(false);
    setMergeMode(true);
  }, []);

  const beginExtendFlow = useCallback((group: MergeGroup): void => {
    setMergeExtendTarget(group);
    setMergeSelectedIds(new Set());
    setMergeChooserOpen(false);
    setMergeMode(true);
  }, []);

  const toggleMergeSelection = useCallback(
    (tableId: number, tableName: string): void => {
      if (!mergeSelectableIds.has(tableId)) {
        // Locked, reservation-held, or already-merged tables cannot be selected.
        // (Tables with active orders are now allowed to merge.)
        showError("This table cannot be selected.");
        return;
      }
      setMergeSelectedIds((prev) => {
        const next = new Set(prev);
        if (next.has(tableId)) {
          next.delete(tableId);
          return next;
        }
        if (mergeExtendTarget) {
          // Extend flow adds a single table at a time.
          next.clear();
        }
        next.add(tableId);
        return next;
      });
    },
    [mergeSelectableIds, mergeExtendTarget, showError]
  );

  const confirmMerge = useCallback(async (): Promise<void> => {
    if (!token || mergeSubmitting) return;
    const ids = Array.from(mergeSelectedIds);
    if (mergeExtendTarget) {
      if (ids.length !== 1) return;
      setMergeSubmitting(true);
      try {
        await apiPost(
          `/api/tables/merge/${mergeExtendTarget.merge_id}/extend`,
          { table_id: ids[0] },
          token
        );
        showSuccess("Table added to merge group.");
        exitMergeMode();
        void fetchLayout();
        void fetchMergeGroups();
        void fetchOrders();
      } catch (e) {
        const msg = e instanceof ApiError ? e.message : "Could not extend merge group.";
        showError(msg);
        setMergeSubmitting(false);
      }
      return;
    }
    if (ids.length < 2) return;
    // New-merge flow: collect customer details first (same modal as the
    // individual dine-in capture). The actual POST runs from the modal's
    // submit handler so any validation error keeps the user inside the form.
    const tableNames: string[] = ids.map((tid) => {
      for (const s of activeFloor?.sections ?? []) {
        const t = s.tables.find((x) => x.id === tid);
        if (t) return t.name;
      }
      return `Table ${tid}`;
    });
    setMergeCapture({ tableIds: ids, tableNames });
  }, [
    token,
    mergeSubmitting,
    mergeSelectedIds,
    mergeExtendTarget,
    showSuccess,
    showError,
    exitMergeMode,
    fetchLayout,
    fetchMergeGroups,
    fetchOrders,
    activeFloor,
  ]);

  /* ----- Sprint 27 — Transfer step handlers ----- */

  /** Step 1 of Transfer Mode — accept the source pick. */
  const acceptTransferSource = useCallback(
    (tableId: number, tableName: string): void => {
      if (mergeGroupByTableId.has(tableId)) {
        showError("Merged tables cannot be transferred individually.");
        return;
      }
      const list = (ordersByTable.get(tableId) ?? []).filter((o) => ACTIVE.has(o.status));
      if (list.length === 0) {
        // The spec restricts step 1 to occupied tables; available/reserved/banquet are silently ignored.
        return;
      }
      setTransferSourceId(tableId);
      setTransferSourceName(tableName);
    },
    [mergeGroupByTableId, ordersByTable, showError]
  );

  /**
   * Step 2 of Transfer Mode — request the transfer. Server replies with either a
   * normal success envelope (Flow 1 — simple transfer) or HTTP 409 + a conflict
   * body (Flow 2 — destination already has an order; staff must confirm).
   */
  const requestTransfer = useCallback(
    async (destinationTableId: number, destinationTableName: string): Promise<void> => {
      if (!token || transferSourceId === null || transferSubmitting) return;
      setTransferSubmitting(true);
      try {
        await ensureDeviceId();
        const res = await fetch("/api/tables/transfer", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Device-ID": getDeviceIdSync(),
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            source_table_id: transferSourceId,
            destination_table_id: destinationTableId,
          }),
        });
        const text = await res.text();
        let parsed: Record<string, unknown> = {};
        try {
          parsed = text.trim() ? (JSON.parse(text) as Record<string, unknown>) : {};
        } catch {
          parsed = {};
        }

        // 409 — destination is occupied; open the merge-warning modal. Server made
        // no DB changes, so we just surface the data without optimistic UI mutations.
        if (res.status === 409 && parsed.conflict === true) {
          setTransferConfirm(null);
          setTransferOccupiedConflict({
            source_table_id: Number(parsed.source_table_id),
            source_table_name: String(parsed.source_table_name ?? transferSourceName ?? "Source"),
            source_order_id: Number(parsed.source_order_id),
            destination_table_id: Number(parsed.destination_table_id ?? destinationTableId),
            destination_table_name: String(parsed.destination_table_name ?? destinationTableName),
            destination_order_id: Number(parsed.destination_order_id),
          });
          return;
        }

        if (res.ok && parsed.success === true) {
          // Flow 1 — simple transfer succeeded.
          showSuccess(`Order transferred to ${destinationTableName} successfully.`);
          exitTransferMode();
          void fetchOrders();
          void fetchTables();
          void fetchLayout();
          void fetchMergeGroups();
          return;
        }

        // Any other shape — toast + keep transfer mode active so the user can retry.
        const errObj = (parsed.error ?? {}) as { code?: string; message?: string };
        showError(errObj.message ?? "Could not transfer the table.");
      } catch (error) {
        const msg = error instanceof Error ? error.message : "Could not transfer the table.";
        showError(msg);
      } finally {
        setTransferSubmitting(false);
      }
    },
    [
      token,
      transferSourceId,
      transferSubmitting,
      transferSourceName,
      showSuccess,
      showError,
      exitTransferMode,
      fetchOrders,
      fetchTables,
      fetchLayout,
      fetchMergeGroups,
    ]
  );

  /** "Yes, Merge Orders" — Flow 2 confirmation in the occupied warning modal. */
  const confirmTransferMerge = useCallback(async (): Promise<void> => {
    if (!token || !transferOccupiedConflict || transferSubmitting) return;
    const conflict = transferOccupiedConflict;
    setTransferSubmitting(true);
    try {
      await apiPost(
        "/api/tables/transfer-merge",
        {
          source_table_id: conflict.source_table_id,
          destination_table_id: conflict.destination_table_id,
        },
        token
      );
      showSuccess(
        `Orders merged successfully. ${conflict.source_table_name} and ${conflict.destination_table_name} are now a merged group.`
      );
      exitTransferMode();
      void fetchOrders();
      void fetchTables();
      void fetchLayout();
      void fetchMergeGroups();
    } catch (error) {
      const msg = error instanceof ApiError ? error.message : "Could not merge orders during transfer.";
      showError(msg);
      setTransferSubmitting(false);
    }
  }, [
    token,
    transferOccupiedConflict,
    transferSubmitting,
    showSuccess,
    showError,
    exitTransferMode,
    fetchOrders,
    fetchTables,
    fetchLayout,
    fetchMergeGroups,
  ]);

  const unmergeTargetGroup = useMemo(
    () => (unmergeTargetGroupId == null ? null : mergeGroups.find((g) => g.merge_id === unmergeTargetGroupId) ?? null),
    [unmergeTargetGroupId, mergeGroups]
  );

  const handleUnmerge = useCallback(
    async (mergeId: number, tableId: number | null): Promise<void> => {
      if (!token || unmergeSubmitting) return;
      setUnmergeSubmitting(true);
      try {
        const body: { merge_id: number; table_id?: number } = { merge_id: mergeId };
        if (tableId != null) {
          body.table_id = tableId;
        }
        await apiPost("/api/tables/unmerge", body, token);
        showSuccess(tableId == null ? "Merge group dissolved." : "Table removed from merge group.");
      } catch (e) {
        const msg = e instanceof ApiError ? e.message : "Could not update merge group.";
        showError(msg);
      } finally {
        setUnmergeTargetGroupId(null);
        setDissolveConfirmId(null);
        exitMergeMode();
        void fetchLayout();
        void fetchMergeGroups();
        void fetchOrders();
        setUnmergeSubmitting(false);
      }
    },
    [token, unmergeSubmitting, showSuccess, showError, exitMergeMode, fetchLayout, fetchMergeGroups, fetchOrders]
  );

  const openPosFromOrder = useCallback(
    (o: OrderRow): void => {
      setOrdersDetail(null);
      setPosContext({
        orderId: o.id,
        orderType: o.order_type,
        tableId: o.table_id,
        tableName: o.table_name,
        customerName: o.customer_name,
        tokenNumber: o.token_number,
      });
    },
    [setPosContext, setOrdersDetail]
  );

  const discardEmptyOrder = useCallback(
    async (orderId: number): Promise<void> => {
      if (!token) {
        return;
      }
      try {
        await apiPost(`/api/orders/${orderId}/discard-empty`, {}, token);
      } catch {
        // best-effort cleanup
      }
    },
    [token]
  );

  const routeEmptyOrder = useCallback(
    (o: OrderRow): void => {
      if (o.order_type === "DINE_IN" && o.table_id != null) {
        setCaptureDineIn({
          tableId: o.table_id,
          tableName: o.table_name ?? tables.find((t) => t.id === o.table_id)?.name ?? "Table",
          replaceOrderId: o.id,
        });
        return;
      }
      openPosFromOrder(o);
    },
    [tables, openPosFromOrder]
  );

  const openOrderDetail = useCallback(
    (o: OrderRow): void => {
      if (!hasPersistedLines(o)) {
        routeEmptyOrder(o);
        return;
      }
      setOrdersDetail({ kind: "active", orderId: o.id });
    },
    [routeEmptyOrder, setOrdersDetail]
  );

  const tryOpenTableOrder = useCallback(
    (tableId: number, tableName: string): void => {
      // Sprint 26 — when Merge Mode is active, every click on the canvas toggles
      // selection instead of opening an order.
      if (mergeMode) {
        toggleMergeSelection(tableId, tableName);
        return;
      }
      // Sprint 27 — Transfer Mode hijacks every click on the canvas.
      if (transferMode) {
        if (mergeGroupByTableId.has(tableId)) {
          // Merged tables are blocked in both step 1 and step 2.
          showError(
            transferSourceId === null
              ? "Merged tables cannot be transferred individually."
              : "This table is part of a merge group and cannot be a transfer destination."
          );
          return;
        }
        if (transferSourceId === null) {
          // Step 1 — pick a source. Available/reserved tables are silently ignored
          // because they have no active order to transfer.
          acceptTransferSource(tableId, tableName);
          return;
        }
        if (tableId === transferSourceId) {
          // Tapping the source again is a no-op (the spec says ignore the tap).
          return;
        }
        // Step 2 — destination chosen. Decide between confirm panel (empty) and
        // letting the API answer 409 (occupied → warning modal).
        const list = (ordersByTable.get(tableId) ?? []).filter((o) => ACTIVE.has(o.status));
        if (list.length === 0) {
          // Empty destination — open the bottom Confirm Transfer slide-up panel.
          setTransferOccupiedConflict(null);
          setTransferConfirm({ destinationId: tableId, destinationName: tableName });
        } else {
          // Occupied destination — POST anyway; the server replies with a 409
          // conflict body that drives the warning modal. This keeps the rule check
          // canonical on the server.
          void requestTransfer(tableId, tableName);
        }
        return;
      }
      // Sprint 26 — clicking any member of an active merge group jumps straight
      // to that group's shared order, regardless of which physical table id is clicked.
      const mergedGroup = mergeGroupByTableId.get(tableId);
      if (mergedGroup) {
        const sharedOrder = orders.find((o) => o.id === mergedGroup.order_id);
        const compositeName = mergedGroup.table_names.join(" + ");
        if (sharedOrder && hasPersistedLines(sharedOrder)) {
          openOrderDetail({ ...sharedOrder, table_name: compositeName });
          return;
        }
        // No items yet — open the POS menu view directly so staff can start
        // adding items, just like a fresh single-table dine-in flow.
        openPosFromOrder({
          id: mergedGroup.order_id,
          order_type: "DINE_IN",
          status: sharedOrder?.status ?? "PENDING",
          table_id: mergedGroup.anchor_table_id,
          table_name: compositeName,
          customer_id: sharedOrder?.customer_id ?? null,
          customer_name: sharedOrder?.customer_name ?? null,
          customer_phone: sharedOrder?.customer_phone ?? null,
          delivery_person: null,
          token_number: null,
          created_at: sharedOrder?.created_at ?? new Date().toISOString(),
          total_paise: 0,
          line_count: 0,
          payment_status: null,
        });
        return;
      }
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
      mergeMode,
      toggleMergeSelection,
      mergeGroupByTableId,
      setOrdersDetail,
      transferMode,
      transferSourceId,
      acceptTransferSource,
      requestTransfer,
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
        canCancel={canCancelOrder}
        onKotSuccess={() => {
          void fetchOrders();
          void fetchTables();
        }}
        onBack={() => {
          void fetchOrders();
          void fetchTables();
          void fetchMergeGroups();
        }}
      />
    );
  }

  if (ordersDetail) {
    return (
      <div className="flex min-h-0 flex-1 items-start gap-4">
        <nav className="flex h-fit w-fit shrink-0 flex-col gap-0.5 rounded-xl border border-bg-modal bg-bg-card p-2">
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
              className={`whitespace-nowrap rounded-lg px-3 py-2.5 text-left text-sm font-medium transition-colors ${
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
        <div className="relative flex min-h-0 min-w-0 flex-1 flex-col self-stretch">
          {(() => {
            const detailMergeGroup = mergeGroups.find((g) => g.order_id === ordersDetail.orderId) ?? null;
            const mergeLabel = detailMergeGroup ? detailMergeGroup.table_names.join(" + ") : null;
            const anchorName = unmergeTargetGroup
              ? unmergeTargetGroup.table_names[
                  Math.max(0, unmergeTargetGroup.table_ids.indexOf(unmergeTargetGroup.anchor_table_id))
                ] ??
                unmergeTargetGroup.table_names[0] ??
                "the first table"
              : "the first table";
            return (
              <>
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
                    const detailId = ordersDetail.orderId;
                    const o = orders.find((x) => x.id === detailId);
                    if (o && !hasPersistedLines(o)) {
                      void discardEmptyOrder(detailId);
                    }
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
                    void fetchMergeGroups();
                  }}
                  showSuccess={showSuccess}
                  showError={showError}
                  mergeLabel={mergeLabel}
                  canUnmerge={Boolean(detailMergeGroup) && canMergeTables && ordersDetail.kind === "active"}
                  onUnmerge={
                    detailMergeGroup
                      ? () => setUnmergeTargetGroupId(detailMergeGroup.merge_id)
                      : undefined
                  }
                />

                {/* Sprint 26 follow-up: scope the Unmerge / Dissolve dialogs to the
                    order panel only so they no longer overlay the canvas. */}
                {unmergeTargetGroup ? (
                  <div className="absolute inset-0 z-30">
                    <button
                      type="button"
                      aria-label="Close"
                      className="absolute inset-0 cursor-default bg-bg-modal/60"
                      disabled={unmergeSubmitting}
                      onClick={() => {
                        if (!unmergeSubmitting) setUnmergeTargetGroupId(null);
                      }}
                    />
                    <div
                      role="dialog"
                      aria-modal="true"
                      aria-labelledby="unmerge-title"
                      className="absolute left-1/2 top-1/2 w-full max-w-lg -translate-x-1/2 -translate-y-1/2 rounded-lg border border-bg-modal bg-bg-modal p-6 shadow-xl"
                    >
                      <h2 id="unmerge-title" className="text-lg font-semibold text-fg-white">
                        Unmerge Tables
                      </h2>
                      <p className="mt-1 text-sm text-fg-muted">
                        Currently merged: {unmergeTargetGroup.table_names.join(" + ")}
                      </p>
                      <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-2">
                        <div
                          className="flex flex-col gap-2 rounded-lg border-2 p-4"
                          style={{ borderColor: "#C8B8E8" }}
                        >
                          <span className="text-base font-semibold text-fg-white">Remove one table</span>
                          <span className="mb-1 text-xs text-fg-muted">
                            The selected table becomes available again. If only one table remains, the group dissolves.
                          </span>
                          <div className="flex flex-col gap-1 overflow-y-auto" style={{ maxHeight: 180 }}>
                            {unmergeTargetGroup.table_ids.map((tid, i) => (
                              <button
                                key={tid}
                                type="button"
                                disabled={unmergeSubmitting}
                                onClick={() => void handleUnmerge(unmergeTargetGroup.merge_id, tid)}
                                className="rounded-md border border-bg-page bg-bg-page/60 px-2 py-1.5 text-left text-[12px] text-fg-white hover:bg-bg-page disabled:cursor-not-allowed disabled:opacity-60"
                              >
                                {unmergeTargetGroup.table_names[i] ?? `Table ${tid}`}
                              </button>
                            ))}
                          </div>
                        </div>
                        <button
                          type="button"
                          disabled={unmergeSubmitting || dissolveSubmitting}
                          onClick={() => setDissolveConfirmId(unmergeTargetGroup.merge_id)}
                          className="flex flex-col items-start gap-2 rounded-lg border-2 p-4 text-left transition-colors hover:bg-white/5 disabled:cursor-not-allowed disabled:opacity-60"
                          style={{ borderColor: "var(--fg-red)" }}
                        >
                          <X className="h-6 w-6 text-fg-red" />
                          <span className="text-base font-semibold text-fg-red">Dissolve entire group</span>
                          <span className="text-xs text-fg-muted">
                            All tables in this group become available. The order continues on a single table as a normal single-table order.
                          </span>
                        </button>
                      </div>
                      <div className="mt-5 flex justify-end">
                        <Button
                          type="button"
                          variant="secondary"
                          disabled={unmergeSubmitting}
                          onClick={() => setUnmergeTargetGroupId(null)}
                        >
                          Cancel
                        </Button>
                      </div>
                    </div>
                  </div>
                ) : null}

                {dissolveConfirmId !== null ? (
                  <div className="absolute inset-0 z-40">
                    <button
                      type="button"
                      aria-label="Close"
                      className="absolute inset-0 cursor-default bg-bg-modal/60"
                      disabled={dissolveSubmitting}
                      onClick={() => {
                        if (!dissolveSubmitting) setDissolveConfirmId(null);
                      }}
                    />
                    <div
                      role="dialog"
                      aria-modal="true"
                      aria-labelledby="dissolve-title"
                      className="absolute left-1/2 top-1/2 w-full max-w-md -translate-x-1/2 -translate-y-1/2 rounded-lg border border-bg-modal bg-bg-modal p-6 shadow-xl"
                    >
                      <h2 id="dissolve-title" className="text-lg font-semibold text-fg-white">
                        Unmerge Tables
                      </h2>
                      <p className="mt-2 text-sm text-fg-muted">
                        This will unmerge all tables. The order will continue on {anchorName}. Are you sure?
                      </p>
                      <div className="mt-6 flex gap-3">
                        <Button
                          type="button"
                          variant="secondary"
                          className="flex-1"
                          disabled={dissolveSubmitting}
                          onClick={() => {
                            if (!dissolveSubmitting) setDissolveConfirmId(null);
                          }}
                        >
                          Cancel
                        </Button>
                        <Button
                          type="button"
                          className="flex-1 bg-fg-red hover:brightness-110"
                          disabled={dissolveSubmitting}
                          onClick={async () => {
                            if (dissolveConfirmId == null) return;
                            setDissolveSubmitting(true);
                            try {
                              await handleUnmerge(dissolveConfirmId, null);
                            } finally {
                              setDissolveSubmitting(false);
                            }
                          }}
                        >
                          Confirm
                        </Button>
                      </div>
                    </div>
                  </div>
                ) : null}
              </>
            );
          })()}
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

  const takeawayList = orders.filter(
    (o) => o.order_type === "TAKEAWAY" && ACTIVE.has(o.status) && hasPersistedLines(o)
  );
  const deliveryList = orders.filter(
    (o) => o.order_type === "DELIVERY" && ACTIVE.has(o.status) && hasPersistedLines(o)
  );
  const qsrOrders = hasTakeaway ? takeawayList : [];

  return (
    <div className="flex min-h-0 flex-1 items-start gap-4">
      <nav className="flex h-fit w-fit shrink-0 flex-col gap-0.5 rounded-xl border border-bg-modal bg-bg-card p-2">
        {subNavItems.map((item) => (
          <button
            key={item.id}
            type="button"
            className={`whitespace-nowrap rounded-lg px-3 py-2.5 text-left text-sm font-medium transition-colors ${
              tab === item.id ? "border-l-4 border-accent bg-bg-modal/80 pl-2 text-fg-white" : "text-fg-muted hover:bg-bg-modal/40"
            }`}
            onClick={() => setTab(item.id)}
          >
            {item.label}
          </button>
        ))}
      </nav>

      <div className="flex min-h-0 min-w-0 flex-1 flex-col self-stretch overflow-hidden rounded-xl bg-bg-page p-1">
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
                {canMergeTables && hasDineIn ? (
                  <button
                    type="button"
                    disabled={transferMode}
                    className="flex h-12 min-w-[148px] items-center gap-2.5 rounded-lg border-[1.5px] border-dashed bg-transparent px-4 transition-colors hover:bg-[rgba(122,96,168,0.08)] disabled:cursor-not-allowed disabled:opacity-50"
                    style={{ borderColor: "#7A60A8", color: "#7A60A8" }}
                    onClick={() => {
                      if (mergeMode || mergeChooserOpen) {
                        exitMergeMode();
                      } else {
                        enterMergeMode();
                      }
                    }}
                  >
                    <GitMerge className="h-[18px] w-[18px]" style={{ color: "#7A60A8" }} />
                    <span className="text-[13px] font-medium" style={{ color: "#7A60A8" }}>
                      {mergeMode || mergeChooserOpen ? "Exit Merge Mode" : "Merge Tables"}
                    </span>
                  </button>
                ) : null}
                {canMergeTables && hasDineIn ? (
                  <button
                    type="button"
                    disabled={mergeMode || mergeChooserOpen}
                    className="flex h-12 min-w-[148px] items-center gap-2.5 rounded-lg border-[1.5px] border-dashed bg-transparent px-4 transition-colors hover:bg-[rgba(122,96,168,0.08)] disabled:cursor-not-allowed disabled:opacity-50"
                    style={{ borderColor: "#7A60A8", color: "#7A60A8" }}
                    onClick={() => {
                      if (transferMode) {
                        exitTransferMode();
                      } else {
                        enterTransferMode();
                      }
                    }}
                  >
                    <ArrowRightLeft className="h-[18px] w-[18px]" style={{ color: "#7A60A8" }} />
                    <span className="text-[13px] font-medium" style={{ color: "#7A60A8" }}>
                      {transferMode ? "Exit Transfer Mode" : "Transfer Table"}
                    </span>
                  </button>
                ) : null}
              </div>
            </div>
            <div className="flex h-11 shrink-0 items-end gap-1 overflow-x-auto border-b border-bg-modal pb-px">
              {activeFloors.map((f) => (
                <button
                  key={f.id}
                  type="button"
                  className={cn(
                    "shrink-0 rounded-t-md px-4 py-2 text-sm font-medium transition-colors",
                    f.id === activeFloorId ? "bg-fg-red text-fg-white" : "text-fg-muted hover:bg-bg-modal/50"
                  )}
                  onClick={() => {
                    // Switching floor while in Merge Mode resets selection (cross-floor merges are not allowed).
                    if (mergeMode) {
                      setMergeSelectedIds(new Set());
                    }
                    // Sprint 27 — same rule for Transfer Mode: cross-floor transfer is blocked.
                    if (transferMode) {
                      exitTransferMode();
                    }
                    setActiveFloorId(f.id);
                  }}
                >
                  {f.name}
                </button>
              ))}
            </div>
            {mergeMode ? (
              <div
                className="flex shrink-0 items-center justify-between rounded-md px-3 py-2 text-sm font-medium"
                style={{ background: "#d24343cf", color: "#FFFFFF" }}
              >
                <span>
                  {mergeExtendTarget
                    ? `Add a table to "${mergeExtendTarget.table_names.join(" + ")}". Select 1 available table on this floor, then tap Confirm.`
                    : `Merge Mode — Select 2 or more available tables on the same floor, then tap Confirm.`}
                  <span className="ml-3 rounded-full border border-white/30 bg-white/20 px-2 py-0.5 text-[11px] text-white">
                    {mergeSelectedIds.size} {mergeSelectedIds.size === 1 ? "table" : "tables"} selected
                  </span>
                </span>
                <button
                  type="button"
                  onClick={exitMergeMode}
                  className="rounded-md border border-white/40 px-3 py-1 text-xs font-semibold uppercase tracking-wide text-white hover:bg-white/10"
                >
                  Cancel
                </button>
              </div>
            ) : null}
            {transferMode ? (
              <div
                className="flex shrink-0 items-center justify-between rounded-md px-3 py-2 text-sm font-medium"
                style={{ background: "#d24343cf", color: "#FFFFFF" }}
              >
                <span>
                  {transferSourceId === null
                    ? "Transfer Mode — Tap the table you want to transfer."
                    : `Transfer Mode — Now tap the destination table for ${transferSourceName ?? "the selected table"}.`}
                </span>
                <button
                  type="button"
                  onClick={exitTransferMode}
                  className="rounded-md border border-white/40 px-3 py-1 text-xs font-semibold uppercase tracking-wide text-white hover:bg-white/10"
                >
                  Cancel
                </button>
              </div>
            ) : null}
            <div className="relative flex min-h-0 min-w-0 flex-1">
              <FloorPlanStage
                floor={activeFloor}
                disableSavedViewport
                initialViewport={ordersCanvasInitialViewport}
                onViewportChange={handleOrdersCanvasViewportChange}
                onResetView={handleOrdersCanvasResetView}
                onTableClick={(id, name) => tryOpenTableOrder(id, name)}
                onBanquetClick={(id) => {
                  if (mergeMode) return; // banquets are never selectable for merging
                  if (transferMode) return; // banquets are never selectable for transferring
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
                mergeMode={mergeMode}
                mergeSelectableIds={mergeSelectableIds}
                mergeSelectedIds={mergeSelectedIds}
                transferMode={transferMode}
                transferSourceId={transferSourceId}
                transferSelectableIds={transferSelectableIds}
              />
              {activeFloorMergeGroups.length > 0 ? (
                <div
                  className="pointer-events-auto absolute right-4 top-4 z-10 flex max-w-[220px] min-w-[160px] flex-col gap-1 rounded-lg p-3 shadow-lg"
                  style={{
                    background: "var(--bg-card)",
                    border: "1px solid rgba(200, 184, 232, 0.4)",
                  }}
                >
                  <span className="text-[11px] uppercase tracking-wide text-fg-muted">Merged Groups</span>
                  <ul className="flex flex-col gap-1">
                    {activeFloorMergeGroups.map((g, i) => (
                      <li key={g.merge_id}>
                        <button
                          type="button"
                          className="flex w-full items-start gap-2 rounded-md px-1.5 py-1 text-left text-[12px] text-fg-white hover:bg-white/5"
                          onClick={() => {
                            if (mergeMode) return;
                            const sharedOrder = orders.find((o) => o.id === g.order_id);
                            if (sharedOrder && hasPersistedLines(sharedOrder)) {
                              openOrderDetail({ ...sharedOrder, table_name: g.table_names.join(" + ") });
                            } else {
                              openPosFromOrder({
                                id: g.order_id,
                                order_type: "DINE_IN",
                                status: sharedOrder?.status ?? "PENDING",
                                table_id: g.anchor_table_id,
                                table_name: g.table_names.join(" + "),
                                customer_id: sharedOrder?.customer_id ?? null,
                                customer_name: sharedOrder?.customer_name ?? null,
                                customer_phone: sharedOrder?.customer_phone ?? null,
                                delivery_person: null,
                                token_number: null,
                                created_at: sharedOrder?.created_at ?? new Date().toISOString(),
                                total_paise: 0,
                                line_count: 0,
                                payment_status: null,
                              });
                            }
                          }}
                        >
                          <span
                            aria-hidden
                            className="mt-1.5 inline-block h-1.5 w-1.5 shrink-0 rounded-full"
                            style={{ background: "#C8B8E8" }}
                          />
                          <span className="flex-1 leading-tight">
                            <span className="mr-1.5 text-fg-muted">{i + 1}.</span>
                            {g.table_names.join(", ")}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
              {transferMode && transferConfirm ? (
                <div
                  className="pointer-events-auto absolute inset-x-4 bottom-4 z-10 flex items-center justify-between gap-3 rounded-lg border border-white/10 px-4 py-3 shadow-2xl"
                  style={{ background: "var(--bg-card)" }}
                >
                  <div className="flex min-w-0 flex-col gap-0.5">
                    <span className="text-[14px] font-bold text-fg-white">Confirm Transfer</span>
                    <span className="truncate text-[12px] text-fg-muted">
                      Move the order from {transferSourceName ?? "the source table"} to {transferConfirm.destinationName}? {transferSourceName ?? "The source table"} will be freed and {transferConfirm.destinationName} will become occupied.
                    </span>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <button
                      type="button"
                      disabled={transferSubmitting}
                      onClick={() => setTransferConfirm(null)}
                      className="rounded-md border border-bg-modal px-3 py-1.5 text-xs font-semibold uppercase tracking-wide text-fg-muted hover:bg-bg-modal/60 disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={transferSubmitting}
                      onClick={() =>
                        void requestTransfer(transferConfirm.destinationId, transferConfirm.destinationName)
                      }
                      className="rounded-md px-4 py-1.5 text-xs font-semibold uppercase tracking-wide text-fg-white hover:brightness-110 disabled:opacity-60"
                      style={{ background: "#E87C6C" }}
                    >
                      {transferSubmitting ? "Working…" : "Confirm Transfer"}
                    </button>
                  </div>
                </div>
              ) : null}
              {transferMode && transferOccupiedConflict ? (
                <div className="absolute inset-0 z-30">
                  <button
                    type="button"
                    aria-label="Close"
                    className="absolute inset-0 cursor-default bg-bg-modal/60"
                    disabled={transferSubmitting}
                    onClick={() => {
                      if (!transferSubmitting) setTransferOccupiedConflict(null);
                    }}
                  />
                  <div
                    role="dialog"
                    aria-modal="true"
                    aria-labelledby="transfer-occupied-title"
                    className="absolute left-1/2 top-1/2 w-full max-w-md -translate-x-1/2 -translate-y-1/2 rounded-lg border border-bg-modal bg-bg-modal p-6 shadow-xl"
                  >
                    <h2
                      id="transfer-occupied-title"
                      className="text-[14px] font-bold text-fg-white"
                    >
                      Table Already Occupied
                    </h2>
                    <p className="mt-2 text-sm text-fg-muted">
                      {transferOccupiedConflict.destination_table_name} already has an active order. Do you want to merge {transferOccupiedConflict.source_table_name}'s order with {transferOccupiedConflict.destination_table_name}'s order into a single bill? All items from both tables will be combined. This cannot be undone.
                    </p>
                    <div className="mt-6 flex flex-col gap-2">
                      <button
                        type="button"
                        disabled={transferSubmitting}
                        onClick={() => void confirmTransferMerge()}
                        className="w-full rounded-md px-4 py-2 text-sm font-semibold text-fg-white hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-60"
                        style={{ background: "#E87C6C" }}
                      >
                        {transferSubmitting ? "Merging…" : "Yes, Merge Orders"}
                      </button>
                      <button
                        type="button"
                        disabled={transferSubmitting}
                        onClick={() => setTransferOccupiedConflict(null)}
                        className="w-full rounded-md border border-bg-modal px-4 py-2 text-sm font-semibold text-fg-white hover:bg-bg-page/40 disabled:cursor-not-allowed disabled:opacity-60"
                      >
                        Choose a Different Table
                      </button>
                      <button
                        type="button"
                        disabled={transferSubmitting}
                        onClick={() => {
                          if (!transferSubmitting) exitTransferMode();
                        }}
                        className="w-full px-4 py-1 text-xs font-medium text-fg-muted hover:text-fg-white disabled:cursor-not-allowed disabled:opacity-60"
                      >
                        Cancel Transfer
                      </button>
                    </div>
                  </div>
                </div>
              ) : null}
              {mergeMode && mergeSelectedIds.size >= (mergeExtendTarget ? 1 : 2) ? (
                <div
                  className="pointer-events-auto absolute inset-x-4 bottom-4 z-10 flex items-center justify-between gap-3 rounded-lg border border-white/10 px-4 py-3 shadow-2xl"
                  style={{ background: "var(--bg-card)" }}
                >
                  <div className="flex min-w-0 flex-col gap-0.5">
                    <span className="text-[14px] font-bold text-fg-white">
                      {mergeExtendTarget ? "Confirm Add Table" : "Confirm Merge"}
                    </span>
                    <span className="truncate text-[12px] text-fg-muted">
                      {(() => {
                        const names = Array.from(mergeSelectedIds)
                          .map((id) => {
                            for (const s of activeFloor?.sections ?? []) {
                              const t = s.tables.find((x) => x.id === id);
                              if (t) return t.name;
                            }
                            return null;
                          })
                          .filter((x): x is string => Boolean(x));
                        if (mergeExtendTarget) {
                          return `${names[0] ?? "Table"} will be added to "${mergeExtendTarget.table_names.join(" + ")}".`;
                        }
                        return `Tables ${names.join(", ")} will be merged into a single order. A new order will be created for this group.`;
                      })()}
                    </span>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <button
                      type="button"
                      onClick={exitMergeMode}
                      className="rounded-md border border-bg-modal px-3 py-1.5 text-xs font-semibold uppercase tracking-wide text-fg-muted hover:bg-bg-modal/60"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={mergeSubmitting}
                      onClick={() => void confirmMerge()}
                      className="rounded-md bg-accent px-4 py-1.5 text-xs font-semibold uppercase tracking-wide text-fg-white hover:brightness-110 disabled:opacity-60"
                    >
                      {mergeSubmitting ? "Working…" : mergeExtendTarget ? "Add to Group" : "Confirm Merge"}
                    </button>
                  </div>
                </div>
              ) : null}
            </div>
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

      {mergeCapture ? (
        <OrderCustomerCaptureModal
          open
          onClose={() => {
            if (!mergeSubmitting) setMergeCapture(null);
          }}
          token={token}
          title={mergeCapture.tableNames.join(" + ")}
          subtitle="Enter the customer’s name and phone before merging these tables. Use Search customer by name to find an existing profile, or toggle Guest order to skip."
          confirmLabel="Merge & Start Order"
          showError={showError}
          customFieldDefs={[]}
          onSubmit={async (p) => {
            setMergeSubmitting(true);
            try {
              const res = await apiPost<{
                merge_id: number;
                order_id: number;
                table_ids: number[];
                table_name: string;
                customer_name: string | null;
              }>(
                "/api/tables/merge",
                {
                  table_ids: mergeCapture.tableIds,
                  guest_order: p.guest_order,
                  customer_name: p.guest_order ? (p.customer_name.trim() || null) : p.customer_name,
                  customer_phone: p.guest_order ? (p.customer_phone || null) : p.customer_phone,
                  customer_id: p.customer_id,
                  custom_fields: p.custom_fields ?? {},
                },
                token
              );
              showSuccess("Tables merged successfully.");
              setMergeCapture(null);
              exitMergeMode();
              await fetchOrders();
              void fetchLayout();
              void fetchMergeGroups();
              openPosFromOrder({
                id: res.order_id,
                order_type: "DINE_IN",
                status: "PENDING",
                table_id: mergeCapture.tableIds[0] ?? null,
                table_name: res.table_name ?? mergeCapture.tableNames.join(" + "),
                customer_id: p.customer_id,
                customer_name: res.customer_name,
                customer_phone: p.guest_order ? null : p.customer_phone,
                delivery_person: null,
                token_number: null,
                created_at: new Date().toISOString(),
                total_paise: 0,
                line_count: 0,
                payment_status: null,
              });
            } catch (e) {
              setMergeSubmitting(false);
              if (e instanceof ApiError) {
                throw e;
              }
              throw new ApiError("MERGE_FAILED", "Could not merge tables.");
            }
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

      {/* Sprint 26 — Merge Mode: choose "new group" vs "extend an existing group" */}
      <Dialog.Root open={mergeChooserOpen} onOpenChange={(o) => !o && exitMergeMode()}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-[70] bg-bg-modal/60" />
          <Dialog.Content className="fixed left-1/2 top-1/2 z-[80] w-full max-w-lg -translate-x-1/2 -translate-y-1/2 rounded-lg border border-bg-modal bg-bg-modal p-6 shadow-xl">
            <Dialog.Title className="text-lg font-semibold text-fg-white">Merge Tables</Dialog.Title>
            <p className="mt-1 text-sm text-fg-muted">
              Choose how you want to merge tables on this floor.
            </p>
            <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-2">
              <button
                type="button"
                onClick={beginNewMergeFlow}
                className="flex flex-col items-start gap-2 rounded-lg border-2 p-4 text-left transition-colors hover:bg-white/5"
                style={{ borderColor: "#C8B8E8" }}
              >
                <GitMerge className="h-6 w-6" style={{ color: "#C8B8E8" }} />
                <span className="text-base font-semibold text-fg-white">Start New Merge Group</span>
                <span className="text-xs text-fg-muted">Pick 2 or more empty tables on this floor to merge into a new shared order.</span>
              </button>
              <div
                className="flex flex-col gap-2 rounded-lg border-2 p-4"
                style={{ borderColor: "#C8B8E8" }}
              >
                <span className="text-base font-semibold text-fg-white">Add Table to Existing Group</span>
                <span className="mb-1 text-xs text-fg-muted">Pick a group, then choose one available table to add.</span>
                <div className="flex flex-col gap-1 overflow-y-auto" style={{ maxHeight: 180 }}>
                  {activeFloorMergeGroups.map((g, i) => (
                    <button
                      key={g.merge_id}
                      type="button"
                      onClick={() => beginExtendFlow(g)}
                      className="rounded-md border border-bg-page bg-bg-page/60 px-2 py-1.5 text-left text-[12px] text-fg-white hover:bg-bg-page"
                    >
                      <span className="mr-1.5 text-fg-muted">Group {i + 1}:</span>
                      {g.table_names.join(", ")}
                    </button>
                  ))}
                </div>
              </div>
            </div>
            <div className="mt-5 flex justify-end">
              <Button type="button" variant="secondary" onClick={exitMergeMode}>
                Cancel
              </Button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      {/* The Sprint 26 Unmerge / Dissolve dialogs are now rendered inline inside
          the order detail panel area (above, in the early-return branch), so
          they no longer overlay the canvas. */}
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
                  className={`relative flex min-h-[120px] w-full flex-col items-center justify-center rounded-lg border-2 bg-bg-card p-4 text-center transition-colors hover:brightness-110 ${border} ${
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
