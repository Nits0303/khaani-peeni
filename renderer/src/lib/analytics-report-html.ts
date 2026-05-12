import type { AnalyticsSectionId } from "@renderer/utils/exportUtils";
import { SECTION_LABEL, paiseToRupeesString } from "@renderer/utils/exportUtils";

export interface AnalyticsReportHeader {
  branchName: string | null;
  branchCode: string | null;
  outletShopName: string | null;
  currencySymbol: string;
  exportedAtIso: string;
  filters: { dateFrom: string; dateTo: string; orderType?: string; paymentStatus?: string };
}

export interface SummaryReportPayload {
  total_sales_paise: number;
  total_orders: number;
  average_order_value_paise: number;
  paid_count: number;
  unpaid_count: number;
  payment_rate_percent: number;
  reopened_receipts_count: number;
  voided_receipts_count: number;
}

export interface SalesReportPayload {
  revenue_trend: { bucket: string; label?: string; revenue_paise: number }[];
  order_volume_trend: { bucket: string; label?: string; order_count: number }[];
  order_type_distribution: { dine_in: number; takeaway: number; delivery: number; total: number };
  topItems?: { item_name: string; quantity: number; revenue_paise: number }[];
  topItemsBy?: string;
}

export interface OperationalReportPayload {
  average_completion_time_seconds: number | null;
  average_table_turnaround_seconds: number | null;
  peak_hours_data: { hour: number; order_count: number }[];
  outlet_business_type: string;
}

export interface FinancialReportPayload {
  payment_status_distribution: {
    paid_count: number;
    paid_amount_paise: number;
    not_paid_count: number;
    not_paid_amount_paise: number;
  };
  reopened_receipts_trend: { bucket: string; count: number }[];
  voided_receipts_trend: { bucket: string; count: number }[];
  discount_impact: {
    total_discount_paise: number;
    discounted_bills_count: number;
    average_discount_paise: number;
    discount_percentage_of_revenue: number;
  };
}

export interface InventoryReportPayload {
  consumption_by_ingredient: { name: string; unit: string; total_quantity: number }[];
  wastage_by_ingredient: { name: string; unit: string; total_quantity: number }[];
}

export interface BanquetReportPayload {
  future: BanquetRowLike[];
  past: BanquetRowLike[];
}

export interface BanquetRowLike {
  id: number;
  banquetName: string;
  customerName: string;
  eventType: string;
  guestCount: number;
  startTime: string;
  endTime: string;
  status: string;
  totalAmount: number;
  paidSoFar: number;
}

export interface AnalyticsReportSection {
  sectionId: AnalyticsSectionId;
  summary?: SummaryReportPayload | null;
  sales?: SalesReportPayload | null;
  operational?: OperationalReportPayload | null;
  financial?: FinancialReportPayload | null;
  inventory?: InventoryReportPayload | null;
  banquet?: BanquetReportPayload | null;
}

const escapeHtml = (raw: unknown): string => {
  if (raw === null || raw === undefined) {
    return "";
  }
  return String(raw)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
};

const fmtSeconds = (sec: number | null): string => {
  if (sec === null || !Number.isFinite(sec)) {
    return "—";
  }
  if (sec >= 3600) {
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    return `${h} hr ${m} min`;
  }
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m} min ${s} sec`;
};

const kpiCard = (label: string, value: string): string =>
  `<div class="kpi"><div class="kpi-label">${escapeHtml(label)}</div><div class="kpi-value">${escapeHtml(value)}</div></div>`;

const buildSummaryBody = (
  data: SummaryReportPayload | null | undefined,
  currencySymbol: string
): string => {
  if (!data) {
    return `<p class="muted">No summary data available.</p>`;
  }
  const cards = [
    kpiCard("Total Sales", `${currencySymbol} ${paiseToRupeesString(data.total_sales_paise)}`),
    kpiCard("Total Orders", String(data.total_orders)),
    kpiCard("Avg Order Value", `${currencySymbol} ${paiseToRupeesString(data.average_order_value_paise)}`),
    kpiCard("Paid", String(data.paid_count)),
    kpiCard("Not Paid", String(data.unpaid_count)),
    kpiCard("Payment Rate", `${data.payment_rate_percent.toFixed(2)}%`),
    kpiCard("Reopened", String(data.reopened_receipts_count)),
    kpiCard("Voided", String(data.voided_receipts_count)),
  ];
  return `<div class="kpi-grid">${cards.join("")}</div>`;
};

const renderRows = (
  headers: string[],
  rows: string[][]
): string => {
  const head = headers.map((h) => `<th>${escapeHtml(h)}</th>`).join("");
  const body = rows
    .map((r) => `<tr>${r.map((c) => `<td>${escapeHtml(c)}</td>`).join("")}</tr>`)
    .join("");
  return `<table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`;
};

const buildSalesBody = (
  data: SalesReportPayload | null | undefined,
  currencySymbol: string
): string => {
  if (!data) {
    return `<p class="muted">No sales data available.</p>`;
  }
  const revenueByBucket = new Map<string, number>();
  for (const r of data.revenue_trend) {
    revenueByBucket.set(r.bucket, r.revenue_paise);
  }
  const series = data.order_volume_trend.map((v) => ({
    bucket: v.bucket,
    label: v.label ?? v.bucket,
    orders: v.order_count,
    revenue: revenueByBucket.get(v.bucket) ?? 0,
  }));
  const dailyRows = series.map((s) => [
    s.label,
    `${currencySymbol} ${paiseToRupeesString(s.revenue)}`,
    String(s.orders),
    `${currencySymbol} ${paiseToRupeesString(s.orders > 0 ? s.revenue / s.orders : 0)}`,
  ]);

  const totalOrders =
    data.order_type_distribution.dine_in +
    data.order_type_distribution.takeaway +
    data.order_type_distribution.delivery;
  const distRows = [
    ["Dine-in", String(data.order_type_distribution.dine_in)],
    ["Takeaway", String(data.order_type_distribution.takeaway)],
    ["Delivery", String(data.order_type_distribution.delivery)],
    ["Total", String(totalOrders)],
  ];

  const topItems = data.topItems ?? [];
  const topRows = topItems.map((t, idx) => [
    String(idx + 1),
    t.item_name,
    String(t.quantity),
    `${currencySymbol} ${paiseToRupeesString(t.revenue_paise)}`,
  ]);

  return [
    `<h3>Sales Over Time</h3>`,
    renderRows(["Date", "Revenue", "Orders", "AOV"], dailyRows),
    `<h3 style="margin-top:18px">Order Type Distribution</h3>`,
    renderRows(["Type", "Count"], distRows),
    topRows.length > 0
      ? `<h3 style="margin-top:18px">Top Items (by ${escapeHtml(data.topItemsBy ?? "quantity")})</h3>` +
        renderRows(["Rank", "Item", "Qty", "Revenue"], topRows)
      : "",
  ].join("");
};

const buildOperationalBody = (data: OperationalReportPayload | null | undefined): string => {
  if (!data) {
    return `<p class="muted">No operational data available.</p>`;
  }
  const cards = [
    kpiCard("Avg Order Completion", fmtSeconds(data.average_completion_time_seconds)),
    kpiCard("Avg Table Turnaround", fmtSeconds(data.average_table_turnaround_seconds)),
    kpiCard("Outlet Type", data.outlet_business_type || "—"),
  ];
  const peakRows = data.peak_hours_data.map((p) => [
    `${p.hour.toString().padStart(2, "0")}:00`,
    String(p.order_count),
  ]);
  return [
    `<div class="kpi-grid">${cards.join("")}</div>`,
    `<h3 style="margin-top:18px">Peak Hours</h3>`,
    renderRows(["Hour", "Orders"], peakRows),
  ].join("");
};

const buildFinancialBody = (
  data: FinancialReportPayload | null | undefined,
  currencySymbol: string
): string => {
  if (!data) {
    return `<p class="muted">No financial data available.</p>`;
  }
  const dist = data.payment_status_distribution;
  const total = dist.paid_amount_paise + dist.not_paid_amount_paise;
  const pct = (n: number): string =>
    total === 0 ? "0.00" : ((n / total) * 100).toFixed(2);
  const cards = [
    kpiCard("Paid Count", String(dist.paid_count)),
    kpiCard("Not Paid Count", String(dist.not_paid_count)),
    kpiCard("Paid Amount", `${currencySymbol} ${paiseToRupeesString(dist.paid_amount_paise)}`),
    kpiCard("Not Paid Amount", `${currencySymbol} ${paiseToRupeesString(dist.not_paid_amount_paise)}`),
  ];

  const reopenedByBucket = new Map<string, number>();
  for (const r of data.reopened_receipts_trend) {
    reopenedByBucket.set(r.bucket, r.count);
  }
  const voidedByBucket = new Map<string, number>();
  for (const v of data.voided_receipts_trend) {
    voidedByBucket.set(v.bucket, v.count);
  }
  const buckets = Array.from(new Set([...reopenedByBucket.keys(), ...voidedByBucket.keys()])).sort();
  const dailyRows = buckets.map((b) => [
    b,
    String(reopenedByBucket.get(b) ?? 0),
    String(voidedByBucket.get(b) ?? 0),
  ]);

  const di = data.discount_impact;
  const discountRows = [
    ["Total Discount", `${currencySymbol} ${paiseToRupeesString(di.total_discount_paise)}`],
    ["Bills With Discount", String(di.discounted_bills_count)],
    ["Avg Discount", `${currencySymbol} ${paiseToRupeesString(di.average_discount_paise)}`],
    ["Discount % of Revenue", `${di.discount_percentage_of_revenue.toFixed(2)}%`],
  ];

  return [
    `<div class="kpi-grid">${cards.join("")}</div>`,
    `<h3 style="margin-top:18px">Distribution</h3>`,
    renderRows(
      ["Status", "Amount", "Share"],
      [
        ["PAID", `${currencySymbol} ${paiseToRupeesString(dist.paid_amount_paise)}`, `${pct(dist.paid_amount_paise)}%`],
        ["NOT PAID", `${currencySymbol} ${paiseToRupeesString(dist.not_paid_amount_paise)}`, `${pct(dist.not_paid_amount_paise)}%`],
      ]
    ),
    `<h3 style="margin-top:18px">Reopened & Voided</h3>`,
    renderRows(["Date", "Reopened", "Voided"], dailyRows),
    `<h3 style="margin-top:18px">Discount Impact</h3>`,
    renderRows(["Metric", "Value"], discountRows),
  ].join("");
};

const buildInventoryBody = (data: InventoryReportPayload | null | undefined): string => {
  if (!data) {
    return `<p class="muted">No inventory data available.</p>`;
  }
  const consumedMap = new Map<string, { unit: string; consumed: number }>();
  for (const c of data.consumption_by_ingredient) {
    consumedMap.set(c.name, { unit: c.unit, consumed: c.total_quantity });
  }
  const wastedMap = new Map<string, { unit: string; wasted: number }>();
  for (const w of data.wastage_by_ingredient) {
    wastedMap.set(w.name, { unit: w.unit, wasted: w.total_quantity });
  }
  const names = Array.from(new Set([...consumedMap.keys(), ...wastedMap.keys()])).sort();
  const rows = names.map((name) => {
    const c = consumedMap.get(name);
    const w = wastedMap.get(name);
    return [
      name,
      c?.unit ?? w?.unit ?? "",
      String(c?.consumed ?? 0),
      String(w?.wasted ?? 0),
    ];
  });
  return renderRows(["Ingredient", "Unit", "Consumed", "Wasted"], rows);
};

const buildBanquetBody = (
  data: BanquetReportPayload | null | undefined,
  currencySymbol: string
): string => {
  if (!data) {
    return `<p class="muted">No banquet data available.</p>`;
  }
  const buildRow = (b: BanquetRowLike): string[] => {
    const outstanding = Math.max(0, b.totalAmount - b.paidSoFar);
    return [
      String(b.id),
      b.banquetName,
      b.customerName,
      b.eventType,
      String(b.guestCount),
      b.startTime,
      b.status,
      `${currencySymbol} ${paiseToRupeesString(b.totalAmount)}`,
      `${currencySymbol} ${paiseToRupeesString(b.paidSoFar)}`,
      `${currencySymbol} ${paiseToRupeesString(outstanding)}`,
    ];
  };
  const headers = [
    "ID",
    "Banquet",
    "Customer",
    "Event",
    "Guests",
    "Start",
    "Status",
    "Total",
    "Paid",
    "Outstanding",
  ];
  return [
    `<h3>Future Bookings (${data.future.length})</h3>`,
    renderRows(headers, data.future.map(buildRow)),
    `<h3 style="margin-top:18px">Past Bookings (${data.past.length})</h3>`,
    renderRows(headers, data.past.map(buildRow)),
  ].join("");
};

const CSS = `
  * { box-sizing: border-box; }
  body { font-family: -apple-system, "Segoe UI", Roboto, Arial, sans-serif; background: #fff; color: #111; margin: 24px; }
  h1 { font-size: 22px; margin: 0 0 4px; color: #111; }
  h2 { font-size: 16px; margin: 24px 0 6px; color: #333; border-bottom: 1px solid #ddd; padding-bottom: 4px; }
  h3 { font-size: 13px; margin: 16px 0 6px; color: #333; }
  .muted { color: #666; font-size: 12px; }
  .header { display: flex; flex-direction: column; gap: 4px; margin-bottom: 16px; }
  .header .top { display: flex; justify-content: space-between; align-items: flex-end; }
  .header .left { font-size: 18px; font-weight: 700; color: #111; }
  .header .right { font-size: 11px; color: #666; text-align: right; }
  .meta { font-size: 11px; color: #555; }
  .kpi-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; margin-top: 8px; }
  .kpi { border: 1px solid #ddd; border-radius: 6px; padding: 10px 12px; background: #fafafa; }
  .kpi-label { font-size: 10px; color: #666; text-transform: uppercase; letter-spacing: 0.05em; }
  .kpi-value { font-size: 16px; font-weight: 600; color: #111; margin-top: 4px; }
  table { width: 100%; border-collapse: collapse; font-size: 11px; margin-top: 4px; }
  th, td { border: 1px solid #ddd; padding: 6px 8px; text-align: left; }
  th { background: #f1f1f1; font-weight: 600; color: #333; font-size: 10px; text-transform: uppercase; letter-spacing: 0.04em; }
  tbody tr:nth-child(even) { background: #fafafa; }
  .footer { margin-top: 24px; padding-top: 8px; border-top: 1px solid #ddd; font-size: 10px; color: #888; text-align: center; }
`;

export const buildAnalyticsReportHtml = (
  section: AnalyticsReportSection,
  header: AnalyticsReportHeader
): string => {
  const sectionTitle = SECTION_LABEL[section.sectionId];
  const branchLine = [header.branchName, header.branchCode]
    .filter((s) => s && String(s).trim().length > 0)
    .join(" · ");
  const filtersLine = [
    `From ${escapeHtml(header.filters.dateFrom)} to ${escapeHtml(header.filters.dateTo)}`,
    header.filters.orderType && header.filters.orderType !== "ALL"
      ? `Order: ${escapeHtml(header.filters.orderType)}`
      : null,
    header.filters.paymentStatus && header.filters.paymentStatus !== "ALL"
      ? `Payment: ${escapeHtml(header.filters.paymentStatus)}`
      : null,
  ]
    .filter((s) => s !== null)
    .join(" · ");

  let body = "";
  switch (section.sectionId) {
    case "summary":
      body = buildSummaryBody(section.summary ?? null, header.currencySymbol);
      break;
    case "sales":
      body = buildSalesBody(section.sales ?? null, header.currencySymbol);
      break;
    case "operational":
      body = buildOperationalBody(section.operational ?? null);
      break;
    case "financial":
      body = buildFinancialBody(section.financial ?? null, header.currencySymbol);
      break;
    case "inventory":
      body = buildInventoryBody(section.inventory ?? null);
      break;
    case "banquet":
      body = buildBanquetBody(section.banquet ?? null, header.currencySymbol);
      break;
  }

  const exportedAt = new Date(header.exportedAtIso).toLocaleString();

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>${escapeHtml(sectionTitle)} report</title>
<style>${CSS}</style>
</head>
<body>
  <div class="header">
    <div class="top">
      <div class="left">${escapeHtml(header.outletShopName ?? "Khaani-Peeni")}</div>
      <div class="right">
        <div>Exported: ${escapeHtml(exportedAt)}</div>
        ${branchLine ? `<div>${escapeHtml(branchLine)}</div>` : ""}
      </div>
    </div>
    <h1>${escapeHtml(sectionTitle)}</h1>
    <div class="meta">${filtersLine}</div>
  </div>
  ${body}
  <div class="footer">Generated by Khaani-Peeni POS</div>
</body>
</html>`;
};
