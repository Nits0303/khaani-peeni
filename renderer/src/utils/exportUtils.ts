import { apiPost } from "@renderer/lib/api";

export type ExportFormat = "csv" | "pdf";

export type AnalyticsSectionId =
  | "summary"
  | "sales"
  | "operational"
  | "financial"
  | "inventory"
  | "banquet";

export const SECTION_FILENAME_TOKEN: Record<AnalyticsSectionId, string> = {
  summary: "Summary",
  sales: "SalesAnalytics",
  operational: "OperationalAnalytics",
  financial: "FinancialRisk",
  inventory: "InventoryInsights",
  banquet: "BanquetBookings",
};

export const SECTION_LABEL: Record<AnalyticsSectionId, string> = {
  summary: "Summary",
  sales: "Sales Analytics",
  operational: "Operational Analytics",
  financial: "Financial Risk",
  inventory: "Inventory Insights",
  banquet: "Banquet Bookings",
};

export interface AnalyticsFiltersForExport {
  dateFrom: string;
  dateTo: string;
  orderType: string;
  paymentStatus: string;
}

const sanitizeFilenameSegment = (raw: string): string => {
  const cleaned = raw.replace(/[\\/:*?"<>|]+/g, "").replace(/\s+/g, "");
  return cleaned.length > 0 ? cleaned : "Branch";
};

export const buildAnalyticsFilename = (
  branchCode: string | null,
  sectionId: AnalyticsSectionId,
  filters: AnalyticsFiltersForExport,
  format: ExportFormat
): string => {
  const branch = sanitizeFilenameSegment(branchCode || "BRANCH").toUpperCase();
  const section = SECTION_FILENAME_TOKEN[sectionId];
  const suffix = format === "pdf" ? "_Report.pdf" : ".csv";
  return `${branch}_${section}_${filters.dateFrom}_to_${filters.dateTo}${suffix}`;
};

export const paiseToRupeesString = (paise: number | null | undefined): string => {
  if (paise == null || !Number.isFinite(paise)) {
    return "0.00";
  }
  return (paise / 100).toFixed(2);
};

const escapeCsvCell = (val: unknown): string => {
  if (val === null || val === undefined) {
    return "";
  }
  const str = typeof val === "string" ? val : String(val);
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
};

export const recordsToCsv = (
  rows: Record<string, unknown>[],
  explicitHeaders?: string[]
): string => {
  if (rows.length === 0) {
    return explicitHeaders ? explicitHeaders.map(escapeCsvCell).join(",") + "\r\n" : "";
  }
  const headers = explicitHeaders ?? Array.from(new Set(rows.flatMap((r) => Object.keys(r))));
  const headerLine = headers.map(escapeCsvCell).join(",");
  const body = rows.map((row) => headers.map((h) => escapeCsvCell(row[h])).join(","));
  return [headerLine, ...body].join("\r\n") + "\r\n";
};

export const joinCsvBlocks = (blocks: string[]): string =>
  blocks.filter((b) => b && b.length).join("\r\n");

export const saveTextFile = async (
  filename: string,
  content: string,
  mimeType = "text/csv"
): Promise<{ success: boolean; filePath?: string }> => {
  if (!window.electronAPI?.saveFile) {
    return { success: false };
  }
  return window.electronAPI.saveFile({ filename, content, mimeType });
};

export const savePdfFromHtml = async (
  filename: string,
  html: string,
  options?: { landscape?: boolean; pageSize?: "A4" | "A5" | "Letter" }
): Promise<{ success: boolean; filePath?: string }> => {
  if (!window.electronAPI?.printHtmlToPDF) {
    return { success: false };
  }
  return window.electronAPI.printHtmlToPDF({
    filename,
    html,
    landscape: options?.landscape,
    pageSize: options?.pageSize,
  });
};

export interface ExportAuditPayload {
  action:
    | "ANALYTICS_EXPORTED_CSV"
    | "ANALYTICS_EXPORTED_PDF"
    | "RECEIPT_DOWNLOADED_PDF"
    | "BANQUET_RECEIPT_DOWNLOADED_PDF";
  entity_type: "analytics" | "receipt" | "banquet_receipt";
  entity_id?: number | null;
  new_value: Record<string, unknown>;
}

export const logExportEvent = async (
  token: string | null,
  payload: ExportAuditPayload
): Promise<void> => {
  if (!token) {
    return;
  }
  try {
    await apiPost("/api/audit-logs/export-event", payload, token);
  } catch (e) {
    console.warn("[exportUtils] audit log failed", e);
  }
};

/* ------------------------------------------------------------------ *
 * Section CSV builders                                                *
 * ------------------------------------------------------------------ */

export interface OverviewPayloadLike {
  total_sales_paise: number;
  total_orders: number;
  average_order_value_paise: number;
  paid_count: number;
  unpaid_count: number;
  payment_rate_percent: number;
  reopened_receipts_count: number;
  voided_receipts_count: number;
}

export const buildSummaryCsv = (
  data: OverviewPayloadLike | null,
  filters: AnalyticsFiltersForExport
): string => {
  const period = `${filters.dateFrom} to ${filters.dateTo}`;
  if (!data) {
    return recordsToCsv([], ["Metric", "Value", "Period"]);
  }
  const rows: Record<string, unknown>[] = [
    { Metric: "Total Sales (INR)", Value: paiseToRupeesString(data.total_sales_paise), Period: period },
    { Metric: "Total Orders", Value: data.total_orders, Period: period },
    {
      Metric: "Average Order Value (INR)",
      Value: paiseToRupeesString(data.average_order_value_paise),
      Period: period,
    },
    { Metric: "Paid Count", Value: data.paid_count, Period: period },
    { Metric: "Not Paid Count", Value: data.unpaid_count, Period: period },
    { Metric: "Payment Rate (%)", Value: data.payment_rate_percent.toFixed(2), Period: period },
    { Metric: "Reopened Receipts", Value: data.reopened_receipts_count, Period: period },
    { Metric: "Voided Receipts", Value: data.voided_receipts_count, Period: period },
  ];
  return recordsToCsv(rows, ["Metric", "Value", "Period"]);
};

export interface SalesPayloadLike {
  revenue_trend: { bucket: string; label?: string; revenue_paise: number }[];
  order_volume_trend: { bucket: string; label?: string; order_count: number }[];
  order_type_distribution: { dine_in: number; takeaway: number; delivery: number; total: number };
}

export interface TopItemsPayloadLike {
  by: string;
  items: { item_name: string; quantity: number; revenue_paise: number }[];
}

export const buildSalesCsv = (
  sales: SalesPayloadLike | null,
  topItems: TopItemsPayloadLike | null,
  filters: AnalyticsFiltersForExport
): string => {
  const revenueByBucket = new Map<string, number>();
  for (const r of sales?.revenue_trend ?? []) {
    revenueByBucket.set(r.bucket, r.revenue_paise);
  }
  const seriesRows: Record<string, unknown>[] = (sales?.order_volume_trend ?? []).map((v) => {
    const revenue = revenueByBucket.get(v.bucket) ?? 0;
    const aov = v.order_count > 0 ? revenue / v.order_count : 0;
    return {
      Date: v.bucket,
      Revenue_INR: paiseToRupeesString(revenue),
      Order_Count: v.order_count,
      AOV_INR: paiseToRupeesString(aov),
    };
  });
  const seriesBlock = recordsToCsv(seriesRows, ["Date", "Revenue_INR", "Order_Count", "AOV_INR"]);

  const items = topItems?.items ?? [];
  const topRows: Record<string, unknown>[] = items.map((t, idx) => ({
    Rank: idx + 1,
    Item_Name: t.item_name,
    Variant: "",
    Quantity_Sold: t.quantity,
    Revenue_INR: paiseToRupeesString(t.revenue_paise),
  }));
  const topBlock =
    topRows.length > 0
      ? `\r\nTop Items by ${topItems?.by ?? "quantity"} (${filters.dateFrom} to ${filters.dateTo})\r\n` +
        recordsToCsv(topRows, ["Rank", "Item_Name", "Variant", "Quantity_Sold", "Revenue_INR"])
      : "";

  const dist = sales?.order_type_distribution;
  const distRows: Record<string, unknown>[] = dist
    ? [
        { Order_Type: "Dine-in", Count: dist.dine_in },
        { Order_Type: "Takeaway", Count: dist.takeaway },
        { Order_Type: "Delivery", Count: dist.delivery },
        { Order_Type: "TOTAL", Count: dist.total },
      ]
    : [];
  const distBlock =
    distRows.length > 0
      ? "\r\nOrder Type Distribution\r\n" + recordsToCsv(distRows, ["Order_Type", "Count"])
      : "";

  return joinCsvBlocks([seriesBlock, topBlock, distBlock]);
};

export interface OperationalPayloadLike {
  average_completion_time_seconds: number | null;
  average_table_turnaround_seconds: number | null;
  peak_hours_data: { hour: number; order_count: number }[];
  outlet_business_type: string;
}

export const buildOperationalCsv = (
  data: OperationalPayloadLike | null,
  filters: AnalyticsFiltersForExport
): string => {
  const period = `${filters.dateFrom} to ${filters.dateTo}`;
  const kpiRows: Record<string, unknown>[] = data
    ? [
        {
          Metric: "Avg Order Completion (sec)",
          Value: data.average_completion_time_seconds ?? "",
          Period: period,
        },
        {
          Metric: "Avg Table Turnaround (sec)",
          Value: data.average_table_turnaround_seconds ?? "",
          Period: period,
        },
        { Metric: "Outlet Business Type", Value: data.outlet_business_type, Period: period },
      ]
    : [];
  const kpiBlock = recordsToCsv(kpiRows, ["Metric", "Value", "Period"]);

  const peakRows: Record<string, unknown>[] = (data?.peak_hours_data ?? []).map((p) => ({
    Hour: p.hour,
    Order_Count: p.order_count,
  }));
  const peakBlock =
    peakRows.length > 0
      ? "\r\nPeak Hours\r\n" + recordsToCsv(peakRows, ["Hour", "Order_Count"])
      : "";
  return joinCsvBlocks([kpiBlock, peakBlock]);
};

export interface FinancialPayloadLike {
  payment_status_distribution: {
    paid_count: number;
    paid_amount_paise: number;
    not_paid_count: number;
    not_paid_amount_paise: number;
  };
  reopened_receipts_trend: { bucket: string; label?: string; count: number }[];
  voided_receipts_trend: { bucket: string; label?: string; count: number }[];
  discount_impact: {
    total_discount_paise: number;
    discounted_bills_count: number;
    average_discount_paise: number;
    discount_percentage_of_revenue: number;
  };
}

export const buildFinancialCsv = (
  data: FinancialPayloadLike | null,
  filters: AnalyticsFiltersForExport
): string => {
  const period = `${filters.dateFrom} to ${filters.dateTo}`;
  if (!data) {
    return recordsToCsv([], ["Date", "Reopened_Receipts", "Voided_Receipts", "Discount_Amount_INR"]);
  }

  const reopenedByBucket = new Map<string, number>();
  for (const r of data.reopened_receipts_trend) {
    reopenedByBucket.set(r.bucket, r.count);
  }
  const voidedByBucket = new Map<string, number>();
  for (const v of data.voided_receipts_trend) {
    voidedByBucket.set(v.bucket, v.count);
  }
  const allBuckets = new Set<string>([...reopenedByBucket.keys(), ...voidedByBucket.keys()]);
  const sortedBuckets = Array.from(allBuckets).sort();
  const dailyRows: Record<string, unknown>[] = sortedBuckets.map((b) => ({
    Date: b,
    Reopened_Receipts: reopenedByBucket.get(b) ?? 0,
    Voided_Receipts: voidedByBucket.get(b) ?? 0,
    Discount_Amount_INR: "",
  }));
  const dailyBlock = recordsToCsv(dailyRows, [
    "Date",
    "Reopened_Receipts",
    "Voided_Receipts",
    "Discount_Amount_INR",
  ]);

  const dist = data.payment_status_distribution;
  const totalPaise = dist.paid_amount_paise + dist.not_paid_amount_paise;
  const pct = (n: number): string =>
    totalPaise === 0 ? "0.00" : ((n / totalPaise) * 100).toFixed(2);
  const distRows: Record<string, unknown>[] = [
    {
      Payment_Mode: "PAID",
      Amount_INR: paiseToRupeesString(dist.paid_amount_paise),
      Percentage: pct(dist.paid_amount_paise),
    },
    {
      Payment_Mode: "NOT_PAID",
      Amount_INR: paiseToRupeesString(dist.not_paid_amount_paise),
      Percentage: pct(dist.not_paid_amount_paise),
    },
  ];
  const distBlock =
    "\r\nPayment Distribution\r\n" +
    recordsToCsv(distRows, ["Payment_Mode", "Amount_INR", "Percentage"]);

  const di = data.discount_impact;
  const discountRows: Record<string, unknown>[] = [
    { Metric: "Total Discount (INR)", Value: paiseToRupeesString(di.total_discount_paise), Period: period },
    { Metric: "Bills With Discount", Value: di.discounted_bills_count, Period: period },
    { Metric: "Average Discount (INR)", Value: paiseToRupeesString(di.average_discount_paise), Period: period },
    {
      Metric: "Discount % of Revenue",
      Value: di.discount_percentage_of_revenue.toFixed(2),
      Period: period,
    },
  ];
  const discountBlock =
    "\r\nDiscount Impact\r\n" + recordsToCsv(discountRows, ["Metric", "Value", "Period"]);

  return joinCsvBlocks([dailyBlock, distBlock, discountBlock]);
};

export interface InventoryPayloadLike {
  consumption_by_ingredient: { name: string; unit: string; total_quantity: number }[];
  wastage_by_ingredient: { name: string; unit: string; total_quantity: number }[];
}

export const buildInventoryCsv = (data: InventoryPayloadLike | null): string => {
  if (!data) {
    return recordsToCsv([], ["Ingredient", "Unit", "Consumed", "Wasted"]);
  }
  const consumedMap = new Map<string, { unit: string; consumed: number }>();
  for (const c of data.consumption_by_ingredient) {
    consumedMap.set(c.name, { unit: c.unit, consumed: c.total_quantity });
  }
  const wastedMap = new Map<string, { unit: string; wasted: number }>();
  for (const w of data.wastage_by_ingredient) {
    wastedMap.set(w.name, { unit: w.unit, wasted: w.total_quantity });
  }
  const allNames = new Set<string>([...consumedMap.keys(), ...wastedMap.keys()]);
  const rows: Record<string, unknown>[] = Array.from(allNames)
    .sort()
    .map((name) => ({
      Ingredient: name,
      Unit: consumedMap.get(name)?.unit ?? wastedMap.get(name)?.unit ?? "",
      Consumed: consumedMap.get(name)?.consumed ?? 0,
      Wasted: wastedMap.get(name)?.wasted ?? 0,
    }));
  return recordsToCsv(rows, ["Ingredient", "Unit", "Consumed", "Wasted"]);
};

export interface BanquetBookingExportRow {
  id: number;
  banquetName: string;
  customerName: string;
  customerPhone: string | null;
  eventType: string;
  guestCount: number;
  startTime: string;
  endTime: string;
  status: string;
  totalAmount: number;
  paidSoFar: number;
  paymentModeName: string | null;
}

export interface BanquetInsightsLike {
  future: BanquetBookingExportRow[];
  past: BanquetBookingExportRow[];
}

export const buildBanquetCsv = (data: BanquetInsightsLike | null): string => {
  if (!data) {
    return recordsToCsv([], [
      "Booking_ID",
      "Banquet_Name",
      "Customer",
      "Phone",
      "Event_Type",
      "Guests",
      "Start_DateTime",
      "End_DateTime",
      "Status",
      "Total_INR",
      "Paid_INR",
      "Payment_Mode",
    ]);
  }
  const all: BanquetBookingExportRow[] = [...data.future, ...data.past];
  const rows: Record<string, unknown>[] = all.map((b) => ({
    Booking_ID: b.id,
    Banquet_Name: b.banquetName,
    Customer: b.customerName,
    Phone: b.customerPhone ?? "",
    Event_Type: b.eventType,
    Guests: b.guestCount,
    Start_DateTime: b.startTime,
    End_DateTime: b.endTime,
    Status: b.status,
    Total_INR: paiseToRupeesString(b.totalAmount),
    Paid_INR: paiseToRupeesString(b.paidSoFar),
    Payment_Mode: b.paymentModeName ?? "",
  }));
  return recordsToCsv(rows, [
    "Booking_ID",
    "Banquet_Name",
    "Customer",
    "Phone",
    "Event_Type",
    "Guests",
    "Start_DateTime",
    "End_DateTime",
    "Status",
    "Total_INR",
    "Paid_INR",
    "Payment_Mode",
  ]);
};
