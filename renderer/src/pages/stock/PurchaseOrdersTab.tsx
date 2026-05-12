import { useCallback, useEffect, useMemo, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { ArrowLeft, Download, Plus, Search, Trash2, X } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import { Input } from "@renderer/components/ui/input";
import { Label } from "@renderer/components/ui/label";
import { DatePicker } from "@renderer/components/ui/date-picker";
import { ConfirmationModal } from "@renderer/components/modals/ConfirmationModal";
import { ApiError, apiGet, apiPost, apiPut, getApiErrorMessage } from "@renderer/lib/api";
import { formatMoney } from "@renderer/lib/format-money";
import { useAuthStore } from "@renderer/stores/auth-store";
import { useSettingsStore } from "@renderer/stores/settings-store";
import { useToast } from "@renderer/hooks/useToast";
import { cn } from "@renderer/lib/utils";
import type { SupplierRow } from "./SuppliersTab";

interface PoListRow {
  id: number;
  po_number: string;
  supplier_id: number;
  supplier_name: string | null;
  status: string;
  expected_delivery: string | null;
  total_amount: number;
  item_count: number;
  notes: string | null;
  created_at: string;
  updated_at: string;
}

interface PoLineItem {
  id?: number;
  ingredient_id: number;
  ingredient_name: string;
  ingredient_unit: string;
  quantity_ordered: number;
  quantity_received: number;
  unit_cost: number;
  line_total: number;
  notes: string | null;
}

interface PoDetail {
  id: number;
  branch_id: string;
  po_number: string;
  status: string;
  expected_delivery: string | null;
  notes: string | null;
  total_amount: number;
  created_by: number;
  created_by_name: string | null;
  created_at: string;
  updated_at: string;
  supplier: {
    id: number;
    name: string;
    contact_name: string | null;
    phone: string | null;
    email: string | null;
    gst_number: string | null;
    payment_terms: string | null;
    is_active: boolean;
  } | null;
  items: PoLineItem[];
}

interface IngredientRow {
  id: number;
  name: string;
  unit: string;
  current_stock: number;
}

const STATUS_LABELS: Record<string, string> = {
  ALL: "All",
  DRAFT: "Draft",
  SENT: "Sent",
  PARTIALLY_RECEIVED: "Partially Received",
  RECEIVED: "Received",
  CANCELLED: "Cancelled",
  CLOSED_WITH_VARIANCE: "Closed w/ variance",
};

const STATUS_PILL_CLASS: Record<string, string> = {
  DRAFT: "bg-bg-modal text-fg-muted",
  SENT: "bg-blue-500/15 text-fg-blue",
  PARTIALLY_RECEIVED: "bg-fg-yellow/20 text-fg-yellow",
  RECEIVED: "bg-fg-green/20 text-fg-green",
  CANCELLED: "bg-bg-modal text-fg-muted line-through",
  CLOSED_WITH_VARIANCE: "bg-fg-yellow/15 text-fg-yellow",
};

const fmtDate = (iso: string | null): string => {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString(undefined, { day: "2-digit", month: "short", year: "numeric" });
};

const fmtDateTime = (iso: string | null): string => {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
};

const csvField = (v: string | number | null | undefined): string => {
  if (v === null || v === undefined) return "";
  const s = String(v);
  if (/[",\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
};

export const PurchaseOrdersTab = ({ canManage }: { canManage: boolean }): JSX.Element => {
  const token = useAuthStore((s) => s.token);
  const currencySymbol = useSettingsStore((s) => s.outlet.currencySymbol ?? "₹");
  const { showError, showSuccess } = useToast();

  const [statusFilter, setStatusFilter] = useState<string>("ALL");
  const [supplierFilter, setSupplierFilter] = useState<string>("");
  const [createdFrom, setCreatedFrom] = useState<string>("");
  const [createdTo, setCreatedTo] = useState<string>("");
  const [deliveryFrom, setDeliveryFrom] = useState<string>("");
  const [deliveryTo, setDeliveryTo] = useState<string>("");

  const [rows, setRows] = useState<PoListRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [bump, setBump] = useState(0);

  const [suppliers, setSuppliers] = useState<SupplierRow[]>([]);
  const [activeDetailId, setActiveDetailId] = useState<number | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [editPoTarget, setEditPoTarget] = useState<PoDetail | null>(null);

  const fetchSuppliers = useCallback(async (): Promise<void> => {
    if (!token) return;
    try {
      const res = await apiGet<{ suppliers: SupplierRow[] }>(
        "/api/stock/suppliers?active_only=true",
        token
      );
      setSuppliers(res.suppliers ?? []);
    } catch (e) {
      void e;
    }
  }, [token]);

  const fetchPos = useCallback(async (): Promise<void> => {
    if (!token) return;
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (statusFilter !== "ALL") params.set("status", statusFilter);
      if (supplierFilter) params.set("supplier_id", supplierFilter);
      if (createdFrom) params.set("created_from", createdFrom);
      if (createdTo) params.set("created_to", createdTo);
      if (deliveryFrom) params.set("delivery_from", deliveryFrom);
      if (deliveryTo) params.set("delivery_to", deliveryTo);
      params.set("page", String(page));
      params.set("limit", "20");
      const res = await apiGet<{
        purchase_orders: PoListRow[];
        total_pages: number;
      }>(`/api/stock/purchase-orders?${params}`, token);
      setRows(res.purchase_orders ?? []);
      setTotalPages(res.total_pages ?? 1);
    } catch (e) {
      showError(getApiErrorMessage(e, "Could not load purchase orders."));
    } finally {
      setLoading(false);
    }
  }, [token, statusFilter, supplierFilter, createdFrom, createdTo, deliveryFrom, deliveryTo, page, showError]);

  useEffect(() => {
    void fetchSuppliers();
  }, [fetchSuppliers]);

  useEffect(() => {
    void fetchPos();
  }, [fetchPos, bump]);

  const exportCsv = (): void => {
    const header = [
      "PO Number",
      "Supplier",
      "Status",
      "Expected Delivery",
      "Total",
      "Items",
      "Created",
    ];
    const lines = [header.join(",")];
    for (const r of rows) {
      lines.push(
        [
          r.po_number,
          r.supplier_name ?? "",
          STATUS_LABELS[r.status] ?? r.status,
          r.expected_delivery ?? "",
          (r.total_amount / 100).toFixed(2),
          r.item_count,
          r.created_at,
        ]
          .map(csvField)
          .join(",")
      );
    }
    const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `purchase-orders-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  if (activeDetailId !== null) {
    return (
      <PoDetailView
        poId={activeDetailId}
        canManage={canManage}
        onBack={() => {
          setActiveDetailId(null);
          setBump((b) => b + 1);
        }}
        onEdit={(po) => {
          setEditPoTarget(po);
          setActiveDetailId(null);
        }}
      />
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          {(["ALL", "DRAFT", "SENT", "PARTIALLY_RECEIVED", "RECEIVED", "CANCELLED", "CLOSED_WITH_VARIANCE"] as const).map((k) => (
            <button
              key={k}
              type="button"
              className={cn(
                "rounded-full border border-bg-modal px-3 py-1 text-xs font-medium transition-colors",
                statusFilter === k
                  ? "bg-accent text-bg-page"
                  : "bg-bg-card text-fg-muted hover:text-fg-white"
              )}
              onClick={() => {
                setStatusFilter(k);
                setPage(1);
              }}
            >
              {STATUS_LABELS[k] ?? k}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" variant="secondary" size="sm" onClick={exportCsv}>
            <Download className="mr-2 h-4 w-4" />
            Export CSV
          </Button>
          {canManage ? (
            <Button
              type="button"
              size="sm"
              className="bg-accent text-bg-page hover:brightness-110"
              onClick={() => setCreateOpen(true)}
            >
              <Plus className="mr-2 h-4 w-4" />
              Create PO
            </Button>
          ) : null}
        </div>
      </div>

      <div className="flex flex-wrap items-end gap-2 rounded-lg border border-bg-modal bg-bg-card p-3 text-sm">
        <div className="flex flex-col gap-1">
          <Label className="text-xs uppercase tracking-wide text-fg-muted">Supplier</Label>
          <select
            value={supplierFilter}
            onChange={(e) => {
              setSupplierFilter(e.target.value);
              setPage(1);
            }}
            className="h-9 rounded-md border border-bg-modal bg-bg-page px-2 text-sm text-fg-white"
          >
            <option value="">All suppliers</option>
            {suppliers.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-col gap-1" style={{ width: 170 }}>
          <Label className="text-xs uppercase tracking-wide text-fg-muted">Created from</Label>
          <DatePicker
            value={createdFrom}
            max={createdTo || undefined}
            onChange={(next) => {
              setCreatedFrom(next);
              setPage(1);
            }}
            placeholder="Any"
            clearable
          />
        </div>
        <div className="flex flex-col gap-1" style={{ width: 170 }}>
          <Label className="text-xs uppercase tracking-wide text-fg-muted">Created to</Label>
          <DatePicker
            value={createdTo}
            min={createdFrom || undefined}
            onChange={(next) => {
              setCreatedTo(next);
              setPage(1);
            }}
            placeholder="Any"
            clearable
          />
        </div>
        <div className="flex flex-col gap-1" style={{ width: 170 }}>
          <Label className="text-xs uppercase tracking-wide text-fg-muted">Delivery from</Label>
          <DatePicker
            value={deliveryFrom}
            max={deliveryTo || undefined}
            onChange={(next) => {
              setDeliveryFrom(next);
              setPage(1);
            }}
            placeholder="Any"
            clearable
          />
        </div>
        <div className="flex flex-col gap-1" style={{ width: 170 }}>
          <Label className="text-xs uppercase tracking-wide text-fg-muted">Delivery to</Label>
          <DatePicker
            value={deliveryTo}
            min={deliveryFrom || undefined}
            onChange={(next) => {
              setDeliveryTo(next);
              setPage(1);
            }}
            placeholder="Any"
            clearable
          />
        </div>
        {createdFrom || createdTo || deliveryFrom || deliveryTo || supplierFilter ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              setCreatedFrom("");
              setCreatedTo("");
              setDeliveryFrom("");
              setDeliveryTo("");
              setSupplierFilter("");
              setPage(1);
            }}
          >
            <Search className="mr-1 h-4 w-4" />
            Clear filters
          </Button>
        ) : null}
      </div>

      <div className="min-h-0 flex-1 overflow-auto rounded-xl border border-bg-modal bg-bg-card">
        {loading ? (
          <div className="p-8 text-center text-fg-muted">Loading purchase orders…</div>
        ) : rows.length === 0 ? (
          <div className="p-8 text-center text-fg-muted">No purchase orders match your filters.</div>
        ) : (
          <table className="w-full text-sm">
            <thead className="sticky top-0 bg-bg-page/40 text-xs uppercase tracking-wide text-fg-muted">
              <tr>
                <th className="px-4 py-3 text-left font-medium">PO Number</th>
                <th className="px-4 py-3 text-left font-medium">Supplier</th>
                <th className="px-4 py-3 text-left font-medium">Status</th>
                <th className="px-4 py-3 text-left font-medium">Expected Delivery</th>
                <th className="px-4 py-3 text-right font-medium">Total</th>
                <th className="px-4 py-3 text-right font-medium">Items</th>
                <th className="px-4 py-3 text-left font-medium">Created</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr
                  key={r.id}
                  className="cursor-pointer border-t border-bg-modal/50 hover:bg-bg-page/40"
                  onClick={() => setActiveDetailId(r.id)}
                >
                  <td className="px-4 py-3 font-mono text-fg-white">{r.po_number}</td>
                  <td className="px-4 py-3 text-fg-white">{r.supplier_name ?? "—"}</td>
                  <td className="px-4 py-3">
                    <span
                      className={cn(
                        "rounded-full px-2.5 py-0.5 text-xs font-medium",
                        STATUS_PILL_CLASS[r.status] ?? STATUS_PILL_CLASS.DRAFT
                      )}
                    >
                      {STATUS_LABELS[r.status] ?? r.status}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-fg-muted">{fmtDate(r.expected_delivery)}</td>
                  <td className="px-4 py-3 text-right font-medium text-fg-white">
                    {formatMoney(currencySymbol, r.total_amount)}
                  </td>
                  <td className="px-4 py-3 text-right text-fg-muted">{r.item_count}</td>
                  <td className="px-4 py-3 text-fg-muted">{fmtDateTime(r.created_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {totalPages > 1 ? (
        <div className="flex items-center justify-end gap-2 text-sm text-fg-muted">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={page <= 1}
            onClick={() => setPage((p) => Math.max(1, p - 1))}
          >
            Previous
          </Button>
          <span>
            Page {page} of {totalPages}
          </span>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={page >= totalPages}
            onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
          >
            Next
          </Button>
        </div>
      ) : null}

      {createOpen ? (
        <CreatePoModal
          token={token}
          suppliers={suppliers}
          onClose={() => setCreateOpen(false)}
          onSaved={() => {
            setCreateOpen(false);
            setBump((b) => b + 1);
          }}
        />
      ) : null}
      {editPoTarget ? (
        <CreatePoModal
          token={token}
          suppliers={suppliers}
          editing={editPoTarget}
          onClose={() => setEditPoTarget(null)}
          onSaved={() => {
            const id = editPoTarget?.id ?? null;
            setEditPoTarget(null);
            setBump((b) => b + 1);
            if (id !== null) setActiveDetailId(id);
          }}
        />
      ) : null}
    </div>
  );
};

const PoDetailView = ({
  poId,
  canManage,
  onBack,
  onEdit,
}: {
  poId: number;
  canManage: boolean;
  onBack: () => void;
  onEdit: (po: PoDetail) => void;
}): JSX.Element => {
  const token = useAuthStore((s) => s.token);
  const currencySymbol = useSettingsStore((s) => s.outlet.currencySymbol ?? "₹");
  const { showError, showSuccess } = useToast();

  const [po, setPo] = useState<PoDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [receiveMode, setReceiveMode] = useState(false);
  const [receivedQtys, setReceivedQtys] = useState<Record<number, string>>({});
  const [pendingCancel, setPendingCancel] = useState(false);

  const load = useCallback(async (): Promise<void> => {
    if (!token) return;
    setLoading(true);
    try {
      const res = await apiGet<PoDetail>(`/api/stock/purchase-orders/${poId}`, token);
      setPo(res);
      const init: Record<number, string> = {};
      for (const it of res.items) {
        init[it.ingredient_id] =
          it.quantity_received > 0 ? String(it.quantity_received) : String(it.quantity_ordered);
      }
      setReceivedQtys(init);
    } catch (e) {
      showError(getApiErrorMessage(e, "Could not load purchase order."));
    } finally {
      setLoading(false);
    }
  }, [token, poId, showError]);

  useEffect(() => {
    void load();
  }, [load]);

  const transition = async (
    target: "SENT" | "CANCELLED" | "RECEIVED" | "PARTIALLY_RECEIVED" | "CLOSED_WITH_VARIANCE",
    received_items?: { ingredient_id: number; quantity_received: number }[]
  ): Promise<void> => {
    if (!token || !po) return;
    setBusy(true);
    try {
      await apiPut<PoDetail>(
        `/api/stock/purchase-orders/${po.id}/status`,
        { status: target, received_items },
        token
      );
      showSuccess(
        target === "SENT"
          ? "Purchase order marked as sent."
          : target === "CANCELLED"
            ? "Purchase order cancelled."
            : "Receipt recorded successfully."
      );
      setReceiveMode(false);
      void load();
    } catch (e) {
      showError(e instanceof ApiError ? e.message : "Could not update status.");
    } finally {
      setBusy(false);
    }
  };

  const submitReceipt = async (mode: "RECEIVED" | "PARTIALLY_RECEIVED"): Promise<void> => {
    if (!po) return;
    const received_items = po.items.map((it) => {
      const raw = receivedQtys[it.ingredient_id];
      const num = Number(raw);
      const qty = Number.isFinite(num) && num >= 0 ? num : 0;
      return { ingredient_id: it.ingredient_id, quantity_received: qty };
    });
    if (mode === "PARTIALLY_RECEIVED" && received_items.every((r) => r.quantity_received <= 0)) {
      showError("Enter at least one received quantity to mark partially received.");
      return;
    }
    await transition(mode, received_items);
  };

  if (loading || !po) {
    return (
      <div className="flex min-h-0 flex-1 flex-col gap-4">
        <Button type="button" variant="ghost" onClick={onBack} className="self-start">
          <ArrowLeft className="mr-2 h-4 w-4" />
          Back to purchase orders
        </Button>
        <div className="flex flex-1 items-center justify-center text-fg-muted">Loading…</div>
      </div>
    );
  }

  const pillClass = STATUS_PILL_CLASS[po.status] ?? STATUS_PILL_CLASS.DRAFT;
  const statusLabel = STATUS_LABELS[po.status] ?? po.status;
  const isDraft = po.status === "DRAFT";
  const isSent = po.status === "SENT";
  const isPartial = po.status === "PARTIALLY_RECEIVED";
  const isTerminal = po.status === "RECEIVED" || po.status === "CLOSED_WITH_VARIANCE" || po.status === "CANCELLED";

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4">
      <Button type="button" variant="ghost" onClick={onBack} className="self-start">
        <ArrowLeft className="mr-2 h-4 w-4" />
        Back to purchase orders
      </Button>

      <div className="rounded-xl border border-bg-modal bg-bg-card p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="font-mono text-2xl font-semibold text-fg-yellow">{po.po_number}</h2>
            <p className="mt-1 text-sm text-fg-muted">
              Supplier: <span className="text-fg-white">{po.supplier?.name ?? "—"}</span>
            </p>
            <p className="text-xs text-fg-muted">
              Created {fmtDateTime(po.created_at)}
              {po.created_by_name ? ` by ${po.created_by_name}` : ""} · Expected delivery {fmtDate(po.expected_delivery)}
            </p>
          </div>
          <div className="flex flex-col items-end gap-2">
            <span className={cn("rounded-full px-3 py-1 text-xs font-medium", pillClass)}>
              {statusLabel}
            </span>
            <span className="text-sm text-fg-muted">
              Total: <span className="font-semibold text-fg-white">{formatMoney(currencySymbol, po.total_amount)}</span>
            </span>
          </div>
        </div>
        {po.notes ? (
          <div className="mt-4 rounded-md border border-bg-modal/60 bg-bg-page/30 p-3 text-sm text-fg-muted">
            <span className="font-medium text-fg-white">Notes: </span>
            {po.notes}
          </div>
        ) : null}
      </div>

      <div className="min-h-0 flex-1 overflow-auto rounded-xl border border-bg-modal bg-bg-card">
        <table className="w-full text-sm">
          <thead className="sticky top-0 bg-bg-page/40 text-xs uppercase tracking-wide text-fg-muted">
            <tr>
              <th className="px-4 py-3 text-left font-medium">Ingredient</th>
              <th className="px-4 py-3 text-left font-medium">Unit</th>
              <th className="px-4 py-3 text-right font-medium">Ordered Qty</th>
              <th className="px-4 py-3 text-right font-medium">Received Qty</th>
              <th className="px-4 py-3 text-right font-medium">Unit Cost</th>
              <th className="px-4 py-3 text-right font-medium">Line Total</th>
            </tr>
          </thead>
          <tbody>
            {po.items.map((it) => (
              <tr key={it.id ?? it.ingredient_id} className="border-t border-bg-modal/50">
                <td className="px-4 py-3 text-fg-white">{it.ingredient_name}</td>
                <td className="px-4 py-3 text-fg-muted">{it.ingredient_unit}</td>
                <td className="px-4 py-3 text-right text-fg-white">{it.quantity_ordered}</td>
                <td className="px-4 py-3 text-right">
                  {receiveMode ? (
                    <Input
                      type="number"
                      step="any"
                      min="0"
                      value={receivedQtys[it.ingredient_id] ?? ""}
                      onChange={(e) =>
                        setReceivedQtys((prev) => ({
                          ...prev,
                          [it.ingredient_id]: e.target.value,
                        }))
                      }
                      className="h-9 w-24 bg-bg-page text-right"
                    />
                  ) : (
                    <span className="text-fg-white">{it.quantity_received}</span>
                  )}
                </td>
                <td className="px-4 py-3 text-right text-fg-muted">
                  {formatMoney(currencySymbol, it.unit_cost)}
                </td>
                <td className="px-4 py-3 text-right font-medium text-fg-white">
                  {formatMoney(currencySymbol, it.line_total)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-bg-modal/60 pt-4">
        <div className="text-sm text-fg-muted">
          Status: <span className={cn("rounded px-2 py-0.5 text-xs", pillClass)}>{statusLabel}</span>
        </div>
        {canManage ? (
          <div className="flex flex-wrap items-center gap-2">
            {isDraft ? (
              <>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={busy}
                  onClick={() => onEdit(po)}
                >
                  Edit
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  className="text-fg-red hover:bg-fg-red/10"
                  disabled={busy}
                  onClick={() => setPendingCancel(true)}
                >
                  Cancel PO
                </Button>
                <Button
                  type="button"
                  size="sm"
                  className="bg-accent text-bg-page hover:brightness-110"
                  disabled={busy}
                  onClick={() => void transition("SENT")}
                >
                  Mark as Sent
                </Button>
              </>
            ) : null}
            {(isSent || isPartial) && !receiveMode ? (
              <>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  className="text-fg-red hover:bg-fg-red/10"
                  disabled={busy}
                  onClick={() => setPendingCancel(true)}
                >
                  Cancel PO
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  disabled={busy}
                  onClick={() => setReceiveMode(true)}
                >
                  Receive Stock
                </Button>
              </>
            ) : null}
            {receiveMode ? (
              <>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  onClick={() => setReceiveMode(false)}
                >
                  Cancel receipt
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  disabled={busy}
                  onClick={() => void submitReceipt("PARTIALLY_RECEIVED")}
                >
                  Save as Partially Received
                </Button>
                <Button
                  type="button"
                  size="sm"
                  className="bg-accent text-bg-page hover:brightness-110"
                  disabled={busy}
                  onClick={() => void submitReceipt("RECEIVED")}
                >
                  Confirm Receipt
                </Button>
              </>
            ) : null}
            {isTerminal ? (
              <Button type="button" variant="secondary" size="sm" disabled>
                Download PDF
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>

      <ConfirmationModal
        open={pendingCancel}
        title="Cancel purchase order"
        description={`Cancel ${po.po_number}? This cannot be undone.`}
        destructive
        onCancel={() => setPendingCancel(false)}
        onConfirm={() => {
          setPendingCancel(false);
          void transition("CANCELLED");
        }}
      />
    </div>
  );
};

const CreatePoModal = ({
  token,
  suppliers,
  editing,
  onClose,
  onSaved,
}: {
  token: string | null;
  suppliers: SupplierRow[];
  editing?: PoDetail;
  onClose: () => void;
  onSaved: () => void;
}): JSX.Element => {
  const { showError, showSuccess } = useToast();
  const currencySymbol = useSettingsStore((s) => s.outlet.currencySymbol ?? "₹");

  const [supplierId, setSupplierId] = useState<string>(
    editing ? String(editing.supplier?.id ?? "") : ""
  );
  const [expectedDelivery, setExpectedDelivery] = useState<string>(editing?.expected_delivery ?? "");
  const [notes, setNotes] = useState<string>(editing?.notes ?? "");

  type RowDraft = {
    key: string;
    ingredient_id: number | null;
    ingredient_name: string;
    ingredient_unit: string;
    quantity: string;
    unit_cost_rupees: string;
  };
  const initialRows: RowDraft[] = editing
    ? editing.items.map((it, idx) => ({
        key: `e-${idx}`,
        ingredient_id: it.ingredient_id,
        ingredient_name: it.ingredient_name,
        ingredient_unit: it.ingredient_unit,
        quantity: String(it.quantity_ordered),
        unit_cost_rupees: (it.unit_cost / 100).toFixed(2),
      }))
    : [{ key: "n-0", ingredient_id: null, ingredient_name: "", ingredient_unit: "", quantity: "", unit_cost_rupees: "" }];
  const [rows, setRows] = useState<RowDraft[]>(initialRows);

  const [allIngredients, setAllIngredients] = useState<IngredientRow[]>([]);
  const [activeSearch, setActiveSearch] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      if (!token) return;
      try {
        const res = await apiGet<IngredientRow[]>("/api/stock/ingredients?active_only=true", token);
        if (!cancelled) {
          setAllIngredients(Array.isArray(res) ? res : []);
        }
      } catch {
        if (!cancelled) setAllIngredients([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [token]);

  const filteredIngredients = useMemo(() => {
    const term = searchQuery.trim().toLowerCase();
    if (!term) return allIngredients.slice(0, 50);
    return allIngredients
      .filter((i) => i.name.toLowerCase().includes(term) || i.unit.toLowerCase().includes(term))
      .slice(0, 50);
  }, [allIngredients, searchQuery]);

  const total = rows.reduce((sum, r) => {
    const q = Number(r.quantity);
    const u = Number(r.unit_cost_rupees);
    if (!Number.isFinite(q) || !Number.isFinite(u)) return sum;
    return sum + Math.round(q * u * 100);
  }, 0);

  const setRow = (key: string, patch: Partial<RowDraft>): void => {
    setRows((prev) => prev.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  };

  const removeRow = (key: string): void => {
    setRows((prev) => (prev.length <= 1 ? prev : prev.filter((r) => r.key !== key)));
  };

  const addRow = (): void => {
    setRows((prev) => [
      ...prev,
      {
        key: `n-${prev.length}-${Date.now()}`,
        ingredient_id: null,
        ingredient_name: "",
        ingredient_unit: "",
        quantity: "",
        unit_cost_rupees: "",
      },
    ]);
  };

  const canSubmit =
    !saving &&
    Boolean(supplierId) &&
    rows.length > 0 &&
    rows.every(
      (r) =>
        r.ingredient_id !== null &&
        Number(r.quantity) > 0 &&
        Number.isFinite(Number(r.unit_cost_rupees)) &&
        Number(r.unit_cost_rupees) >= 0
    );

  const submit = async (): Promise<void> => {
    if (!token || !canSubmit) return;
    setSaving(true);
    try {
      const body = {
        supplier_id: Number(supplierId),
        expected_delivery: expectedDelivery || null,
        notes: notes.trim() || null,
        line_items: rows.map((r) => ({
          ingredient_id: r.ingredient_id,
          quantity_ordered: Number(r.quantity),
          unit_cost: Number(r.unit_cost_rupees),
        })),
      };
      if (editing) {
        await apiPut(`/api/stock/purchase-orders/${editing.id}`, body, token);
        showSuccess("Purchase order updated.");
      } else {
        await apiPost("/api/stock/purchase-orders", body, token);
        showSuccess("Purchase order created.");
      }
      onSaved();
    } catch (e) {
      showError(getApiErrorMessage(e, "Save failed."));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog.Root open onOpenChange={(o) => !o && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[70] bg-bg-modal/60" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-[80] flex max-h-[92vh] w-full max-w-3xl -translate-x-1/2 -translate-y-1/2 flex-col rounded-lg border border-bg-modal bg-bg-modal shadow-xl">
          <div className="flex items-center justify-between border-b border-bg-modal/70 p-5">
            <Dialog.Title className="text-lg font-semibold text-fg-yellow">
              {editing ? `Edit ${editing.po_number}` : "Create purchase order"}
            </Dialog.Title>
            <Button type="button" size="icon" variant="ghost" aria-label="Close" onClick={onClose}>
              <X className="h-5 w-5" />
            </Button>
          </div>
          <div className="flex-1 space-y-4 overflow-y-auto p-5">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label className="text-fg-muted">Supplier *</Label>
                <select
                  className="mt-1 h-10 w-full rounded-md border border-bg-modal bg-bg-card px-3 text-sm text-fg-white"
                  value={supplierId}
                  onChange={(e) => setSupplierId(e.target.value)}
                >
                  <option value="">Select supplier…</option>
                  {suppliers.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <Label className="text-fg-muted">Expected delivery</Label>
                <div className="mt-1">
                  <DatePicker
                    value={expectedDelivery}
                    onChange={setExpectedDelivery}
                    placeholder="Expected delivery date"
                    clearable
                  />
                </div>
              </div>
            </div>
            <div>
              <Label className="text-fg-muted">Notes</Label>
              <textarea
                className="mt-1 w-full rounded-md border border-bg-modal bg-bg-card px-3 py-2 text-sm text-fg-white placeholder:text-fg-muted focus:outline-none focus:ring-2 focus:ring-accent"
                rows={2}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
              />
            </div>

            <div>
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-fg-yellow">Line items</h3>
                <Button type="button" variant="secondary" size="sm" onClick={addRow}>
                  <Plus className="mr-1 h-4 w-4" />
                  Add row
                </Button>
              </div>

              <div className="mt-3 space-y-2">
                {rows.map((r) => {
                  const lineTotalPaise = (() => {
                    const q = Number(r.quantity);
                    const u = Number(r.unit_cost_rupees);
                    if (!Number.isFinite(q) || !Number.isFinite(u)) return 0;
                    return Math.round(q * u * 100);
                  })();
                  return (
                    <div key={r.key} className="rounded-md border border-bg-modal/60 bg-bg-card p-3">
                      <div className="grid grid-cols-12 items-end gap-2">
                        <div className="col-span-5">
                          <Label className="text-xs uppercase tracking-wide text-fg-muted">Item</Label>
                          {r.ingredient_id !== null ? (
                            <div className="mt-1 flex items-center justify-between rounded-md border border-bg-modal bg-bg-page px-3 py-2">
                              <div>
                                <p className="text-sm font-medium text-fg-white">{r.ingredient_name}</p>
                                <p className="text-xs text-fg-muted">{r.ingredient_unit}</p>
                              </div>
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                onClick={() => {
                                  setRow(r.key, {
                                    ingredient_id: null,
                                    ingredient_name: "",
                                    ingredient_unit: "",
                                  });
                                  setActiveSearch(r.key);
                                  setSearchQuery("");
                                }}
                              >
                                Change
                              </Button>
                            </div>
                          ) : (
                            <div className="relative mt-1">
                              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-fg-muted" />
                              <Input
                                placeholder="Search items…"
                                className="pl-9"
                                value={activeSearch === r.key ? searchQuery : ""}
                                onChange={(e) => {
                                  setActiveSearch(r.key);
                                  setSearchQuery(e.target.value);
                                }}
                                onFocus={() => {
                                  setActiveSearch(r.key);
                                }}
                              />
                              {activeSearch === r.key ? (
                                <div className="absolute z-10 mt-1 max-h-80 w-full overflow-y-auto rounded-md border border-bg-modal bg-bg-card shadow-lg">
                                  {filteredIngredients.length === 0 ? (
                                    <p className="p-3 text-sm text-fg-muted">No ingredients match.</p>
                                  ) : (
                                    filteredIngredients.map((i) => (
                                      <button
                                        key={i.id}
                                        type="button"
                                        className="flex w-full items-center justify-between px-3 py-2 text-left text-sm hover:bg-bg-modal/50"
                                        onClick={() => {
                                          setRow(r.key, {
                                            ingredient_id: i.id,
                                            ingredient_name: i.name,
                                            ingredient_unit: i.unit,
                                          });
                                          setActiveSearch(null);
                                          setSearchQuery("");
                                        }}
                                      >
                                        <span className="text-fg-white">{i.name}</span>
                                        <span className="text-xs text-fg-muted">{i.unit}</span>
                                      </button>
                                    ))
                                  )}
                                </div>
                              ) : null}
                            </div>
                          )}
                        </div>
                        <div className="col-span-3">
                          <Label className="text-xs uppercase tracking-wide text-fg-muted">Quantity</Label>
                          <Input
                            type="number"
                            step="any"
                            min="0.001"
                            className="mt-1"
                            value={r.quantity}
                            onChange={(e) => setRow(r.key, { quantity: e.target.value })}
                          />
                        </div>
                        <div className="col-span-3">
                          <Label className="text-xs uppercase tracking-wide text-fg-muted">Unit cost</Label>
                          <Input
                            type="number"
                            step="0.01"
                            min="0"
                            className="mt-1"
                            placeholder={`${currencySymbol}0.00`}
                            value={r.unit_cost_rupees}
                            onChange={(e) => setRow(r.key, { unit_cost_rupees: e.target.value })}
                          />
                        </div>
                        <div className="col-span-1 flex items-center justify-end pb-2">
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            disabled={rows.length <= 1}
                            onClick={() => removeRow(r.key)}
                            aria-label="Remove line"
                          >
                            <Trash2 className="h-4 w-4 text-fg-red" />
                          </Button>
                        </div>
                      </div>
                      <div className="mt-2 text-right text-xs text-fg-muted">
                        Line total: <span className="text-fg-white">{formatMoney(currencySymbol, lineTotalPaise)}</span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>

          <div className="flex items-center justify-between border-t border-bg-modal/70 p-4">
            <div className="text-sm text-fg-muted">
              Total: <span className="font-semibold text-fg-white">{formatMoney(currencySymbol, total)}</span>
            </div>
            <div className="flex gap-2">
              <Button type="button" variant="secondary" onClick={onClose}>
                Cancel
              </Button>
              <Button
                type="button"
                className="bg-accent text-bg-page hover:brightness-110"
                disabled={!canSubmit}
                onClick={() => void submit()}
              >
                {saving ? "Saving…" : editing ? "Save changes" : "Create"}
              </Button>
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
};
