import { useCallback, useEffect, useMemo, useState } from "react";
import { CheckCircle2, Loader2, X } from "lucide-react";
import { Badge } from "@renderer/components/ui/badge";
import { Button } from "@renderer/components/ui/button";
import { SettingsSectionShell } from "@renderer/pages/settings/SettingsSectionShell";
import { apiGet, apiPost, getApiErrorMessage } from "@renderer/lib/api";
import { useToast } from "@renderer/hooks/useToast";
import { useAuthStore } from "@renderer/stores/auth-store";
import { subscribeRealtimeEvent } from "@renderer/lib/realtime";
import { cn } from "@renderer/lib/utils";

type Status = "PRESENT" | "ABSENT" | "HALF_DAY" | "LEAVE" | null;

interface StaffItem {
  user_id: number;
  name: string;
  role_name: string;
  shift: string | null;
  status: Status;
  marked_by: number | null;
}

interface TodayResponse {
  date: string;
  items: StaffItem[];
  summary: { present: number; total: number };
}

const STATUS_TINT: Record<Exclude<Status, null>, { bg: string; ring: string; badge: string; letter: string; title: string }> = {
  PRESENT: {
    bg: "bg-[#7ED99F]/15",
    ring: "ring-1 ring-[#7ED99F]/60",
    badge: "bg-[#7ED99F] text-black",
    letter: "P",
    title: "Present",
  },
  ABSENT: {
    bg: "bg-[#F07070]/15",
    ring: "ring-1 ring-[#F07070]/60",
    badge: "bg-[#F07070] text-black",
    letter: "A",
    title: "Absent",
  },
  HALF_DAY: {
    bg: "bg-[#F0D080]/15",
    ring: "ring-1 ring-[#F0D080]/60",
    badge: "bg-[#F0D080] text-black",
    letter: "H",
    title: "Half Day",
  },
  // LEAVE rows are filtered out by the API; this entry is here only to keep the type complete.
  LEAVE: { bg: "", ring: "", badge: "", letter: "L", title: "Leave" },
};

const fmtFullDate = (iso: string): string => {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
};

const roleBadge = (role: string): string => {
  if (role === "Admin") return "border border-accent/50 bg-accent/15 text-accent";
  if (role === "Manager") return "border border-fg-yellow/40 bg-fg-yellow/15 text-fg-yellow";
  if (role === "Cashier") return "border border-fg-blue/40 bg-fg-blue/15 text-fg-blue";
  if (role === "Waiter") return "border border-fg-green/40 bg-fg-green/15 text-fg-green";
  if (role === "Kitchen Staff") return "border border-fg-yellow/40 bg-fg-yellow/15 text-fg-yellow";
  return "border border-bg-modal bg-bg-modal/50 text-fg-muted";
};

export const MarkAttendanceSection = (): JSX.Element => {
  const token = useAuthStore((s) => s.token);
  const { showError } = useToast();

  const [data, setData] = useState<TodayResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [popoverFor, setPopoverFor] = useState<number | null>(null);

  const load = useCallback(async (): Promise<void> => {
    if (!token) return;
    setLoading(true);
    try {
      const d = await apiGet<TodayResponse>("/api/attendance/today", token);
      // Admin accounts are not part of the daily roll-call; filter them out and
      // recompute the present/total summary so the header text stays accurate.
      const filteredItems = d.items.filter((it) => it.role_name !== "Admin");
      const present = filteredItems.filter((it) => it.status === "PRESENT").length;
      setData({ ...d, items: filteredItems, summary: { present, total: filteredItems.length } });
    } catch (e) {
      showError(getApiErrorMessage(e, "Could not load attendance for today."));
    } finally {
      setLoading(false);
    }
  }, [token, showError]);

  useEffect(() => {
    void load();
  }, [load]);

  // Real-time updates: another device marking attendance updates our cards.
  useEffect(() => {
    const todayStr = data?.date;
    const off = subscribeRealtimeEvent("ATTENDANCE_MARKED", (raw) => {
      const o = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
      const date = typeof o.date === "string" ? o.date : "";
      if (!todayStr || date !== todayStr) return;
      const userIdRaw = o.user_id ?? o.userId;
      const userId = typeof userIdRaw === "number" ? userIdRaw : Number.parseInt(String(userIdRaw ?? ""), 10);
      const status = (typeof o.status === "string" ? o.status : null) as Status;
      if (!Number.isFinite(userId)) return;
      setData((prev) => {
        if (!prev) return prev;
        const items = prev.items.map((it) => (it.user_id === userId ? { ...it, status } : it));
        // If the status moved to LEAVE, drop the row entirely (matches the GET filter).
        const filtered = items.filter((it) => it.status !== "LEAVE");
        const present = filtered.filter((it) => it.status === "PRESENT").length;
        return { ...prev, items: filtered, summary: { present, total: filtered.length } };
      });
    });
    return off;
  }, [data?.date]);

  // Click-outside closes the popover.
  useEffect(() => {
    if (popoverFor == null) return;
    const handler = (e: MouseEvent): void => {
      const t = e.target as HTMLElement;
      if (t.closest("[data-mark-popover]") || t.closest("[data-mark-card]")) return;
      setPopoverFor(null);
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [popoverFor]);

  const updateStatus = async (userId: number, status: "PRESENT" | "HALF_DAY" | "ABSENT"): Promise<void> => {
    if (!token || !data) return;
    try {
      await apiPost(
        "/api/attendance",
        { user_id: userId, date: data.date, status },
        token
      );
      // Optimistic local update; the realtime event will reaffirm it.
      setData((prev) => {
        if (!prev) return prev;
        const items = prev.items.map((it) => (it.user_id === userId ? { ...it, status } : it));
        const present = items.filter((it) => it.status === "PRESENT").length;
        return { ...prev, items, summary: { present, total: items.length } };
      });
      setPopoverFor(null);
    } catch (e) {
      showError(getApiErrorMessage(e, "Could not save attendance."));
    }
  };

  const handleCardClick = (item: StaffItem): void => {
    if (item.status == null) {
      // Fast path: tap once to mark Present.
      void updateStatus(item.user_id, "PRESENT");
      return;
    }
    // Already marked — open popover for correction.
    setPopoverFor((cur) => (cur === item.user_id ? null : item.user_id));
  };

  const todayLabel = useMemo(() => fmtFullDate(data?.date ?? ""), [data?.date]);

  return (
    <SettingsSectionShell
      title="Mark Attendance"
      description="Daily roll call. Tap each staff card who showed up today."
    >
      <div className="rounded-xl border border-bg-modal bg-bg-card p-5">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <p className="text-2xl font-semibold text-fg-white">{todayLabel || "—"}</p>
            <p className="mt-1 text-sm text-fg-muted">
              {data ? `${data.summary.present} of ${data.summary.total} staff marked present today.` : ""}
            </p>
          </div>
          <Button variant="secondary" size="sm" onClick={() => void load()} disabled={loading}>
            {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : "Refresh"}
          </Button>
        </div>

        {loading && !data ? (
          <div className="mt-6 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {Array.from({ length: 6 }).map((_, i) => (
              <div key={i} className="h-24 animate-pulse rounded-lg bg-bg-modal" />
            ))}
          </div>
        ) : data && data.items.length === 0 ? (
          <p className="mt-6 text-fg-muted">No active staff to mark today.</p>
        ) : (
          <ul className="mt-6 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {data?.items.map((item) => {
              const tint = item.status && item.status !== "LEAVE" ? STATUS_TINT[item.status] : null;
              const open = popoverFor === item.user_id;
              return (
                <li key={item.user_id} className="relative">
                  <button
                    type="button"
                    data-mark-card="1"
                    onClick={() => handleCardClick(item)}
                    className={cn(
                      "flex w-full flex-col items-start gap-2 rounded-lg border border-bg-modal px-4 py-4 text-left transition-colors",
                      tint ? `${tint.bg} ${tint.ring}` : "bg-bg-card hover:border-fg-white/20",
                    )}
                    title={tint ? `Marked ${tint.title}` : "Tap to mark Present"}
                  >
                    <div className="flex w-full items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="truncate text-base font-semibold text-fg-white">{item.name}</p>
                        <Badge className={cn("mt-1", roleBadge(item.role_name))}>{item.role_name}</Badge>
                      </div>
                      {tint ? (
                        <span
                          className={cn(
                            "flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-sm font-bold",
                            tint.badge
                          )}
                        >
                          {item.status === "PRESENT" ? <CheckCircle2 className="h-4 w-4" /> : tint.letter}
                        </span>
                      ) : null}
                    </div>
                  </button>
                  {open ? (
                    <div
                      data-mark-popover="1"
                      className="absolute left-1/2 top-full z-30 mt-2 flex min-w-[220px] -translate-x-1/2 flex-col gap-2 rounded-lg border border-bg-modal bg-bg-card p-3 shadow-xl"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <p className="text-xs text-fg-muted">Change {item.name}'s status</p>
                      <Button
                        size="sm"
                        className={cn(
                          "justify-start text-black hover:brightness-110",
                          item.status === "PRESENT" ? "bg-[#7ED99F]/80" : "bg-[#7ED99F]"
                        )}
                        onClick={() => void updateStatus(item.user_id, "PRESENT")}
                      >
                        Keep as Present
                      </Button>
                      <Button
                        size="sm"
                        className="justify-start bg-[#F0D080] text-black hover:brightness-110"
                        onClick={() => void updateStatus(item.user_id, "HALF_DAY")}
                      >
                        Change to Half Day
                      </Button>
                      <Button
                        size="sm"
                        className="justify-start bg-[#F07070] text-black hover:brightness-110"
                        onClick={() => void updateStatus(item.user_id, "ABSENT")}
                      >
                        Change to Absent
                      </Button>
                      <Button
                        size="sm"
                        variant="secondary"
                        className="justify-start"
                        onClick={() => setPopoverFor(null)}
                      >
                        <X className="mr-1 h-4 w-4" /> Cancel
                      </Button>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </SettingsSectionShell>
  );
};
