import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import {
  Banknote,
  ChevronLeft,
  ChevronRight,
  Download,
  Filter,
  Printer,
  Ban,
  Receipt,
  Search,
} from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import { Input } from "@renderer/components/ui/input";
import { Label } from "@renderer/components/ui/label";
import { DatePicker } from "@renderer/components/ui/date-picker";
import { ConfirmationModal } from "@renderer/components/modals/ConfirmationModal";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@renderer/components/ui/tooltip";
import { ApiError, apiGet, apiPost } from "@renderer/lib/api";
import { lineTotalFromParts } from "@shared/billing-calc";
import { formatMoney } from "@renderer/lib/format-money";
import { buildThermalInvoiceDocumentHtml, type InvoicePrintPayload } from "@renderer/lib/invoice-print-html";
import { downloadReceiptPdf } from "@renderer/lib/receipt-pdf-download";
import { ensureRealtimeConnected, subscribeRealtimeEvent } from "@renderer/lib/realtime";
import { useAuthStore } from "@renderer/stores/auth-store";
import { useSettingsStore } from "@renderer/stores/settings-store";
import { useToast } from "@renderer/hooks/useToast";

type DatePreset = "today" | "last7" | "month" | "prevMonth" | "custom";
type OrderTypeF = "ALL" | "DINE_IN" | "TAKEAWAY" | "DELIVERY";
type PayF = "ALL" | "PAID" | "NOT_PAID";
type StatusF = "ALL" | "LOCKED" | "VOID";

interface ReceiptRow {
  id: number;
  receipt_number: string;
  billed_at: string;
  created_at: string;
  status: string;
  payment_status: string;
  total_amount: number;
  refunded_paise: number;
  order_id: number;
  order_type: string;
  table_name: string | null;
  customer_name: string | null;
  token_number: number | null;
  payment_mode_name: string | null;
}

const useDebounced = <T,>(value: T, ms: number): T => {
  const [d, setD] = useState(value);
  useEffect(() => {
    const t = window.setTimeout(() => setD(value), ms);
    return () => window.clearTimeout(t);
  }, [value, ms]);
  return d;
};

const localYmd = (d: Date, tz: string): string => {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(d);
  } catch {
    return d.toISOString().slice(0, 10);
  }
};

const addDaysYmd = (ymd: string, deltaDays: number, tz: string): string => {
  const [y, m, da] = ymd.split("-").map((x) => Number.parseInt(x, 10));
  const utc = new Date(Date.UTC(y, m - 1, da));
  utc.setUTCDate(utc.getUTCDate() + deltaDays);
  return localYmd(utc, tz);
};

const orderTypeBadge = (t: string): string => {
  if (t === "DINE_IN") {
    return "text-fg-green";
  }
  if (t === "TAKEAWAY") {
    return "text-fg-blue";
  }
  if (t === "DELIVERY") {
    return "text-fg-yellow";
  }
  return "text-fg-muted";
};

const tableOrRef = (row: ReceiptRow): string => {
  if (row.order_type === "DINE_IN") {
    return row.table_name?.trim() || "N/A";
  }
  if (row.customer_name?.trim()) {
    return row.customer_name.trim();
  }
  if (row.token_number != null) {
    return `Token #${row.token_number}`;
  }
  return "N/A";
};

export const ReceiptsPage = (): JSX.Element => {
  const token = useAuthStore((s) => s.token);
  const permissions = useAuthStore((s) => s.permissions);
  const [searchParams, setSearchParams] = useSearchParams();
  const { showError, showSuccess, showInfoPersistent } = useToast();
  const currencySymbol = useSettingsStore((s) => s.outlet.currencySymbol ?? "₹");
  const timezone = useSettingsStore((s) => s.outlet.timezone ?? "UTC");

  const isAdmin = permissions.includes("CAN_MANAGE_ROLES");
  const canPrint = permissions.includes("CAN_PRINT_INVOICE");
  const canRefund = permissions.includes("CAN_REFUND_RECEIPT");
  const canVoid = permissions.includes("CAN_VOID_RECEIPT");
  const canMarkInternalNote = canPrint || isAdmin;

  const [search, setSearch] = useState("");
  const debouncedSearch = useDebounced(search, 300);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const filterPanelRef = useRef<HTMLDivElement | null>(null);
  const filterToggleRef = useRef<HTMLButtonElement | null>(null);
  const [preset, setPreset] = useState<DatePreset>("today");
  const [dateFrom, setDateFrom] = useState(() => localYmd(new Date(), timezone));
  const [dateTo, setDateTo] = useState(() => localYmd(new Date(), timezone));
  const [orderTypeF, setOrderTypeF] = useState<OrderTypeF>("ALL");
  const [payF, setPayF] = useState<PayF>("ALL");
  const [statusF, setStatusF] = useState<StatusF>("ALL");

  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [rows, setRows] = useState<ReceiptRow[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [totalPages, setTotalPages] = useState(1);

  const [detailId, setDetailId] = useState<number | null>(null);
  const [detail, setDetail] = useState<Record<string, unknown> | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [viewVersion, setViewVersion] = useState<{ num: number; snapshot: unknown } | null>(null);

  const [refundOpen, setRefundOpen] = useState(false);
  const [refundTargetId, setRefundTargetId] = useState<number | null>(null);
  const [refundMaxPaise, setRefundMaxPaise] = useState(0);
  const [refundRupees, setRefundRupees] = useState("");
  const [refundReason, setRefundReason] = useState("");
  const [newNote, setNewNote] = useState("");
  const [newNoteInternal, setNewNoteInternal] = useState(false);
  const [noteBusy, setNoteBusy] = useState(false);
  const [voidOpen, setVoidOpen] = useState(false);
  const [voidReason, setVoidReason] = useState("");
  const [printBusy, setPrintBusy] = useState(false);
  const [pdfBusy, setPdfBusy] = useState(false);

  const onDownloadPdf = useCallback(
    async (receiptId: number, label?: "VOID" | "REVISED" | "ORIGINAL" | null, version?: number | null) => {
      if (pdfBusy) {
        return;
      }
      setPdfBusy(true);
      try {
        const result = await downloadReceiptPdf(token, receiptId, { label: label ?? null, version: version ?? null });
        if (!result.success && result.filePath !== undefined) {
          showError("Could not save PDF file.");
        } else if (result.success) {
          showSuccess(`Saved: ${result.filePath?.split(/[\\/]/).pop() ?? "Receipt.pdf"}`);
        }
      } catch (e) {
        showError(e instanceof ApiError ? e.message : "PDF download failed.");
      } finally {
        setPdfBusy(false);
      }
    },
    [token, pdfBusy, showError, showSuccess]
  );

  const applyPreset = useCallback(
    (p: DatePreset): void => {
      const today = localYmd(new Date(), timezone);
      if (p === "today") {
        setDateFrom(today);
        setDateTo(today);
      } else if (p === "last7") {
        setDateFrom(addDaysYmd(today, -6, timezone));
        setDateTo(today);
      } else if (p === "month") {
        const [y, m] = today.split("-").map((x) => Number.parseInt(x, 10));
        setDateFrom(`${y}-${String(m).padStart(2, "0")}-01`);
        setDateTo(today);
      } else if (p === "prevMonth") {
        const [y, m] = today.split("-").map((x) => Number.parseInt(x, 10));
        const pm = m === 1 ? 12 : m - 1;
        const py = m === 1 ? y - 1 : y;
        const last = new Date(Date.UTC(py, pm, 0)).getUTCDate();
        setDateFrom(`${py}-${String(pm).padStart(2, "0")}-01`);
        setDateTo(`${py}-${String(pm).padStart(2, "0")}-${String(last).padStart(2, "0")}`);
      }
      setPreset(p);
    },
    [timezone]
  );

  useEffect(() => {
    applyPreset("today");
  }, [applyPreset]);

  const activeFilterCount = useMemo(() => {
    let n = 0;
    if (orderTypeF !== "ALL") {
      n += 1;
    }
    if (payF !== "ALL") {
      n += 1;
    }
    if (statusF !== "ALL") {
      n += 1;
    }
    return n;
  }, [orderTypeF, payF, statusF]);

  const fetchList = useCallback(async (): Promise<void> => {
    if (!token) {
      return;
    }
    setLoading(true);
    try {
      const q = new URLSearchParams();
      if (debouncedSearch.trim()) {
        q.set("search", debouncedSearch.trim());
      }
      if (orderTypeF !== "ALL") {
        q.set("order_type", orderTypeF);
      }
      if (payF !== "ALL") {
        q.set("payment_status", payF);
      }
      if (statusF !== "ALL") {
        q.set("status", statusF);
      }
      q.set("date_from", dateFrom);
      q.set("date_to", dateTo);
      q.set("page", String(page));
      q.set("limit", "25");
      const res = await apiGet<{
        receipts: ReceiptRow[];
        total_count: number;
        total_pages: number;
      }>(`/api/receipts?${q.toString()}`, token);
      setRows(res.receipts ?? []);
      setTotalCount(res.total_count ?? 0);
      setTotalPages(Math.max(1, res.total_pages ?? 1));
    } catch (e) {
      showError(e instanceof ApiError ? e.message : "Could not load receipts.");
      setRows([]);
    } finally {
      setLoading(false);
    }
  }, [token, debouncedSearch, orderTypeF, payF, statusF, dateFrom, dateTo, page, showError]);

  useEffect(() => {
    void fetchList();
  }, [fetchList]);

  const ridParam = searchParams.get("receipt_id");
  useEffect(() => {
    if (!ridParam) {
      return;
    }
    const id = Number.parseInt(ridParam, 10);
    if (Number.isInteger(id)) {
      setDetailId(id);
      setSearchParams(
        (prev) => {
          const n = new URLSearchParams(prev);
          n.delete("receipt_id");
          return n;
        },
        { replace: true }
      );
    }
  }, [ridParam, setSearchParams]);

  const loadDetail = useCallback(async (): Promise<void> => {
    if (!token || detailId == null) {
      setDetail(null);
      return;
    }
    setDetailLoading(true);
    setViewVersion(null);
    try {
      const d = await apiGet<Record<string, unknown>>(`/api/receipts/${detailId}`, token);
      setDetail(d);
    } catch (e) {
      showError(e instanceof ApiError ? e.message : "Could not load receipt.");
      setDetail(null);
    } finally {
      setDetailLoading(false);
    }
  }, [token, detailId, showError]);

  useEffect(() => {
    void loadDetail();
  }, [loadDetail]);

  useEffect(() => {
    ensureRealtimeConnected();
    const off0 = subscribeRealtimeEvent("RECEIPT_GENERATED", () => {
      void fetchList();
    });
    const off1 = subscribeRealtimeEvent("RECEIPT_REFUNDED", (payload: unknown) => {
      void fetchList();
      const p = payload as { receipt_id?: number };
      if (detailId != null && p.receipt_id === detailId) {
        void loadDetail();
      }
    });
    const off2 = subscribeRealtimeEvent("RECEIPT_VOIDED", () => void fetchList());
    return () => {
      off0();
      off1();
      off2();
    };
  }, [fetchList, loadDetail, detailId]);

  // Close the expanded filter panel when the user clicks anywhere outside the
  // panel or the toggle button — replaces the explicit "Close" affordance.
  useEffect(() => {
    if (!filtersOpen) {
      return;
    }
    const handler = (event: MouseEvent): void => {
      const target = event.target as Node | null;
      if (!target) {
        return;
      }
      if (filterPanelRef.current?.contains(target)) {
        return;
      }
      if (filterToggleRef.current?.contains(target)) {
        return;
      }
      setFiltersOpen(false);
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [filtersOpen]);

  const openPrint = useCallback(async (payload: InvoicePrintPayload): Promise<void> => {
    const html = buildThermalInvoiceDocumentHtml(payload);
    const api = window.electronAPI?.openInvoiceHtml;
    if (api) {
      setPrintBusy(true);
      try {
        await api(html);
      } finally {
        setPrintBusy(false);
      }
    }
  }, []);

  const onPrint = async (label?: string | null, version?: number | null): Promise<void> => {
    if (!token || detailId == null || !canPrint) {
      return;
    }
    try {
      const q = new URLSearchParams();
      if (label) {
        q.set("label", label);
      }
      if (version != null) {
        q.set("version", String(version));
      }
      const qs = q.toString();
      const url = qs ? `/api/receipts/${detailId}/print-data?${qs}` : `/api/receipts/${detailId}/print-data`;
      const res = await apiGet<{ print: InvoicePrintPayload }>(url, token);
      await openPrint(res.print);
    } catch (e) {
      showError(e instanceof ApiError ? e.message : "Print failed.");
    }
  };

  const receiptRaw = detail?.receipt as Record<string, unknown> | undefined;
  const snapReceipt =
    viewVersion?.snapshot && typeof viewVersion.snapshot === "object"
      ? ((viewVersion.snapshot as Record<string, unknown>).receipt as Record<string, unknown> | undefined)
      : undefined;
  const displayReceipt =
    receiptRaw != null ? (snapReceipt ?? receiptRaw) : (undefined as Record<string, unknown> | undefined);
  const order = detail?.order as Record<string, unknown> | undefined;
  const versions = (detail?.versions ?? []) as {
    version_number: number;
    locked_at: string;
    locked_by_name: string | null;
    snapshot_json?: unknown;
  }[];
  const versionVisible = detail?.version_history_visible === true;
  const currentVersion = Number(receiptRaw?.version ?? 1);

  const refundSummaryDetail = detail?.refund_summary as
    | { remaining_paise?: number; total_refunded_paise?: number }
    | undefined;
  const detailRefundRemaining =
    receiptRaw != null && receiptRaw.status === "LOCKED"
      ? Math.max(
          0,
          refundSummaryDetail?.remaining_paise ??
            Number(receiptRaw.total_amount ?? 0) - Number(refundSummaryDetail?.total_refunded_paise ?? 0)
        )
      : 0;

  const refundsList = (detail?.refunds ?? []) as {
    id: number;
    amount_paise: number;
    reason: string;
    created_by: number;
    created_by_name: string | null;
    created_at: string;
  }[];
  const notesList = (detail?.notes ?? []) as {
    id: number;
    body: string;
    is_internal: boolean;
    created_by: number;
    created_by_name: string | null;
    created_at: string;
  }[];

  const refundPaiseDraft = Math.round(Number.parseFloat(refundRupees) * 100);
  const refundFormValid =
    refundReason.trim().length > 0 &&
    Number.isFinite(Number.parseFloat(refundRupees)) &&
    Number.isInteger(refundPaiseDraft) &&
    refundPaiseDraft > 0 &&
    refundPaiseDraft <= refundMaxPaise;

  const openRefundModal = (id: number, maxPaise: number): void => {
    if (maxPaise <= 0) {
      return;
    }
    setRefundTargetId(id);
    setRefundMaxPaise(maxPaise);
    setRefundRupees("");
    setRefundReason("");
    setRefundOpen(true);
  };

  const onConfirmRefund = async (): Promise<void> => {
    const rid = refundTargetId;
    if (!token || rid == null || !refundFormValid) {
      return;
    }
    try {
      await apiPost(`/api/receipts/${rid}/refund`, { amount_paise: refundPaiseDraft, reason: refundReason.trim() }, token);
      setRefundOpen(false);
      setRefundTargetId(null);
      setRefundRupees("");
      setRefundReason("");
      showSuccess("Refund recorded.");
      void fetchList();
      if (detailId === rid) {
        void loadDetail();
      }
    } catch (e) {
      showError(e instanceof ApiError ? e.message : "Could not record refund.");
    }
  };

  const onAddNote = async (): Promise<void> => {
    if (!token || detailId == null || !newNote.trim()) {
      return;
    }
    setNoteBusy(true);
    try {
      const body: { body: string; is_internal?: boolean } = { body: newNote.trim() };
      if (canMarkInternalNote && newNoteInternal) {
        body.is_internal = true;
      }
      await apiPost(`/api/receipts/${detailId}/notes`, body, token);
      setNewNote("");
      setNewNoteInternal(false);
      showSuccess("Note added.");
      void loadDetail();
    } catch (e) {
      showError(e instanceof ApiError ? e.message : "Could not add note.");
    } finally {
      setNoteBusy(false);
    }
  };

  const onConfirmVoid = async (): Promise<void> => {
    if (!token || detailId == null || !voidReason.trim()) {
      return;
    }
    try {
      await apiPost(`/api/receipts/${detailId}/void`, { reason: voidReason.trim() }, token);
      setVoidOpen(false);
      setVoidReason("");
      showInfoPersistent(
        "Receipt voided. Note: Stock deductions from this receipt have not been automatically reversed. Please make manual stock adjustments in the Stock module if needed."
      );
      setDetailId(null);
      void fetchList();
    } catch (e) {
      showError(e instanceof ApiError ? e.message : "Could not void receipt.");
    }
  };

  const clearFilters = (): void => {
    setOrderTypeF("ALL");
    setPayF("ALL");
    setStatusF("ALL");
    applyPreset("today");
    setPage(1);
  };

  const formatListTime = (iso: string): string => {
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

  const statusReceiptBadge = (s: string): { cls: string; label: string } => {
    if (s === "LOCKED") {
      return { cls: "bg-bg-modal text-fg-muted", label: "LOCKED" };
    }
    if (s === "REOPENED") {
      return { cls: "bg-fg-yellow/20 text-fg-yellow", label: "REOPENED" };
    }
    if (s === "VOID") {
      return { cls: "bg-fg-red/20 text-fg-red", label: "VOID" };
    }
    return { cls: "bg-bg-modal text-fg-muted", label: s };
  };

  const hasNonDefaultFilters =
    orderTypeF !== "ALL" || payF !== "ALL" || statusF !== "ALL" || preset !== "today" || dateFrom !== dateTo;

  return (
    <TooltipProvider>
      <div className="flex min-h-0 flex-1 flex-col gap-3 p-4 md:p-6">
        <div className="space-y-3 rounded-xl border border-bg-modal bg-bg-card px-3 py-3">
          <div className="flex flex-wrap items-center gap-3">
            <div className="relative min-w-[260px] flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-fg-muted" />
              <Input
                placeholder="Search by receipt ID, customer name, table, or order ID"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setPage(1);
                }}
                className="bg-bg-page pl-9"
              />
            </div>
            <Button
              ref={filterToggleRef}
              type="button"
              variant="secondary"
              className="gap-2"
              onClick={() => setFiltersOpen((o) => !o)}
            >
              <Filter className="h-4 w-4" />
              Filters{activeFilterCount > 0 ? ` (${activeFilterCount})` : ""}
            </Button>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            {(["today", "last7", "month", "prevMonth"] as const).map((p) => (
              <Button
                key={p}
                type="button"
                size="sm"
                variant={preset === p ? "default" : "secondary"}
                className={preset === p ? "bg-accent text-bg-page" : ""}
                onClick={() => {
                  applyPreset(p);
                  setPage(1);
                }}
              >
                {p === "today"
                  ? "Today"
                  : p === "last7"
                    ? "Last 7 Days"
                    : p === "month"
                      ? "This Month"
                      : "Last Month"}
              </Button>
            ))}
            <Button
              type="button"
              size="sm"
              variant={preset === "custom" ? "default" : "secondary"}
              className={preset === "custom" ? "bg-accent text-bg-page" : ""}
              onClick={() => setPreset("custom")}
            >
              Custom
            </Button>
            {preset === "custom" ? (
              <div className="flex flex-wrap items-center gap-2">
                <DatePicker
                  value={dateFrom}
                  max={dateTo || undefined}
                  onChange={(next) => {
                    setDateFrom(next);
                    setPage(1);
                  }}
                  width={170}
                  placeholder="From"
                />
                <span className="text-fg-muted">to</span>
                <DatePicker
                  value={dateTo}
                  min={dateFrom || undefined}
                  onChange={(next) => {
                    setDateTo(next);
                    setPage(1);
                  }}
                  width={170}
                  placeholder="To"
                />
              </div>
            ) : null}
            <Tooltip>
              <TooltipTrigger asChild>
                <span className="ml-auto">
                  <Button type="button" size="sm" variant="secondary" disabled className="cursor-not-allowed opacity-50">
                    Export
                  </Button>
                </span>
              </TooltipTrigger>
              <TooltipContent>Export coming in a future version.</TooltipContent>
            </Tooltip>
          </div>
        </div>

        {filtersOpen ? (
          <div ref={filterPanelRef} className="rounded-xl border border-bg-modal bg-bg-card p-4">
            <div className="flex flex-wrap gap-6">
              <div className="min-w-[160px] flex-1">
                <p className="mb-2 text-xs font-semibold uppercase text-fg-muted">Order type</p>
                <div className="flex flex-col gap-2">
                  {(["ALL", "DINE_IN", "TAKEAWAY", "DELIVERY"] as const).map((v) => (
                    <label key={v} className="flex items-center gap-2 text-sm text-fg-white">
                      <input
                        type="radio"
                        name="rot"
                        checked={orderTypeF === v}
                        onChange={() => {
                          setOrderTypeF(v);
                          setPage(1);
                        }}
                        className="accent-accent"
                      />
                      {v === "ALL" ? "All" : v.replace(/_/g, " ")}
                    </label>
                  ))}
                </div>
              </div>
              <div className="min-w-[160px] flex-1">
                <p className="mb-2 text-xs font-semibold uppercase text-fg-muted">Payment status</p>
                <div className="flex flex-col gap-2">
                  {(["ALL", "PAID", "NOT_PAID"] as const).map((v) => (
                    <label key={v} className="flex items-center gap-2 text-sm text-fg-white">
                      <input
                        type="radio"
                        name="payf"
                        checked={payF === v}
                        onChange={() => {
                          setPayF(v);
                          setPage(1);
                        }}
                        className="accent-accent"
                      />
                      {v === "ALL" ? "All" : v === "PAID" ? "Paid" : "Not Paid"}
                    </label>
                  ))}
                </div>
              </div>
              <div className="min-w-[160px] flex-1">
                <p className="mb-2 text-xs font-semibold uppercase text-fg-muted">Receipt status</p>
                <div className="flex flex-col gap-2">
                  {(["ALL", "LOCKED", "VOID"] as const).map((v) => (
                    <label key={v} className="flex items-center gap-2 text-sm text-fg-white">
                      <input
                        type="radio"
                        name="rst"
                        checked={statusF === v}
                        onChange={() => {
                          setStatusF(v);
                          setPage(1);
                        }}
                        className="accent-accent"
                      />
                      {v === "ALL" ? "All" : v}
                    </label>
                  ))}
                </div>
              </div>
              <div className="flex min-w-[160px] flex-1 items-end">
                <Button
                  type="button"
                  variant="secondary"
                  className="w-full"
                  onClick={() => {
                    clearFilters();
                  }}
                >
                  Clear All Filters
                </Button>
              </div>
            </div>
            {!isAdmin ? (
              <p className="mt-3 text-xs text-fg-muted">Maximum custom range: 31 days (server will clamp wider ranges).</p>
            ) : (
              <p className="mt-3 text-xs text-fg-muted">Admin: up to 365 days (server will clamp wider ranges).</p>
            )}
          </div>
        ) : null}

        <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-bg-modal bg-bg-card">
          {loading ? (
            <div className="min-h-0 flex-1 space-y-2 overflow-y-auto p-4">
              {Array.from({ length: 8 }).map((_, i) => (
                <div key={i} className="h-10 animate-pulse rounded bg-bg-modal/60" />
              ))}
            </div>
          ) : rows.length === 0 ? (
            <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-4 py-20 text-center">
              <Receipt className="h-14 w-14 text-fg-muted" aria-hidden />
              <p className="text-fg-muted">No receipts found for the selected filters.</p>
              {hasNonDefaultFilters || activeFilterCount > 0 ? (
                <Button type="button" variant="secondary" onClick={clearFilters}>
                  Clear Filters
                </Button>
              ) : null}
            </div>
          ) : (
            <div className="min-h-0 flex-1 overflow-auto">
              <table className="w-full min-w-[960px] text-left text-sm">
                <thead className="sticky top-0 z-10 border-b border-bg-modal bg-bg-card text-xs uppercase text-fg-muted">
                  <tr>
                    <th className="px-3 py-2">Receipt</th>
                    <th className="px-3 py-2">Date &amp; time</th>
                    <th className="px-3 py-2">Type</th>
                    <th className="px-3 py-2">Table / ref</th>
                    <th className="px-3 py-2">Customer</th>
                    <th className="px-3 py-2">Total</th>
                    <th className="px-3 py-2">Refunded</th>
                    <th className="px-3 py-2">Pay status</th>
                    <th className="px-3 py-2">Mode</th>
                    <th className="px-3 py-2">Receipt</th>
                    <th className="px-3 py-2 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => {
                    const sb = statusReceiptBadge(row.status);
                    const refunded = row.refunded_paise ?? 0;
                    return (
                      <tr key={row.id} className="border-b border-bg-modal/50 hover:bg-bg-page/20">
                        <td className="px-3 py-2">
                          <button
                            type="button"
                            className="font-medium text-accent hover:underline"
                            onClick={() => setDetailId(row.id)}
                          >
                            {row.receipt_number}
                          </button>
                        </td>
                        <td className="px-3 py-2 text-fg-muted">{formatListTime(row.billed_at)}</td>
                        <td className="px-3 py-2">
                          <span className={`rounded px-2 py-0.5 text-xs font-medium ${orderTypeBadge(row.order_type)}`}>
                            {row.order_type.replace(/_/g, "-")}
                          </span>
                        </td>
                        <td className="px-3 py-2 text-fg-muted">{tableOrRef(row)}</td>
                        <td className="px-3 py-2 text-fg-muted">{row.customer_name?.trim() || "—"}</td>
                        <td className="px-3 py-2 font-medium text-fg-white">
                          {formatMoney(currencySymbol, row.total_amount)}
                        </td>
                        <td className="px-3 py-2 text-fg-muted">
                          {refunded > 0 ? (
                            <span className={refunded >= row.total_amount ? "font-medium text-fg-yellow" : ""}>
                              {formatMoney(currencySymbol, refunded)}
                              {refunded >= row.total_amount ? (
                                <span className="ml-1 text-xs uppercase text-fg-yellow">Full</span>
                              ) : null}
                            </span>
                          ) : (
                            "—"
                          )}
                        </td>
                        <td className="px-3 py-2">
                          <span
                            className={`rounded px-2 py-0.5 text-xs font-medium ${
                              row.payment_status === "PAID" ? "bg-fg-green/20 text-fg-green" : "bg-fg-red/20 text-fg-red"
                            }`}
                          >
                            {row.payment_status}
                          </span>
                        </td>
                        <td className="px-3 py-2 text-fg-muted">{row.payment_mode_name ?? "—"}</td>
                        <td className="px-3 py-2">
                          <span className={`rounded px-2 py-0.5 text-xs font-medium ${sb.cls}`}>{sb.label}</span>
                        </td>
                        <td className="px-3 py-2 text-right">
                          {row.status !== "VOID" ? (
                            <div className="flex justify-end gap-1">
                              {canPrint ? (
                                <Button
                                  type="button"
                                  size="icon"
                                  variant="ghost"
                                  className="text-fg-muted hover:text-fg-white"
                                  aria-label="Print"
                                  onClick={async () => {
                                    if (!token) {
                                      return;
                                    }
                                    try {
                                      const res = await apiGet<{ print: InvoicePrintPayload }>(
                                        `/api/receipts/${row.id}/print-data`,
                                        token
                                      );
                                      await openPrint(res.print);
                                    } catch (e) {
                                      showError(e instanceof ApiError ? e.message : "Print failed.");
                                    }
                                  }}
                                >
                                  <Printer className="h-4 w-4" />
                                </Button>
                              ) : null}
                              {canPrint ? (
                                <Button
                                  type="button"
                                  size="icon"
                                  variant="ghost"
                                  className="text-fg-muted hover:text-fg-white"
                                  aria-label="Download PDF"
                                  disabled={pdfBusy}
                                  onClick={() =>
                                    void onDownloadPdf(
                                      row.id,
                                      row.status === "VOID" ? "VOID" : null,
                                      null
                                    )
                                  }
                                >
                                  <Download className="h-4 w-4" />
                                </Button>
                              ) : null}
                              {canRefund && row.status === "LOCKED" && refunded < row.total_amount ? (
                                <Button
                                  type="button"
                                  size="icon"
                                  variant="ghost"
                                  className="text-fg-muted hover:text-fg-white"
                                  aria-label="Record refund"
                                  onClick={() => openRefundModal(row.id, row.total_amount - refunded)}
                                >
                                  <Banknote className="h-4 w-4" />
                                </Button>
                              ) : null}
                            </div>
                          ) : null}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {!loading && rows.length > 0 ? (
          <div className="flex shrink-0 items-center justify-center gap-4 py-2">
            <Button type="button" variant="secondary" size="sm" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
              <ChevronLeft className="h-4 w-4" />
              Previous
            </Button>
            <span className="text-sm text-fg-muted">
              Page {page} of {totalPages} ({totalCount} total)
            </span>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={page >= totalPages}
              onClick={() => setPage((p) => p + 1)}
            >
              Next
              <ChevronRight className="h-4 w-4" />
            </Button>
          </div>
        ) : null}

        {detailId != null ? (
          <>
            <div
              className="fixed inset-0 z-[85] bg-black/50"
              onClick={() => setDetailId(null)}
              aria-hidden
            />
            <div
              role="dialog"
              aria-modal="true"
              className="fixed inset-y-0 right-0 z-[86] flex max-h-screen w-full max-w-xl flex-col overflow-hidden border-l border-bg-modal bg-bg-page shadow-xl"
            >
              <div className="flex shrink-0 items-center justify-between border-b border-bg-modal px-4 py-3">
                <Button type="button" variant="ghost" size="sm" onClick={() => setDetailId(null)}>
                  Back
                </Button>
                <div className="flex gap-2">
                  {receiptRaw && canPrint ? (
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      disabled={printBusy}
                      onClick={() =>
                        void onPrint(
                          viewVersion ? "ORIGINAL" : receiptRaw.status === "VOID" ? "VOID" : null,
                          viewVersion ? viewVersion.num : null
                        )
                      }
                    >
                      Print
                    </Button>
                  ) : null}
                  {receiptRaw && canPrint ? (
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      disabled={pdfBusy}
                      onClick={() =>
                        void onDownloadPdf(
                          receiptRaw.id as number,
                          viewVersion ? "ORIGINAL" : receiptRaw.status === "VOID" ? "VOID" : null,
                          viewVersion ? viewVersion.num : null
                        )
                      }
                    >
                      <Download className="mr-1 h-4 w-4" />
                      {pdfBusy ? "Saving…" : "Download PDF"}
                    </Button>
                  ) : null}
                  {receiptRaw && receiptRaw.status === "LOCKED" && canRefund && detailRefundRemaining > 0 ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      onClick={() => openRefundModal(detailId as number, detailRefundRemaining)}
                    >
                      <Banknote className="mr-1 h-4 w-4" />
                      Refund
                    </Button>
                  ) : null}
                  {receiptRaw && receiptRaw.status === "LOCKED" && canVoid ? (
                    <Button type="button" size="sm" className="bg-fg-red text-white hover:brightness-110" onClick={() => setVoidOpen(true)}>
                      <Ban className="mr-1 h-4 w-4" />
                      Void
                    </Button>
                  ) : null}
                </div>
              </div>
              <div className="min-h-0 flex-1 overflow-y-auto p-4">
                {viewVersion ? (
                  <div className="mb-4 rounded-lg border border-fg-yellow/40 bg-fg-yellow/15 px-3 py-2 text-sm text-fg-white">
                    Viewing Version {viewVersion.num} — This is a superseded version.
                    <Button type="button" variant="ghost" className="ml-2 h-auto p-0 text-accent" onClick={() => setViewVersion(null)}>
                      Back to Current Version
                    </Button>
                  </div>
                ) : null}
                {detailLoading || !detail || !receiptRaw ? (
                  <p className="text-fg-muted">Loading…</p>
                ) : (
                  <div className="space-y-6">
                    <header>
                      <h2 className="text-2xl font-bold text-accent">{String(displayReceipt?.receipt_number ?? "")}</h2>
                      <div className="mt-1 flex flex-wrap items-center gap-2">
                        <span
                          className={`rounded px-2 py-0.5 text-xs font-medium ${statusReceiptBadge(String(receiptRaw.status)).cls}`}
                        >
                          {String(receiptRaw.status)}
                        </span>
                        <span className="text-sm text-fg-muted">{formatListTime(String(displayReceipt?.billed_at ?? ""))}</span>
                        {currentVersion > 1 ? <span className="text-sm text-fg-muted">v{currentVersion}</span> : null}
                      </div>
                    </header>

                    <section>
                      <h3 className="mb-2 text-sm font-semibold text-fg-yellow">Order</h3>
                      <p className="text-sm text-fg-white">
                        Order{" "}
                        <Link className="text-accent hover:underline" to={`/orders?history_order_id=${String(order?.id ?? "")}`}>
                          #{String(order?.id ?? "")}
                        </Link>
                      </p>
                      <p className="text-sm text-fg-muted">Type: {String(order?.order_type ?? "").replace(/_/g, " ")}</p>
                      <p className="text-sm text-fg-muted">Table / ref: {String(order?.table_name ?? "—")}</p>
                      <p className="text-sm text-fg-muted">Customer: {String(order?.customer_name ?? "—")}</p>
                      {order?.delivery_person ? (
                        <p className="text-sm text-fg-muted">Delivery: {String(order.delivery_person)}</p>
                      ) : null}
                      {order?.token_number != null ? (
                        <p className="text-sm text-fg-muted">Token: #{String(order.token_number)}</p>
                      ) : null}
                      <p className="text-sm text-fg-muted">Served by: {String(order?.created_by_name ?? "—")}</p>
                    </section>

                    <section>
                      <h3 className="mb-2 text-sm font-semibold text-fg-yellow">Line items</h3>
                      <ul className="space-y-2 text-sm">
                        {viewVersion
                          ? (
                              (viewVersion.snapshot as {
                                order_items?: {
                                  order_item: Record<string, unknown>;
                                  modifiers: { modifier_name_snapshot?: string; quantity?: number; price_snapshot?: number }[];
                                }[];
                              })
                                ?.order_items ?? []
                            ).map((entry, idx) => {
                              const it = entry.order_item;
                              const cancelled = Number(it.is_cancelled) === 1;
                              const mods = entry.modifiers ?? [];
                              const lineTot = lineTotalFromParts(
                                Number(it.price_snapshot ?? 0),
                                Number(it.quantity ?? 0),
                                mods.map((m) => ({
                                  price_snapshot: Number(m.price_snapshot ?? 0),
                                  quantity: Number(m.quantity ?? 0),
                                }))
                              );
                              return (
                                <li
                                  key={idx}
                                  className={`rounded border border-bg-modal/60 p-2 ${cancelled ? "opacity-60 line-through" : ""}`}
                                >
                                  <div className="flex justify-between gap-2">
                                    <span className="text-fg-white">
                                      {idx + 1}. {String(it.item_name_snapshot)} ({String(it.variant_name_snapshot)})
                                      {Number(it.is_taxable_snapshot) === 1 ? (
                                        <span className="ml-2 text-xs text-blue-400">GST</span>
                                      ) : null}
                                      {cancelled ? (
                                        <span className="ml-2 text-xs font-semibold text-fg-red">CANCELLED</span>
                                      ) : null}
                                    </span>
                                    <span className="text-fg-white">{formatMoney(currencySymbol, lineTot)}</span>
                                  </div>
                                  {mods.map((m, mi) => (
                                    <p key={mi} className="ml-4 text-xs text-fg-muted">
                                      {String(m.modifier_name_snapshot ?? "")} ×{Number(m.quantity ?? 0)}
                                    </p>
                                  ))}
                                </li>
                              );
                            })
                          : ((detail.line_items as Record<string, unknown>[] | undefined) ?? []).map((it, idx) => {
                              const cancelled = Number(it.is_cancelled) === 1;
                              const mods = (it.modifiers as { modifier_name_snapshot: string; quantity: number }[]) ?? [];
                              return (
                                <li
                                  key={idx}
                                  className={`rounded border border-bg-modal/60 p-2 ${cancelled ? "opacity-60 line-through" : ""}`}
                                >
                                  <div className="flex justify-between gap-2">
                                    <span className="text-fg-white">
                                      {idx + 1}. {String(it.item_name_snapshot)} ({String(it.variant_name_snapshot)})
                                      {Number(it.is_taxable_snapshot) === 1 ? (
                                        <span className="ml-2 text-xs text-blue-400">GST</span>
                                      ) : null}
                                      {cancelled ? (
                                        <span className="ml-2 text-xs font-semibold text-fg-red">CANCELLED</span>
                                      ) : null}
                                    </span>
                                    <span className="text-fg-white">{formatMoney(currencySymbol, Number(it.line_total_paise ?? 0))}</span>
                                  </div>
                                  {mods.map((m, mi) => (
                                    <p key={mi} className="ml-4 text-xs text-fg-muted">
                                      {m.modifier_name_snapshot} ×{m.quantity}
                                    </p>
                                  ))}
                                </li>
                              );
                            })}
                      </ul>
                    </section>

                    <section>
                      <h3 className="mb-2 text-sm font-semibold text-fg-yellow">Totals</h3>
                      <div className="space-y-1 text-sm text-fg-white">
                        <div className="flex justify-between">
                          <span>Subtotal</span>
                          <span>{formatMoney(currencySymbol, Number(displayReceipt?.subtotal ?? 0))}</span>
                        </div>
                        {Number(displayReceipt?.discount_amount ?? 0) > 0 ? (
                          <div className="flex justify-between text-fg-green">
                            <span>Discount</span>
                            <span>−{formatMoney(currencySymbol, Number(displayReceipt?.discount_amount)).slice(1)}</span>
                          </div>
                        ) : null}
                        {Number(displayReceipt?.additional_charges_amount ?? 0) > 0 ? (
                          <div className="flex justify-between">
                            <span>Additional charges</span>
                            <span>{formatMoney(currencySymbol, Number(displayReceipt?.additional_charges_amount))}</span>
                          </div>
                        ) : null}
                        {Number(displayReceipt?.tax_amount ?? 0) > 0 ? (
                          <div className="flex justify-between">
                            <span>GST</span>
                            <span>{formatMoney(currencySymbol, Number(displayReceipt?.tax_amount))}</span>
                          </div>
                        ) : null}
                        <div className="flex justify-between text-fg-muted">
                          <span>Round off</span>
                          <span>{formatMoney(currencySymbol, Number(displayReceipt?.round_off_amount ?? 0))}</span>
                        </div>
                        <div className="flex justify-between text-lg font-bold">
                          <span>TOTAL</span>
                          <span>{formatMoney(currencySymbol, Number(displayReceipt?.total_amount ?? 0))}</span>
                        </div>
                        {!viewVersion && refundSummaryDetail && Number(refundSummaryDetail.total_refunded_paise ?? 0) > 0 ? (
                          <div className="flex justify-between text-sm text-fg-yellow">
                            <span>Refunded (linked)</span>
                            <span>{formatMoney(currencySymbol, Number(refundSummaryDetail.total_refunded_paise ?? 0))}</span>
                          </div>
                        ) : null}
                        <p className="text-fg-muted">
                          {String(
                            (viewVersion && typeof viewVersion.snapshot === "object"
                              ? (viewVersion.snapshot as { payment_mode_name?: string }).payment_mode_name
                              : detail.payment_mode_name) ?? "—"
                          )}{" "}
                          · {String(displayReceipt?.payment_status ?? "")}
                        </p>
                      </div>
                    </section>

                    {!viewVersion && refundsList.length > 0 ? (
                      <section>
                        <h3 className="mb-2 text-sm font-semibold text-fg-yellow">Refunds</h3>
                        <ul className="space-y-2 text-sm text-fg-white">
                          {refundsList.map((r) => (
                            <li key={r.id} className="rounded border border-bg-modal/60 p-2">
                              <div className="flex justify-between gap-2 font-medium">
                                <span>{formatMoney(currencySymbol, r.amount_paise)}</span>
                                <span className="text-xs text-fg-muted">{formatListTime(r.created_at)}</span>
                              </div>
                              <p className="mt-1 text-xs text-fg-muted">{r.reason}</p>
                              <p className="text-xs text-fg-muted">By {r.created_by_name ?? `#${r.created_by}`}</p>
                            </li>
                          ))}
                        </ul>
                      </section>
                    ) : null}

                    {!viewVersion ? (
                      <section>
                        <h3 className="mb-2 text-sm font-semibold text-fg-yellow">Notes</h3>
                        <ul className="mb-3 space-y-2 text-sm text-fg-white">
                          {notesList.length === 0 ? (
                            <li className="text-fg-muted">No notes yet.</li>
                          ) : (
                            notesList.map((n) => (
                              <li key={n.id} className="rounded border border-bg-modal/60 p-2">
                                {n.is_internal ? (
                                  <span className="mb-1 inline-block rounded bg-fg-yellow/20 px-1.5 text-xs text-fg-yellow">
                                    Internal
                                  </span>
                                ) : null}
                                <p className="whitespace-pre-wrap">{n.body}</p>
                                <p className="mt-1 text-xs text-fg-muted">
                                  {n.created_by_name ?? `#${n.created_by}`} · {formatListTime(n.created_at)}
                                </p>
                              </li>
                            ))
                          )}
                        </ul>
                        {receiptRaw.status !== "VOID" ? (
                          <div className="space-y-2">
                            <Label className="text-fg-white">Add note</Label>
                            <textarea
                              value={newNote}
                              onChange={(e) => setNewNote(e.target.value)}
                              rows={3}
                              className="w-full rounded-md border border-bg-modal bg-bg-page px-3 py-2 text-sm text-fg-white placeholder:text-fg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                              placeholder="Append-only note on this receipt…"
                            />
                            {canMarkInternalNote ? (
                              <label className="flex items-center gap-2 text-sm text-fg-muted">
                                <input
                                  type="checkbox"
                                  checked={newNoteInternal}
                                  onChange={(e) => setNewNoteInternal(e.target.checked)}
                                  className="accent-accent"
                                />
                                Internal (hidden from waitstaff)
                              </label>
                            ) : null}
                            <Button
                              type="button"
                              size="sm"
                              variant="secondary"
                              disabled={noteBusy || !newNote.trim()}
                              onClick={() => void onAddNote()}
                            >
                              Add note
                            </Button>
                          </div>
                        ) : null}
                      </section>
                    ) : null}

                    <section>
                      <h3 className="mb-2 text-sm font-semibold text-fg-yellow">Audit</h3>
                      <div className="space-y-1 text-xs text-fg-muted">
                        <p>
                          Billed:{" "}
                          {String(
                            (detail.audit ? (detail.audit as Record<string, unknown>).billed_by_name : null) ?? "—"
                          )}
                        </p>
                        <p>billed_at: {formatListTime(String(receiptRaw?.billed_at ?? ""))}</p>
                        {receiptRaw.reopened_at ? (
                          <p>
                            Reopened: {String((detail.audit as Record<string, unknown>)?.reopened_by_name ?? "—")} @{" "}
                            {formatListTime(String(receiptRaw.reopened_at))}
                          </p>
                        ) : null}
                        {receiptRaw.voided_at ? (
                          <p className="text-fg-red">
                            Voided: {String((detail.audit as Record<string, unknown>)?.voided_by_name ?? "—")} @{" "}
                            {formatListTime(String(receiptRaw.voided_at))} — {String(receiptRaw.void_reason ?? "")}
                          </p>
                        ) : null}
                      </div>
                    </section>

                    {versionVisible && !viewVersion ? (
                      <section>
                        <h3 className="mb-2 text-sm font-semibold text-fg-yellow">Version history</h3>
                        <ul className="space-y-2 text-sm">
                          {versions.map((v) => (
                            <li
                              key={v.version_number}
                              className={`flex items-center justify-between rounded border px-2 py-2 ${
                                v.version_number === currentVersion ? "border-accent bg-accent/10" : "border-bg-modal"
                              } ${v.snapshot_json != null && typeof v.snapshot_json === "object" && v.version_number !== currentVersion ? "cursor-pointer hover:bg-bg-card" : ""}`}
                              onClick={() => {
                                if (v.version_number === currentVersion) {
                                  return;
                                }
                                if (v.snapshot_json != null && typeof v.snapshot_json === "object") {
                                  setViewVersion({ num: v.version_number, snapshot: v.snapshot_json });
                                }
                              }}
                            >
                              <span className="text-fg-white">
                                v{v.version_number}
                                {v.version_number === currentVersion ? " (current)" : ""}
                              </span>
                              <span className="text-fg-muted text-xs">
                                {formatListTime(v.locked_at)} · {v.locked_by_name ?? "—"}
                              </span>
                            </li>
                          ))}
                        </ul>
                      </section>
                    ) : null}
                  </div>
                )}
              </div>
            </div>
          </>
        ) : null}

        <ConfirmationModal
          open={refundOpen}
          title="Record refund"
          description="This links a refund to the receipt for audit. The bill itself does not change; total refunded cannot exceed the receipt total."
          warning={
            refundMaxPaise > 0
              ? `Maximum refund remaining: ${formatMoney(currencySymbol, refundMaxPaise)}`
              : undefined
          }
          extra={
            <div className="space-y-3">
              <div>
                <Label className="text-fg-white">Amount ({currencySymbol})</Label>
                <Input
                  type="number"
                  inputMode="decimal"
                  min={0}
                  step="0.01"
                  value={refundRupees}
                  onChange={(e) => setRefundRupees(e.target.value)}
                  className="mt-1 bg-bg-page"
                  placeholder="0.00"
                />
              </div>
              <div>
                <Label className="text-fg-white">Reason (required)</Label>
                <Input
                  value={refundReason}
                  onChange={(e) => setRefundReason(e.target.value)}
                  className="mt-1 bg-bg-page"
                  placeholder="Why is this refund being recorded?"
                />
              </div>
            </div>
          }
          confirmDisabled={!refundFormValid}
          onCancel={() => {
            setRefundOpen(false);
            setRefundTargetId(null);
            setRefundRupees("");
            setRefundReason("");
          }}
          onConfirm={() => void onConfirmRefund()}
        />

        <ConfirmationModal
          open={voidOpen}
          title="Void Receipt"
          description="This receipt will be permanently voided. It cannot be un-voided or billed again. It will remain in the system for audit purposes only and will be excluded from revenue reports."
          destructive
          confirmDisabled={!voidReason.trim()}
          extra={
            <div>
              <Label className="text-fg-white">Void reason (required)</Label>
              <Input
                value={voidReason}
                onChange={(e) => setVoidReason(e.target.value)}
                className="mt-1 bg-bg-page"
                placeholder="Reason"
              />
            </div>
          }
          onCancel={() => {
            setVoidOpen(false);
            setVoidReason("");
          }}
          onConfirm={() => void onConfirmVoid()}
        />
      </div>
    </TooltipProvider>
  );
};
