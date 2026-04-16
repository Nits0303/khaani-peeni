import { useCallback, useEffect, useMemo, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { FileSearch } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import { Badge } from "@renderer/components/ui/badge";
import { Label } from "@renderer/components/ui/label";
import { TextInput } from "@renderer/components/forms/TextInput";
import { SettingsSectionShell } from "@renderer/pages/settings/SettingsSectionShell";
import { apiGet, getApiErrorMessage } from "@renderer/lib/api";
import { useToast } from "@renderer/hooks/useToast";
import { useAuthStore } from "@renderer/stores/auth-store";
import { useSettingsStore } from "@renderer/stores/settings-store";

interface AuditRow {
  id: number;
  userId: number | null;
  userName: string | null;
  action: string;
  entityType: string;
  entityId: number | null;
  oldValue: string | null;
  newValue: string | null;
  createdAt: string;
}

interface StaffOpt {
  id: number;
  name: string;
  username: string;
}

const CATEGORIES: { value: string; label: string }[] = [
  { value: "ALL", label: "All Actions" },
  { value: "SETTINGS", label: "Settings Changes" },
  { value: "STAFF", label: "Staff Changes" },
  { value: "ROLE", label: "Role Changes" },
  { value: "MENU", label: "Menu Changes" },
  { value: "ORDER", label: "Order Changes" },
  { value: "RECEIPT", label: "Receipt Changes" },
  { value: "STOCK", label: "Stock Changes" },
  { value: "BILLING", label: "Billing Changes" },
];

const DATE_PRESETS = [
  { value: "TODAY", label: "Today" },
  { value: "LAST_7", label: "Last 7 Days" },
  { value: "THIS_MONTH", label: "This Month" },
  { value: "LAST_MONTH", label: "Last Month" },
  { value: "CUSTOM", label: "Custom" },
] as const;

type Preset = (typeof DATE_PRESETS)[number]["value"];

function toYmd(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function startOfMonth(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), 1);
}

function addDays(d: Date, n: number): Date {
  const x = new Date(d);
  x.setDate(x.getDate() + n);
  return x;
}

function presetRange(preset: Preset): { from: string; to: string } {
  const now = new Date();
  const today = toYmd(now);
  if (preset === "TODAY") {
    return { from: today, to: today };
  }
  if (preset === "LAST_7") {
    return { from: toYmd(addDays(now, -6)), to: today };
  }
  if (preset === "THIS_MONTH") {
    return { from: toYmd(startOfMonth(now)), to: today };
  }
  if (preset === "LAST_MONTH") {
    const firstThis = startOfMonth(now);
    const lastPrev = addDays(firstThis, -1);
    const firstPrev = startOfMonth(lastPrev);
    return { from: toYmd(firstPrev), to: toYmd(lastPrev) };
  }
  return { from: toYmd(addDays(now, -6)), to: today };
}

function formatAuditAction(action: string): string {
  return action
    .split("_")
    .map((w) => w.charAt(0) + w.slice(1).toLowerCase())
    .join(" ");
}

function formatEntity(entityType: string, entityId: number | null): string {
  if (!entityType) {
    return "—";
  }
  const t = entityType.replace(/_/g, " ");
  if (entityId == null) {
    return t;
  }
  return `${t} #${entityId}`;
}

/**
 * Audit `created_at` values from SQLite are UTC (`datetime('now')`) but have no offset suffix.
 * Parse as UTC, then format in the outlet timezone (e.g. Asia/Kolkata for IST).
 */
function formatTs(raw: string, timeZone: string | null): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    return raw;
  }
  let iso = trimmed.includes("T") ? trimmed : `${trimmed.replace(" ", "T")}`;
  if (!/Z$/i.test(iso) && !/[+-]\d{2}:?\d{2}$/.test(iso)) {
    iso = `${iso}Z`;
  }
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) {
    return raw;
  }
  const tz = timeZone && timeZone.length > 0 ? timeZone : undefined;
  try {
    return new Intl.DateTimeFormat("en-GB", {
      timeZone: tz,
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    }).format(d);
  } catch {
    return new Intl.DateTimeFormat("en-GB", {
      timeZone: "UTC",
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    }).format(d);
  }
}

/** Calendar day label for YYYY-MM-DD (local interpretation). */
function formatYmdLong(ymd: string): string {
  const parts = ymd.split("-").map((p) => Number.parseInt(p, 10));
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) {
    return ymd;
  }
  const [y, m, d] = parts;
  const dt = new Date(y, (m ?? 1) - 1, d);
  if (Number.isNaN(dt.getTime())) {
    return ymd;
  }
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(dt);
}

function parseJsonObj(s: string | null): Record<string, unknown> | null {
  if (!s) {
    return null;
  }
  try {
    const v = JSON.parse(s) as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function diffKeys(oldO: Record<string, unknown> | null, newO: Record<string, unknown> | null): string[] {
  const keys = new Set<string>();
  if (oldO) {
    for (const k of Object.keys(oldO)) {
      keys.add(k);
    }
  }
  if (newO) {
    for (const k of Object.keys(newO)) {
      keys.add(k);
    }
  }
  const changed: string[] = [];
  for (const k of keys) {
    const a = oldO ? JSON.stringify(oldO[k]) : "null";
    const b = newO ? JSON.stringify(newO[k]) : "null";
    if (a !== b) {
      changed.push(k);
    }
  }
  return changed;
}

export const AuditLogsSection = (): JSX.Element => {
  const token = useAuthStore((s) => s.token);
  const timezone = useSettingsStore((s) => s.outlet.timezone);
  const { showError } = useToast();

  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [userId, setUserId] = useState<string>("all");
  const [category, setCategory] = useState("ALL");
  const [datePreset, setDatePreset] = useState<Preset>("LAST_7");
  const [customFrom, setCustomFrom] = useState("");
  const [customTo, setCustomTo] = useState("");

  const [staffOptions, setStaffOptions] = useState<StaffOpt[]>([]);
  const [logs, setLogs] = useState<AuditRow[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(true);

  const [detail, setDetail] = useState<AuditRow | null>(null);
  const [globalTotal, setGlobalTotal] = useState<number | null>(null);

  useEffect(() => {
    const t = window.setTimeout(() => setDebouncedSearch(search.trim()), 300);
    return () => window.clearTimeout(t);
  }, [search]);

  const dateRange = useMemo(() => {
    if (datePreset === "CUSTOM") {
      return { from: customFrom, to: customTo };
    }
    return presetRange(datePreset);
  }, [datePreset, customFrom, customTo]);

  const loadStaff = useCallback(async (): Promise<void> => {
    if (!token) {
      return;
    }
    try {
      const data = await apiGet<{ staff: StaffOpt[] }>("/api/staff", token);
      setStaffOptions(data.staff.map((s) => ({ id: s.id, name: s.name, username: s.username })));
    } catch {
      /* optional for audit */
    }
  }, [token]);

  const fetchLogs = useCallback(async (): Promise<void> => {
    if (!token) {
      return;
    }
    const { from, to } = dateRange;
    if (datePreset === "CUSTOM") {
      if (!from || !to) {
        return;
      }
      const a = new Date(from);
      const b = new Date(to);
      if (b < a) {
        showError("End date must be on or after start date.");
        return;
      }
      const days = Math.ceil((b.getTime() - a.getTime()) / (24 * 3600 * 1000)) + 1;
      if (days > 365) {
        showError("Custom range cannot exceed 365 days.");
        return;
      }
    }

    if (datePreset === "CUSTOM" && (!dateRange.from || !dateRange.to)) {
      setLoading(false);
      setLogs([]);
      setTotal(0);
      setTotalPages(1);
      return;
    }

    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (debouncedSearch) {
        params.set("search", debouncedSearch);
      }
      if (userId !== "all") {
        params.set("user_id", userId);
      }
      if (category !== "ALL") {
        params.set("action_category", category);
      }
      if (dateRange.from) {
        params.set("date_from", dateRange.from);
      }
      if (dateRange.to) {
        params.set("date_to", dateRange.to);
      }
      params.set("page", String(page));
      params.set("limit", "25");

      const data = await apiGet<{
        logs: AuditRow[];
        total: number;
        totalPages: number;
      }>(`/api/audit-logs?${params.toString()}`, token);
      setLogs(data.logs);
      setTotal(data.total);
      setTotalPages(data.totalPages);
    } catch (e) {
      showError(getApiErrorMessage(e, "Failed to load audit logs."));
    } finally {
      setLoading(false);
    }
  }, [token, debouncedSearch, userId, category, dateRange, page, datePreset, showError]);

  useEffect(() => {
    void loadStaff();
  }, [loadStaff]);

  useEffect(() => {
    let cancelled = false;
    const run = async (): Promise<void> => {
      if (!token) {
        return;
      }
      try {
        const data = await apiGet<{ total: number }>("/api/audit-logs?page=1&limit=1", token);
        if (!cancelled) {
          setGlobalTotal(data.total);
        }
      } catch {
        if (!cancelled) {
          setGlobalTotal(null);
        }
      }
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, [token]);

  useEffect(() => {
    void fetchLogs();
  }, [fetchLogs]);

  const clearFilters = (): void => {
    setSearch("");
    setDebouncedSearch("");
    setUserId("all");
    setCategory("ALL");
    setDatePreset("LAST_7");
    setCustomFrom("");
    setCustomTo("");
    setPage(1);
  };

  const hasChanges = (row: AuditRow): boolean =>
    Boolean((row.oldValue && row.oldValue.length > 0) || (row.newValue && row.newValue.length > 0));

  return (
    <SettingsSectionShell
      title="Audit and Activity Logs"
      description="Searchable record of configuration and system changes."
    >
      <div className="space-y-4">
        <div className="flex flex-wrap items-end gap-3">
          <div className="min-w-[200px] flex-1">
            <TextInput id="audit-search" label="Search" value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
          <div className="w-44 space-y-1.5">
            <Label className="text-fg-white">User</Label>
            <select
              className="w-full rounded-md border border-bg-modal bg-bg-card px-3 py-2 text-sm text-fg-white"
              value={userId}
              onChange={(e) => {
                setUserId(e.target.value);
                setPage(1);
              }}
            >
              <option value="all">All Users</option>
              {staffOptions.map((s) => (
                <option key={s.id} value={String(s.id)}>
                  {s.name}
                </option>
              ))}
            </select>
          </div>
          <div className="w-48 space-y-1.5">
            <Label className="text-fg-white">Action Type</Label>
            <select
              className="w-full rounded-md border border-bg-modal bg-bg-card px-3 py-2 text-sm text-fg-white"
              value={category}
              onChange={(e) => {
                setCategory(e.target.value);
                setPage(1);
              }}
            >
              {CATEGORIES.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
            </select>
          </div>
          <div className="w-44 space-y-1.5">
            <Label className="text-fg-white">Date Range</Label>
            <select
              className="w-full rounded-md border border-bg-modal bg-bg-card px-3 py-2 text-sm text-fg-white"
              value={datePreset}
              onChange={(e) => {
                setDatePreset(e.target.value as Preset);
                setPage(1);
              }}
            >
              {DATE_PRESETS.map((p) => (
                <option key={p.value} value={p.value}>
                  {p.label}
                </option>
              ))}
            </select>
          </div>
          {datePreset === "CUSTOM" ? (
            <>
              <div className="w-40 space-y-1.5">
                <Label className="text-fg-white">From</Label>
                <input
                  type="date"
                  className="w-full rounded-md border border-bg-modal bg-bg-card px-3 py-2 text-sm text-fg-white"
                  value={customFrom}
                  onChange={(e) => {
                    setCustomFrom(e.target.value);
                    setPage(1);
                  }}
                />
              </div>
              <div className="w-40 space-y-1.5">
                <Label className="text-fg-white">To</Label>
                <input
                  type="date"
                  className="w-full rounded-md border border-bg-modal bg-bg-card px-3 py-2 text-sm text-fg-white"
                  value={customTo}
                  onChange={(e) => {
                    setCustomTo(e.target.value);
                    setPage(1);
                  }}
                />
              </div>
            </>
          ) : null}
          <Button type="button" variant="secondary" onClick={clearFilters}>
            Clear Filters
          </Button>
        </div>

        {dateRange.from && dateRange.to ? (
          <p className="text-sm text-fg-muted">
            {dateRange.from === dateRange.to ? (
              <>
                Showing logs for{" "}
                <span className="font-medium text-fg-white">{formatYmdLong(dateRange.from)}</span> only.
              </>
            ) : (
              <>
                Showing logs from{" "}
                <span className="font-medium text-fg-white">{formatYmdLong(dateRange.from)}</span>
                {" to "}
                <span className="font-medium text-fg-white">{formatYmdLong(dateRange.to)}</span>
                {datePreset !== "CUSTOM" ? (
                  <span className="text-fg-muted"> ({DATE_PRESETS.find((p) => p.value === datePreset)?.label})</span>
                ) : null}
                .
              </>
            )}
          </p>
        ) : datePreset === "CUSTOM" ? (
          <p className="text-sm text-fg-yellow">Choose both start and end dates to load logs.</p>
        ) : null}

        {loading ? (
          <div className="h-40 animate-pulse rounded-lg bg-bg-modal" />
        ) : globalTotal === 0 ? (
          <div className="flex flex-col items-center justify-center py-16 text-center">
            <FileSearch className="h-12 w-12 text-fg-muted opacity-50" />
            <p className="mt-3 text-sm text-fg-muted">No activity recorded yet.</p>
          </div>
        ) : logs.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-12 text-center">
            <p className="text-sm text-fg-muted">No logs match the selected filters. Try adjusting your search or filters.</p>
            <Button type="button" className="mt-4" variant="secondary" onClick={clearFilters}>
              Clear Filters
            </Button>
          </div>
        ) : (
          <>
            <div className="overflow-x-auto rounded-lg border border-bg-modal">
              <table className="w-full min-w-[720px] text-left text-sm">
                <thead className="border-b border-bg-modal bg-bg-card">
                  <tr>
                    <th className="px-3 py-2 font-medium text-fg-muted">Timestamp</th>
                    <th className="px-3 py-2 font-medium text-fg-muted">User</th>
                    <th className="px-3 py-2 font-medium text-fg-muted">Action</th>
                    <th className="px-3 py-2 font-medium text-fg-muted">Entity</th>
                    <th className="px-3 py-2 font-medium text-fg-muted">Changes</th>
                  </tr>
                </thead>
                <tbody>
                  {logs.map((row) => (
                    <tr key={row.id} className="border-b border-bg-modal/60 last:border-0">
                      <td className="px-3 py-2 text-fg-muted">{formatTs(row.createdAt, timezone)}</td>
                      <td className="px-3 py-2">
                        {row.userId == null || !row.userName ? (
                          <Badge className="bg-fg-blue/20 text-fg-blue">System</Badge>
                        ) : (
                          <span className="text-fg-white">{row.userName}</span>
                        )}
                      </td>
                      <td className="px-3 py-2 text-fg-white">{formatAuditAction(row.action)}</td>
                      <td className="px-3 py-2 text-fg-muted">{formatEntity(row.entityType, row.entityId)}</td>
                      <td className="px-3 py-2">
                        {hasChanges(row) ? (
                          <Button type="button" variant="ghost" size="sm" onClick={() => setDetail(row)}>
                            View Changes
                          </Button>
                        ) : (
                          <span className="text-fg-muted">—</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-sm text-fg-muted">
                Page {page} of {totalPages} · {total} entries
              </p>
              <div className="flex gap-2">
                <Button
                  type="button"
                  variant="secondary"
                  disabled={page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                >
                  Previous
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  disabled={page >= totalPages}
                  onClick={() => setPage((p) => p + 1)}
                >
                  Next
                </Button>
              </div>
            </div>
          </>
        )}
      </div>

      <Dialog.Root
        open={detail !== null}
        onOpenChange={(o) => {
          if (!o) {
            setDetail(null);
          }
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-[70] bg-bg-modal/60" />
          <Dialog.Content className="fixed left-1/2 top-1/2 z-[80] max-h-[85vh] w-full max-w-4xl -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-lg border border-bg-modal bg-bg-modal p-6 shadow-xl focus:outline-none">
            <Dialog.Title className="text-lg font-semibold text-fg-white">Change details</Dialog.Title>
            {detail ? (
              <p className="mt-1 text-sm text-fg-muted">
                <span className="text-fg-white">Timestamp:</span> {formatTs(detail.createdAt, timezone)}
              </p>
            ) : null}
            {detail ? (
              <div className="mt-4 grid gap-4 md:grid-cols-2">
                {(() => {
                  const oldO = parseJsonObj(detail.oldValue);
                  const newO = parseJsonObj(detail.newValue);
                  const keys = diffKeys(oldO, newO);
                  if (keys.length === 0) {
                    return <p className="text-sm text-fg-muted">No field-level diff available.</p>;
                  }
                  return keys.map((k) => (
                    <div key={k} className="contents">
                      <div className="rounded-md border border-fg-red/30 bg-fg-red/5 p-3">
                        <p className="text-xs font-medium uppercase text-fg-red">Before · {k}</p>
                        <pre className="mt-1 whitespace-pre-wrap break-all text-xs text-fg-muted">
                          {oldO && k in oldO ? JSON.stringify(oldO[k], null, 2) : "—"}
                        </pre>
                      </div>
                      <div className="rounded-md border border-fg-green/30 bg-fg-green/5 p-3">
                        <p className="text-xs font-medium uppercase text-fg-green">After · {k}</p>
                        <pre className="mt-1 whitespace-pre-wrap break-all text-xs text-fg-muted">
                          {newO && k in newO ? JSON.stringify(newO[k], null, 2) : "—"}
                        </pre>
                      </div>
                    </div>
                  ));
                })()}
              </div>
            ) : null}
            <div className="mt-6 flex justify-end">
              <Button type="button" onClick={() => setDetail(null)}>
                Close
              </Button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </SettingsSectionShell>
  );
};
