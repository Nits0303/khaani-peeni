import { useCallback, useEffect, useMemo, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import {
  Calendar as CalendarIcon,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  Download,
  Loader2,
  MoreHorizontal,
  PartyPopper,
  Plus,
  Printer,
  Users,
  Wallet,
  X,
} from "lucide-react";
import { useNavigate } from "react-router-dom";
import { Button } from "@renderer/components/ui/button";
import { Input } from "@renderer/components/ui/input";
import { Label } from "@renderer/components/ui/label";
import { DatePicker, DateTimePicker } from "@renderer/components/ui/date-picker";
import { CustomerSearchAutocomplete } from "@renderer/components/customer/CustomerSearchAutocomplete";
import {
  PHONE_VALIDATION_MESSAGE,
  isValidPhone,
  isValidPhoneOrBlank,
  normalizePhoneDigits,
} from "@renderer/lib/phone-validation";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@renderer/components/ui/dropdown-menu";
import { ConfirmationModal } from "@renderer/components/modals/ConfirmationModal";
import { ApiError, apiGet, apiPost, apiPut, getApiErrorMessage } from "@renderer/lib/api";
import {
  ensureRealtimeConnected,
  subscribeRealtimeEvent,
} from "@renderer/lib/realtime";
import { useAuthStore } from "@renderer/stores/auth-store";
import { useSettingsStore } from "@renderer/stores/settings-store";
import { useToast } from "@renderer/hooks/useToast";
import { cn } from "@renderer/lib/utils";
import { formatMoney } from "@renderer/lib/format-money";
import {
  buildBanquetReceiptHtml,
  type BanquetReceiptPrintPayload,
} from "@renderer/lib/banquet-receipt-html";
import { downloadBanquetReceiptPdf } from "@renderer/lib/receipt-pdf-download";

interface Reservation {
  id: number;
  branch_id: string;
  guest_name: string;
  phone: string;
  email: string | null;
  customer_id: number | null;
  customer_name: string | null;
  reservation_date: string;
  start_time: string;
  duration_minutes: number;
  party_size: number;
  table_id: number | null;
  table_name: string | null;
  floor_id: number | null;
  status: string;
  special_requests: string | null;
  order_id: number | null;
  is_late_flagged: boolean;
}

interface ReservationsResponse {
  reservations: Reservation[];
  date?: string;
}

interface UpcomingBanquetBooking {
  id: number;
  banquet_id: number;
  banquet_name: string;
  customer_name: string;
  customer_phone: string | null;
  event_type: string;
  guest_count: number;
  start_time: string;
  end_time: string;
  status: string;
  total_amount_paise?: number;
  paid_so_far_paise?: number;
}

interface BanquetBookingFull extends UpcomingBanquetBooking {
  customer_email?: string | null;
  staff_count?: number;
  notes?: string | null;
  total_amount?: number;
  paid_so_far_paise?: number;
  outstanding_paise?: number;
}

interface BanquetPaymentReceipt {
  id: number;
  receipt_number: string;
  amount_paise: number;
  payment_mode_id: number | null;
  payment_mode_name: string | null;
  payment_status: string;
  notes: string | null;
  issued_by_id: number;
  issued_by_name: string | null;
  issued_at: string;
}

interface BanquetPaymentsResponse {
  booking_id: number;
  total_amount_paise: number;
  paid_so_far_paise: number;
  outstanding_paise: number;
  is_fully_paid: boolean;
  currency_symbol: string;
  receipts: BanquetPaymentReceipt[];
}

interface PaymentModeOption {
  id: number;
  name: string;
  isActive: number;
}

interface AvailabilitySlot {
  time: string;
  available_seats: number;
  is_available: boolean;
}

interface AvailabilityResponse {
  slots: AvailabilitySlot[];
  total_seats: number;
}

interface LayoutTable {
  id: number;
  name: string;
  seat_count: number;
  floor_id: number | null;
}

interface InfrastructureLayoutResponse {
  floors: {
    id: number;
    name: string;
    sections: {
      id: number;
      tables: { id: number; name: string; seat_count: number }[];
    }[];
  }[];
}

const STATUS_PILL: Record<string, string> = {
  PENDING: "bg-fg-yellow/20 text-fg-yellow",
  CONFIRMED: "bg-blue-500/20 text-fg-blue",
  ARRIVED: "bg-fg-green/20 text-fg-green",
  CANCELLED: "bg-bg-modal text-fg-muted line-through",
  NO_SHOW: "bg-fg-red/20 text-fg-red",
  LATE: "bg-fg-yellow/30 text-fg-yellow",
  COMPLETED: "bg-bg-modal text-fg-muted",
};

const STATUS_LABEL: Record<string, string> = {
  PENDING: "Pending",
  CONFIRMED: "Confirmed",
  ARRIVED: "Arrived",
  CANCELLED: "Cancelled",
  NO_SHOW: "No Show",
  LATE: "Late",
  COMPLETED: "Completed",
};

const today = (): string => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

const fmtTime12 = (hhmm: string): string => {
  const m = /^(\d{2}):(\d{2})$/.exec(hhmm);
  if (!m) return hhmm;
  let h = Number(m[1]);
  const min = m[2];
  const ampm = h >= 12 ? "PM" : "AM";
  if (h === 0) h = 12;
  else if (h > 12) h -= 12;
  return `${String(h).padStart(2, "0")}:${min} ${ampm}`;
};

const fmtFriendlyDate = (ymd: string): string => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  if (!m) return ymd;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return d.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" });
};

const minutesFromHHMM = (s: string): number => {
  const m = /^(\d{2}):(\d{2})$/.exec(s);
  if (!m) return -1;
  return Number(m[1]) * 60 + Number(m[2]);
};

const truncate = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

const isAdminOrManagerRole = (roleName: string | undefined): boolean => {
  const r = (roleName ?? "").toLowerCase();
  return r === "admin" || r === "manager";
};

/**
 * Banquet `start_time`/`end_time` are stored as the user-entered wall clock
 * (`YYYY-MM-DDTHH:MM[:SS]`). Extract the date portion and the HH:MM portion
 * directly — Date.parse() would shift them by the local timezone offset.
 */
const banquetDateYmd = (raw: string): string => raw.slice(0, 10);
const banquetHHMM = (raw: string): string => {
  const t = raw.length >= 16 ? raw.slice(11, 16) : "";
  return /^\d{2}:\d{2}$/.test(t) ? t : "";
};

/** Convert a banquet wall-clock string to the value accepted by `<input type="datetime-local">`. */
const banquetToInputDateTimeLocal = (raw: string): string => {
  if (!raw) return "";
  const date = raw.slice(0, 10);
  const time = raw.length >= 16 ? raw.slice(11, 16) : "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time)) {
    return "";
  }
  return `${date}T${time}`;
};

/** Normalize a banquet `datetime-local` input value to the server-accepted form. */
const banquetFromInputDateTimeLocal = (raw: string): string => raw.trim();

export const ReservationsTab = (): JSX.Element => {
  const token = useAuthStore((s) => s.token);
  const user = useAuthStore((s) => s.user);
  const permissions = useAuthStore((s) => s.permissions);
  const canManage = permissions.includes("CAN_MANAGE_RESERVATIONS");
  const canManageBanquetBooking = isAdminOrManagerRole(user?.roleName);
  const currencySymbol = useSettingsStore((s) => s.outlet.currencySymbol ?? "₹");

  const { showError, showSuccess } = useToast();
  const navigate = useNavigate();

  const [selectedDate, setSelectedDate] = useState<string>(today());
  const [calendarMonth, setCalendarMonth] = useState<{ y: number; m: number }>(() => {
    const t = new Date();
    return { y: t.getFullYear(), m: t.getMonth() };
  });
  const [reservations, setReservations] = useState<Reservation[]>([]);
  const [upcomingReservations, setUpcomingReservations] = useState<Reservation[]>([]);
  const [upcomingBanquets, setUpcomingBanquets] = useState<UpcomingBanquetBooking[]>([]);
  const [datesWithReservations, setDatesWithReservations] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const [bump, setBump] = useState(0);

  const [addOpen, setAddOpen] = useState(false);
  const [editTarget, setEditTarget] = useState<Reservation | null>(null);
  const [pendingCancel, setPendingCancel] = useState<Reservation | null>(null);
  const [pendingNoShow, setPendingNoShow] = useState<Reservation | null>(null);
  const [editBanquet, setEditBanquet] = useState<UpcomingBanquetBooking | null>(null);
  const [editBanquetOpensPayment, setEditBanquetOpensPayment] = useState(false);
  const [pendingCancelBanquet, setPendingCancelBanquet] = useState<UpcomingBanquetBooking | null>(null);

  const fetchDay = useCallback(async (): Promise<void> => {
    if (!token) return;
    setLoading(true);
    try {
      const res = await apiGet<ReservationsResponse>(
        `/api/reservations?date=${encodeURIComponent(selectedDate)}`,
        token
      );
      setReservations(res.reservations ?? []);
    } catch (e) {
      showError(getApiErrorMessage(e, "Could not load reservations."));
    } finally {
      setLoading(false);
    }
  }, [token, selectedDate, showError]);

  const fetchUpcoming = useCallback(async (): Promise<void> => {
    if (!token) return;
    try {
      const [reservationRes, banquetRes] = await Promise.all([
        apiGet<{ reservations: Reservation[] }>("/api/reservations/upcoming", token),
        apiGet<{ bookings: UpcomingBanquetBooking[] }>("/api/banquets/bookings/upcoming", token),
      ]);
      setUpcomingReservations(reservationRes.reservations ?? []);
      setUpcomingBanquets(banquetRes.bookings ?? []);
      setDatesWithReservations((prev) => {
        const next = new Set(prev);
        for (const r of reservationRes.reservations ?? []) {
          next.add(r.reservation_date);
        }
        return next;
      });
    } catch {
      setUpcomingReservations([]);
      setUpcomingBanquets([]);
    }
  }, [token]);

  // Fetch the full visible month so we can show indicator dots on the mini calendar.
  const fetchMonthDots = useCallback(async (): Promise<void> => {
    if (!token) return;
    const last = new Date(calendarMonth.y, calendarMonth.m + 1, 0).getDate();
    const datesSet = new Set<string>();
    try {
      for (let d = 1; d <= last; d++) {
        const ymd = `${calendarMonth.y}-${String(calendarMonth.m + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
        // Lightweight: only check if the day has any rows. Skip far-future days for perf.
        if (d % 1 === 0) {
          // Single bulk attempt — page through API one day at a time would be N reqs. For now,
          // we only mark today's dot from the day view to keep network usage minimal.
          // Once a day is selected and has rows, we add the indicator opportunistically.
        }
        void ymd;
      }
    } finally {
      setDatesWithReservations((prev) => {
        const next = new Set(prev);
        for (const d of datesSet) next.add(d);
        return next;
      });
    }
  }, [token, calendarMonth]);

  useEffect(() => {
    void fetchDay();
  }, [fetchDay, bump]);

  useEffect(() => {
    void fetchUpcoming();
  }, [fetchUpcoming, bump]);

  useEffect(() => {
    void fetchMonthDots();
  }, [fetchMonthDots]);

  // Mark dot for the current selected day if reservations exist after fetch.
  useEffect(() => {
    if (reservations.length > 0) {
      setDatesWithReservations((prev) => {
        if (prev.has(selectedDate)) return prev;
        const next = new Set(prev);
        next.add(selectedDate);
        return next;
      });
    }
  }, [reservations, selectedDate]);

  // Realtime: refresh when any reservation or banquet booking event arrives.
  useEffect(() => {
    ensureRealtimeConnected();
    const refresh = (): void => setBump((b) => b + 1);
    const offs = [
      subscribeRealtimeEvent("RESERVATION_CREATED", refresh),
      subscribeRealtimeEvent("RESERVATION_UPDATED", refresh),
      subscribeRealtimeEvent("RESERVATION_CANCELLED", refresh),
      subscribeRealtimeEvent("BANQUET_UPDATED", refresh),
    ];
    return () => offs.forEach((off) => off());
  }, []);

  const counts = useMemo(() => {
    let pending = 0;
    let confirmed = 0;
    let arrived = 0;
    for (const r of reservations) {
      if (r.status === "PENDING") pending++;
      else if (r.status === "CONFIRMED") confirmed++;
      else if (r.status === "ARRIVED") arrived++;
    }
    return { pending, confirmed, arrived, total: reservations.length };
  }, [reservations]);

  /** Banquet bookings whose wall-clock date matches the selected day. */
  const selectedDayBanquets = useMemo(() => {
    return upcomingBanquets
      .filter((b) => banquetDateYmd(b.start_time) === selectedDate)
      .sort((a, b) => a.start_time.localeCompare(b.start_time));
  }, [upcomingBanquets, selectedDate]);

  // Reflect days with banquet bookings on the mini calendar dots.
  useEffect(() => {
    if (upcomingBanquets.length === 0) return;
    setDatesWithReservations((prev) => {
      const next = new Set(prev);
      for (const b of upcomingBanquets) {
        const d = banquetDateYmd(b.start_time);
        if (/^\d{4}-\d{2}-\d{2}$/.test(d)) next.add(d);
      }
      return next;
    });
  }, [upcomingBanquets]);

  const cancelBanquet = async (b: UpcomingBanquetBooking): Promise<void> => {
    if (!token) return;
    try {
      await apiPut(`/api/banquets/${b.banquet_id}/bookings/${b.id}/cancel`, {}, token);
      showSuccess("Banquet booking cancelled.");
      setBump((x) => x + 1);
    } catch (e) {
      showError(e instanceof ApiError ? e.message : "Could not cancel banquet booking.");
    }
  };

  const callTransition = async (
    id: number,
    status: string,
    extra?: Record<string, unknown>
  ): Promise<void> => {
    if (!token) return;
    try {
      await apiPut(`/api/reservations/${id}/status`, { status, ...(extra ?? {}) }, token);
      showSuccess(
        status === "CONFIRMED"
          ? "Reservation confirmed."
          : status === "CANCELLED"
            ? "Reservation cancelled."
            : status === "NO_SHOW"
              ? "Marked as no-show."
              : status === "LATE"
                ? "Reservation extended. Table will remain reserved."
                : "Reservation updated."
      );
      setBump((b) => b + 1);
    } catch (e) {
      showError(e instanceof ApiError ? e.message : "Could not update reservation.");
    }
  };

  const startOrder = async (r: Reservation): Promise<void> => {
    if (!token) return;
    try {
      const res = await apiPost<{ order_id: number }>(
        `/api/reservations/${r.id}/start-order`,
        {},
        token
      );
      showSuccess("Order started for reservation.");
      setBump((b) => b + 1);
      if (res?.order_id) {
        navigate(`/orders?order=${res.order_id}`);
      }
    } catch (e) {
      showError(e instanceof ApiError ? e.message : "Could not start order.");
    }
  };

  return (
    <div className="flex min-h-0 flex-1 gap-4">
      {/* Mini calendar (left) */}
      <aside className="flex w-[300px] shrink-0 flex-col gap-3 rounded-xl border border-bg-modal bg-bg-card p-4">
        <div className="flex items-center justify-between">
          <button
            type="button"
            className="rounded-md p-1 text-fg-muted hover:bg-bg-modal/40 hover:text-fg-white"
            onClick={() =>
              setCalendarMonth(({ y, m }) => (m === 0 ? { y: y - 1, m: 11 } : { y, m: m - 1 }))
            }
            aria-label="Previous month"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>
          <div className="text-sm font-semibold text-fg-white">
            {new Date(calendarMonth.y, calendarMonth.m, 1).toLocaleDateString(undefined, {
              month: "long",
              year: "numeric",
            })}
          </div>
          <button
            type="button"
            className="rounded-md p-1 text-fg-muted hover:bg-bg-modal/40 hover:text-fg-white"
            onClick={() =>
              setCalendarMonth(({ y, m }) => (m === 11 ? { y: y + 1, m: 0 } : { y, m: m + 1 }))
            }
            aria-label="Next month"
          >
            <ChevronRight className="h-4 w-4" />
          </button>
        </div>

        <div className="grid grid-cols-7 gap-1 text-center text-xs text-fg-muted">
          {["S", "M", "T", "W", "T", "F", "S"].map((d, i) => (
            <span key={`${d}-${i}`}>{d}</span>
          ))}
        </div>

        <div className="grid grid-cols-7 gap-1">
          {(() => {
            const firstDow = new Date(calendarMonth.y, calendarMonth.m, 1).getDay();
            const daysInMonth = new Date(calendarMonth.y, calendarMonth.m + 1, 0).getDate();
            const cells: JSX.Element[] = [];
            for (let i = 0; i < firstDow; i++) cells.push(<div key={`pad-${i}`} className="h-9" />);
            const todayYmd = today();
            for (let day = 1; day <= daysInMonth; day++) {
              const ymd = `${calendarMonth.y}-${String(calendarMonth.m + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
              const isSelected = ymd === selectedDate;
              const isToday = ymd === todayYmd;
              const hasDot = datesWithReservations.has(ymd);
              cells.push(
                <button
                  key={ymd}
                  type="button"
                  className={cn(
                    "relative flex h-9 items-center justify-center rounded-md text-sm transition-colors",
                    isSelected
                      ? "bg-accent text-bg-page"
                      : isToday
                        ? "border border-accent text-fg-white"
                        : "text-fg-muted hover:bg-bg-modal/40 hover:text-fg-white"
                  )}
                  onClick={() => setSelectedDate(ymd)}
                >
                  {day}
                  {hasDot && !isSelected ? (
                    <span className="absolute bottom-1 h-1 w-1 rounded-full bg-fg-green" />
                  ) : null}
                </button>
              );
            }
            return cells;
          })()}
        </div>

        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="self-start"
          onClick={() => {
            const t = today();
            const d = new Date();
            setCalendarMonth({ y: d.getFullYear(), m: d.getMonth() });
            setSelectedDate(t);
          }}
        >
          Today
        </Button>

        <div className="mt-2 border-t border-bg-modal/60 pt-3">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-fg-muted">
            Future Bookings
          </h3>
          <div className="mt-2 max-h-56 space-y-2 overflow-y-auto pr-1">
            {upcomingReservations.length === 0 && upcomingBanquets.length === 0 ? (
              <p className="text-xs text-fg-muted">No future reservations or banquet bookings.</p>
            ) : null}
            {upcomingReservations.slice(0, 6).map((r) => (
              <button
                key={`res-${r.id}`}
                type="button"
                className="w-full rounded-md border border-bg-modal bg-bg-page/40 p-2 text-left text-xs hover:border-accent"
                onClick={() => {
                  setSelectedDate(r.reservation_date);
                  const [y, m] = r.reservation_date.split("-").map((x) => Number.parseInt(x, 10));
                  if (Number.isFinite(y) && Number.isFinite(m)) setCalendarMonth({ y, m: m - 1 });
                }}
              >
                <div className="font-medium text-fg-white">{r.guest_name}</div>
                <div className="text-fg-muted">
                  {r.reservation_date} · {r.start_time} · {r.party_size} pax
                </div>
                <div className="text-fg-muted">{r.table_name ?? "Unassigned table"}</div>
              </button>
            ))}
            {upcomingBanquets.slice(0, 6).map((b) => {
              const total = b.total_amount_paise ?? 0;
              const paid = b.paid_so_far_paise ?? 0;
              const outstanding = Math.max(0, total - paid);
              const paidChip =
                total === 0 && paid === 0
                  ? null
                  : total > 0 && paid >= total
                  ? { label: "Paid", cls: "bg-fg-green/20 text-fg-green" }
                  : paid > 0
                  ? {
                      label: `Outstanding ${formatMoney(currencySymbol, outstanding)}`,
                      cls: "bg-fg-yellow/20 text-fg-yellow",
                    }
                  : { label: "Unpaid", cls: "bg-fg-red/15 text-fg-red" };
              const ymd = b.start_time.slice(0, 10);
              return (
                <button
                  key={`banquet-${b.id}`}
                  type="button"
                  className="block w-full rounded-md border border-fg-yellow/30 bg-fg-yellow/10 p-2 text-left text-xs hover:border-fg-yellow"
                  onClick={() => {
                    setSelectedDate(ymd);
                    const [y, m] = ymd.split("-").map((x) => Number.parseInt(x, 10));
                    if (Number.isFinite(y) && Number.isFinite(m)) setCalendarMonth({ y, m: m - 1 });
                  }}
                >
                  <div className="font-medium text-fg-white">{b.customer_name}</div>
                  <div className="text-fg-muted">
                    {b.banquet_name} · {ymd} · {b.start_time.slice(11, 16)}
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-1.5 text-fg-muted">
                    <span>{b.guest_count} guests</span>
                    <span>·</span>
                    <span>{b.status}</span>
                    {paidChip ? (
                      <span
                        className={cn(
                          "ml-auto rounded-full px-2 py-0.5 text-[10px] font-medium",
                          paidChip.cls
                        )}
                      >
                        {paidChip.label}
                      </span>
                    ) : null}
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      </aside>

      {/* Day view (right) */}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-4 rounded-xl border border-bg-modal bg-bg-card p-5">
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-2xl font-semibold text-fg-yellow">
              {fmtFriendlyDate(selectedDate)}
            </h2>
            <p className="text-sm text-fg-muted">
              {counts.total} reservation{counts.total === 1 ? "" : "s"} · {counts.confirmed} confirmed · {counts.arrived} arrived · {counts.pending} pending
              {selectedDayBanquets.length > 0 ? (
                <>
                  {" · "}
                  <span className="text-fg-yellow">
                    {selectedDayBanquets.length} banquet booking{selectedDayBanquets.length === 1 ? "" : "s"}
                  </span>
                </>
              ) : null}
            </p>
          </div>
          {canManage ? (
            <Button
              type="button"
              size="sm"
              className="bg-accent text-bg-page hover:brightness-110"
              onClick={() => setAddOpen(true)}
            >
              <Plus className="mr-2 h-4 w-4" />
              Add Reservation
            </Button>
          ) : null}
        </header>

        <div className="text-xs uppercase tracking-wide text-fg-muted">Timeline</div>

        <div className="min-h-0 flex-1 overflow-auto rounded-lg border border-bg-modal/60 bg-bg-page/30">
          {loading ? (
            <div className="p-8 text-center text-fg-muted">Loading…</div>
          ) : reservations.length === 0 && selectedDayBanquets.length === 0 ? (
            <div className="p-8 text-center text-fg-muted">No reservations or banquet bookings for this day.</div>
          ) : (
            <table className="w-full text-sm">
              <thead className="sticky top-0 bg-bg-card text-xs uppercase tracking-wide text-fg-muted">
                <tr>
                  <th className="px-4 py-3 text-left font-medium">Time</th>
                  <th className="px-4 py-3 text-left font-medium">Guest</th>
                  <th className="px-4 py-3 text-left font-medium">Party</th>
                  <th className="px-4 py-3 text-left font-medium">Table / Venue</th>
                  <th className="px-4 py-3 text-left font-medium">Status</th>
                  <th className="px-4 py-3 text-left font-medium">Phone</th>
                  <th className="px-4 py-3 text-left font-medium">Requests</th>
                  <th className="px-4 py-3 text-right font-medium">Actions</th>
                </tr>
              </thead>
              <tbody>
                {reservations.map((r) => (
                  <ReservationRow
                    key={`res-${r.id}`}
                    reservation={r}
                    canManage={canManage}
                    onConfirm={() => void callTransition(r.id, "CONFIRMED")}
                    onCancel={() => setPendingCancel(r)}
                    onNoShow={() => setPendingNoShow(r)}
                    onEdit={() => setEditTarget(r)}
                    onLate={(addMinutes) => void callTransition(r.id, "LATE", { additional_minutes: addMinutes })}
                    onStartOrder={() => void startOrder(r)}
                  />
                ))}
                {selectedDayBanquets.map((b) => (
                  <BanquetRow
                    key={`banquet-${b.id}`}
                    booking={b}
                    canManage={canManageBanquetBooking}
                    onEdit={() => {
                      setEditBanquetOpensPayment(false);
                      setEditBanquet(b);
                    }}
                    onRecordPayment={() => {
                      setEditBanquetOpensPayment(true);
                      setEditBanquet(b);
                    }}
                    onCancel={() => setPendingCancelBanquet(b)}
                  />
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>

      {addOpen ? (
        <ReservationFormModal
          token={token}
          mode="add"
          defaultDate={selectedDate}
          onClose={() => setAddOpen(false)}
          onSaved={() => {
            setAddOpen(false);
            setBump((b) => b + 1);
          }}
        />
      ) : null}
      {editTarget ? (
        <ReservationFormModal
          token={token}
          mode="edit"
          defaultDate={editTarget.reservation_date}
          initial={editTarget}
          onClose={() => setEditTarget(null)}
          onSaved={() => {
            setEditTarget(null);
            setBump((b) => b + 1);
          }}
        />
      ) : null}

      <ConfirmationModal
        open={Boolean(pendingCancel)}
        title="Cancel reservation"
        description={
          pendingCancel
            ? `Cancel reservation for ${pendingCancel.guest_name} at ${fmtTime12(pendingCancel.start_time)}? This cannot be undone.`
            : ""
        }
        destructive
        onCancel={() => setPendingCancel(null)}
        onConfirm={() => {
          if (pendingCancel) {
            void callTransition(pendingCancel.id, "CANCELLED");
          }
          setPendingCancel(null);
        }}
      />
      <ConfirmationModal
        open={Boolean(pendingNoShow)}
        title="Mark as no-show"
        description={
          pendingNoShow
            ? `Mark reservation for ${pendingNoShow.guest_name} as no-show?`
            : ""
        }
        destructive
        onCancel={() => setPendingNoShow(null)}
        onConfirm={() => {
          if (pendingNoShow) {
            void callTransition(pendingNoShow.id, "NO_SHOW");
          }
          setPendingNoShow(null);
        }}
      />

      {editBanquet ? (
        <BanquetBookingEditModal
          token={token}
          booking={editBanquet}
          readOnly={!canManageBanquetBooking}
          initialOpenPaymentModal={editBanquetOpensPayment}
          onClose={() => {
            setEditBanquet(null);
            setEditBanquetOpensPayment(false);
          }}
          onSaved={() => {
            setBump((b) => b + 1);
          }}
        />
      ) : null}

      <ConfirmationModal
        open={Boolean(pendingCancelBanquet)}
        title="Cancel banquet booking"
        description={
          pendingCancelBanquet
            ? `Cancel banquet booking for ${pendingCancelBanquet.customer_name} at ${pendingCancelBanquet.banquet_name} on ${banquetDateYmd(pendingCancelBanquet.start_time)} ${banquetHHMM(pendingCancelBanquet.start_time)}? This cannot be undone.`
            : ""
        }
        destructive
        onCancel={() => setPendingCancelBanquet(null)}
        onConfirm={() => {
          if (pendingCancelBanquet) {
            void cancelBanquet(pendingCancelBanquet);
          }
          setPendingCancelBanquet(null);
        }}
      />
    </div>
  );
};

const ReservationRow = ({
  reservation,
  canManage,
  onConfirm,
  onCancel,
  onNoShow,
  onEdit,
  onLate,
  onStartOrder,
}: {
  reservation: Reservation;
  canManage: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  onNoShow: () => void;
  onEdit: () => void;
  onLate: (addMinutes: 15 | 30) => void;
  onStartOrder: () => void;
}): JSX.Element => {
  const r = reservation;
  // Time-aware action menu (best-effort using local clock; backend is the authority).
  const nowMins = (() => {
    const now = new Date();
    return now.getHours() * 60 + now.getMinutes();
  })();
  const isToday = r.reservation_date === today();
  const startMins = minutesFromHHMM(r.start_time);
  const minsUntilStart = isToday ? startMins - nowMins : Number.POSITIVE_INFINITY;
  const isUpcoming30 = minsUntilStart > 30;
  const isWithin15After = minsUntilStart <= 0 && minsUntilStart >= -15;
  const isWithin30Before = minsUntilStart <= 30 && minsUntilStart > -15;
  const isLatePassed = minsUntilStart < -15;

  const statusOpen = ["PENDING", "CONFIRMED", "LATE"].includes(r.status);

  return (
    <tr className="border-t border-bg-modal/50">
      <td className="px-4 py-3 font-mono text-fg-white">{fmtTime12(r.start_time)}</td>
      <td className="px-4 py-3 text-fg-white">{r.guest_name}</td>
      <td className="px-4 py-3">
        <span className="inline-flex items-center gap-1 text-fg-muted">
          <Users className="h-4 w-4" />
          {r.party_size}
        </span>
      </td>
      <td className="px-4 py-3 text-fg-muted">{r.table_name ?? <span className="italic">Unassigned</span>}</td>
      <td className="px-4 py-3">
        <span className={cn("rounded-full px-2.5 py-0.5 text-xs font-medium", STATUS_PILL[r.status] ?? STATUS_PILL.PENDING)}>
          {STATUS_LABEL[r.status] ?? r.status}
        </span>
      </td>
      <td className="px-4 py-3 text-fg-muted">{r.phone}</td>
      <td className="px-4 py-3 text-fg-muted" title={r.special_requests ?? ""}>
        {r.special_requests ? truncate(r.special_requests, 40) : "—"}
      </td>
      <td className="px-4 py-3 text-right">
        {canManage ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button type="button" size="icon" variant="ghost" aria-label="Reservation actions">
                <MoreHorizontal className="h-4 w-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="z-50">
              {(r.status === "COMPLETED" || r.status === "CANCELLED" || r.status === "NO_SHOW") ? (
                <DropdownMenuItem onClick={onEdit}>View details</DropdownMenuItem>
              ) : (
                <>
                  {statusOpen && isUpcoming30 ? (
                    <DropdownMenuItem onClick={onEdit}>Edit reservation</DropdownMenuItem>
                  ) : null}
                  {r.status === "PENDING" && isUpcoming30 ? (
                    <DropdownMenuItem onClick={onConfirm}>Confirm reservation</DropdownMenuItem>
                  ) : null}
                  {(isWithin15After || isWithin30Before || r.status === "ARRIVED") && !r.order_id ? (
                    <DropdownMenuItem onClick={onStartOrder}>Start Order</DropdownMenuItem>
                  ) : null}
                  {r.order_id ? (
                    <DropdownMenuItem onClick={onStartOrder}>View Order</DropdownMenuItem>
                  ) : null}
                  {(isWithin30Before || isWithin15After || isLatePassed) && statusOpen ? (
                    <>
                      <DropdownMenuItem onClick={() => onLate(15)}>
                        Guest is running late · +15 min
                      </DropdownMenuItem>
                      <DropdownMenuItem onClick={() => onLate(30)}>
                        Guest is running late · +30 min
                      </DropdownMenuItem>
                    </>
                  ) : null}
                  {isLatePassed && !r.order_id && statusOpen ? (
                    <DropdownMenuItem className="text-fg-red" onClick={onNoShow}>
                      Mark as No Show
                    </DropdownMenuItem>
                  ) : null}
                  {statusOpen ? (
                    <DropdownMenuItem className="text-fg-red" onClick={onCancel}>
                      Cancel Reservation
                    </DropdownMenuItem>
                  ) : null}
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
      </td>
    </tr>
  );
};

const ReservationFormModal = ({
  token,
  mode,
  initial,
  defaultDate,
  onClose,
  onSaved,
}: {
  token: string | null;
  mode: "add" | "edit";
  initial?: Reservation;
  defaultDate: string;
  onClose: () => void;
  onSaved: () => void;
}): JSX.Element => {
  const { showError, showSuccess } = useToast();

  const [name, setName] = useState(initial?.guest_name ?? "");
  const [phone, setPhone] = useState(initial?.phone ?? "");
  const [email, setEmail] = useState(initial?.email ?? "");
  const [reservationDate, setReservationDate] = useState(initial?.reservation_date ?? defaultDate);
  const [duration, setDuration] = useState<number>(initial?.duration_minutes ?? 60);
  const [partySize, setPartySize] = useState<number>(initial?.party_size ?? 2);
  const [startTime, setStartTime] = useState(initial?.start_time ?? "");
  const [tableId, setTableId] = useState<number | null>(initial?.table_id ?? null);
  const [specialRequests, setSpecialRequests] = useState(initial?.special_requests ?? "");
  const [linked, setLinked] = useState<{ name: string } | null>(null);
  const [slots, setSlots] = useState<AvailabilitySlot[]>([]);
  const [tables, setTables] = useState<LayoutTable[]>([]);
  const [floors, setFloors] = useState<{ id: number; name: string }[]>([]);
  const [activeFloorId, setActiveFloorId] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  /**
   * Coarse day-period filter for the time-slot grid. Keeps the grid compact and
   * matches how people actually think about booking slots ("evening at 7-ish",
   * not "in slot 76 of 96"). `null` = show everything.
   */
  const [slotPeriod, setSlotPeriod] = useState<"morning" | "afternoon" | "evening" | "night" | null>(null);

  // Phone lookup -> auto-fill from existing customer.
  useEffect(() => {
    let cancelled = false;
    if (!token || mode === "edit") return;
    if (!isValidPhone(phone)) {
      setLinked(null);
      return;
    }
    const trimmed = normalizePhoneDigits(phone);
    void (async () => {
      try {
        const res = await apiGet<{
          in_use: boolean;
          existing_customer_name?: string;
          existing_customer_id?: number;
        }>(`/api/customers/check-phone?phone=${encodeURIComponent(trimmed)}`, token);
        if (cancelled) return;
        if (res.in_use && res.existing_customer_name) {
          setLinked({ name: res.existing_customer_name });
          if (!name.trim()) setName(res.existing_customer_name);
        } else {
          setLinked(null);
        }
      } catch {
        if (!cancelled) setLinked(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [token, phone, mode, name]);

  // Load layout for table picker.
  useEffect(() => {
    let cancelled = false;
    if (!token) return;
    void (async () => {
      try {
        const res = await apiGet<InfrastructureLayoutResponse>("/api/infrastructure/layout", token);
        if (cancelled) return;
        const flatTables: LayoutTable[] = [];
        for (const f of res.floors) {
          for (const sec of f.sections) {
            for (const t of sec.tables) {
              flatTables.push({
                id: t.id,
                name: t.name,
                seat_count: t.seat_count,
                floor_id: f.id,
              });
            }
          }
        }
        setTables(flatTables);
        const fl = res.floors.map((f) => ({ id: f.id, name: f.name }));
        setFloors(fl);
        if (activeFloorId === null && fl.length > 0) {
          setActiveFloorId(initial?.floor_id ?? fl[0].id);
        }
      } catch {
        // soft-fail; user can still create reservation without a table.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [token, activeFloorId, initial?.floor_id]);

  // Load availability slots whenever date/duration/party_size changes.
  useEffect(() => {
    let cancelled = false;
    if (!token || !reservationDate) return;
    void (async () => {
      try {
        const res = await apiGet<AvailabilityResponse>(
          `/api/reservations/availability?date=${encodeURIComponent(reservationDate)}&duration_minutes=${duration}&party_size=${partySize}`,
          token
        );
        if (!cancelled) {
          setSlots(res.slots ?? []);
        }
      } catch {
        if (!cancelled) setSlots([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [token, reservationDate, duration, partySize]);

  /**
   * Group available slots by hour for the picker grid, after applying the
   * selected day-period filter. Hours stay sorted lexicographically because
   * they're zero-padded ("06", "07", …, "23").
   */
  const slotsByHour = useMemo(() => {
    const periodMatches = (hourStr: string): boolean => {
      if (!slotPeriod) return true;
      const h = Number.parseInt(hourStr, 10);
      if (!Number.isFinite(h)) return true;
      switch (slotPeriod) {
        case "morning":
          return h >= 5 && h < 12;
        case "afternoon":
          return h >= 12 && h < 17;
        case "evening":
          return h >= 17 && h < 21;
        case "night":
          return h >= 21 || h < 5;
      }
    };
    const out: Record<string, AvailabilitySlot[]> = {};
    for (const s of slots) {
      const hour = s.time.slice(0, 2);
      if (!periodMatches(hour)) continue;
      if (!out[hour]) out[hour] = [];
      out[hour].push(s);
    }
    return out;
  }, [slots, slotPeriod]);

  /** Pretty selected-slot summary line shown above the grid. */
  const selectedSlotSummary = useMemo(() => {
    if (!/^\d{2}:\d{2}$/.test(startTime)) return null;
    const [hStr, mStr] = startTime.split(":");
    const startMinutes = Number.parseInt(hStr, 10) * 60 + Number.parseInt(mStr, 10);
    if (!Number.isFinite(startMinutes)) return null;
    const endMinutes = startMinutes + Math.max(15, duration);
    const fmtMins = (mins: number): string => {
      const h = Math.floor((mins / 60) % 24);
      const m = mins % 60;
      return fmtTime12(`${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`);
    };
    return { start: fmtMins(startMinutes), end: fmtMins(endMinutes) };
  }, [startTime, duration]);

  const tablesOnFloor = useMemo(
    () => tables.filter((t) => activeFloorId === null || t.floor_id === activeFloorId),
    [tables, activeFloorId]
  );

  const canSubmit =
    !saving &&
    name.trim().length > 0 &&
    isValidPhone(phone) &&
    /^\d{2}:\d{2}$/.test(startTime) &&
    duration >= 15 &&
    partySize >= 1;

  const submit = async (): Promise<void> => {
    if (!token || !canSubmit) return;
    setSaving(true);
    try {
      const body = {
        guest_name: name.trim(),
        phone: normalizePhoneDigits(phone),
        email: email.trim() || null,
        reservation_date: reservationDate,
        start_time: startTime,
        duration_minutes: duration,
        party_size: partySize,
        table_id: tableId,
        special_requests: specialRequests.trim() || null,
      };
      if (mode === "add") {
        await apiPost("/api/reservations", body, token);
        showSuccess("Reservation added.");
      } else if (initial) {
        await apiPut(`/api/reservations/${initial.id}`, body, token);
        showSuccess("Reservation updated.");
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
              {mode === "add" ? "Add reservation" : `Edit reservation — ${initial?.guest_name ?? ""}`}
            </Dialog.Title>
            <Button type="button" size="icon" variant="ghost" aria-label="Close" onClick={onClose}>
              <X className="h-5 w-5" />
            </Button>
          </div>
          <div className="flex-1 space-y-6 overflow-y-auto p-5">
            {/* Guest details */}
            <section className="space-y-3">
              <h3 className="text-xs uppercase tracking-wide text-fg-muted">Guest details</h3>
              {mode === "add" ? (
                <div>
                  <Label className="text-fg-muted">Search existing customer (optional)</Label>
                  <div className="mt-1">
                    <CustomerSearchAutocomplete
                      token={token}
                      onSelect={(c) => {
                        setName(c.name);
                        if (c.phone) setPhone(c.phone);
                        if (c.email) setEmail(c.email);
                        setLinked({ name: c.name });
                      }}
                      placeholder="Search customer by name or phone…"
                    />
                  </div>
                </div>
              ) : null}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <Label className="text-fg-muted">Guest name *</Label>
                  <Input className="mt-1" value={name} onChange={(e) => setName(e.target.value)} />
                </div>
                <div>
                  <Label className="text-fg-muted">Phone *</Label>
                  <Input
                    className={cn(
                      "mt-1",
                      phone.trim() && !isValidPhone(phone) && "border-fg-red/60"
                    )}
                    value={phone}
                    inputMode="numeric"
                    maxLength={15}
                    placeholder="10-digit phone number"
                    onChange={(e) => setPhone(e.target.value)}
                  />
                  {phone.trim() && !isValidPhone(phone) ? (
                    <p className="mt-1 text-xs text-fg-red">{PHONE_VALIDATION_MESSAGE}</p>
                  ) : null}
                  {linked ? (
                    <p className="mt-1 text-xs text-fg-green">Existing customer linked: {linked.name}</p>
                  ) : null}
                </div>
              </div>
              <div>
                <Label className="text-fg-muted">Email (optional)</Label>
                <Input className="mt-1" type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
              </div>
            </section>

            {/* Booking details */}
            <section className="space-y-3">
              <h3 className="text-xs uppercase tracking-wide text-fg-muted">Booking details</h3>
              <div className="grid grid-cols-3 gap-3">
                <div>
                  <Label className="text-fg-muted">Date</Label>
                  <div className="mt-1">
                    <DatePicker
                      value={reservationDate}
                      onChange={setReservationDate}
                      placeholder="Reservation date"
                    />
                  </div>
                </div>
                <div>
                  <Label className="text-fg-muted">Duration (minutes)</Label>
                  <Input
                    type="number"
                    min={15}
                    step={15}
                    className="mt-1"
                    value={duration}
                    onChange={(e) => setDuration(Math.max(15, Math.floor(Number(e.target.value || 0) / 15) * 15))}
                  />
                </div>
                <div>
                  <Label className="text-fg-muted">Party size</Label>
                  <div className="mt-1 flex items-center gap-2">
                    <Button
                      type="button"
                      variant="secondary"
                      size="icon"
                      onClick={() => setPartySize((p) => Math.max(1, p - 1))}
                      aria-label="Decrease"
                    >
                      −
                    </Button>
                    <span className="w-8 text-center font-medium text-fg-white">{partySize}</span>
                    <Button
                      type="button"
                      variant="secondary"
                      size="icon"
                      onClick={() => setPartySize((p) => p + 1)}
                      aria-label="Increase"
                    >
                      +
                    </Button>
                  </div>
                </div>
              </div>
              <div>
                <div className="flex flex-wrap items-end justify-between gap-2">
                  <div>
                    <Label className="text-fg-muted">Time slot *</Label>
                    <p className="text-[11px] text-fg-muted/80">
                      Pick a start time — the booking will run for {duration} minute
                      {duration === 1 ? "" : "s"}.
                    </p>
                  </div>
                  {selectedSlotSummary ? (
                    <div className="flex items-center gap-1.5 rounded-full border border-accent/40 bg-accent/10 px-3 py-1 text-xs text-accent">
                      <Clock className="h-3.5 w-3.5" />
                      <span className="font-medium">{selectedSlotSummary.start}</span>
                      <span className="text-fg-muted">→</span>
                      <span className="font-medium">{selectedSlotSummary.end}</span>
                    </div>
                  ) : null}
                </div>

                {/* Day-period quick filter. Keeps the grid scannable instead of forcing a long scroll. */}
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {[
                    { key: null as null, label: "All day" },
                    { key: "morning" as const, label: "Morning" },
                    { key: "afternoon" as const, label: "Afternoon" },
                    { key: "evening" as const, label: "Evening" },
                    { key: "night" as const, label: "Late night" },
                  ].map((opt) => {
                    const active = slotPeriod === opt.key;
                    return (
                      <button
                        key={opt.label}
                        type="button"
                        onClick={() => setSlotPeriod(opt.key)}
                        className={cn(
                          "rounded-full border px-3 py-1 text-xs font-medium transition-colors",
                          active
                            ? "border-accent bg-accent text-bg-page"
                            : "border-bg-modal bg-bg-card text-fg-muted hover:border-accent hover:text-fg-white"
                        )}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>

                <div className="mt-3 max-h-72 overflow-y-auto rounded-lg border border-bg-modal/60 bg-bg-page/40 p-3">
                  {slots.length === 0 ? (
                    <p className="py-6 text-center text-sm text-fg-muted">Loading availability…</p>
                  ) : Object.keys(slotsByHour).length === 0 ? (
                    <p className="py-6 text-center text-sm text-fg-muted">
                      No slots in this window. Try a different period.
                    </p>
                  ) : (
                    Object.keys(slotsByHour)
                      .sort()
                      .map((hour, idx, arr) => (
                        <div
                          key={hour}
                          className={cn("py-2", idx < arr.length - 1 ? "border-b border-bg-modal/30" : "")}
                        >
                          <p className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-fg-muted">
                            {fmtTime12(`${hour}:00`).replace(":00 ", " ").trim()}
                          </p>
                          <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
                            {slotsByHour[hour].map((s) => {
                              const selected = startTime === s.time;
                              return (
                                <button
                                  key={s.time}
                                  type="button"
                                  disabled={!s.is_available}
                                  aria-pressed={selected}
                                  className={cn(
                                    "group relative flex h-10 items-center justify-center rounded-md border text-sm font-medium transition-all",
                                    selected
                                      ? "border-accent bg-accent text-bg-page shadow-sm shadow-accent/30"
                                      : s.is_available
                                      ? "border-bg-modal bg-bg-card text-fg-white hover:-translate-y-px hover:border-accent hover:bg-bg-card/80"
                                      : "cursor-not-allowed border-bg-modal/60 bg-bg-card/40 text-fg-muted/60 line-through"
                                  )}
                                  onClick={() => s.is_available && setStartTime(s.time)}
                                >
                                  {selected ? (
                                    <Check className="mr-1 h-3.5 w-3.5" />
                                  ) : null}
                                  {fmtTime12(s.time)}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      ))
                  )}
                </div>
              </div>
              <div>
                <Label className="text-fg-muted">Special requests (optional)</Label>
                <textarea
                  className="mt-1 w-full rounded-md border border-bg-modal bg-bg-card px-3 py-2 text-sm text-fg-white placeholder:text-fg-muted focus:outline-none focus:ring-2 focus:ring-accent"
                  rows={2}
                  value={specialRequests}
                  onChange={(e) => setSpecialRequests(e.target.value)}
                />
              </div>
            </section>

            {/* Table picker */}
            <section className="space-y-3">
              <h3 className="text-xs uppercase tracking-wide text-fg-muted">Table (optional)</h3>
              {floors.length > 0 ? (
                <div className="flex flex-wrap gap-2">
                  {floors.map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      className={cn(
                        "rounded-md border px-3 py-1.5 text-xs font-medium",
                        activeFloorId === f.id
                          ? "border-accent bg-accent/10 text-fg-white"
                          : "border-bg-modal bg-bg-card text-fg-muted hover:text-fg-white"
                      )}
                      onClick={() => setActiveFloorId(f.id)}
                    >
                      {f.name}
                    </button>
                  ))}
                </div>
              ) : null}
              <div className="grid grid-cols-4 gap-2">
                {tablesOnFloor.length === 0 ? (
                  <p className="col-span-4 text-sm text-fg-muted">No tables on this floor.</p>
                ) : (
                  tablesOnFloor.map((t) => {
                    const selected = tableId === t.id;
                    return (
                      <button
                        key={t.id}
                        type="button"
                        className={cn(
                          "flex flex-col items-center justify-center rounded-md border-2 p-3 text-sm transition-colors",
                          selected
                            ? "border-fg-blue bg-fg-blue/10 text-fg-white"
                            : "border-bg-modal bg-bg-card text-fg-muted hover:border-accent hover:text-fg-white"
                        )}
                        onClick={() => setTableId(selected ? null : t.id)}
                      >
                        <span className="font-medium">{t.name}</span>
                        <span className="text-xs opacity-80">{t.seat_count} seats</span>
                      </button>
                    );
                  })
                )}
              </div>
            </section>
          </div>
          <div className="flex items-center justify-end gap-2 border-t border-bg-modal/70 p-4">
            <Button type="button" variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            <Button
              type="button"
              className="bg-accent text-bg-page hover:brightness-110"
              disabled={!canSubmit}
              onClick={() => void submit()}
            >
              {saving ? "Saving…" : mode === "add" ? "Save reservation" : "Save changes"}
            </Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
};

const BanquetRow = ({
  booking,
  canManage,
  onEdit,
  onRecordPayment,
  onCancel,
}: {
  booking: UpcomingBanquetBooking;
  canManage: boolean;
  onEdit: () => void;
  onRecordPayment: () => void;
  onCancel: () => void;
}): JSX.Element => {
  const currencySymbol = useSettingsStore((s) => s.outlet.currencySymbol ?? "₹");
  const startHHMM = banquetHHMM(booking.start_time);
  const endHHMM = banquetHHMM(booking.end_time);
  const statusLabel = booking.status === "active" ? "Active" : "Upcoming";
  const statusClass =
    booking.status === "active"
      ? "bg-fg-green/20 text-fg-green"
      : "bg-fg-yellow/20 text-fg-yellow";

  const totalPaise = booking.total_amount_paise ?? 0;
  const paidPaise = booking.paid_so_far_paise ?? 0;
  const outstandingPaise = Math.max(0, totalPaise - paidPaise);
  const isFullyPaid = totalPaise > 0 && paidPaise >= totalPaise;
  const hasPayment = totalPaise > 0 || paidPaise > 0;
  const paymentBadge = !hasPayment
    ? { label: "Total not set", cls: "bg-bg-card text-fg-muted" }
    : isFullyPaid
    ? { label: "Paid", cls: "bg-fg-green/20 text-fg-green" }
    : paidPaise > 0
    ? {
        label: `Outstanding ${formatMoney(currencySymbol, outstandingPaise)}`,
        cls: "bg-fg-yellow/20 text-fg-yellow",
      }
    : { label: "Unpaid", cls: "bg-fg-red/15 text-fg-red" };

  return (
    <tr className="border-t border-bg-modal/50 bg-fg-yellow/5">
      <td className="px-4 py-3 font-mono text-fg-white">
        <span className="inline-flex items-center gap-2">
          <PartyPopper className="h-4 w-4 text-fg-yellow" />
          {fmtTime12(startHHMM || "00:00")}
          {endHHMM ? (
            <span className="ml-1 text-xs text-fg-muted">→ {fmtTime12(endHHMM)}</span>
          ) : null}
        </span>
      </td>
      <td className="px-4 py-3 text-fg-white">
        {booking.customer_name}
        <div className="text-xs text-fg-muted">{booking.event_type}</div>
      </td>
      <td className="px-4 py-3">
        <span className="inline-flex items-center gap-1 text-fg-muted">
          <Users className="h-4 w-4" />
          {booking.guest_count}
        </span>
      </td>
      <td className="px-4 py-3 text-fg-muted">{booking.banquet_name}</td>
      <td className="px-4 py-3">
        <div className="flex flex-col gap-1">
          <span className="inline-flex items-center gap-1.5">
            <span className="rounded-full bg-fg-yellow/15 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-fg-yellow">
              Banquet
            </span>
            <span className={cn("rounded-full px-2.5 py-0.5 text-xs font-medium", statusClass)}>
              {statusLabel}
            </span>
          </span>
          <span
            className={cn(
              "inline-flex w-fit items-center rounded-full px-2 py-0.5 text-[10px] font-medium",
              paymentBadge.cls
            )}
            title={
              hasPayment
                ? `Total ${formatMoney(currencySymbol, totalPaise)} · Paid ${formatMoney(
                    currencySymbol,
                    paidPaise
                  )}`
                : undefined
            }
          >
            {paymentBadge.label}
          </span>
        </div>
      </td>
      <td className="px-4 py-3 text-fg-muted">{booking.customer_phone ?? "—"}</td>
      <td className="px-4 py-3 text-fg-muted" title={booking.event_type}>
        —
      </td>
      <td className="px-4 py-3 text-right">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button type="button" size="icon" variant="ghost" aria-label="Banquet booking actions">
              <MoreHorizontal className="h-4 w-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="z-50">
            <DropdownMenuItem onClick={onEdit}>
              {canManage && booking.status !== "cancelled" ? "Edit booking" : "View details"}
            </DropdownMenuItem>
            {canManage && booking.status !== "cancelled" && outstandingPaise > 0 && totalPaise > 0 ? (
              <DropdownMenuItem onClick={onRecordPayment}>Record payment</DropdownMenuItem>
            ) : null}
            {canManage && booking.status === "upcoming" ? (
              <DropdownMenuItem className="text-fg-red" onClick={onCancel}>
                Cancel booking
              </DropdownMenuItem>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
      </td>
    </tr>
  );
};

const rupeesStringToPaise = (raw: string): number => {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return 0;
  const n = Number(trimmed);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.round(n * 100);
};

const paiseToRupeesString = (paise: number | null | undefined): string => {
  if (paise == null || !Number.isFinite(paise)) return "";
  const r = paise / 100;
  if (Number.isInteger(r)) return String(r);
  return r.toFixed(2).replace(/0+$/, "").replace(/\.$/, "");
};

const formatReceiptIssuedAt = (iso: string): string => {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return iso;
  return new Date(t).toLocaleString(undefined, { dateStyle: "short", timeStyle: "short" });
};

const BanquetBookingEditModal = ({
  token,
  booking,
  readOnly,
  initialOpenPaymentModal,
  onClose,
  onSaved,
}: {
  token: string | null;
  booking: UpcomingBanquetBooking;
  readOnly: boolean;
  initialOpenPaymentModal?: boolean;
  onClose: () => void;
  onSaved: () => void;
}): JSX.Element => {
  const { showError, showSuccess } = useToast();
  const currencySymbol = useSettingsStore((s) => s.outlet.currencySymbol ?? "₹");
  const [customerName, setCustomerName] = useState(booking.customer_name);
  const [customerPhone, setCustomerPhone] = useState(booking.customer_phone ?? "");
  const [customerEmail, setCustomerEmail] = useState<string>("");
  const [eventType, setEventType] = useState(booking.event_type);
  const [guestCount, setGuestCount] = useState<string>(String(booking.guest_count));
  const [startInput, setStartInput] = useState(banquetToInputDateTimeLocal(booking.start_time));
  const [endInput, setEndInput] = useState(banquetToInputDateTimeLocal(booking.end_time));
  const [notes, setNotes] = useState<string>("");
  const [staffCount, setStaffCount] = useState<string>("");
  const [totalAmountInput, setTotalAmountInput] = useState<string>(
    paiseToRupeesString(booking.total_amount_paise)
  );
  const [hydrated, setHydrated] = useState(false);
  const [saving, setSaving] = useState(false);

  const [payments, setPayments] = useState<BanquetPaymentsResponse | null>(null);
  const [paymentsLoading, setPaymentsLoading] = useState(false);
  const [recordOpen, setRecordOpen] = useState(false);
  const [recordPrefillFull, setRecordPrefillFull] = useState(false);
  const [flashReceiptId, setFlashReceiptId] = useState<number | null>(null);

  // When the user picks "Record payment" from the reservations row menu we
  // open this component purely as a wrapper around the Record payment dialog
  // — the full Edit banquet booking modal is never shown in that flow.
  const paymentOnlyMode = Boolean(initialOpenPaymentModal) && !readOnly;

  const refreshPayments = useCallback(async (): Promise<BanquetPaymentsResponse | null> => {
    if (!token) return null;
    setPaymentsLoading(true);
    try {
      const res = await apiGet<BanquetPaymentsResponse>(
        `/api/banquets/${booking.banquet_id}/bookings/${booking.id}/payments`,
        token
      );
      setPayments(res);
      return res;
    } catch (e) {
      showError(getApiErrorMessage(e, "Could not load payment history."));
      return null;
    } finally {
      setPaymentsLoading(false);
    }
  }, [token, booking.banquet_id, booking.id, showError]);

  // Fetch full booking detail for additional fields (email, notes, staff_count, total_amount).
  useEffect(() => {
    let cancelled = false;
    if (!token) {
      setHydrated(true);
      return;
    }
    void (async () => {
      try {
        const res = await apiGet<{ booking: BanquetBookingFull }>(
          `/api/banquets/${booking.banquet_id}/bookings/${booking.id}`,
          token
        );
        if (cancelled) return;
        const full = res.booking;
        if (full) {
          setCustomerEmail(full.customer_email ?? "");
          setNotes(full.notes ?? "");
          setStaffCount(
            typeof full.staff_count === "number" && Number.isFinite(full.staff_count)
              ? String(full.staff_count)
              : ""
          );
          if (typeof full.total_amount === "number" && Number.isFinite(full.total_amount)) {
            setTotalAmountInput(paiseToRupeesString(full.total_amount));
          }
        }
      } catch {
        // soft-fail; the simple fields are still editable.
      } finally {
        if (!cancelled) setHydrated(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [token, booking.banquet_id, booking.id]);

  // Load payments on open + when caller triggers an initial Record Payment popup.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const res = await refreshPayments();
      if (cancelled) return;
      if (initialOpenPaymentModal && !readOnly) {
        if (res && res.outstanding_paise > 0) {
          setRecordPrefillFull(true);
          setRecordOpen(true);
        } else if (paymentOnlyMode) {
          // Nothing left to collect — bail out instead of leaving the user
          // staring at an empty loading dialog.
          onClose();
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [refreshPayments, initialOpenPaymentModal, readOnly, paymentOnlyMode, onClose]);

  const totalAmountPaise = useMemo(() => rupeesStringToPaise(totalAmountInput), [totalAmountInput]);
  const paidSoFarPaise = payments?.paid_so_far_paise ?? 0;
  const outstandingPaise = Math.max(0, totalAmountPaise - paidSoFarPaise);
  const totalBelowPaid = !readOnly && totalAmountPaise < paidSoFarPaise;
  const isCancelled = booking.status === "cancelled";

  const canSubmit = useMemo(() => {
    if (readOnly || saving) return false;
    if (!customerName.trim()) return false;
    if (!isValidPhoneOrBlank(customerPhone)) return false;
    const gc = Number(guestCount);
    if (!Number.isInteger(gc) || gc < 1) return false;
    if (!startInput || !endInput) return false;
    const s = Date.parse(startInput);
    const e = Date.parse(endInput);
    if (!Number.isFinite(s) || !Number.isFinite(e)) return false;
    if (e - s < 30 * 60 * 1000) return false;
    if (s <= Date.now()) return false;
    if (totalBelowPaid) return false;
    return true;
  }, [readOnly, saving, customerName, customerPhone, guestCount, startInput, endInput, totalBelowPaid]);

  const submit = async (): Promise<void> => {
    if (!token || !canSubmit) return;
    setSaving(true);
    try {
      await apiPut(
        `/api/banquets/${booking.banquet_id}/bookings/${booking.id}`,
        {
          customer_name: customerName.trim(),
          customer_phone: customerPhone.trim() ? normalizePhoneDigits(customerPhone) : null,
          customer_email: customerEmail.trim() || null,
          event_type: eventType.trim() || "Banquet Event",
          guest_count: Math.max(1, Math.trunc(Number(guestCount))),
          start_time: banquetFromInputDateTimeLocal(startInput),
          end_time: banquetFromInputDateTimeLocal(endInput),
          staff_count: staffCount.trim() === "" ? undefined : Math.max(0, Math.trunc(Number(staffCount))),
          total_amount: totalAmountPaise,
          notes: notes.trim() || null,
        },
        token
      );
      showSuccess("Banquet booking updated.");
      onSaved();
    } catch (e) {
      showError(getApiErrorMessage(e, "Could not update banquet booking."));
    } finally {
      setSaving(false);
    }
  };

  const openPrint = async (html: string): Promise<void> => {
    const api = window.electronAPI?.openInvoiceHtml;
    if (!api) return;
    await api(html);
  };

  const printReceipt = async (receiptId: number): Promise<void> => {
    if (!token) return;
    try {
      const res = await apiGet<{ print: BanquetReceiptPrintPayload }>(
        `/api/banquets/${booking.banquet_id}/bookings/${booking.id}/payments/${receiptId}/print`,
        token
      );
      if (res?.print) {
        await openPrint(buildBanquetReceiptHtml(res.print));
      }
    } catch (e) {
      showError(getApiErrorMessage(e, "Could not load receipt."));
    }
  };

  const downloadReceiptPdfFor = async (receiptId: number): Promise<void> => {
    if (!token) return;
    try {
      const res = await apiGet<{ print: BanquetReceiptPrintPayload }>(
        `/api/banquets/${booking.banquet_id}/bookings/${booking.id}/payments/${receiptId}/print`,
        token
      );
      if (!res?.print) {
        return;
      }
      const result = await downloadBanquetReceiptPdf(token, res.print, { bookingId: booking.id });
      if (result.success && result.filePath) {
        showSuccess(`Saved: ${result.filePath.split(/[\\/]/).pop() ?? "BanquetReceipt.pdf"}`);
      } else if (!result.success && result.filePath !== undefined) {
        showError("Could not save PDF file.");
      }
    } catch (e) {
      showError(getApiErrorMessage(e, "Could not download receipt."));
    }
  };

  const onPaymentRecorded = async (
    receipt: { id: number; print: BanquetReceiptPrintPayload | null }
  ): Promise<void> => {
    setRecordOpen(false);
    setRecordPrefillFull(false);
    setFlashReceiptId(receipt.id);
    setTimeout(() => setFlashReceiptId(null), 1800);
    await refreshPayments();
    onSaved();
    if (receipt.print) {
      await openPrint(buildBanquetReceiptHtml(receipt.print));
    }
  };

  if (paymentOnlyMode) {
    // Dedicated flow for the "Record payment" row action: never render the
    // full Edit banquet booking dialog, only the Record payment modal (with a
    // lightweight loader while payment data is being fetched).
    return (
      <>
        {recordOpen ? (
          <RecordBanquetPaymentModal
            token={token}
            banquetId={booking.banquet_id}
            bookingId={booking.id}
            outstandingPaise={outstandingPaise}
            totalAmountPaise={totalAmountPaise}
            paidSoFarPaise={paidSoFarPaise}
            currencySymbol={currencySymbol}
            defaultFull={true}
            onClose={() => {
              setRecordOpen(false);
              setRecordPrefillFull(false);
              onClose();
            }}
            onRecorded={async (rec) => {
              await onPaymentRecorded(rec);
              onClose();
            }}
          />
        ) : (
          <Dialog.Root open onOpenChange={(o) => !o && onClose()}>
            <Dialog.Portal>
              <Dialog.Overlay className="fixed inset-0 z-[90] bg-bg-modal/70" />
              <Dialog.Content className="fixed left-1/2 top-1/2 z-[100] flex w-full max-w-sm -translate-x-1/2 -translate-y-1/2 flex-col items-center gap-2 rounded-lg border border-bg-modal bg-bg-modal p-6 shadow-2xl">
                <Loader2 className="h-5 w-5 animate-spin text-fg-muted" />
                <p className="text-sm text-fg-muted">Loading payment details…</p>
              </Dialog.Content>
            </Dialog.Portal>
          </Dialog.Root>
        )}
      </>
    );
  }

  return (
    <Dialog.Root open onOpenChange={(o) => !o && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[70] bg-bg-modal/60" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-[80] flex max-h-[92vh] w-full max-w-2xl -translate-x-1/2 -translate-y-1/2 flex-col rounded-lg border border-bg-modal bg-bg-modal shadow-xl">
          <div className="flex items-center justify-between border-b border-bg-modal/70 p-5">
            <Dialog.Title className="text-lg font-semibold text-fg-yellow">
              {readOnly ? "Banquet booking" : "Edit banquet booking"} — {booking.banquet_name}
            </Dialog.Title>
            <Button type="button" size="icon" variant="ghost" aria-label="Close" onClick={onClose}>
              <X className="h-5 w-5" />
            </Button>
          </div>
          <div className="flex-1 space-y-5 overflow-y-auto p-5">
            {readOnly ? (
              <div className="rounded-md border border-fg-yellow/40 bg-fg-yellow/10 p-3 text-xs text-fg-yellow">
                Only Admin and Manager roles can edit banquet bookings. You can view the details below.
              </div>
            ) : null}
            <section className="space-y-3">
              <h3 className="text-xs uppercase tracking-wide text-fg-muted">Guest details</h3>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <Label className="text-fg-muted">Customer name *</Label>
                  <Input
                    className="mt-1"
                    value={customerName}
                    onChange={(e) => setCustomerName(e.target.value)}
                    disabled={readOnly}
                  />
                </div>
                <div>
                  <Label className="text-fg-muted">Phone</Label>
                  <Input
                    className={cn(
                      "mt-1",
                      customerPhone.trim() && !isValidPhone(customerPhone) && "border-fg-red/60"
                    )}
                    value={customerPhone}
                    inputMode="numeric"
                    maxLength={15}
                    placeholder="10-digit phone number"
                    onChange={(e) => setCustomerPhone(e.target.value)}
                    disabled={readOnly}
                  />
                  {customerPhone.trim() && !isValidPhone(customerPhone) ? (
                    <p className="mt-1 text-xs text-fg-red">{PHONE_VALIDATION_MESSAGE}</p>
                  ) : null}
                </div>
              </div>
              <div>
                <Label className="text-fg-muted">Email (optional)</Label>
                <Input
                  type="email"
                  className="mt-1"
                  value={customerEmail}
                  onChange={(e) => setCustomerEmail(e.target.value)}
                  disabled={readOnly || !hydrated}
                />
              </div>
            </section>

            <section className="space-y-3">
              <h3 className="text-xs uppercase tracking-wide text-fg-muted">Event details</h3>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <Label className="text-fg-muted">Event type</Label>
                  <Input
                    className="mt-1"
                    value={eventType}
                    onChange={(e) => setEventType(e.target.value)}
                    disabled={readOnly}
                  />
                </div>
                <div>
                  <Label className="text-fg-muted">Guest count *</Label>
                  <Input
                    type="number"
                    min={1}
                    className="mt-1"
                    value={guestCount}
                    onChange={(e) => setGuestCount(e.target.value)}
                    disabled={readOnly}
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <Label className="text-fg-muted">Start time *</Label>
                  <div className="mt-1">
                    <DateTimePicker
                      value={startInput}
                      onChange={setStartInput}
                      disabled={readOnly}
                      placeholder="Start date"
                    />
                  </div>
                </div>
                <div>
                  <Label className="text-fg-muted">End time *</Label>
                  <div className="mt-1">
                    <DateTimePicker
                      value={endInput}
                      onChange={setEndInput}
                      disabled={readOnly}
                      placeholder="End date"
                    />
                  </div>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <Label className="text-fg-muted">Staff count</Label>
                  <Input
                    type="number"
                    min={0}
                    className="mt-1"
                    value={staffCount}
                    onChange={(e) => setStaffCount(e.target.value)}
                    disabled={readOnly || !hydrated}
                    placeholder={hydrated ? "" : "Loading…"}
                  />
                </div>
              </div>
              <div>
                <Label className="text-fg-muted">Notes</Label>
                <textarea
                  className="mt-1 w-full rounded-md border border-bg-modal bg-bg-card px-3 py-2 text-sm text-fg-white placeholder:text-fg-muted focus:outline-none focus:ring-2 focus:ring-accent disabled:opacity-60"
                  rows={3}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  disabled={readOnly || !hydrated}
                  placeholder={hydrated ? "" : "Loading…"}
                />
              </div>
            </section>

            <section className="space-y-3 rounded-md border border-bg-modal/70 bg-bg-card/40 p-4">
              <div className="flex items-center justify-between gap-3">
                <h3 className="text-xs uppercase tracking-wide text-fg-muted">Payment</h3>
                {!readOnly && !isCancelled && outstandingPaise > 0 && totalAmountPaise > 0 ? (
                  <Button
                    type="button"
                    size="sm"
                    className="bg-fg-green/20 text-fg-green hover:bg-fg-green/30"
                    onClick={() => {
                      setRecordPrefillFull(false);
                      setRecordOpen(true);
                    }}
                  >
                    <Wallet className="mr-1.5 h-4 w-4" />
                    Record payment
                  </Button>
                ) : null}
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <Label className="text-fg-muted">Total amount ({currencySymbol})</Label>
                  <Input
                    type="number"
                    min={0}
                    step="0.01"
                    className="mt-1"
                    value={totalAmountInput}
                    onChange={(e) => setTotalAmountInput(e.target.value)}
                    disabled={readOnly || !hydrated}
                    placeholder={hydrated ? "" : "Loading…"}
                  />
                  {totalBelowPaid ? (
                    <p className="mt-1 text-xs text-fg-red">
                      Total cannot be less than amounts already paid (
                      {formatMoney(currencySymbol, paidSoFarPaise)}).
                    </p>
                  ) : null}
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div className="rounded-md border border-bg-modal/70 bg-bg-page/40 px-3 py-2">
                    <div className="text-[10px] uppercase tracking-wide text-fg-muted">Paid</div>
                    <div className="text-sm font-semibold text-fg-green">
                      {formatMoney(currencySymbol, paidSoFarPaise)}
                    </div>
                  </div>
                  <div className="rounded-md border border-bg-modal/70 bg-bg-page/40 px-3 py-2">
                    <div className="text-[10px] uppercase tracking-wide text-fg-muted">Outstanding</div>
                    <div
                      className={cn(
                        "text-sm font-semibold",
                        outstandingPaise > 0 ? "text-fg-yellow" : "text-fg-green"
                      )}
                    >
                      {formatMoney(currencySymbol, outstandingPaise)}
                    </div>
                  </div>
                </div>
              </div>

              <div className="rounded-md border border-bg-modal/70 bg-bg-page/30">
                <div className="grid grid-cols-[110px_1fr_120px_120px_72px] items-center gap-2 border-b border-bg-modal/60 px-3 py-2 text-[10px] uppercase tracking-wide text-fg-muted">
                  <div>Receipt</div>
                  <div>Issued</div>
                  <div>Mode</div>
                  <div className="text-right">Amount</div>
                  <div className="text-right">Actions</div>
                </div>
                {paymentsLoading && !payments ? (
                  <div className="px-3 py-4 text-center text-xs text-fg-muted">Loading payments…</div>
                ) : payments && payments.receipts.length === 0 ? (
                  <div className="px-3 py-4 text-center text-xs text-fg-muted">
                    No payments collected yet.
                  </div>
                ) : (
                  payments?.receipts.map((r) => (
                    <div
                      key={r.id}
                      className={cn(
                        "grid grid-cols-[110px_1fr_120px_120px_72px] items-center gap-2 border-b border-bg-modal/40 px-3 py-2 text-xs text-fg-white last:border-b-0 transition-colors",
                        flashReceiptId === r.id ? "bg-fg-green/15" : ""
                      )}
                    >
                      <div className="font-mono text-[11px] text-fg-muted">{r.receipt_number}</div>
                      <div className="text-fg-muted">
                        {formatReceiptIssuedAt(r.issued_at)}
                        <div className="text-[10px] text-fg-muted/70">
                          by {r.issued_by_name ?? "—"}
                        </div>
                      </div>
                      <div className="text-fg-muted">{r.payment_mode_name ?? "—"}</div>
                      <div className="text-right font-semibold text-fg-green">
                        {formatMoney(currencySymbol, r.amount_paise)}
                      </div>
                      <div className="flex justify-end gap-0.5">
                        <Button
                          type="button"
                          size="icon"
                          variant="ghost"
                          aria-label="Print receipt"
                          onClick={() => void printReceipt(r.id)}
                        >
                          <Printer className="h-3.5 w-3.5" />
                        </Button>
                        <Button
                          type="button"
                          size="icon"
                          variant="ghost"
                          aria-label="Download receipt PDF"
                          onClick={() => void downloadReceiptPdfFor(r.id)}
                        >
                          <Download className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    </div>
                  ))
                )}
              </div>

              {isCancelled ? (
                <p className="text-xs text-fg-muted">Booking is cancelled — payments are read-only.</p>
              ) : null}
              {readOnly ? (
                <p className="text-xs text-fg-muted">
                  Only Admin and Manager roles can collect payments.
                </p>
              ) : null}
            </section>
          </div>
          <div className="flex items-center justify-end gap-2 border-t border-bg-modal/70 p-4">
            <Button type="button" variant="secondary" onClick={onClose}>
              {readOnly ? "Close" : "Cancel"}
            </Button>
            {!readOnly ? (
              <Button
                type="button"
                className="bg-accent text-bg-page hover:brightness-110"
                disabled={!canSubmit}
                onClick={() => void submit()}
              >
                {saving ? "Saving…" : "Save changes"}
              </Button>
            ) : null}
          </div>
        </Dialog.Content>
      </Dialog.Portal>

      {recordOpen ? (
        <RecordBanquetPaymentModal
          token={token}
          banquetId={booking.banquet_id}
          bookingId={booking.id}
          outstandingPaise={outstandingPaise}
          totalAmountPaise={totalAmountPaise}
          paidSoFarPaise={paidSoFarPaise}
          currencySymbol={currencySymbol}
          defaultFull={recordPrefillFull}
          onClose={() => {
            setRecordOpen(false);
            setRecordPrefillFull(false);
          }}
          onRecorded={onPaymentRecorded}
        />
      ) : null}
    </Dialog.Root>
  );
};

const RecordBanquetPaymentModal = ({
  token,
  banquetId,
  bookingId,
  outstandingPaise,
  totalAmountPaise,
  paidSoFarPaise,
  currencySymbol,
  defaultFull,
  onClose,
  onRecorded,
}: {
  token: string | null;
  banquetId: number;
  bookingId: number;
  outstandingPaise: number;
  totalAmountPaise: number;
  paidSoFarPaise: number;
  currencySymbol: string;
  defaultFull: boolean;
  onClose: () => void;
  onRecorded: (receipt: { id: number; print: BanquetReceiptPrintPayload | null }) => void | Promise<void>;
}): JSX.Element => {
  const { showError } = useToast();
  const [amountInput, setAmountInput] = useState<string>(
    defaultFull && outstandingPaise > 0 ? paiseToRupeesString(outstandingPaise) : ""
  );
  const [paymentModeId, setPaymentModeId] = useState<string>("");
  const [paymentNotes, setPaymentNotes] = useState<string>("");
  const [paymentModes, setPaymentModes] = useState<PaymentModeOption[]>([]);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    let cancelled = false;
    if (!token) return;
    void (async () => {
      try {
        const r = await apiGet<{ paymentModes: PaymentModeOption[] }>(
          "/api/settings/payment-modes",
          token
        );
        if (!cancelled) {
          setPaymentModes((r.paymentModes ?? []).filter((p) => p.isActive === 1));
        }
      } catch {
        if (!cancelled) setPaymentModes([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [token]);

  const amountPaise = useMemo(() => rupeesStringToPaise(amountInput), [amountInput]);
  const overpay = amountPaise > outstandingPaise;
  const tooSmall = amountPaise <= 0;
  const missingMode = !paymentModeId;
  const canSubmit = !submitting && !overpay && !tooSmall && !missingMode && outstandingPaise > 0;
  const afterPaid = paidSoFarPaise + amountPaise;
  const afterOutstanding = Math.max(0, totalAmountPaise - afterPaid);
  const isFinal = totalAmountPaise > 0 && afterPaid >= totalAmountPaise;

  const submit = async (): Promise<void> => {
    if (!token || !canSubmit) return;
    setSubmitting(true);
    try {
      const res = await apiPost<{
        receipt: { id: number; amount_paise: number; payment_mode_name: string; issued_at: string; kind: string };
        paid_so_far_paise: number;
        outstanding_paise: number;
        is_fully_paid: boolean;
        print: BanquetReceiptPrintPayload | null;
      }>(
        `/api/banquets/${banquetId}/bookings/${bookingId}/payments`,
        {
          amount_paise: amountPaise,
          payment_method_id: Number.parseInt(paymentModeId, 10),
          notes: paymentNotes.trim() || null,
        },
        token
      );
      await onRecorded({ id: res.receipt.id, print: res.print });
    } catch (e) {
      showError(getApiErrorMessage(e, "Could not record payment."));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog.Root open onOpenChange={(o) => !o && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[90] bg-bg-modal/70" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-[100] flex w-full max-w-md -translate-x-1/2 -translate-y-1/2 flex-col rounded-lg border border-bg-modal bg-bg-modal shadow-2xl">
          <div className="flex items-center justify-between border-b border-bg-modal/70 p-5">
            <Dialog.Title className="text-base font-semibold text-fg-yellow">Record payment</Dialog.Title>
            <Button type="button" size="icon" variant="ghost" aria-label="Close" onClick={onClose}>
              <X className="h-5 w-5" />
            </Button>
          </div>
          <div className="space-y-4 p-5">
            <div className="grid grid-cols-2 gap-2 rounded-md border border-bg-modal/70 bg-bg-card/40 p-3 text-xs">
              <div>
                <div className="text-[10px] uppercase text-fg-muted">Outstanding</div>
                <div className="text-sm font-semibold text-fg-yellow">
                  {formatMoney(currencySymbol, outstandingPaise)}
                </div>
              </div>
              <div>
                <div className="text-[10px] uppercase text-fg-muted">Total bill</div>
                <div className="text-sm font-semibold text-fg-white">
                  {formatMoney(currencySymbol, totalAmountPaise)}
                </div>
              </div>
            </div>
            <div>
              <div className="flex items-center justify-between">
                <Label className="text-fg-muted">Amount ({currencySymbol}) *</Label>
                {outstandingPaise > 0 ? (
                  <button
                    type="button"
                    className="text-[11px] text-accent underline-offset-2 hover:underline"
                    onClick={() => setAmountInput(paiseToRupeesString(outstandingPaise))}
                  >
                    Pay full ({formatMoney(currencySymbol, outstandingPaise)})
                  </button>
                ) : null}
              </div>
              <Input
                type="number"
                min={0}
                step="0.01"
                className="mt-1"
                value={amountInput}
                onChange={(e) => setAmountInput(e.target.value)}
                autoFocus
              />
              {overpay ? (
                <p className="mt-1 text-xs text-fg-red">
                  Exceeds outstanding amount. Maximum: {formatMoney(currencySymbol, outstandingPaise)}.
                </p>
              ) : tooSmall ? (
                <p className="mt-1 text-xs text-fg-muted">Enter an amount greater than zero.</p>
              ) : (
                <p className="mt-1 text-xs text-fg-muted">
                  After this payment — paid:{" "}
                  <span className="text-fg-green">{formatMoney(currencySymbol, afterPaid)}</span>, outstanding:{" "}
                  <span className={cn(afterOutstanding > 0 ? "text-fg-yellow" : "text-fg-green")}>
                    {formatMoney(currencySymbol, afterOutstanding)}
                  </span>
                  {isFinal ? " · marks the booking as fully paid." : ""}
                </p>
              )}
            </div>
            <div>
              <Label className="text-fg-muted">Payment mode *</Label>
              <select
                className="mt-1 w-full rounded-md border border-bg-modal bg-bg-card px-3 py-2 text-sm text-fg-white focus:outline-none focus:ring-2 focus:ring-accent"
                value={paymentModeId}
                onChange={(e) => setPaymentModeId(e.target.value)}
              >
                <option value="">Select…</option>
                {paymentModes.map((p) => (
                  <option key={p.id} value={String(p.id)}>
                    {p.name}
                  </option>
                ))}
              </select>
              {missingMode ? (
                <p className="mt-1 text-xs text-fg-muted">Choose how the customer paid.</p>
              ) : null}
            </div>
            <div>
              <Label className="text-fg-muted">Notes</Label>
              <textarea
                className="mt-1 w-full rounded-md border border-bg-modal bg-bg-card px-3 py-2 text-sm text-fg-white placeholder:text-fg-muted focus:outline-none focus:ring-2 focus:ring-accent"
                rows={2}
                value={paymentNotes}
                onChange={(e) => setPaymentNotes(e.target.value)}
                placeholder="Optional"
              />
            </div>
          </div>
          <div className="flex items-center justify-end gap-2 border-t border-bg-modal/70 p-4">
            <Button type="button" variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            <Button
              type="button"
              className="bg-accent text-bg-page hover:brightness-110"
              disabled={!canSubmit}
              onClick={() => void submit()}
            >
              {submitting ? "Recording…" : "Record & print"}
            </Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
};

void CalendarIcon;
void Clock;
