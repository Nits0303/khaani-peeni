import { useCallback, useEffect, useMemo, useState } from "react";
import { Bell, ListChecks, TrendingUp, TriangleAlert } from "lucide-react";
import { useNavigate } from "react-router-dom";
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { apiGet } from "@renderer/lib/api";
import { formatMoney } from "@renderer/lib/format-money";
import { formatRelativeTime } from "@renderer/lib/relative-time";
import { subscribeRealtimeEvent } from "@renderer/lib/realtime";
import { useAuthStore } from "@renderer/stores/auth-store";
import { useSettingsStore } from "@renderer/stores/settings-store";

type NoticeRow = {
  id: number;
  title: string;
  body: string;
  priority: "LOW" | "NORMAL" | "HIGH" | "URGENT";
  is_pinned: boolean;
  expires_at?: string | null;
  created_at: string;
};

type DashboardSummary = {
  sales_today: number;
  bills_today: number;
  new_customers_today: number;
  payment_breakdown: { mode_id: number; mode_name: string; total_amount: number }[];
  total_sales_period: number;
  today_bookings: number;
  recent_activity: {
    id: number;
    action: string;
    entity_type: string;
    entity_id: number | null;
    created_at: string;
    user_name: string;
  }[];
  table_statuses: {
    table_id: number;
    table_name: string;
    floor_id: number | null;
    floor_name: string;
    status: "FREE" | "OCCUPIED" | "BILLING_PENDING";
    occupied_since: string | null;
    /** Sprint 26 — true when this table is part of an active merge group. */
    is_merged?: boolean;
  }[];
  live_order_count: number;
  low_stock_alert_count: number;
};

const actionText = (a: string): string => {
  const m: Record<string, string> = {
    ORDER_CREATED: "New order created",
    RECEIPT_GENERATED: "Bill generated",
    RECEIPT_VOIDED: "Receipt voided",
    STAFF_DEACTIVATED: "Staff account deactivated",
    MENU_ITEM_PRICE_CHANGED: "Menu price updated",
    CUSTOMER_CREATED: "Customer profile created",
    CUSTOMER_UPDATED: "Customer profile updated",
    NOTICE_CREATED: "Notice published",
    NOTICE_UPDATED: "Notice updated",
    NOTICE_DELETED: "Notice deleted",
  };
  return m[a] ?? a.replace(/_/g, " ").toLowerCase();
};

const cardCls = "rounded-xl border border-bg-modal bg-bg-card p-4";
const CHART_LABEL_COLOR = "var(--chart-label-color)";
const CHART_GRID_COLOR = "var(--chart-grid-color)";
const parseServerTimeMs = (raw: string | null | undefined): number | null => {
  if (!raw) {
    return null;
  }
  const s = raw.trim();
  if (/[zZ]$|[+-]\d{2}:?\d{2}$/.test(s)) {
    const ms = Date.parse(s);
    return Number.isFinite(ms) ? ms : null;
  }
  const withT = s.includes("T") ? s : `${s.slice(0, 10)}T${s.slice(11)}`;
  const ms = Date.parse(`${withT}Z`);
  return Number.isFinite(ms) ? ms : null;
};

const formatOutletDateTime = (raw: string, timeZone: string): string => {
  const ms = parseServerTimeMs(raw);
  if (ms === null) {
    return raw;
  }
  try {
    return new Intl.DateTimeFormat(undefined, {
      timeZone,
      dateStyle: "medium",
      timeStyle: "short",
    }).format(new Date(ms));
  } catch {
    return new Date(ms).toLocaleString();
  }
};

export const DashboardPage = (): JSX.Element => {
  const hasAnalyticsAccess = useAuthStore((s) => s.hasPermission("ACCESS_ANALYTICS"));
  const token = useAuthStore((s) => s.token);
  const outlet = useSettingsStore((s) => s.outlet);
  const currencySymbol = outlet.currencySymbol ?? "₹";
  const navigate = useNavigate();
  const [summary, setSummary] = useState<DashboardSummary | null>(null);
  const [notices, setNotices] = useState<NoticeRow[]>([]);
  const [salesTrend, setSalesTrend] = useState<{ label: string; value: number }[]>([]);
  const [topItems, setTopItems] = useState<{ item_name: string; variant_name: string; total_quantity: number }[]>([]);
  const [period, setPeriod] = useState<"today" | "yesterday" | "this_month" | "last_month">("today");
  const [loading, setLoading] = useState(true);

  const loadNotices = useCallback(async (): Promise<void> => {
    if (!token) {
      return;
    }
    const n = await apiGet<{ notices: NoticeRow[] }>("/api/notices", token);
    const now = Date.now();
    const active = (n.notices ?? []).filter((notice) => {
      const expiry = parseServerTimeMs(notice.expires_at);
      return expiry === null || expiry > now;
    });
    setNotices(active);
  }, [token]);

  const loadTrend = useCallback(async (): Promise<void> => {
    // Skip the call entirely when the role lacks ACCESS_ANALYTICS — otherwise the server returns
    // 403 and we surface noisy "Failed to load resource" + unhandled-rejection errors in the
    // console even though the analytics widgets are already hidden in the UI.
    if (!token || !outlet.timezone || !hasAnalyticsAccess) {
      return;
    }
    // Use the outlet's local calendar — `new Date().toISOString().slice(0,10)` is the
    // UTC date and was producing yesterday's bucket for users in IST late-night hours.
    const tz = outlet.timezone;
    const todayYmd = new Intl.DateTimeFormat("en-CA", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date());
    const [yy, mm, dd] = todayYmd.split("-").map((x) => Number.parseInt(x, 10));
    const fromDt = new Date(Date.UTC(yy, mm - 1, dd));
    fromDt.setUTCDate(fromDt.getUTCDate() - 9);
    const f = fromDt.toISOString().slice(0, 10);
    const t = todayYmd;
    const data = await apiGet<{ revenue_trend: { label: string; revenue_paise: number }[] }>(
      `/api/analytics/sales?date_from=${f}&date_to=${t}`,
      token
    );
    const out = Array.isArray(data.revenue_trend)
      ? data.revenue_trend.map((x) => ({
          label: x.label,
          value: x.revenue_paise / 100,
        }))
      : [];
    setSalesTrend(out.slice(-10));
  }, [token, outlet.timezone, hasAnalyticsAccess]);

  const loadTop = useCallback(async (): Promise<void> => {
    if (!token || !outlet.timezone || !hasAnalyticsAccess) {
      return;
    }
    // Rolling last-30-days window anchored on the outlet's local calendar, so the bucket
    // matches what the cashier sees on their wall clock (UTC-based `toISOString()` would
    // shift the window by a day for IST users during late-night hours).
    const tz = outlet.timezone;
    const todayYmd = new Intl.DateTimeFormat("en-CA", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date());
    const [yy, mm, dd] = todayYmd.split("-").map((x) => Number.parseInt(x, 10));
    const fromDt = new Date(Date.UTC(yy, mm - 1, dd));
    fromDt.setUTCDate(fromDt.getUTCDate() - 29);
    const dateFrom = fromDt.toISOString().slice(0, 10);
    const data = await apiGet<{ items: { item_name: string; quantity: number; revenue_paise: number }[] }>(
      `/api/analytics/top-items?by=quantity&date_from=${dateFrom}&date_to=${todayYmd}`,
      token
    );
    setTopItems(
      (data.items ?? []).slice(0, 5).map((x) => ({
        item_name: x.item_name,
        variant_name: "",
        total_quantity: x.quantity,
      }))
    );
  }, [token, outlet.timezone, hasAnalyticsAccess]);

  const loadSummary = useCallback(async (): Promise<void> => {
    if (!token) {
      return;
    }
    const data = await apiGet<DashboardSummary>(`/api/dashboard/summary?date=${period}`, token);
    setSummary(data);
  }, [token, period]);

  const loadAll = useCallback(async (): Promise<void> => {
    if (!token) {
      return;
    }
    setLoading(true);
    try {
      await Promise.all([loadSummary(), loadNotices(), loadTrend(), loadTop()]);
    } finally {
      setLoading(false);
    }
  }, [token, loadSummary, loadNotices, loadTrend, loadTop]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    const criticalEvents = [
      "ORDER_CREATED",
      "RECEIPT_GENERATED",
      "ORDER_STATUS_CHANGED",
      "LOW_STOCK_ALERT",
      "STAFF_CREATED",
      "STAFF_UPDATED",
      "STAFF_DEACTIVATED",
      "MENU_CHANGED",
      "RECEIPT_VOIDED",
      "CUSTOMER_CREATED",
      "CUSTOMER_UPDATED",
      "NOTICE_CREATED",
      "NOTICE_UPDATED",
      "NOTICE_DELETED",
    ] as const;
    const unsubs = criticalEvents.map((evt) =>
      subscribeRealtimeEvent(evt, () => {
        void loadSummary();
      })
    );
    const offTop = subscribeRealtimeEvent("RECEIPT_GENERATED", () => void loadTop());
    const offNotices = subscribeRealtimeEvent("NOTICES_UPDATED", () => void loadNotices());
    const offTop2 = subscribeRealtimeEvent("ORDER_CREATED", () => void loadTop());
    const offTop3 = subscribeRealtimeEvent("ORDER_STATUS_CHANGED", () => void loadTop());
    return () => {
      unsubs.forEach((u) => u());
      offTop();
      offNotices();
      offTop2();
      offTop3();
    };
  }, [loadNotices, loadSummary, loadTop]);

  const salesColor = useMemo(() => {
    const target = outlet.dailySalesTarget ?? 0;
    if (!target || !summary) {
      return { cls: "text-fg-white", hint: null as string | null };
    }
    if (summary.sales_today >= target) {
      return { cls: "text-fg-green", hint: "Target reached!" };
    }
    return { cls: "text-fg-red", hint: "Below today's target" };
  }, [outlet.dailySalesTarget, summary]);

  const tableStatusesByFloor = useMemo(() => {
    const grouped = new Map<string, DashboardSummary["table_statuses"]>();
    for (const row of summary?.table_statuses ?? []) {
      const key = row.floor_name?.trim() || "Unassigned";
      const list = grouped.get(key) ?? [];
      list.push(row);
      grouped.set(key, list);
    }
    return Array.from(grouped.entries()).map(([floorName, tables]) => ({
      floorName,
      tables: [...tables].sort((a, b) => a.table_name.localeCompare(b.table_name)),
    }));
  }, [summary?.table_statuses]);

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto">
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
        <section className={`${cardCls} xl:col-span-2`}>
          <h2 className="text-lg font-semibold text-fg-yellow">Daily overview</h2>
          {loading || !summary ? (
            <div className="mt-3 h-20 animate-pulse rounded bg-bg-modal" />
          ) : (
            <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div>
                <p className="text-xs text-fg-muted">Total Sales Today</p>
                <p className={`text-2xl font-semibold ${salesColor.cls}`}>
                  {formatMoney(currencySymbol, summary.sales_today)}
                </p>
                {salesColor.hint ? <p className="text-xs text-fg-muted">{salesColor.hint}</p> : null}
              </div>
              <div>
                <p className="text-xs text-fg-muted">Total Bills Today</p>
                <p className="text-2xl font-semibold text-fg-white">{summary.bills_today}</p>
              </div>
              <div>
                <p className="text-xs text-fg-muted">New Customers Today</p>
                <p className="text-2xl font-semibold text-fg-white">{summary.new_customers_today}</p>
              </div>
            </div>
          )}
        </section>
        <section className={cardCls}>
          <h2 className="text-lg font-semibold text-fg-yellow">Notice Board</h2>
          <div className="mt-3 space-y-2">
            {notices.length === 0 ? (
              <p className="rounded border border-bg-modal p-3 text-center text-sm text-fg-muted">
                No announcements at this time.
              </p>
            ) : (
              notices.map((n) => (
                <article key={n.id} className="rounded border border-bg-modal bg-bg-page/40 p-3">
                  <div className="mb-1 flex items-center justify-between gap-2">
                    <p className="font-semibold text-fg-white">{n.title}</p>
                    <div className="flex items-center gap-1">
                      {n.is_pinned ? <Bell className="h-3.5 w-3.5 text-accent" /> : null}
                      <span
                        className={`rounded px-1.5 py-0.5 text-[11px] ${
                          n.priority === "LOW"
                            ? "bg-bg-modal text-fg-muted"
                            : n.priority === "NORMAL"
                              ? "bg-fg-blue/20 text-fg-blue"
                              : n.priority === "HIGH"
                                ? "bg-fg-yellow/20 text-fg-yellow"
                                : "bg-fg-red/20 text-fg-red"
                        }`}
                      >
                        {n.priority}
                      </span>
                    </div>
                  </div>
                  <p className="text-sm text-fg-muted">{n.body}</p>
                  <p className="mt-2 text-xs text-fg-muted">
                    Posted {formatRelativeTime(parseServerTimeMs(n.created_at) ?? Date.now())}
                  </p>
                </article>
              ))
            )}
          </div>
        </section>
      </div>

      {hasAnalyticsAccess ? (
      <section className={cardCls}>
        <div className="mb-3 flex flex-wrap items-center gap-2">
          {(["today", "yesterday", "this_month", "last_month"] as const).map((p) => (
            <button
              key={p}
              type="button"
              onClick={() => setPeriod(p)}
              className={`border-b-2 px-2 py-1 text-sm ${period === p ? "border-accent text-fg-white" : "border-transparent text-fg-muted"}`}
            >
              {p === "today" ? "Today" : p === "yesterday" ? "Yesterday" : p === "this_month" ? "This Month" : "Last Month"}
            </button>
          ))}
        </div>
        {summary ? (
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <div>
              <p className="text-sm text-fg-muted">Sales</p>
              <p className="text-lg font-semibold text-fg-white">{formatMoney(currencySymbol, summary.total_sales_period)}</p>
              <p className="mt-3 text-sm text-fg-muted">Payment summary</p>
              <ul className="mt-1 space-y-1 text-sm">
                {summary.payment_breakdown.map((b) => (
                  <li key={b.mode_id} className="flex justify-between">
                    <span className="text-fg-muted">{b.mode_name}</span>
                    <span className="text-fg-white">{formatMoney(currencySymbol, b.total_amount)}</span>
                  </li>
                ))}
              </ul>
            </div>
            <div className="h-56">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={summary.payment_breakdown.map((b) => ({
                    ...b,
                    total_amount_rupees: b.total_amount / 100,
                  }))}
                >
                  <CartesianGrid strokeDasharray="3 3" stroke={CHART_GRID_COLOR} />
                  <XAxis dataKey="mode_name" stroke={CHART_GRID_COLOR} tick={{ fill: CHART_LABEL_COLOR, fontSize: 11 }} />
                  <YAxis
                    stroke={CHART_GRID_COLOR}
                    tick={{ fill: CHART_LABEL_COLOR, fontSize: 11 }}
                    tickFormatter={(v) => `${Number(v).toFixed(0)}`}
                  />
                  <Tooltip
                    contentStyle={{
                      background: "var(--bg-modal)",
                      border: "1px solid var(--chart-grid-color)",
                      borderRadius: "8px",
                      padding: "6px 8px",
                      boxShadow: "0 4px 12px rgba(28,28,30,0.08)",
                    }}
                    itemStyle={{ color: "var(--fg-white)", fontSize: "12px" }}
                    labelStyle={{ color: "var(--fg-muted)", fontSize: "11px", marginBottom: "2px" }}
                    cursor={false}
                    formatter={(v) => formatMoney(currencySymbol, Math.round(Number(v) * 100))}
                  />
                  <Bar
                    dataKey="total_amount_rupees"
                    fill="var(--accent)"
                    radius={[4, 4, 0, 0]}
                    fillOpacity={0.8}
                    activeBar={{
                      fill: "var(--accent)",
                      fillOpacity: 0.8,
                      stroke: "rgba(255,255,255,0.35)",
                      strokeWidth: 1,
                    }}
                  />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>
        ) : null}
      </section>
      ) : null}

      {hasAnalyticsAccess ? (
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
        <section
          className={`${cardCls} xl:col-span-2`}
          onClick={() => navigate("/analytics?tab=sales")}
          role="button"
          tabIndex={0}
        >
          <div className="mb-2 flex items-center justify-between">
            <h2 className="text-lg font-semibold text-fg-yellow">Sales Graph</h2>
            <TrendingUp className="h-4 w-4 text-fg-blue" />
          </div>
          <div className="h-56">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={salesTrend}>
                <CartesianGrid strokeDasharray="3 3" stroke={CHART_GRID_COLOR} />
                <XAxis
                  dataKey="label"
                  stroke={CHART_GRID_COLOR}
                  tick={{ fill: CHART_LABEL_COLOR, fontSize: 11 }}
                  tickFormatter={(v: string) =>
                    typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v.slice(2) : v
                  }
                />
                <YAxis
                  stroke={CHART_GRID_COLOR}
                  tick={{ fill: CHART_LABEL_COLOR, fontSize: 11 }}
                  tickFormatter={(v) => `${Number(v).toFixed(0)}`}
                />
                <Tooltip
                  cursor={{ fill: "rgba(55,65,81,0.06)" }}
                  contentStyle={{
                    background: "var(--bg-modal)",
                    border: "1px solid var(--chart-grid-color)",
                    borderRadius: "8px",
                    padding: "6px 8px",
                    boxShadow: "0 4px 12px rgba(28,28,30,0.08)",
                  }}
                  itemStyle={{ color: "var(--fg-white)", fontSize: "12px" }}
                  labelStyle={{ color: "var(--fg-muted)", fontSize: "11px", marginBottom: "2px" }}
                  formatter={(v) => [formatMoney(currencySymbol, Math.round(Number(v) * 100)), "Amount"]}
                />
                <Bar dataKey="value" fill="var(--accent)" activeBar={false} radius={[4, 4, 0, 0]} isAnimationActive={false} fillOpacity={0.8} />
              </BarChart>
            </ResponsiveContainer>
          </div>
          <p className="mt-2 text-xs text-fg-muted">Based on completed orders only</p>
        </section>
        <section className={cardCls}>
          <h2 className="text-lg font-semibold text-fg-yellow">Top Selling Products (Last 30 Days)</h2>
          <div className="mt-3 space-y-2">
            {topItems.length === 0 ? (
              <p className="text-sm text-fg-muted">No sales recorded in the last 30 days.</p>
            ) : (
              topItems.map((it, idx) => (
                <div key={`${it.item_name}-${it.variant_name}-${idx}`} className="flex items-center justify-between rounded border border-bg-modal px-2 py-1.5">
                  <div>
                    <p className="text-sm text-fg-white">
                      {idx + 1}. {it.item_name}
                    </p>
                    <p className="text-xs text-fg-muted">{it.variant_name}</p>
                  </div>
                  <p className="text-sm font-semibold text-accent">{it.total_quantity}</p>
                </div>
              ))
            )}
          </div>
        </section>
      </div>
      ) : null}

      <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-2">
        <section
          className={`${cardCls} cursor-pointer transition-colors hover:border-accent/50`}
          role="button"
          tabIndex={0}
          onClick={() => navigate("/settings/audit")}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              navigate("/settings/audit");
            }
          }}
        >
          <h2 className="text-lg font-semibold text-fg-yellow">Recent Activity</h2>
          <div className="mt-3 space-y-2">
            {(summary?.recent_activity ?? []).map((a) => (
              <div key={a.id} className="flex items-start gap-2 rounded border border-bg-modal p-2">
                <ListChecks className="mt-0.5 h-4 w-4 text-fg-blue" />
                <div>
                  <p className="text-sm text-fg-white">{actionText(a.action)}</p>
                  <p className="text-xs text-accent">{a.user_name}</p>
                  <p className="text-xs text-fg-muted">
                    {formatRelativeTime(parseServerTimeMs(a.created_at) ?? Date.now())}
                    <span className="mt-0.5 block text-[10px] text-fg-muted/80">
                      {formatOutletDateTime(a.created_at, outlet.timezone ?? "UTC")}
                    </span>
                  </p>
                </div>
              </div>
            ))}
          </div>
        </section>

        <section className={`${cardCls} self-start`}>
          <div className="mb-2 flex items-center justify-between">
            <h2 className="text-lg font-semibold text-fg-yellow">
              {outlet.businessType === "DINE_IN" ? "Live Table Grid" : "Live Order Count"}
            </h2>
            <span className="inline-flex items-center gap-1 rounded border border-accent/40 bg-accent/15 px-2 py-1 text-xs text-accent">
              <TriangleAlert className="h-3 w-3" />
              Low Stock {summary?.low_stock_alert_count ?? 0}
            </span>
          </div>
          {outlet.businessType === "DINE_IN" ? (
            <div className="space-y-3">
              {tableStatusesByFloor.map((floor) => (
                <div key={floor.floorName}>
                  <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-fg-muted">{floor.floorName}</p>
                  <div className="grid grid-cols-2 gap-2 md:grid-cols-3">
                    {floor.tables.map((t) => {
                      const isMerged = Boolean(t.is_merged);
                      const borderClass = isMerged
                        ? ""
                        : t.status === "FREE"
                          ? "border-fg-green/60"
                          : t.status === "BILLING_PENDING"
                            ? "border-fg-yellow/60"
                            : "border-fg-red/60";
                      const inlineStyle = isMerged
                        ? { borderColor: "#C8B8E8", background: "rgba(200, 184, 232, 0.12)" }
                        : undefined;
                      return (
                        <button
                          key={t.table_id}
                          type="button"
                          onClick={() => navigate(`/orders?table_id=${t.table_id}`)}
                          className={`rounded border p-2 text-left ${borderClass}`}
                          style={inlineStyle}
                        >
                          <p className="text-sm font-medium text-fg-white">{t.table_name}</p>
                          <p className="text-xs text-fg-muted">{isMerged ? "MERGED" : t.status.replace(/_/g, " ")}</p>
                          {t.occupied_since ? (
                            <p className="text-xs text-fg-muted">
                              Since {formatRelativeTime(parseServerTimeMs(t.occupied_since) ?? Date.now())}
                            </p>
                          ) : null}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="rounded border border-bg-modal bg-bg-page/40 p-3">
              <p className="text-xs text-fg-muted">Active non-billed, non-cancelled orders</p>
              <p className="text-2xl font-semibold text-fg-white">{summary?.live_order_count ?? 0}</p>
            </div>
          )}
        </section>
      </div>
    </div>
  );
};
