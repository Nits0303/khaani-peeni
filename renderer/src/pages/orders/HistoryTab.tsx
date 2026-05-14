import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import * as Dialog from "@radix-ui/react-dialog";
import { Filter } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import { Input } from "@renderer/components/ui/input";
import { DatePicker } from "@renderer/components/ui/date-picker";
import { ApiError, apiGet } from "@renderer/lib/api";
import { formatMoney } from "@renderer/lib/format-money";
import { orderStatusBadge } from "@renderer/lib/order-status-badge";
import {
  defaultHistoryFilters,
  useOrdersStore,
  type HistoryFilters,
  type HistoryOrderTypeFilter,
  type HistoryPartyPreset,
  type HistoryTimePreset,
} from "@renderer/stores/orders-store";
import { useSettingsStore } from "@renderer/stores/settings-store";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@renderer/components/ui/tooltip";

interface HistoryOrderRow {
  id: number;
  order_type: string;
  status: string;
  table_name: string | null;
  customer_name: string | null;
  created_at: string;
  completed_at: string | null;
  cancelled_at: string | null;
  billed_at: string | null;
  created_by_name: string | null;
  receipt_id: number | null;
  total_paise: number;
}

interface HistoryResponse {
  orders: HistoryOrderRow[];
  total_count: number;
  total_pages: number;
  page: number;
  limit: number;
}

type HistorySegment = "active" | "past";

const useDebounced = <T,>(value: T, ms: number): T => {
  const [d, setD] = useState(value);
  useEffect(() => {
    const t = window.setTimeout(() => setD(value), ms);
    return () => window.clearTimeout(t);
  }, [value, ms]);
  return d;
};

/**
 * SQLite's `datetime('now')` stores text like "2026-05-13 12:55:07" in UTC but
 * without a trailing 'Z'. Passing it straight to `new Date(...)` causes most
 * runtimes to interpret it as local time, which made the History table display
 * the raw UTC value instead of the operator's local time. Normalize anything
 * that's missing a timezone marker to explicit UTC before formatting.
 */
const toUtcDate = (iso: string): Date => {
  if (!iso) {
    return new Date(NaN);
  }
  const trimmed = iso.trim();
  if (/[zZ]$/.test(trimmed) || /[+-]\d{2}:?\d{2}$/.test(trimmed)) {
    return new Date(trimmed);
  }
  return new Date(`${trimmed.replace(" ", "T")}Z`);
};

const formatListTime = (iso: string, timezone: string | undefined): string => {
  try {
    return new Intl.DateTimeFormat(undefined, {
      timeZone: timezone,
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: true,
    }).format(toUtcDate(iso));
  } catch {
    return toUtcDate(iso).toLocaleString();
  }
};

/**
 * Choose the most meaningful timestamp to show in the "When" column based on
 * the row's effective status. BILLED rows show when the bill was generated,
 * CANCELLED rows show when the order was cancelled, COMPLETED rows show when
 * the kitchen marked it complete, and everything else falls back to the
 * order's created_at.
 */
const pickDisplayTimestamp = (row: HistoryOrderRow): string => {
  if (row.status === "BILLED" && row.billed_at) {
    return row.billed_at;
  }
  if (row.status === "CANCELLED" && row.cancelled_at) {
    return row.cancelled_at;
  }
  if (row.status === "COMPLETED" && row.completed_at) {
    return row.completed_at;
  }
  return row.created_at;
};

const orderTypeLabel = (t: string): string => {
  if (t === "DINE_IN") {
    return "Dine-in";
  }
  if (t === "TAKEAWAY") {
    return "Takeaway";
  }
  if (t === "DELIVERY") {
    return "Delivery";
  }
  return t;
};

const ACTIVE_STATUS_OPTS = [
  { code: "PENDING", label: "Pending" },
  { code: "IN_PROCESS", label: "In Process" },
  { code: "COMPLETED", label: "Completed" },
];

const PAST_STATUS_OPTS = [
  { code: "BILLED", label: "Billed" },
  { code: "CANCELLED", label: "Cancelled" },
];

const countActiveFilters = (f: HistoryFilters): number => {
  let n = 0;
  const d = defaultHistoryFilters();
  if (f.timePreset !== d.timePreset) {
    n++;
  }
  if (f.pastHourAddon) {
    n++;
  }
  if (f.timePreset === "custom" && (f.customDateFrom !== d.customDateFrom || f.customDateTo !== d.customDateTo)) {
    n++;
  }
  if (f.orderType !== d.orderType) {
    n++;
  }
  if (f.statusCodes.length > 0) {
    n++;
  }
  if (f.partyPreset !== d.partyPreset) {
    n++;
  }
  return n;
};

const timeCheckbox = (
  label: string,
  preset: HistoryTimePreset,
  draft: HistoryFilters,
  setDraft: (p: Partial<HistoryFilters>) => void
): JSX.Element => (
  <label className="flex cursor-pointer items-center gap-2 text-sm text-fg-white">
    <input
      type="radio"
      name="hist-time"
      checked={draft.timePreset === preset}
      onChange={() => setDraft({ timePreset: preset })}
      className="accent-accent"
    />
    {label}
  </label>
);

export const HistoryTab = ({
  token,
  currencySymbol,
  onOpenOrder,
}: {
  token: string | null;
  currencySymbol: string;
  onOpenOrder: (orderId: number) => void;
}): JSX.Element => {
  const timezone = useSettingsStore((s) => s.outlet.timezone ?? undefined);
  const filters = useOrdersStore((s) => s.historyFilters);
  const setHistoryFilters = useOrdersStore((s) => s.setHistoryFilters);
  const resetHistoryFilters = useOrdersStore((s) => s.resetHistoryFilters);

  const [segment, setSegment] = useState<HistorySegment>("past");
  const [search, setSearch] = useState("");
  const debouncedSearch = useDebounced(search, 300);
  const [page, setPage] = useState(1);
  const [data, setData] = useState<HistoryResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [filterOpen, setFilterOpen] = useState(false);
  const [draft, setDraft] = useState<HistoryFilters>(() => ({ ...filters }));

  useEffect(() => {
    if (filterOpen) {
      setDraft({ ...filters });
    }
  }, [filterOpen, filters]);

  const statusOptions = useMemo(
    () => (segment === "active" ? ACTIVE_STATUS_OPTS : PAST_STATUS_OPTS),
    [segment]
  );

  // Switching segments must (a) snap pagination back to page 1 and
  // (b) drop any status filters from the *other* bucket so the new tab
  // doesn't silently render an empty list (e.g. "Active" with CANCELLED still
  // selected).
  const switchSegment = useCallback(
    (next: HistorySegment): void => {
      if (next === segment) {
        return;
      }
      const allowed = (next === "active" ? ACTIVE_STATUS_OPTS : PAST_STATUS_OPTS).map((s) => s.code);
      const pruned = filters.statusCodes.filter((c) => allowed.includes(c));
      if (pruned.length !== filters.statusCodes.length) {
        setHistoryFilters({ statusCodes: pruned });
      }
      setSegment(next);
      setPage(1);
    },
    [segment, filters.statusCodes, setHistoryFilters]
  );

  const buildQuery = useCallback((): string => {
    const p = new URLSearchParams();
    p.set("history", "1");
    p.set("segment", segment);
    p.set("time_preset", filters.timePreset);
    if (filters.pastHourAddon) {
      p.set("past_hour", "1");
    }
    if (filters.timePreset === "custom") {
      p.set("date_from", filters.customDateFrom);
      p.set("date_to", filters.customDateTo);
    }
    if (filters.orderType !== "ALL") {
      p.set("order_type", filters.orderType);
    }
    if (filters.statusCodes.length > 0) {
      p.set("status", filters.statusCodes.join(","));
    }
    if (filters.partyPreset !== "any") {
      p.set("party_preset", filters.partyPreset);
    }
    if (debouncedSearch.trim()) {
      p.set("search", debouncedSearch.trim());
    }
    p.set("page", String(page));
    p.set("limit", "25");
    return p.toString();
  }, [filters, debouncedSearch, page, segment]);

  const fetchList = useCallback(async (): Promise<void> => {
    if (!token) {
      return;
    }
    setLoading(true);
    try {
      const q = buildQuery();
      const res = await apiGet<HistoryResponse>(`/api/orders?${q}`, token);
      setData(res);
    } catch (e) {
      if (e instanceof ApiError && e.code === "FORBIDDEN") {
        setData({ orders: [], total_count: 0, total_pages: 1, page: 1, limit: 25 });
      } else {
        setData(null);
      }
    } finally {
      setLoading(false);
    }
  }, [token, buildQuery]);

  useEffect(() => {
    void fetchList();
  }, [fetchList]);

  const clearAllDraft = (): void => {
    setDraft(defaultHistoryFilters());
  };

  const applyDraftFilters = (): void => {
    setHistoryFilters(draft);
    setPage(1);
    setFilterOpen(false);
  };

  const badgeCount = countActiveFilters(filters);

  const segmentButton = (id: HistorySegment, label: string): JSX.Element => {
    const isActive = segment === id;
    return (
      <button
        key={id}
        type="button"
        onClick={() => switchSegment(id)}
        className={`px-3 py-1.5 text-sm font-medium transition-colors ${
          isActive ? "bg-accent text-bg-page" : "bg-bg-card text-fg-muted hover:text-fg-white"
        }`}
      >
        {label}
      </button>
    );
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="inline-flex overflow-hidden rounded-md border border-bg-modal">
          {segmentButton("active", "Active")}
          {segmentButton("past", "Past")}
        </div>
        <Input
          placeholder="Search order ID, customer, table, staff…"
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            setPage(1);
          }}
          className="max-w-md flex-1 bg-bg-card"
        />
        <Button type="button" variant="secondary" className="gap-2" onClick={() => setFilterOpen(true)}>
          <Filter className="h-4 w-4" />
          Filters{badgeCount > 0 ? ` (${badgeCount})` : ""}
        </Button>
        <Dialog.Root
          open={filterOpen}
          onOpenChange={(o) => {
            if (!o) {
              // Closing via outside-click / escape discards the draft — only
              // the explicit "Apply Filters" button commits changes.
              setDraft({ ...filters });
            }
            setFilterOpen(o);
          }}
        >
          <Dialog.Portal>
            <Dialog.Overlay className="fixed inset-0 z-[60] bg-bg-modal/70" />
            <Dialog.Content className="fixed right-0 top-0 z-[65] flex h-full w-[80vw] max-w-3xl flex-col border-l border-bg-modal bg-bg-page shadow-xl focus:outline-none">
              <Dialog.Title className="border-b border-bg-modal px-4 py-3 text-lg font-semibold text-fg-white">Filters</Dialog.Title>
              <Dialog.Description className="sr-only">Filter order history</Dialog.Description>
              <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4 space-y-6">
                <section>
                  <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-fg-muted">Time range</p>
                  <div className="grid gap-2">
                    {timeCheckbox("Today", "today", draft, (patch) => setDraft((d) => ({ ...d, ...patch })))}
                    {timeCheckbox("Past Hour", "past_hour", draft, (patch) => setDraft((d) => ({ ...d, ...patch })))}
                    {timeCheckbox("Last 7 Days", "last_7_days", draft, (patch) => setDraft((d) => ({ ...d, ...patch })))}
                    {timeCheckbox("Current Month", "current_month", draft, (patch) => setDraft((d) => ({ ...d, ...patch })))}
                    {timeCheckbox("Previous Month", "previous_month", draft, (patch) => setDraft((d) => ({ ...d, ...patch })))}
                    {timeCheckbox("Custom Range", "custom", draft, (patch) => setDraft((d) => ({ ...d, ...patch })))}
                    {draft.timePreset === "custom" ? (
                      <div className="ml-6 flex flex-wrap gap-2">
                        <DatePicker
                          value={draft.customDateFrom}
                          max={draft.customDateTo || undefined}
                          onChange={(next) => setDraft((d) => ({ ...d, customDateFrom: next }))}
                          width={170}
                          placeholder="From"
                        />
                        <DatePicker
                          value={draft.customDateTo}
                          min={draft.customDateFrom || undefined}
                          onChange={(next) => setDraft((d) => ({ ...d, customDateTo: next }))}
                          width={170}
                          placeholder="To"
                        />
                        <p className="w-full text-xs text-fg-muted">Maximum range: 31 days (Cashier / Waiter) or 365 days (Admin).</p>
                      </div>
                    ) : null}
                    <label className="flex cursor-pointer items-center gap-2 text-sm text-fg-white">
                      <input
                        type="checkbox"
                        checked={draft.pastHourAddon}
                        onChange={(e) => setDraft((d) => ({ ...d, pastHourAddon: e.target.checked }))}
                        className="accent-accent"
                      />
                      Also limit to past hour (additive)
                    </label>
                  </div>
                </section>
                <section>
                  <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-fg-muted">Order type</p>
                  <div className="grid gap-2">
                    {(["ALL", "DINE_IN", "TAKEAWAY", "DELIVERY"] as HistoryOrderTypeFilter[]).map((ot) => (
                      <label key={ot} className="flex cursor-pointer items-center gap-2 text-sm text-fg-white">
                        <input
                          type="radio"
                          name="hist-ot"
                          checked={draft.orderType === ot}
                          onChange={() => setDraft((d) => ({ ...d, orderType: ot }))}
                          className="accent-accent"
                        />
                        {ot === "ALL" ? "All" : orderTypeLabel(ot)}
                      </label>
                    ))}
                  </div>
                </section>
                <section>
                  <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-fg-muted">
                    Status ({segment === "active" ? "Active orders" : "Past orders"})
                  </p>
                  <div className="grid gap-2">
                    {statusOptions.map((s) => (
                      <label key={s.code} className="flex cursor-pointer items-center gap-2 text-sm text-fg-white">
                        <input
                          type="checkbox"
                          checked={draft.statusCodes.includes(s.code)}
                          onChange={() =>
                            setDraft((d) => ({
                              ...d,
                              statusCodes: d.statusCodes.includes(s.code)
                                ? d.statusCodes.filter((c) => c !== s.code)
                                : [...d.statusCodes, s.code],
                            }))
                          }
                          className="accent-accent"
                        />
                        {s.label}
                      </label>
                    ))}
                  </div>
                </section>
                <section>
                  <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-fg-muted">Party size</p>
                  <div className="grid gap-2">
                    {(
                      [
                        ["any", "Any"],
                        ["p1_2", "1 to 2 persons"],
                        ["p3_5", "3 to 5 persons"],
                        ["p6_10", "6 to 10 persons"],
                        ["p10p", "10 plus persons"],
                      ] as [HistoryPartyPreset, string][]
                    ).map(([val, lab]) => {
                      const partyDisabled = draft.orderType === "TAKEAWAY" || draft.orderType === "DELIVERY";
                      const row = (
                        <label
                          className={`flex items-center gap-2 text-sm ${partyDisabled ? "cursor-not-allowed text-fg-muted/60" : "cursor-pointer text-fg-white"}`}
                        >
                          <input
                            type="radio"
                            name="hist-party"
                            disabled={partyDisabled}
                            checked={draft.partyPreset === val}
                            onChange={() => setDraft((d) => ({ ...d, partyPreset: val }))}
                            className="accent-accent disabled:opacity-40"
                          />
                          {lab}
                        </label>
                      );
                      return partyDisabled ? (
                        <Tooltip key={val}>
                          <TooltipTrigger asChild>{row}</TooltipTrigger>
                          <TooltipContent className="max-w-xs border-bg-modal bg-bg-card text-fg-white">
                            Party size filter does not apply to Takeaway or Delivery orders.
                          </TooltipContent>
                        </Tooltip>
                      ) : (
                        <div key={val}>{row}</div>
                      );
                    })}
                  </div>
                </section>
              </div>
              <div className="flex shrink-0 gap-2 border-t border-bg-modal px-4 py-3">
                <Button type="button" variant="secondary" onClick={clearAllDraft}>
                  Clear All
                </Button>
                <Button type="button" className="bg-accent text-bg-page hover:brightness-110" onClick={applyDraftFilters}>
                  Apply Filters
                </Button>
              </div>
            </Dialog.Content>
          </Dialog.Portal>
        </Dialog.Root>
      </div>

      {loading ? <p className="text-fg-muted">Loading…</p> : null}

      {!loading && data && data.orders.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 py-16 text-center">
          <p className="text-fg-muted">
            {segment === "active" ? "No active orders match your search." : "No past orders match your search."}
          </p>
          <Button
            type="button"
            variant="secondary"
            onClick={() => {
              resetHistoryFilters();
              setSearch("");
              setPage(1);
            }}
          >
            Clear Filters
          </Button>
        </div>
      ) : null}

      {data && data.orders.length > 0 ? (
        <>
          <div className="min-h-0 flex-1 overflow-auto rounded-lg border border-bg-modal">
            <table className="w-full text-left text-sm">
              <thead className="sticky top-0 bg-bg-card text-xs uppercase text-fg-muted">
                <tr>
                  <th className="px-3 py-2">Order</th>
                  <th className="px-3 py-2">Type</th>
                  <th className="px-3 py-2">Table / Ref</th>
                  <th className="px-3 py-2">Customer</th>
                  <th className="px-3 py-2">{segment === "active" ? "Placed" : "Finalized"}</th>
                  <th className="px-3 py-2">Status</th>
                  <th className="px-3 py-2">Total</th>
                  <th className="px-3 py-2">Receipt</th>
                </tr>
              </thead>
              <tbody>
                {data.orders.map((row) => {
                  const sb = orderStatusBadge(row.status);
                  const ref =
                    row.order_type === "DINE_IN" ? row.table_name ?? "—" : row.customer_name?.trim() || "N/A";
                  const whenIso = pickDisplayTimestamp(row);
                  return (
                    <tr key={row.id} className="border-t border-bg-modal/50 hover:bg-bg-card/50">
                      <td className="px-3 py-2">
                        <button type="button" className="font-medium text-accent hover:underline" onClick={() => onOpenOrder(row.id)}>
                          #{row.id}
                        </button>
                      </td>
                      <td className="px-3 py-2 text-fg-white">{orderTypeLabel(row.order_type)}</td>
                      <td className="px-3 py-2 text-fg-muted">{ref}</td>
                      <td className="px-3 py-2 text-fg-muted">{row.customer_name?.trim() || "—"}</td>
                      <td className="px-3 py-2 text-fg-muted whitespace-nowrap">{formatListTime(whenIso, timezone)}</td>
                      <td className="px-3 py-2">
                        <span className={`rounded px-2 py-0.5 text-xs font-medium ${sb.className}`}>{sb.label}</span>
                      </td>
                      <td className="px-3 py-2 text-fg-white">{formatMoney(currencySymbol, row.total_paise)}</td>
                      <td className="px-3 py-2">
                        {row.receipt_id != null ? (
                          <Link className="text-accent hover:underline" to={`/receipts?receipt_id=${row.receipt_id}`}>
                            View Receipt
                          </Link>
                        ) : (
                          <span className="text-fg-muted">—</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-fg-muted">
            <span>
              Page {data.page} of {data.total_pages}
            </span>
            <div className="flex gap-2">
              <Button type="button" variant="secondary" size="sm" disabled={page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>
                Previous
              </Button>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={page >= data.total_pages}
                onClick={() => setPage((p) => p + 1)}
              >
                Next
              </Button>
            </div>
          </div>
        </>
      ) : null}
    </div>
  );
};
