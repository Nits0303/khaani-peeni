import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip as RechartsTooltip,
  XAxis,
  YAxis,
} from "recharts";
import { BarChart2, CheckCircle2 } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import { apiGet } from "@renderer/lib/api";
import { formatMoney } from "@renderer/lib/format-money";
import { formatStockDisplay } from "@renderer/lib/stock-display";
import { cn } from "@renderer/lib/utils";
import { Tooltip, TooltipContent, TooltipTrigger } from "@renderer/components/ui/tooltip";
import {
  analyticsFilterKey,
  computePresetRange,
  type AnalyticsTab,
  type DatePreset,
  type ExportFormat,
  type OrderTypeFilter,
  type PaymentFilter,
  useAnalyticsStore,
} from "@renderer/stores/analytics-store";
import { useSettingsStore } from "@renderer/stores/settings-store";
import { useAuthStore } from "@renderer/stores/auth-store";
import { AnalyticsFilterBar } from "@renderer/components/analytics/AnalyticsFilterBar";
import {
  buildAnalyticsFilename,
  buildBanquetCsv,
  buildFinancialCsv,
  buildInventoryCsv,
  buildOperationalCsv,
  buildSalesCsv,
  buildSummaryCsv,
  logExportEvent,
  savePdfFromHtml,
  saveTextFile,
  SECTION_LABEL,
  type AnalyticsSectionId,
  type AnalyticsFiltersForExport,
} from "@renderer/utils/exportUtils";
import { buildAnalyticsReportHtml } from "@renderer/lib/analytics-report-html";
import { useToast } from "@renderer/hooks/useToast";

const TOOLTIP_STYLE = {
  backgroundColor: "var(--bg-modal)",
  border: "none",
  borderRadius: "8px",
  color: "var(--fg-white)",
};

const CHART_MUTED = "#888888";
const ACCENT = "var(--accent)";
const BLUE = "var(--fg-blue)";
const GREEN = "var(--fg-green)";
const YELLOW = "var(--fg-yellow)";
const RED = "var(--fg-red)";
const LINE_BLUE = "#2563eb";
const LINE_RED = "#d24343cf";
const LINE_GREEN = "#16a34a";
const LINE_VIOLET = "#7c3aed";
const HORIZONTAL_BAR_SIZE = 22;

const daysInclusive = (from: string, to: string): number => {
  const a = new Date(`${from}T12:00:00Z`).getTime();
  const b = new Date(`${to}T12:00:00Z`).getTime();
  return Math.floor((b - a) / 86400000) + 1;
};

const formatDuration = (totalSec: number): string => {
  if (totalSec >= 3600) {
    const h = Math.floor(totalSec / 3600);
    const m = Math.floor((totalSec % 3600) / 60);
    const s = Math.floor(totalSec % 60);
    return `${h} hr ${m} min ${s} sec`;
  }
  const m = Math.floor(totalSec / 60);
  const s = Math.floor(totalSec % 60);
  return `${m} min ${s} sec`;
};

const hourTick = (h: number): string => {
  if (h === 0) {
    return "12am";
  }
  if (h === 12) {
    return "12pm";
  }
  if (h < 12) {
    return `${h}am`;
  }
  return `${h - 12}pm`;
};

const shimmer = "animate-pulse rounded-md bg-bg-card/70";

const SectionSkeleton = ({ className }: { className?: string }): JSX.Element => (
  <div className={cn(shimmer, className)} />
);

const buildQuery = (
  path: string,
  from: string,
  to: string,
  ot: OrderTypeFilter,
  ps: PaymentFilter,
  refresh: boolean,
  extra?: Record<string, string>
): string => {
  const p = new URLSearchParams({
    date_from: from,
    date_to: to,
    order_type: ot,
    payment_status: ps,
  });
  if (refresh) {
    p.set("refresh", "1");
  }
  if (extra) {
    for (const [k, v] of Object.entries(extra)) {
      p.set(k, v);
    }
  }
  return `${path}?${p.toString()}`;
};

type OverviewPayload = {
  total_sales_paise: number;
  total_orders: number;
  average_order_value_paise: number;
  paid_count: number;
  unpaid_count: number;
  payment_rate_percent: number;
  reopened_receipts_count: number;
  voided_receipts_count: number;
  currency_symbol: string;
  computed_at: string;
};

type SalesPayload = {
  granularity: string;
  outlet_sales_trend: {
    bucket: string;
    label: string;
    total_sales_paise: number;
    dine_in_paise: number;
    takeaway_paise: number;
    delivery_paise: number;
  }[];
  revenue_trend: { bucket: string; label: string; revenue_paise: number }[];
  order_volume_trend: { bucket: string; label: string; order_count: number }[];
  order_type_distribution: {
    dine_in: number;
    takeaway: number;
    delivery: number;
    total: number;
  };
  order_type_filter_active: boolean;
  computed_at: string;
};

type TopItemsPayload = {
  by: string;
  items: { item_name: string; quantity: number; revenue_paise: number }[];
  computed_at: string;
};

type OperationalPayload = {
  average_completion_time_seconds: number | null;
  average_table_turnaround_seconds: number | null;
  peak_hours_data: { hour: number; order_count: number }[];
  outlet_business_type: string;
  computed_at: string;
};

type FinancialPayload = {
  granularity: string;
  payment_status_distribution: {
    paid_count: number;
    paid_amount_paise: number;
    not_paid_count: number;
    not_paid_amount_paise: number;
  };
  reopened_receipts_trend: { bucket: string; label: string; count: number }[];
  voided_receipts_trend: { bucket: string; label: string; count: number }[];
  discount_impact: {
    total_discount_paise: number;
    discounted_bills_count: number;
    average_discount_paise: number;
    discount_percentage_of_revenue: number;
  };
  computed_at: string;
};

type InventoryPayload = {
  consumption_by_ingredient: { ingredient_id: number | null; name: string; unit: string; total_quantity: number }[];
  wastage_by_ingredient: { ingredient_id: number | null; name: string; unit: string; total_quantity: number }[];
  computed_at: string;
};

type BanquetBookingRow = {
  id: number;
  banquetId: number;
  customerName: string;
  customerPhone: string | null;
  eventType: string;
  guestCount: number;
  startTime: string;
  endTime: string;
  advancePaid: number;
  advanceAmount: number;
  /** Full agreed bill in paise (Sprint 25 banquet payments). */
  totalAmount: number;
  /** Sum of every receipt against the booking, in paise. */
  paidSoFar: number;
  paymentModeName: string | null;
  staffCount: number;
  status: string;
  createdByName: string | null;
  createdAt: string;
  banquetName: string;
};

/** Derive a {Paid | Outstanding ₹X | Unpaid | Total not set} label + colour class. */
const banquetPaymentBadge = (
  totalPaise: number,
  paidPaise: number,
  currencySymbol: string
): { label: string; cls: string } => {
  if (totalPaise <= 0 && paidPaise <= 0) {
    return { label: "Total not set", cls: "text-fg-muted" };
  }
  if (totalPaise > 0 && paidPaise >= totalPaise) {
    return { label: "Paid", cls: "text-fg-green" };
  }
  if (paidPaise > 0) {
    return {
      label: `Outstanding ${formatMoney(currencySymbol, Math.max(0, totalPaise - paidPaise))}`,
      cls: "text-fg-yellow",
    };
  }
  return { label: "Unpaid", cls: "text-fg-red" };
};
type BanquetInsightsPayload = { future: BanquetBookingRow[]; past: BanquetBookingRow[] };

type BanquetOutletBucket = {
  bucket: string;
  label: string;
  banquet_paise: number;
  non_banquet_paise: number;
  total_paise: number;
};

type BanquetRevenueBucket = {
  bucket: string;
  label: string;
  banquet_paise: number;
};

type BanquetTrendsPayload = {
  granularity: "day" | "week";
  outlet_sales_trend: BanquetOutletBucket[];
  revenue_trend: BanquetRevenueBucket[];
  computed_at: string;
};

export const AnalyticsPage = (): JSX.Element => {
  const [searchParams, setSearchParams] = useSearchParams();
  const outlet = useSettingsStore((s) => s.outlet);
  const fetchOutlet = useSettingsStore((s) => s.fetchOutlet);
  const tz = outlet.timezone ?? "UTC";
  const currencySymbol = outlet.currencySymbol ?? "₹";

  useEffect(() => {
    void fetchOutlet(null);
  }, [fetchOutlet]);

  const activeTab = useAnalyticsStore((s) => s.activeTab);
  const setTab = useAnalyticsStore((s) => s.setTab);
  const dateFrom = useAnalyticsStore((s) => s.dateFrom);
  const dateTo = useAnalyticsStore((s) => s.dateTo);
  const datePreset = useAnalyticsStore((s) => s.datePreset);
  const setDateRange = useAnalyticsStore((s) => s.setDateRange);
  const orderType = useAnalyticsStore((s) => s.orderType);
  const setOrderType = useAnalyticsStore((s) => s.setOrderType);
  const paymentStatus = useAnalyticsStore((s) => s.paymentStatus);
  const setPaymentStatus = useAnalyticsStore((s) => s.setPaymentStatus);
  const setData = useAnalyticsStore((s) => s.setData);
  const clearDataCache = useAnalyticsStore((s) => s.clearDataCache);
  const exportFormatPref = useAnalyticsStore((s) => s.exportFormatPref);
  const setExportFormatPref = useAnalyticsStore((s) => s.setExportFormatPref);

  const token = useAuthStore((s) => s.token);
  const branchCode = useAuthStore((s) => s.branchCode);
  const branchName = useAuthStore((s) => s.branchName);
  const isAdmin = useAuthStore((s) => s.permissions.includes("CAN_MANAGE_ROLES") || s.isSuperAdmin);
  const { showError, showSuccess, showInfo } = useToast();
  const [isExporting, setIsExporting] = useState(false);

  useEffect(() => {
    const tab = searchParams.get("tab");
    if (!tab) {
      return;
    }
    if (tab === "summary" || tab === "sales" || tab === "operational" || tab === "financial" || tab === "inventory") {
      setTab(tab);
    }
    setSearchParams((prev) => {
      const n = new URLSearchParams(prev);
      n.delete("tab");
      return n;
    }, { replace: true });
  }, [searchParams, setSearchParams, setTab]);

  const [customFrom, setCustomFrom] = useState(dateFrom);
  const [customTo, setCustomTo] = useState(dateTo);

  const filterKey = useMemo(
    () => analyticsFilterKey({ dateFrom, dateTo, orderType, paymentStatus }),
    [dateFrom, dateTo, orderType, paymentStatus]
  );

  useEffect(() => {
    if (datePreset !== "CUSTOM") {
      const r = computePresetRange(datePreset, tz, dateFrom, dateTo);
      if (r.from !== dateFrom || r.to !== dateTo) {
        setDateRange(r.from, r.to, datePreset);
      }
    }
  }, [datePreset, tz, setDateRange, dateFrom, dateTo]);

  useEffect(() => {
    setCustomFrom(dateFrom);
    setCustomTo(dateTo);
  }, [dateFrom, dateTo]);

  const applyPreset = (p: DatePreset): void => {
    if (p === "CUSTOM") {
      setDateRange(customFrom, customTo, "CUSTOM");
      return;
    }
    const r = computePresetRange(p, tz);
    setDateRange(r.from, r.to, p);
  };

  const commitCustom = (): void => {
    const span = daysInclusive(customFrom, customTo);
    if (span > 365) {
      return;
    }
    setDateRange(customFrom, customTo, "CUSTOM");
  };

  const applyCustomDateFromBar = (from: string, to: string): void => {
    const span = daysInclusive(from, to);
    const maxDays = isAdmin ? 365 : 31;
    if (!Number.isFinite(span) || span < 1 || span > maxDays) {
      return;
    }
    setDateRange(from, to, "CUSTOM");
  };

  const [overview, setOverview] = useState<OverviewPayload | null>(null);
  const [overviewLoading, setOverviewLoading] = useState(true);
  const [overviewErr, setOverviewErr] = useState(false);

  const [sales, setSales] = useState<SalesPayload | null>(null);
  const [salesLoading, setSalesLoading] = useState(false);
  const [salesErr, setSalesErr] = useState(false);

  const [topBy, setTopBy] = useState<"quantity" | "revenue">("quantity");
  const [topItems, setTopItems] = useState<TopItemsPayload | null>(null);
  const [topLoading, setTopLoading] = useState(false);
  const [topErr, setTopErr] = useState(false);

  const [operational, setOperational] = useState<OperationalPayload | null>(null);
  const [opLoading, setOpLoading] = useState(false);
  const [opErr, setOpErr] = useState(false);

  const [financial, setFinancial] = useState<FinancialPayload | null>(null);
  const [finLoading, setFinLoading] = useState(false);
  const [finErr, setFinErr] = useState(false);

  const [inventory, setInventory] = useState<InventoryPayload | null>(null);
  const [invLoading, setInvLoading] = useState(false);
  const [invErr, setInvErr] = useState(false);
  const [banquetInsights, setBanquetInsights] = useState<BanquetInsightsPayload | null>(null);
  const [banquetLoading, setBanquetLoading] = useState(false);
  const [banquetErr, setBanquetErr] = useState(false);
  const [banquetTrends, setBanquetTrends] = useState<BanquetTrendsPayload | null>(null);
  const [banquetTrendsLoading, setBanquetTrendsLoading] = useState(false);
  const [banquetTrendsErr, setBanquetTrendsErr] = useState(false);
  const [expandedBookingId, setExpandedBookingId] = useState<number | null>(null);

  // The backend already pads the daily axis to ≥5 days when the user filter is shorter,
  // so the trend arrays come back populated with real data on every visible day. We
  // still trim to the most recent 10 buckets so very long ranges don't crowd the chart.
  const daySalesCharts = useMemo(() => {
    const outlet = sales?.outlet_sales_trend ?? [];
    const revenue = sales?.revenue_trend ?? [];
    const volume = sales?.order_volume_trend ?? [];
    if (!sales || sales.granularity !== "day") {
      return { outlet, revenue, volume };
    }
    const tail = <T,>(arr: T[]): T[] => (arr.length > 10 ? arr.slice(-10) : arr);
    return { outlet: tail(outlet), revenue: tail(revenue), volume: tail(volume) };
  }, [sales]);

  // Mirror the daily-axis tail behaviour used in the Sales tab so long ranges
  // don't crowd the banquet charts. The backend already pads short ranges to
  // a 5-day floor, so this only trims the right tail in day mode.
  const dayBanquetCharts = useMemo(() => {
    const outlet = banquetTrends?.outlet_sales_trend ?? [];
    const revenue = banquetTrends?.revenue_trend ?? [];
    if (!banquetTrends || banquetTrends.granularity !== "day") {
      return { outlet, revenue };
    }
    const tail = <T,>(arr: T[]): T[] => (arr.length > 10 ? arr.slice(-10) : arr);
    return { outlet: tail(outlet), revenue: tail(revenue) };
  }, [banquetTrends]);

  const [lastComputedAt, setLastComputedAt] = useState<string | null>(null);
  const [forceTick, setForceTick] = useState(0);
  const staleRefetchArmed = useRef(false);

  const mergeComputed = useCallback((iso: string | undefined) => {
    if (!iso) {
      return;
    }
    setLastComputedAt((prev) => {
      if (!prev) {
        return iso;
      }
      return new Date(iso) > new Date(prev) ? iso : prev;
    });
  }, []);

  const fetchOverview = useCallback(
    async (refresh: boolean) => {
      setOverviewLoading(true);
      setOverviewErr(false);
      try {
        const path = buildQuery("/api/analytics/overview", dateFrom, dateTo, orderType, paymentStatus, refresh);
        const data = await apiGet<OverviewPayload>(path, null);
        setOverview(data);
        mergeComputed(data.computed_at);
        setData(filterKey, "overview", data as unknown as Record<string, unknown>);
      } catch {
        setOverviewErr(true);
      } finally {
        setOverviewLoading(false);
      }
    },
    [dateFrom, dateTo, orderType, paymentStatus, filterKey, mergeComputed, setData]
  );

  const fetchSalesBundle = useCallback(
    async (refresh: boolean) => {
      setSalesLoading(true);
      setSalesErr(false);
      setTopLoading(true);
      setTopErr(false);
      try {
        const sp = buildQuery("/api/analytics/sales", dateFrom, dateTo, orderType, paymentStatus, refresh);
        const sd = await apiGet<SalesPayload>(sp, null);
        setSales(sd);
        mergeComputed(sd.computed_at);
        setData(filterKey, "sales", sd as unknown as Record<string, unknown>);
        const tp = buildQuery("/api/analytics/top-items", dateFrom, dateTo, orderType, paymentStatus, refresh, {
          by: topBy,
        });
        const td = await apiGet<TopItemsPayload>(tp, null);
        setTopItems(td);
        mergeComputed(td.computed_at);
        setData(filterKey, `top-${topBy}`, td as unknown as Record<string, unknown>);
      } catch {
        setSalesErr(true);
        setTopErr(true);
      } finally {
        setSalesLoading(false);
        setTopLoading(false);
      }
    },
    [dateFrom, dateTo, orderType, paymentStatus, filterKey, mergeComputed, setData, topBy]
  );

  const fetchOperational = useCallback(
    async (refresh: boolean) => {
      setOpLoading(true);
      setOpErr(false);
      try {
        const path = buildQuery("/api/analytics/operational", dateFrom, dateTo, orderType, paymentStatus, refresh);
        const data = await apiGet<OperationalPayload>(path, null);
        setOperational(data);
        mergeComputed(data.computed_at);
        setData(filterKey, "operational", data as unknown as Record<string, unknown>);
      } catch {
        setOpErr(true);
      } finally {
        setOpLoading(false);
      }
    },
    [dateFrom, dateTo, orderType, paymentStatus, filterKey, mergeComputed, setData]
  );

  const fetchFinancial = useCallback(
    async (refresh: boolean) => {
      setFinLoading(true);
      setFinErr(false);
      try {
        const path = buildQuery("/api/analytics/financial-risk", dateFrom, dateTo, orderType, paymentStatus, refresh);
        const data = await apiGet<FinancialPayload>(path, null);
        setFinancial(data);
        mergeComputed(data.computed_at);
        setData(filterKey, "financial", data as unknown as Record<string, unknown>);
      } catch {
        setFinErr(true);
      } finally {
        setFinLoading(false);
      }
    },
    [dateFrom, dateTo, orderType, paymentStatus, filterKey, mergeComputed, setData]
  );

  const fetchInventory = useCallback(
    async (refresh: boolean) => {
      setInvLoading(true);
      setInvErr(false);
      try {
        const p = new URLSearchParams({ date_from: dateFrom, date_to: dateTo });
        if (refresh) {
          p.set("refresh", "1");
        }
        const data = await apiGet<InventoryPayload>(`/api/analytics/inventory?${p}`, null);
        setInventory(data);
        mergeComputed(data.computed_at);
        setData(filterKey, "inventory", data as unknown as Record<string, unknown>);
      } catch {
        setInvErr(true);
      } finally {
        setInvLoading(false);
      }
    },
    [dateFrom, dateTo, filterKey, mergeComputed, setData]
  );

  const fetchBanquetInsights = useCallback(
    async (refresh: boolean) => {
      setBanquetLoading(true);
      setBanquetErr(false);
      try {
        const p = new URLSearchParams({ date_from: dateFrom, date_to: dateTo });
        if (refresh) {
          p.set("refresh", "1");
        }
        const data = await apiGet<BanquetInsightsPayload>(`/api/analytics/banquet-bookings?${p.toString()}`, null);
        setBanquetInsights(data);
        setData(filterKey, "banquet", data as unknown as Record<string, unknown>);
      } catch {
        setBanquetErr(true);
      } finally {
        setBanquetLoading(false);
      }
    },
    [dateFrom, dateTo, filterKey, setData]
  );

  const fetchBanquetTrends = useCallback(
    async (refresh: boolean) => {
      setBanquetTrendsLoading(true);
      setBanquetTrendsErr(false);
      try {
        const p = new URLSearchParams({ date_from: dateFrom, date_to: dateTo });
        if (refresh) {
          p.set("refresh", "1");
        }
        const data = await apiGet<BanquetTrendsPayload>(`/api/analytics/banquet-trends?${p.toString()}`, null);
        setBanquetTrends(data);
        mergeComputed(data.computed_at);
        setData(filterKey, "banquet-trends", data as unknown as Record<string, unknown>);
      } catch {
        setBanquetTrendsErr(true);
      } finally {
        setBanquetTrendsLoading(false);
      }
    },
    [dateFrom, dateTo, filterKey, mergeComputed, setData]
  );

  useEffect(() => {
    void fetchOverview(false);
  }, [fetchOverview, forceTick]);

  useEffect(() => {
    if (activeTab === "sales") {
      void fetchSalesBundle(false);
    }
  }, [activeTab, fetchSalesBundle, forceTick, topBy]);

  useEffect(() => {
    if (activeTab === "operational") {
      void fetchOperational(false);
    }
  }, [activeTab, fetchOperational, forceTick]);

  useEffect(() => {
    if (activeTab === "financial") {
      void fetchFinancial(false);
    }
  }, [activeTab, fetchFinancial, forceTick]);

  useEffect(() => {
    if (activeTab === "inventory") {
      void fetchInventory(false);
    }
  }, [activeTab, fetchInventory, forceTick]);

  useEffect(() => {
    if (activeTab === "banquet") {
      void fetchBanquetInsights(false);
      void fetchBanquetTrends(false);
    }
  }, [activeTab, fetchBanquetInsights, fetchBanquetTrends, forceTick]);

  const onManualRefresh = (): void => {
    clearDataCache();
    setLastComputedAt(null);
    void fetchOverview(true);
    if (activeTab === "sales") {
      void fetchSalesBundle(true);
    }
    if (activeTab === "operational") {
      void fetchOperational(true);
    }
    if (activeTab === "financial") {
      void fetchFinancial(true);
    }
    if (activeTab === "inventory") {
      void fetchInventory(true);
    }
    if (activeTab === "banquet") {
      void fetchBanquetInsights(true);
      void fetchBanquetTrends(true);
    }
    setForceTick((x) => x + 1);
  };

  const cacheAgeLabel = useMemo(() => {
    if (!lastComputedAt) {
      return "—";
    }
    const sec = (Date.now() - new Date(lastComputedAt).getTime()) / 1000;
    if (sec < 60) {
      return "Just now";
    }
    const mins = Math.floor(sec / 60);
    return `${mins} mins ago`;
  }, [lastComputedAt, forceTick]);

  const cacheExpiredUi = useMemo(() => {
    if (!lastComputedAt) {
      return false;
    }
    return Date.now() - new Date(lastComputedAt).getTime() > 60 * 60 * 1000;
  }, [lastComputedAt, forceTick]);

  const exportFilters = useMemo<AnalyticsFiltersForExport>(
    () => ({ dateFrom, dateTo, orderType, paymentStatus }),
    [dateFrom, dateTo, orderType, paymentStatus]
  );

  const sectionToId = (tab: AnalyticsTab): AnalyticsSectionId => tab;

  const buildCsvForActiveTab = (): string => {
    switch (activeTab) {
      case "summary":
        return buildSummaryCsv(overview, exportFilters);
      case "sales":
        return buildSalesCsv(sales, topItems, exportFilters);
      case "operational":
        return buildOperationalCsv(operational, exportFilters);
      case "financial":
        return buildFinancialCsv(financial, exportFilters);
      case "inventory":
        return buildInventoryCsv(inventory);
      case "banquet":
        return buildBanquetCsv(banquetInsights);
      default:
        return "";
    }
  };

  const buildPdfHtmlForActiveTab = (): string => {
    const header = {
      branchName,
      branchCode,
      outletShopName: outlet.shopName ?? null,
      currencySymbol,
      exportedAtIso: new Date().toISOString(),
      filters: { dateFrom, dateTo, orderType, paymentStatus },
    };
    switch (activeTab) {
      case "summary":
        return buildAnalyticsReportHtml({ sectionId: "summary", summary: overview }, header);
      case "sales":
        return buildAnalyticsReportHtml(
          {
            sectionId: "sales",
            sales: sales
              ? { ...sales, topItems: topItems?.items, topItemsBy: topItems?.by }
              : null,
          },
          header
        );
      case "operational":
        return buildAnalyticsReportHtml({ sectionId: "operational", operational }, header);
      case "financial":
        return buildAnalyticsReportHtml({ sectionId: "financial", financial }, header);
      case "inventory":
        return buildAnalyticsReportHtml({ sectionId: "inventory", inventory }, header);
      case "banquet":
        return buildAnalyticsReportHtml({ sectionId: "banquet", banquet: banquetInsights }, header);
      default:
        return "";
    }
  };

  const handleExport = async (format: ExportFormat): Promise<void> => {
    if (isExporting) {
      return;
    }
    setExportFormatPref(format);
    setIsExporting(true);
    showInfo("Preparing export…");
    try {
      const sectionId = sectionToId(activeTab);
      const filename = buildAnalyticsFilename(branchCode, sectionId, exportFilters, format);
      if (format === "csv") {
        const csv = buildCsvForActiveTab();
        if (!csv || csv.trim().length === 0) {
          showError("Nothing to export yet — load the section first.");
          return;
        }
        const result = await saveTextFile(filename, csv, "text/csv");
        if (!result.success) {
          if (result.filePath !== undefined) {
            showError("Could not save CSV file.");
          }
          return;
        }
        showSuccess(`Saved: ${result.filePath?.split(/[\\/]/).pop() ?? filename}`);
        await logExportEvent(token, {
          action: "ANALYTICS_EXPORTED_CSV",
          entity_type: "analytics",
          new_value: {
            section: SECTION_LABEL[sectionId],
            format: "csv",
            filters: exportFilters,
            filename,
          },
        });
      } else {
        const html = buildPdfHtmlForActiveTab();
        if (!html.trim()) {
          showError("Nothing to export yet — load the section first.");
          return;
        }
        const result = await savePdfFromHtml(filename, html, { pageSize: "A4" });
        if (!result.success) {
          if (result.filePath !== undefined) {
            showError("Could not save PDF file.");
          }
          return;
        }
        showSuccess(`Saved: ${result.filePath?.split(/[\\/]/).pop() ?? filename}`);
        await logExportEvent(token, {
          action: "ANALYTICS_EXPORTED_PDF",
          entity_type: "analytics",
          new_value: {
            section: SECTION_LABEL[sectionId],
            format: "pdf",
            filters: exportFilters,
            filename,
          },
        });
      }
    } catch (e) {
      console.error("[analytics:export]", e);
      showError("Export failed. Please try again.");
    } finally {
      setIsExporting(false);
    }
  };

  useEffect(() => {
    staleRefetchArmed.current = false;
  }, [filterKey]);

  useEffect(() => {
    if (!cacheExpiredUi) {
      staleRefetchArmed.current = false;
      return;
    }
    if (staleRefetchArmed.current) {
      return;
    }
    staleRefetchArmed.current = true;
    void fetchOverview(false);
    if (activeTab === "sales") {
      void fetchSalesBundle(false);
    }
    if (activeTab === "operational") {
      void fetchOperational(false);
    }
    if (activeTab === "financial") {
      void fetchFinancial(false);
    }
    if (activeTab === "inventory") {
      void fetchInventory(false);
    }
    if (activeTab === "banquet") {
      void fetchBanquetInsights(false);
    }
  }, [
    cacheExpiredUi,
    activeTab,
    fetchOverview,
    fetchSalesBundle,
    fetchOperational,
    fetchFinancial,
    fetchInventory,
    fetchBanquetInsights,
  ]);

  const paymentRateColor = (pct: number): string => {
    if (pct > 80) {
      return "text-fg-green";
    }
    if (pct >= 60) {
      return "text-fg-yellow";
    }
    return "text-fg-red";
  };

  const tabs: { id: AnalyticsTab; label: string }[] = [
    { id: "summary", label: "Summary" },
    { id: "sales", label: "Sales Analytics" },
    { id: "operational", label: "Operational Analytics" },
    { id: "financial", label: "Financial Risk" },
    { id: "inventory", label: "Inventory Insights" },
    { id: "banquet", label: "Banquet Bookings" },
  ];

  const noSalesSummary =
    !overviewLoading &&
    overview &&
    overview.total_sales_paise === 0 &&
    overview.total_orders === 0;

  const peakMax =
    operational?.peak_hours_data.reduce((m, x) => Math.max(m, x.order_count), 0) ?? 0;

  const orderTypePieData = sales
    ? [
        { name: "Dine-in", value: sales.order_type_distribution.dine_in, fill: LINE_RED },
        { name: "Takeaway", value: sales.order_type_distribution.takeaway, fill: LINE_GREEN },
        { name: "Delivery", value: sales.order_type_distribution.delivery, fill: LINE_VIOLET },
      ].filter((x) => x.value > 0)
    : [];

  const paymentPieData = financial
    ? [
        { name: "PAID", value: financial.payment_status_distribution.paid_count, fill: GREEN },
        { name: "NOT_PAID", value: financial.payment_status_distribution.not_paid_count, fill: RED },
      ].filter((x) => x.value > 0)
    : [];

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto p-4 md:p-5">
      {/* Page title removed — it's already shown in the global TopBar (`Analytics`). */}

      <div className="flex flex-wrap gap-1 border-b border-bg-modal/60 pb-1">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            className={cn(
              "rounded-t-md px-4 py-2 text-sm font-medium transition-colors",
              activeTab === t.id
                ? "border-b-2 border-accent text-fg-white"
                : "text-fg-muted hover:text-fg-white"
            )}
          >
            {t.label}
          </button>
        ))}
      </div>

      <AnalyticsFilterBar
        showOrderType={activeTab === "summary" || activeTab === "sales"}
        showPaymentStatus={activeTab === "summary" || activeTab === "sales"}
        value={{
          datePreset,
          dateFrom,
          dateTo,
          orderType,
          paymentStatus,
        }}
        onDatePresetChange={(p) => applyPreset(p)}
        onCustomDateApply={(from, to) => applyCustomDateFromBar(from, to)}
        onOrderTypeChange={(t) => setOrderType(t)}
        onPaymentStatusChange={(p) => setPaymentStatus(p)}
        onRefresh={() => onManualRefresh()}
        isRefreshing={false}
        lastUpdatedLabel={cacheAgeLabel}
        onExport={(f) => void handleExport(f)}
        isExporting={isExporting}
        exportDefaultFormat={exportFormatPref}
        onExportDefaultFormatChange={(f) => setExportFormatPref(f)}
        sectionLabel={SECTION_LABEL[sectionToId(activeTab)]}
        customMaxDays={isAdmin ? 365 : 31}
        cacheExpiredHint={cacheExpiredUi}
      />

      {activeTab === "summary" ? (
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            {overviewLoading
              ? Array.from({ length: 6 }).map((_, i) => <SectionSkeleton key={i} className="h-28" />)
              : overviewErr
                ? (
                    <div className="col-span-full rounded-lg border border-fg-red/40 bg-bg-card p-6 text-center text-fg-red">
                      Failed to load summary.
                      <Button type="button" variant="secondary" className="ml-3 mt-2" onClick={() => void fetchOverview(false)}>
                        Retry
                      </Button>
                    </div>
                  )
                : (
                    <>
                      <div className="rounded-lg border border-bg-modal/60 bg-bg-card p-4">
                        <p className="text-2xl font-semibold text-accent">
                          {formatMoney(overview?.currency_symbol ?? currencySymbol, overview?.total_sales_paise ?? 0)}
                        </p>
                        <p className="mt-1 text-sm text-fg-muted">Total Sales</p>
                      </div>
                      <div className="rounded-lg border border-bg-modal/60 bg-bg-card p-4">
                        <p className="text-2xl font-semibold text-fg-white">{overview?.total_orders ?? 0}</p>
                        <p className="mt-1 text-sm text-fg-muted">Total Orders</p>
                      </div>
                      <div className="rounded-lg border border-bg-modal/60 bg-bg-card p-4">
                        <p className="text-2xl font-semibold text-fg-white">
                          {formatMoney(overview?.currency_symbol ?? currencySymbol, overview?.average_order_value_paise ?? 0)}
                        </p>
                        <p className="mt-1 text-sm text-fg-muted">Avg. Order Value</p>
                      </div>
                      <div className="rounded-lg border border-bg-modal/60 bg-bg-card p-4">
                        <p className={cn("text-2xl font-semibold", paymentRateColor(overview?.payment_rate_percent ?? 0))}>
                          {overview?.payment_rate_percent ?? 0}% Paid
                        </p>
                        <p className="mt-1 text-xs text-fg-muted">
                          {overview?.paid_count ?? 0} paid / {overview?.unpaid_count ?? 0} unpaid
                        </p>
                        <p className="mt-1 text-sm text-fg-muted">Payment Rate</p>
                      </div>
                      <div className="rounded-lg border border-bg-modal/60 bg-bg-card p-4">
                        <p
                          className={cn(
                            "text-2xl font-semibold",
                            (overview?.reopened_receipts_count ?? 0) > 0 ? "text-fg-yellow" : "text-fg-muted"
                          )}
                        >
                          {overview?.reopened_receipts_count ?? 0}
                        </p>
                        <p className="mt-1 text-sm text-fg-muted">Reopened Receipts</p>
                      </div>
                      <div className="rounded-lg border border-bg-modal/60 bg-bg-card p-4">
                        <p
                          className={cn(
                            "text-2xl font-semibold",
                            (overview?.voided_receipts_count ?? 0) > 0 ? "text-fg-red" : "text-fg-muted"
                          )}
                        >
                          {overview?.voided_receipts_count ?? 0}
                        </p>
                        <p className="mt-1 text-sm text-fg-muted">Voided Receipts</p>
                      </div>
                    </>
                  )}
          </div>
          {noSalesSummary ? (
            <p className="text-center text-sm text-fg-muted">
              No sales data found for the selected date range and filters. Try expanding the date range or changing the
              filters.
            </p>
          ) : null}
        </div>
      ) : null}

      {activeTab === "sales" ? (
        <div className="space-y-6">
          {salesLoading ? (
            <div className="grid gap-4 md:grid-cols-2">
              <SectionSkeleton className="h-72" />
              <SectionSkeleton className="h-72" />
              <SectionSkeleton className="h-72 md:col-span-2" />
              <SectionSkeleton className="h-96 md:col-span-2" />
            </div>
          ) : salesErr ? (
            <div className="rounded-lg border border-fg-red/40 bg-bg-card p-6 text-fg-red">
              Failed to load sales data.{" "}
              <Button type="button" variant="secondary" className="ml-2" onClick={() => void fetchSalesBundle(false)}>
                Retry
              </Button>
            </div>
          ) : (
            <>
              <div>
                <h2 className="text-lg font-medium text-fg-yellow">Outlet Sales Comparison</h2>
                <p className="text-sm text-fg-muted">
                  Sales split across dine-in, takeaway, and delivery for the selected period.
                </p>
                <div className="mt-3 h-72 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={daySalesCharts.outlet}>
                      <CartesianGrid stroke={CHART_MUTED} strokeOpacity={0.2} />
                      <XAxis dataKey="label" tick={{ fill: CHART_MUTED, fontSize: 11 }} />
                      <YAxis
                        tick={{ fill: CHART_MUTED, fontSize: 11 }}
                        tickFormatter={(v) => Math.round(Number(v) / 100).toString()}
                      />
                      <RechartsTooltip
                        contentStyle={TOOLTIP_STYLE}
                        formatter={(v: number, name) => {
                          const labels: Record<string, string> = {
                            total_sales_paise: "Total Sales",
                            dine_in_paise: "Dine-in",
                            takeaway_paise: "Takeaway",
                            delivery_paise: "Delivery",
                          };
                          return [formatMoney(currencySymbol, v), labels[String(name)] ?? String(name)];
                        }}
                        labelFormatter={(l) => String(l)}
                      />
                      <Legend />
                      <Line type="monotone" dataKey="total_sales_paise" name="Total Sales" stroke={LINE_BLUE} strokeWidth={2.25} dot={false} strokeOpacity={0.8} />
                      <Line type="monotone" dataKey="dine_in_paise" name="Dine-in" stroke={LINE_RED} strokeWidth={2} dot={false} strokeOpacity={0.8} />
                      <Line type="monotone" dataKey="takeaway_paise" name="Takeaway" stroke={LINE_GREEN} strokeWidth={2} dot={false} strokeOpacity={0.8} />
                      <Line type="monotone" dataKey="delivery_paise" name="Delivery" stroke={LINE_VIOLET} strokeWidth={2} dot={false} strokeOpacity={0.8} />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              </div>

              <div>
                <h2 className="text-lg font-medium text-fg-yellow">Revenue Trend</h2>
                <p className="text-sm text-fg-muted">
                  {sales?.granularity === "week"
                    ? "Weekly revenue for the selected period."
                    : "Daily revenue for the selected period."}
                </p>
                <div className="mt-2">
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <span>
                        <Button type="button" size="sm" variant="secondary" disabled className="cursor-not-allowed opacity-60">
                          Weekly view
                        </Button>
                      </span>
                    </TooltipTrigger>
                    <TooltipContent>Weekly grouping coming in a future version.</TooltipContent>
                  </Tooltip>
                </div>
                <div className="mt-3 h-72 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={daySalesCharts.revenue}>
                      <CartesianGrid stroke={CHART_MUTED} strokeOpacity={0.2} />
                      <XAxis dataKey="label" tick={{ fill: CHART_MUTED, fontSize: 11 }} />
                      <YAxis
                        tick={{ fill: CHART_MUTED, fontSize: 11 }}
                        tickFormatter={(v) => Math.round(Number(v) / 100).toString()}
                      />
                      <RechartsTooltip
                        contentStyle={TOOLTIP_STYLE}
                        formatter={(v: number) => [formatMoney(currencySymbol, v), "Revenue"]}
                        labelFormatter={(l) => String(l)}
                      />
                      <Line type="monotone" dataKey="revenue_paise" stroke={ACCENT} strokeWidth={2} dot={false} strokeOpacity={0.8} />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              </div>

              <div>
                <h2 className="text-lg font-medium text-fg-yellow">Order Volume</h2>
                <div className="mt-3 h-72 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={daySalesCharts.volume}>
                      <CartesianGrid stroke={CHART_MUTED} strokeOpacity={0.2} />
                      <XAxis dataKey="label" tick={{ fill: CHART_MUTED, fontSize: 11 }} />
                      <YAxis tick={{ fill: CHART_MUTED, fontSize: 11 }} allowDecimals={false} />
                      <RechartsTooltip
                        contentStyle={TOOLTIP_STYLE}
                        formatter={(v: number) => [v, "Orders"]}
                        labelFormatter={(l) => String(l)}
                      />
                      <Line type="monotone" dataKey="order_count" stroke={BLUE} strokeWidth={2} dot={false} strokeOpacity={0.8} />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              </div>

              <div>
                <h2 className="text-lg font-medium text-fg-yellow">Order Type Distribution</h2>
                {sales?.order_type_filter_active ? (
                  <p className="text-sm text-fg-muted">
                    Filter set to a specific order type — distribution shows all types for comparison.
                  </p>
                ) : null}
                <div className="mx-auto mt-3 h-80 w-full max-w-md">
                  {(sales?.order_type_distribution.total ?? 0) > 0 ? (
                    <ResponsiveContainer width="100%" height="100%">
                      <PieChart>
                        <Pie
                          data={orderTypePieData}
                          dataKey="value"
                          nameKey="name"
                          cx="50%"
                          cy="50%"
                          innerRadius={70}
                          outerRadius={110}
                          paddingAngle={2}
                          opacity={0.8}
                        >
                          {orderTypePieData.map((e, i) => (
                            <Cell key={i} fill={e.fill} />
                          ))}
                        </Pie>
                        <RechartsTooltip contentStyle={TOOLTIP_STYLE} />
                        <Legend />
                      </PieChart>
                    </ResponsiveContainer>
                  ) : (
                    <div className="flex h-full items-center justify-center rounded-lg border border-bg-modal/60 bg-bg-card/40 px-4 text-center text-sm text-fg-muted">
                      No order-type data found for this date range yet.
                    </div>
                  )}
                </div>
                <p className="text-center text-2xl font-semibold text-fg-white">{sales?.order_type_distribution.total ?? 0}</p>
                <p className="text-center text-sm text-fg-muted">Total Orders</p>
                <ul className="mt-2 space-y-1 text-sm text-fg-muted">
                  {orderTypePieData.map((row) => {
                    const total = sales?.order_type_distribution.total ?? 1;
                    const pct = total ? Math.round((row.value / total) * 1000) / 10 : 0;
                    return (
                      <li key={row.name} className="flex justify-between">
                        <span>{row.name}</span>
                        <span>
                          {row.value} ({pct}%)
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </div>

              <div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-lg font-medium text-fg-yellow">Top 10 Selling Items</h2>
                  <div className="flex gap-1">
                    <Button
                      type="button"
                      size="sm"
                      variant={topBy === "quantity" ? "default" : "secondary"}
                      className={topBy === "quantity" ? "" : "bg-bg-card"}
                      onClick={() => setTopBy("quantity")}
                    >
                      By Quantity
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant={topBy === "revenue" ? "default" : "secondary"}
                      className={topBy === "revenue" ? "" : "bg-bg-card"}
                      onClick={() => setTopBy("revenue")}
                    >
                      By Revenue
                    </Button>
                  </div>
                </div>
                {topLoading ? (
                  <SectionSkeleton className="mt-3 h-96" />
                ) : topErr ? (
                  <p className="mt-3 text-fg-red">Failed to load top items.</p>
                ) : (topItems?.items?.length ?? 0) === 0 ? (
                  <div className="mt-3 flex h-56 items-center justify-center rounded-lg border border-bg-modal/60 bg-bg-card/40 px-4 text-center text-sm text-fg-muted">
                    No item sales found for this date range yet.
                  </div>
                ) : (
                  <div className="mt-3 h-[480px] min-h-[440px] w-full overflow-hidden">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart
                        layout="vertical"
                        data={[...(topItems?.items ?? [])].reverse()}
                        margin={{ top: 10, right: 30, left: 20, bottom: 60 }}
                      >
                        <CartesianGrid stroke={CHART_MUTED} strokeOpacity={0.2} horizontal={false} />
                        <XAxis
                          type="number"
                          tick={{ fill: CHART_MUTED, fontSize: 11 }}
                          tickFormatter={(v) =>
                            topBy === "revenue" ? Math.round(Number(v) / 100).toString() : String(v)
                          }
                          label={{
                            value: topBy === "revenue" ? "Revenue (Rs.)" : "Units Sold",
                            position: "insideBottom",
                            offset: -4,
                            fill: CHART_MUTED,
                            fontSize: 11,
                          }}
                        />
                        <YAxis
                          type="category"
                          dataKey="item_name"
                          width={120}
                          tick={{ fill: CHART_MUTED, fontSize: 10 }}
                          tickFormatter={(v) => (String(v).length > 20 ? `${String(v).slice(0, 20)}…` : String(v))}
                        />
                        <RechartsTooltip
                          contentStyle={TOOLTIP_STYLE}
                          cursor={false}
                          formatter={(v: number, name) =>
                            name === "revenue_paise" || (topBy === "revenue" && name === "value")
                              ? [formatMoney(currencySymbol, v), "Revenue"]
                              : [v, "Quantity"]
                          }
                          labelFormatter={(l) => String(l)}
                        />
                        <Bar
                          dataKey={topBy === "revenue" ? "revenue_paise" : "quantity"}
                          fill={ACCENT}
                          barSize={HORIZONTAL_BAR_SIZE}
                          radius={[0, 4, 4, 0]}
                          fillOpacity={0.8}
                        />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      ) : null}

      {activeTab === "operational" ? (
        <div className="space-y-5">
          {opLoading ? (
            <div className="grid gap-3">
              <SectionSkeleton className="h-28" />
              <SectionSkeleton className="h-72" />
            </div>
          ) : opErr ? (
            <div className="text-fg-red">
              Failed to load operational metrics.{" "}
              <Button type="button" variant="secondary" className="ml-2" onClick={() => void fetchOperational(false)}>
                Retry
              </Button>
            </div>
          ) : (
            <>
              <div className="grid gap-3">
                <div className="rounded-lg border border-bg-modal/60 bg-bg-card p-4">
                  <p className="text-sm text-fg-muted">Avg. Order Completion Time</p>
                  <p className="mt-2 text-xl font-semibold text-fg-white">
                    {operational?.average_completion_time_seconds == null
                      ? "No data"
                      : formatDuration(operational.average_completion_time_seconds)}
                  </p>
                </div>
              </div>
              <div>
                <h2 className="text-lg font-medium text-fg-yellow">Peak Hours — Order Volume by Hour</h2>
                <p className="text-sm text-fg-muted">Based on order creation times in the outlet timezone.</p>
                <div className="mt-3 h-80 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={operational?.peak_hours_data ?? []}>
                      <CartesianGrid stroke={CHART_MUTED} strokeOpacity={0.2} />
                      <XAxis
                        dataKey="hour"
                        tickFormatter={(h) => hourTick(Number(h))}
                        tick={{ fill: CHART_MUTED, fontSize: 10 }}
                      />
                      <YAxis tick={{ fill: CHART_MUTED, fontSize: 11 }} allowDecimals={false} />
                      <RechartsTooltip
                        contentStyle={TOOLTIP_STYLE}
                        labelFormatter={(h) => hourTick(Number(h))}
                      />
                      <Bar dataKey="order_count" radius={[4, 4, 0, 0]} fillOpacity={0.8}>
                        {(operational?.peak_hours_data ?? []).map((e, i) => (
                          <Cell
                            key={i}
                            fill={
                              peakMax > 0 && e.order_count === peakMax ? "#d4a85c" : ACCENT
                            }
                          />
                        ))}
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </div>
            </>
          )}
        </div>
      ) : null}

      {activeTab === "financial" ? (
        <div className="space-y-6">
          {finLoading ? (
            <div className="grid gap-4">
              <SectionSkeleton className="h-80" />
              <SectionSkeleton className="h-72" />
              <SectionSkeleton className="h-72" />
              <SectionSkeleton className="h-32" />
            </div>
          ) : finErr ? (
            <div className="text-fg-red">
              Failed to load financial analytics.{" "}
              <Button type="button" variant="secondary" className="ml-2" onClick={() => void fetchFinancial(false)}>
                Retry
              </Button>
            </div>
          ) : (
            <>
              <div>
                <h2 className="text-lg font-medium text-fg-yellow">Payment Status Distribution</h2>
                <div className="mx-auto mt-3 h-80 w-full max-w-md">
                  <ResponsiveContainer width="100%" height="100%">
                    <PieChart>
                      <Pie
                        data={paymentPieData}
                        dataKey="value"
                        nameKey="name"
                        cx="50%"
                        cy="50%"
                        innerRadius={65}
                        outerRadius={100}
                        opacity={0.8}
                      >
                        {paymentPieData.map((e, i) => (
                          <Cell key={i} fill={e.fill} />
                        ))}
                      </Pie>
                      <RechartsTooltip contentStyle={TOOLTIP_STYLE} />
                      <Legend />
                    </PieChart>
                  </ResponsiveContainer>
                </div>
                <p className="text-center text-fg-red">
                  {formatMoney(currencySymbol, financial?.payment_status_distribution.not_paid_amount_paise ?? 0)}{" "}
                  outstanding.
                </p>
              </div>

              <div>
                <h2 className="text-lg font-medium text-fg-yellow">Reopened Receipts Trend</h2>
                <div className="relative mt-3 h-72 w-full">
                  {(financial?.reopened_receipts_trend ?? []).every((x) => x.count === 0) ? (
                    <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-2 rounded-lg bg-bg-page/80">
                      <CheckCircle2 className="h-10 w-10 text-fg-green" />
                      <p className="text-center text-sm text-fg-muted">
                        No reopened receipts in this period — financial records are clean.
                      </p>
                    </div>
                  ) : null}
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={financial?.reopened_receipts_trend ?? []}>
                      <CartesianGrid stroke={CHART_MUTED} strokeOpacity={0.2} />
                      <XAxis dataKey="label" tick={{ fill: CHART_MUTED, fontSize: 11 }} />
                      <YAxis tick={{ fill: CHART_MUTED, fontSize: 11 }} allowDecimals={false} />
                      <RechartsTooltip contentStyle={TOOLTIP_STYLE} />
                      <Bar dataKey="count" fill={YELLOW} radius={[4, 4, 0, 0]} fillOpacity={0.8} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </div>

              <div>
                <h2 className="text-lg font-medium text-fg-yellow">Voided Receipts Trend</h2>
                <div className="relative mt-3 h-72 w-full">
                  {(financial?.voided_receipts_trend ?? []).every((x) => x.count === 0) ? (
                    <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-2 rounded-lg bg-bg-page/80">
                      <CheckCircle2 className="h-10 w-10 text-fg-green" />
                      <p className="text-center text-sm text-fg-muted">No voided receipts in this period.</p>
                    </div>
                  ) : null}
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={financial?.voided_receipts_trend ?? []}>
                      <CartesianGrid stroke={CHART_MUTED} strokeOpacity={0.2} />
                      <XAxis dataKey="label" tick={{ fill: CHART_MUTED, fontSize: 11 }} />
                      <YAxis tick={{ fill: CHART_MUTED, fontSize: 11 }} allowDecimals={false} />
                      <RechartsTooltip contentStyle={TOOLTIP_STYLE} />
                      <Bar dataKey="count" fill={RED} radius={[4, 4, 0, 0]} fillOpacity={0.8} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </div>

              <div>
                <h2 className="text-lg font-medium text-fg-yellow">Discount Impact</h2>
                <div className="mt-3 grid grid-cols-2 gap-3 md:grid-cols-4">
                  <div className="rounded-lg border border-bg-modal/60 bg-bg-card p-3">
                    <p className="text-lg font-semibold text-fg-yellow">
                      {formatMoney(currencySymbol, financial?.discount_impact.total_discount_paise ?? 0)}
                    </p>
                    <p className="text-xs text-fg-muted">Total Discount Given</p>
                  </div>
                  <div className="rounded-lg border border-bg-modal/60 bg-bg-card p-3">
                    <p className="text-lg font-semibold text-fg-yellow">
                      {financial?.discount_impact.discounted_bills_count ?? 0}
                    </p>
                    <p className="text-xs text-fg-muted">Discounted Bills</p>
                  </div>
                  <div className="rounded-lg border border-bg-modal/60 bg-bg-card p-3">
                    <p className="text-lg font-semibold text-fg-yellow">
                      {formatMoney(currencySymbol, financial?.discount_impact.average_discount_paise ?? 0)}
                    </p>
                    <p className="text-xs text-fg-muted">Avg. Discount / Bill</p>
                  </div>
                  <div className="rounded-lg border border-bg-modal/60 bg-bg-card p-3">
                    <p className="text-lg font-semibold text-fg-yellow">
                      {(financial?.discount_impact.discount_percentage_of_revenue ?? 0).toFixed(1)}%
                    </p>
                    <p className="text-xs text-fg-muted">Discount % of Revenue</p>
                  </div>
                </div>
              </div>
            </>
          )}
        </div>
      ) : null}

      {activeTab === "inventory" ? (
        <div className="space-y-6">
          {invLoading ? (
            <div className="grid gap-4">
              <SectionSkeleton className="h-96" />
              <SectionSkeleton className="h-96" />
            </div>
          ) : invErr ? (
            <div className="text-fg-red">
              Failed to load inventory analytics.{" "}
              <Button type="button" variant="secondary" className="ml-2" onClick={() => void fetchInventory(false)}>
                Retry
              </Button>
            </div>
          ) : (
            <>
              <div>
                <h2 className="text-lg font-medium text-fg-yellow">Ingredient Consumption</h2>
                {(inventory?.consumption_by_ingredient ?? []).length === 0 ? (
                  <div className="mt-4 flex flex-col items-center justify-center gap-2 rounded-lg border border-bg-modal/60 bg-bg-card py-12">
                    <BarChart2 className="h-10 w-10 text-fg-muted" />
                    <p className="text-sm text-fg-muted">
                      No consumption data for this period. Consumption is recorded when orders are billed.
                    </p>
                  </div>
                ) : (
                  <div className="mt-3 h-[460px] min-h-[420px] w-full overflow-hidden">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart
                        layout="vertical"
                        data={[...(inventory?.consumption_by_ingredient ?? [])].reverse().slice(0, 10)}
                        margin={{ top: 10, right: 24, left: 16, bottom: 48 }}
                      >
                        <CartesianGrid stroke={CHART_MUTED} strokeOpacity={0.2} horizontal={false} />
                        <XAxis type="number" tick={{ fill: CHART_MUTED, fontSize: 11 }} />
                        <YAxis type="category" dataKey="name" width={100} tick={{ fill: CHART_MUTED, fontSize: 10 }} />
                        <RechartsTooltip
                          contentStyle={TOOLTIP_STYLE}
                          formatter={(v: number, _n, p) => {
                            const u = (p?.payload as { unit?: string })?.unit ?? "";
                            const d = formatStockDisplay(u, v);
                            return [`${d.valueLabel} ${d.unitLabel}`, "Consumed"];
                          }}
                        />
                        <Bar dataKey="total_quantity" fill={ACCENT} barSize={HORIZONTAL_BAR_SIZE} radius={[0, 4, 4, 0]} fillOpacity={0.8} />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                )}
              </div>
              <div>
                <h2 className="text-lg font-medium text-fg-yellow">Ingredient Wastage</h2>
                {(inventory?.wastage_by_ingredient ?? []).length === 0 ? (
                  <div className="mt-4 flex flex-col items-center justify-center gap-2 rounded-lg border border-bg-modal/60 bg-bg-card py-12">
                    <BarChart2 className="h-10 w-10 text-fg-muted" />
                    <p className="text-sm text-fg-muted">No wastage recorded in this period.</p>
                  </div>
                ) : (
                  <div className="mt-3 h-[460px] min-h-[420px] w-full overflow-hidden">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart
                        layout="vertical"
                        data={[...(inventory?.wastage_by_ingredient ?? [])].reverse().slice(0, 10)}
                        margin={{ top: 10, right: 24, left: 16, bottom: 48 }}
                      >
                        <CartesianGrid stroke={CHART_MUTED} strokeOpacity={0.2} horizontal={false} />
                        <XAxis type="number" tick={{ fill: CHART_MUTED, fontSize: 11 }} />
                        <YAxis type="category" dataKey="name" width={100} tick={{ fill: CHART_MUTED, fontSize: 10 }} />
                        <RechartsTooltip
                          contentStyle={TOOLTIP_STYLE}
                          formatter={(v: number, _n, p) => {
                            const u = (p?.payload as { unit?: string })?.unit ?? "";
                            const d = formatStockDisplay(u, v);
                            return [`${d.valueLabel} ${d.unitLabel}`, "Wastage"];
                          }}
                        />
                        <Bar dataKey="total_quantity" fill={ACCENT} barSize={HORIZONTAL_BAR_SIZE} radius={[0, 4, 4, 0]} fillOpacity={0.8} />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                )}
              </div>
              <p className="text-sm text-fg-muted">
                Consumption and wastage data are shown independently. They are not combined or compared.
              </p>
            </>
          )}
        </div>
      ) : null}

      {activeTab === "banquet" ? (
        <div className="space-y-6">
          {banquetTrendsLoading ? (
            <SectionSkeleton className="h-80" />
          ) : banquetTrendsErr ? (
            <section className="rounded-lg border border-bg-modal/60 bg-bg-card p-4 text-fg-red">
              Failed to load banquet revenue charts.
              <Button
                type="button"
                variant="secondary"
                className="ml-2"
                onClick={() => void fetchBanquetTrends(false)}
              >
                Retry
              </Button>
            </section>
          ) : (
            <>
              <section className="rounded-lg border border-bg-modal/60 bg-bg-card p-4">
                <h2 className="text-lg font-medium text-fg-yellow">Banquet Sales</h2>
                <p className="mt-1 text-xs text-fg-muted">
                  Sales generated by banquet bookings, bucketed by the day each payment was collected.
                </p>
                <div className="mt-3 h-72 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={dayBanquetCharts.outlet}>
                      <CartesianGrid stroke={CHART_MUTED} strokeOpacity={0.2} />
                      <XAxis dataKey="label" tick={{ fill: CHART_MUTED, fontSize: 11 }} />
                      <YAxis
                        tick={{ fill: CHART_MUTED, fontSize: 11 }}
                        tickFormatter={(v) => Math.round(Number(v) / 100).toString()}
                      />
                      <RechartsTooltip
                        contentStyle={TOOLTIP_STYLE}
                        formatter={(v: number) => [formatMoney(currencySymbol, v), "Banquet"]}
                        labelFormatter={(l) => String(l)}
                      />
                      <Legend />
                      <Line
                        type="monotone"
                        dataKey="banquet_paise"
                        name="Banquet"
                        stroke={YELLOW}
                        strokeWidth={2}
                        dot={false}
                        strokeOpacity={0.8}
                      />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              </section>

              <section className="rounded-lg border border-bg-modal/60 bg-bg-card p-4">
                <h2 className="text-lg font-medium text-fg-yellow">Revenue Trend</h2>
                <p className="mt-1 text-xs text-fg-muted">
                  Banquet revenue collected per {banquetTrends?.granularity === "week" ? "week" : "day"}.
                </p>
                <div className="mt-3 h-72 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={dayBanquetCharts.revenue}>
                      <CartesianGrid stroke={CHART_MUTED} strokeOpacity={0.2} />
                      <XAxis dataKey="label" tick={{ fill: CHART_MUTED, fontSize: 11 }} />
                      <YAxis
                        tick={{ fill: CHART_MUTED, fontSize: 11 }}
                        tickFormatter={(v) => Math.round(Number(v) / 100).toString()}
                      />
                      <RechartsTooltip
                        contentStyle={TOOLTIP_STYLE}
                        formatter={(v: number) => [formatMoney(currencySymbol, v), "Banquet revenue"]}
                        labelFormatter={(l) => String(l)}
                      />
                      <Line
                        type="monotone"
                        dataKey="banquet_paise"
                        stroke={ACCENT}
                        strokeWidth={2}
                        dot={false}
                        strokeOpacity={0.8}
                      />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              </section>
            </>
          )}

          {banquetLoading ? (
            <SectionSkeleton className="h-80" />
          ) : banquetErr ? (
            <div className="text-fg-red">
              Failed to load banquet bookings.
              <Button type="button" variant="secondary" className="ml-2" onClick={() => void fetchBanquetInsights(false)}>
                Retry
              </Button>
            </div>
          ) : (
            <>
              <section className="rounded-lg border border-bg-modal/60 bg-bg-card p-4">
                <h2 className="text-lg font-medium text-fg-yellow">Upcoming &amp; Future Bookings</h2>
                {(banquetInsights?.future.length ?? 0) === 0 ? (
                  <p className="mt-3 text-sm text-fg-muted">No upcoming bookings in the selected period.</p>
                ) : (
                  <div className="mt-3 overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead className="text-fg-muted">
                        <tr>
                          <th className="px-2 py-2 text-left">Customer Name</th>
                          <th className="px-2 py-2 text-left">Banquet Name</th>
                          <th className="px-2 py-2 text-left">Date</th>
                          <th className="px-2 py-2 text-left">Time Slot</th>
                          <th className="px-2 py-2 text-left">Guest Count</th>
                          <th className="px-2 py-2 text-left">Payment</th>
                        </tr>
                      </thead>
                      <tbody>
                        {(banquetInsights?.future ?? []).map((r) => {
                          const badge = banquetPaymentBadge(r.totalAmount, r.paidSoFar, currencySymbol);
                          return (
                            <Fragment key={r.id}>
                              <tr
                                className="cursor-pointer border-t border-bg-modal/40 hover:bg-bg-page/30"
                                onClick={() => setExpandedBookingId((v) => (v === r.id ? null : r.id))}
                              >
                                <td className="px-2 py-2">{r.customerName}</td>
                                <td className="px-2 py-2">{r.banquetName}</td>
                                <td className="px-2 py-2">{r.startTime.slice(0, 10)}</td>
                                <td className="px-2 py-2">
                                  {r.startTime.slice(11, 16)} - {r.endTime.slice(11, 16)}
                                </td>
                                <td className="px-2 py-2">{r.guestCount}</td>
                                <td className={`px-2 py-2 ${badge.cls}`}>{badge.label}</td>
                              </tr>
                              {expandedBookingId === r.id ? (
                                <tr className="bg-bg-page/40">
                                  <td className="px-3 py-3 text-xs text-fg-muted" colSpan={6}>
                                    Contact: {r.customerPhone || "—"} | Event: {r.eventType || "—"} | Staff: {r.staffCount} | Payment Mode: {r.paymentModeName || "—"} | Total: {formatMoney(currencySymbol, r.totalAmount)} | Paid: {formatMoney(currencySymbol, r.paidSoFar)} | Outstanding: {formatMoney(currencySymbol, Math.max(0, r.totalAmount - r.paidSoFar))} | Created By: {r.createdByName || "—"}
                                  </td>
                                </tr>
                              ) : null}
                            </Fragment>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
              <section className="rounded-lg border border-bg-modal/60 bg-bg-card p-4">
                <h2 className="text-lg font-medium text-fg-yellow">Past Bookings</h2>
                {(banquetInsights?.past.length ?? 0) === 0 ? (
                  <p className="mt-3 text-sm text-fg-muted">No past bookings in the selected period.</p>
                ) : (
                  <div className="mt-3 overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead className="text-fg-muted">
                        <tr>
                          <th className="px-2 py-2 text-left">Customer Name</th>
                          <th className="px-2 py-2 text-left">Banquet Name</th>
                          <th className="px-2 py-2 text-left">Date</th>
                          <th className="px-2 py-2 text-left">Guest Count</th>
                          <th className="px-2 py-2 text-left">Payment</th>
                          <th className="px-2 py-2 text-left">Status</th>
                        </tr>
                      </thead>
                      <tbody>
                        {(banquetInsights?.past ?? []).map((r) => {
                          const badge = banquetPaymentBadge(r.totalAmount, r.paidSoFar, currencySymbol);
                          return (
                            <tr key={r.id} className="border-t border-bg-modal/40">
                              <td className="px-2 py-2">{r.customerName}</td>
                              <td className="px-2 py-2">{r.banquetName}</td>
                              <td className="px-2 py-2">{r.startTime.slice(0, 10)}</td>
                              <td className="px-2 py-2">{r.guestCount}</td>
                              <td className={`px-2 py-2 ${badge.cls}`}>{badge.label}</td>
                              <td className="px-2 py-2">{r.status}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            </>
          )}
        </div>
      ) : null}

      <div className="pb-8" />
    </div>
  );
};
