import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Eye, EyeOff, KeyRound, Loader2, Lock, LogOut } from "lucide-react";
import { useNavigate, useSearchParams } from "react-router-dom";
import * as Dialog from "@radix-ui/react-dialog";
import { SetPinModal } from "@renderer/components/auth/SetPinModal";
import { ApiError, apiGet, apiPost, apiPut } from "@renderer/lib/api";
import { subscribeRealtimeEvent } from "@renderer/lib/realtime";
import { Avatar, AvatarFallback } from "@renderer/components/ui/avatar";
import { Badge } from "@renderer/components/ui/badge";
import { Button } from "@renderer/components/ui/button";
import { Input } from "@renderer/components/ui/input";
import { Label } from "@renderer/components/ui/label";
import { DatePicker } from "@renderer/components/ui/date-picker";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@renderer/components/ui/tabs";
import { AUTH_TOKEN_STORAGE_KEY } from "@shared/constants";
import { useAuthStore } from "@renderer/stores/auth-store";
import { useUIStore } from "@renderer/stores/ui-store";
import { setLastSeenWarningId } from "@renderer/lib/warnings-seen";

type AttendanceStatus = "PRESENT" | "ABSENT" | "HALF_DAY" | "LEAVE";
type LeaveType = "FULL_DAY" | "HALF_DAY";
type LeaveStatus = "PENDING" | "APPROVED" | "REJECTED";

type AttendanceRow = {
  date: string;
  status: AttendanceStatus;
  notes?: string | null;
  marked_by_name?: string | null;
};
type MonthLeaveItem = {
  id: number;
  date: string;
  leave_type: LeaveType;
  status: LeaveStatus;
};
type LeaveRow = {
  id: number;
  date: string;
  leaveType: LeaveType;
  status: LeaveStatus;
  reason?: string | null;
  reviewedAt?: string | null;
  reviewedByName?: string | null;
};
type WarningRow = {
  id: number;
  severity: "LOW" | "MEDIUM" | "HIGH";
  message: string;
  issuerName: string;
  createdAt: string;
};
type PendingLeaveRow = {
  id: number;
  userId: number;
  userName: string;
  date: string;
  leaveType: LeaveType;
  reason: string | null;
  createdAt: string;
};

const monthStart = (d: Date): Date => new Date(d.getFullYear(), d.getMonth(), 1);
const monthKey = (d: Date): string => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
const dayKey = (d: Date): string => `${monthKey(d)}-${String(d.getDate()).padStart(2, "0")}`;
const fmtDateShort = (iso: string): string => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${String(d.getDate()).padStart(2, "0")} ${d.toLocaleString("default", { month: "short" })} ${d.getFullYear()}`;
};
const fmtDateTime = (iso: string): string => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${fmtDateShort(iso)} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};
const shiftLabel = (shift: string | null | undefined): string => {
  switch (shift) {
    case "MORNING":
      return "Morning";
    case "AFTERNOON":
      return "Afternoon";
    case "EVENING":
      return "Evening";
    case "NIGHT":
      return "Night";
    case "FULL_DAY":
      return "Full Day";
    case "SPLIT_SHIFT":
      return "Split Shift";
    default:
      return "Not assigned";
  }
};

const STATUS_PILL: Record<AttendanceStatus, { cls: string; letter: string; title: string }> = {
  PRESENT: { cls: "bg-[#7ED99F] text-black", letter: "P", title: "Present" },
  ABSENT: { cls: "bg-[#F07070] text-black", letter: "A", title: "Absent" },
  HALF_DAY: { cls: "bg-[#F0D080] text-black", letter: "H", title: "Half Day" },
  LEAVE: { cls: "bg-[#7EC8E3] text-black", letter: "L", title: "Leave" },
};

export const ProfilePage = (): JSX.Element => {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const token = useAuthStore((s) => s.token);
  const user = useAuthStore((s) => s.user);
  const branchName = useAuthStore((s) => s.branchName);
  const logout = useAuthStore((s) => s.logout);
  const addToast = useUIStore((s) => s.addToast);
  const setHasUnseenWarnings = useUIStore((s) => s.setHasUnseenWarnings);

  const [pinModalOpen, setPinModalOpen] = useState(false);
  const isAdmin = user?.roleName === "Admin";
  const canManageLeave = useAuthStore((s) => s.hasPermission("CAN_MANAGE_LEAVE_REQUESTS"));
  const warningsSectionRef = useRef<HTMLElement | null>(null);

  const [currentMonth, setCurrentMonth] = useState<Date>(() => monthStart(new Date()));
  const [attendanceRows, setAttendanceRows] = useState<AttendanceRow[]>([]);
  const [monthLeaves, setMonthLeaves] = useState<MonthLeaveItem[]>([]);
  const [leaveRows, setLeaveRows] = useState<LeaveRow[]>([]);
  const [leavePage, setLeavePage] = useState(1);
  const [warnings, setWarnings] = useState<WarningRow[]>([]);
  const [shift, setShift] = useState<string | null>(null);

  // Pending team-wide leave requests, visible only to managers/admins with the
  // CAN_MANAGE_LEAVE_REQUESTS permission. They can approve or reject directly
  // from the Profile page so they don't have to walk to Staff and Roles.
  const [pendingLeaves, setPendingLeaves] = useState<PendingLeaveRow[]>([]);
  const [pendingLeavesLoading, setPendingLeavesLoading] = useState(false);
  const [decidingLeaveId, setDecidingLeaveId] = useState<number | null>(null);

  // Leave form
  const [leaveDate, setLeaveDate] = useState<string>("");
  const [leaveType, setLeaveType] = useState<LeaveType>("FULL_DAY");
  const [leaveReason, setLeaveReason] = useState<string>("");
  const [leaveSubmitting, setLeaveSubmitting] = useState(false);

  const [salaryOpen, setSalaryOpen] = useState(false);
  const [verifyTab, setVerifyTab] = useState<"password" | "pin">("password");
  const [verifyPassword, setVerifyPassword] = useState("");
  const [verifyPin, setVerifyPin] = useState("");
  const [salaryRevealed, setSalaryRevealed] = useState(false);
  const [salaryPaise, setSalaryPaise] = useState<number | null>(null);
  const [revealSeconds, setRevealSeconds] = useState(30);
  const [verifyBusy, setVerifyBusy] = useState(false);
  const [verifyErr, setVerifyErr] = useState<string | null>(null);

  useEffect(() => {
    const tabParam = searchParams.get("tab");
    if (tabParam === "warnings") {
      // Anchor scroll to the warnings section
      setTimeout(() => {
        document.getElementById("profile-warnings")?.scrollIntoView({ behavior: "smooth", block: "start" });
      }, 80);
      setSearchParams({}, { replace: true });
    }
  }, [searchParams, setSearchParams]);

  // The sidebar profile card paints a red border whenever the user has an
  // unseen warning. The intent ("until the user clicks on the profile") is
  // satisfied by clearing the in-session flag as soon as Profile mounts.
  useEffect(() => {
    if (isAdmin) return;
    setHasUnseenWarnings(false);
  }, [isAdmin, setHasUnseenWarnings]);

  // Persist the "seen" state across reloads once the user actually scrolls
  // down to the Warnings section — at that point we know they've reviewed
  // the latest warning ids.
  useEffect(() => {
    if (isAdmin || !user || warnings.length === 0) return;
    const target = warningsSectionRef.current;
    if (!target || typeof IntersectionObserver === "undefined") return;
    const maxId = warnings.reduce((acc, w) => (typeof w.id === "number" && w.id > acc ? w.id : acc), 0);
    if (!Number.isFinite(maxId) || maxId <= 0) return;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            setLastSeenWarningId(user.id, maxId);
            setHasUnseenWarnings(false);
            observer.disconnect();
            break;
          }
        }
      },
      { threshold: 0.25 }
    );
    observer.observe(target);
    return () => observer.disconnect();
  }, [isAdmin, user, warnings, setHasUnseenWarnings]);

  useEffect(() => {
    if (!token || !user || isAdmin) return;
    void apiGet<{ staff: Array<{ id: number; shift?: string | null }> } | Array<{ id: number; shift?: string | null }>>(
      `/api/staff`,
      token
    )
      .then((d) => {
        const list = Array.isArray(d) ? d : d.staff;
        setShift((list?.find((s) => s.id === user.id) as { shift?: string | null } | undefined)?.shift ?? null);
      })
      .catch(() => {});
  }, [token, user?.id, isAdmin]);

  useEffect(() => {
    if (!token || !user || isAdmin) return;
    void apiGet<{ attendance: AttendanceRow[]; leave_requests: MonthLeaveItem[] }>(
      `/api/attendance/my?month=${monthKey(currentMonth)}`,
      token
    )
      .then((d) => {
        setAttendanceRows(Array.isArray(d?.attendance) ? d.attendance : []);
        setMonthLeaves(Array.isArray(d?.leave_requests) ? d.leave_requests : []);
      })
      .catch(() => {
        setAttendanceRows([]);
        setMonthLeaves([]);
      });
  }, [token, user?.id, currentMonth, isAdmin]);

  useEffect(() => {
    if (!token || !user || isAdmin) return;
    void apiGet<LeaveRow[]>(`/api/leave-requests/my?page=${leavePage}&limit=10`, token)
      .then((d) => setLeaveRows(Array.isArray(d) ? d : []))
      .catch(() => setLeaveRows([]));
  }, [token, user?.id, leavePage, isAdmin]);

  useEffect(() => {
    if (!token || !user || isAdmin) return;
    void apiGet<WarningRow[]>(`/api/warnings`, token)
      .then((d) => setWarnings(Array.isArray(d) ? d : []))
      .catch(() => setWarnings([]));
  }, [token, user?.id, isAdmin]);

  // Fetch the branch-wide pending leave queue for managers/admins.
  const loadPendingLeaves = useMemo(
    () => async (): Promise<void> => {
      if (!token || !canManageLeave) {
        setPendingLeaves([]);
        return;
      }
      setPendingLeavesLoading(true);
      try {
        const rows = await apiGet<PendingLeaveRow[]>("/api/leave-requests/pending", token);
        setPendingLeaves(Array.isArray(rows) ? rows : []);
      } catch {
        setPendingLeaves([]);
      } finally {
        setPendingLeavesLoading(false);
      }
    },
    [token, canManageLeave]
  );

  useEffect(() => {
    void loadPendingLeaves();
  }, [loadPendingLeaves]);

  // Refresh the queue when other devices submit / decide leaves so this page
  // stays in sync without the user having to manually reload.
  useEffect(() => {
    if (!canManageLeave) return undefined;
    const offRequested = subscribeRealtimeEvent("LEAVE_REQUESTED", () => {
      void loadPendingLeaves();
    });
    const offDecided = subscribeRealtimeEvent("LEAVE_REQUEST_DECIDED", () => {
      void loadPendingLeaves();
    });
    return () => {
      offRequested();
      offDecided();
    };
  }, [canManageLeave, loadPendingLeaves]);

  useEffect(() => {
    if (!salaryRevealed) return;
    if (revealSeconds <= 0) {
      setSalaryRevealed(false);
      setSalaryPaise(null);
      return;
    }
    const t = window.setTimeout(() => setRevealSeconds((s) => s - 1), 1000);
    return () => window.clearTimeout(t);
  }, [salaryRevealed, revealSeconds]);

  // Calendar grid (Mon-first)
  const monthCells = useMemo(() => {
    const y = currentMonth.getFullYear();
    const m = currentMonth.getMonth();
    const total = new Date(y, m + 1, 0).getDate();
    const first = new Date(y, m, 1).getDay();
    const monStart = (first + 6) % 7;
    const cells: Array<Date | null> = [];
    for (let i = 0; i < monStart; i++) cells.push(null);
    for (let i = 1; i <= total; i++) cells.push(new Date(y, m, i));
    while (cells.length % 7 !== 0) cells.push(null);
    return cells;
  }, [currentMonth]);

  const attendanceMap = useMemo(() => new Map(attendanceRows.map((r) => [r.date, r])), [attendanceRows]);
  const pendingLeaveMap = useMemo(() => {
    const m = new Map<string, MonthLeaveItem>();
    for (const l of monthLeaves) {
      if (l.status === "PENDING") m.set(l.date, l);
    }
    return m;
  }, [monthLeaves]);
  const attendanceSummary = useMemo(() => {
    const base = { PRESENT: 0, ABSENT: 0, HALF_DAY: 0, LEAVE: 0 };
    for (const r of attendanceRows) base[r.status] += 1;
    return base;
  }, [attendanceRows]);

  const todayKey = dayKey(new Date());

  const logoutNow = (): void => {
    const t = localStorage.getItem(AUTH_TOKEN_STORAGE_KEY);
    if (t) void apiPost("/api/auth/logout", {}, t);
    logout();
    navigate("/login", { replace: true });
  };

  const submitLeave = async (e: React.FormEvent<HTMLFormElement>): Promise<void> => {
    e.preventDefault();
    if (!token || !leaveDate) return;
    setLeaveSubmitting(true);
    try {
      await apiPost(
        "/api/leave-requests",
        { date: leaveDate, leave_type: leaveType, reason: leaveReason.trim() || undefined },
        token
      );
      addToast("success", "Leave request submitted. Awaiting approval.");
      setLeaveDate("");
      setLeaveType("FULL_DAY");
      setLeaveReason("");
      const d = await apiGet<LeaveRow[]>(`/api/leave-requests/my?page=1&limit=10`, token);
      setLeaveRows(Array.isArray(d) ? d : []);
      setLeavePage(1);
      // Refresh the calendar leave indicators (so the dashed border shows up on the requested date).
      try {
        const monthData = await apiGet<{ attendance: AttendanceRow[]; leave_requests: MonthLeaveItem[] }>(
          `/api/attendance/my?month=${monthKey(currentMonth)}`,
          token
        );
        setAttendanceRows(Array.isArray(monthData?.attendance) ? monthData.attendance : []);
        setMonthLeaves(Array.isArray(monthData?.leave_requests) ? monthData.leave_requests : []);
      } catch {
        /* ignore */
      }
    } catch (err) {
      addToast("error", err instanceof ApiError ? err.message : "Could not submit leave request.");
    } finally {
      setLeaveSubmitting(false);
    }
  };

  const decidePendingLeave = async (id: number, action: "approve" | "reject"): Promise<void> => {
    if (!token || !canManageLeave) return;
    setDecidingLeaveId(id);
    try {
      await apiPut(`/api/leave-requests/${id}/${action}`, {}, token);
      setPendingLeaves((prev) => prev.filter((r) => r.id !== id));
      addToast("success", action === "approve" ? "Leave approved." : "Leave rejected.");
    } catch (err) {
      addToast(
        "error",
        err instanceof ApiError ? err.message : "Could not update leave request."
      );
    } finally {
      setDecidingLeaveId(null);
    }
  };

  const revealSalary = async (): Promise<void> => {
    if (!token || !user) return;
    setVerifyBusy(true);
    setVerifyErr(null);
    try {
      if (verifyTab === "password") {
        await apiPost("/api/auth/verify-password", { password: verifyPassword }, token);
      } else {
        const r = await apiPost<{ success: boolean; code?: string }>("/api/auth/verify-pin", { pin: verifyPin }, token);
        if (!r.success && r.code === "NO_PIN_CONFIGURED") {
          setVerifyErr("No PIN configured for your account. Please use password verification.");
          setVerifyBusy(false);
          return;
        }
      }
      const row = await apiGet<{ salary: number }>(`/api/staff/${user.id}/salary`, token);
      setSalaryPaise(row.salary);
      setSalaryRevealed(true);
      setRevealSeconds(30);
      setSalaryOpen(false);
      setVerifyPassword("");
      setVerifyPin("");
    } catch (err) {
      setVerifyErr(err instanceof ApiError ? err.message : "Verification failed.");
    } finally {
      setVerifyBusy(false);
    }
  };

  const canGoNextMonth = monthKey(currentMonth) < monthKey(monthStart(new Date()));
  const canGoPrevMonth = (() => {
    const d = monthStart(new Date());
    d.setMonth(d.getMonth() - 12);
    return monthKey(currentMonth) > monthKey(d);
  })();

  const initial = user?.name?.trim()?.[0]?.toUpperCase() ?? "?";

  return (
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain">
      <div className="mx-auto w-full max-w-4xl px-1 pb-12">
        <h1 className="mb-6 text-2xl font-semibold text-fg-yellow">Profile</h1>
        <div className="space-y-6">
        {/* Profile summary — the previous Basic / Account tab split has been
            collapsed into a single inline card. Account actions (Set PIN,
            Log out) live at the very bottom of the page. */}
        <div className="rounded-xl border border-bg-modal bg-bg-card p-6">
          <div className="mb-4 flex items-center gap-4">
            <Avatar className="h-16 w-16 border border-bg-modal">
              <AvatarFallback className="bg-accent text-lg font-semibold text-fg-white">{initial}</AvatarFallback>
            </Avatar>
            <div>
              <p className="text-lg font-semibold text-fg-white">{user?.name ?? "—"}</p>
              <p className="text-sm text-fg-muted">@{user?.username ?? "—"}</p>
            </div>
          </div>

          <div className="space-y-3">
            <div>
              <Label>Role</Label>
              <p className="text-fg-white">{user?.roleName ?? "—"}</p>
            </div>
            <div>
              <Label>Branch Name</Label>
              <p className="text-fg-white">{branchName ?? "—"}</p>
            </div>
            {!isAdmin ? (
              <div>
                <Label>Shift</Label>
                <p className={shift ? "text-fg-white" : "text-fg-muted"}>{shiftLabel(shift)}</p>
              </div>
            ) : null}
            {!isAdmin ? (
              <div className="flex items-center gap-2">
                <div>
                  <Label>Salary</Label>
                  <p className="text-fg-white">
                    {salaryRevealed && salaryPaise != null
                      ? `₹ ${Math.round(salaryPaise / 100).toLocaleString("en-IN")}`
                      : "₹ ****"}
                  </p>
                  {salaryRevealed ? <p className="text-xs text-fg-muted">Hiding in {revealSeconds}s</p> : null}
                </div>
                {salaryRevealed ? (
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      setSalaryRevealed(false);
                      setSalaryPaise(null);
                    }}
                  >
                    <Lock className="h-4 w-4" />
                  </Button>
                ) : (
                  <Button type="button" variant="secondary" size="sm" onClick={() => setSalaryOpen(true)}>
                    <Eye className="h-4 w-4" />
                  </Button>
                )}
              </div>
            ) : null}
          </div>
        </div>

        {/* Attendance history (read-only) — hidden for Admin accounts. */}
        {!isAdmin ? (
        <section className="rounded-xl border border-bg-modal bg-bg-card p-6">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-lg font-semibold text-fg-white">Attendance History</h2>
            <div className="flex items-center gap-2">
              <Button
                size="sm"
                variant="secondary"
                onClick={() =>
                  canGoPrevMonth &&
                  setCurrentMonth((d) => new Date(d.getFullYear(), d.getMonth() - 1, 1))
                }
                disabled={!canGoPrevMonth}
              >
                <ChevronLeft className="h-4 w-4" />
              </Button>
              <span className="min-w-[140px] text-center font-medium text-fg-white">
                {currentMonth.toLocaleString("default", { month: "long", year: "numeric" })}
              </span>
              <Button
                size="sm"
                variant="secondary"
                onClick={() =>
                  canGoNextMonth &&
                  setCurrentMonth((d) => new Date(d.getFullYear(), d.getMonth() + 1, 1))
                }
                disabled={!canGoNextMonth}
              >
                <ChevronRight className="h-4 w-4" />
              </Button>
            </div>
          </div>

          <div className="grid grid-cols-7 gap-1 text-center text-xs text-fg-muted">
            {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => (
              <div key={d} className="py-1">
                {d}
              </div>
            ))}
          </div>
          <div className="grid grid-cols-7 gap-1">
            {monthCells.map((d, idx) => {
              if (!d) return <div key={`pad-${idx}`} className="h-10" />;
              const k = dayKey(d);
              const att = attendanceMap.get(k);
              const cfg = att ? STATUS_PILL[att.status] : null;
              const pendingLeave = pendingLeaveMap.get(k);
              const isFuture = k > todayKey;
              const titleText = att
                ? cfg?.title ?? att.status
                : pendingLeave
                  ? "Pending leave request — awaiting approval."
                  : isFuture
                    ? "Future"
                    : "Not marked";
              return (
                <div
                  key={k}
                  className={`flex h-10 flex-col items-center justify-center rounded text-xs ${
                    cfg ? cfg.cls : "bg-bg-page text-fg-muted"
                  } ${pendingLeave && !cfg ? "border-2 border-dashed border-[#7EC8E3]" : ""} ${isFuture ? "opacity-50" : ""}`}
                  title={titleText}
                >
                  <span className="font-medium">{d.getDate()}</span>
                  {cfg ? <span className="text-[10px] font-bold">{cfg.letter}</span> : null}
                  {!cfg && pendingLeave ? <span className="text-[9px] font-semibold text-[#7EC8E3]">!</span> : null}
                </div>
              );
            })}
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-3 text-xs text-fg-muted">
            <span className="inline-flex items-center gap-1">
              <span className="inline-block h-3 w-3 rounded bg-[#7ED99F]" /> Present
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="inline-block h-3 w-3 rounded bg-[#F0D080]" /> Half Day
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="inline-block h-3 w-3 rounded bg-[#F07070]" /> Absent
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="inline-block h-3 w-3 rounded bg-[#7EC8E3]" /> Leave
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="inline-block h-3 w-3 rounded border-2 border-dashed border-[#7EC8E3]" /> Pending leave
            </span>
          </div>

          <p className="mt-3 text-sm text-fg-muted">
            {currentMonth.toLocaleString("default", { month: "long", year: "numeric" })} —{" "}
            {attendanceSummary.PRESENT} Present · {attendanceSummary.ABSENT} Absent · {attendanceSummary.HALF_DAY}{" "}
            Half Day · {attendanceSummary.LEAVE} Leave.
          </p>

          {/* Read-only log table */}
          <div className="mt-4 max-h-[260px] overflow-y-auto rounded-lg border border-bg-modal">
            <table className="w-full text-sm">
              <thead className="sticky top-0 bg-bg-card text-fg-muted">
                <tr>
                  <th className="px-3 py-2 text-left">Date</th>
                  <th className="px-3 py-2 text-left">Status</th>
                  <th className="px-3 py-2 text-left">Marked By</th>
                  <th className="px-3 py-2 text-left">Note</th>
                </tr>
              </thead>
              <tbody>
                {attendanceRows.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="px-3 py-3 text-center text-fg-muted">
                      No attendance records for this month.
                    </td>
                  </tr>
                ) : (
                  [...attendanceRows]
                    .sort((a, b) => (a.date < b.date ? 1 : -1))
                    .map((r) => {
                      const cfg = STATUS_PILL[r.status];
                      return (
                        <tr key={r.date} className="border-t border-bg-modal">
                          <td className="px-3 py-2 text-fg-white">{fmtDateShort(r.date)}</td>
                          <td className="px-3 py-2">
                            <Badge className={cfg.cls}>{cfg.title}</Badge>
                          </td>
                          <td className="px-3 py-2 text-fg-muted">{r.marked_by_name ?? "—"}</td>
                          <td className="px-3 py-2 text-fg-muted">{r.notes ?? "—"}</td>
                        </tr>
                      );
                    })
                )}
              </tbody>
            </table>
          </div>
        </section>
        ) : null}

        {/* Leave Requests — hidden for Admin accounts. */}
        {!isAdmin ? (
        <section className="rounded-xl border border-bg-modal bg-bg-card p-6">
          <h2 className="mb-3 text-lg font-semibold text-fg-white">Leave Requests</h2>
          <form
            className="grid gap-3 rounded-lg border border-bg-modal p-4 md:grid-cols-4"
            onSubmit={(e) => void submitLeave(e)}
          >
            <DatePicker
              value={leaveDate}
              onChange={setLeaveDate}
              min={new Date().toISOString().slice(0, 10)}
              placeholder="Leave date"
            />
            <select
              value={leaveType}
              onChange={(e) => setLeaveType(e.target.value as LeaveType)}
              className="rounded-md border border-bg-modal bg-bg-card px-3 py-2 text-fg-white"
              required
            >
              <option value="FULL_DAY">Full Day</option>
              <option value="HALF_DAY">Half Day</option>
            </select>
            <textarea
              value={leaveReason}
              onChange={(e) => setLeaveReason(e.target.value)}
              placeholder="Reason (optional)"
              className="min-h-[42px] rounded-md border border-bg-modal bg-bg-card px-3 py-2 text-fg-white md:col-span-2"
            />
            <Button type="submit" className="md:col-span-4" disabled={leaveSubmitting || !leaveDate}>
              {leaveSubmitting ? "Submitting..." : "Submit Leave Request"}
            </Button>
          </form>
          {leaveRows.length === 0 ? (
            <p className="mt-4 text-fg-muted">No leave requests yet.</p>
          ) : (
            <div className="mt-4 space-y-2">
              {leaveRows.map((r) => (
                <div key={r.id} className="rounded border border-bg-modal p-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium text-fg-white">{fmtDateShort(r.date)}</span>
                    <Badge className="border border-fg-blue/40 bg-fg-blue/15 text-fg-blue">
                      {r.leaveType === "FULL_DAY" ? "Full Day" : "Half Day"}
                    </Badge>
                    <Badge
                      className={
                        r.status === "PENDING"
                          ? "border border-fg-yellow/40 bg-fg-yellow/15 text-fg-yellow"
                          : r.status === "APPROVED"
                            ? "border border-fg-green/40 bg-fg-green/15 text-fg-green"
                            : "border border-fg-red/40 bg-fg-red/15 text-fg-red"
                      }
                    >
                      {r.status}
                    </Badge>
                  </div>
                  {r.reason ? <p className="mt-1 text-sm text-fg-muted">{r.reason}</p> : null}
                  {r.status !== "PENDING" && r.reviewedAt ? (
                    <p className="text-xs text-fg-muted">
                      Reviewed{r.reviewedByName ? ` by ${r.reviewedByName}` : ""} on {fmtDateTime(r.reviewedAt)}
                    </p>
                  ) : null}
                </div>
              ))}
              <div className="flex items-center justify-end gap-2">
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => setLeavePage((p) => Math.max(1, p - 1))}
                  disabled={leavePage === 1}
                >
                  Prev
                </Button>
                <span className="text-sm text-fg-muted">Page {leavePage}</span>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => setLeavePage((p) => p + 1)}
                  disabled={leaveRows.length < 10}
                >
                  Next
                </Button>
              </div>
            </div>
          )}
        </section>
        ) : null}

        {/* Warnings — hidden for Admin accounts. */}
        {!isAdmin ? (
        <section
          id="profile-warnings"
          ref={warningsSectionRef}
          className="rounded-xl border border-bg-modal bg-bg-card p-6"
        >
          <h2 className="mb-3 text-lg font-semibold text-fg-white">Warnings</h2>
          {warnings.length === 0 ? (
            <p className="text-fg-muted">No warnings on record.</p>
          ) : (
            <div className="space-y-2">
              {warnings.map((w) => (
                <div key={w.id} className="rounded border border-bg-modal p-3">
                  <div className="mb-1 flex items-center gap-2">
                    <Badge
                      className={
                        w.severity === "LOW"
                          ? "bg-[#7EC8E3] text-black"
                          : w.severity === "MEDIUM"
                            ? "bg-[#F0D080] text-black"
                            : "bg-[#F07070] text-black"
                      }
                    >
                      {w.severity}
                    </Badge>
                    <span className="text-xs text-fg-muted">{fmtDateTime(w.createdAt)}</span>
                  </div>
                  <p className="text-fg-white">{w.message}</p>
                  <p className="text-xs text-fg-muted">Issued by {w.issuerName}</p>
                </div>
              ))}
            </div>
          )}
        </section>
        ) : null}

        {/* Pending Leave Requests — visible to anyone with the
            CAN_MANAGE_LEAVE_REQUESTS permission (Admin and Manager). Lets the
            reviewer approve or reject staff leave requests inline without
            leaving the Profile page. */}
        {canManageLeave ? (
          <section className="rounded-xl border border-bg-modal bg-bg-card p-6">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-lg font-semibold text-fg-white">Pending Leave Requests</h2>
              <Button
                size="sm"
                variant="secondary"
                onClick={() => void loadPendingLeaves()}
                disabled={pendingLeavesLoading}
              >
                {pendingLeavesLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : "Refresh"}
              </Button>
            </div>
            {pendingLeavesLoading && pendingLeaves.length === 0 ? (
              <div className="h-20 animate-pulse rounded-lg bg-bg-modal" />
            ) : pendingLeaves.length === 0 ? (
              <p className="text-fg-muted">No leave requests are awaiting review.</p>
            ) : (
              <div className="space-y-2">
                {pendingLeaves.map((r) => {
                  const busy = decidingLeaveId === r.id;
                  return (
                    <div
                      key={r.id}
                      className="flex flex-wrap items-center gap-3 rounded-lg border border-bg-modal bg-bg-card px-3 py-2"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-medium text-fg-white">{r.userName}</span>
                          <Badge className="border border-fg-blue/40 bg-fg-blue/15 text-fg-blue">
                            {r.leaveType === "FULL_DAY" ? "Full Day" : "Half Day"}
                          </Badge>
                          <span className="text-sm text-fg-muted">{fmtDateShort(r.date)}</span>
                        </div>
                        {r.reason ? (
                          <p className="mt-1 text-sm text-fg-muted">— {r.reason}</p>
                        ) : null}
                      </div>
                      <div className="ml-auto flex shrink-0 gap-2">
                        <Button
                          size="sm"
                          className="bg-[#7ED99F] text-black hover:brightness-110"
                          disabled={busy}
                          onClick={() => void decidePendingLeave(r.id, "approve")}
                        >
                          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : "Approve"}
                        </Button>
                        <Button
                          size="sm"
                          className="bg-[#F07070] text-black hover:brightness-110"
                          disabled={busy}
                          onClick={() => void decidePendingLeave(r.id, "reject")}
                        >
                          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : "Reject"}
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        ) : null}

        {/* Account actions — always rendered at the bottom of the page now
            that the Basic / Account tabs have been removed. */}
        <section className="rounded-xl border border-bg-modal bg-bg-card p-6">
          <h2 className="mb-3 text-lg font-semibold text-fg-white">Account</h2>
          <div className="flex flex-wrap gap-3">
            <Button type="button" variant="secondary" className="gap-2" onClick={() => setPinModalOpen(true)}>
              <KeyRound className="h-4 w-4" /> Set quick login PIN
            </Button>
            <Button
              type="button"
              variant="secondary"
              className="gap-2 border border-fg-red/40 text-fg-red hover:bg-fg-red/10"
              onClick={logoutNow}
            >
              <LogOut className="h-4 w-4" /> Log out
            </Button>
          </div>
        </section>
      </div>

      <Dialog.Root open={salaryOpen} onOpenChange={setSalaryOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-[90] bg-black/50" />
          <Dialog.Content className="fixed left-1/2 top-1/2 z-[100] w-full max-w-md -translate-x-1/2 -translate-y-1/2 rounded-lg border border-bg-modal bg-bg-card p-5">
            <Dialog.Title className="text-lg font-semibold text-fg-white">Verify identity to view salary</Dialog.Title>
            <Tabs value={verifyTab} onValueChange={(v) => setVerifyTab(v as "password" | "pin")} className="mt-3">
              <TabsList>
                <TabsTrigger value="password">Password</TabsTrigger>
                <TabsTrigger value="pin">PIN</TabsTrigger>
              </TabsList>
              <TabsContent value="password" className="mt-3">
                <Input
                  type="password"
                  value={verifyPassword}
                  onChange={(e) => setVerifyPassword(e.target.value)}
                  placeholder="Enter password"
                />
              </TabsContent>
              <TabsContent value="pin" className="mt-3">
                <Input
                  value={verifyPin}
                  onChange={(e) => setVerifyPin(e.target.value.replace(/\D/g, "").slice(0, 6))}
                  placeholder="Enter PIN"
                />
              </TabsContent>
            </Tabs>
            {verifyErr ? <p className="mt-2 text-sm text-fg-red">{verifyErr}</p> : null}
            <div className="mt-4 flex gap-2">
              <Button variant="secondary" className="flex-1" onClick={() => setSalaryOpen(false)}>
                Cancel
              </Button>
              <Button className="flex-1" onClick={() => void revealSalary()} disabled={verifyBusy}>
                {verifyBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : verifyTab === "password" ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                Verify
              </Button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

        <SetPinModal open={pinModalOpen} onClose={() => setPinModalOpen(false)} />
      </div>
    </div>
  );
};
