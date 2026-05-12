import { useEffect, useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { ArrowLeft } from "lucide-react";
import { ApiError, apiGet, apiPost } from "@renderer/lib/api";
import { useAuthStore } from "@renderer/stores/auth-store";
import { useSettingsStore } from "@renderer/stores/settings-store";
import { useToast } from "@renderer/hooks/useToast";
import { Button } from "@renderer/components/ui/button";
import { Input } from "@renderer/components/ui/input";
import { Label } from "@renderer/components/ui/label";
import { DateTimePicker } from "@renderer/components/ui/date-picker";
import { CustomerSearchAutocomplete } from "@renderer/components/customer/CustomerSearchAutocomplete";
import { formatMoney } from "@renderer/lib/format-money";
import {
  PHONE_VALIDATION_MESSAGE,
  isValidPhone,
  normalizePhoneDigits,
} from "@renderer/lib/phone-validation";
import { cn } from "@renderer/lib/utils";
import {
  buildBanquetReceiptHtml,
  type BanquetReceiptPrintPayload,
} from "@renderer/lib/banquet-receipt-html";

type BanquetRow = { id: number; name: string; capacity: number };
type AvailabilityResponse = {
  available: boolean;
  conflict?: { start_time: string; end_time: string; customer_name: string };
};
type PaymentModeRow = { id: number; name: string; isActive: number };

const isAdminOrManager = (roleName: string | undefined): boolean => {
  const r = (roleName ?? "").toLowerCase();
  return r === "admin" || r === "manager";
};

/** Parse a rupees string (allowing decimals) into integer paise. Returns 0 for blanks/invalid. */
const rupeesToPaise = (raw: string): number => {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return 0;
  const n = Number(trimmed);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.round(n * 100);
};

export const BanquetBookingPage = (): JSX.Element => {
  const { banquetId } = useParams();
  const navigate = useNavigate();
  const token = useAuthStore((s) => s.token);
  const user = useAuthStore((s) => s.user);
  const currencySymbol = useSettingsStore((s) => s.outlet.currencySymbol ?? "₹");
  const { showError, showSuccess } = useToast();
  const bid = Number.parseInt(String(banquetId ?? ""), 10);

  const [banquet, setBanquet] = useState<BanquetRow | null>(null);
  const [loading, setLoading] = useState(false);
  const [checking, setChecking] = useState(false);
  const [availability, setAvailability] = useState<AvailabilityResponse | null>(null);
  const [paymentModes, setPaymentModes] = useState<PaymentModeRow[]>([]);

  const [customerName, setCustomerName] = useState("");
  const [customerPhone, setCustomerPhone] = useState("");
  const [guestCount, setGuestCount] = useState("1");
  const [startTime, setStartTime] = useState("");
  const [endTime, setEndTime] = useState("");
  const [staffCount, setStaffCount] = useState("1");
  const [notes, setNotes] = useState("");

  /** Total bill amount the customer has agreed to, in rupees. */
  const [totalAmount, setTotalAmount] = useState("");
  const [advancePaid, setAdvancePaid] = useState(false);
  const [advanceAmount, setAdvanceAmount] = useState("");
  const [paymentMethodId, setPaymentMethodId] = useState("");

  useEffect(() => {
    if (!token || !Number.isInteger(bid)) {
      return;
    }
    if (!isAdminOrManager(user?.roleName)) {
      showError("You do not have permission to create banquet bookings.");
      navigate("/orders", { replace: true });
      return;
    }
    void (async () => {
      try {
        const [layout, pm] = await Promise.all([
          apiGet<{ floors: Array<{ sections: Array<{ banquets: BanquetRow[] }> }> }>(
            "/api/infrastructure/layout",
            token
          ),
          apiGet<{ paymentModes: PaymentModeRow[] }>("/api/settings/payment-modes", token).catch(
            () => ({ paymentModes: [] })
          ),
        ]);
        const all = layout.floors.flatMap((f) => f.sections.flatMap((s) => s.banquets));
        const found = all.find((b) => b.id === bid) ?? null;
        if (!found) {
          showError("Banquet not found.");
          navigate("/orders", { replace: true });
          return;
        }
        setBanquet(found);
        setPaymentModes((pm.paymentModes ?? []).filter((p) => p.isActive === 1));
      } catch (e) {
        showError(e instanceof ApiError ? e.message : "Could not load banquet.");
        navigate("/orders", { replace: true });
      }
    })();
  }, [token, bid, user?.roleName, navigate, showError]);

  /**
   * Banquet events frequently run past midnight (e.g. an evening reception from
   * 8 PM ending at 12:01 AM the next morning). When the user picks the same date
   * for both start and end and the end clock-time is earlier than start, treat the
   * end as the next calendar day. Returns the rolled end time as an HTML
   * `datetime-local` string (`YYYY-MM-DDTHH:MM`).
   */
  const normalizeEndTime = (start: string, end: string): string => {
    if (!start || !end) {
      return end;
    }
    const s = Date.parse(start);
    const e = Date.parse(end);
    if (!Number.isFinite(s) || !Number.isFinite(e) || e > s) {
      return end;
    }
    const ePlus = new Date(e + 24 * 60 * 60 * 1000);
    const pad = (n: number): string => String(n).padStart(2, "0");
    return `${ePlus.getFullYear()}-${pad(ePlus.getMonth() + 1)}-${pad(ePlus.getDate())}T${pad(ePlus.getHours())}:${pad(ePlus.getMinutes())}`;
  };

  const effectiveEndTime = useMemo(() => normalizeEndTime(startTime, endTime), [startTime, endTime]);
  const endRolledToNextDay = effectiveEndTime !== endTime;

  useEffect(() => {
    if (!startTime || !effectiveEndTime || !token || !Number.isInteger(bid)) {
      setAvailability(null);
      return;
    }
    setChecking(true);
    void apiPost<AvailabilityResponse>(
      `/api/banquets/${bid}/check-availability`,
      { start_time: startTime, end_time: effectiveEndTime },
      token
    )
      .then((r) => setAvailability(r))
      .catch(() => setAvailability(null))
      .finally(() => setChecking(false));
  }, [startTime, effectiveEndTime, token, bid]);

  const durationText = useMemo(() => {
    if (!startTime || !effectiveEndTime) {
      return "—";
    }
    const s = Date.parse(startTime);
    const e = Date.parse(effectiveEndTime);
    if (!Number.isFinite(s) || !Number.isFinite(e) || e <= s) {
      return "—";
    }
    const mins = Math.floor((e - s) / 60000);
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return `${h} hours ${m} minutes`;
  }, [startTime, effectiveEndTime]);

  // Live-derived paise + validation flags. Keeps the UI feedback in sync with
  // the server-side checks so the user is never surprised by a 400.
  const totalPaise = useMemo(() => rupeesToPaise(totalAmount), [totalAmount]);
  const advancePaise = useMemo(() => (advancePaid ? rupeesToPaise(advanceAmount) : 0), [advancePaid, advanceAmount]);
  const outstandingPaise = Math.max(0, totalPaise - advancePaise);
  const totalMissing = totalAmount.trim() === "" || totalPaise <= 0;
  const advanceExceedsTotal = advancePaid && advancePaise > totalPaise && totalPaise > 0;
  const advanceMissingValue = advancePaid && advancePaise <= 0;
  const advanceMissingMode = advancePaid && advancePaise > 0 && !paymentMethodId;

  const canSubmit =
    !loading &&
    !checking &&
    customerName.trim().length > 0 &&
    isValidPhone(customerPhone) &&
    Number.isInteger(Number(guestCount)) &&
    Number(guestCount) >= 1 &&
    Boolean(startTime) &&
    Boolean(endTime) &&
    !totalMissing &&
    !advanceExceedsTotal &&
    !advanceMissingValue &&
    !advanceMissingMode &&
    !(availability && !availability.available);

  const submit = async (): Promise<void> => {
    if (!token || !Number.isInteger(bid) || !canSubmit) {
      return;
    }
    setLoading(true);
    try {
      const res = await apiPost<{
        booking_id: number;
        advance_receipt: BanquetReceiptPrintPayload | null;
      }>(
        `/api/banquets/${bid}/bookings`,
        {
          customer_name: customerName.trim(),
          customer_phone: normalizePhoneDigits(customerPhone),
          event_type: "Banquet Event",
          guest_count: Math.max(1, Math.trunc(Number(guestCount))),
          start_time: startTime,
          end_time: effectiveEndTime,
          total_amount: totalPaise,
          advance_paid: advancePaid && advancePaise > 0,
          advance_amount: advancePaise,
          payment_method_id: paymentMethodId ? Number.parseInt(paymentMethodId, 10) : null,
          staff_count: Math.max(0, Math.trunc(Number(staffCount || "1"))),
          notes: notes.trim() || null,
        },
        token
      );
      showSuccess("Banquet booked successfully.");
      if (res?.advance_receipt) {
        const html = buildBanquetReceiptHtml(res.advance_receipt);
        const api = window.electronAPI?.openInvoiceHtml;
        if (api) {
          await api(html);
        }
      }
      navigate("/orders");
    } catch (e) {
      showError(e instanceof ApiError ? e.message : "Booking failed.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <div className="flex items-center justify-between gap-3 border-b border-bg-modal/60 bg-bg-page/80 px-4 py-3 backdrop-blur supports-[backdrop-filter]:bg-bg-page/60 sticky top-0 z-10">
        <Button type="button" variant="secondary" onClick={() => navigate("/orders")}>
          <ArrowLeft className="mr-2 h-4 w-4" />
          Back
        </Button>
        <h1 className="text-lg font-semibold text-fg-yellow">Book Banquet</h1>
        <div className="text-sm text-fg-muted">{banquet?.name ?? "—"}</div>
      </div>

      <div className="mx-auto my-4 w-full max-w-4xl rounded-lg border border-bg-modal bg-bg-modal p-6">
        <h2 className="text-lg font-semibold text-accent">Booking Details</h2>

        <div className="mt-4">
          <Label className="text-fg-muted">Search existing customer (optional)</Label>
          <div className="mt-1">
            <CustomerSearchAutocomplete
              token={token}
              onSelect={(c) => {
                setCustomerName(c.name);
                if (c.phone) setCustomerPhone(c.phone);
              }}
              placeholder="Search customer by name or phone…"
            />
          </div>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2">
          <div>
            <Label className="text-fg-muted">Customer name *</Label>
            <Input
              className="mt-1"
              value={customerName}
              onChange={(e) => setCustomerName(e.target.value)}
            />
          </div>
          <div>
            <Label className="text-fg-muted">Contact number *</Label>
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
            />
            {customerPhone.trim() && !isValidPhone(customerPhone) ? (
              <p className="mt-1 text-xs text-fg-red">{PHONE_VALIDATION_MESSAGE}</p>
            ) : null}
          </div>
          <div>
            <Label className="text-fg-muted">Expected guest count *</Label>
            <Input
              type="number"
              min={1}
              className="mt-1"
              value={guestCount}
              onChange={(e) => setGuestCount(e.target.value)}
            />
            <p className="mt-1 text-xs text-fg-muted">
              This banquet has a capacity of {banquet?.capacity ?? 0} guests.
            </p>
          </div>
          <div>
            <Label className="text-fg-muted">Number of staff</Label>
            <Input
              type="number"
              min={0}
              className="mt-1"
              value={staffCount}
              onChange={(e) => setStaffCount(e.target.value)}
            />
          </div>

          <div>
            <Label className="text-fg-muted">Start time *</Label>
            <div className="mt-1">
              <DateTimePicker
                value={startTime}
                onChange={setStartTime}
                placeholder="Start date"
              />
            </div>
          </div>
          <div>
            <Label className="text-fg-muted">End time *</Label>
            <div className="mt-1">
              <DateTimePicker
                value={endTime}
                onChange={setEndTime}
                placeholder="End date"
              />
            </div>
            {endRolledToNextDay ? (
              <p className="mt-1 text-xs text-fg-yellow">
                Treated as the next day (event spans midnight).
              </p>
            ) : null}
          </div>

          <div>
            <Label className="text-fg-muted">Duration</Label>
            <p className="mt-2 text-sm text-fg-green">{durationText}</p>
          </div>

          <div className="md:col-span-2">
            <Label className="text-fg-muted">Notes</Label>
            <textarea
              className="mt-1 w-full rounded-md border border-bg-card bg-bg-page p-2 text-sm text-fg-white placeholder:text-fg-muted focus:outline-none focus:ring-2 focus:ring-accent"
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
            />
          </div>
        </div>

        {/* Payment section */}
        <div className="mt-6 rounded-md border border-bg-card bg-bg-page/50 p-4">
          <h3 className="text-sm font-semibold uppercase tracking-wide text-fg-yellow">Payment</h3>
          <div className="mt-3 grid grid-cols-1 gap-4 md:grid-cols-2">
            <div>
              <Label className="text-fg-muted">Total amount ({currencySymbol}) *</Label>
              <Input
                type="number"
                min={0}
                step="0.01"
                className="mt-1"
                value={totalAmount}
                onChange={(e) => setTotalAmount(e.target.value)}
                placeholder="e.g. 50000"
              />
              {totalMissing ? (
                <p className="mt-1 text-xs text-fg-red">Total amount is required.</p>
              ) : (
                <p className="mt-1 text-xs text-fg-muted">
                  Full payment agreed with the customer. Stored on the booking — the rest can be
                  collected anytime.
                </p>
              )}
            </div>

            <div className="flex items-end gap-3">
              <label className="flex cursor-pointer select-none items-center gap-2 text-sm text-fg-muted">
                <input
                  type="checkbox"
                  className="h-4 w-4"
                  checked={advancePaid}
                  onChange={(e) => setAdvancePaid(e.target.checked)}
                />
                <span>Advance payment collected</span>
              </label>
            </div>

            {advancePaid ? (
              <>
                <div>
                  <Label className="text-fg-muted">Advance amount ({currencySymbol}) *</Label>
                  <Input
                    type="number"
                    min={0}
                    step="0.01"
                    className="mt-1"
                    value={advanceAmount}
                    onChange={(e) => setAdvanceAmount(e.target.value)}
                  />
                  {advanceMissingValue ? (
                    <p className="mt-1 text-xs text-fg-red">Enter the advance amount.</p>
                  ) : advanceExceedsTotal ? (
                    <p className="mt-1 text-xs text-fg-red">
                      Advance cannot exceed total amount.
                    </p>
                  ) : totalPaise > 0 ? (
                    <p className="mt-1 text-xs text-fg-muted">
                      Outstanding after advance:{" "}
                      <span className="text-fg-yellow">
                        {formatMoney(currencySymbol, outstandingPaise)}
                      </span>
                    </p>
                  ) : null}
                </div>
                <div>
                  <Label className="text-fg-muted">Payment mode *</Label>
                  <select
                    className="mt-1 w-full rounded-md border border-bg-card bg-bg-page p-2 text-sm text-fg-white focus:outline-none focus:ring-2 focus:ring-accent"
                    value={paymentMethodId}
                    onChange={(e) => setPaymentMethodId(e.target.value)}
                  >
                    <option value="">Select…</option>
                    {paymentModes.map((p) => (
                      <option key={p.id} value={String(p.id)}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                  {advanceMissingMode ? (
                    <p className="mt-1 text-xs text-fg-red">
                      Select a payment mode for the advance.
                    </p>
                  ) : null}
                </div>
              </>
            ) : null}
          </div>
        </div>

        <div className="mt-3 text-sm">
          {checking ? <span className="text-fg-muted">Checking availability...</span> : null}
          {!checking && availability?.available ? (
            <span className="text-fg-green">Time slot is available ✓</span>
          ) : null}
          {availability && !availability.available ? (
            <span className="text-fg-red">
              This banquet already has a booking in that time slot.
            </span>
          ) : null}
        </div>

        <div className="mt-6 flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={() => navigate("/orders")}>
            Cancel
          </Button>
          <Button
            type="button"
            className="bg-accent text-fg-white"
            disabled={!canSubmit}
            onClick={() => void submit()}
          >
            {loading ? "Saving..." : "Confirm Booking"}
          </Button>
        </div>
      </div>
    </div>
  );
};
